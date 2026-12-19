import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import Redis from 'ioredis';
import { jobQuerySchema } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { getEnv } from '../config/env';
import { RequestContext } from '../common/context/request-context';
import { randomToken } from '../common/crypto/field-crypto';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { REDIS } from '../redis/redis.module';
import { SecuritySettingsService } from '../security/security-settings.service';
import { ExtractorClient } from './extractor.client';
import { JobsService } from './jobs.service';
import { lastFireTime } from './sources.service';

const DAY = 86_400_000;
/** Statuses that mean nobody has worked the lead yet; only these expire. */
const EXPIRABLE = ['new', 'review', 'active'] as const;

/**
 * Time-based work in the API process: scheduled source runs, re-sending jobs
 * the extractor didn't accept, and the daily retention sweep. A Redis lock
 * keeps each tick to one API instance when there are several.
 */
@Injectable()
export class SchedulerService {
  private readonly logger = new Logger(SchedulerService.name);

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly jobs: JobsService,
    private readonly extractor: ExtractorClient,
    private readonly audit: AuditService,
    private readonly settings: SecuritySettingsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE)
  async tick(): Promise<void> {
    if (!getEnv().SCHEDULER_ENABLED) return;
    await this.withLock('lock:scheduler:tick', 55, async () => {
      await this.runDueSources(new Date());
      await this.redispatchStaleJobs();
    });
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async daily(): Promise<void> {
    if (!getEnv().SCHEDULER_ENABLED) return;
    await this.withLock('lock:scheduler:retention', 3600, () => this.retentionSweep(new Date()).then(() => undefined));
  }

  /** Starts a job for every active, scheduled source whose last fire time is after its last run. */
  async runDueSources(now: Date): Promise<number> {
    const sources = await this.prisma.source.findMany({ where: { status: 'active', schedule: { not: null } } });
    let started = 0;
    for (const s of sources) {
      try {
        const due = lastFireTime(s.schedule!, now);
        if (s.lastRunAt && s.lastRunAt >= due) continue;
        const query = jobQuerySchema.safeParse(s.defaultQuery);
        if (!query.success) {
          this.logger.warn({ sourceId: s.id }, 'Scheduled source has no valid default query; skipped');
          continue;
        }
        await RequestContext.run({ requestId: `sched-${randomToken(6)}`, actor: { type: 'system', id: 'scheduler' } }, () =>
          this.jobs.create(s.id, query.data, null),
        );
        started++;
      } catch (err) {
        this.logger.warn({ sourceId: s.id, err: (err as Error).message }, 'Scheduled run not started');
      }
    }
    return started;
  }

  /** Jobs still queued after two minutes: the extractor was down when they were created. */
  async redispatchStaleJobs(): Promise<void> {
    const stale = await this.prisma.extractionJob.findMany({
      where: { status: 'queued', createdAt: { lt: new Date(Date.now() - 120_000) } },
      select: { id: true },
      take: 20,
    });
    for (const j of stale) await this.extractor.dispatch(j.id);
  }

  /**
   * Deletes leads nobody has worked on that were last seen longer ago than the
   * retention setting (GDPR storage limitation). Contacts go with them.
   */
  async retentionSweep(now: Date): Promise<number> {
    const { leadRetentionDays } = await this.settings.get();
    const cutoff = new Date(now.getTime() - leadRetentionDays * DAY);
    return RequestContext.run({ requestId: `retention-${randomToken(6)}`, actor: { type: 'system', id: 'retention' } }, async () => {
      const { count } = await this.prisma.company.deleteMany({
        where: {
          status: { in: [...EXPIRABLE] },
          crmLeads: { none: {} },
          OR: [{ lastSeenAt: { lt: cutoff } }, { lastSeenAt: null, collectedAt: { lt: cutoff } }],
        },
      });
      if (count) {
        await this.audit.record({ action: 'lead.retention_purge', entity: 'Company', after: { count, cutoff: cutoff.toISOString(), leadRetentionDays } });
        this.logger.log({ count, cutoff }, 'Retention sweep deleted expired leads');
      }
      return count;
    });
  }

  private async withLock(key: string, ttlSeconds: number, fn: () => Promise<void>): Promise<void> {
    const token = randomToken(8);
    const ok = await this.redis.set(key, token, 'EX', ttlSeconds, 'NX').catch(() => null);
    if (!ok) return;
    try {
      await fn();
    } catch (err) {
      this.logger.error({ err, key }, 'Scheduled task failed');
    } finally {
      if ((await this.redis.get(key).catch(() => null)) === token) await this.redis.del(key).catch(() => undefined);
    }
  }
}
