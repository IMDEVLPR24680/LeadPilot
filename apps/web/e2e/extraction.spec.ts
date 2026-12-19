import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { nextStep, totp } from './totp';

/**
 * Phase 2 acceptance: an extraction for "textile companies Karachi" fills
 * categorised, de-duplicated leads.
 *
 * Runs the real pipeline: API → extractor → Celery worker → Scrapy crawl of
 * the fixture company sites (compose profile `fixtures`, PLACES_MODE=fixture,
 * EMAIL_MX_CHECK=false) → agents /classify → API ingest.
 * Signs in as the seeded super admin (forced 2FA enrolment through the API),
 * so run it on a freshly seeded database, or after `pnpm --filter @leadpilot/api demo:reset`.
 */

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@leadpilot.local';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!Admin2026';
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';

// Keeps the admin's enrolled 2FA secret so a retry (or a rerun) can still sign in.
const SECRET_DIR = 'node_modules/.cache/leadpilot-e2e';
const SECRET_FILE = `${SECRET_DIR}/admin-totp`;

async function csrf(request: APIRequestContext): Promise<Record<string, string>> {
  const state = await request.storageState();
  const token = state.cookies.find((c) => c.name === 'lp_csrf')?.value ?? '';
  return { 'x-csrf-token': token };
}

async function signInAdmin(request: APIRequestContext) {
  const login = await request.post('/api/v1/auth/login', { data: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD } });
  expect(login.ok(), await login.text()).toBeTruthy();
  const body = await login.json();
  if (body.status === 'mfa_setup_required') {
    const setup = await (await request.post('/api/v1/auth/2fa/forced-setup', { data: { challengeToken: body.challengeToken } })).json();
    const enable = await request.post('/api/v1/auth/2fa/forced-enable', { data: { challengeToken: body.challengeToken, code: totp(setup.secret) } });
    expect(enable.ok(), await enable.text()).toBeTruthy();
    mkdirSync(SECRET_DIR, { recursive: true });
    writeFileSync(SECRET_FILE, setup.secret);
  } else if (body.status === 'mfa_required') {
    let secret = '';
    try {
      secret = readFileSync(SECRET_FILE, 'utf8');
    } catch {
      throw new Error('The admin already has 2FA: run `pnpm --filter @leadpilot/api demo:reset` first');
    }
    await nextStep();
    const verify = await request.post('/api/v1/auth/2fa/verify', { data: { challengeToken: body.challengeToken, code: totp(secret) } });
    expect(verify.ok(), await verify.text()).toBeTruthy();
  } else {
    expect(body.status, 'run `pnpm --filter @leadpilot/api demo:reset` first').toBe('ok');
  }
}

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test('textile companies in Karachi: extraction fills categorised, de-duplicated leads', async ({ playwright, page, baseURL }) => {
  test.setTimeout(180_000);
  const request = await playwright.request.newContext({ baseURL });
  await signInAdmin(request);

  const sources = await (await request.get('/api/v1/sources')).json();
  const places = sources.find((s: { connector: string }) => s.connector === 'places_discovery');
  expect(places, 'seeded Google Places source').toBeTruthy();

  const query = { text: 'textile companies', city: 'Karachi', country: 'PK', maxResults: 20 };
  const run = async () => {
    const res = await request.post('/api/v1/extraction-jobs', { data: { sourceId: places.id, query }, headers: await csrf(request) });
    expect(res.ok(), await res.text()).toBeTruthy();
    const job = await res.json();
    let status = job.status;
    let current = job;
    for (let i = 0; i < 80 && ['queued', 'running'].includes(status); i++) {
      await new Promise((r) => setTimeout(r, 1500));
      current = await (await request.get(`/api/v1/extraction-jobs/${job.id}`)).json();
      status = current.status;
    }
    expect(status, JSON.stringify(current)).toBe('succeeded');
    return current;
  };

  const first = await run();
  // 10 places: 2 without their own site, 1 robots.txt block, 1 CAPTCHA, 1 duplicate website, 5 crawled.
  expect(first.stats).toMatchObject({ discovered: 10, noWebsite: 2, robotsDisallowed: 1, captcha: 1 });
  if (!first.stats.skippedKnown) {
    // Fresh database (CI). Harbour Trading's keyword score is 0.58, so the classifier is asked too.
    expect(first.stats).toMatchObject({ crawled: 5, duplicates: 1, created: 5, llmCalls: 1 });
  }

  // Running it again is incremental: every place was seen within 30 days.
  const second = await run();
  expect(second.stats.skippedKnown).toBeGreaterThanOrEqual(5);
  expect(second.stats.created ?? 0).toBe(0);

  const leads = await (await request.get('/api/v1/leads?search=alpha-textiles.test')).json();
  expect(leads.total).toBe(1);
  expect(leads.items[0]).toMatchObject({ name: 'Alpha Textiles', city: 'Karachi', country: 'PK', phone: '+922134567890' });
  expect(leads.items[0].industry.name).toBe('Textile');
  await request.dispose();

  // And it shows in the console.
  await login(page, 'campaigns@leadpilot.local');
  await page.goto('/leads');
  await page.getByLabel('Search leads').fill('Sindh Medical');
  await expect(page.getByRole('row', { name: /Sindh Medical Supplies/ }).getByText('Medical', { exact: true })).toBeVisible();
  await page.goto('/sources');
  await expect(page.getByTestId('job-row').first()).toContainText('succeeded');
  await expect(page.getByTestId('job-row').first()).toContainText('CAPTCHA');
});
