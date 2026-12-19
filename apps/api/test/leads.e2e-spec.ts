/**
 * Phase 2 acceptance, API side:
 *  - internal endpoints: service token, outside /api/v1
 *  - ingest: dedupe by domain and by name+phone+city, merge (most recent wins,
 *    hand-edited fields kept), unchanged content only touches last-seen, audit rows
 *  - categorisation: low confidence → review queue, manual re-categorise sticks
 *  - leads API: list/filter, edit, bulk, CSV import/export, RBAC scopes
 *  - sources: blocked → alert, unblock; job progress + notifications
 *  - privacy: export and erase (suppression), retention sweep
 *
 * Needs a migrated + seeded database (see docs/runbook.md).
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { SchedulerService } from '../src/extraction/scheduler.service';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, signIn } from './helpers';

const env = getEnv();
const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL!;
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const run = Date.now().toString(36);
const TOKEN = env.INTERNAL_SERVICE_TOKEN;

let app: NestExpressApplication;
let admin: Browser;
let viewer: Browser;
let sales: Browser;
let sourceId: string;
let jobId: string;
let textileId: string;
let medicalId: string;

const internal = (method: 'get' | 'post' | 'patch', path: string, body?: object, token: string | null = TOKEN) => {
  let req = request(app.getHttpServer())[method](path);
  if (token) req = req.set('X-Service-Token', token);
  return body ? req.send(body) : req;
};

const listing = (over: Record<string, unknown> = {}) => ({
  name: `Alpha Textiles ${run}`,
  website: `https://www.alpha-${run}.example/`,
  emails: [`sales@alpha-${run}.example`],
  phones: ['+922134567890'],
  city: 'Karachi',
  country: 'PK',
  placeId: `place-alpha-${run}`,
  sourceUrl: `https://www.alpha-${run}.example/`,
  contentHash: 'hash-1',
  industrySlug: 'textile',
  industryConfidence: 0.9,
  categoryMethod: 'rule',
  categoryReason: 'Keywords: textile',
  ...over,
});

const ingest = (listings: object[]) => internal('post', '/internal/ingest', { jobId, listings });
const findByDomain = (domain: string) => db.company.findFirst({ where: { domain } });

beforeAll(async () => {
  await resetDemoAccounts(db, crypto, ADMIN_EMAIL);
  app = await createTestApp();
  admin = (await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD)).browser;
  viewer = (await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD)).browser;
  sales = (await signIn(app, 'sales.textile@leadpilot.local', DEMO_PASSWORD)).browser;
  const industries = (await admin.get('/industries')).body as { id: string; slug: string }[];
  textileId = industries.find((i) => i.slug === 'textile')!.id;
  medicalId = industries.find((i) => i.slug === 'medical')!.id;
}, 120_000);

afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

describe('internal endpoints', () => {
  it('need the service token', async () => {
    expect((await internal('get', '/internal/industries', undefined, null)).status).toBe(401);
    expect((await internal('get', '/internal/industries', undefined, 'wrong-token')).status).toBe(401);
    const ok = await internal('get', '/internal/industries');
    expect(ok.status).toBe(200);
    expect(ok.body.map((i: { slug: string }) => i.slug)).toEqual(expect.arrayContaining(['textile', 'medical']));
  });

  it('are not reachable under the public /api/v1 prefix', async () => {
    const res = await request(app.getHttpServer()).get('/api/v1/internal/industries').set('X-Service-Token', TOKEN);
    expect(res.status).toBe(404);
  });
});

describe('sources and jobs', () => {
  it('creates a source and a job (the extractor being offline leaves it queued)', async () => {
    const src = await admin.send('post', '/sources', {
      name: `Places test ${run}`,
      connector: 'places_discovery',
      schedule: '0 3 * * 1',
      defaultQuery: { text: 'textile companies', city: 'Karachi', country: 'PK', maxResults: 5 },
    });
    expect(src.status).toBe(201);
    sourceId = src.body.id;
    const job = await admin.send('post', '/extraction-jobs', { sourceId, query: { text: 'textile companies', city: 'Karachi', country: 'PK', maxResults: 5 } });
    expect(job.status).toBe(201);
    expect(job.body.status).toBe('queued');
    jobId = job.body.id;
    const again = await admin.send('post', '/extraction-jobs', { sourceId, query: { text: 'x x', maxResults: 1 } });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('JOB_ALREADY_RUNNING');
  });

  it('rejects a bad cron expression', async () => {
    const res = await admin.send('patch', `/sources/${sourceId}`, { schedule: 'every monday' });
    expect(res.status).toBe(400);
  });

  it('gives the worker its job, and takes progress', async () => {
    const job = await internal('get', `/internal/jobs/${jobId}`);
    expect(job.body.source.connector).toBe('places_discovery');
    const res = await internal('patch', `/internal/jobs/${jobId}`, { status: 'running', stats: { discovered: 3 } });
    expect(res.body.status).toBe('running');
  });
});

describe('ingest, dedupe and merge', () => {
  const domain = `alpha-${run}.example`;

  it('creates a categorised lead with provenance and encrypted PII', async () => {
    const res = await ingest([listing()]);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ created: 1, updated: 0, review: 0 });
    const c = await findByDomain(domain);
    expect(c).toMatchObject({ status: 'new', industryId: textileId, categoryMethod: 'rule', placeId: `place-alpha-${run}`, sourceId });
    expect(c!.email).toMatch(/^enc:v1:/);
    expect(c!.sourceUrl).toContain(domain);
    expect(c!.retentionUntil!.getTime()).toBeGreaterThan(Date.now() + 700 * 86_400_000);
  });

  it('same content again only refreshes last-seen', async () => {
    const before = await findByDomain(domain);
    const res = await ingest([listing()]);
    expect(res.body).toMatchObject({ created: 0, updated: 0, unchanged: 1 });
    const after = await findByDomain(domain);
    expect(after!.lastSeenAt!.getTime()).toBeGreaterThanOrEqual(before!.lastSeenAt!.getTime());
    expect(after!.updatedAt.getTime()).toBeGreaterThanOrEqual(before!.updatedAt.getTime());
  });

  it('a second place on the same domain merges into the same lead (newest non-empty wins)', async () => {
    const res = await ingest([listing({ placeId: undefined, website: `http://${domain}/about`, emails: [`info@${domain}`], phones: [], contentHash: 'hash-2' })]);
    expect(res.body).toMatchObject({ created: 0, updated: 1 });
    const c = await findByDomain(domain);
    const detail = await admin.get(`/leads/${c!.id}`);
    expect(detail.body.email).toBe(`info@${domain}`);
    expect(detail.body.phone).toBe('+922134567890'); // empty value doesn't blank it
    const merges = await db.auditLog.count({ where: { action: 'lead.merge', entityId: c!.id } });
    expect(merges).toBe(1);
  });

  it('keeps fields an admin edited by hand', async () => {
    const c = await findByDomain(domain);
    const edit = await admin.send('patch', `/leads/${c!.id}`, { email: `ceo@${domain}` });
    expect(edit.status).toBe(200);
    expect(edit.body.editedFields).toContain('email');
    await ingest([listing({ emails: [`new@${domain}`], city: 'Lahore', contentHash: 'hash-3' })]);
    const detail = await admin.get(`/leads/${c!.id}`);
    expect(detail.body.email).toBe(`ceo@${domain}`);
    expect(detail.body.city).toBe('Lahore');
  });

  it('dedupes leads without a website by name + phone + city', async () => {
    const base = { website: undefined, placeId: undefined, sourceUrl: `https://directory.example/${run}`, phones: ['+922135551234'] };
    const r1 = await ingest([listing({ ...base, name: `Saddar Fabric House ${run} (Pvt.) Ltd.` })]);
    const r2 = await ingest([listing({ ...base, name: `saddar fabric house ${run}`, contentHash: 'other' })]);
    expect(r1.body.created).toBe(1);
    expect(r2.body.created).toBe(0);
    expect(await db.company.count({ where: { normalizedName: `saddar fabric house ${run}` } })).toBe(1);
  });
});

describe('review queue and re-categorisation', () => {
  const domain = `harbour-${run}.example`;
  let id: string;

  it('sends low-confidence leads to review', async () => {
    const res = await ingest([
      listing({ name: `Harbour Trading ${run}`, website: `https://${domain}/`, sourceUrl: `https://${domain}/`, placeId: undefined, industryConfidence: 0.3, categoryMethod: 'llm' }),
    ]);
    expect(res.body.review).toBe(1);
    id = (await findByDomain(domain))!.id;
    const queue = await admin.get(`/leads/review?search=${encodeURIComponent(`Harbour Trading ${run}`)}`);
    expect(queue.body.items.map((l: { id: string }) => l.id)).toContain(id);
  });

  it('an admin re-categorises it, and later crawls keep that choice', async () => {
    const res = await admin.send('post', `/leads/${id}/recategorise`, { industryId: medicalId });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: 'active', categoryMethod: 'manual', industryConfidence: 1 });
    await ingest([listing({ name: `Harbour Trading ${run}`, website: `https://${domain}/`, sourceUrl: `https://${domain}/`, placeId: undefined, industryConfidence: 0.2, contentHash: 'later' })]);
    const after = await admin.get(`/leads/${id}`);
    expect(after.body.industry.id).toBe(medicalId);
    expect(after.body.status).toBe('active');
  });

  it('filters by industry and confidence', async () => {
    const res = await admin.get(`/leads?industryId=${medicalId}&search=${encodeURIComponent(`Harbour Trading ${run}`)}`);
    expect(res.body.total).toBe(1);
  });
});

describe('leads API', () => {
  it('viewers can read but not edit; sales staff see only assigned leads', async () => {
    const list = await viewer.get('/leads');
    expect(list.status).toBe(200);
    expect(list.body.total).toBeGreaterThan(0);
    const id = list.body.items[0].id;
    expect((await viewer.send('patch', `/leads/${id}`, { city: 'X' })).status).toBe(403);
    // Sales staff see exactly the companies with a qualified lead assigned to them (P4).
    const mine = await sales.get('/leads?pageSize=200');
    expect(mine.status).toBe(200);
    const me = (await sales.get('/auth/me')).body.id as string;
    const assigned = await db.company.count({ where: { crmLeads: { some: { assignedToId: me } } } });
    expect(mine.body.total).toBe(assigned);
    expect(mine.body.total).toBeLessThan(list.body.total);
  });

  it('rejects an edit that would duplicate another lead', async () => {
    const a = await findByDomain(`alpha-${run}.example`);
    const res = await admin.send('patch', `/leads/${a!.id}`, { website: `https://harbour-${run}.example/` });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('LEAD_DUPLICATE');
  });

  it('imports a CSV: creates, merges duplicates, reports bad rows', async () => {
    const csv = [
      'name,website,email,phone,city,country,industry',
      `Import One ${run},https://import1-${run}.example,hello@import1-${run}.example,021 3456 7000,Karachi,PK,textile`,
      `Import One Again ${run},https://www.import1-${run}.example/,,,,PK,`,
      `,https://noname.example,,,,PK,`,
      `Bad Phone ${run},,,12345,Karachi,PK,`,
      `Bad Industry ${run},,,,Karachi,PK,banking`,
    ].join('\n');
    const res = await admin.send('post', '/leads/import', { csv, sourceDescription: `e2e import ${run}`, lawfulBasis: 'legitimate_interest' });
    expect(res.status).toBe(200);
    expect(res.body.created).toBe(1);
    expect(res.body.updated).toBe(1);
    expect(res.body.rejected.map((r: { row: number }) => r.row)).toEqual([4, 5, 6]);
    const c = await findByDomain(`import1-${run}.example`);
    expect(c).toMatchObject({ sourceType: 'import', categoryMethod: 'import', industryId: textileId, name: `Import One Again ${run}` });
  });

  it('exports CSV with formula-looking cells neutralised', async () => {
    await ingest([listing({ name: `=HYPERLINK("x") ${run}`, website: `https://formula-${run}.example/`, sourceUrl: `https://formula-${run}.example/`, placeId: undefined })]);
    const res = await admin.get(`/leads/export?search=${encodeURIComponent(`HYPERLINK("x") ${run}`)}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.text.split('\n')[0]).toContain('name,website,email');
    expect(res.text).toContain(`'=HYPERLINK`);
  });

  it('bulk sets status', async () => {
    const ids = (await admin.get(`/leads?search=${run}&pageSize=200`)).body.items.map((l: { id: string }) => l.id);
    const res = await admin.send('post', '/leads/bulk', { action: 'set_status', status: 'active', ids });
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(ids.length);
  });
});

describe('blocked sources and notifications', () => {
  it('a CAPTCHA report blocks the source and alerts admins; jobs refuse to start', async () => {
    const res = await internal('post', `/internal/sources/${sourceId}/blocked`, { reason: 'The directory showed a CAPTCHA', url: 'https://directory.example/' });
    expect(res.status).toBe(204);
    const sources = (await admin.get('/sources')).body as { id: string; status: string; blockedReason: string }[];
    expect(sources.find((s) => s.id === sourceId)).toMatchObject({ status: 'blocked', blockedReason: 'The directory showed a CAPTCHA' });
    const notes = await admin.get('/notifications');
    expect(notes.body.items.some((n: { type: string; title: string }) => n.type === 'source_blocked' && n.title.includes(run))).toBe(true);
    expect((await admin.send('post', `/extraction-jobs/${jobId}/retry`)).status).toBe(409);
  });

  it('a finished job with CAPTCHA sites tells admins', async () => {
    // Start from an empty unread list, so older notifications can't crowd this one out.
    await admin.send('post', '/notifications/all/read');
    const res = await internal('patch', `/internal/jobs/${jobId}`, { status: 'succeeded', stats: { captcha: 2 } });
    expect(res.body.status).toBe('succeeded');
    const notes = await admin.get('/notifications?unread=true');
    expect(notes.body.items.some((n: { type: string }) => n.type === 'captcha_sites')).toBe(true);
    await admin.send('post', '/notifications/all/read');
    expect((await admin.get('/notifications')).body.unread).toBe(0);
  });

  it('unblocking leaves the source paused', async () => {
    const res = await admin.send('post', `/sources/${sourceId}/unblock`);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('paused');
  });
});

describe('privacy and retention', () => {
  it('exports and erases a data subject, then suppresses them', async () => {
    const email = `privacy-${run}@example.org`;
    await ingest([listing({ name: `Privacy Co ${run}`, website: `https://privacy-${run}.example/`, sourceUrl: `https://privacy-${run}.example/`, placeId: undefined, emails: [email] })]);
    expect((await viewer.send('post', '/privacy/export', { email })).status).toBe(403);

    const exported = await admin.send('post', '/privacy/export', { email });
    expect(exported.status).toBe(200);
    expect(exported.body.companies).toHaveLength(1);
    expect(exported.body.companies[0].email).toBe(email);

    const erased = await admin.send('post', '/privacy/erase', { email });
    expect(erased.body).toMatchObject({ companiesCleared: 1, suppressed: 1 });
    const c = await findByDomain(`privacy-${run}.example`);
    expect(c!.email).toBeNull();
    expect(await db.suppressionEntry.count({ where: { valueHash: crypto.blindIndex(email), reason: 'dsr_delete' } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: 'privacy.erase' } })).toBeGreaterThan(0);
  });

  it('the retention sweep deletes unworked leads not seen within the retention period', async () => {
    await ingest([listing({ name: `Stale Co ${run}`, website: `https://stale-${run}.example/`, sourceUrl: `https://stale-${run}.example/`, placeId: undefined })]);
    const stale = await findByDomain(`stale-${run}.example`);
    const old = new Date(Date.now() - 800 * 86_400_000);
    await db.company.update({ where: { id: stale!.id }, data: { lastSeenAt: old, collectedAt: old } });
    const deleted = await app.get(SchedulerService).retentionSweep(new Date());
    expect(deleted).toBeGreaterThanOrEqual(1);
    expect(await findByDomain(`stale-${run}.example`)).toBeNull();
    expect(await findByDomain(`alpha-${run}.example`)).not.toBeNull();
  });
});
