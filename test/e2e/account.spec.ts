// Signing in, resetting a password and the workspace settings, in the browser.

import { FAKE_API_KEY } from '../fake-vexqo';
import { ADMIN, control, createAdmin, expect, signOut, test } from './fixtures';
import { BASE_URL, MAIL_SETTINGS, START_BALANCE } from './shared';

test('the sign-in form turns a wrong password down and signs the account in with the right one', async ({ page }) => {
  await createAdmin(page);
  await signOut(page);

  await page.goto('/');
  await page.locator('[data-slot="alert"]').getByRole('link', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);

  await page.getByLabel('Email address').fill(ADMIN.email);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('The email address or the password is wrong.');

  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByRole('button', { name: 'Open account menu' })).toContainText(ADMIN.email);

  // The account menu signs out again.
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page.locator('[data-slot="alert"][data-state="visitor_sign_in"]')).toBeVisible();
});

test('with no mail server, the reset page gives the command that resets a password on the server', async ({
  page,
}) => {
  await page.goto('/sign-in');
  await page.getByRole('link', { name: 'Forgot password?' }).click();

  await expect(page).toHaveURL(`${BASE_URL}/reset-password`);
  // The built script: a production install has no development tools to run the source with.
  await expect(page.locator('[data-slot="reset-command"]')).toHaveText(
    "node dist/server/reset-password.js <email> '<new password>'",
  );
  await expect(page.getByText('docker compose exec app')).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveCount(0);
});

test('with a mail server, a password is reset through the link in the mail, and the new one signs in', async ({
  page,
}) => {
  await control(page.request, 'reset', { settings: MAIL_SETTINGS });
  await createAdmin(page);
  await signOut(page);

  await page.goto('/reset-password');
  await expect(page.locator('[data-slot="reset-command"]')).toHaveCount(0);
  await page.getByLabel('Email address').fill(ADMIN.email);
  await page.getByRole('button', { name: 'Send the reset link' }).click();
  await expect(page.getByRole('heading', { name: 'Check your mail' })).toBeVisible();

  // The mail is sent after the answer, so it is looked for until it is there.
  let link = '';
  await expect
    .poll(async () => {
      const { mails } = (await (await page.request.get('/e2e/mailbox')).json()) as {
        mails: { to: string; text: string }[];
      };
      link = /https?:\/\/\S+\/reset-password\?token=\S+/.exec(mails.at(-1)?.text ?? '')?.[0] ?? '';
      return mails.at(-1)?.to;
    })
    .toBe(ADMIN.email);
  expect(link.startsWith(`${BASE_URL}/reset-password?token=`)).toBe(true);

  await page.goto(link);
  await page.getByLabel('New password').fill('a brand new password');
  await page.getByRole('button', { name: 'Save the new password' }).click();
  await expect(page.getByRole('heading', { name: 'Your password is changed' })).toBeVisible();

  await page.getByRole('link', { name: 'Sign in with the new password' }).click();
  await page.getByLabel('Email address').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText('The email address or the password is wrong.');
  await page.getByLabel('Password').fill('a brand new password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Open account menu' })).toContainText(ADMIN.email);

  // A link works once.
  await signOut(page);
  await page.goto(link);
  await page.getByLabel('New password').fill('yet another password');
  await page.getByRole('button', { name: 'Save the new password' }).click();
  await expect(page.getByRole('alert')).toContainText('This reset link is no longer valid.');
});

test('the settings save the API key, show its mask and its balance, and turn a wrong key down with the reason', async ({
  page,
}) => {
  await createAdmin(page);
  await page.goto('/settings');

  const section = page.locator('[data-slot="settings-key"]');
  await section.getByLabel('Vexqo API key').fill('vx_live_not_the_key');
  await section.getByRole('button', { name: 'Save key' }).click();
  await expect(section.getByRole('alert')).toContainText('Vexqo refused this API key, so it was not saved.');
  await expect(section.locator('[data-slot="key-mask"]')).toHaveCount(0);

  await section.getByLabel('Vexqo API key').fill(FAKE_API_KEY);
  await section.getByRole('button', { name: 'Save key' }).click();

  // The key never comes back: only its last characters show.
  const mask = section.locator('[data-slot="key-mask"]');
  await expect(mask).toContainText(FAKE_API_KEY.slice(-4));
  await expect(section).not.toContainText(FAKE_API_KEY);
  await expect(section).toContainText(`Balance: ${START_BALANCE.toLocaleString('en-US')} credits.`);
  // With a key, the sample data and its notice are gone.
  await expect(page.locator('[data-slot="alert"][data-state="no_key"]')).toHaveCount(0);

  await expect(page.locator('[data-slot="settings-mail"]')).toContainText('Not set up');

  await section.getByRole('button', { name: 'Remove key' }).click();
  await expect(mask).toHaveCount(0);
  await expect(page.locator('[data-slot="alert"][data-state="no_key"]')).toBeVisible();
});

test('the settings change the name and the time zone of the workspace', async ({ page }) => {
  await createAdmin(page);
  await page.goto('/settings');

  const section = page.locator('[data-slot="settings-workspace"]');
  await expect(section.getByLabel('Name')).toHaveValue(ADMIN.name);
  await section.getByLabel('Name').fill('Trail gear watch');
  await section.getByRole('combobox', { name: 'Time zone' }).click();
  await page.getByRole('option', { name: 'Europe/Lisbon' }).click();
  await section.getByRole('button', { name: 'Save workspace' }).click();
  await expect(section.getByRole('status')).toHaveText('Saved');

  await page.reload();
  await expect(section.getByLabel('Name')).toHaveValue('Trail gear watch');
  await expect(section.getByRole('combobox', { name: 'Time zone' })).toHaveText('Europe/Lisbon');
  // The sidebar names the workspace.
  await expect(page.getByRole('complementary')).toContainText('Trail gear watch');
});

test('the theme follows the system until one is chosen, and the choice is kept', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  const root = page.locator('html');
  await expect(root).toHaveAttribute('data-theme', 'dark');

  await page.getByRole('button', { name: 'Theme' }).click();
  const choice = page.getByRole('group', { name: 'Theme' });
  await expect(choice.getByRole('button', { name: 'System' })).toHaveAttribute('aria-pressed', 'true');
  await choice.getByRole('button', { name: 'Light' }).click();
  await expect(root).toHaveAttribute('data-theme', 'light');

  // The choice holds after a reload, whatever the system says.
  await page.reload();
  await expect(root).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('color-scheme', 'light');
});
