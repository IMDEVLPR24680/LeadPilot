import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, type AutomationRule } from '@prisma/client';
import {
  checkConditions,
  describeRule,
  type AppSettingsItem,
  type AutomationPreview,
  type AutomationRuleInput,
  type AutomationRuleItem,
  type AutomationRunItem,
  type AutomationRunStatusValue,
} from '@leadpilot/shared';
import type { z } from 'zod';
import type { automationRunQuerySchema } from '@leadpilot/shared';
import type { AuthUser } from '../rbac/decorators';
import { PRISMA } from '../prisma/prisma.module';
import type { AppPrismaClient } from '../prisma/prisma.extension';
import { AppSettingsService, validTimeZone } from './app-settings.service';
import { AutomationEngine, prefilter } from './engine.service';
import { loadSubject } from './facts';
import { NO_RESPONSE_LOOKBACK_DAYS, parseRule, validCron, type ParsedRule } from './rules';

const PREVIEW_SAMPLE = 200;

/** Rules, the run log and automation settings for the console (plan §3, §5). */
@Injectable()
export class AutomationService {
  constructor(
    @Inject(PRISMA) private readonly prisma: AppPrismaClient,
    private readonly settings: AppSettingsService,
    private readonly engine: AutomationEngine,
  ) {}

  // ── Rules ────────────────────────────────────────────────────────────────

  async list(): Promise<AutomationRuleItem[]> {
    const rows = await this.prisma.automationRule.findMany({ orderBy: [{ active: 'desc' }, { createdAt: 'asc' }], include: { createdBy: { select: { id: true, name: true } } } });
    const since = new Date(Date.now() - 7 * 86_400_000);
    const counts = await this.prisma.automationRun.groupBy({ by: ['ruleId', 'status'], where: { createdAt: { gte: since } }, _count: { _all: true } });
    const errors = await this.prisma.automationRun.findMany({
      where: { status: { in: ['failed', 'dead'] }, createdAt: { gte: since } },
      orderBy: { createdAt: 'desc' },
      distinct: ['ruleId'],
      select: { ruleId: true, error: true },
    });
    return rows.map((r) => {
      const c = (s: AutomationRunStatusValue) => counts.find((x) => x.ruleId === r.id && x.status === s)?._count._all ?? 0;
      return this.item(r, { done: c('done') + c('dry_run'), skipped: c('skipped'), failed: c('failed'), dead: c('dead') }, errors.find((e) => e.ruleId === r.id)?.error ?? null);
    });
  }

  async get(id: string): Promise<AutomationRuleItem> {
    return (await this.list()).find((r) => r.id === id) ?? this.notFound();
  }

  async create(user: AuthUser, input: AutomationRuleInput): Promise<AutomationRuleItem> {
    await this.validate(input);
    const row = await this.prisma.automationRule.create({ data: { ...this.data(input), active: false, createdById: user.id } });
    return this.get(row.id);
  }

  async update(id: string, input: Partial<AutomationRuleInput>): Promise<AutomationRuleItem> {
    const row = await this.row(id);
    const current = this.parsedOrThrow(row);
    const merged: AutomationRuleInput = {
      name: input.name ?? row.name,
      description: input.description !== undefined ? input.description : row.description,
      trigger: input.trigger ?? current.trigger,
      conditions: input.conditions ?? current.conditions,
      actions: input.actions ?? current.actions,
      dryRun: input.dryRun ?? row.dryRun,
    };
    await this.validate(merged);
    // A changed schedule starts from now, not from old ticks.
    await this.prisma.automationRule.update({ where: { id }, data: { ...this.data(merged), ...(input.trigger ? { lastFiredAt: new Date(), pendingTick: null, pendingCursor: null } : {}) } });
    return this.get(id);
  }

  async setActive(id: string, active: boolean): Promise<AutomationRuleItem> {
    const row = await this.row(id);
    if (active) this.parsedOrThrow(row);
    await this.prisma.automationRule.update({ where: { id }, data: { active, pendingTick: null, pendingCursor: null, ...(active ? { lastFiredAt: new Date() } : {}) } });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.row(id);
    await this.prisma.automationRule.delete({ where: { id } });
  }

  /** How many leads the rule's conditions match now (a sample for event rules). Changes nothing. */
  async preview(input: AutomationRuleInput): Promise<AutomationPreview> {
    await this.validate(input);
    const { trigger, conditions } = input;
    let refs: { companyId?: string; conversationId?: string }[];
    let note: string;
    if (trigger.type === 'event' && trigger.event === 'lead.no_response') {
      const days = trigger.days ?? 3;
      const until = new Date(Date.now() - days * 86_400_000);
      const rows = await this.prisma.conversation.findMany({
        where: {
          lastOutboundAt: { lte: until, gte: new Date(until.getTime() - NO_RESPONSE_LOOKBACK_DAYS * 86_400_000) },
          status: { notIn: ['opted_out', 'closed'] },
          ...(trigger.channel ? { channel: trigger.channel } : {}),
          OR: [{ lastInboundAt: null }, { lastInboundAt: { lt: this.prisma.conversation.fields.lastOutboundAt } }],
        },
        select: { id: true },
        take: PREVIEW_SAMPLE,
      });
      refs = rows.map((r) => ({ conversationId: r.id }));
      note = `Conversations with no reply for ${days}+ days (up to ${days + NO_RESPONSE_LOOKBACK_DAYS}) that match the conditions now. Each fires once per message we sent.`;
    } else if (trigger.type === 'time') {
      const rows = await this.prisma.company.findMany({ where: { ...prefilter(conditions), status: { not: 'do_not_contact' } }, select: { id: true }, orderBy: { createdAt: 'desc' }, take: PREVIEW_SAMPLE });
      refs = rows.map((r) => ({ companyId: r.id }));
      note = `Leads that would be picked on the next tick (up to 500 per tick; checked here: the latest ${PREVIEW_SAMPLE}).`;
    } else {
      const rows = await this.prisma.company.findMany({ select: { id: true }, orderBy: { updatedAt: 'desc' }, take: PREVIEW_SAMPLE });
      refs = rows.map((r) => ({ companyId: r.id }));
      note = `Of the ${PREVIEW_SAMPLE} most recently changed leads, how many match the conditions if the event happened to them now.`;
    }
    const examples: AutomationPreview['examples'] = [];
    let matching = 0;
    for (const ref of refs) {
      const loaded = await loadSubject(this.prisma, ref);
      if (!loaded || !checkConditions(conditions, loaded.facts)) continue;
      matching++;
      if (examples.length < 5) {
        const c = await this.prisma.company.findUnique({ where: { id: loaded.subject.companyId! }, select: { id: true, name: true } });
        if (c) examples.push({ companyId: c.id, name: c.name });
      }
    }
    return { matching, checked: refs.length, examples, note };
  }

  // ── Runs ─────────────────────────────────────────────────────────────────

  async runs(q: z.infer<typeof automationRunQuerySchema>): Promise<{ items: AutomationRunItem[]; total: number; page: number; pageSize: number }> {
    const where: Prisma.AutomationRunWhereInput = {
      ...(q.ruleId ? { ruleId: q.ruleId } : {}),
      ...(q.status ? { status: q.status } : {}),
      ...(q.companyId ? { companyId: q.companyId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.automationRun.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { rule: { select: { id: true, name: true } } } }),
      this.prisma.automationRun.count({ where }),
    ]);
    const companyIds = [...new Set(rows.map((r) => r.companyId).filter((x): x is string => !!x))];
    const companies = companyIds.length ? await this.prisma.company.findMany({ where: { id: { in: companyIds } }, select: { id: true, name: true } }) : [];
    return {
      items: rows.map((r) => ({
        id: r.id,
        rule: r.rule,
        status: r.status,
        skipReason: r.skipReason,
        error: r.error,
        attempts: r.attempts,
        company: companies.find((c) => c.id === r.companyId) ?? null,
        conversationId: r.conversationId,
        log: ((Array.isArray(r.log) ? r.log : []) as { action: string; result: string; note: string; at: string }[]).map((l) => ({ action: l.action, result: `${l.result}: ${l.note}`, at: l.at })),
        createdAt: r.createdAt.toISOString(),
        finishedAt: r.finishedAt?.toISOString() ?? null,
      })),
      total,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async retry(id: string): Promise<void> {
    const run = await this.prisma.automationRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND', message: 'Run not found' });
    if (run.status !== 'failed' && run.status !== 'dead') throw new BadRequestException({ code: 'RUN_NOT_FAILED', message: 'Only failed runs can be retried' });
    await this.engine.retry(id);
  }

  async dismiss(id: string): Promise<void> {
    const run = await this.prisma.automationRun.findUnique({ where: { id } });
    if (!run) throw new NotFoundException({ code: 'RUN_NOT_FOUND', message: 'Run not found' });
    if (run.status !== 'failed' && run.status !== 'dead') throw new BadRequestException({ code: 'RUN_NOT_FAILED', message: 'Only failed runs can be dismissed' });
    await this.prisma.automationRun.update({ where: { id }, data: { status: 'dismissed', finishedAt: new Date() } });
  }

  /** Runs the feeders now instead of waiting for their timers (console "Check now", tests, demo). */
  async processNow(): Promise<{ events: number; noResponse: number; time: number }> {
    let events = 0;
    // Drain a backlog in batches (at most 10,000 events per call).
    for (let i = 0; i < 50 && (await this.prisma.automationEvent.count({ where: { processedAt: null } })); i++) events += await this.engine.processEvents();
    return { events, noResponse: await this.engine.sweepNoResponse(), time: await this.engine.tickTimeRules() };
  }

  // ── Settings ─────────────────────────────────────────────────────────────

  settingsItem(): Promise<AppSettingsItem> {
    return this.settings.item();
  }

  async updateSettings(input: AppSettingsItem): Promise<AppSettingsItem> {
    if (!validTimeZone(input.timeZone)) throw new BadRequestException({ code: 'TIMEZONE_INVALID', message: 'Unknown time zone (use an IANA name like Asia/Karachi)' });
    return this.settings.update(input);
  }

  // ── Helpers ──────────────────────────────────────────────────────────────

  private item(r: AutomationRule & { createdBy: { id: string; name: string } | null }, runs7d: AutomationRuleItem['runs7d'], lastError: string | null): AutomationRuleItem {
    const parsed = parseRule(r);
    const trigger = parsed?.trigger ?? ({ type: 'event', event: 'lead.created' } as const);
    const conditions = parsed?.conditions ?? { match: 'all' as const, conditions: [] };
    const actions = parsed?.actions ?? [];
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      trigger,
      conditions,
      actions,
      active: r.active,
      dryRun: r.dryRun,
      summary: parsed ? describeRule(parsed) : 'This rule is invalid: open and save it again.',
      createdBy: r.createdBy,
      lastRunAt: r.lastRunAt?.toISOString() ?? null,
      runs7d,
      lastError,
      createdAt: r.createdAt.toISOString(),
    };
  }

  private data(input: AutomationRuleInput) {
    const { type, ...config } = input.trigger;
    return {
      name: input.name,
      description: input.description ?? null,
      triggerType: type,
      triggerConfig: config as Prisma.InputJsonValue,
      conditionsJson: input.conditions as unknown as Prisma.InputJsonValue,
      actionsJson: input.actions as unknown as Prisma.InputJsonValue,
      dryRun: input.dryRun,
    };
  }

  /** Checks what zod can't: the schedule and that referenced templates, users, groups and campaigns exist. */
  private async validate(input: AutomationRuleInput): Promise<void> {
    const bad = (message: string, code = 'RULE_INVALID') => {
      throw new BadRequestException({ code, message });
    };
    const tz = (await this.settings.get()).timeZone;
    if (input.trigger.type === 'time' && !validCron(input.trigger.cron, tz)) bad('The schedule is not a valid 5-field cron expression', 'SCHEDULE_INVALID');
    if (input.trigger.type === 'event' && input.trigger.event !== 'lead.no_response' && (input.trigger.days || input.trigger.channel)) bad('Days and channel only apply to “No reply for some days”');
    for (const a of input.actions) {
      if (a.type === 'send_template') {
        const t = await this.prisma.template.findUnique({ where: { id: a.templateId }, select: { channel: true } });
        if (!t) bad('Template not found');
        if (t!.channel !== a.channel) bad('The template is for another channel');
      }
      if (a.type === 'assign') {
        if (!a.userId === !a.groupId) bad('Assign to a user or to a group, not both');
        if (a.userId && !(await this.prisma.user.count({ where: { id: a.userId } }))) bad('User not found');
        if (a.groupId && !(await this.prisma.group.count({ where: { id: a.groupId } }))) bad('Group not found');
      }
      if (a.type === 'notify' && a.userId && !(await this.prisma.user.count({ where: { id: a.userId } }))) bad('User not found');
      if (a.type === 'pause_campaign' && a.campaignId && !(await this.prisma.campaign.count({ where: { id: a.campaignId } }))) bad('Campaign not found');
    }
  }

  private async row(id: string): Promise<AutomationRule> {
    return (await this.prisma.automationRule.findUnique({ where: { id } })) ?? this.notFound();
  }

  private parsedOrThrow(row: AutomationRule): ParsedRule {
    const p = parseRule(row);
    if (!p) throw new BadRequestException({ code: 'RULE_INVALID', message: 'The stored rule is invalid: edit it before switching it on' });
    return p;
  }

  private notFound(): never {
    throw new NotFoundException({ code: 'RULE_NOT_FOUND', message: 'Rule not found' });
  }
}
