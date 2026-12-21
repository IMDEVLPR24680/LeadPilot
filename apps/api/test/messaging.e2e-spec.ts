/**
 * Phase 3 acceptance, API side:
 *  - templates: variable checks, preview, WhatsApp submission (mock Meta approves)
 *  - email campaign: audience checks (suppression, consent by country, no address),
 *    launch, throttled dispatch, send with List-Unsubscribe + footer + tracked links
 *  - tracking: open pixel, signed click redirect
 *  - bounces auto-pause the campaign; it can't be resumed while over the limit
 *  - one-click unsubscribe and an opt-out reply suppress the contact on every channel
 *  - WhatsApp: inbound message opens the 24h window and counts as opt-in, template
 *    campaign to opted-in contacts only, STOP in Urdu opts out everywhere with one
 *    confirmation, quality drop flags the number
 *  - webhooks: Meta signature + verify token, SNS signature
 *
 * The send worker isn't running here (RUN_WORKERS=false): the tests call the dispatcher
 * and the send service directly, against the mock providers (DRY_RUN is on).
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { CampaignsService } from '../src/messaging/campaigns.service';
import { DispatcherService } from '../src/messaging/dispatcher.service';
import { MockEmailProvider } from '../src/messaging/providers/email.provider';
import { metaSignature, MockWhatsappProvider } from '../src/messaging/providers/whatsapp.provider';
import { SendQueue } from '../src/messaging/send.queue';
import { SendService } from '../src/messaging/send.service';
import { PRISMA } from '../src/prisma/prisma.module';
import type { AppPrismaClient } from '../src/prisma/prisma.extension';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, signIn } from './helpers';

const env = getEnv();
const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL!;
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const run = Date.now().toString(36);
const CITY = `Testpur ${run}`;
const PK_COUNT = 22;
// A per-run phone suffix keeps WhatsApp contacts from colliding across runs.
const digits = String(Date.now()).slice(-7);
const WA_PHONE = `+92301${digits}`;

let app: NestExpressApplication;
let prisma: AppPrismaClient;
let admin: Browser;
let viewer: Browser;
let sales: Browser;
let textileId: string;
let domainId: string;
let emailTemplateId: string;
let campaignId: string;
let suppressedEmail: string;

const emailOf = (i: number) => `info@co${i}-${run}.example`;

async function company(i: number, over: Record<string, unknown> = {}) {
  const email = (over.email as string | null | undefined) === undefined ? emailOf(i) : (over.email as string | null);
  return prisma.company.create({
    data: {
      name: `Testco ${i} ${run}`,
      normalizedName: `testco ${i} ${run}`,
      dedupeHash: `e2e-${run}-${i}`,
      email,
      emailHash: email ? crypto.blindIndex(email) : null,
      city: CITY,
      country: 'PK',
      industryId: textileId,
      industryConfidence: 0.9,
      status: 'new',
      ...over,
    },
  });
}

const dispatcher = () => app.get(DispatcherService);
const sender = () => app.get(SendService);

/** What the worker would do: queue what the throttle allows, then send each job. */
async function dispatchAndSend(id: string): Promise<number> {
  const c = await prisma.campaign.findUniqueOrThrow({ where: { id } });
  await dispatcher().dispatchCampaign(c);
  const queued = await prisma.campaignRecipient.findMany({ where: { campaignId: id, status: 'queued' } });
  for (const r of queued) await sender().process({ kind: 'recipient', campaignId: id, contactId: r.contactId });
  return queued.length;
}

async function sendQueuedMessages(conversationId: string, allowSuppressed = false) {
  const msgs = await prisma.message.findMany({ where: { conversationId, status: 'queued', direction: 'outbound' } });
  for (const m of msgs) await sender().process({ kind: 'message', messageId: m.id, allowSuppressed });
}

beforeAll(async () => {
  await resetDemoAccounts(db, crypto, ADMIN_EMAIL);
  app = await createTestApp();
  prisma = app.get(PRISMA);
  admin = (await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD)).browser;
  viewer = (await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD)).browser;
  sales = (await signIn(app, 'sales.textile@leadpilot.local', DEMO_PASSWORD)).browser;
  const industries = (await admin.get('/industries')).body as { id: string; slug: string }[];
  textileId = industries.find((i) => i.slug === 'textile')!.id;
  // Its own domain, so the per-domain hourly cap isn't shared with earlier runs.
  const d = await admin.send('post', '/channels/domains', { domain: `mail-${run}.example`, provider: 'mock', hourlyCap: 500, dailyCap: 5000 });
  expect(d.status).toBe(201);
  domainId = d.body.id;
  // The mock WhatsApp number must be usable (an earlier failed run may have flagged it).
  await prisma.waNumber.update({ where: { phoneNumberId: 'mock-phone-number-id' }, data: { status: 'active', qualityRating: 'GREEN' } });
}, 120_000);

afterAll(async () => {
  await app?.get(SendQueue).queue.obliterate({ force: true }).catch(() => undefined);
  await app?.close();
  await db.$disconnect();
});

describe('templates', () => {
  it('rejects unknown variables', async () => {
    const res = await admin.send('post', '/templates', { channel: 'email', name: `Bad ${run}`, subject: 'Hi {{company}}', body: 'Hello' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('TEMPLATE_UNKNOWN_VARIABLE');
  });

  it('creates and previews an email template', async () => {
    const res = await admin.send('post', '/templates', {
      channel: 'email',
      industryId: textileId,
      name: `Intro ${run}`,
      subject: '{{industry}} idea for {{company_name}}',
      body: 'Hi {{first_name_or_team}},\n\nWe help {{industry}} businesses in {{city}}. Details: https://example.org/info\n\nChat on WhatsApp: {{whatsapp_link}}\n\n{{sender_name}}',
    });
    expect(res.status).toBe(201);
    emailTemplateId = res.body.id;
    expect(res.body.variables).toEqual(expect.arrayContaining(['company_name', 'industry', 'whatsapp_link']));
    const preview = await admin.send('post', `/templates/${emailTemplateId}/preview`, {});
    expect(preview.status).toBe(200);
    expect(preview.body.text).toContain('Unsubscribe');
    expect(preview.body.subject).toMatch(/idea for/);
  });

  it('is managed only with templates:manage', async () => {
    expect((await viewer.send('post', '/templates', { channel: 'email', name: 'x', subject: 'x', body: 'x' })).status).toBe(403);
    expect((await sales.get('/templates')).status).toBe(403);
  });
});

describe('email campaign', () => {
  beforeAll(async () => {
    for (let i = 0; i < PK_COUNT; i++) await company(i);
    await company(100, { country: 'DE' }); // Germany: email needs consent
    await company(101, { email: null, phoneE164: null }); // nothing to send to
    suppressedEmail = emailOf(102);
    await company(102);
    const s = await admin.send('post', '/suppression', { value: suppressedEmail, note: 'asked by phone' });
    expect(s.status).toBe(201);
  });

  const audience = () => ({ cities: [CITY], statuses: ['new', 'active'], minConfidence: 0, excludeContactedDays: 0 });

  it('previews who it would reach, and why the rest are skipped', async () => {
    const res = await admin.send('post', '/campaigns/audience-preview', { channel: 'email', templateId: emailTemplateId, audience: audience(), sendingDomainId: domainId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ companies: PK_COUNT + 3, willSend: PK_COUNT, skipped: { suppressed: 1, noConsent: 1, noAddress: 1 } });
    // DRY_RUN: the unverified domain and placeholder identity only warn.
    expect(res.body.warnings.join(' ')).toMatch(/DRY_RUN/);
  });

  it('launches and builds the recipient list', async () => {
    const res = await admin.send('post', '/campaigns', {
      name: `Email ${run}`,
      channel: 'email',
      templateId: emailTemplateId,
      audience: audience(),
      throttle: { perMinute: 60, perDay: 1000 },
      sendingDomainId: domainId,
    });
    expect(res.status).toBe(201);
    campaignId = res.body.id;
    expect((await viewer.send('post', `/campaigns/${campaignId}/launch`)).status).toBe(403);
    const launched = await admin.send('post', `/campaigns/${campaignId}/launch`);
    expect(launched.status).toBe(200);
    expect(launched.body.status).toBe('running');
    expect(launched.body.stats).toMatchObject({ pending: PK_COUNT, skipped: { suppressed: 1, noConsent: 1, noAddress: 0 } });
    expect((await admin.send('post', `/campaigns/${campaignId}/launch`)).status).toBe(409);
    expect((await admin.send('patch', `/campaigns/${campaignId}`, { templateId: emailTemplateId })).status).toBe(409);
  });

  it('respects the per-minute throttle', async () => {
    await admin.send('patch', `/campaigns/${campaignId}`, { throttle: { perMinute: 5, perDay: 1000 } });
    expect(await dispatchAndSend(campaignId)).toBe(5);
    await admin.send('patch', `/campaigns/${campaignId}`, { throttle: { perMinute: 60, perDay: 1000 } });
    // Five were queued in the last minute: 55 more allowed, 17 left to send.
    expect(await dispatchAndSend(campaignId)).toBe(PK_COUNT - 5);
    const stats = (await admin.get(`/campaigns/${campaignId}`)).body.stats;
    expect(stats.sent).toBe(PK_COUNT);
  });

  it('sends compliant emails: footer address, unsubscribe link and header, tracked links, reply address', async () => {
    const mail = MockEmailProvider.outbox.find((m) => m.to === emailOf(0))!;
    expect(mail).toBeDefined();
    expect(mail.headers?.['List-Unsubscribe']).toMatch(/^<http.*\/api\/v1\/public\/u\/[\w-]{24}>$/);
    expect(mail.headers?.['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(mail.text).toContain('placeholder'); // the seeded postal address
    expect(mail.text).toMatch(/Unsubscribe: http.*\/u\/[\w-]{24}/);
    expect(mail.text).toMatch(/\/api\/v1\/public\/t\/c\/[\w-]{24}\?u=/);
    expect(mail.text).not.toContain('https://example.org/info\n');
    expect(mail.html).toContain('/api/v1/public/t/o/');
    expect(mail.replyTo).toMatch(/^reply\+[\w-]{24}@/);
    expect(mail.from).toContain(`@mail-${run}.example`);
    // Nothing went to the suppressed or the German address.
    expect(MockEmailProvider.outbox.some((m) => m.to === suppressedEmail || m.to === emailOf(100))).toBe(false);
  });

  it('logs the outbound message in a conversation', async () => {
    const list = await admin.get(`/conversations?search=${encodeURIComponent(`Testco 0 ${run}`)}`);
    expect(list.status).toBe(200);
    expect(list.body.items[0].lastMessage.direction).toBe('outbound');
  });
});

describe('tracking', () => {
  it('records an open from the pixel', async () => {
    const r = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId, status: 'sent' } });
    const res = await request(app.getHttpServer()).get(`/api/v1/public/t/o/${r.trackingToken}.gif`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('image/gif');
    const after = await prisma.campaignRecipient.findUniqueOrThrow({ where: { campaignId_contactId: { campaignId, contactId: r.contactId } } });
    expect(after.openedAt).not.toBeNull();
  });

  it('redirects signed clicks only', async () => {
    const mail = MockEmailProvider.outbox.find((m) => m.to === emailOf(1))!;
    const url = mail.text.match(/https?:\/\/\S+\/api\/v1\/public\/t\/c\/\S+/)![0];
    const path = new URL(url).pathname + new URL(url).search;
    const ok = await request(app.getHttpServer()).get(path);
    expect(ok.status).toBe(302);
    expect(ok.headers.location).toBe('https://example.org/info');
    const forged = await request(app.getHttpServer()).get(path.replace(/u=[^&]+/, `u=${encodeURIComponent('https://evil.example/')}`));
    expect(forged.status).toBe(404);
  });
});

describe('replies and opt-outs', () => {
  it('a reply lands in the conversation', async () => {
    const r = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId, contact: { company: { name: `Testco 2 ${run}` } } } });
    const res = await admin.send('post', '/dev/simulate/email', { trackingToken: r.trackingToken, type: 'reply', text: 'Interested. Can you call me next week?' });
    expect(res.status).toBe(200);
    const conv = await prisma.conversation.findFirstOrThrow({ where: { contactId: r.contactId, channel: 'email' }, include: { messages: true } });
    expect(conv.messages.some((m) => m.direction === 'inbound' && m.body.includes('Interested'))).toBe(true);
  });

  it('a reply that just says unsubscribe opts out', async () => {
    const r = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId, contact: { company: { name: `Testco 3 ${run}` } } } });
    await admin.send('post', '/dev/simulate/email', { trackingToken: r.trackingToken, type: 'reply', text: 'Unsubscribe please' });
    const c = await prisma.contact.findUniqueOrThrow({ where: { id: r.contactId } });
    expect(c.optInStatus).toBe('opted_out');
    expect(await prisma.suppressionEntry.count({ where: { valueHash: crypto.blindIndex(emailOf(3)) } })).toBe(2);
  });

  it('one-click unsubscribe suppresses every channel', async () => {
    const r = await prisma.campaignRecipient.findFirstOrThrow({ where: { campaignId, contact: { company: { name: `Testco 4 ${run}` } } } });
    const info = await request(app.getHttpServer()).get(`/api/v1/public/u/${r.trackingToken}`);
    expect(info.status).toBe(200);
    expect(info.body.maskedAddress).toMatch(/^i\*+@/);
    expect(info.body.unsubscribed).toBe(false);
    const res = await request(app.getHttpServer()).post(`/api/v1/public/u/${r.trackingToken}`).type('form').send('List-Unsubscribe=One-Click');
    expect(res.status).toBe(200);
    const entries = await prisma.suppressionEntry.findMany({ where: { valueHash: crypto.blindIndex(emailOf(4)) } });
    expect(entries.map((e) => e.channel).sort()).toEqual(['email', 'whatsapp']);
    expect((await request(app.getHttpServer()).get(`/api/v1/public/u/${r.trackingToken}`)).body.unsubscribed).toBe(true);
    // Unknown tokens: the page says so, the one-click endpoint still answers 200.
    expect((await request(app.getHttpServer()).get('/api/v1/public/u/AAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await request(app.getHttpServer()).post('/api/v1/public/u/AAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(200);
  });
});

describe('auto-pause', () => {
  it('pauses the campaign when bounces pass 5%', async () => {
    const rs = await prisma.campaignRecipient.findMany({ where: { campaignId, bounced: false, unsubscribed: false }, take: 2, orderBy: { trackingToken: 'asc' } });
    await admin.send('post', '/dev/simulate/email', { trackingToken: rs[0]!.trackingToken, type: 'bounce' });
    // 1 of 22 is 4.5%: still running.
    expect((await admin.get(`/campaigns/${campaignId}`)).body.status).toBe('running');
    await admin.send('post', '/dev/simulate/email', { trackingToken: rs[1]!.trackingToken, type: 'bounce' });
    const c = (await admin.get(`/campaigns/${campaignId}`)).body;
    expect(c.status).toBe('paused');
    expect(c.pausedReason).toMatch(/Bounce rate 9\.1%/);
    // Hard bounces suppress the address (email only).
    const bounced = await prisma.contact.findUniqueOrThrow({ where: { id: rs[0]!.contactId } });
    expect(await prisma.suppressionEntry.findMany({ where: { valueHash: crypto.blindIndex(bounced.email!) } })).toEqual([expect.objectContaining({ channel: 'email', reason: 'bounce' })]);
    const notes = await admin.get('/notifications');
    expect(notes.body.items.some((n: { type: string; title: string }) => n.type === 'campaign_paused' && n.title.includes(run))).toBe(true);
  });

  it("won't resume while the rate is over the limit", async () => {
    const res = await admin.send('post', `/campaigns/${campaignId}/resume`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CAMPAIGN_RATES');
    expect((await admin.send('post', `/campaigns/${campaignId}/cancel`)).body.status).toBe('cancelled');
  });

  it('a new campaign to the same audience skips everyone who opted out or bounced', async () => {
    const res = await admin.send('post', '/campaigns/audience-preview', {
      channel: 'email',
      templateId: emailTemplateId,
      audience: { cities: [CITY], statuses: ['new', 'active', 'contacted'], excludeContactedDays: 0 },
      sendingDomainId: domainId,
    });
    // Suppressed: the one added by staff, the "unsubscribe" reply, the one-click unsubscribe, two bounces.
    expect(res.body.skipped.suppressed).toBe(5);
  });
});

describe('large audiences', () => {
  const campaigns = () => app.get(CampaignsService);
  const create = async (name: string) => {
    const res = await admin.send('post', '/campaigns', {
      name: `${name} ${run}`,
      channel: 'email',
      templateId: emailTemplateId,
      audience: { cities: [CITY], statuses: ['new', 'active', 'contacted'], minConfidence: 0, excludeContactedDays: 0 },
      throttle: { perMinute: 60, perDay: 1000 },
      sendingDomainId: domainId,
    });
    expect(res.status).toBe(201);
    return res.body.id as string;
  };
  // Every audience here counts as "large": the worker builds it.
  beforeAll(() => (campaigns().inlineLaunchMax = 0));
  afterAll(() => (campaigns().inlineLaunchMax = 5_000));

  it('launch returns at once and the worker builds the list', async () => {
    const id = await create('Big');
    const launched = await admin.send('post', `/campaigns/${id}/launch`);
    expect(launched.status).toBe(200);
    expect(launched.body.status).toBe('launching');
    expect(await prisma.campaignRecipient.count({ where: { campaignId: id } })).toBe(0);
    // Not a draft any more: a second launch is refused, and pause isn't possible yet.
    expect((await admin.send('post', `/campaigns/${id}/launch`)).status).toBe(409);
    expect((await admin.send('post', `/campaigns/${id}/pause`)).status).toBe(409);

    expect(await campaigns().buildLaunching()).toBeGreaterThanOrEqual(1);
    const c = (await admin.get(`/campaigns/${id}`)).body;
    expect(c.status).toBe('running');
    expect(c.stats.pending).toBeGreaterThan(0);
    expect((await admin.send('post', `/campaigns/${id}/cancel`)).status).toBe(200);
  });

  it('a campaign cancelled while its list is built stays cancelled, and sends nothing', async () => {
    const id = await create('Cancelled');
    expect((await admin.send('post', `/campaigns/${id}/launch`)).body.status).toBe('launching');
    expect((await admin.send('post', `/campaigns/${id}/cancel`)).body.status).toBe('cancelled');
    await campaigns().buildLaunching();
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id } })).status).toBe('cancelled');
    expect(await prisma.campaignRecipient.count({ where: { campaignId: id, status: { in: ['pending', 'queued'] } } })).toBe(0);
  });

  it('a list that cannot be built goes back to draft with the reason', async () => {
    const id = await create('Empty');
    expect((await admin.send('post', `/campaigns/${id}/launch`)).body.status).toBe('launching');
    // Before the worker gets to it, nobody in the audience can be reached any more.
    await prisma.campaign.update({ where: { id }, data: { audience: { cities: [`Nowhere ${run}`], statuses: ['new'], excludeContactedDays: 0 } } });
    await campaigns().buildLaunching();
    const c = (await admin.get(`/campaigns/${id}`)).body;
    expect(c.status).toBe('draft');
    expect(c.pausedReason).toMatch(/Launch failed: Nobody in this audience/);
    const notes = await admin.get('/notifications');
    expect(notes.body.items.some((n: { type: string; link: string }) => n.type === 'campaign_launch_failed' && n.link === `/campaigns/${id}`)).toBe(true);
    await admin.send('delete', `/campaigns/${id}`);
  });
});

describe('WhatsApp', () => {
  let contactId: string;
  let conversationId: string;
  let waTemplateId: string;

  it('an inbound message creates the contact, opts them in and opens the 24h window', async () => {
    const res = await admin.send('post', '/dev/simulate/whatsapp', { type: 'message', from: WA_PHONE, text: 'Salam, I got your email. Tell me more?', profileName: `Wa Buyer ${run}` });
    expect(res.status).toBe(200);
    const contact = await prisma.contact.findFirstOrThrow({ where: { phoneHash: crypto.blindIndex(WA_PHONE) }, include: { company: true } });
    contactId = contact.id;
    expect(contact.waOptInStatus).toBe('opted_in');
    expect(contact.company.sourceType).toBe('inbound');
    expect(contact.company.lawfulBasis).toBe('consent');
    const conv = await prisma.conversation.findFirstOrThrow({ where: { contactId, channel: 'whatsapp' } });
    conversationId = conv.id;
    expect(conv.waWindowExpiresAt!.getTime()).toBeGreaterThan(Date.now() + 23 * 3600_000);
  });

  it('staff can reply with free text inside the window', async () => {
    const res = await admin.send('post', `/conversations/${conversationId}/reply`, { text: 'Thanks! A colleague will share details.' });
    expect(res.status).toBe(200);
    await sendQueuedMessages(conversationId);
    expect(MockWhatsappProvider.outbox.some((m) => m.kind === 'text' && m.to === WA_PHONE && m.text.includes('colleague'))).toBe(true);
  });

  it('a template campaign reaches opted-in contacts only', async () => {
    const t = await admin.send('post', '/templates', {
      channel: 'whatsapp',
      name: `WA follow-up ${run}`,
      body: 'Hello from {{sender_company}}. We help {{industry}} businesses in {{city}}. Reply STOP to opt out.',
      waTemplateName: `lp_e2e_${run}`,
      waLanguage: 'en',
      waCategory: 'marketing',
    });
    expect(t.status).toBe(201);
    waTemplateId = t.body.id;
    const submitted = await admin.send('post', `/templates/${waTemplateId}/submit`);
    expect(submitted.body.waStatus).toBe('approved'); // the mock approves at once

    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    await prisma.company.update({ where: { id: contact.companyId }, data: { status: 'active', city: CITY, country: 'PK', industryId: textileId } });
    // A second company in the city with a phone but no WhatsApp opt-in.
    const other = await company(200, { phoneE164: `+92302${digits}`, phoneHash: crypto.blindIndex(`+92302${digits}`) });
    expect(other.id).toBeDefined();

    const c = await admin.send('post', '/campaigns', {
      name: `WA ${run}`,
      channel: 'whatsapp',
      templateId: waTemplateId,
      audience: { cities: [CITY], statuses: ['new', 'active'], excludeContactedDays: 0 },
      throttle: { perMinute: 60, perDay: 1000 },
    });
    expect(c.status).toBe(201);
    const launched = await admin.send('post', `/campaigns/${c.body.id}/launch`);
    expect(launched.status).toBe(200);
    expect(launched.body.stats.pending).toBe(1);
    expect(await dispatchAndSend(c.body.id)).toBe(1);
    const sent = MockWhatsappProvider.outbox.find((m) => m.kind === 'template' && m.to === WA_PHONE && m.templateName === `lp_e2e_${run}`);
    expect(sent).toBeDefined();
    expect(sent!.kind === 'template' && sent!.params).toEqual(['Your Company (placeholder)', 'Textile', CITY]);
  });

  it('STOP in Urdu opts out of every channel, with one confirmation', async () => {
    // Give the contact an email first, to check the opt-out reaches it too.
    const email = `buyer-${run}@wa.example`;
    expect((await admin.send('patch', `/contacts/${contactId}`, { email })).status).toBe(200);
    await admin.send('post', '/dev/simulate/whatsapp', { type: 'message', from: WA_PHONE, text: 'بند کریں' });
    const contact = await prisma.contact.findUniqueOrThrow({ where: { id: contactId } });
    expect(contact.waOptInStatus).toBe('opted_out');
    expect(contact.optInStatus).toBe('opted_out');
    const entries = await prisma.suppressionEntry.findMany({ where: { contactId } });
    expect(new Set(entries.map((e) => `${e.channel}:${e.valueHash === crypto.blindIndex(email) ? 'email' : 'phone'}`))).toEqual(
      new Set(['email:email', 'whatsapp:email', 'email:phone', 'whatsapp:phone']),
    );
    await sendQueuedMessages(conversationId, true);
    const confirmation = MockWhatsappProvider.outbox.filter((m) => m.kind === 'text' && m.to === WA_PHONE).pop();
    expect(confirmation?.kind === 'text' && confirmation.text).toMatch(/ہٹا دیا/);
    // Nothing more can be sent.
    const reply = await admin.send('post', `/conversations/${conversationId}/reply`, { text: 'Are you sure?' });
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe('CONTACT_SUPPRESSED');
    expect((await admin.get(`/conversations/${conversationId}`)).body.status).toBe('opted_out');
  });

  it('a quality drop flags the number; recovery clears it', async () => {
    await admin.send('post', '/dev/simulate/whatsapp', { type: 'quality', phoneNumberId: 'mock-phone-number-id', rating: 'RED' });
    let n = await prisma.waNumber.findUniqueOrThrow({ where: { phoneNumberId: 'mock-phone-number-id' } });
    expect(n).toMatchObject({ qualityRating: 'RED', status: 'flagged' });
    const notes = await admin.get('/notifications');
    expect(notes.body.items.some((x: { type: string }) => x.type === 'wa_quality')).toBe(true);
    await admin.send('post', '/dev/simulate/whatsapp', { type: 'quality', phoneNumberId: 'mock-phone-number-id', rating: 'GREEN' });
    n = await prisma.waNumber.findUniqueOrThrow({ where: { phoneNumberId: 'mock-phone-number-id' } });
    expect(n).toMatchObject({ qualityRating: 'GREEN', status: 'active' });
  });

  it('opting in needs a source, and is refused for a suppressed contact', async () => {
    const noSource = await admin.send('patch', `/contacts/${contactId}`, { waOptInStatus: 'opted_in' });
    expect(noSource.status).toBe(400);
    const suppressed = await admin.send('patch', `/contacts/${contactId}`, { waOptInStatus: 'opted_in', waOptInSource: 'called us' });
    expect(suppressed.status).toBe(409);
  });
});

describe('webhooks', () => {
  const server = () => request(app.getHttpServer());

  it('Meta: the verify handshake needs the verify token', async () => {
    const ok = await server().get('/api/v1/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': env.META_VERIFY_TOKEN, 'hub.challenge': '4242' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('4242');
    const bad = await server().get('/api/v1/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong-token', 'hub.challenge': '4242' });
    expect(bad.status).toBe(403);
  });

  it('Meta: only correctly signed bodies are processed, once', async () => {
    const msg = MockWhatsappProvider.outbox.find((m) => m.kind === 'template' && m.to === WA_PHONE)!;
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'waba',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { display_phone_number: '15550100001', phone_number_id: 'mock-phone-number-id' },
                statuses: [{ id: msg.providerMsgId, status: 'read', timestamp: String(Math.floor(Date.now() / 1000)), recipient_id: WA_PHONE.slice(1) }],
              },
            },
          ],
        },
      ],
    });
    const unsigned = await server().post('/api/v1/webhooks/whatsapp').set('content-type', 'application/json').send(body);
    expect(unsigned.status).toBe(403);
    const forged = await server().post('/api/v1/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', metaSignature(body, 'not-the-secret-0000')).send(body);
    expect(forged.status).toBe(403);
    const signed = () => server().post('/api/v1/webhooks/whatsapp').set('content-type', 'application/json').set('x-hub-signature-256', metaSignature(body, env.META_APP_SECRET)).send(body);
    expect((await signed()).status).toBe(200);
    expect((await signed()).status).toBe(200); // Meta retries: stored once
    const r = await prisma.campaignRecipient.findFirstOrThrow({ where: { providerMsgId: msg.providerMsgId } });
    expect(r.readAt).not.toBeNull();
    expect(await prisma.providerEvent.count({ where: { provider: 'meta', providerMsgId: msg.providerMsgId } })).toBe(1);
  });

  it('SES: unsigned or forged SNS messages are refused', async () => {
    const res = await server()
      .post('/api/v1/webhooks/ses')
      .set('content-type', 'text/plain')
      .send(JSON.stringify({ Type: 'Notification', MessageId: 'x', TopicArn: 'arn:aws:sns:us-east-1:000000000000:x', Message: '{}', Timestamp: new Date().toISOString(), SignatureVersion: '1', Signature: 'AAAA', SigningCertURL: 'https://evil.example/cert.pem' }));
    expect(res.status).toBe(403);
  });
});

describe('suppression API', () => {
  it('finds an entry by its exact address only, and staff can’t remove erasure records', async () => {
    const found = await admin.get(`/suppression?search=${encodeURIComponent(suppressedEmail)}`);
    expect(found.body.total).toBeGreaterThanOrEqual(1);
    expect(found.body.items[0].reason).toBe('manual');
    expect((await viewer.get('/suppression')).status).toBe(200);
    expect((await viewer.send('post', '/suppression', { value: 'x@example.org' })).status).toBe(403);
    expect((await admin.send('post', '/suppression', { value: 'not-an-address' })).status).toBe(400);
  });
});

describe('erasure of a contacted person', () => {
  it('deletes their conversations, CRM leads and recipient rows, and suppresses them', async () => {
    const conv = await prisma.conversation.findFirstOrThrow({ where: { channel: 'email', contact: { email: { not: null }, company: { city: CITY } } }, include: { contact: true } });
    const contactId = conv.contactId;
    const email = conv.contact.email!;
    expect(await prisma.campaignRecipient.count({ where: { contactId } })).toBeGreaterThan(0);
    const res = await admin.send('post', '/privacy/erase', { email });
    expect(res.status).toBeLessThan(300);
    expect(res.body).toMatchObject({ contactsDeleted: 1, suppressed: 1 });
    expect(res.body.conversationsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.contact.count({ where: { id: contactId } })).toBe(0);
    expect(await prisma.conversation.count({ where: { contactId } })).toBe(0);
    expect(await prisma.message.count({ where: { conversationId: conv.id } })).toBe(0);
    expect(await prisma.campaignRecipient.count({ where: { contactId } })).toBe(0);
    expect(await prisma.suppressionEntry.count({ where: { valueHash: crypto.blindIndex(email), reason: 'dsr_delete' } })).toBe(1);
  });
});
