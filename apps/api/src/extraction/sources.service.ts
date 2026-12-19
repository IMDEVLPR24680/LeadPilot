import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type Source } from '@prisma/client';
import {
  directoryConfigSchema,
  jobQuerySchema,
  sourceInputSchema,
  updateSourceSchema,
  type ConnectorKind,
  type JobQuery,
  type SourceItem,
} from '@leadpilot/shared';
import { CronExpressionParser } from 'cron-parser';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

const TYPE_BY_CONNECTOR: Record<ConnectorKind, 'provider_api' | 'crawler'> = {
  places_discovery: 'provider_api',
  provider_api: 'provider_api',
  directory_crawler: 'crawler',
  manual: 'provider_api',
};

export function assertValidCron(expr: string | null | undefined): void {
  if (!expr) return;
  try {
    CronExpressionParser.parse(expr, { tz: 'UTC' });
  } catch {
    throw new BadRequestException({ code: 'SCHEDULE_INVALID', message: 'The schedule is not a valid cron expression' });
  }
}

/** The most recent time the cron expression fired at or before `now`. */
export function lastFireTime(expr: string, now: Date): Date {
  return CronExpressionParser.parse(expr, { currentDate: new Date(now.getTime() + 1000), tz: 'UTC' }).prev().toDate();
}

@Injectable()
export class SourcesService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(): Promise<SourceItem[]> {
    const rows = await this.prisma.source.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { companies: true } } },
    });
    return rows.map((s) => this.toItem(s, s._count.companies));
  }

  async get(id: string): Promise<Source> {
    const s = await this.prisma.source.findUnique({ where: { id } });
    if (!s) throw new NotFoundException({ code: 'SOURCE_NOT_FOUND', message: 'Source not found' });
    return s;
  }

  async create(input: z.infer<typeof sourceInputSchema>) {
    assertValidCron(input.schedule);
    const config = this.validateConfig(input.connector, input.config);
    const s = await this.prisma.source.create({
      data: {
        name: input.name,
        connector: input.connector,
        type: TYPE_BY_CONNECTOR[input.connector],
        baseUrl: input.baseUrl ?? null,
        config: config as Prisma.InputJsonValue,
        schedule: input.schedule ?? null,
        defaultQuery: (input.defaultQuery ?? Prisma.DbNull) as Prisma.InputJsonValue,
      },
    });
    return this.toItem(s, 0);
  }

  async update(id: string, input: z.infer<typeof updateSourceSchema>) {
    const existing = await this.get(id);
    if (input.status && existing.status === 'blocked') {
      throw new BadRequestException({ code: 'SOURCE_BLOCKED', message: 'Unblock the source before changing its status' });
    }
    assertValidCron(input.schedule);
    const connector = input.connector ?? existing.connector;
    const data: Prisma.SourceUpdateInput = {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.connector !== undefined ? { connector, type: TYPE_BY_CONNECTOR[connector] } : {}),
      ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
      ...(input.config !== undefined ? { config: this.validateConfig(connector, input.config) as Prisma.InputJsonValue } : {}),
      ...(input.schedule !== undefined ? { schedule: input.schedule } : {}),
      ...(input.defaultQuery !== undefined ? { defaultQuery: (input.defaultQuery ?? Prisma.DbNull) as Prisma.InputJsonValue } : {}),
      ...(input.status ? { status: input.status } : {}),
    };
    const s = await this.prisma.source.update({ where: { id }, data });
    return this.toItem(s, await this.prisma.company.count({ where: { sourceId: id } }));
  }

  /** Called by the extractor when a source answers with a CAPTCHA or keeps refusing us. */
  async markBlocked(id: string, reason: string, url?: string): Promise<void> {
    const s = await this.get(id);
    if (s.status === 'blocked') return;
    await this.prisma.source.update({
      where: { id },
      data: { status: 'blocked', blockedReason: reason.slice(0, 500), blockedAt: new Date() },
    });
    await this.audit.record({ action: 'source.blocked', entity: 'Source', entityId: id, after: { reason, url } });
    await this.notifications.notifyPermission('sources:manage', {
      type: 'source_blocked',
      title: `Source blocked: ${s.name}`,
      body: `${reason}${url ? ` (${url})` : ''}. No bypass is attempted. Consider switching this source to a licensed data-provider API.`,
      link: '/sources',
    });
  }

  async unblock(id: string) {
    const s = await this.get(id);
    if (s.status !== 'blocked') throw new BadRequestException({ code: 'SOURCE_NOT_BLOCKED', message: 'This source is not blocked' });
    const updated = await this.prisma.source.update({
      where: { id },
      data: { status: 'paused', blockedReason: null, blockedAt: null },
    });
    return this.toItem(updated, await this.prisma.company.count({ where: { sourceId: id } }));
  }

  private validateConfig(connector: ConnectorKind, config: Record<string, unknown>): Record<string, unknown> {
    if (connector !== 'directory_crawler') return config;
    const parsed = directoryConfigSchema.safeParse(config);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'SOURCE_CONFIG_INVALID',
        message: 'Directory crawler settings are incomplete',
        errors: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    return parsed.data;
  }

  toItem(s: Source, leadCount: number): SourceItem {
    const q = jobQuerySchema.safeParse(s.defaultQuery);
    return {
      id: s.id,
      name: s.name,
      type: s.type,
      connector: s.connector,
      baseUrl: s.baseUrl,
      status: s.status,
      blockedReason: s.blockedReason,
      blockedAt: s.blockedAt?.toISOString() ?? null,
      schedule: s.schedule,
      defaultQuery: q.success ? (q.data as JobQuery) : null,
      config: (s.config as Record<string, unknown>) ?? {},
      lastRunAt: s.lastRunAt?.toISOString() ?? null,
      leadCount,
    };
  }
}
