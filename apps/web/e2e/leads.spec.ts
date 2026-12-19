import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 2 acceptance, UI side: the lead table, inline edit, re-categorise,
 * CSV import, the review queue and role-scoped access. Uses seeded data.
 * Edits are made to a lead created by this run's CSV import, so the seed
 * stays as it was.
 */

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';
const run = Date.now().toString(36);
const company = `Playwright Fabrics ${run}`;

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

test.describe.serial('campaign manager works the lead database', () => {
  test('sees categorised leads and can filter them', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Leads', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Leads' })).toBeVisible();
    await page.getByLabel('Search leads').fill('Indus Loom');
    const row = page.getByRole('row', { name: /Indus Loom Works/ });
    await expect(row).toBeVisible();
    await expect(row.getByText('Textile')).toBeVisible();
  });

  test('imports a CSV', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/leads');
    await page.getByRole('button', { name: 'Import CSV' }).click();
    const csv = `name,website,phone,city,country\n${company},https://playwright-${run}.example,021 3456 7111,Karachi,PK\n`;
    await page.getByLabel('CSV file').setInputFiles({ name: 'leads.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByLabel('Where the rows came from').fill('Playwright test');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByText('Imported: 1 new, 0 updated.')).toBeVisible();
  });

  test('an uncategorised import waits in the review queue, then gets an industry', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/leads/review');
    await page.getByLabel('Search leads').fill(company);
    await page.getByRole('button', { name: company }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('In review: No industry')).toBeVisible();
    await dialog.getByRole('combobox', { name: 'Industry' }).selectOption({ label: 'Textile' });
    await dialog.getByRole('button', { name: 'Re-categorise' }).click();
    await expect(page.getByText(`${company} is now Textile.`)).toBeVisible();
    await dialog.getByText('Close', { exact: true }).click();
    await expect(page.getByText('The review queue is empty.')).toBeVisible();
  });

  test('edits a lead inline', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/leads');
    await page.getByLabel('Search leads').fill(company);
    await page.getByRole('button', { name: company }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('City').fill('Lahore');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText(`${company} saved.`)).toBeVisible();
    await expect(dialog.getByText(/Edited by hand.*city/)).toBeVisible();
    await dialog.getByText('Close', { exact: true }).click();
    await expect(page.getByRole('row', { name: new RegExp(company) }).getByText('Lahore, PK')).toBeVisible();
  });

  test('sees sources and jobs read-only', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/sources');
    await expect(page.getByRole('heading', { name: 'Sources & jobs' })).toBeVisible();
    await expect(page.getByTestId('source-card').filter({ hasText: 'Google Places (discovery)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Run job' })).toHaveCount(0);
  });
});

test('sales staff only see leads assigned to them, and no data requests page', async ({ page }) => {
  await login(page, 'sales.textile@leadpilot.local');
  // Their leads are the companies of the qualified leads assigned to them (P4).
  await page.goto('/qualified-leads');
  await expect(page.getByRole('heading', { name: 'Qualified leads' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const companies = new Set((await page.getByTestId('crm-row').getByRole('link').allTextContents()).map((t) => t.trim()));
  await page.goto('/leads');
  if (companies.size === 0) {
    await expect(page.getByText('No leads match these filters.')).toBeVisible();
  } else {
    await expect(page.getByTestId('lead-row')).toHaveCount(Math.min(companies.size, 25));
    for (const row of await page.getByTestId('lead-row').allTextContents()) {
      expect([...companies].some((c) => row.includes(c))).toBe(true);
    }
  }
  await page.goto('/privacy');
  await expect(page.getByTestId('forbidden')).toBeVisible();
});
