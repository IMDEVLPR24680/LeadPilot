/**
 * Fills a database with synthetic data for the load tests (docs/load-test-results.md):
 *
 *   - 1,000,000 companies and 1,500,000 contacts across every industry, spread over a year
 *   - a sent email campaign with 300,000 recipients over the last 90 days (opens, clicks,
 *     replies, bounces), for the analytics scenario
 *   - 100,000 conversations whose last outbound message is 4–6 days old and unanswered,
 *     for the "no reply" sweep
 *   - 2,000 qualified leads in the CRM
 *
 * Every address is on an `.example` domain (reserved, never deliverable); phone numbers are
 * made up and only ever stored in the load database (DRY_RUN stops any send). Emails, phones,
 * names and message bodies are encrypted exactly as the app stores them.
 *
 * Run against the load database only (it refuses otherwise):
 *   LOAD_DATA=yes DATABASE_URL=postgresql://…/leadpilot_load pnpm --filter @leadpilot/api load:generate
 * Options: LOAD_COMPANIES (default 1000000), LOAD_SCALE (multiplies every count, e.g. 0.01).
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { FieldCrypto } from '../common/crypto/field-crypto';
import { getEnv } from '../config/env';

const DAY = 86_400_000;
const CITIES: [string, string][] = [
  ['Karachi', 'PK'], ['Lahore', 'PK'], ['Faisalabad', 'PK'], ['Dubai', 'AE'], ['Riyadh', 'SA'], ['London', 'GB'],
  ['Manchester', 'GB'], ['Berlin', 'DE'], ['Toronto', 'CA'], ['New York', 'US'], ['Austin', 'US'], ['Sydney', 'AU'],
];
const STATUSES = ['new', 'new', 'new', 'new', 'new', 'active', 'active', 'contacted', 'contacted', 'qualified', 'review', 'customer', 'do_not_contact'] as const;
const SOURCE_TYPES = ['provider_api', 'provider_api', 'crawler', 'import'] as const;
const FIRST = ['Ayesha', 'Bilal', 'Sara', 'Omar', 'Hina', 'Usman', 'Emma', 'Liam', 'Noah', 'Mia', 'Ali', 'Zara'];
const LAST = ['Khan', 'Ahmed', 'Malik', 'Smith', 'Brown', 'Iqbal', 'Shah', 'Taylor', 'Hussain', 'Wilson'];

let seed = 42;
/** Deterministic pseudo-random, so two runs build the same shape. */
function rand(): number {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
}
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const ago = (maxDays: number, minDays = 0) => new Date(Date.now() - (minDays + rand() * (maxDays - minDays)) * DAY);
/** Valid-looking numbers (+92 300 xxxxxxx) so phone search works; they exist only in the load database and DRY_RUN stops any send. */
const phone = (i: number) => `+92300${String(i % 10_000_000).padStart(7, '0')}`;

async function inBatches(total: number, size: number, parallel: number, make: (from: number, to: number) => Promise<void>, label: string): Promise<void> {
  const started = Date.now();
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < total) {
      const from = next;
      const to = Math.min(total, next + size);
      next = to;
      await make(from, to);
      done += to - from;
      if (done % (size * 20) < size || done === total) {
        process.stdout.write(`\r${label}: ${done.toLocaleString()} / ${total.toLocaleString()} (${Math.round((Date.now() - started) / 1000)} s)   `);
      }
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
  process.stdout.write('\n');
}

async function main(): Promise<void> {
  const env = getEnv();
  if (process.env.LOAD_DATA !== 'yes') throw new Error('Set LOAD_DATA=yes to confirm this database is for load tests');
  if (env.DEPLOY_ENV === 'production' || (env.NODE_ENV === 'production' && env.DEPLOY_ENV !== 'staging')) {
    throw new Error('Refusing to generate load data outside a load or staging database');
  }
  const scale = Number(process.env.LOAD_SCALE ?? 1);
  const nCompanies = Math.round(Number(process.env.LOAD_COMPANIES ?? 1_000_000) * scale);
  const nExtraContacts = Math.round(nCompanies / 2);
  const nRecipients = Math.min(Math.round(300_000 * scale), nCompanies);
  const nConversations = Math.min(Math.round(100_000 * scale), nCompanies);
  const nLeads = Math.min(Math.round(2_000 * scale), nConversations);

  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
  const run = randomBytes(3).toString('hex');
  try {
    const industries = await db.industry.findMany({ where: { active: true }, select: { id: true } });
    const owner = await db.user.findFirstOrThrow({ orderBy: { createdAt: 'asc' }, select: { id: true } });
    const template = await db.template.findFirst({ where: { channel: 'email' }, select: { id: true } });
    if (!industries.length || !template) throw new Error('Seed the database first (industries and an email template)');
    process.stdout.write(`Load data run ${run}: ${nCompanies.toLocaleString()} companies, ${(nCompanies + nExtraContacts).toLocaleString()} contacts\n`);

    // ── Companies and their first contact ──────────────────────────────────
    const companyIds: string[] = new Array(nCompanies);
    const contactIds: string[] = new Array(nCompanies);
    await inBatches(nCompanies, 5_000, 4, async (from, to) => {
      const companies: Prisma.CompanyCreateManyInput[] = [];
      const contacts: Prisma.ContactCreateManyInput[] = [];
      for (let i = from; i < to; i++) {
        const id = randomUUID();
        companyIds[i] = id;
        const [city, country] = pick(CITIES);
        const domain = `lc${run}-${i}.example`;
        const email = `info@${domain}`;
        const tel = phone(i);
        const created = ago(365);
        companies.push({
          id,
          name: `Loadco ${i} ${city}`,
          normalizedName: `loadco ${i} ${city.toLowerCase()}`,
          website: `https://${domain}`,
          domain,
          email: crypto.encrypt(email),
          emailHash: crypto.blindIndex(email),
          phoneE164: crypto.encrypt(tel),
          phoneHash: crypto.blindIndex(tel),
          city,
          country,
          industryId: pick(industries).id,
          industryConfidence: 0.5 + rand() * 0.5,
          categoryMethod: 'rule',
          tags: i % 10 === 0 ? ['load-tagged'] : [],
          sourceType: pick(SOURCE_TYPES),
          sourceUrl: `https://${domain}/contact`,
          collectedAt: created,
          dedupeHash: `load-${run}-${i}`,
          status: pick(STATUSES),
          createdAt: created,
        });
        const contactId = randomUUID();
        contactIds[i] = contactId;
        const person = `${pick(FIRST)} ${pick(LAST)}`;
        const personEmail = `person${i}@${domain}`;
        contacts.push({
          id: contactId,
          companyId: id,
          name: crypto.encrypt(person),
          role: 'Manager',
          email: crypto.encrypt(personEmail),
          emailHash: crypto.blindIndex(personEmail),
          optInStatus: rand() < 0.1 ? 'opted_in' : 'unknown',
          waOptInStatus: rand() < 0.05 ? 'opted_in' : 'unknown',
          createdAt: created,
        });
      }
      await db.company.createMany({ data: companies });
      await db.contact.createMany({ data: contacts });
    }, 'Companies + first contacts');

    // ── Second contacts for half the companies ─────────────────────────────
    await inBatches(nExtraContacts, 5_000, 4, async (from, to) => {
      const contacts: Prisma.ContactCreateManyInput[] = [];
      for (let k = from; k < to; k++) {
        const i = k * 2;
        const personEmail = `sales${i}@lc${run}-${i}.example`;
        const tel = phone(i + 5_000_000);
        contacts.push({
          companyId: companyIds[i]!,
          name: crypto.encrypt(`${pick(FIRST)} ${pick(LAST)}`),
          role: 'Sales',
          email: crypto.encrypt(personEmail),
          emailHash: crypto.blindIndex(personEmail),
          phoneE164: crypto.encrypt(tel),
          phoneHash: crypto.blindIndex(tel),
        });
      }
      await db.contact.createMany({ data: contacts });
    }, 'Second contacts');

    // ── A sent campaign over the last 90 days ──────────────────────────────
    const campaign = await db.campaign.create({
      data: { name: `[load] history ${run}`, channel: 'email', templateId: template.id, ownerId: owner.id, status: 'completed', startedAt: ago(90, 89), completedAt: ago(1) },
    });
    await inBatches(nRecipients, 5_000, 4, async (from, to) => {
      const rows: Prisma.CampaignRecipientCreateManyInput[] = [];
      for (let i = from; i < to; i++) {
        const sentAt = ago(90);
        const after = (h: number) => new Date(sentAt.getTime() + rand() * h * 3_600_000);
        const bounced = rand() < 0.01;
        const opened = !bounced && rand() < 0.25;
        rows.push({
          campaignId: campaign.id,
          contactId: contactIds[i]!,
          status: bounced ? 'bounced' : 'delivered',
          trackingToken: randomBytes(16).toString('base64url'),
          attempts: 1,
          providerMsgId: `load-${run}-${i}`,
          queuedAt: sentAt,
          sentAt,
          deliveredAt: bounced ? null : after(1),
          openedAt: opened ? after(48) : null,
          clickedAt: opened && rand() < 0.2 ? after(72) : null,
          repliedAt: opened && rand() < 0.04 ? after(96) : null,
          bounced,
        });
      }
      await db.campaignRecipient.createMany({ data: rows });
    }, 'Campaign recipients');

    // ── Unanswered conversations for the "no reply" sweep ──────────────────
    const conversationIds: string[] = new Array(nConversations);
    const body = crypto.encrypt('Hello from LeadPilot (synthetic load-test message).');
    await inBatches(nConversations, 2_000, 4, async (from, to) => {
      const conversations: Prisma.ConversationCreateManyInput[] = [];
      const messages: Prisma.MessageCreateManyInput[] = [];
      for (let i = from; i < to; i++) {
        const id = randomUUID();
        conversationIds[i] = id;
        const out = ago(6, 4);
        const answered = rand() < 0.1;
        const inbound = answered ? new Date(out.getTime() + 3_600_000) : null;
        conversations.push({
          id,
          contactId: contactIds[i]!,
          channel: 'email',
          campaignId: campaign.id,
          lastOutboundAt: out,
          lastInboundAt: inbound,
          lastMessageAt: inbound ?? out,
          createdAt: out,
        });
        messages.push({ conversationId: id, direction: 'outbound', body, campaignId: campaign.id, providerMsgId: `load-conv-${run}-${i}`, status: 'delivered', createdAt: out });
        if (inbound) messages.push({ conversationId: id, direction: 'inbound', body, createdAt: inbound });
      }
      await db.conversation.createMany({ data: conversations });
      await db.message.createMany({ data: messages });
    }, 'Conversations');

    // ── Qualified leads ────────────────────────────────────────────────────
    await inBatches(nLeads, 1_000, 2, async (from, to) => {
      const rows: Prisma.CrmLeadCreateManyInput[] = [];
      for (let i = from; i < to; i++) {
        rows.push({
          companyId: companyIds[i]!,
          contactId: contactIds[i]!,
          conversationId: conversationIds[i]!,
          stage: pick(['new', 'contacted', 'meeting', 'proposal', 'won', 'lost'] as const),
          handoverSummary: crypto.encrypt('Synthetic handover summary for load testing.'),
          createdAt: ago(90),
        });
      }
      await db.crmLead.createMany({ data: rows });
    }, 'CRM leads');

    await db.$executeRawUnsafe('ANALYZE');
    process.stdout.write(`Done. Search samples: email info@lc${run}-12345.example, phone ${phone(12345)}\n`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
