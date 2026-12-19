import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { nextStep, totp } from './totp';

/**
 * Phase 4 acceptance, UI side: a prospect writes on WhatsApp (simulator), the CRO agent
 * answers as an AI on autopilot, qualifies them on the second message and hands them
 * over; the assigned textile sales rep finds the lead, with its summary and score.
 *
 * Needs the full compose stack: the api-worker runs the CRO queue and the agents service
 * runs with LLM_PROVIDER=mock (deterministic, no cost). Signs in as the seeded super
 * admin (2FA through the API, as in extraction.spec.ts) to switch WhatsApp to autopilot,
 * and puts the setting back at the end.
 */

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL ?? 'admin@leadpilot.local';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe!Admin2026';
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';
const SECRET_DIR = 'node_modules/.cache/leadpilot-e2e';
const SECRET_FILE = `${SECRET_DIR}/admin-totp`;
const run = Date.now().toString(36);
const phone = `+92304${String(Date.now()).slice(-7)}`;
const buyer = `PW Weaving ${run}`;
const REPS: Record<string, string> = { 'Textile Sales Rep': 'sales.textile@leadpilot.local', 'Textile Sales Rep 2': 'sales.textile2@leadpilot.local' };

async function csrf(request: APIRequestContext): Promise<Record<string, string>> {
  const state = await request.storageState();
  return { 'x-csrf-token': state.cookies.find((c) => c.name === 'lp_csrf')?.value ?? '' };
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
    expect(body.status).toBe('ok');
  }
}

/** A browser page signed in as the admin (cookies from the API sign-in). */
async function adminPage(browser: Browser, request: APIRequestContext): Promise<Page> {
  const context = await browser.newContext({ storageState: await request.storageState() });
  return context.newPage();
}

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

async function simulate(page: Page, text: string) {
  await page.goto('/simulator');
  await page.getByLabel('From (E.164)').fill(phone);
  await page.getByLabel('Profile name').fill(buyer);
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Receive message' }).click();
  await expect(page.getByText(`Message from ${phone} received.`)).toBeVisible();
}

test.describe.serial('CRO agent end to end', () => {
  let request: APIRequestContext;
  let previous: Record<string, unknown>;
  let assignee = '';

  test.beforeAll(async ({ playwright, baseURL }) => {
    request = await playwright.request.newContext({ baseURL });
    await signInAdmin(request);
    previous = await (await request.get('/api/v1/cro/settings')).json();
  });

  test.afterAll(async () => {
    if (previous) {
      const keys = ['agentName', 'serviceSummary', 'emailMode', 'whatsappMode', 'replyDelaySeconds', 'dailyBudgetUsd', 'handoverThreshold', 'weights', 'escalationWords', 'maxAiTurns'];
      await request.put('/api/v1/cro/settings', { data: Object.fromEntries(keys.map((k) => [k, previous[k]])), headers: await csrf(request) });
    }
    await request.dispose();
  });

  test('the admin switches WhatsApp to autopilot on the CRO agent page', async ({ browser }) => {
    const page = await adminPage(browser, request);
    await page.goto('/cro');
    await expect(page.getByRole('heading', { name: 'CRO agent' })).toBeVisible();
    await expect(page.getByTestId('knowledge-row').first()).toBeVisible();
    await page.getByLabel('WhatsApp').selectOption('autopilot');
    await page.getByLabel('Wait before answering (seconds)').fill('0');
    await expect(page.getByTestId('weights-total')).toContainText('total 100');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('CRO agent settings saved.')).toBeVisible();
  });

  test('a prospect writes on WhatsApp and the agent answers as an AI', async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await adminPage(browser, request);
    await simulate(page, 'Salam, we need a new ERP for our weaving mills. Tell me more?');
    // Inbound numbers arrive without an industry; a manager files this one under Textile.
    const leads = await (await request.get(`/api/v1/leads?search=${encodeURIComponent(buyer)}`)).json();
    const industries = (await (await request.get('/api/v1/industries')).json()) as { id: string; slug: string }[];
    const textile = industries.find((i) => i.slug === 'textile')!;
    const patched = await request.post(`/api/v1/leads/${leads.items[0].id}/recategorise`, { data: { industryId: textile.id }, headers: await csrf(request) });
    expect(patched.ok(), await patched.text()).toBeTruthy();

    await page.goto('/conversations');
    await page.getByLabel('Search conversations').fill(buyer);
    await page.getByTestId('conversation-item').filter({ hasText: buyer }).click();
    await expect(page.getByTestId('messages')).toContainText('an AI assistant for', { timeout: 60_000 });
    await expect(page.getByTestId('handler')).toContainText('CRO agent');
    await expect(page.getByTestId('score-breakdown')).toBeVisible();
  });

  test('a clear request is qualified and handed over to a textile sales rep', async ({ browser }) => {
    test.setTimeout(120_000);
    const page = await adminPage(browser, request);
    await simulate(page, 'Yes please, send a quote and call me. I am the owner and we need it this month.');
    await page.goto('/conversations');
    await page.getByLabel('Search conversations').fill(buyer);
    await page.getByTestId('conversation-item').filter({ hasText: buyer }).click();
    const link = page.getByRole('link', { name: 'Open the lead' });
    await expect(link).toBeVisible({ timeout: 60_000 });
    await link.click();
    await expect(page.getByRole('heading', { name: buyer })).toBeVisible();
    await expect(page.getByTestId('score')).toHaveText('90');
    const select = page.getByLabel('Assigned to');
    assignee = (await select.locator('option:checked').textContent())?.trim() ?? '';
    expect(Object.keys(REPS)).toContain(assignee);
  });

  test('the assigned rep sees the lead with its summary, and adds a note', async ({ page }) => {
    await login(page, REPS[assignee]!);
    await page.goto('/qualified-leads');
    const row = page.getByTestId('crm-row').filter({ hasText: buyer });
    await expect(row).toBeVisible();
    await row.getByRole('link', { name: buyer }).click();
    await expect(page.getByTestId('handover-summary')).not.toHaveText('No summary.');
    await page.getByLabel('New note').fill('Called, sending the quote today.');
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.getByTestId('notes')).toContainText('Called, sending the quote today.');
    await page.getByLabel('Stage').selectOption('contacted');
    await expect(page.getByLabel('Stage')).toHaveValue('contacted');
  });

  test('the other rep can’t see it', async ({ page }) => {
    const other = Object.entries(REPS).find(([name]) => name !== assignee)![1];
    await login(page, other);
    await page.goto('/qualified-leads');
    await expect(page.getByTestId('crm-row').filter({ hasText: buyer })).toHaveCount(0);
  });
});
