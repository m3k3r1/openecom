// Adding a competitor in the browser, against the fake data source: the
// proposal that waits for the user, the estimate that comes before the
// competitor can be added, and the states that say what stands in the way.

import type { Locator, Page } from '@playwright/test';
import type { CompetitorPreviewResponse } from '../../src/shared/types';
import { control, createAdmin, expect, saveKey, test } from './fixtures';
import {
  NO_LIVE_PAGE_ID,
  NO_STORE_PAGE_ID,
  NO_STORE_PAGE_NAME,
  STORE_DOMAIN,
  STORE_PAGE_ID,
  STORE_PAGE_NAME,
  UNKNOWN_STORE,
} from './shared';

const COMPETITOR_ADDRESS = /\/competitors\/[0-9a-f-]{36}$/;

/** Opens the add dialog on the watchlist of a signed-in workspace with a key. */
async function openAddDialog(page: Page): Promise<Locator> {
  await createAdmin(page);
  await saveKey(page);
  await page.goto('/');
  await expect(page.getByText('No competitors yet')).toBeVisible();
  await page.getByRole('button', { name: 'Add competitor' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('[data-step="input"]')).toBeVisible();
  return dialog;
}

async function lookUp(dialog: Locator, input: { store?: string; page?: string }): Promise<void> {
  if (input.store) await dialog.getByLabel('Store address').fill(input.store);
  if (input.page) await dialog.getByLabel('Facebook page').fill(input.page);
  await dialog.getByRole('button', { name: 'Look up' }).click();
}

async function watchlistNames(page: Page): Promise<string[]> {
  const response = await page.request.get('/api/competitors');
  const { competitors } = (await response.json()) as { competitors: { name: string }[] };
  return competitors.map((competitor) => competitor.name);
}

test('the add flow shows the proposed store for a page and waits for the user to confirm it, and shows the estimate before the confirm button works', async ({
  page,
}) => {
  const dialog = await openAddDialog(page);

  const lookedUp = page.waitForResponse((response) => response.url().endsWith('/api/competitors/preview'));
  await lookUp(dialog, { page: STORE_PAGE_ID });
  const { preview } = (await (await lookedUp).json()) as CompetitorPreviewResponse;

  // The store the app found is proposed, with the three ways to go on.
  const proposal = dialog.locator('[data-step="proposal"]');
  await expect(proposal).toHaveAttribute('data-proposed', 'store');
  await expect(proposal.locator('[data-slot="proposed-match"]')).toHaveText(STORE_DOMAIN);
  await expect(proposal).toContainText(STORE_PAGE_NAME);
  await expect(proposal.getByRole('button')).toHaveText(['Track ads only', 'Change', 'Confirm']);

  // It waits for the user: nothing is saved, and there is nothing to add with yet.
  await expect(dialog.getByRole('button', { name: 'Add competitor' })).toHaveCount(0);
  expect(await watchlistNames(page)).toEqual([]);

  await proposal.getByRole('button', { name: 'Confirm' }).click();

  // The estimate is on the screen, in credits, with the country and the stopped ads.
  const review = dialog.locator('[data-step="preview"]');
  const estimate = review.locator('[data-slot="estimate"]');
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  expect(preview.estimate).not.toBeNull();
  await expect(estimate.locator('dt')).toHaveText(['Per refresh', 'First load', 'Per month']);
  await expect(estimate.locator('[data-slot="estimate-figure"]')).toHaveText([
    String(preview.estimate?.perRun),
    String(preview.estimate?.firstLoad),
    String(preview.estimate?.perMonth),
  ]);
  await expect(review).toContainText(STORE_DOMAIN);
  await expect(review.getByRole('combobox', { name: 'Country' })).toHaveText('All countries');
  const stopped = review.getByRole('switch', { name: 'Load stopped ads' });
  await expect(stopped).toBeChecked();

  const add = review.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeEnabled();

  // A new estimate is asked for and held back. Until it shows, the button does not work.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/competitors/preview', async (route) => {
    await held;
    await route.continue();
  });
  await stopped.click();
  await expect(estimate).toHaveAttribute('aria-busy', 'true');
  await expect(add).toBeDisabled();
  expect(await watchlistNames(page)).toEqual([]);

  release();
  await expect(estimate).toHaveAttribute('aria-busy', 'false');
  await expect(add).toBeEnabled();
  // Without the stopped ads the first load costs what one refresh costs.
  await expect(estimate.locator('[data-slot="estimate-figure"]').nth(1)).toHaveText(String(preview.estimate?.perRun));

  await add.click();
  await expect(page).toHaveURL(COMPETITOR_ADDRESS);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(STORE_PAGE_NAME);
  expect(await watchlistNames(page)).toEqual([STORE_PAGE_NAME]);

  // Until the first load is through, the page shows its progress in place of an empty timeline.
  const firstLoad = page.locator('[data-slot="first-load"]');
  await expect(firstLoad).toContainText('for the first time');
  await expect(firstLoad.getByRole('progressbar')).toBeVisible();
  await expect(page.locator('[data-slot="timeline"]')).toHaveCount(0);

  await control(page.request, 'tick');
  await expect(page.locator('[data-slot="timeline"]')).toBeVisible({ timeout: 15_000 });
  await expect(firstLoad).toHaveCount(0);
});

test('a store address gets its page proposed, and "Change" goes back to the form with the proposal in it', async ({
  page,
}) => {
  const dialog = await openAddDialog(page);
  await lookUp(dialog, { store: STORE_DOMAIN });

  const proposal = dialog.locator('[data-step="proposal"]');
  await expect(proposal).toHaveAttribute('data-proposed', 'page');
  await expect(proposal.locator('[data-slot="proposed-match"]')).toHaveText(STORE_PAGE_NAME);

  await proposal.getByRole('button', { name: 'Change' }).click();
  await expect(dialog.locator('[data-step="input"]')).toBeVisible();
  await expect(dialog.getByLabel('Facebook page')).toHaveValue(STORE_PAGE_ID);
  await expect(dialog.getByLabel('Store address')).toHaveValue(STORE_DOMAIN);
});

test('a page with no store match can be added with "Track ads only", and the store address can be added later', async ({
  page,
}) => {
  const dialog = await openAddDialog(page);
  await lookUp(dialog, { page: NO_STORE_PAGE_ID });

  const proposal = dialog.locator('[data-step="proposal"]');
  await expect(proposal).toHaveAttribute('data-proposed', 'none');
  await expect(proposal.getByRole('heading')).toHaveText('No store found');
  await proposal.getByRole('button', { name: 'Track ads only' }).click();

  const review = dialog.locator('[data-step="preview"]');
  await expect(review).toContainText('Ads only, with no product data');
  await expect(review.locator('[data-slot="estimate"]')).toHaveAttribute('aria-busy', 'false');
  await review.getByRole('button', { name: 'Add competitor' }).click();

  await expect(page).toHaveURL(COMPETITOR_ADDRESS);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(NO_STORE_PAGE_NAME);
  await expect(page.getByText('No store, ads only')).toBeVisible();

  await control(page.request, 'tick');
  await page.getByRole('tab', { name: /Live ads/ }).click();
  await expect(page.locator('[data-slot="creative-card"]')).toHaveCount(3, { timeout: 15_000 });

  // The settings take the store address once the user knows it.
  await page.getByRole('tab', { name: 'Settings' }).click();
  const store = page.getByRole('textbox', { name: 'Store address' });
  await expect(store).toHaveValue('');
  await store.fill('quiet-harbor.example');
  await page.getByRole('button', { name: 'Save store' }).click();
  await expect(page.getByText('quiet-harbor.example ·')).toBeVisible();
});

test('a store address with no page found leads to a competitor page that asks for the advertiser page', async ({
  page,
}) => {
  const dialog = await openAddDialog(page);
  await lookUp(dialog, { store: UNKNOWN_STORE });

  const notFound = dialog.locator('[data-step="page_not_found"]');
  await expect(notFound).toContainText(`No Facebook page was found for ${UNKNOWN_STORE}`);
  await notFound.getByRole('button', { name: 'Save the store' }).click();

  await expect(page).toHaveURL(COMPETITOR_ADDRESS);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(UNKNOWN_STORE);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Needs its page');

  // In place of a timeline, the page asks for the Facebook page.
  const request = page.locator('[data-slot="page-request"]');
  await expect(request.getByRole('heading')).toHaveText('This competitor needs its Facebook page');
  await expect(page.locator('[data-slot="timeline"]')).toHaveCount(0);

  // Given the page, the app shows what it found and what it costs, and then tracks it.
  await request.getByLabel('Facebook page').fill(STORE_PAGE_ID);
  await request.getByRole('button', { name: 'Find the page' }).click();
  const found = request.locator('[data-slot="found-page"]');
  await expect(found).toContainText(STORE_PAGE_NAME);
  await expect(found.locator('[data-slot="estimate"]')).toHaveAttribute('aria-busy', 'false');
  await found.getByRole('button', { name: 'Track this page' }).click();

  await expect(page.locator('[data-slot="first-load"]')).toBeVisible();
  await expect(request).toHaveCount(0);
});

test('input that names no store and no page is turned down with the reason, and the form stays', async ({ page }) => {
  const dialog = await openAddDialog(page);
  await lookUp(dialog, { page: 'not a page at all' });

  const form = dialog.locator('[data-step="unreadable"]');
  await expect(form.getByRole('alert')).toContainText('The page could not be read from that.');
  await expect(form.getByLabel('Facebook page')).toHaveValue('not a page at all');
  await expect(form.getByLabel('Facebook page')).toHaveAttribute('aria-invalid', 'true');
});

test('a page with no live ads cannot be added, and the dialog says so', async ({ page }) => {
  const dialog = await openAddDialog(page);
  await lookUp(dialog, { page: NO_LIVE_PAGE_ID });

  const state = dialog.locator('[data-step="no_live_creatives"]');
  await expect(state.getByRole('heading')).toHaveText('This page runs no ads now');
  await expect(dialog.getByRole('button', { name: 'Add competitor' })).toHaveCount(0);
  expect(await watchlistNames(page)).toEqual([]);
});

test('too few credits for the first load shows what is needed and the balance, and the competitor cannot be added', async ({
  page,
}) => {
  const dialog = await openAddDialog(page);
  // Enough for the lookup itself, and less than the first load.
  await control(page.request, 'balance', { balance: 4 });

  const lookedUp = page.waitForResponse((response) => response.url().endsWith('/api/competitors/preview'));
  await lookUp(dialog, { page: STORE_PAGE_ID, store: STORE_DOMAIN });
  const { preview } = (await (await lookedUp).json()) as CompetitorPreviewResponse;
  expect(preview.balanceWarning).not.toBeNull();

  const review = dialog.locator('[data-step="preview"]');
  const shortfall = review.locator('[data-slot="credit-shortfall"]');
  await expect(shortfall).toContainText(`needs about ${preview.balanceWarning?.firstLoad} credits`);
  await expect(shortfall).toContainText(`the account has ${preview.balanceWarning?.balance} credit`);

  const add = review.getByRole('button', { name: 'Add competitor' });
  await expect(add).toBeDisabled();
  await expect(add).toHaveAccessibleDescription(/The first load needs about/);
});

test('an account with no credits for the lookup shows what the lookup needs and the balance', async ({ page }) => {
  const dialog = await openAddDialog(page);
  await control(page.request, 'balance', { balance: 0 });
  await lookUp(dialog, { page: STORE_PAGE_ID });

  const state = dialog.locator('[data-step="credit_shortfall"]');
  await expect(state.getByRole('heading')).toHaveText('Not enough credits');
  await expect(state.locator('dl')).toContainText(/Needed\s*up to \d+ credits?/);
  await expect(state.locator('dl')).toContainText(/Balance\s*0 credits/);
});
