/**
 * Phase 1 acceptance, API side:
 *  - login with 2FA (forced enrolment, then TOTP, then recovery code)
 *  - refresh rotation and reuse detection
 *  - RBAC: each role gets 200/403 as the matrix says
 *  - audit rows are written, with PII redacted
 *
 * Needs a migrated + seeded database (see docs/runbook.md).
 */
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PrismaClient } from '@prisma/client';
import { COOKIES } from '@leadpilot/shared';
import { FieldCrypto } from '../src/common/crypto/field-crypto';
import { getEnv } from '../src/config/env';
import { totp } from '../src/auth/totp';
import { resetDemoAccounts } from '../src/scripts/reset-demo-accounts';
import { Browser, createTestApp, nextTotpStep, signIn } from './helpers';

const env = getEnv();
const crypto = new FieldCrypto(env.DATA_ENCRYPTION_KEY, env.BLIND_INDEX_KEY);
const db = new PrismaClient({ datasourceUrl: env.DATABASE_URL });

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL!;
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD!;
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD!;
const run = Date.now().toString(36);

let app: NestExpressApplication;
let superAdmin: { browser: Browser; totpSecret?: string };

beforeAll(async () => {
  // Makes the seeded accounts usable on every run: clears 2FA and lockouts.
  await resetDemoAccounts(db, crypto, ADMIN_EMAIL);
  app = await createTestApp();
  superAdmin = await signIn(app, ADMIN_EMAIL, ADMIN_PASSWORD);
});

afterAll(async () => {
  await app?.close();
  await db.$disconnect();
});

describe('login and 2FA', () => {
  it('rejects a wrong password with a generic message', async () => {
    const res = await new Browser(app).send('post', '/auth/login', { email: ADMIN_EMAIL, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('rejects an unknown email with the same message', async () => {
    const res = await new Browser(app).send('post', '/auth/login', { email: `nobody-${run}@x.test`, password: 'whatever' });
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('INVALID_CREDENTIALS');
  });

  it('forced 2FA enrolment gave the super admin a session and 2FA is now on', async () => {
    expect(superAdmin.totpSecret).toBeDefined();
    const me = await superAdmin.browser.get('/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.twofaEnabled).toBe(true);
    expect(me.body.role.slug).toBe('super_admin');
    expect(me.body.permissions).toContain('roles:manage');
  });

  it('the next login asks for a TOTP code and rejects a wrong one', async () => {
    const b = new Browser(app);
    const res = await b.send('post', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD });
    expect(res.body.status).toBe('mfa_required');
    expect(b.cookie(COOKIES.access)).toBeUndefined();
    const bad = await b.send('post', '/auth/2fa/verify', { challengeToken: res.body.challengeToken, code: '000000' });
    expect(bad.status).toBe(401);
  });

  it('signs in with TOTP, and the same code cannot be replayed', async () => {
    await nextTotpStep();
    const code = totp(superAdmin.totpSecret!);
    const b1 = new Browser(app);
    const c1 = (await b1.send('post', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).body.challengeToken;
    const ok = await b1.send('post', '/auth/2fa/verify', { challengeToken: c1, code });
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe('ok');
    expect(b1.cookie(COOKIES.access)).toBeDefined();

    const b2 = new Browser(app);
    const c2 = (await b2.send('post', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).body.challengeToken;
    const replay = await b2.send('post', '/auth/2fa/verify', { challengeToken: c2, code });
    expect(replay.status).toBe(401);
  }, 45_000);

  it('a challenge token is not an access token', async () => {
    const b = new Browser(app);
    const c = (await b.send('post', '/auth/login', { email: ADMIN_EMAIL, password: ADMIN_PASSWORD })).body.challengeToken;
    const res = await (await import('supertest')).default(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${c}`);
    expect(res.status).toBe(401);
  });
});

describe('sessions and refresh', () => {
  it('rotates the refresh token, and reusing the old one revokes the family', async () => {
    const { browser } = await signIn(app, 'campaigns@leadpilot.local', DEMO_PASSWORD);
    const oldRefresh = browser.cookie(COOKIES.refresh)!;
    const csrf = browser.cookie(COOKIES.csrf)!;

    const r1 = await browser.send('post', '/auth/refresh');
    expect(r1.status).toBe(200);
    expect(browser.cookie(COOKIES.refresh)).not.toBe(oldRefresh);

    // Replay the old refresh token from an "attacker" jar.
    const attacker = new Browser(app);
    const supertest = (await import('supertest')).default;
    const replay = await supertest(app.getHttpServer())
      .post('/api/v1/auth/refresh')
      .set('Cookie', `${COOKIES.refresh}=${oldRefresh}; ${COOKIES.csrf}=${csrf}`)
      .set('x-csrf-token', csrf);
    expect(replay.status).toBe(401);
    void attacker;

    // The legitimate session was revoked too.
    const me = await browser.get('/auth/me');
    expect(me.status).toBe(401);

    const audit = await db.auditLog.findFirst({ where: { action: 'token_reuse_detected' }, orderBy: { id: 'desc' } });
    expect(audit).not.toBeNull();
  });

  it('refresh without the CSRF header is refused', async () => {
    const { browser } = await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD);
    const res = await browser.send('post', '/auth/refresh', undefined, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_FAILED');
  });

  it('logout ends the session', async () => {
    const { browser } = await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD);
    const access = browser.cookie(COOKIES.access)!;
    expect((await browser.send('post', '/auth/logout')).status).toBe(204);
    const supertest = (await import('supertest')).default;
    const res = await supertest(app.getHttpServer()).get('/api/v1/auth/me').set('Authorization', `Bearer ${access}`);
    expect(res.status).toBe(401);
  });
});

describe('RBAC', () => {
  const matrix: [string, string, number][] = [
    // [user, path, expected status]
    ['viewer@leadpilot.local', '/users', 200],
    ['viewer@leadpilot.local', '/audit-logs', 403],
    ['viewer@leadpilot.local', '/security/settings', 403],
    ['sales.textile@leadpilot.local', '/users', 403],
    ['sales.textile@leadpilot.local', '/roles/matrix', 403],
    ['sales.textile@leadpilot.local', '/sessions', 200],
    ['campaigns@leadpilot.local', '/users', 403],
    ['campaigns@leadpilot.local', '/groups', 403],
  ];

  it.each(matrix)('%s GET %s → %i', async (email, path, status) => {
    const { browser } = await signIn(app, email, DEMO_PASSWORD);
    expect((await browser.get(path)).status).toBe(status);
  });

  it('super admin can read everything', async () => {
    for (const path of ['/users', '/roles', '/roles/matrix', '/groups', '/audit-logs', '/security/settings', '/sessions/all']) {
      expect((await superAdmin.browser.get(path)).status).toBe(200);
    }
  });

  it('a viewer cannot create users', async () => {
    const { browser } = await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD);
    const roles = await superAdmin.browser.get('/roles');
    const viewerRole = roles.body.find((r: { slug: string }) => r.slug === 'viewer');
    const res = await browser.send('post', '/users', {
      email: `blocked-${run}@leadpilot.local`,
      name: 'Blocked',
      roleId: viewerRole.id,
      temporaryPassword: 'Temp-Pass-2026!x',
    });
    expect(res.status).toBe(403);
  });

  it('permission changes take effect immediately', async () => {
    const matrixRes = await superAdmin.browser.get('/roles/matrix');
    const viewer = matrixRes.body.roles.find((r: { slug: string }) => r.slug === 'viewer');
    const { browser } = await signIn(app, 'viewer@leadpilot.local', DEMO_PASSWORD);
    expect((await browser.get('/audit-logs')).status).toBe(403);

    const set = await superAdmin.browser.send('put', `/roles/${viewer.id}/permissions`, { permissions: [...viewer.permissions, 'audit:read'] });
    expect(set.status).toBe(200);
    expect((await browser.get('/audit-logs')).status).toBe(200);

    await superAdmin.browser.send('put', `/roles/${viewer.id}/permissions`, { permissions: viewer.permissions });
    expect((await browser.get('/audit-logs')).status).toBe(403);
  });

  it('a state-changing cookie request without CSRF is refused', async () => {
    const res = await superAdmin.browser.send('post', '/groups', { name: `No CSRF ${run}` }, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('CSRF_FAILED');
  });
});

describe('users, temporary passwords and lockout', () => {
  const email = `e2e-${run}@leadpilot.local`;
  let userId: string;

  it('creates a user with a temporary password; they must change it first', async () => {
    const roles = await superAdmin.browser.get('/roles');
    const viewerRole = roles.body.find((r: { slug: string }) => r.slug === 'viewer');
    const created = await superAdmin.browser.send('post', '/users', {
      email,
      name: 'E2E Person',
      roleId: viewerRole.id,
      temporaryPassword: 'Temp-Pass-2026!x',
    });
    expect(created.status).toBe(201);
    userId = created.body.id;

    // Email is stored encrypted, never in clear.
    const raw = await db.user.findUniqueOrThrow({ where: { id: userId } });
    expect(raw.email).toMatch(/^enc:v1:/);

    const { browser } = await signIn(app, email, 'Temp-Pass-2026!x');
    expect((await browser.get('/users')).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    const me = await browser.get('/auth/me');
    expect(me.body.mustChangePassword).toBe(true);

    const weak = await browser.send('post', '/auth/password/change', { currentPassword: 'Temp-Pass-2026!x', newPassword: 'short' });
    expect(weak.status).toBe(400);

    const changed = await browser.send('post', '/auth/password/change', {
      currentPassword: 'Temp-Pass-2026!x',
      newPassword: 'Brand-New-Secret-77',
    });
    expect(changed.status).toBe(200);
    expect((await browser.get('/users')).status).toBe(200);
  });

  it('locks the account after repeated failures', async () => {
    for (let i = 0; i < 5; i++) {
      await new Browser(app).send('post', '/auth/login', { email, password: 'nope' });
    }
    const res = await new Browser(app).send('post', '/auth/login', { email, password: 'Brand-New-Secret-77' });
    expect(res.status).toBe(423);
    expect(res.body.code).toBe('ACCOUNT_LOCKED');
  });

  it('an admin cannot touch a super admin', async () => {
    const ops = await signIn(app, 'ops.admin@leadpilot.local', DEMO_PASSWORD);
    const me = await superAdmin.browser.get('/auth/me');
    const res = await ops.browser.send('post', `/users/${me.body.id}/disable`);
    expect(res.status).toBe(403);
  });
});

describe('audit', () => {
  it('writes audit rows for logins and writes, with PII redacted', async () => {
    const before = await db.auditLog.count();
    const group = await superAdmin.browser.send('post', '/groups', { name: `Audit Group ${run}` });
    expect(group.status).toBe(201);

    const row = await db.auditLog.findFirst({ where: { entity: 'Group', entityId: group.body.id, action: 'create' } });
    expect(row).not.toBeNull();
    expect(row!.actorType).toBe('user');
    expect(row!.requestId).toBeTruthy();
    expect(await db.auditLog.count()).toBeGreaterThan(before);

    const login = await db.auditLog.findFirst({ where: { action: 'login' }, orderBy: { id: 'desc' } });
    expect(login).not.toBeNull();

    const userCreate = await db.auditLog.findFirst({ where: { entity: 'User', action: 'create' }, orderBy: { id: 'desc' } });
    const after = userCreate!.afterJson as Record<string, unknown>;
    expect(after.email).toBe('[redacted]');
    expect(after.passwordHash).toBe('[redacted]');
  });

  it('audit rows cannot be changed or deleted', async () => {
    const row = await db.auditLog.findFirst();
    await expect(db.auditLog.update({ where: { id_createdAt: { id: row!.id, createdAt: row!.createdAt } }, data: { action: 'tampered' } })).rejects.toThrow();
    await expect(db.auditLog.delete({ where: { id_createdAt: { id: row!.id, createdAt: row!.createdAt } } })).rejects.toThrow();
  });

  it('the audit API lists entries newest first', async () => {
    const res = await superAdmin.browser.get('/audit-logs?limit=5');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    const ids = res.body.items.map((i: { id: string }) => BigInt(i.id));
    expect([...ids].sort((a, b) => (a > b ? -1 : 1))).toEqual(ids);
  });
});
