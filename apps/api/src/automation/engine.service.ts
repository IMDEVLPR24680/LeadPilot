import { Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { Prisma, type AutomationRule } from '@prisma/client';
import { Worker } from 'bullmq';
import { checkConditions, type ConditionGroup } from '@leadpilot/shared';
import { AuditService } from '../audit/audit.service';
import { getEnv } from '../config/env';
import { bullConnection } from '../messaging/send.queue';
import { REDIS } from '../redis/redis.module';
import { withRedisLock } from '../redis/lock';
import type Redis from 'ioredis';
import { NotificationsService } from '../notifications/notifications.service';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { AutomationActions, WaitError, type ActionResult } from './actions.service';
import { AppSettingsService } from './app-settings.service';
import { AUTOMATION_JOB_OPTIONS, AUTOMATION_QUEUE, AutomationQueue, type AutomationJob } from './automation.queue';
import { loadSubject, type Subject } from './facts';
import { MAX_DEPTH, NO_RESPONSE_LOOKBACK_DAYS, lastTick, noResponseKey, parseRule } from './rules';

const EVENT_POLL_MS = 5_000;
const SWEEP_MS = 15 * 60_000;
/** 'No reply' sweep: conversations read per page, and how long one sweep may work (its lock lasts SWEEP_MS). */
const SWEEP_BATCH = 1000;
const SWEEP_BUDGET_MS = 5 * 60_000;
const TICK_MS = 60_000;
/** Time rules: leads read per page, and how long one tick may work before the next continues. */
const TIME_RULE_BATCH = 500;
/** Leads whose conditions are checked at the same time when runs are created in bulk. */
const CONDITION_CONCURRENCY = 16;
const TIME_RULE_BUDGET_MS = 45_000;
/** A feeder's lock outlives a slow run (a big sweep) so a second worker can't start it meanwhile. */
const LOCK_MIN_MS = 10 * 60_000;

/**
 * The rule engine (brief §6.5, plan §2). Three feeders create runs, one per rule and
 * dedupe key, so nothing fires twice:
 *  - the outbox poller (event rules),
 *  - the "no reply" sweep (every 15 min),
 *  - the cron tick (time rules, in the business time zone).
 * The worker then checks conditions against fresh data and does the actions.
 */
@Injectable()
export class AutomationEngine implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AutomationEngine.name);
  private timers: NodeJS.Timeout[] = [];
  private worker?: Worker<AutomationJob>;
  private busy = new Set<string>();

  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly queue: AutomationQueue,
    private readonly actions: AutomationActions,
    private readonly settings: AppSettingsService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap(): void {
    if (!getEnv().RUN_WORKERS) return;
    this.worker = new Worker<AutomationJob>(AUTOMATION_QUEUE, async (job) => this.execute(job.data.runId, job.attemptsMade + 1), { connection: bullConnection(), concurrency: 4 });
    this.worker.on('failed', (job, err) => {
      if (job && job.attemptsMade >= (job.opts.attempts ?? AUTOMATION_JOB_OPTIONS.attempts ?? 1)) void this.deadLetter(job.data.runId, err.message);
    });
    this.every('events', EVENT_POLL_MS, () => this.processEvents());
    this.every('no-response', SWEEP_MS, () => this.sweepNoResponse());
    this.every('time-rules', TICK_MS, () => this.tickTimeRules());
  }

  async onModuleDestroy(): Promise<void> {
    this.timers.forEach(clearInterval);
    await this.worker?.close().catch(() => undefined);
  }

  /** Runs a feeder every `ms`; a Redis lock keeps it to one worker at a time across instances. */
  private every(name: string, ms: number, fn: () => Promise<unknown>): void {
    this.timers.push(
      setInterval(() => {
        if (this.busy.has(name)) return;
        this.busy.add(name);
        withRedisLock(this.redis, `lp:lock:automation:${name}`, Math.max(ms, LOCK_MIN_MS), fn)
          .catch((err: Error) => this.logger.error(`Automation feeder failed: ${err.message}`))
          .finally(() => this.busy.delete(name));
      }, ms),
    );
  }

  private async activeRules(type: 'event' | 'time'): Promise<AutomationRule[]> {
    return this.prisma.automationRule.findMany({ where: { active: true, triggerType: type } });
  }

  // ── Feeders ──────────────────────────────────────────────────────────────

  /** Reads new outbox rows. While automation is paused, events are marked read and dropped. */
  async processEvents(limit = 200): Promise<number> {
    const events = await this.prisma.automationEvent.findMany({ where: { processedAt: null }, orderBy: { createdAt: 'asc' }, take: limit });
    if (!events.length) return 0;
    const paused = (await this.settings.get()).automationPaused;
    const rules = paused ? [] : (await this.activeRules('event')).map((r) => ({ row: r, parsed: parseRule(r) }));
    let created = 0;
    for (const e of events) {
      if (e.depth < MAX_DEPTH) {
        for (const { row, parsed } of rules) {
          if (!parsed || parsed.trigger.type !== 'event' || parsed.trigger.event !== e.type) continue;
          const run = await this.createRun(row.id, e.id, { companyId: e.companyId, contactId: e.contactId, conversationId: e.conversationId, campaignId: e.campaignId }, { eventId: e.id, depth: e.depth, conditions: parsed.conditions });
          if (run) created++;
        }
      }
      await this.prisma.automationEvent.update({ where: { id: e.id }, data: { processedAt: new Date() } });
    }
    return created;
  }

  /** "No reply for X days": fires once per conversation per message we sent (plan §2.1). */
  async sweepNoResponse(now = new Date(), budgetMs = SWEEP_BUDGET_MS): Promise<number> {
    if ((await this.settings.get()).automationPaused) return 0;
    const deadline = Date.now() + budgetMs;
    let created = 0;
    for (const row of await this.activeRules('event')) {
      const parsed = parseRule(row);
      if (!parsed || parsed.trigger.type !== 'event' || parsed.trigger.event !== 'lead.no_response') continue;
      const days = parsed.trigger.days ?? 3;
      const until = new Date(now.getTime() - days * 86_400_000);
      const from = new Date(until.getTime() - NO_RESPONSE_LOOKBACK_DAYS * 86_400_000);
      // Every due conversation, a page at a time (P6: previously the same first 1,000 every sweep).
      let after: string | undefined;
      for (;;) {
        const page = await this.prisma.conversation.findMany({
          where: {
            lastOutboundAt: { lte: until, gte: from },
            status: { notIn: ['opted_out', 'closed'] },
            ...(parsed.trigger.channel ? { channel: parsed.trigger.channel } : {}),
            OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: this.prisma.conversation.fields.lastOutboundAt } }],
            ...(after ? { id: { gt: after } } : {}),
          },
          select: { id: true, contactId: true, campaignId: true, lastOutboundAt: true },
          orderBy: { id: 'asc' },
          take: SWEEP_BATCH,
        });
        if (!page.length) break;
        // Conversations already handled for this silence are skipped with one lookup per page.
        const keys = page.map((c) => noResponseKey(c.id, c.lastOutboundAt!));
        const handled = new Set(
          (await this.prisma.automationRun.findMany({ where: { ruleId: row.id, dedupeKey: { in: keys } }, select: { dedupeKey: true } })).map((r) => r.dedupeKey),
        );
        const due = page
          .map((c) => ({ key: noResponseKey(c.id, c.lastOutboundAt!), refs: { contactId: c.contactId, conversationId: c.id, campaignId: c.campaignId } }))
          .filter((c) => !handled.has(c.key));
        created += await this.createRuns(row.id, due, parsed.conditions);
        after = page.at(-1)!.id;
        // Past the budget, the next sweep starts over; handled conversations then cost only the lookup.
        if (page.length < SWEEP_BATCH || Date.now() > deadline) break;
      }
    }
    return created;
  }

  /** Time rules: when the cron has ticked since the last check, one run per matching lead. */
  /**
   * Time rules. A fire covers every matching lead: the rule keeps the tick it is working
   * through and the last company id reached, and each tick continues from there for up to
   * `budgetMs` (P6; previously at most 500 leads per fire). A newer fire waits until the
   * current one is finished; fires missed meanwhile are skipped, not replayed.
   */
  async tickTimeRules(now = new Date(), budgetMs = TIME_RULE_BUDGET_MS): Promise<number> {
    const app = await this.settings.get();
    if (app.automationPaused) return 0;
    const deadline = Date.now() + budgetMs;
    let created = 0;
    for (const row of await this.activeRules('time')) {
      const parsed = parseRule(row);
      if (!parsed || parsed.trigger.type !== 'time') continue;
      let tick = row.pendingTick;
      let cursor = row.pendingCursor;
      if (!tick) {
        try {
          tick = lastTick(parsed.trigger.cron, app.timeZone, now);
        } catch {
          continue;
        }
        // Switching a rule on doesn't replay ticks from before it was on.
        const since = row.lastFiredAt ?? row.updatedAt;
        if (tick <= since) continue;
        cursor = null;
        await this.prisma.automationRule.update({ where: { id: row.id }, data: { lastFiredAt: tick, pendingTick: tick, pendingCursor: null } });
      }
      while (Date.now() < deadline) {
        const companies = await this.prisma.company.findMany({
          where: { ...prefilter(parsed.conditions), status: { not: 'do_not_contact' }, ...(cursor ? { id: { gt: cursor } } : {}) },
          select: { id: true },
          orderBy: { id: 'asc' },
          take: TIME_RULE_BATCH,
        });
        created += await this.createRuns(
          row.id,
          companies.map((c) => ({ key: `${tick.toISOString()}:${c.id}`, refs: { companyId: c.id } })),
          parsed.conditions,
        );
        const done = companies.length < TIME_RULE_BATCH;
        cursor = done ? null : companies[companies.length - 1]!.id;
        await this.prisma.automationRule.update({ where: { id: row.id }, data: done ? { pendingTick: null, pendingCursor: null } : { pendingCursor: cursor } });
        if (done) break;
      }
      if (Date.now() >= deadline) break;
    }
    return created;
  }

  /**
   * One run per (rule, key); a duplicate is silently ignored. Leads that don't match the
   * conditions get no run (and no log line); the worker checks them again before acting.
   */
  private async createRun(ruleId: string, dedupeKey: string, refs: Partial<Subject>, extra: { eventId?: string; depth?: number; conditions?: ConditionGroup } = {}): Promise<string | null> {
    if (extra.conditions?.conditions.length) {
      const loaded = await loadSubject(this.prisma, refs);
      if (!loaded || !checkConditions(extra.conditions, loaded.facts)) return null;
    }
    try {
      const run = await this.prisma.automationRun.create({
        data: {
          ruleId,
          dedupeKey,
          eventId: extra.eventId ?? null,
          depth: extra.depth ?? 0,
          companyId: refs.companyId ?? null,
          contactId: refs.contactId ?? null,
          conversationId: refs.conversationId ?? null,
          campaignId: refs.campaignId ?? null,
        },
      });
      await this.queue.add(run.id);
      return run.id;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
      throw err;
    }
  }

  /**
   * createRun for a page of leads (P6: one at a time reached about 50 a second): conditions are
   * checked a few at a time, then one INSERT for the page (duplicates skipped) and one queue call.
   */
  private async createRuns(ruleId: string, items: { key: string; refs: Partial<Subject> }[], conditions?: ConditionGroup): Promise<number> {
    let keep = items;
    if (conditions?.conditions.length) {
      const ok = new Array<boolean>(items.length).fill(false);
      for (let i = 0; i < items.length; i += CONDITION_CONCURRENCY) {
        await Promise.all(
          items.slice(i, i + CONDITION_CONCURRENCY).map(async (it, j) => {
            const loaded = await loadSubject(this.prisma, it.refs);
            ok[i + j] = !!loaded && checkConditions(conditions, loaded.facts);
          }),
        );
      }
      keep = items.filter((_, i) => ok[i]);
    }
    if (!keep.length) return 0;
    const rows = await this.prisma.automationRun.createManyAndReturn({
      data: keep.map((it) => ({
        ruleId,
        dedupeKey: it.key,
        companyId: it.refs.companyId ?? null,
        contactId: it.refs.contactId ?? null,
        conversationId: it.refs.conversationId ?? null,
        campaignId: it.refs.campaignId ?? null,
      })),
      skipDuplicates: true,
      select: { id: true },
    });
    await this.queue.addMany(rows.map((r) => r.id));
    return rows.length;
  }

  // ── Worker ───────────────────────────────────────────────────────────────

  /** Runs one rule for one lead. Throws to retry (BullMQ backoff); WaitError re-queues for later. */
  async execute(runId: string, attempt = 1): Promise<void> {
    const run = await this.prisma.automationRun.findUnique({ where: { id: runId }, include: { rule: true } });
    if (!run || !['queued', 'running', 'failed'].includes(run.status)) return;
    const finish = (status: 'done' | 'skipped' | 'dry_run', data: { skipReason?: string; log?: unknown[] } = {}) =>
      this.prisma.automationRun.update({
        where: { id: run.id },
        data: { status, skipReason: data.skipReason ?? null, error: null, finishedAt: new Date(), ...(data.log ? { log: data.log as Prisma.InputJsonValue } : {}) },
      });

    if ((await this.settings.get()).automationPaused) return void (await finish('skipped', { skipReason: 'Automation is paused' }));
    if (!run.rule.active) return void (await finish('skipped', { skipReason: 'The rule was switched off' }));
    const parsed = parseRule(run.rule);
    if (!parsed) return void (await finish('skipped', { skipReason: 'The rule is invalid: open and save it again' }));

    await this.prisma.automationRun.update({ where: { id: run.id }, data: { status: 'running', attempts: attempt } });
    const loaded = await loadSubject(this.prisma, run);
    if (!loaded) return void (await finish('skipped', { skipReason: 'The lead no longer exists' }));
    if (!checkConditions(parsed.conditions, loaded.facts)) return void (await finish('skipped', { skipReason: 'Conditions not met' }));

    // Actions run in order; earlier results are kept so a retry doesn't repeat them.
    const log = (Array.isArray(run.log) ? run.log : []) as { index: number; action: string; result: string; note: string; at: string }[];
    const doneIdx = new Set(log.filter((l) => l.result !== 'failed').map((l) => l.index));
    const dryRun = run.rule.dryRun;
    for (const [index, action] of parsed.actions.entries()) {
      if (doneIdx.has(index)) continue;
      let result: ActionResult;
      try {
        result = await this.actions.run(action, { run, ruleName: run.rule.name, subject: loaded.subject, dryRun });
      } catch (err) {
        if (err instanceof WaitError) {
          await this.prisma.automationRun.update({ where: { id: run.id }, data: { status: 'queued', skipReason: err.message, log: log as Prisma.InputJsonValue } });
          await this.queue.add(run.id, err.delayMs, `wait-${Date.now()}`);
          return;
        }
        await this.prisma.automationRun.update({ where: { id: run.id }, data: { status: 'failed', error: (err as Error).message.slice(0, 500), log: log as Prisma.InputJsonValue } });
        throw err;
      }
      log.push({ index, action: action.type, result: result.result, note: result.note, at: new Date().toISOString() });
      await this.audit.record({
        actor: { type: 'system' },
        action: `automation.${action.type}`,
        entity: 'automation_run',
        entityId: run.id,
        after: { rule: run.rule.name, ruleId: run.ruleId, companyId: loaded.subject.companyId, result: result.result, note: result.note },
      });
      // A skipped send means the rest of the rule (e.g. "notify") still runs.
    }
    const anyDone = log.some((l) => l.result === 'done');
    const status = dryRun ? 'dry_run' : anyDone ? 'done' : 'skipped';
    await finish(status, { log, skipReason: status === 'skipped' ? (log.map((l) => l.note).join('; ').slice(0, 300) || 'Nothing to do') : undefined });
    await this.prisma.automationRule.update({ where: { id: run.ruleId }, data: { lastRunAt: new Date() } });
  }

  /** Brief §6.5: the dead-letter queue. The run stays visible in the console, where staff can retry it. */
  private async deadLetter(runId: string, error: string): Promise<void> {
    const run = await this.prisma.automationRun.update({ where: { id: runId }, data: { status: 'dead', error: error.slice(0, 500), finishedAt: new Date() }, include: { rule: { select: { name: true } } } });
    await this.notifications.notifyPermission('automation:manage', {
      type: 'automation_failed',
      title: `The rule “${run.rule.name}” failed after ${AUTOMATION_JOB_OPTIONS.attempts} tries`,
      body: error.slice(0, 200),
      link: `/automation?tab=runs&status=dead`,
    });
  }

  /** Staff retry of a failed or dead run. */
  async retry(runId: string): Promise<void> {
    await this.prisma.automationRun.update({ where: { id: runId }, data: { status: 'queued', error: null, finishedAt: null } });
    await this.queue.add(runId, 0, `retry-${Date.now()}`);
  }
}

/** The DB-side part of a rule's conditions, so time rules don't load every lead. Only narrows ("all" rules only). */
export function prefilter(group: { match: 'all' | 'any'; conditions: { field: string; op: string; value?: unknown }[] }): Prisma.CompanyWhereInput {
  if (group.match !== 'all') return {};
  const where: Prisma.CompanyWhereInput[] = [];
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : v === undefined ? [] : [String(v)]);
  for (const c of group.conditions) {
    const cols: Record<string, 'industryId' | 'sourceId' | 'status' | 'country' | 'city'> = { industry: 'industryId', source: 'sourceId', lead_status: 'status', country: 'country', city: 'city' };
    const col = cols[c.field];
    if (col && (c.op === 'is' || c.op === 'in')) {
      if (col === 'city') where.push({ city: { in: list(c.value), mode: 'insensitive' } });
      else if (col === 'country') where.push({ country: { in: list(c.value).map((v) => v.toUpperCase()) } });
      else where.push({ [col]: { in: list(c.value) } } as Prisma.CompanyWhereInput);
    }
    if (c.field === 'tags' && (c.op === 'is' || c.op === 'in')) where.push({ tags: { hasSome: list(c.value).map((v) => v.toLowerCase()) } });
  }
  return where.length ? { AND: where } : {};
}
