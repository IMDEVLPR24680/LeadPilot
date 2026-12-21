/**
 * Phase 6: what lets the API run as several instances and hold up at volume.
 *
 *  - rate-limit counters and locks live in Redis, shared by every instance
 *  - a time rule reaches every matching lead, over several ticks if needed
 *  - the nightly maintenance job: audit log partitions ahead, retention by dropping
 *    whole months, webhook and outbox clean-up
 *  - the audit log stays append-only after partitioning
 *  - the lead list stops counting and paging at 10,000; the CSV export streams
 */
import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import type Redis from 'ioredis';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { AutomationEngine } from '../src/automation/engine.service';
import { MaintenanceService, expiredPartitions, monthStart } from '../src/maintenance/maintenance.service';
import { BASE_PRISMA, PRISMA } from '../src/prisma/prisma.module';
import type { AppPrismaClient } from '../src/prisma/prisma.extension';
import { REDIS } from '../src/redis/redis.module';
import { withRedisLock } from '../src/redis/lock';
import { RedisThrottlerStorage } from '../src/redis/throttler-storage';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, signIn } from './helpers';

const env = getEnv();
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const digits = String(Date.now()).slice(-7);
const DAY = 86_400_000;

let app: NestExpressApplication;
let prisma: AppPrismaClient;
let base: PrismaClient;
let redis: Redis;
let admin: Browser;
const ruleIds: string[] = [];

beforeAll(async () => {
  const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });
  await resetDemoAccounts(db, new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY), process.env.SEED_ADMIN_EMAIL!);
  await db.$disconnect();
  app = await createTestApp();
  prisma = app.get(PRISMA);
  base = app.get(BASE_PRISMA);
  redis = app.get(REDIS);
  admin = (await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD)).browser;
  await prisma.appSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: { automationPaused: false } });
});

afterAll(async () => {
  await prisma.automationRule.updateMany({ where: { id: { in: ruleIds } }, data: { active: false } });
  await app.close();
});

describe('several instances', () => {
  it('rate-limit counters are shared through Redis and block past the limit', async () => {
    const a = new RedisThrottlerStorage(redis);
    const b = new RedisThrottlerStorage(redis); // a second API instance
    const key = `e2e-${digits}`;
    expect((await a.increment(key, 60_000, 2, 30_000, 'default')).isBlocked).toBe(false);
    expect((await b.increment(key, 60_000, 2, 30_000, 'default')).totalHits).toBe(2);
    const third = await a.increment(key, 60_000, 2, 30_000, 'default');
    expect(third.isBlocked).toBe(true);
    expect(third.timeToBlockExpire).toBeGreaterThan(0);
    expect((await b.increment(key, 60_000, 2, 30_000, 'default')).isBlocked).toBe(true);
  });

  it('a lock runs the work once while another holder has it, and frees it after', async () => {
    const key = `lp:lock:e2e:${digits}`;
    let inner: string | undefined = 'not run';
    const outer = await withRedisLock(redis, key, 10_000, async () => {
      inner = await withRedisLock(redis, key, 10_000, async () => 'second');
      return 'first';
    });
    expect(outer).toBe('first');
    expect(inner).toBeUndefined();
    expect(await redis.exists(key)).toBe(0);
    expect(await withRedisLock(redis, key, 10_000, async () => 'again')).toBe('again');
  });
});

describe('time rules at volume', () => {
  it('a fire reaches every matching lead, continuing across ticks', async () => {
    const tag = `scale-${digits}`;
    const N = 1_050; // more than two pages of 500
    await base.company.createMany({
      data: Array.from({ length: N }, (_, i) => ({ name: `Scale ${i} ${digits}`, normalizedName: `scale ${i} ${digits}`, dedupeHash: `scale-${digits}-${i}`, country: 'PK', tags: [tag] })),
    });
    const res = await admin.send('post', '/automation/rules', {
      name: `[e2e] scale ${digits}`,
      trigger: { type: 'time', cron: '0 9 * * *' },
      conditions: { match: 'all', conditions: [{ field: 'tags', op: 'is', value: tag }] },
      actions: [{ type: 'tag', tag: 'reached' }],
      dryRun: true,
    });
    expect(res.status).toBe(201);
    ruleIds.push(res.body.id);
    expect((await admin.send('put', `/automation/rules/${res.body.id}/active`, { active: true })).status).toBe(200);

    const engine = app.get(AutomationEngine);
    const later = new Date(Date.now() + 2 * DAY);
    // No time left this tick: the fire starts but no lead is reached yet.
    await engine.tickTimeRules(later, 0);
    let rule = await prisma.automationRule.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(rule.pendingTick).not.toBeNull();
    expect(await prisma.automationRun.count({ where: { ruleId: rule.id } })).toBe(0);

    // The next tick carries on from the saved place and finishes the fire.
    await engine.tickTimeRules(later, 120_000);
    rule = await prisma.automationRule.findUniqueOrThrow({ where: { id: res.body.id } });
    expect(rule.pendingTick).toBeNull();
    expect(rule.pendingCursor).toBeNull();
    expect(await prisma.automationRun.count({ where: { ruleId: rule.id } })).toBe(N);

    // The same tick again creates nothing new.
    await engine.tickTimeRules(later, 120_000);
    expect(await prisma.automationRun.count({ where: { ruleId: rule.id } })).toBe(N);
  }, 180_000);
});

describe('nightly maintenance', () => {
  it('works out which monthly partitions have expired', () => {
    expect(monthStart(new Date('2026-12-20T10:00:00Z'))).toBe('2026-12-01');
    expect(monthStart(new Date('2026-12-20T10:00:00Z'), -24)).toBe('2024-12-01');
    expect(expiredPartitions(['audit_logs_2024_10', 'audit_logs_2024_11', 'audit_logs_2024_12', 'audit_logs_default'], '2024-12-01')).toEqual(['audit_logs_2024_10', 'audit_logs_2024_11']);
  });

  it('makes partitions ahead, drops expired months and clears old webhook and outbox rows', async () => {
    await base.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS audit_logs_2019_01 PARTITION OF audit_logs FOR VALUES FROM ('2019-01-01') TO ('2019-02-01')`);
    const old = new Date(Date.now() - 400 * DAY);
    const providerEventId = randomUUID();
    await base.$executeRaw`INSERT INTO provider_events (id, provider, event_id, type, occurred_at, payload, created_at)
      VALUES (${providerEventId}::uuid, 'mock', ${`e2e-${digits}`}, 'delivery', ${old}, '{}', ${old})`;
    const outbox = await prisma.automationEvent.create({ data: { type: 'lead.created', createdAt: old, processedAt: old } });

    const report = await app.get(MaintenanceService).run();
    expect(report.partitionsDropped).toContain('audit_logs_2019_01');
    expect(report.webhookRowsDeleted).toBeGreaterThanOrEqual(1);
    expect(report.automationEventsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.automationEvent.findUnique({ where: { id: outbox.id } })).toBeNull();

    const parts = (await base.$queryRaw<{ name: string }[]>`
      SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      JOIN pg_class p ON p.oid = i.inhparent WHERE p.relname = 'audit_logs'`).map((r) => r.name);
    const now = new Date();
    for (let i = 0; i <= 3; i++) expect(parts).toContain(`audit_logs_${monthStart(now, i).slice(0, 7).replace('-', '_')}`);
    expect(parts).not.toContain('audit_logs_2019_01');
    const audit = await base.auditLog.findFirst({ where: { action: 'maintenance.retention' }, orderBy: { createdAt: 'desc' } });
    expect(audit).not.toBeNull();
  });

  it('audit rows are still append-only on the partitioned table', async () => {
    const row = await base.auditLog.findFirstOrThrow({ orderBy: { createdAt: 'desc' } });
    await expect(base.$executeRaw`UPDATE audit_logs SET action = 'tampered' WHERE id = ${row.id}`).rejects.toThrow(/append-only/);
    await expect(base.$executeRaw`DELETE FROM audit_logs WHERE id = ${row.id}`).rejects.toThrow(/append-only/);
  });
});

describe('lead list at volume', () => {
  it('refuses pages past the first 10,000 leads', async () => {
    const res = await admin.get('/leads?page=401&pageSize=25');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('PAGE_TOO_DEEP');
  });

  it('streams the CSV export and audits how many leads left', async () => {
    const res = await admin.get(`/leads/export?q=${encodeURIComponent(`Scale 1 ${digits}`)}`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    const lines = String(res.text).trim().split('\n');
    expect(lines[0]).toMatch(/^name,website,email/);
    expect(lines.length).toBeGreaterThan(1);
    await new Promise((r) => setTimeout(r, 100));
    const audit = await base.auditLog.findFirst({ where: { action: 'lead.export' }, orderBy: { createdAt: 'desc' } });
    expect((audit!.afterJson as { count: number }).count).toBe(lines.length - 1);
    expect(audit!.actorId).not.toBeNull();
  });
});

describe('monitoring', () => {
  it('times requests by route pattern, not by raw URL', async () => {
    const { registry } = await import('../src/observability/metrics');
    await admin.get('/leads?page=1&pageSize=5');
    const text = await registry.metrics();
    expect(text).toMatch(/lp_http_request_duration_seconds_count\{method="GET",route="\/api\/v1\/leads",status="200"\}/);
    expect(text).not.toMatch(/route="[^"]*\?/);
  });

  it('reports queue depth and the alerting gauges from the database', async () => {
    const { registry, registerWorkerGauges } = await import('../src/observability/metrics');
    const close = registerWorkerGauges(base);
    const text = await registry.metrics().finally(close);
    for (const name of ['lp_queue_jobs', 'lp_queue_oldest_waiting_seconds', 'lp_campaigns_auto_paused', 'lp_wa_numbers_not_green', 'lp_automation_dead_runs', 'lp_cro_cost_today_usd', 'lp_cro_daily_budget_usd', 'lp_extraction_jobs_failed_24h']) {
      expect(text).toContain(`# TYPE ${name} gauge`);
    }
    expect(text).toMatch(/lp_queue_jobs\{queue="send",state="waiting"\} \d+/);
  });

  it('error reports to Sentry carry no request, user or extra data', async () => {
    const { scrubEvent } = await import('../src/observability/instrument');
    const event = scrubEvent({ message: 'boom', request: { data: '{"email":"a@b.example"}', headers: { cookie: 'x' } }, user: { email: 'a@b.example' }, extra: { body: 'secret' } });
    expect(event).toEqual({ message: 'boom' });
  });
});

describe('restore check', () => {
  it('compares counts, decrypts a sample and erases again everyone the live database erased', async () => {
    const { restoreCheck, countsClose } = await import('../src/scripts/restore-check');
    const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
    const email = `erased-${digits}@restore.example`;
    const emailHash = crypto.blindIndex(email);
    const company = await prisma.company.create({
      data: { name: `Restore ${digits}`, normalizedName: `restore ${digits}`, dedupeHash: `restore-${digits}`, country: 'PK', email, emailHash },
    });
    // Written through the app client, so name and email are stored encrypted.
    await prisma.contact.create({ data: { companyId: company.id, name: 'Erased Person', email, emailHash } });
    // The erasure happened in "live" after the restore point: only its suppression entry is there.
    await base.suppressionEntry.upsert({
      where: { channel_valueHash: { channel: 'email', valueHash: emailHash } },
      create: { channel: 'email', valueHash: emailHash, reason: 'dsr_delete' },
      update: { reason: 'dsr_delete' },
    });

    // The test database plays both live and copy.
    const report = await restoreCheck(base, base, crypto);
    expect(report.pass).toBe(true);
    expect(report.decrypted.checked).toBeGreaterThan(0);
    expect(report.decrypted.failed).toBe(0);
    expect(report.erasures.contactsDeleted).toBeGreaterThanOrEqual(1);
    expect(await base.contact.count({ where: { emailHash } })).toBe(0);
    const after = await base.company.findUniqueOrThrow({ where: { id: company.id } });
    expect(after.email).toBeNull();
    expect(after.emailHash).toBeNull();

    expect(countsClose(1000, 990)).toBe(true);
    expect(countsClose(1000, 0)).toBe(false);
    expect(countsClose(1, 0)).toBe(true); // one suppression added since the restore point
    expect(countsClose(100_000, 80_000)).toBe(false);
  });
});
