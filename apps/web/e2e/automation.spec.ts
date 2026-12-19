import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 5, UI side: a campaign manager builds the brief's rule ("no reply in 3 days →
 * WhatsApp follow-up") in the console, previews it, switches it on and off, and reads the
 * analytics dashboard. Sales staff can't open analytics.
 */

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';
const run = Date.now().toString(36);

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test.describe.serial('campaign manager automates follow-ups and reads the numbers', () => {
  test('the dashboard shows this week’s numbers', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    const kpis = page.getByTestId('dashboard-kpis');
    await expect(kpis).toBeVisible();
    await expect(kpis.getByText('New leads')).toBeVisible();
    await expect(kpis.getByText('Handed to sales')).toBeVisible();
  });

  test('builds, previews, switches on and removes the no-reply rule', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Automation' }).click();
    await expect(page.getByRole('heading', { name: 'Automation' })).toBeVisible();
    // The seeded examples start switched off.
    await expect(page.getByTestId('rule-row').filter({ hasText: 'No reply in 3 days: WhatsApp follow-up' })).toContainText('Off');

    await page.getByTestId('new-rule').click();
    const builder = page.getByTestId('rule-builder');
    await builder.getByLabel('Name').fill(`PW no reply ${run}`);
    await expect(builder.getByLabel('Trigger')).toHaveValue('lead.no_response');
    await builder.getByLabel('After our message on').selectOption('email');
    await builder.getByLabel('Template').selectOption({ index: 1 });
    await expect(builder.getByText("When a lead hasn't replied for 3 days on email: send a WhatsApp template.")).toBeVisible();
    await builder.getByRole('button', { name: 'Preview' }).click();
    await expect(builder.getByTestId('rule-preview')).toContainText('match now');
    await builder.getByTestId('save-rule').click();

    const row = page.getByTestId('rule-row').filter({ hasText: `PW no reply ${run}` });
    await expect(row).toContainText('Off');
    await expect(row).toContainText('Dry run');
    await row.getByTestId('toggle-rule').click();
    await expect(row).toContainText('On');
    await row.getByTestId('toggle-rule').click();
    await expect(row).toContainText('Off');

    await row.getByRole('button', { name: 'Runs' }).click();
    await expect(page.getByRole('tab', { name: 'Run log' })).toHaveAttribute('aria-selected', 'true');

    await page.getByRole('tab', { name: 'Rules' }).click();
    page.once('dialog', (d) => void d.accept());
    await page.getByTestId('rule-row').filter({ hasText: `PW no reply ${run}` }).getByRole('button', { name: 'Delete rule' }).click();
    await expect(page.getByTestId('rule-row').filter({ hasText: `PW no reply ${run}` })).toHaveCount(0);
  });

  test('reads the analytics dashboard', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/analytics');
    await expect(page.getByRole('heading', { name: 'Analytics' })).toBeVisible();
    await page.getByRole('button', { name: '7 days' }).click();
    await expect(page.getByTestId('kpi-leads')).toBeVisible();
    await expect(page.getByTestId('kpi-qualification')).toBeVisible();
    await expect(page.getByTestId('funnel')).toContainText('New leads');
    await expect(page.getByTestId('daily-chart')).toHaveCount(7);
    await page.getByRole('button', { name: 'Show as table' }).click();
    await expect(page.getByRole('columnheader', { name: 'New leads' })).toBeVisible();
  });
});

test('sales staff cannot open analytics', async ({ page }) => {
  await login(page, 'sales.textile@leadpilot.local');
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(nav.getByRole('link', { name: 'Analytics' })).toHaveCount(0);
  await page.goto('/analytics');
  await expect(page.getByTestId('forbidden')).toBeVisible();
});
