// The pages have to work in a browser with an ad blocker on. A blocker refuses
// requests and hides elements by their names, so this test does both by the
// patterns such lists use, and then reads the watchlist and a timeline.

import type { Locator, Page } from '@playwright/test';
import { createAdmin, expect, saveKey, test, trackCompetitor } from './fixtures';

// The word parts a blocker's rules look for in an address, an id or a class name.
const BLOCKED_PARTS = [
  'ad',
  'ads',
  'advert',
  'adverts',
  'advertiser',
  'advertising',
  'advertisement',
  'banner',
  'banners',
  'sponsor',
  'sponsors',
  'sponsored',
  'promo',
  'promos',
];

/** Whether a name has one of the parts, split at every separator and at each capital in camel case. */
function hasBlockedPart(name: string, parts: string[] = BLOCKED_PARTS): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .split(/[^A-Za-z0-9]+/)
    .some((part) => parts.includes(part.toLowerCase()));
}

interface Blocker {
  /** The addresses of the requests that were refused. */
  refused: string[];
  /** The ids and class names of the elements that were hidden. */
  hidden(): Promise<string[]>;
}

/** Switches the stand-in blocker on for the page, before any of the app's code runs. */
async function blockLikeAnAdBlocker(page: Page): Promise<Blocker> {
  const refused: string[] = [];
  await page.route('**/*', async (route) => {
    const address = new URL(route.request().url());
    if (hasBlockedPart(address.pathname)) {
      refused.push(address.pathname);
      await route.abort('blockedbyclient');
    } else {
      await route.continue();
    }
  });

  await page.addInitScript(
    ({ parts, splitSource }) => {
      const split = new Function(`return ${splitSource}`)() as (name: string, parts: string[]) => boolean;
      const hidden: string[] = [];
      Object.defineProperty(window, 'hiddenByBlocker', { value: hidden });
      const check = (element: Element) => {
        const names = [element.id, ...Array.from(element.classList)].filter((name) => name !== '');
        const hit = names.find((name) => split(name, parts));
        if (hit === undefined || !(element instanceof HTMLElement || element instanceof SVGElement)) return;
        element.style.setProperty('display', 'none', 'important');
        hidden.push(hit);
      };
      const checkTree = (node: Node) => {
        if (!(node instanceof Element)) return;
        check(node);
        for (const child of node.querySelectorAll('*')) check(child);
      };
      new MutationObserver((changes) => {
        for (const change of changes) {
          if (change.type === 'attributes') checkTree(change.target);
          for (const added of change.addedNodes) checkTree(added);
        }
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });
    },
    { parts: BLOCKED_PARTS, splitSource: hasBlockedPart.toString() },
  );

  return {
    refused,
    hidden: () => page.evaluate(() => (window as unknown as { hiddenByBlocker: string[] }).hiddenByBlocker),
  };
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
