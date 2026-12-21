import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { AuditService } from '../audit/audit.service';
import { getEnv } from '../config/env';
import { BASE_PRISMA } from '../prisma/prisma.module';
import { REDIS } from '../redis/redis.module';
import { withRedisLock } from '../redis/lock';
import { SecuritySettingsService } from '../security/security-settings.service';

const DAY = 86_400_000;
const MONTHS_AHEAD = 3;
const DELETE_BATCH = 5_000;
const PARTITION = /^audit_logs_(\d{4})_(\d{2})$/;

/** First day of the month of `d`, plus `add` months, in UTC (YYYY-MM-DD). */
export function monthStart(d: Date, add = 0): string {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1)).toISOString().slice(0, 10);
}

/** Partitions whose whole month is before `cutoff` (a month start). */
export function expiredPartitions(names: string[], cutoff: string): string[] {
  return names.filter((n) => {
    const m = PARTITION.exec(n);
    if (!m) return false;
    return monthStart(new Date(Date.UTC(+m[1]!, +m[2]! - 1, 1)), 1) <= cutoff;
  });
}

export interface MaintenanceReport {
  partitionsCreated: string[];
  partitionsDropped: string[];
  webhookRowsDeleted: number;
  automationEventsDeleted: number;
}

/**
 * Nightly upkeep (P6 plan §3): audit log partitions three months ahead, and retention for
 * the audit log, raw webhook payloads and read automation events. Limits are in Security
 * settings. One worker runs it (Redis lock). Audit rows can't be deleted (append-only
 * trigger): whole expired months are dropped. Rows that landed in audit_logs_default (outside
 * every monthly partition) are kept; there should be none, since months are made ahead.
 */
@Injectable()
export class MaintenanceService {
  private readonly logger = new Logger(MaintenanceService.name);

  constructor(
    @Inject(BASE_PRISMA) private readonly db: PrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly settings: SecuritySettingsService,
    private readonly audit: AuditService,
  ) {}

  @Cron('30 3 * * *')
  async nightly(): Promise<void> {
    if (!getEnv().RUN_WORKERS) return;
    await withRedisLock(this.redis, 'lp:lock:maintenance', 3_600_000, () => this.run()).catch((err: Error) =>
      this.logger.error(`Maintenance failed: ${err.message}`),
    );
  }

  async run(now = new Date()): Promise<MaintenanceReport> {
    const s = await this.settings.get();
    const partitionsCreated = await this.ensurePartitions(now);
    const cutoff = monthStart(now, -s.auditRetentionMonths);
    const partitionsDropped = expiredPartitions(await this.partitions(), cutoff);
    for (const name of partitionsDropped) await this.db.$executeRawUnsafe(`DROP TABLE "${name}"`);
    const webhookRowsDeleted = await this.deleteInBatches('provider_events', 'created_at', new Date(now.getTime() - s.webhookRetentionDays * DAY));
    const automationEventsDeleted = await this.deleteInBatches('automation_events', 'processed_at', new Date(now.getTime() - s.automationEventRetentionDays * DAY));
    const report = { partitionsCreated, partitionsDropped, webhookRowsDeleted, automationEventsDeleted };
    if (partitionsDropped.length || webhookRowsDeleted || automationEventsDeleted || partitionsCreated.length) {
      await this.audit.record({ actor: { type: 'system', id: 'maintenance' }, action: 'maintenance.retention', entity: 'System', after: { ...report, auditCutoff: cutoff } });
      this.logger.log(report, 'Maintenance done');
    }
    return report;
  }

  private async partitions(): Promise<string[]> {
    const rows = await this.db.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = 'audit_logs'`;
    return rows.map((r) => r.name);
  }

  /** Creates the monthly partitions from this month to MONTHS_AHEAD ahead that are missing. */
  private async ensurePartitions(now: Date): Promise<string[]> {
    const existing = new Set(await this.partitions());
    const created: string[] = [];
    for (let i = 0; i <= MONTHS_AHEAD; i++) {
      const from = monthStart(now, i);
      const name = `audit_logs_${from.slice(0, 4)}_${from.slice(5, 7)}`;
      if (existing.has(name)) continue;
      try {
        await this.db.$executeRawUnsafe(`CREATE TABLE "${name}" PARTITION OF audit_logs FOR VALUES FROM ('${from}') TO ('${monthStart(now, i + 1)}')`);
        created.push(name);
      } catch (err) {
        // The default partition already holds rows for that month; they stay there.
        this.logger.warn(`Couldn't create ${name}: ${(err as Error).message}`);
      }
    }
    return created;
  }

  private async deleteInBatches(table: 'provider_events' | 'automation_events', column: 'created_at' | 'processed_at', before: Date): Promise<number> {
    let total = 0;
    for (;;) {
      const n = await this.db.$executeRawUnsafe(
        `DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table} WHERE ${column} < $1 LIMIT ${DELETE_BATCH})`,
        before,
      );
      total += n;
      if (n < DELETE_BATCH) return total;
    }
  }
}
