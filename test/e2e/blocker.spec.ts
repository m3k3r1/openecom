// The pages have to work in a browser with an ad blocker on. A blocker refuses
// requests and hides elements by their names, so this test does both by the
// patterns such lists use, and then reads the watchlist and a timeline.

import { blockLikeAnAdBlocker } from './blocker';
import { createAdmin, expect, expectImagesDrawn, saveKey, test, trackCompetitor } from './fixtures';

test('the stand-in blocker refuses a request and hides an element with an ad-like name', async ({ page }) => {
  const blocker = await blockLikeAnAdBlocker(page);
  await page.goto('/');

  const outcome = await page.evaluate(async () => {
    const element = document.createElement('div');
    element.className = 'sideAdSlot';
    element.textContent = 'hidden by the blocker';
    document.body.append(element);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const request = await fetch('/api/ads/1').then(
      () => 'answered',
      () => 'refused',
    );
    return { display: getComputedStyle(element).display, request };
  });

  expect(outcome).toEqual({ display: 'none', request: 'refused' });
  expect(blocker.refused).toEqual(['/api/ads/1']);
  expect(await blocker.hidden()).toEqual(['sideAdSlot']);
});

test('with an ad blocker on, the watchlist and a timeline still load with their images', async ({ page }) => {
  const blocker = await blockLikeAnAdBlocker(page);

  await page.goto('/');
  const cards = page.locator('[data-slot="competitor-card"]');
  await expect(cards).toHaveCount(3);
  for (const card of await cards.all()) {
    await expect(card.getByRole('heading')).toBeVisible();
    // The count of live ads and the week's changes are read, and the newest ads are drawn.
    await expect(card.locator('dd').first()).toHaveText(/^\d+$/);
    expect(await expectImagesDrawn(card)).toBe(5);
  }

  await page.getByRole('link', { name: 'Tarnfell Outdoor', exact: true }).click();
  const timeline = page.locator('[data-slot="timeline"]');
  const entries = timeline.locator('[data-slot="timeline-entry"]');
  await expect(entries.first()).toBeVisible();
  await timeline.getByRole('button', { name: /Loaded when added/ }).click();
  expect(await entries.count()).toBeGreaterThan(15);
  for (const entry of await entries.all()) await expect(entry).toBeVisible();
  expect(await expectImagesDrawn(timeline)).toBeGreaterThan(15);

  // The other views and the dialog of an ad are drawn as well.
  await page.getByRole('tab', { name: /Live ads/ }).click();
  const grid = page.locator('[data-slot="creative-grid"]');
  await expect(grid.locator('[data-slot="creative-card"]')).toHaveCount(7);
  await grid.getByRole('button', { name: /^View ad/ }).first().click();
  await expect(page.getByRole('dialog').locator('[data-slot="creative-text"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('tab', { name: /Products/ }).click();
  await expect(page.locator('[data-slot="product-table"] tbody tr')).toHaveCount(5);

  // Nothing of the app looked like an ad to the blocker.
  expect(blocker.refused).toEqual([]);
  expect(await blocker.hidden()).toEqual([]);
});

test('with an ad blocker on, the stored images of a tracked competitor and the add dialog still show', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);
  const id = await trackCompetitor(page);
  const blocker = await blockLikeAnAdBlocker(page);

  await page.goto('/');
  const card = page.locator('[data-slot="competitor-card"]');
  await expect(card).toHaveCount(1);
  // These images are the stored copies, served by the app under /api/media.
  expect(await expectImagesDrawn(card)).toBeGreaterThan(0);
  expect(await card.locator('img').first().getAttribute('src')).toMatch(/^\/api\/media\/[0-9a-f]{64}$/);

  await page.getByRole('button', { name: 'Add competitor' }).click();
  await expect(page.getByRole('dialog').getByLabel('Store address')).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto(`/competitors/${id}?view=creatives`);
  const grid = page.locator('[data-slot="creative-grid"]');
  await expect(grid.locator('[data-slot="creative-card"]').first()).toBeVisible();
  expect(await expectImagesDrawn(grid)).toBeGreaterThan(0);

  expect(blocker.refused).toEqual([]);
  expect(await blocker.hidden()).toEqual([]);
});
