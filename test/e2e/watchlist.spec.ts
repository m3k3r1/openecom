// A workspace with a competitor of its own: removing it, and what the app
// shows and blocks once the account has run out of credits.

import { control, createAdmin, expect, saveKey, test, trackCompetitor } from './fixtures';
import { BASE_URL, STORE_DOMAIN, STORE_PAGE_NAME } from './shared';

test('removing a competitor asks for confirmation and then removes it from the watchlist', async ({ page }) => {
  await createAdmin(page);
  await saveKey(page);
  await trackCompetitor(page);

  await page.goto('/');
  const cards = page.locator('[data-slot="competitor-card"]');
  await expect(cards.getByRole('heading')).toHaveText([STORE_PAGE_NAME]);
  await expect(cards.first()).toContainText(STORE_DOMAIN);

  await cards.getByRole('link', { name: STORE_PAGE_NAME, exact: true }).click();
  await page.getByRole('tab', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Remove', exact: true }).click();

  // It asks first, and says what goes with the competitor.
  const confirm = page.getByRole('alertdialog');
  await expect(confirm.getByRole('heading')).toHaveText(`Remove ${STORE_PAGE_NAME}?`);
  await expect(confirm).toContainText('this cannot be undone');

  // Saying no keeps it.
  await confirm.getByRole('button', { name: 'Keep it' }).click();
  await expect(confirm).toHaveCount(0);
  const kept = (await (await page.request.get('/api/competitors')).json()) as { competitors: unknown[] };
  expect(kept.competitors).toHaveLength(1);

  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Remove competitor' }).click();

  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('No competitors yet')).toBeVisible();
});

test('a workspace out of credits shows the notice with the reason, its timelines still open, and the add control is disabled with that reason', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);
  const id = await trackCompetitor(page);

  // The account runs dry, and the next scheduled refresh is turned down for it.
  await control(page.request, 'balance', { balance: 0 });
  await control(page.request, 'tick', { hoursAhead: 25 });

  await page.goto('/');
  const notice = page.locator('[data-slot="alert"][data-state="out_of_credits"]');
  await expect(notice).toContainText('The Vexqo account is out of credits, so refreshes are stopped.');
  await expect(notice).toContainText('Your history stays readable.');
  // The notice is told by an icon and by its words, not by its colour alone.
  await expect(notice.locator('svg')).toHaveCount(1);
  const buy = notice.getByRole('link', { name: 'Buy credits' });
  await expect(buy).toHaveAttribute('href', 'https://vexqo.dev');

  // The control to add is still there. It cannot be used, and it gives the reason.
  const add = page.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeVisible();
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription('The Vexqo account is out of credits. Buy credits to add competitors.');

  // What the app has stored stays readable.
  await page.goto(`/competitors/${id}`);
  await expect(notice).toBeVisible();
  const timeline = page.locator('[data-slot="timeline"]');
  await timeline.getByRole('button', { name: /Loaded when added/ }).click();
  await expect(timeline.locator('[data-slot="timeline-entry"]').first()).toBeVisible();
  await page.getByRole('tab', { name: /Live ads/ }).click();
  await expect(page.locator('[data-slot="creative-card"]').first()).toBeVisible();
});

test('a tracked competitor shows its live ads, its products with prices, and its cost on the usage page', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);
  const id = await trackCompetitor(page);

  await page.goto(`/competitors/${id}?view=products`);
  const rows = page.locator('[data-slot="product-table"] tbody tr');
  const pack = rows.filter({ hasText: 'Ridge Daypack 22L' });
  await expect(pack).toContainText('USD');
  await expect(pack).toContainText('89.00');
  await expect(pack).toContainText('In stock');

  await page.goto('/usage');
  const estimates = page.locator('[data-slot="usage-estimates"] tbody tr');
  await expect(estimates).toHaveCount(1);
  await expect(estimates.first()).toContainText(STORE_PAGE_NAME);
  await expect(estimates.first()).toContainText('Every day');
  // The credits the first load used are listed by day and competitor, and the balance shows.
  const lines = page.locator('[data-slot="usage-lines"] tbody tr');
  await expect(lines.filter({ hasText: STORE_PAGE_NAME })).toHaveCount(1);
  await expect(page.getByText('Balance', { exact: true })).toBeVisible();
});

test('the settings of a competitor change its schedule and its country, and pause and resume it', async ({ page }) => {
  await createAdmin(page);
  await saveKey(page);
  const id = await trackCompetitor(page);

  await page.goto(`/competitors/${id}?view=settings`);
  const settings = page.locator('[data-slot="competitor-settings"]');
  const header = page.getByRole('heading', { level: 1 });
  const meta = page.getByText(`${STORE_DOMAIN} · ${STORE_PAGE_NAME}`);
  await expect(meta).toContainText('Every day');
  // What a refresh costs stands next to the schedule.
  await expect(settings).toContainText(/About \d+ credits a refresh, which is \d+ credits a month at this schedule\./);

  await settings.getByRole('combobox', { name: 'Schedule' }).click();
  await page.getByRole('option', { name: 'Every week' }).click();
  await expect(meta).toContainText('Every week');

  await settings.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect(header).toContainText('Paused');
  await expect(settings.getByRole('button', { name: 'Resume' })).toBeVisible();
  await settings.getByRole('button', { name: 'Resume' }).click();
  await expect(header).not.toContainText('Paused');

  // A new country is saved only when the user says so, because it loads the ads again.
  await settings.getByRole('combobox').nth(1).click();
  await page.getByRole('option', { name: 'Portugal' }).click();
  await expect(meta).toContainText('All countries');
  await settings.getByRole('button', { name: 'Save country' }).click();
  await expect(meta).toContainText('Portugal');
  await expect(header).toContainText('First load');
});
