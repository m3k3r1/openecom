// The two sections of the settings page that have a form of their own: the
// agent tokens, with a secret that shows once, and the digests, with a Slack
// address that never comes back.

import type { Locator, Page } from '@playwright/test';
import type { AgentTokenListResponse, DigestSettingsResponse } from '../../src/shared/types';
import { control, createAdmin, expect, test } from './fixtures';
import { BASE_URL, MAIL_SETTINGS } from './shared';

const SLACK_ADDRESS = 'https://hooks.slack.com/services/T00FIXTURE/B00FIXTURE/notARealWebhookWXYZ';

async function openSettings(page: Page): Promise<void> {
  await createAdmin(page);
  await page.goto('/settings');
}

function tokensSection(page: Page): Locator {
  return page.locator('[data-slot="settings-agent-tokens"]');
}

function digestSection(page: Page): Locator {
  return page.locator('[data-slot="settings-digest"]');
}

async function storedTokens(page: Page): Promise<AgentTokenListResponse['tokens']> {
  const response = await page.request.get('/api/agent-tokens');
  return ((await response.json()) as AgentTokenListResponse).tokens;
}

async function storedDigest(page: Page): Promise<DigestSettingsResponse> {
  return (await (await page.request.get('/api/settings/digest')).json()) as DigestSettingsResponse;
}

/** Picks an option of a select by the name of its field. */
async function choose(page: Page, scope: Locator, field: string, option: string): Promise<void> {
  await scope.getByRole('combobox', { name: field }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('the agent section gives the address ending in /mcp and the header, and explains what a token is for', async ({
  page,
}) => {
  await openSettings(page);
  const section = tokensSection(page);

  await expect(section.locator('[data-slot="agent-endpoint"]')).toHaveText(`${BASE_URL}/mcp`);
  await expect(section.locator('[data-slot="agent-header"]')).toHaveText('Authorization: Bearer <token>');
  // With no token yet, two sentences say what one is for.
  await expect(section.getByText('No tokens yet')).toBeVisible();
  await expect(section).toContainText(
    'A token lets an AI agent read what this workspace tracks: its competitors, their ads and what changed. A token that may spend can also search ads and add competitors, up to a daily credit limit you set.',
  );
});

test('creating a read-only token shows its secret once, and after closing the dialog the secret is gone and the token is listed', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openSettings(page);
  const section = tokensSection(page);

  await section.getByRole('button', { name: 'Create token' }).click();
  const dialog = page.getByRole('dialog');
  // A new token reads only, unless the switch is turned on.
  await expect(dialog.getByRole('switch', { name: 'May spend credits' })).not.toBeChecked();
  await expect(dialog.getByLabel('Daily credit limit')).toHaveCount(0);
  await dialog.getByLabel('Name').fill('Review agent');
  await dialog.getByRole('button', { name: 'Create token' }).click();

  // The secret shows, with the note that this is the only time.
  const secretField = dialog.locator('[data-slot="token-secret"]');
  await expect(secretField).toHaveValue(/^oe_agent_[0-9a-f]{64}$/);
  const secret = await secretField.inputValue();
  await expect(dialog).toContainText('This is the only time the token is shown. It cannot be shown again');

  await dialog.getByRole('button', { name: 'Copy' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secret);

  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(dialog).toHaveCount(0);

  // The token is listed, and the secret is nowhere on the page or in what the server lists.
  const row = section.locator('[data-slot="agent-tokens"] tbody tr');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Review agent');
  await expect(row).toContainText('Read-only');
  await expect(row).toContainText('Never');
  expect(await page.content()).not.toContain(secret);
  const stored = await storedTokens(page);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ name: 'Review agent', maySpend: false, dailyCreditLimit: null });
  expect(JSON.stringify(stored)).not.toContain(secret);

  // Opening the dialog again starts a new token: the secret of the last one is not in it.
  await section.getByRole('button', { name: 'Create token' }).click();
  await expect(page.getByRole('dialog').getByLabel('Name')).toHaveValue('');
  await expect(page.getByRole('dialog').locator('[data-slot="token-secret"]')).toHaveCount(0);
});

test('switching on "May spend credits" requires a daily limit before the token is made', async ({ page }) => {
  await openSettings(page);
  const section = tokensSection(page);

  await section.getByRole('button', { name: 'Create token' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Buying agent');
  await dialog.getByRole('switch', { name: 'May spend credits' }).click();

  // The limit shows with what spending means, and it is required.
  await expect(dialog).toContainText('the agent can search ads by keyword and add competitors, which use Vexqo credits');
  const limit = dialog.getByLabel('Daily credit limit');
  await expect(limit).toBeVisible();
  await expect(limit).toHaveAttribute('required', '');

  // With no limit, and with one that is no whole number of credits, no token is made.
  await dialog.getByRole('button', { name: 'Create token' }).click();
  await expect(dialog.getByRole('alert')).toContainText('A token that may spend needs a daily credit limit');
  await expect(limit).toHaveAttribute('aria-invalid', 'true');
  await limit.fill('0');
  await dialog.getByRole('button', { name: 'Create token' }).click();
  await expect(dialog.getByRole('alert')).toContainText('a whole number from 1 to 1,000,000');
  await expect(dialog.locator('[data-slot="token-secret"]')).toHaveCount(0);
  expect(await storedTokens(page)).toEqual([]);

  await limit.fill('50');
  await dialog.getByRole('button', { name: 'Create token' }).click();
  await expect(dialog.locator('[data-slot="token-secret"]')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  const row = section.locator('[data-slot="agent-tokens"] tbody tr');
  await expect(row).toContainText('Buying agent');
  await expect(row).toContainText('May spend');
  await expect(row).toContainText('50 credits');
  expect(await storedTokens(page)).toMatchObject([{ name: 'Buying agent', maySpend: true, dailyCreditLimit: 50 }]);
});

test('revoking a token asks first and then removes it from the list', async ({ page }) => {
  await createAdmin(page);
  for (const name of ['Review agent', 'Old agent']) {
    const made = await page.request.post('/api/agent-tokens', { data: { name }, headers: { Origin: BASE_URL } });
    expect(made.ok()).toBe(true);
  }
  await page.goto('/settings');
  const rows = tokensSection(page).locator('[data-slot="agent-tokens"] tbody tr');
  await expect(rows).toHaveCount(2);

  await rows.filter({ hasText: 'Old agent' }).getByRole('button', { name: 'Revoke' }).click();
  // It asks first, and says what revoking does.
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('heading')).toHaveText('Revoke Old agent?');
  await expect(confirm).toContainText('this cannot be undone');

  // Saying no keeps it.
  await confirm.getByRole('button', { name: 'Keep it' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(rows).toHaveCount(2);
  expect(await storedTokens(page)).toHaveLength(2);

  await rows.filter({ hasText: 'Old agent' }).getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Revoke token' }).click();

  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('Review agent');
  expect((await storedTokens(page)).map((token) => token.name)).toEqual(['Review agent']);
});

test('saving a weekly digest with a Slack address shows the address as a mask afterwards', async ({ page }) => {
  await openSettings(page);
  const section = digestSection(page);

  // The time zone of the workspace stands next to the send hour, to read and not to change.
  await expect(section.locator('[data-slot="digest-time-zone"]')).toHaveText('UTC');
  // The day is asked for a weekly digest only.
  await expect(section.getByRole('combobox', { name: 'Day' })).toHaveCount(0);
  await choose(page, section, 'Frequency', 'Weekly');
  await choose(page, section, 'Day', 'Wednesday');
  await choose(page, section, 'Send hour', '09:00');
  await section.getByRole('switch', { name: 'Slack' }).click();
  await section.getByLabel('Slack webhook address').fill(SLACK_ADDRESS);
  await section.getByRole('button', { name: 'Save digests' }).click();
  await expect(section.getByRole('status')).toHaveText('Saved');

  // The address shows as a mask with its last characters, with the way to replace it, and never as itself.
  const mask = section.locator('[data-slot="webhook-mask"]');
  await expect(mask).toHaveText(`••••${SLACK_ADDRESS.slice(-4)}`);
  await expect(section.getByRole('button', { name: 'Replace' })).toBeVisible();
  await expect(section.getByLabel('Slack webhook address')).toHaveCount(0);
  expect(await page.content()).not.toContain(SLACK_ADDRESS);
  await expect(section.locator('[data-slot="last-delivery"]')).toHaveText(['No digest sent yet', 'No digest sent yet']);

  expect(await storedDigest(page)).toMatchObject({
    frequency: 'weekly',
    weekday: 3,
    sendHour: 9,
    slack: { enabled: true, webhook: { stored: true, mask: `••••${SLACK_ADDRESS.slice(-4)}` } },
  });

  // The page reads the same after a reload.
  await page.reload();
  await expect(section.getByRole('combobox', { name: 'Frequency' })).toHaveText('Weekly');
  await expect(section.getByRole('combobox', { name: 'Day' })).toHaveText('Wednesday');
  await expect(section.getByRole('combobox', { name: 'Send hour' })).toHaveText('09:00');
  await expect(section.getByRole('switch', { name: 'Slack' })).toBeChecked();
  await expect(mask).toHaveText(`••••${SLACK_ADDRESS.slice(-4)}`);

  // "Replace" brings the field back, empty, and the stored address can be kept.
  await section.getByRole('button', { name: 'Replace' }).click();
  await expect(section.getByLabel('Slack webhook address')).toHaveValue('');
  await section.getByRole('button', { name: 'Keep the stored one' }).click();
  await expect(mask).toBeVisible();
});

test('a Slack address that is not a hooks.slack.com address is refused, with the reason shown', async ({ page }) => {
  await openSettings(page);
  const section = digestSection(page);

  await choose(page, section, 'Frequency', 'Daily');
  await section.getByRole('switch', { name: 'Slack' }).click();
  const field = section.getByLabel('Slack webhook address');
  await field.fill('https://example.test/services/T00/B00/hook');

  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/settings/digest');
  await section.getByRole('button', { name: 'Save digests' }).click();
  // The server turned the save down.
  expect((await answered).status()).toBe(400);

  await expect(section.getByRole('alert')).toHaveText(
    'The Slack address must be a Slack incoming webhook address, which starts with https://hooks.slack.com/services/',
  );
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  // What was typed stays to be put right, and nothing was saved.
  await expect(field).toHaveValue('https://example.test/services/T00/B00/hook');
  await expect(section.locator('[data-slot="webhook-mask"]')).toHaveCount(0);
  expect(await storedDigest(page)).toMatchObject({
    frequency: 'off',
    slack: { enabled: false, webhook: { stored: false, mask: null } },
  });
});

test('with no mail server configured, the email switch is disabled with its sentence', async ({ page }) => {
  await openSettings(page);
  const section = digestSection(page);

  const email = section.getByRole('switch', { name: 'Email', exact: true });
  await expect(email).toBeVisible();
  await expect(email).toBeDisabled();
  await expect(section.locator('[data-slot="digest-mail-note"]')).toHaveText(
    "The server's mail settings are not set, so no digest can go out by email.",
  );
  await expect(section.getByLabel('Email address')).toHaveCount(0);
});

test('with a mail server configured, the email channel is switched on with an address', async ({ page }) => {
  await control(page.request, 'reset', { settings: MAIL_SETTINGS });
  await openSettings(page);
  const section = digestSection(page);

  const email = section.getByRole('switch', { name: 'Email', exact: true });
  await expect(email).toBeEnabled();
  await expect(section.locator('[data-slot="digest-mail-note"]')).toHaveText('Sends the digest to one email address.');

  // Switched on with no address, the save is held with the reason.
  await choose(page, section, 'Frequency', 'Daily');
  await email.click();
  await section.getByRole('button', { name: 'Save digests' }).click();
  await expect(section.getByRole('alert')).toHaveText('Give an email address to send the digest to.');
  expect(await storedDigest(page)).toMatchObject({ frequency: 'off', email: { enabled: false, address: null } });

  await section.getByLabel('Email address').fill('reader@example.test');
  await section.getByRole('button', { name: 'Save digests' }).click();
  await expect(section.getByRole('status')).toHaveText('Saved');
  expect(await storedDigest(page)).toMatchObject({
    frequency: 'daily',
    email: { enabled: true, address: 'reader@example.test' },
  });
});
