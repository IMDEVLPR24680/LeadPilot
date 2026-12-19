import { BadRequestException, Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SERIES_METRICS, type AnalyticsOverview, type AnalyticsQuery, type AnalyticsSeries, type Rate, type SeriesMetric } from '@leadpilot/shared';
import { AppSettingsService } from '../automation/app-settings.service';
import { getEnv } from '../config/env';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';

const MAX_DAYS = 366;
const ROLLUP_MS = 60 * 60_000;
/** Late webhooks (opens, replies) can still change recent days, so the rollup redoes these. */
const ROLLUP_REDO_DAYS = 3;

export function rate(count: number, of: number): Rate {
  return { count, of, rate: of > 0 ? Math.round((count / of) * 10_000) / 10_000 : null };
}

/** The UTC instant of local midnight on `day` (YYYY-MM-DD) in `tz`. */
export function zonedMidnight(day: string, tz: string): Date {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  const offset = (t: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
        .formatToParts(new Date(t))
        .map((x) => [x.type, x.value]),
    );
    return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - t;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return new Date(t);
}

/** Today's date (YYYY-MM-DD) in `tz`. */
export function localToday(tz: string, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/**
 * Dashboard numbers (plan §3.2). Totals are counted live from the source tables for the
 * range, in the business time zone. Daily series come from `metrics_daily` for closed days
 * (filled on first request and by an hourly roll-up) and live for today.
 */
@Injectable()
export class AnalyticsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AnalyticsService.name);
  private timer?: NodeJS.Timeout;

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly settings: AppSettingsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.timer = setInterval(() => void this.rollup().catch((err: Error) => this.logger.error(`Metrics roll-up failed: ${err.message}`)), ROLLUP_MS);
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  private async range(q: AnalyticsQuery): Promise<{ start: Date; end: Date; tz: string }> {
    if (q.from > q.to) throw new BadRequestException({ code: 'RANGE_INVALID', message: '“From” is after “to”' });
    if (daysBetween(q.from, q.to).length > MAX_DAYS) throw new BadRequestException({ code: 'RANGE_TOO_LONG', message: `At most ${MAX_DAYS} days` });
    const tz = (await this.settings.get()).timeZone;
    const next = new Date(Date.parse(`${q.to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    return { start: zonedMidnight(q.from, tz), end: zonedMidnight(next, tz), tz };
  }

  async overview(q: AnalyticsQuery): Promise<AnalyticsOverview> {
    const { start, end, tz } = await this.range(q);
    const inRange = { gte: start, lt: end };
    const company: Prisma.CompanyWhereInput = q.industryId ? { industryId: q.industryId } : {};
    const recipientsBase = (channel: 'email' | 'whatsapp'): Prisma.CampaignRecipientWhereInput => ({
      sentAt: inRange,
      campaign: { channel, ...(q.campaignId ? { id: q.campaignId } : {}) },
      ...(q.industryId ? { contact: { company } } : {}),
    });

    // Extraction
    const jobs = await this.prisma.extractionJob.findMany({ where: { createdAt: inRange }, select: { status: true, statsJson: true } });
    const stat = (k: string) => jobs.reduce((n, j) => n + Number(((j.statsJson as Record<string, unknown>) ?? {})[k] ?? 0), 0);
    const finished = jobs.filter((j) => j.status === 'succeeded' || j.status === 'failed');
    const succeeded = jobs.filter((j) => j.status === 'succeeded').length;

    // Email
    const emailCounts = async (channel: 'email' | 'whatsapp', extra: Prisma.CampaignRecipientWhereInput) => this.prisma.campaignRecipient.count({ where: { ...recipientsBase(channel), ...extra } });
    const show = (ch: 'email' | 'whatsapp') => !q.channel || q.channel === ch;
    const [eSent, eDelivered, eOpened, eClicked, eReplied, eBounced, eComplained, eUnsub] = show('email')
      ? await Promise.all([
          emailCounts('email', {}),
          emailCounts('email', { deliveredAt: { not: null } }),
          emailCounts('email', { openedAt: { not: null } }),
          emailCounts('email', { clickedAt: { not: null } }),
          emailCounts('email', { repliedAt: { not: null } }),
          emailCounts('email', { bounced: true }),
          emailCounts('email', { complained: true }),
          emailCounts('email', { unsubscribed: true }),
        ])
      : [0, 0, 0, 0, 0, 0, 0, 0];

    // WhatsApp
    const [wSent, wDelivered, wRead, wReplied, wFailed, wOptOut] = show('whatsapp')
      ? await Promise.all([
          emailCounts('whatsapp', {}),
          emailCounts('whatsapp', { deliveredAt: { not: null } }),
          emailCounts('whatsapp', { readAt: { not: null } }),
          emailCounts('whatsapp', { repliedAt: { not: null } }),
          emailCounts('whatsapp', { status: 'failed' }),
          this.prisma.suppressionEntry.count({ where: { channel: 'whatsapp', reason: 'stop_keyword', createdAt: inRange } }),
        ])
      : [0, 0, 0, 0, 0, 0];
    const channelSettings = await this.prisma.sendingSettings.findUnique({ where: { id: 1 }, select: { defaultWaNumberId: true } });
    const waNumber = channelSettings?.defaultWaNumberId ? await this.prisma.waNumber.findUnique({ where: { id: channelSettings.defaultWaNumberId }, select: { qualityRating: true } }) : null;

    // CRO
    const convWhere: Prisma.ConversationWhereInput = {
      ...(q.channel ? { channel: q.channel } : {}),
      ...(q.campaignId ? { campaignId: q.campaignId } : {}),
      ...(q.industryId ? { contact: { company } } : {}),
    };
    const [conversations, engaged, aiReplies, escalated, handovers, qAgg] = await Promise.all([
      this.prisma.conversation.count({ where: { ...convWhere, createdAt: inRange } }),
      this.prisma.conversation.count({ where: { ...convWhere, lastInboundAt: inRange } }),
      this.prisma.message.count({ where: { aiGenerated: true, direction: 'outbound', createdAt: inRange, conversation: convWhere } }),
      this.prisma.conversation.findMany({ where: { ...convWhere, escalationReason: { not: null }, updatedAt: inRange }, select: { escalationReason: true } }),
      this.prisma.crmLead.count({ where: { createdAt: inRange, ...(q.industryId ? { company } : {}) } }),
      this.prisma.qualification.aggregate({ where: { qualifiedAt: inRange, conversation: convWhere }, _avg: { score: true }, _sum: { costUsd: true } }),
    ]);
    const reasons = new Map<string, number>();
    for (const e of escalated) {
      const r = (e.escalationReason ?? '').split(/[:(.]/)[0]!.trim().slice(0, 60) || 'Other';
      reasons.set(r, (reasons.get(r) ?? 0) + 1);
    }

    // Funnel (activity in the range, by distinct lead)
    const [leads, contacted, replied, qualified, won] = await Promise.all([
      this.prisma.company.count({ where: { ...company, createdAt: inRange } }),
      this.prisma.company.count({ where: { ...company, contacts: { some: { recipients: { some: { sentAt: inRange } } } } } }),
      this.prisma.company.count({ where: { ...company, contacts: { some: { conversations: { some: { lastInboundAt: inRange } } } } } }),
      this.prisma.company.count({ where: { ...company, crmLeads: { some: { createdAt: inRange } } } }),
      this.prisma.company.count({ where: { ...company, crmLeads: { some: { stage: 'won', updatedAt: inRange } } } }),
    ]);

    // Automation
    const runs = await this.prisma.automationRun.groupBy({ by: ['status'], where: { createdAt: inRange }, _count: { _all: true } });
    const runCount = (s: string) => runs.find((r) => r.status === s)?._count._all ?? 0;
    const skips = await this.prisma.automationRun.groupBy({ by: ['skipReason'], where: { createdAt: inRange, status: 'skipped' }, _count: { _all: true }, orderBy: { _count: { skipReason: 'desc' } }, take: 6 });

    // Campaigns
    const campaignRows = await this.prisma.$queryRaw<{ id: string; name: string; channel: string; sent: bigint; delivered: bigint; opened: bigint; clicked: bigint; replied: bigint; bounced: bigint }[]>`
      SELECT c.id, c.name, c.channel::text AS channel,
        COUNT(r.sent_at) AS sent, COUNT(r.delivered_at) AS delivered, COUNT(r.opened_at) AS opened,
        COUNT(r.clicked_at) AS clicked, COUNT(r.replied_at) AS replied, COUNT(*) FILTER (WHERE r.bounced) AS bounced
      FROM campaigns c JOIN campaign_recipients r ON r.campaign_id = c.id
      WHERE r.sent_at >= ${start} AND r.sent_at < ${end}
        ${q.channel ? Prisma.sql`AND c.channel = ${q.channel}::"Channel"` : Prisma.empty}
        ${q.campaignId ? Prisma.sql`AND c.id = ${q.campaignId}::uuid` : Prisma.empty}
      GROUP BY c.id ORDER BY sent DESC LIMIT 10`;

    return {
      range: { from: q.from, to: q.to, timeZone: tz },
      extraction: {
        jobs: jobs.length,
        succeeded,
        failed: jobs.filter((j) => j.status === 'failed').length,
        successRate: finished.length ? succeeded / finished.length : null,
        found: stat('discovered'),
        created: stat('created'),
        merged: stat('updated'),
        reviewQueue: await this.prisma.company.count({ where: { ...company, status: 'review' } }),
        blockedSources: await this.prisma.source.count({ where: { status: 'blocked' } }),
      },
      email: {
        sent: eSent,
        delivered: rate(eDelivered, eSent),
        // Of emails that didn't bounce: not every provider reports delivery.
        opened: rate(eOpened, eSent - eBounced),
        clicked: rate(eClicked, eSent - eBounced),
        replied: rate(eReplied, eSent - eBounced),
        bounced: rate(eBounced, eSent),
        complained: rate(eComplained, eSent),
        unsubscribed: rate(eUnsub, eSent),
      },
      whatsapp: { sent: wSent, delivered: rate(wDelivered, wSent), read: rate(wRead, wDelivered), replied: rate(wReplied, wSent), failed: rate(wFailed, wSent), optedOut: wOptOut, qualityRating: waNumber?.qualityRating ?? null },
      cro: {
        conversations,
        aiReplies,
        escalations: escalated.length,
        escalationReasons: [...reasons.entries()].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 6),
        handovers,
        qualificationRate: rate(handovers, engaged),
        averageScore: qAgg._avg.score === null ? null : Math.round(qAgg._avg.score),
        costUsd: Number(qAgg._sum.costUsd ?? 0),
      },
      funnel: [
        { step: 'New leads', count: leads },
        { step: 'Contacted', count: contacted },
        { step: 'Replied', count: replied },
        { step: 'Qualified', count: qualified },
        { step: 'Won', count: won },
      ],
      automation: {
        runs: runs.reduce((n, r) => n + r._count._all, 0),
        done: runCount('done') + runCount('dry_run'),
        skipped: runCount('skipped'),
        failed: runCount('failed'),
        dead: runCount('dead'),
        skipReasons: skips.map((s) => ({ reason: s.skipReason ?? 'Unknown', count: s._count._all })),
      },
      campaigns: campaignRows.map((r) => ({ id: r.id, name: r.name, channel: r.channel, sent: Number(r.sent), delivered: Number(r.delivered), opened: Number(r.opened), clicked: Number(r.clicked), replied: Number(r.replied), bounced: Number(r.bounced) })),
      generatedAt: new Date().toISOString(),
    };
  }

  // ── Daily series ─────────────────────────────────────────────────────────

  async series(q: AnalyticsQuery): Promise<AnalyticsSeries> {
    const { tz } = await this.range(q);
    const days = daysBetween(q.from, q.to);
    const today = localToday(tz);
    const industry = q.industryId ?? '';
    const values = new Map<string, number>();
    const key = (day: string, metric: string) => `${day}|${metric}`;

    // Campaign or channel filters are not cached: those are computed live.
    const cacheable = !q.campaignId && !q.channel;
    const closed = days.filter((d) => d < today);
    if (cacheable && closed.length) {
      const rows = await this.prisma.metricDaily.findMany({ where: { day: { gte: new Date(`${closed[0]}T00:00:00Z`), lte: new Date(`${closed.at(-1)}T00:00:00Z`) }, industryId: industry, channel: '' } });
      for (const r of rows) values.set(key(r.day.toISOString().slice(0, 10), r.metric), r.value);
    }
    const missing = days.filter((d) => !cacheable || d >= today || !SERIES_METRICS.every((m) => values.has(key(d, m))));
    if (missing.length) {
      const computed = await this.compute(missing[0]!, missing.at(-1)!, tz, q);
      for (const d of missing) for (const m of SERIES_METRICS) values.set(key(d, m), computed.get(key(d, m)) ?? 0);
      if (cacheable) await this.store(missing.filter((d) => d < today), industry, values);
    }
    const series = Object.fromEntries(SERIES_METRICS.map((m) => [m, days.map((d) => values.get(key(d, m)) ?? 0)])) as Record<SeriesMetric, number[]>;
    return { days, series };
  }

  /** Counts per local day, straight from the source tables. */
  private async compute(from: string, to: string, tz: string, q: AnalyticsQuery): Promise<Map<string, number>> {
    const start = zonedMidnight(from, tz);
    const end = zonedMidnight(new Date(Date.parse(`${to}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10), tz);
    const local = (col: Prisma.Sql) => Prisma.sql`to_char((${col} AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD')`;
    const ind = q.industryId ? Prisma.sql`AND co.industry_id = ${q.industryId}::uuid` : Prisma.empty;
    const camp = q.campaignId ? Prisma.sql`AND ca.id = ${q.campaignId}::uuid` : Prisma.empty;
    const out = new Map<string, number>();
    const add = (metric: string, rows: { d: string; n: bigint }[]) => rows.forEach((r) => out.set(`${r.d}|${metric}`, Number(r.n)));

    if (!q.channel && !q.campaignId) {
      add('leads_created', await this.prisma.$queryRaw`SELECT ${local(Prisma.sql`co.created_at`)} AS d, COUNT(*) AS n FROM companies co WHERE co.created_at >= ${start} AND co.created_at < ${end} ${ind} GROUP BY d`);
      add('qualified', await this.prisma.$queryRaw`SELECT ${local(Prisma.sql`l.created_at`)} AS d, COUNT(*) AS n FROM crm_leads l JOIN companies co ON co.id = l.company_id WHERE l.created_at >= ${start} AND l.created_at < ${end} ${ind} GROUP BY d`);
    }
    const recipients = async (metric: string, channel: 'email' | 'whatsapp', col: string) => {
      if (q.channel && q.channel !== channel) return;
      const c = Prisma.raw(`r.${col}`);
      add(
        metric,
        await this.prisma.$queryRaw`
          SELECT ${local(c)} AS d, COUNT(*) AS n FROM campaign_recipients r
          JOIN campaigns ca ON ca.id = r.campaign_id JOIN contacts ct ON ct.id = r.contact_id JOIN companies co ON co.id = ct.company_id
          WHERE ca.channel = ${channel}::"Channel" AND ${c} >= ${start} AND ${c} < ${end} ${ind} ${camp} GROUP BY d`,
      );
    };
    await recipients('email_sent', 'email', 'sent_at');
    await recipients('email_opened', 'email', 'opened_at');
    await recipients('email_replied', 'email', 'replied_at');
    await recipients('wa_sent', 'whatsapp', 'sent_at');
    await recipients('wa_replied', 'whatsapp', 'replied_at');
    return out;
  }

  private async store(days: string[], industryId: string, values: Map<string, number>): Promise<void> {
    for (const d of days) {
      for (const m of SERIES_METRICS) {
        const day = new Date(`${d}T00:00:00Z`);
        const value = values.get(`${d}|${m}`) ?? 0;
        await this.prisma.metricDaily.upsert({ where: { day_metric_channel_industryId: { day, metric: m, channel: '', industryId } }, create: { day, metric: m, channel: '', industryId, value }, update: { value } });
      }
    }
  }

  /** Hourly: redo the last few closed days (late webhooks), then fill the last 90 days if missing. */
  async rollup(): Promise<void> {
    const tz = (await this.settings.get()).timeZone;
    const today = localToday(tz);
    const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    await this.prisma.metricDaily.deleteMany({ where: { day: { gte: new Date(`${back(ROLLUP_REDO_DAYS)}T00:00:00Z`) } } });
    await this.series({ from: back(90), to: back(1) });
  }

  /** Staff "recompute": drops cached days in the range so the next request counts them again. */
  async rebuild(q: AnalyticsQuery): Promise<void> {
    await this.prisma.metricDaily.deleteMany({ where: { day: { gte: new Date(`${q.from}T00:00:00Z`), lte: new Date(`${q.to}T00:00:00Z`) } } });
  }
}
