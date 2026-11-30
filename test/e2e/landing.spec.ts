// The landing page under landing/ is a static page that also works when it is
// opened straight from the disk, so these tests open it by its file address.
// `?set=sample` makes it use the default data set even where the real set
// (landing/real/, which is not committed) is present.

import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { blockLikeAnAdBlocker } from './blocker';
import { control, expect, test } from './fixtures';
import { BASE_URL } from './shared';

const LANDING = pathToFileURL(new URL('../../landing/index.html', import.meta.url).pathname).href;
const SAMPLE = `${LANDING}?set=sample`;

/** Collects the page errors and console errors of a page from now on. */
function problemsOf(page: Page): string[] {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  return problems;
}

async function openSample(page: Page) {
  await page.goto(SAMPLE);
  await expect(page.locator('html')).toHaveAttribute('data-ready', 'true');
}

test('the landing page uses real stores by default', async ({ page }) => {
  const problems = problemsOf(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto(LANDING);
  await expect(page.locator('html')).toHaveAttribute('data-set', 'real');
  await expect(page.locator('#sketch-stores button')).toHaveCount(4);
  await expect(page.locator('#sketch-name')).toHaveText('The Oodie');
  await expect(page.locator('#data-note')).toContainText('Real stores');
  expect(problems).toEqual([]);
});

test('the landing page can use the invented sample without errors', async ({ page }) => {
  const problems = problemsOf(page);
  await openSample(page);

  await expect(page.locator('html')).toHaveAttribute('data-set', 'sample');
  await expect(page.locator('#data-note')).toHaveText('Sample data: the stores are invented');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText("Your competitors' ads, next to their products");
  // The sidebar lists the three invented stores with their live ad counts.
  const stores = page.getByRole('group', { name: 'Stores on the watchlist' }).getByRole('button');
  await expect(stores).toHaveCount(3);
  await expect(stores.first()).toHaveAccessibleName('Tarnfell Outdoor, 9 live ads');
  await expect(page.locator('#sketch-panel .tl-entry').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('hosted pricing loads from the app and stays usable on a narrow screen', async ({ page }) => {
  await control(page.request, 'reset', { hostedBilling: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const problems = problemsOf(page);
  await page.goto('/e2e/site/index.html?set=sample');
  const plans = page.locator('#hosted-plans');
  await expect(plans.getByRole('heading')).toHaveText(['Starter', 'Growth']);
  await expect(plans.locator('.plan-price')).toHaveText(['$10.00 / month', '$30.00 / month']);
  await expect(plans).toContainText('$36.00 of usage included each month.');
  await expect(page.getByRole('link', { name: 'Use hosted', exact: true })).toHaveAttribute('href', `${BASE_URL}/sign-in`);
  await page.getByRole('link', { name: 'Hosted', exact: true }).click();

  const cards = await plans.locator('.plan-card').evaluateAll((elements) => elements.map((el) => {
    const rect = el.getBoundingClientRect();
    return { x: rect.x, y: rect.y, right: rect.right, bottom: rect.bottom, width: rect.width };
  }));
  const [first, second] = cards;
  if (!first || !second) throw new Error('Expected two hosted plan cards');
  expect(first.x).toBeGreaterThanOrEqual(0);
  expect(first.width).toBeGreaterThan(250);
  expect(first.right).toBeLessThanOrEqual(390);
  expect(second.y).toBeGreaterThan(first.bottom);
  expect(problems).toEqual([]);
  await plans.getByRole('link', { name: 'Get started' }).first().click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-up`);
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toBeVisible();
});

test('Use hosted opens login even before paid plans are enabled', async ({ page }) => {
  await control(page.request, 'reset', { mode: 'hosted' });
  await page.goto('/e2e/site/index.html?set=sample');
  await expect(page.locator('#hosted-status')).toContainText('Paid plans are being prepared');
  await page.getByRole('link', { name: 'Use hosted', exact: true }).click();
  await expect(page).toHaveURL(`${BASE_URL}/sign-in`);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
});

test('a click on a store changes the main area, and a click on a tab changes its content', async ({ page }) => {
  await openSample(page);
  const name = page.locator('#sketch-name');
  const panel = page.locator('#sketch-panel');

  await page.getByRole('button', { name: /^Pellwick Skin/ }).click();
  await expect(name).toHaveText('Pellwick Skin');
  await expect(page.locator('#sketch-verified')).toBeVisible();
  await expect(page.getByRole('tab', { name: /Timeline/ })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('tab', { name: /Products/ }).click();
  await expect(page.getByRole('tab', { name: /Products/ })).toHaveAttribute('aria-selected', 'true');
  await expect(panel.locator('.pr-row')).toHaveCount(4);
  await expect(panel.locator('.pr-row').filter({ hasText: 'The Starter Trio' })).toContainText('£49, listed at £62');
  await expect(panel.locator('.pr-row').filter({ hasText: 'The Starter Trio' })).toContainText('Sold out');

  // A product opens with the ads that lead to it, and an ad of it opens in turn.
  await panel.locator('.pr-row').filter({ hasText: 'The Starter Trio' }).click();
  const sheet = page.getByRole('dialog', { name: 'Product details' });
  await expect(sheet).toContainText('Ads that lead here');
  await sheet.locator('.sh-link').filter({ hasText: 'The Starter Trio' }).click();
  await expect(page.getByRole('dialog', { name: 'Ad details' })).toContainText('3 versions');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sketch-sheet')).toBeHidden();

  await page.getByRole('tab', { name: /Live ads/ }).click();
  await expect(panel.locator('.cr-card').first()).toBeVisible();
  await expect(panel.locator('.pr-row')).toHaveCount(0);
});

test('the sketch plays by itself until the visitor clicks inside it', async ({ page }) => {
  await openSample(page);
  const sketch = page.locator('#sketch');
  await expect(sketch).toHaveAttribute('data-playing', 'true');

  await page.getByRole('tab', { name: /Products/ }).click();
  await expect(sketch).toHaveAttribute('data-playing', 'false');

  // Nothing moves on its own after the click: the store and the view stay as the visitor left them.
  await page.mouse.move(0, 0);
  await page.waitForTimeout(6000);
  await expect(page.locator('#sketch-name')).toHaveText('Tarnfell Outdoor');
  await expect(page.getByRole('tab', { name: /Products/ })).toHaveAttribute('aria-selected', 'true');
  await expect(sketch).toHaveAttribute('data-playing', 'false');
});

test('with reduced motion nothing plays and the demos show their final state', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openSample(page);

  await expect(page.locator('#sketch')).toHaveAttribute('data-playing', 'false');
  await expect(page.locator('#sketch-play')).toBeHidden();
  await page.locator('#features').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);

  const bento = page.locator('#bento');
  await expect(bento.locator('.is-waiting')).toHaveCount(0);
  await expect(bento.locator('[data-demo="search"] [data-part="query"]')).toHaveText('free shipping');
  await expect(bento.locator('[data-demo="estimate"] .m-sum.total')).toContainText('36 credits');
  await expect(bento.locator('[data-demo="versions"] [data-part="count"]')).toHaveText('4 versions');
  await expect(bento.locator('[data-demo="join"]')).toContainText('$239, listed at $289');
  await expect(bento.locator('[data-demo="digest"] .m-digest-line').first()).toBeVisible();
});

test('with an ad blocker on, no element of the landing page is hidden', async ({ page }) => {
  const blocker = await blockLikeAnAdBlocker(page);
  await openSample(page);

  // Every view of the sketch, a detail, and the demos once they have played.
  for (const tab of [/Live ads/, /Products/, /Timeline/]) await page.getByRole('tab', { name: tab }).click();
  await page.locator('#sketch-panel .tl-entry').first().click();
  await expect(page.getByRole('dialog', { name: 'Ad details' })).toBeVisible();
  await page.locator('#features').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await page.locator('#get').scrollIntoViewIfNeeded();

  expect(blocker.refused).toEqual([]);
  expect(await blocker.hidden()).toEqual([]);
  await expect(page.locator('.sketch')).toBeVisible();
  await expect(page.locator('.tile')).toHaveCount(8);
  for (const tile of await page.locator('.tile').all()) await expect(tile).toBeVisible();
});
