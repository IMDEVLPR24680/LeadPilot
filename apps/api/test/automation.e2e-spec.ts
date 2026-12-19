/**
 * Phase 5 acceptance, API side: the rule "no reply in 3 days → WhatsApp follow-up" fires
 * correctly, and the analytics endpoints return live numbers.
 *
 *  - the brief's rule sends one approved WhatsApp template to an opted-in contact and
 *    skips (and logs) a contact without a WhatsApp opt-in; it never fires twice
 *  - one automated message per contact per 24 hours across rules
 *  - event rules from the outbox (lead events from the Prisma extension, email.clicked)
 *  - dry run, the kill switch, dead letters (retry, dismiss), validation and RBAC
 *  - analytics overview and daily series; who may see them
 *
 * The worker isn't running here (RUN_WORKERS=false): the tests call the feeders through
 * POST /automation/process and the engine's execute() directly. DRY_RUN is on.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import type { AutomationRuleInput } from '@leadpilot/shared';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { AutomationEngine } from '../src/automation/engine.service';
import { AutomationOutbox } from '../src/automation/outbox';
import { PRISMA } from '../src/prisma/prisma.module';
import type { AppPrismaClient } from '../src/prisma/prisma.extension';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, signIn } from './helpers';

const env = getEnv();
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const digits = String(Date.now()).slice(-6);
const DAY = 86_400_000;

let app: NestExpressApplication;
let prisma: AppPrismaClient;
let engine: AutomationEngine;
let admin: Browser;
let manager: Browser;
let viewer: Browser;
let sales: Browser;

let campaignId: string;
let waTemplateId: string;
let waTemplateStatus: string | null;
let optedIn: { contactId: string; companyId: string; conversationId: string };
let noOptIn: { contactId: string; companyId: string; conversationId: string };
const ruleIds: string[] = [];

/** A lead we emailed `daysAgo` days ago through the test campaign, with no reply since. */
async function emailedLead(n: number, waOptIn: 'opted_in' | 'unknown', daysAgo: number) {
  const company = await prisma.company.create({
    data: { name: `Auto Textile ${n} ${digits}`, normalizedName: `auto textile ${n} ${digits}`, dedupeHash: `auto-${n}-${digits}`, country: 'PK', city: 'Karachi', email: `info${n}.${digits}@auto.example` },
  });
  const contact = await prisma.contact.create({
    data: { companyId: company.id, name: `Buyer ${n}`, email: `buyer${n}.${digits}@auto.example`, phoneE164: `+92303${n}${digits}`, optInStatus: 'opted_in', waOptInStatus: waOptIn },
  });
  const sent = new Date(Date.now() - daysAgo * DAY);
  const conversation = await prisma.conversation.create({ data: { contactId: contact.id, channel: 'email', campaignId, lastMessageAt: sent, lastOutboundAt: sent, subject: 'Hello' } });
  await prisma.message.create({ data: { conversationId: conversation.id, direction: 'outbound', body: 'Our first email', status: 'delivered', campaignId, createdAt: sent } });
  return { contactId: contact.id, companyId: company.id, conversationId: conversation.id };
}

async function createRule(input: AutomationRuleInput, by: Browser = admin): Promise<string> {
  const res = await by.send('post', '/automation/rules', input);
  expect(res.status).toBe(201);
  expect(res.body.active).toBe(false);
  ruleIds.push(res.body.id);
  const on = await by.send('put', `/automation/rules/${res.body.id}/active`, { active: true });
  expect(on.status).toBe(200);
  return res.body.id as string;
}

/** Runs the feeders, then every queued run of the rule; returns the rule's runs. */
async function fire(ruleId: string) {
  const res = await admin.send('post', '/automation/process');
  expect(res.status).toBe(200);
  for (const r of await prisma.automationRun.findMany({ where: { ruleId, status: 'queued' } })) await engine.execute(r.id);
  return prisma.automationRun.findMany({ where: { ruleId }, orderBy: { createdAt: 'asc' } });
}

const onlyTestCampaign = () => ({ match: 'all' as const, conditions: [{ field: 'campaign' as const, op: 'is' as const, value: campaignId }] });

beforeAll(async () => {
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  await resetDemoAccounts(db, new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY), process.env.SEED_ADMIN_EMAIL!);
  await db.$disconnect();
  app = await createTestApp();
  prisma = app.get(PRISMA);
  engine = app.get(AutomationEngine);
  admin = (await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD)).browser;
  manager = (await signIn(app, 'campaigns@leadpilot.local', DEMO_PASSWORD)).browser;
  viewer = (await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD)).browser;
  sales = (await signIn(app, 'sales.textile@leadpilot.local', DEMO_PASSWORD)).browser;
  await prisma.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: { automationPaused: false } });
  // Earlier runs of this suite may have left rules switched on.
  await prisma.automationRule.updateMany({ where: { name: { contains: '[e2e]' } }, data: { active: false } });

  const me = (await admin.get('/auth/me')).body as { id: string };
  const emailTemplate = await prisma.template.findFirstOrThrow({ where: { channel: 'email' } });
  const wa = await prisma.template.findFirstOrThrow({ where: { channel: 'whatsapp', waTemplateName: 'leadpilot_followup' } });
  waTemplateId = wa.id;
  waTemplateStatus = wa.waStatus;
  await prisma.template.update({ where: { id: wa.id }, data: { waStatus: 'approved', active: true } });
  // Open every day, all day, so the test doesn't depend on the clock.
  const campaign = await prisma.campaign.create({
    data: { name: `Automation e2e ${digits}`, channel: 'email', templateId: emailTemplate.id, ownerId: me.id, status: 'completed', timezone: 'UTC', sendWindow: { days: [1, 2, 3, 4, 5, 6, 7], startHour: 0, endHour: 24 } },
  });
  campaignId = campaign.id;
  optedIn = await emailedLead(1, 'opted_in', 4);
  noOptIn = await emailedLead(2, 'unknown', 4);
});

afterAll(async () => {
  await prisma.automationRule.updateMany({ where: { id: { in: ruleIds } }, data: { active: false } });
  await prisma.template.update({ where: { id: waTemplateId }, data: { waStatus: waTemplateStatus as never } });
  await prisma.appSettings.update({ where: { id: 1 }, data: { automationPaused: false } });
  await app.close();
});

describe('rules: validation and access', () => {
  it('lets campaign managers manage rules; viewers only read', async () => {
    expect((await viewer.get('/automation/rules')).status).toBe(200);
    const denied = await viewer.send('post', '/automation/rules', { name: 'x', trigger: { type: 'event', event: 'lead.created' }, conditions: { match: 'all', conditions: [] }, actions: [{ type: 'tag', add: ['x'] }] });
    expect(denied.status).toBe(403);
    const ok = await manager.send('post', '/automation/rules', {
      name: `Manager rule [e2e] ${digits}`,
      trigger: { type: 'event', event: 'lead.created' },
      conditions: { match: 'all', conditions: [] },
      actions: [{ type: 'tag', add: ['new'] }],
    });
    expect(ok.status).toBe(201);
    expect(ok.body.active).toBe(false);
    expect(ok.body.summary).toBe('When a lead is added: tag new.');
    ruleIds.push(ok.body.id);
    expect((await manager.send('delete', `/automation/rules/${ok.body.id}`)).status).toBe(204);
  });

  it('rejects bad schedules, unknown templates and two assignees', async () => {
    const base = { name: `Bad [e2e] ${digits}`, conditions: { match: 'all', conditions: [] } };
    const cron = await admin.send('post', '/automation/rules', { ...base, trigger: { type: 'time', cron: 'every monday' }, actions: [{ type: 'tag', add: ['x'] }] });
    expect(cron.status).toBe(400);
    expect(cron.body.code).toBe('SCHEDULE_INVALID');
    const tpl = await admin.send('post', '/automation/rules', { ...base, trigger: { type: 'event', event: 'lead.created' }, actions: [{ type: 'send_template', channel: 'email', templateId: waTemplateId }] });
    expect(tpl.status).toBe(400);
    expect(tpl.body.message).toMatch(/another channel/);
    const groups = (await admin.get('/groups')).body as { id: string }[];
    const me = (await admin.get('/auth/me')).body as { id: string };
    const both = await admin.send('post', '/automation/rules', { ...base, trigger: { type: 'event', event: 'lead.qualified' }, actions: [{ type: 'assign', userId: me.id, groupId: groups[0]!.id }] });
    expect(both.status).toBe(400);
  });
});

describe('acceptance: no reply in 3 days → WhatsApp follow-up', () => {
  let ruleId: string;

  it('previews which conversations match before switching on', async () => {
    const input: AutomationRuleInput = {
      name: `No reply 3 days [e2e] ${digits}`,
      trigger: { type: 'event', event: 'lead.no_response', days: 3, channel: 'email' },
      conditions: onlyTestCampaign(),
      actions: [{ type: 'send_template', channel: 'whatsapp', templateId: waTemplateId }],
      dryRun: false,
    };
    const preview = await admin.send('post', '/automation/preview', input);
    expect(preview.status).toBe(200);
    expect(preview.body.matching).toBe(2);
    ruleId = await createRule(input);
  });

  it('sends the approved template to the opted-in contact and skips the other', async () => {
    const runs = await fire(ruleId);
    expect(runs).toHaveLength(2);
    const sent = runs.find((r) => r.contactId === optedIn.contactId)!;
    const skipped = runs.find((r) => r.contactId === noOptIn.contactId)!;
    expect(sent.status).toBe('done');
    expect(skipped.status).toBe('skipped');
    expect(skipped.skipReason).toBe('No WhatsApp opt-in');

    const messages = await prisma.message.findMany({ where: { automationRunId: sent.id } });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.templateId).toBe(waTemplateId);
    const conv = await prisma.conversation.findUniqueOrThrow({ where: { id: messages[0]!.conversationId } });
    expect(conv.channel).toBe('whatsapp');
    expect(conv.contactId).toBe(optedIn.contactId);
    expect(conv.unansweredFollowups).toBe(1);
    expect(await prisma.message.count({ where: { conversation: { contactId: noOptIn.contactId, channel: 'whatsapp' } } })).toBe(0);

    const audit = await prisma.auditLog.count({ where: { action: 'automation.send_template', entityId: sent.id } });
    expect(audit).toBe(1);
  });

  it('never fires twice for the same message', async () => {
    const runs = await fire(ruleId);
    expect(runs).toHaveLength(2);
  });

  it('shows the runs in the log', async () => {
    const res = await admin.get(`/automation/runs?ruleId=${ruleId}`);
    expect(res.status).toBe(200);
    expect(res.body.total).toBe(2);
    expect(res.body.items.map((r: { status: string }) => r.status).sort()).toEqual(['done', 'skipped']);
    const list = (await admin.get('/automation/rules')).body as { id: string; runs7d: { done: number; skipped: number } }[];
    expect(list.find((r) => r.id === ruleId)!.runs7d).toEqual({ done: 1, skipped: 1, failed: 0, dead: 0 });
  });

  it('sends at most one automated message per contact per 24 hours across rules', async () => {
    const other = await createRule({
      name: `No reply any channel [e2e] ${digits}`,
      trigger: { type: 'event', event: 'lead.no_response', days: 3, channel: '' },
      conditions: onlyTestCampaign(),
      actions: [{ type: 'send_template', channel: 'whatsapp', templateId: waTemplateId }],
      dryRun: false,
    });
    const runs = await fire(other);
    const again = runs.find((r) => r.contactId === optedIn.contactId)!;
    expect(again.status).toBe('skipped');
    expect(again.skipReason).toMatch(/last 24 hours/);
    await admin.send('put', `/automation/rules/${other}/active`, { active: false });
  });
});

describe('event rules', () => {
  it('records lead events from every write path', async () => {
    const events = await prisma.automationEvent.findMany({ where: { companyId: optedIn.companyId } });
    expect(events.map((e) => e.type)).toContain('lead.created');
  });

  it('tags a lead who clicks; a dry-run rule only logs', async () => {
    const tag = `clicked-${digits}`;
    const live = await createRule({ name: `Tag clickers [e2e] ${digits}`, trigger: { type: 'event', event: 'email.clicked' }, conditions: onlyTestCampaign(), actions: [{ type: 'tag', add: [tag], remove: [] }], dryRun: false });
    const dry = await createRule({ name: `Dry tag [e2e] ${digits}`, trigger: { type: 'event', event: 'email.clicked' }, conditions: onlyTestCampaign(), actions: [{ type: 'tag', add: [`dry-${digits}`], remove: [] }], dryRun: true });
    await app.get(AutomationOutbox).emit('email.clicked', { contactId: noOptIn.contactId, campaignId });

    const [liveRun] = await fire(live);
    expect(liveRun!.status).toBe('done');
    const [dryRun] = await fire(dry);
    expect(dryRun!.status).toBe('dry_run');
    const company = await prisma.company.findUniqueOrThrow({ where: { id: noOptIn.companyId } });
    expect(company.tags).toEqual([tag]);
  });

  it('creates no run when the conditions do not hold', async () => {
    const id = await createRule({
      name: `High scores only [e2e] ${digits}`,
      trigger: { type: 'event', event: 'email.clicked' },
      conditions: { match: 'all', conditions: [...onlyTestCampaign().conditions, { field: 'score', op: 'gte', value: 90 }] },
      actions: [{ type: 'tag', add: ['vip'], remove: [] }],
      dryRun: false,
    });
    await app.get(AutomationOutbox).emit('email.clicked', { contactId: optedIn.contactId, campaignId });
    expect(await fire(id)).toHaveLength(0);
  });
});

describe('safety', () => {
  it('the kill switch stops every rule', async () => {
    const id = await createRule({ name: `Paused tag [e2e] ${digits}`, trigger: { type: 'event', event: 'email.opened' }, conditions: onlyTestCampaign(), actions: [{ type: 'tag', add: ['opened'], remove: [] }], dryRun: false });
    // An event already turned into a run, then automation is paused before the run executes.
    await app.get(AutomationOutbox).emit('email.opened', { contactId: optedIn.contactId, campaignId });
    await admin.send('post', '/automation/process');
    const res = await admin.send('put', '/automation/settings', { timeZone: 'Asia/Karachi', automationPaused: true });
    expect(res.status).toBe(200);
    const [run] = await prisma.automationRun.findMany({ where: { ruleId: id } });
    await engine.execute(run!.id);
    expect((await prisma.automationRun.findUniqueOrThrow({ where: { id: run!.id } })).skipReason).toBe('Automation is paused');
    // New events are dropped while paused.
    await app.get(AutomationOutbox).emit('email.opened', { contactId: optedIn.contactId, campaignId });
    expect((await admin.send('post', '/automation/process')).body.events).toBe(0);
    await admin.send('put', '/automation/settings', { timeZone: 'Asia/Karachi', automationPaused: false });
  });

  it('rejects an unknown time zone', async () => {
    const res = await admin.send('put', '/automation/settings', { timeZone: 'Mars/Olympus', automationPaused: false });
    expect(res.status).toBe(400);
  });

  it('dead letters can be retried or dismissed by staff', async () => {
    const run = await prisma.automationRun.findFirstOrThrow({ where: { ruleId: { in: ruleIds }, status: 'done' } });
    const notFailed = await admin.send('post', `/automation/runs/${run.id}/retry`);
    expect(notFailed.status).toBe(400);
    await prisma.automationRun.update({ where: { id: run.id }, data: { status: 'dead', error: 'boom' } });
    expect((await admin.get('/automation/runs?status=dead')).body.items.some((r: { id: string }) => r.id === run.id)).toBe(true);
    expect((await viewer.send('post', `/automation/runs/${run.id}/dismiss`)).status).toBe(403);
    expect((await admin.send('post', `/automation/runs/${run.id}/dismiss`)).status).toBe(204);
    expect((await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } })).status).toBe('dismissed');
    await prisma.automationRun.update({ where: { id: run.id }, data: { status: 'dead' } });
    expect((await admin.send('post', `/automation/runs/${run.id}/retry`)).status).toBe(204);
    // Its actions already ran, so the retry does not repeat them.
    await engine.execute(run.id);
    const after = await prisma.automationRun.findUniqueOrThrow({ where: { id: run.id } });
    expect(after.status).toBe('done');
    expect(await prisma.message.count({ where: { automationRunId: run.id } })).toBeLessThanOrEqual(1);
  });
});

describe('analytics', () => {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
  const weekAgo = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date(Date.now() - 6 * DAY));

  it('returns live totals for the range', async () => {
    const res = await admin.get(`/analytics/overview?from=${weekAgo}&to=${today}`);
    expect(res.status).toBe(200);
    expect(res.body.range.timeZone).toBe('Asia/Karachi');
    expect(res.body.funnel[0].step).toBe('New leads');
    expect(res.body.funnel[0].count).toBeGreaterThanOrEqual(2);
    expect(res.body.automation.runs).toBeGreaterThanOrEqual(2);
    expect(res.body.automation.skipReasons.map((s: { reason: string }) => s.reason)).toContain('No WhatsApp opt-in');
    expect(res.body.email.opened).toHaveProperty('rate');
  });

  it('returns one value per day per measure', async () => {
    const res = await admin.get(`/analytics/series?from=${weekAgo}&to=${today}`);
    expect(res.status).toBe(200);
    expect(res.body.days).toHaveLength(7);
    expect(res.body.series.leads_created).toHaveLength(7);
    expect(res.body.series.leads_created.at(-1)).toBeGreaterThanOrEqual(2);
    // Closed days are cached, and served the same the second time.
    const again = await admin.get(`/analytics/series?from=${weekAgo}&to=${today}`);
    expect(again.body.series).toEqual(res.body.series);
    expect((await admin.send('post', '/analytics/rebuild', { from: weekAgo, to: today })).status).toBe(204);
  });

  it('checks the range and who may look', async () => {
    expect((await admin.get(`/analytics/overview?from=${today}&to=${weekAgo}`)).status).toBe(400);
    expect((await manager.get(`/analytics/overview?from=${weekAgo}&to=${today}`)).status).toBe(200);
    expect((await sales.get(`/analytics/overview?from=${weekAgo}&to=${today}`)).status).toBe(403);
  });
});
