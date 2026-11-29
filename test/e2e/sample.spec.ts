// What a visitor and a new account see before the workspace has data of its
// own: the sample competitors, marked as sample, with the one thing to do next.

import type { Locator, Page } from '@playwright/test';
import { FAKE_API_KEY } from '../fake-vexqo';
import { ADMIN, control, createAdmin, expect, signOut, test } from './fixtures';
import { BASE_URL } from './shared';

const SAMPLE_NAMES = ['Brassfinch Coffee Tools', 'Pellwick Skin', 'Tarnfell Outdoor'];

async function expectSampleWatchlist(page: Page): Promise<void> {
  const cards = page.locator('[data-slot="competitor-card"]');
  await expect(cards).toHaveCount(3);
  await expect(cards.getByRole('heading')).toHaveText(SAMPLE_NAMES);
  // Each one is marked as sample data.
  await expect(cards.locator('[data-mark="sample"]')).toHaveText(['Sample', 'Sample', 'Sample']);
}

/** Waits until every image under `scope` is drawn, and returns how many there are. */
async function expectImagesDrawn(scope: Locator): Promise<number> {
  const images = scope.locator('img');
  const count = await images.count();
  for (let index = 0; index < count; index++) {
    const image = images.nth(index);
    await image.scrollIntoViewIfNeeded();
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0))
      .toBe(true);
  }
  return count;
}

test('a fresh install shows the sample competitors marked as sample, with the action to create the admin account', async ({
  page,
}) => {
  await page.goto('/');
  await expectSampleWatchlist(page);

  const notice = page.locator('[data-slot="alert"][data-state="first_account"]');
  await expect(notice).toContainText('You are looking at sample data.');
  // The one action of the notice.
  await expect(notice.getByRole('link')).toHaveText(['Create the admin account']);

  // A sample timeline says it is sample data too.
  await page.getByRole('link', { name: 'Tarnfell Outdoor', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Tarnfell Outdoor');
  await expect(page.getByRole('heading', { level: 1 }).locator('[data-mark="sample"]')).toBeVisible();
  await expect(page.locator('[data-slot="timeline-entry"]').first()).toBeVisible();

  // The action leads to the form that makes the account, and the account is signed in afterwards.
  await page.locator('[data-slot="alert"]').getByRole('link', { name: 'Create the admin account' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-up`);
  await expect(page.getByRole('heading', { name: 'Create the admin account' })).toBeVisible();
  await page.getByLabel('Name').fill(ADMIN.name);
  await page.getByLabel('Email address').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Create the admin account' }).click();

  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByRole('button', { name: 'Open account menu' })).toContainText(ADMIN.email);
});

test('after the admin exists, a visitor with no session sees "Sign in" and no sign-up action', async ({ page }) => {
  await createAdmin(page);
  await signOut(page);

  await page.goto('/');
  await expectSampleWatchlist(page);

  const notice = page.locator('[data-slot="alert"][data-state="visitor_sign_in"]');
  await expect(notice.getByRole('link')).toHaveText(['Sign in']);
  await expect(page.getByRole('link', { name: /Create (the admin )?account/ })).toHaveCount(0);

  // The sign-up page is closed as well, for a visitor who has its address.
  await page.goto('/sign-up');
  await expect(page.getByRole('heading', { name: 'Sign-up is closed' })).toBeVisible();
  await expect(page.getByRole('button')).toHaveCount(0);
});

test('on an install with open sign-up, a visitor is offered "Create account" and "Sign in" above the sample data', async ({
  page,
}) => {
  // The hosted version takes any number of accounts, and reads with the key of the server.
  await control(page.request, 'reset', { settings: { APP_MODE: 'hosted', VEXQO_API_KEY: FAKE_API_KEY } });

  await page.goto('/');
  await expectSampleWatchlist(page);
  const notice = page.locator('[data-slot="alert"][data-state="visitor"]');
  await expect(notice).toContainText('You are looking at sample data.');
  await expect(notice.getByRole('link')).toHaveText(['Create account', 'Sign in']);

  // The add control is on the page, and says why it cannot be used yet.
  const add = page.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription('Create an account or sign in to add competitors.');

  await notice.getByRole('link', { name: 'Create account' }).click();
  await page.getByLabel('Name').fill(ADMIN.name);
  await page.getByLabel('Email address').fill(ADMIN.email);
  await page.getByLabel('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Create account' }).click();

  // The new account has a workspace of its own, with no sample data and nothing in the way.
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByText('No competitors yet')).toBeVisible();
  await expect(page.locator('[data-slot="alert"][data-state]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add competitor' }).first()).toBeEnabled();
});

test('a signed-in user with no key sees the sample competitors and a prompt to enter a key', async ({ page }) => {
  await createAdmin(page);

  await page.goto('/');
  await expectSampleWatchlist(page);

  const notice = page.locator('[data-slot="alert"][data-state="no_key"]');
  await expect(notice).toContainText('You are looking at sample data. Enter your Vexqo API key');
  await expect(notice.getByRole('link')).toHaveText(['Enter a key']);

  await notice.getByRole('link', { name: 'Enter a key' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/settings`);
  await expect(page.getByLabel('Vexqo API key')).toBeVisible();
});

test("a competitor's timeline lists an ad start, an ad stop and a price change in date order with their images", async ({
  page,
}) => {
  await page.goto('/competitors/sample-tarnfell');

  const timeline = page.locator('[data-slot="timeline"]');
  const days = timeline.locator('[data-slot="timeline-day"]');
  await expect(days.first()).toBeVisible();

  // The days run from the newest to the oldest.
  const dayKeys = await days.evaluateAll((groups) => groups.map((group) => (group as HTMLElement).dataset.day ?? ''));
  expect(dayKeys.length).toBeGreaterThan(3);
  expect(dayKeys).toEqual([...dayKeys].sort().reverse());
  expect(new Set(dayKeys).size).toBe(dayKeys.length);

  // The three kinds are among the entries, in the order of their days.
  const kinds = await timeline
    .locator('[data-slot="timeline-entry"]')
    .evaluateAll((entries) => entries.map((entry) => (entry as HTMLElement).dataset.entryType ?? ''));
  const firstStart = kinds.indexOf('creative_started');
  const priceChange = kinds.indexOf('price_changed');
  const stop = kinds.indexOf('creative_stopped');
  expect(firstStart).toBe(0);
  expect(priceChange).toBeGreaterThan(firstStart);
  expect(stop).toBeGreaterThan(firstStart);

  // The day the tent got cheaper holds the price change, the ad that started for the sale, and the ad that stopped.
  const saleDay = days.filter({ hasText: 'Price changed' }).first();
  const price = saleDay.locator('[data-entry-type="price_changed"]');
  await expect(price.getByRole('link', { name: 'Drift 2P Tent' })).toBeVisible();
  await expect(price.locator('[data-slot="value-before"]')).toContainText('289.00');
  await expect(price.locator('[data-slot="value-after"]')).toContainText('239.00');
  await expect(saleDay.locator('[data-entry-type="creative_started"]')).toContainText('Drift 2P Tent, $50 off');
  await expect(saleDay.locator('[data-entry-type="creative_stopped"]')).toContainText('Ad stopped');

  // An ad entry shows its product with its price, its currency and whether it can be bought.
  const product = saleDay.locator('[data-entry-type="creative_started"] [data-slot="product-line"]');
  await expect(product).toContainText('Drift 2P Tent');
  await expect(product).toContainText('USD');
  await expect(product).toContainText('239.00');
  await expect(product).toContainText('In stock');

  // Each of the three shows its image: the ad's own, and for the product the ads that link to it.
  for (const entry of [
    saleDay.locator('[data-entry-type="creative_started"]'),
    saleDay.locator('[data-entry-type="creative_stopped"]'),
    price,
  ]) {
    expect(await expectImagesDrawn(entry)).toBeGreaterThan(0);
  }

  // The stopped ad still opens, with its image and its text.
  await saleDay.locator('[data-entry-type="creative_stopped"]').getByRole('button', { name: /^View ad/ }).click();
  const detail = page.getByRole('dialog');
  await expect(detail.locator('[data-slot="badge"]', { hasText: 'Stopped' })).toBeVisible();
  await expect(detail.locator('[data-slot="creative-text"]')).toContainText('New this month: the Drift 2P Tent.');
  expect(await expectImagesDrawn(detail)).toBeGreaterThan(0);
});

test('the timeline can be narrowed to one kind of change, and keeps what the first load found apart', async ({
  page,
}) => {
  await page.goto('/competitors/sample-tarnfell');
  const timeline = page.locator('[data-slot="timeline"]');
  const entries = timeline.locator('[data-slot="timeline-entry"]');
  await expect(entries.first()).toBeVisible();

  // What was there before the app watched is under one group, closed at first.
  const baseline = timeline.getByRole('button', { name: /Loaded when added/ });
  await expect(baseline).toHaveAttribute('aria-expanded', 'false');
  const before = await entries.count();
  await baseline.click();
  expect(await entries.count()).toBeGreaterThan(before);
  await baseline.click();

  await timeline.getByRole('combobox', { name: 'Show' }).click();
  await page.getByRole('option', { name: 'Price changes' }).click();
  await expect(entries).toHaveCount(2);
  for (const entry of await entries.all()) await expect(entry).toHaveAttribute('data-entry-type', 'price_changed');
});

test('a competitor marked as not on Shopify shows its ads and says product data is read from Shopify stores only', async ({
  page,
}) => {
  await page.goto('/competitors/sample-brassfinch');

  await expect(page.locator('[data-slot="shopify-only"]')).toContainText(
    'Product data is read from Shopify stores only.',
  );

  // Its ads are on the timeline with their start dates and run lengths.
  const timeline = page.locator('[data-slot="timeline"]');
  const started = timeline.locator('[data-entry-type="creative_started"]').first();
  await expect(started).toContainText(/Started .+ · running (\d+ days?|less than a day)/);
  expect(await expectImagesDrawn(started)).toBeGreaterThan(0);

  // No price and no availability shows anywhere on it.
  await timeline.getByRole('button', { name: /Loaded when added/ }).click();
  await expect(timeline).not.toContainText('USD');
  await expect(timeline).not.toContainText(/In stock|Out of stock/);

  // The live ads are listed as well.
  await page.getByRole('tab', { name: /Live ads/ }).click();
  const cards = page.locator('[data-slot="creative-card"]');
  await expect(cards).toHaveCount(6);
  await expect(cards.first()).toContainText('running');
  await expect(page.locator('[data-slot="creative-grid"]')).not.toContainText(/USD|In stock|Out of stock/);
});
