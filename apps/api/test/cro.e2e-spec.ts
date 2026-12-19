/**
 * Phase 4 acceptance, API side: simulated conversations produce the right scores and
 * actions, and qualified leads reach the assigned staff member with a summary.
 *
 *  - autopilot: the agent answers (disclosing it is an AI), the score is computed in code
 *  - handover: CRM lead, round-robin across the industry's staff group, bell + email
 *    to the assignee, conversation handed over; sales staff see only their own leads
 *  - guardrails: escalation words skip the AI, invented prices are held back, suppressed
 *    contacts are never messaged, opt-outs suppress everywhere
 *  - review mode: the agent drafts, staff send (edited or not) or discard
 *  - takeover and hand back; knowledge approval; CRM stage, notes, reassign, connector
 *
 * The agents service is replaced by a scripted fake (its own tests cover the model call);
 * the worker isn't running, so the tests call the runner and the send service directly.
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import type { CroOutput, CroResponse } from '@leadpilot/shared';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { MockCrmConnector } from '../src/crm/connector';
import { AgentClient, type AgentRequest } from '../src/cro/agent-client';
import { CroRunnerService } from '../src/cro/cro-runner.service';
import { ChannelsService } from '../src/messaging/channels.service';
import { CroQueue } from '../src/messaging/cro.queue';
import { MockEmailProvider } from '../src/messaging/providers/email.provider';
import { MockWhatsappProvider } from '../src/messaging/providers/whatsapp.provider';
import { SendQueue } from '../src/messaging/send.queue';
import { SendService } from '../src/messaging/send.service';
import { PRISMA } from '../src/prisma/prisma.module';
import type { AppPrismaClient } from '../src/prisma/prisma.extension';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, signIn } from './helpers';

const env = getEnv();
const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const digits = String(Date.now()).slice(-6);
const phone = (n: number) => `+92302${n}${digits}`;

/** Stands in for the agents service: answers from a script and records each request. */
class FakeAgent {
  answers: CroOutput[] = [];
  calls: AgentRequest[] = [];
  async respond(req: AgentRequest): Promise<CroResponse> {
    this.calls.push(req);
    const output = this.answers.shift();
    if (!output) throw new Error('FakeAgent: no scripted answer');
    return { output, model: 'fake-model', input_tokens: 1200, output_tokens: 150, cost_usd: 0.0123 };
  }
  async health() {
    return { llm_provider: 'fake' };
  }
}

function answer(over: Partial<CroOutput> = {}, q: Partial<CroOutput['qualification']> = {}): CroOutput {
  return {
    reply_text: 'Thanks for getting back to us! What would you most like to improve?',
    qualification: {
      score: 30,
      interest_level: 'medium',
      industry_fit: 'good',
      intent: 'exploring options',
      need: 'vague',
      budget_signal: 'unknown',
      timeline_signal: 'unknown',
      decision_maker: 'unknown',
      explicit_interest: false,
      rationale: 'Interested, need not clear yet.',
      ...q,
    },
    action: 'continue',
    handover_summary: '',
    ...over,
  };
}

const HOT = { interest_level: 'high', need: 'clear', timeline_signal: 'now', decision_maker: 'yes', budget_signal: 'medium', explicit_interest: true } as const;

let app: NestExpressApplication;
let prisma: AppPrismaClient;
let admin: Browser;
let sales1: Browser;
let sales2: Browser;
let viewer: Browser;
let textileId: string;
const fake = new FakeAgent();
let previousDomainId: string | null = null;

const runner = () => app.get(CroRunnerService);

async function inbound(from: string, text: string): Promise<string> {
  const res = await admin.send('post', '/dev/simulate/whatsapp', { type: 'message', from, text, profileName: `Buyer ${from.slice(-4)}` });
  expect(res.status).toBe(200);
  const contact = await prisma.contact.findFirstOrThrow({ where: { phoneHash: crypto.blindIndex(from) } });
  // Inbound numbers arrive without an industry; put them in Textile for round-robin.
  await prisma.company.update({ where: { id: contact.companyId }, data: { industryId: textileId } });
  return (await prisma.conversation.findFirstOrThrow({ where: { contactId: contact.id, channel: 'whatsapp' } })).id;
}

async function sendQueued(conversationId: string) {
  const msgs = await prisma.message.findMany({ where: { conversationId, status: 'queued', direction: 'outbound' } });
  for (const m of msgs) await app.get(SendService).process({ kind: 'message', messageId: m.id, allowSuppressed: false });
}

async function settings(over: Record<string, unknown>) {
  const cur = (await admin.get('/cro/settings')).body;
  const res = await admin.send('put', '/cro/settings', {
    agentName: cur.agentName,
    serviceSummary: cur.serviceSummary,
    emailMode: cur.emailMode,
    whatsappMode: cur.whatsappMode,
    replyDelaySeconds: cur.replyDelaySeconds,
    dailyBudgetUsd: cur.dailyBudgetUsd,
    handoverThreshold: cur.handoverThreshold,
    weights: cur.weights,
    escalationWords: cur.escalationWords,
    maxAiTurns: cur.maxAiTurns,
    ...over,
  });
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  await resetDemoAccounts(db, crypto, process.env.SEED_ADMIN_EMAIL!);
  app = await createTestApp((b) => b.overrideProvider(AgentClient).useValue(fake));
  prisma = app.get(PRISMA);
  admin = (await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD)).browser;
  sales1 = (await signIn(app, 'sales.textile@leadpilot.local', DEMO_PASSWORD)).browser;
  sales2 = (await signIn(app, 'sales.textile2@leadpilot.local', DEMO_PASSWORD)).browser;
  viewer = (await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD)).browser;
  textileId = ((await admin.get('/industries')).body as { id: string; slug: string }[]).find((i) => i.slug === 'textile')!.id;
  await prisma.waNumber.update({ where: { phoneNumberId: 'mock-phone-number-id' }, data: { status: 'active', qualityRating: 'GREEN' } });
  // A sending domain, so staff notification emails can go out.
  const domain = await admin.send('post', '/channels/domains', { domain: `cro-${digits}.example`, provider: 'mock', hourlyCap: 500, dailyCap: 5000 });
  expect(domain.status).toBe(201);
  previousDomainId = (await app.get(ChannelsService).settings()).defaultDomainId;
  await prisma.sendingSettings.update({ where: { id: 1 }, data: { defaultDomainId: domain.body.id } });
  await settings({ whatsappMode: 'autopilot', emailMode: 'review', replyDelaySeconds: 0, dailyBudgetUsd: 1000, handoverThreshold: 70 });
  await admin.send('put', '/crm/connector', { kind: 'none' });
}, 120_000);

afterAll(async () => {
  await prisma?.sendingSettings.update({ where: { id: 1 }, data: { defaultDomainId: previousDomainId } }).catch(() => undefined);
  await app?.get(SendQueue).queue.obliterate({ force: true }).catch(() => undefined);
  await app?.get(CroQueue).queue.obliterate({ force: true }).catch(() => undefined);
  await app?.close();
  await db.$disconnect();
});

describe('CRO settings and knowledge base', () => {
  it('only cro:manage can see or change the agent', async () => {
    expect((await sales1.get('/cro/settings')).status).toBe(403);
    expect((await viewer.send('put', '/cro/settings', {})).status).toBe(403);
    const s = (await admin.get('/cro/settings')).body;
    expect(s.llmProvider).toBe('fake');
    expect(s.approvedKnowledge).toBeGreaterThan(0);
  });

  it('rejects playbook weights that don’t add up to 100', async () => {
    const cur = (await admin.get('/cro/settings')).body;
    const res = await admin.send('put', '/cro/settings', { ...cur, weights: { ...cur.weights, interest: 50 } });
    expect(res.status).toBe(400);
  });

  it('gives the agent approved knowledge only, and asks for approval again after an edit', async () => {
    const created = await admin.send('post', '/cro/knowledge', { type: 'faq', title: `Turnaround ${digits}`, body: 'Most projects start within two weeks of sign-off.' });
    expect(created.status).toBe(201);
    expect(created.body.approved).toBe(false);
    fake.calls = [];
    fake.answers = [answer()];
    const t = await admin.send('post', '/cro/test', { channel: 'whatsapp', messages: [{ direction: 'inbound', body: 'How fast can you start?' }] });
    expect(t.status).toBe(200);
    expect(fake.calls[0]!.knowledge.some((k) => k.title === `Turnaround ${digits}`)).toBe(false);

    const approved = await admin.send('post', `/cro/knowledge/${created.body.id}/approve`, { approved: true });
    expect(approved.body.approved).toBe(true);
    expect(approved.body.approvedBy.name).toBeTruthy();
    fake.answers = [answer()];
    await admin.send('post', '/cro/test', { channel: 'whatsapp', messages: [{ direction: 'inbound', body: 'How fast?' }] });
    expect(fake.calls[1]!.knowledge.some((k) => k.title === `Turnaround ${digits}`)).toBe(true);

    const edited = await admin.send('patch', `/cro/knowledge/${created.body.id}`, { body: 'Most projects start within a week.' });
    expect(edited.body.approved).toBe(false);
    await admin.send('delete', `/cro/knowledge/${created.body.id}`);
  });

  it('the test conversation shows the score and action without storing anything', async () => {
    const before = await prisma.qualification.count();
    fake.answers = [answer({ action: 'continue', handover_summary: 'Wants a quote this week.' }, HOT)];
    const t = await admin.send('post', '/cro/test', { channel: 'whatsapp', messages: [{ direction: 'inbound', body: 'Send me a quote, I decide here' }] });
    expect(t.body.action).toBe('handover');
    expect(t.body.score).toBe(97); // 30 + 20 + 20 + 10 + 7 + 10
    expect(t.body.reply).toMatch(/^I'm .+, an AI assistant for /);
    expect(await prisma.qualification.count()).toBe(before);
  });
});

describe('a WhatsApp conversation on autopilot', () => {
  let conv: string;
  let leadId: string;
  let firstAssignee: string;

  it('the agent answers an inbound message, says it is an AI and scores the lead', async () => {
    conv = await inbound(phone(1), 'Salam, we got your message. What do you do exactly?');
    fake.answers = [answer()];
    expect(await runner().run(conv)).toBe('sent');
    const msg = await prisma.message.findFirstOrThrow({ where: { conversationId: conv, direction: 'outbound' }, orderBy: { createdAt: 'desc' } });
    expect(msg.aiGenerated).toBe(true);
    expect(msg.body).toMatch(/^I'm .+, an AI assistant for .+\. Thanks for getting back/);
    expect(msg.qualificationId).toBeTruthy();
    const q = await prisma.qualification.findUniqueOrThrow({ where: { id: msg.qualificationId! } });
    expect(q.score).toBe(48); // 18 + 20 + 10: computed in code
    expect(q.modelScore).toBe(30);
    expect(Number(q.costUsd)).toBeCloseTo(0.0123);
    await sendQueued(conv);
    expect(MockWhatsappProvider.outbox.some((m) => m.kind === 'text' && m.to === phone(1) && m.text.includes('AI assistant'))).toBe(true);
    // Nothing new to answer: a second run does nothing.
    expect(await runner().run(conv)).toBe('already_answered');
  });

  it('later replies don’t repeat the AI introduction', async () => {
    await inbound(phone(1), 'We need an ERP for our weaving units.');
    fake.answers = [answer({ reply_text: 'Got it. When would you like to start?' }, { need: 'clear' })];
    expect(await runner().run(conv)).toBe('sent');
    expect(fake.calls.at(-1)!.disclose_ai).toBe(false);
    const msg = await prisma.message.findFirstOrThrow({ where: { conversationId: conv, direction: 'outbound' }, orderBy: { createdAt: 'desc' } });
    expect(msg.body).toBe('Got it. When would you like to start?');
  });

  it('a qualified prospect is handed over to a textile sales rep with a summary', async () => {
    const outboxBefore = MockEmailProvider.outbox.length;
    await inbound(phone(1), 'This month. I own the company. Please send a quote and call me.');
    fake.answers = [answer({ reply_text: 'Thank you! A colleague will call you today with a quote.', handover_summary: 'Owner of a weaving company wants an ERP quote this month.' }, HOT)];
    expect(await runner().run(conv)).toBe('handed_over');

    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: conv } });
    expect(c.status).toBe('handed_over');
    expect(c.assignedAgent).toBe('user');
    const lead = await prisma.crmLead.findFirstOrThrow({ where: { conversationId: conv }, include: { assignedTo: true, qualification: true } });
    leadId = lead.id;
    expect(lead.handoverSummary).toMatch(/weaving/);
    expect(lead.qualification!.score).toBe(97);
    expect(['sales.textile@leadpilot.local', 'sales.textile2@leadpilot.local']).toContain(lead.assignedTo!.email);
    firstAssignee = lead.assignedTo!.id;
    expect(c.assignedUserId).toBe(firstAssignee);
    // Bell notification and email to the assignee.
    expect(await prisma.notification.count({ where: { userId: firstAssignee, type: 'lead_assigned', link: `/qualified-leads/${leadId}` } })).toBe(1);
    const mail = MockEmailProvider.outbox.slice(outboxBefore).find((m) => m.to === lead.assignedTo!.email);
    expect(mail?.subject).toMatch(/New qualified lead/);
    expect(mail?.text).toMatch(/weaving/);
    expect(mail?.text).toMatch(/Score: 97\/100/);
    expect(mail?.text).toContain(`/qualified-leads/${leadId}`);
    // The company is now qualified; the closing reply still went out.
    expect((await prisma.company.findFirstOrThrow({ where: { contacts: { some: { conversations: { some: { id: conv } } } } } })).status).toBe('qualified');
    // (bodies are encrypted at rest, so filter after reading)
    const ai = await prisma.message.findMany({ where: { conversationId: conv, aiGenerated: true } });
    expect(ai.filter((m) => m.body.includes('colleague will call'))).toHaveLength(1);
    // The agent is off this conversation now.
    expect(await runner().run(conv)).toBe('not_agent');
  });

  it('the next textile lead goes to the other rep (round-robin)', async () => {
    const conv2 = await inbound(phone(2), 'Quote please, we need it now and I decide.');
    fake.answers = [answer({ handover_summary: 'Second buyer wants a quote.' }, HOT)];
    expect(await runner().run(conv2)).toBe('handed_over');
    const lead2 = await prisma.crmLead.findFirstOrThrow({ where: { conversationId: conv2 } });
    expect(lead2.assignedToId).toBeTruthy();
    expect(lead2.assignedToId).not.toBe(firstAssignee);
  });

  it('sales staff see only their own qualified leads', async () => {
    const mine = (b: Browser) => b.get('/crm/leads?pageSize=200').then((r) => r.body.items as { id: string; assignedTo: { id: string } }[]);
    const [l1, l2, all] = await Promise.all([mine(sales1), mine(sales2), mine(admin)]);
    expect(all.some((l) => l.id === leadId)).toBe(true);
    const ownerSees = [l1, l2].filter((list) => list.some((l) => l.id === leadId));
    expect(ownerSees).toHaveLength(1);
    for (const list of [l1, l2]) expect(new Set(list.map((l) => l.assignedTo.id)).size).toBeLessThanOrEqual(1);
    const other = l1.some((l) => l.id === leadId) ? sales2 : sales1;
    expect((await other.get(`/crm/leads/${leadId}`)).status).toBe(404);
  });

  it('staff move the lead through stages and add notes; managers reassign', async () => {
    const owner = (await sales1.get(`/crm/leads/${leadId}`)).status === 200 ? sales1 : sales2;
    const staged = await owner.send('patch', `/crm/leads/${leadId}`, { stage: 'meeting' });
    expect(staged.status).toBe(200);
    expect(staged.body.stage).toBe('meeting');
    const noted = await owner.send('post', `/crm/leads/${leadId}/notes`, { body: 'Call booked for Tuesday.' });
    expect(noted.body.notes[0].body).toBe('Call booked for Tuesday.');
    expect((await owner.send('post', `/crm/leads/${leadId}/assign`, { userId: null })).status).toBe(403);
    expect((await viewer.send('patch', `/crm/leads/${leadId}`, { stage: 'won' })).status).toBe(403);

    const assignees = (await admin.get('/crm/assignees')).body as { id: string }[];
    const target = assignees.find((u) => u.id !== firstAssignee && u.id)!;
    const re = await admin.send('post', `/crm/leads/${leadId}/assign`, { userId: target.id });
    expect(re.body.assignedTo.id).toBe(target.id);
    expect(await prisma.notification.count({ where: { userId: target.id, link: `/qualified-leads/${leadId}` } })).toBeGreaterThan(0);
  });

  it('pushes to the external CRM when a connector is set up, retrying failures', async () => {
    await admin.send('put', '/crm/connector', { kind: 'mock' });
    MockCrmConnector.failNext = 1;
    const conv3 = await inbound(phone(3), 'Quote please, now, I decide.');
    fake.answers = [answer({ handover_summary: 'Third buyer.' }, HOT)];
    await runner().run(conv3);
    const failed = await prisma.crmLead.findFirstOrThrow({ where: { conversationId: conv3 } });
    expect(failed.pushStatus).toBe('failed');
    const retried = await admin.send('post', `/crm/leads/${failed.id}/push`);
    expect(retried.body.externalCrmId).toMatch(/^mock-/);
    expect(MockCrmConnector.records.get(retried.body.externalCrmId)?.summary).toBe('Third buyer.');
    expect((await admin.send('post', '/crm/connector/verify')).body.ok).toBe(true);
    await admin.send('put', '/crm/connector', { kind: 'none' });
  });
});

describe('guardrails', () => {
  it('an escalation word goes to a person without asking the AI', async () => {
    const conv = await inbound(phone(4), 'This is a scam, I will talk to my lawyer.');
    const calls = fake.calls.length;
    expect(await runner().run(conv)).toBe('escalated');
    expect(fake.calls.length).toBe(calls);
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: conv } });
    expect(c.status).toBe('escalated');
    expect(c.escalationReason).toMatch(/scam|lawyer/);
  });

  it('an invented price is held back and a person is asked', async () => {
    const conv = await inbound(phone(5), 'How much for a website?');
    fake.answers = [answer({ reply_text: 'A website costs PKR 45,000 all in.' })];
    expect(await runner().run(conv)).toBe('escalated');
    expect(await prisma.message.count({ where: { conversationId: conv, direction: 'outbound' } })).toBe(0);
    const c = await prisma.conversation.findUniqueOrThrow({ where: { id: conv } });
    expect(c.escalationReason).toMatch(/price/);
    const detail = (await admin.get(`/conversations/${conv}`)).body;
    expect(detail.status).toBe('escalated');
  });

  it('an opt-out suppresses the contact and sends one confirmation', async () => {
    const conv = await inbound(phone(6), 'Please no more messages from you people.');
    fake.answers = [answer({ reply_text: 'Sorry for the bother, we have removed you.', action: 'opt_out' }, { interest_level: 'none' })];
    expect(await runner().run(conv)).toBe('opted_out');
    const contact = await prisma.contact.findFirstOrThrow({ where: { phoneHash: crypto.blindIndex(phone(6)) } });
    const suppressed = await prisma.suppressionEntry.count({ where: { valueHash: crypto.blindIndex(phone(6)) } });
    expect(suppressed).toBeGreaterThan(0);
    expect(contact.waOptInStatus).toBe('opted_out');
    expect(await prisma.message.count({ where: { conversationId: conv, direction: 'outbound', aiGenerated: true } })).toBe(1);
  });

  it('never runs for a suppressed contact', async () => {
    const conv = await inbound(phone(7), 'Hello?');
    const contact = await prisma.contact.findFirstOrThrow({ where: { phoneHash: crypto.blindIndex(phone(7)) } });
    expect((await admin.send('post', '/suppression', { value: phone(7) })).status).toBe(201);
    const calls = fake.calls.length;
    expect(await runner().run(conv)).toBe('suppressed');
    expect(fake.calls.length).toBe(calls);
    expect(contact).toBeTruthy();
  });

  it('a person takes over when the daily budget is spent', async () => {
    await settings({ dailyBudgetUsd: 0 });
    const conv = await inbound(phone(8), 'Tell me more.');
    expect(await runner().run(conv)).toBe('escalated');
    expect((await prisma.conversation.findUniqueOrThrow({ where: { id: conv } })).escalationReason).toMatch(/budget/);
    await settings({ dailyBudgetUsd: 1000 });
  });
});

describe('review mode, takeover and hand back', () => {
  let conv: string;

  it('in review mode the agent writes a draft and sends nothing', async () => {
    await settings({ whatsappMode: 'review' });
    conv = await inbound(phone(9), 'What services do you offer?');
    fake.answers = [answer({ reply_text: 'We build custom software for factories. What would help you most?' })];
    expect(await runner().run(conv)).toBe('drafted');
    expect(await prisma.message.count({ where: { conversationId: conv, direction: 'outbound' } })).toBe(0);
    const d = (await admin.get(`/conversations/${conv}`)).body;
    expect(d.draft.reply).toMatch(/^I'm .+, an AI assistant/);
    expect(d.draft.action).toBe('continue');
    expect(d.qualification.score).toBe(48);
    const list = (await admin.get('/conversations?drafts=true&pageSize=100')).body.items as { id: string; hasDraft: boolean }[];
    expect(list.find((c) => c.id === conv)?.hasDraft).toBe(true);
  });

  it('staff send an edited draft: it goes out as a staff message and the agent stays on', async () => {
    const res = await admin.send('post', `/conversations/${conv}/draft/send`, { text: 'Hi! We build custom software for factories. What would help most?' });
    expect(res.status).toBe(200);
    expect(res.body.draft).toBeNull();
    expect(res.body.assignedAgent).toBe('cro');
    const msg = await prisma.message.findFirstOrThrow({ where: { conversationId: conv, direction: 'outbound' } });
    expect(msg.aiGenerated).toBe(false);
    expect(msg.sentById).toBeTruthy();
  });

  it('a draft can be discarded', async () => {
    await inbound(phone(9), 'And pricing?');
    fake.answers = [answer({ reply_text: 'A team member will confirm pricing.' })];
    expect(await runner().run(conv)).toBe('drafted');
    const res = await admin.send('post', `/conversations/${conv}/draft/discard`);
    expect(res.body.draft).toBeNull();
  });

  it('take over stops the agent; hand back resumes it', async () => {
    const t = await admin.send('post', `/conversations/${conv}/takeover`);
    expect(t.status).toBe(200);
    expect(t.body.assignedAgent).toBe('user');
    await inbound(phone(9), 'Hello?');
    expect(await runner().run(conv)).toBe('not_agent');
    const h = await admin.send('post', `/conversations/${conv}/handback`);
    expect(h.body.assignedAgent).toBe('cro');
    fake.answers = [answer({ reply_text: 'Hello! How can I help?' })];
    expect(await runner().run(conv)).toBe('drafted');
    expect((await viewer.send('post', `/conversations/${conv}/takeover`)).status).toBe(403);
    await settings({ whatsappMode: 'autopilot' });
  });

  it('an opted-out conversation can’t be handed back to the agent', async () => {
    const contact = await prisma.contact.findFirstOrThrow({ where: { phoneHash: crypto.blindIndex(phone(6)) } });
    const c = await prisma.conversation.findFirstOrThrow({ where: { contactId: contact.id } });
    expect((await admin.send('post', `/conversations/${c.id}/handback`)).status).toBe(409);
  });
});
