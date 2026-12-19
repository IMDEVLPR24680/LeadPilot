import { expect, test, type Page } from '@playwright/test';

/**
 * Phase 3 acceptance, UI side: the campaign manager writes an email template,
 * builds and launches a campaign to leads imported by this run, the send worker
 * delivers through Mailpit, and the recipient unsubscribes from the link in the
 * email, which suppresses them.
 *
 * Needs the full compose stack (api-worker sends, Mailpit catches mail). DRY_RUN
 * stays on: the stack's SMTP provider only ever reaches Mailpit.
 */

const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD ?? 'ChangeMe!Demo2026';
const MAILPIT = process.env.MAILPIT_URL ?? 'http://localhost:8025';
const run = Date.now().toString(36);
const city = `Pwtown ${run}`;
const template = `PW intro ${run}`;
const campaign = `PW campaign ${run}`;
const recipient = `buyer@pw-${run}.example`;

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
}

interface MailpitList {
  messages: { ID: string; To: { Address: string }[]; Subject: string }[];
}

async function findMail(to: string): Promise<{ ID: string; Subject: string } | undefined> {
  const res = await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`);
  if (!res.ok) return undefined;
  const list = (await res.json()) as MailpitList;
  return list.messages[0];
}

test.describe.serial('email campaign end to end', () => {
  let unsubscribeUrl = '';

  test('imports two leads in a new city', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/leads');
    await page.getByRole('button', { name: 'Import CSV' }).click();
    const csv = [
      'name,website,email,phone,city,country,industry',
      `PW Mills ${run},https://pw-${run}.example,${recipient},,${city},PK,Textile`,
      `PW Looms ${run},https://pw2-${run}.example,sales@pw2-${run}.example,,${city},PK,Textile`,
    ].join('\n');
    await page.getByLabel('CSV file').setInputFiles({ name: 'leads.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await page.getByLabel('Where the rows came from').fill('Playwright test');
    await page.getByRole('button', { name: 'Import', exact: true }).click();
    await expect(page.getByText('Imported: 2 new, 0 updated.')).toBeVisible();
  });

  test('writes an email template with the compliance footer', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/templates');
    await page.getByRole('button', { name: 'New template' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Name').fill(template);
    await dialog.getByLabel('Subject').fill('{{industry}} idea for {{company_name}}');
    await dialog.getByLabel('Body').fill('Hi {{first_name_or_team}},\n\nWe help {{industry}} businesses in {{city}}.\n\n{{sender_name}}');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('row', { name: new RegExp(template) })).toBeVisible();
  });

  test('builds, checks and launches the campaign', async ({ page }) => {
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/campaigns/new');
    await page.getByLabel('Name').fill(campaign);
    await page.getByLabel('Template').selectOption({ label: template });
    await page.getByLabel('Cities').fill(city);
    // Business hours are on by default; the test has to send now, whatever the day.
    await page.getByLabel('Only send in business hours (in the time zone above)').uncheck();
    await page.getByRole('button', { name: 'Check audience' }).click();
    await expect(page.getByTestId('will-send')).toHaveText('2');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page).toHaveURL(/\/campaigns\/[0-9a-f-]{36}$/);

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'Launch' }).click();
    await expect(page.getByText('Launched.')).toBeVisible();
  });

  test('the worker sends it: the email has an unsubscribe link and header', async () => {
    let mail: { ID: string; Subject: string } | undefined;
    await expect
      .poll(async () => (mail = await findMail(recipient)), { timeout: 90_000, intervals: [2_000] })
      .toBeTruthy();
    expect(mail!.Subject).toMatch(new RegExp(`idea for PW Mills ${run}`));
    const headers = (await (await fetch(`${MAILPIT}/api/v1/message/${mail!.ID}/headers`)).json()) as Record<string, string[]>;
    expect(headers['List-Unsubscribe']?.[0]).toMatch(/\/api\/v1\/public\/u\//);
    expect(headers['List-Unsubscribe-Post']?.[0]).toBe('List-Unsubscribe=One-Click');
    const body = (await (await fetch(`${MAILPIT}/api/v1/message/${mail!.ID}`)).json()) as { Text: string };
    unsubscribeUrl = body.Text.match(/Unsubscribe: (\S+)/)?.[1] ?? '';
    expect(unsubscribeUrl).toMatch(/\/u\/[\w-]{24}$/);
  });

  test('the recipient unsubscribes from the link, without signing in', async ({ page }) => {
    test.skip(!unsubscribeUrl, 'no email');
    // The link points at the public site; open it on whatever host the tests run against.
    await page.goto(new URL(unsubscribeUrl).pathname);
    await expect(page.getByText(/Messages from .* to b\*+@/)).toBeVisible();
    await page.getByTestId('unsubscribe').click();
    await expect(page.getByTestId('unsubscribed')).toBeVisible();
  });

  test('the address is now on the suppression list', async ({ page }) => {
    test.skip(!unsubscribeUrl, 'no email');
    await login(page, 'campaigns@leadpilot.local');
    await page.goto('/suppression');
    await page.getByLabel('Search').fill(recipient);
    // One entry per channel: unsubscribing stops email and WhatsApp alike.
    await expect(page.getByTestId('suppression-row')).toHaveCount(2);
    await expect(page.getByTestId('suppression-row').first()).toContainText(`PW Mills ${run}`);
  });
});
