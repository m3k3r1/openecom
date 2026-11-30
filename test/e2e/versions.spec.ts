// The versions of one ad, in the browser and against the fake data source.
// Meta's library counts some ads as versions of one ad, and gives each a
// record of its own. The ads tab shows one card for such a group, the detail
// of an ad lists the versions and switches between them, and the timeline
// shows the versions that started on one day as one entry.

import type { Page } from '@playwright/test';
import { control, createAdmin, expect, expectImagesDrawn, saveKey, test, trackCompetitor } from './fixtures';

const PAGE_ID = '700100200950';
const PAGE_NAME = 'Hollowbrook Home';
const STORE = 'hollowbrook-home.example';

// Noon in UTC, so a start is on the same day in the time zone of any browser.
const NOON = Date.UTC(2026, 9, 20, 12) / 1000;
const DAY = 24 * 60 * 60;

const THROW = { text: 'Stonewashed linen for the sofa and the bed.', linkUrl: `https://${STORE}/collections/throws` };
const [FIRST, SECOND, THIRD] = ['900800700901', '900800700902', '900800700903'] as const;

/** A signed-in workspace that follows a page with five running ads, three of them versions of one ad. */
async function followPage(page: Page): Promise<string> {
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'page', {
    pageId: PAGE_ID,
    live: [
      // The second and the third started a day after the first. One of them reports no count.
      { ...THROW, id: THIRD, pageName: PAGE_NAME, title: 'Linen throw, sand', groupId: '1012000000901', start: NOON + DAY, versions: 3, format: 'VIDEO' },
      { ...THROW, id: FIRST, pageName: PAGE_NAME, title: 'Linen throw, oat', groupId: '1012000000901', start: NOON, versions: 3 },
      { ...THROW, id: SECOND, pageName: PAGE_NAME, title: 'Linen throw, clay', groupId: '1012000000901', start: NOON + DAY, versions: null },
      // An ad alone in its group, of which the library reports six versions, and one with no group.
      { id: '900800700904', pageName: PAGE_NAME, title: 'Bed linen', text: 'In six new colours.', groupId: '1012000000902', start: NOON + 2 * DAY, versions: 6 },
      { id: '900800700905', pageName: PAGE_NAME, title: 'Cushions', text: 'Feather filled.', groupId: null, start: NOON + 3 * DAY },
    ],
    stopped: [],
  });
  return trackCompetitor(page, { pageId: PAGE_ID, pageName: PAGE_NAME, store: STORE });
}

const cards = (page: Page) => page.locator('[data-slot="creative-card"]');
const versionBadge = (card: ReturnType<typeof cards>) => card.locator('[data-slot="badge"]', { hasText: /version/ });

test('the ads tab shows one card for a group of three versions, and says how many ads and groups there are', async ({
  page,
}) => {
  const id = await followPage(page);
  await page.goto(`/competitors/${id}?view=creatives`);

  // Five ads on three cards, the group that started last first.
  await expect(cards(page).getByRole('heading')).toHaveText(['Cushions', 'Bed linen', 'Linen throw, oat']);
  await expect(page.locator('[data-slot="creative-count"]')).toHaveText('5 ads in 3 groups');
  // The count on the tab stays the number of ads.
  await expect(page.getByRole('tab', { name: /Live ads/ })).toHaveText(/Live ads\s*5/);

  // The card of the group is the version that started first, and says how many versions there are.
  const group = cards(page).filter({ hasText: 'Linen throw, oat' });
  await expect(versionBadge(group)).toHaveText('3 versions');
  // An ad that is alone says what the library reports, and one with no group says nothing.
  await expect(versionBadge(cards(page).filter({ hasText: 'Bed linen' }))).toHaveText('6 versions');
  await expect(versionBadge(cards(page).filter({ hasText: 'Cushions' }))).toHaveCount(0);
  expect(await expectImagesDrawn(page.locator('[data-slot="creative-grid"]'))).toBe(3);
});

test('the detail of an ad lists its versions and switches between them without closing', async ({ page }) => {
  const id = await followPage(page);
  await page.goto(`/competitors/${id}?view=creatives`);
  await cards(page).filter({ hasText: 'Linen throw, oat' }).getByRole('button', { name: /^View ad/ }).click();

  const dialog = page.getByRole('dialog');
  const versions = dialog.getByRole('region', { name: 'Versions' });
  const rows = versions.getByRole('button');
  const libraryId = dialog.locator('dt', { hasText: 'Ad Library ID' }).locator('xpath=following-sibling::dd[1]');
  await expect(dialog.getByRole('heading', { name: 'Linen throw, oat' })).toBeVisible();

  // The three versions in the order they started, the lower id first of two that started together.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText(FIRST);
  await expect(rows.nth(1)).toContainText(SECOND);
  await expect(rows.nth(2)).toContainText(THIRD);
  await expect(rows.nth(0)).toContainText('Image');
  await expect(rows.nth(0)).toContainText('Started Oct 20, 2026');
  await expect(rows.nth(0)).toContainText('Live');
  await expect(rows.nth(2)).toContainText('Video');
  await expect(rows.nth(2)).toContainText('Started Oct 21, 2026');
  expect(await expectImagesDrawn(versions)).toBe(3);
  // The one that is shown is marked.
  await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');
  await expect(rows.nth(0)).toContainText('Shown above');
  // Three are stored and three are reported.
  await expect(versions).not.toContainText('not stored here');

  await rows.nth(2).click();

  await expect(dialog.getByRole('heading', { name: 'Linen throw, sand' })).toBeVisible();
  await expect(libraryId).toContainText(THIRD);
  await expect(rows.nth(2)).toHaveAttribute('aria-current', 'true');
  await expect(rows.nth(0)).not.toHaveAttribute('aria-current', 'true');
  await expect(rows).toHaveCount(3);

  // By the keyboard as well.
  await rows.nth(1).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('heading', { name: 'Linen throw, clay' })).toBeVisible();
  await expect(libraryId).toContainText(SECOND);

  // An ad that is alone in its group, with more versions reported, says so and lists nothing.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await cards(page).filter({ hasText: 'Bed linen' }).getByRole('button', { name: /^View ad/ }).click();
  await expect(versions).toContainText('The Ad Library reports 6 versions of this ad. Only this one is stored here.');
  await expect(versions.getByRole('button')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // An ad with no group has no such section.
  await cards(page).filter({ hasText: 'Cushions' }).getByRole('button', { name: /^View ad/ }).click();
  await expect(dialog.getByRole('heading', { name: 'Cushions' })).toBeVisible();
  await expect(versions).toHaveCount(0);
});

test('the timeline shows the versions of an ad that started on one day as one entry with their count', async ({ page }) => {
  const id = await followPage(page);
  await page.goto(`/competitors/${id}`);
  const timeline = page.locator('[data-slot="timeline"]');
  await timeline.getByRole('button', { name: /Loaded when added/ }).click();

  // Five ads started on four days. Two versions started on one of them, and they are one entry.
  const entries = timeline.locator('[data-slot="timeline-entry"]');
  await expect(entries).toHaveCount(4);
  const merged = entries.filter({ hasText: 'Ad started, 2 versions' });
  await expect(merged).toHaveCount(1);
  // It shows the version with the lower id of the two.
  await expect(merged).toContainText('Linen throw, clay');
  await expect(merged.getByRole('button', { name: /^View ad/ })).toHaveCount(1);
  // The version that started the day before is an entry of its own, with no count.
  await expect(entries.filter({ hasText: 'Linen throw, oat' })).toContainText(/Ad started(?!,)/);

  // The entry opens the detail of that ad, with all three versions.
  await merged.getByRole('button', { name: /^View ad/ }).click();
  const versions = page.getByRole('dialog').getByRole('region', { name: 'Versions' });
  await expect(versions.getByRole('button')).toHaveCount(3);
  await expect(versions.getByRole('button').nth(1)).toHaveAttribute('aria-current', 'true');
});

test('the sample data shows a group of versions too, with what the library reports beyond the stored ones', async ({ page }) => {
  await page.goto('/competitors/sample-tarnfell?view=creatives');

  await expect(page.locator('[data-slot="creative-count"]')).toHaveText('9 ads in 7 groups');
  await expect(cards(page)).toHaveCount(7);
  const sale = cards(page).filter({ hasText: 'Drift 2P Tent, $50 off' });
  await expect(sale).toHaveCount(1);
  await expect(versionBadge(sale)).toHaveText('4 versions');

  await sale.getByRole('button', { name: /^View ad/ }).click();
  const versions = page.getByRole('dialog').getByRole('region', { name: 'Versions' });
  await expect(versions.getByRole('button')).toHaveCount(3);
  await expect(versions).toContainText('The Ad Library reports 1 more version that is not stored here.');
  expect(await expectImagesDrawn(versions)).toBe(3);
});
