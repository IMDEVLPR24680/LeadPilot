import { expect, test, type Page } from '@playwright/test';
import { nextStep, totp } from './totp';

/**
 * Phase 1 acceptance, UI side: login with 2FA, role-gated pages.
 *
 * Uses the seeded demo accounts (apps/api/prisma/seed.ts). The ops admin's
 * role requires 2FA, so the first run goes through forced enrolment; the
 * secret is captured from the page and reused for the TOTP sign-in.
 * Run against a freshly seeded database (CI does this), or reset the demo
 * accounts first: `pnpm --filter @leadpilot/api demo:reset`.
 * The suite signs in more than 5 times a minute, so the API needs
 * AUTH_RATE_LIMIT_PER_MINUTE raised (CI sets 60).
 */

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';

/** The page's own alert; Next.js also renders an empty role="alert" route announcer. */
const formAlert = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

async function login(page: Page, email: string, password = DEMO_PASSWORD) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

test.describe.serial('admin with 2FA', () => {
  let secret = '';

  test('first sign-in forces 2FA enrolment and shows recovery codes', async ({ page }) => {
    await login(page, 'ops.admin@leadpilot.local');
    await expect(page).toHaveURL(/\/2fa\/setup$/);
    await expect(page.getByAltText('QR code for your authenticator app')).toBeVisible();

    secret = (await page.getByTestId('totp-secret').getAttribute('data-secret')) ?? '';
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);

    await page.getByLabel('6-digit code').fill(totp(secret));
    await page.getByRole('button', { name: 'Turn on 2FA' }).click();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: /Welcome/ })).toBeVisible();
  });

  test('next sign-in asks for a TOTP code', async ({ page }) => {
    test.skip(!secret, 'enrolment test did not run');
    await login(page, 'ops.admin@leadpilot.local');
    await expect(page).toHaveURL(/\/2fa$/);

    await page.getByLabel('Authentication code').fill('000000');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(formAlert(page)).toContainText('not valid');

    await nextStep();
    await page.getByLabel('Authentication code').fill(totp(secret));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Admin sees administration pages.
    await expect(page.getByRole('link', { name: 'Users' })).toBeVisible();
    await page.getByRole('link', { name: 'Users' }).click();
    await expect(page.getByRole('heading', { name: 'Users' })).toBeVisible();
    await expect(page.getByText('sales.textile@leadpilot.local')).toBeVisible();
  });
});

test('sales staff cannot see or open admin pages', async ({ page }) => {
  await login(page, 'sales.textile@leadpilot.local');
  await expect(page).toHaveURL(/\/dashboard$/);

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Conversations' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Users' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Roles & permissions' })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Audit log' })).toHaveCount(0);

  for (const path of ['/users', '/roles', '/security/audit', '/campaigns']) {
    await page.goto(path);
    await expect(page.getByTestId('forbidden')).toBeVisible();
  }
});

test('viewer sees the matrix read-only', async ({ page }) => {
  await login(page, 'viewer@leadpilot.local');
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goto('/roles');
  await expect(page.getByTestId('permission-matrix')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(0);
  await expect(page.getByRole('checkbox').first()).toBeDisabled();
});

test('signed-out visitors are sent to the login page', async ({ page }) => {
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login\?next=%2Fusers$/);
});

test('wrong password shows a generic error', async ({ page }) => {
  await login(page, 'viewer@leadpilot.local', 'not-the-password');
  await expect(formAlert(page)).toContainText('Email or password is incorrect');
});
