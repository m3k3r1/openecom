// The Discover page in the browser, against the fake data source: a keyword
// search that shows advertisers with their longest-running ads first, adding
// one of them, loading more, and what the page shows when a search cannot run.

import type { Locator, Page } from '@playwright/test';
import type { RawCreativeSpec } from '../fake-vexqo';
import { blockLikeAnAdBlocker } from './blocker';
import { control, createAdmin, expect, expectImagesDrawn, saveKey, test, trackCompetitor } from './fixtures';
import { BASE_URL, STORE_DOMAIN, STORE_PAGE_ID, STORE_PAGE_NAME } from './shared';

const KEYWORD = 'trail bottle';
const DAY_SECONDS = 24 * 60 * 60;
const SEARCH_ADDRESS = '/api/discover/search';

/** A page of the fake that the search results name. The first one is known to the fake with its store. */
const TRAIL = { pageId: STORE_PAGE_ID, pageName: STORE_PAGE_NAME, domain: STORE_DOMAIN };
const KETTLE = { pageId: '700100200411', pageName: 'Fixture Kettle Works', domain: 'fixture-kettle.example' };
const CAMP = { pageId: '700100200522', pageName: 'Fixture Camp Supply', domain: 'fixture-camp.example' };
const LANTERN = { pageId: '700100200633', pageName: 'Fixture Lantern Co', domain: 'fixture-lantern.example' };

type Brand = typeof TRAIL;

/** One ad of a search result, which started `daysRunning` days ago. */
function creative(id: number, brand: Brand, daysRunning: number): RawCreativeSpec {
  return {
    id: String(990000000000 + id),
    pageId: brand.pageId,
    pageName: brand.pageName,
    start: Math.floor(Date.now() / 1000) - daysRunning * DAY_SECONDS,
    title: `${brand.pageName} offer ${id}`,
    text: `What ${brand.pageName} says in offer ${id}.`,
    linkUrl: `https://${brand.domain}/products/item-${id}`,
  };
}

/** Seven ads of three advertisers, in no order. The longest-running one of each is 300, 120 and 45 days old. */
const SEVEN = [
  creative(1, KETTLE, 12),
  creative(2, TRAIL, 45),
  creative(3, CAMP, 300),
  creative(4, KETTLE, 120),
  creative(5, TRAIL, 3),
  creative(6, KETTLE, 60),
  creative(7, CAMP, 30),
];

/**
 * Thirty-four ads, which is one search of thirty and four more: the first
 * thirty are of three advertisers, and the rest are two of an advertiser that
 * is held already and two of a new one.
 */
const THIRTY_FOUR = [
  ...Array.from({ length: 30 }, (_, index) => creative(100 + index, [KETTLE, TRAIL, CAMP][index % 3] as Brand, 200 - index)),
  creative(130, CAMP, 500),
  creative(131, LANTERN, 80),
  creative(132, CAMP, 2),
  creative(133, LANTERN, 400),
];

const PIXEL = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#5b7a99"/></svg>`;

/** Answers the image hosts of the fake's ads with a small image, so nothing is asked of the network. */
async function serveImages(page: Page): Promise<void> {
  await page.route(/^https:\/\/media\.[a-z-]+\.example\//, (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: PIXEL }),
  );
}

/** Counts the search requests the page sends from now on. */
function countSearches(page: Page): { count: number } {
  const seen = { count: 0 };
  page.on('request', (request) => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === SEARCH_ADDRESS) seen.count += 1;
  });
  return seen;
}

/** A signed-in workspace with a key, on the Discover page, with `creatives` as what the keyword finds. */
async function openDiscover(page: Page, creatives: RawCreativeSpec[], options: { repeat?: number } = {}): Promise<void> {
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'search', { query: KEYWORD, creatives, ...options });
  await serveImages(page);
  await page.goto('/discover');
}

async function search(page: Page, keyword = KEYWORD): Promise<void> {
  await page.getByRole('searchbox', { name: 'Keyword' }).fill(keyword);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
}

function groups(page: Page): Locator {
  return page.locator('[data-slot="brand-group"]');
}

function group(page: Page, brand: Brand): Locator {
  return page.locator(`[data-slot="brand-group"][data-page-id="${brand.pageId}"]`);
}

async function libraryIds(scope: Locator): Promise<string[]> {
  return scope
    .locator('[data-slot="discover-creative"]')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-library-id') ?? ''));
}

test('the credit cost is visible before searching, and a search shows advertisers as groups, each with its longest-running ad first', async ({
  page,
}) => {
  const searches = countSearches(page);
  await openDiscover(page, SEVEN);

  // Before the first search: what it does, what it costs, and no request.
  await expect(page.locator('[data-slot="search-cost"]')).toHaveText('3 credits a search');
  await expect(page.getByText('It uses 3 credits of the Vexqo account.')).toBeVisible();
  await expect(groups(page)).toHaveCount(0);
  expect(searches.count).toBe(0);

  await search(page);

  // One group for each advertiser, the one with the longest-running ad first.
  await expect(groups(page).getByRole('heading')).toHaveText([CAMP.pageName, KETTLE.pageName, TRAIL.pageName]);
  await expect(page.locator('[data-slot="results-count"]')).toHaveText(
    `3 advertisers · 7 ads for "${KEYWORD}" in All countries`,
  );
  // The search ran on submit, once, with no second question.
  expect(searches.count).toBe(1);

  // Each group has its own ads, the longest-running first, with how long each has run.
  const kettle = group(page, KETTLE);
  expect(await libraryIds(kettle)).toEqual(['990000000004', '990000000006', '990000000001']);
  await expect(kettle.locator('[data-slot="creative-run"]')).toHaveText([
    'Running 120 days',
    'Running 60 days',
    'Running 12 days',
  ]);
  await expect(kettle.locator('[data-slot="creative-title"]').first()).toHaveText(`${KETTLE.pageName} offer 4`);
  expect(await libraryIds(group(page, CAMP))).toEqual(['990000000003', '990000000007']);
  expect(await libraryIds(group(page, TRAIL))).toEqual(['990000000002', '990000000005']);

  // How many of the ads found are its own, and the store its ads lead to.
  await expect(kettle.locator('[data-slot="brand-share"]')).toHaveText('3 of 7 ads found');
  await expect(kettle.locator('[data-slot="brand-domain"]')).toHaveText(`Its ads lead to ${KETTLE.domain}`);
  await expect(kettle.getByRole('button', { name: 'Add to watchlist' })).toBeEnabled();

  // The images are the data source's own addresses, asked for with no referrer.
  expect(await expectImagesDrawn(kettle)).toBe(3);
  await expect(kettle.locator('img').first()).toHaveAttribute('referrerpolicy', 'no-referrer');
});

test('an image of a search result that does not load is left out, and the ad still shows', async ({ page }) => {
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'search', { query: KEYWORD, creatives: SEVEN });
  await page.route(/^https:\/\/media\.[a-z-]+\.example\//, (route) => route.abort('failed'));
  await page.goto('/discover');
  await search(page);

  const kettle = group(page, KETTLE);
  await expect(kettle.locator('[data-slot="discover-creative"]')).toHaveCount(3);
  await expect(kettle.getByRole('img', { name: 'Image could not be shown' })).toHaveCount(3);
  await expect(kettle.locator('img')).toHaveCount(0);
});

test('an advertiser the workspace already tracks is marked as tracked, with a link to its competitor', async ({
  page,
}) => {
  await openDiscover(page, SEVEN);
  const id = await trackCompetitor(page);
  await search(page);

  const tracked = group(page, TRAIL).getByRole('link', { name: /^Tracked/ });
  await expect(tracked).toHaveText('Tracked');
  await expect(tracked).toHaveAttribute('href', `/competitors/${id}`);
  await expect(group(page, TRAIL).getByRole('button', { name: 'Add to watchlist' })).toHaveCount(0);

  // An advertiser that is not tracked has the action to add it.
  await expect(group(page, KETTLE).getByRole('button', { name: 'Add to watchlist' })).toBeVisible();
  await expect(group(page, KETTLE).getByRole('link', { name: /^Tracked/ })).toHaveCount(0);

  await tracked.click();
  await expect(page).toHaveURL(`${BASE_URL}/competitors/${id}`);
});

test('"Add to watchlist" on a result opens the preview of the add flow for that page, and the advertiser is tracked afterwards', async ({
  page,
}) => {
  const searches = countSearches(page);
  await openDiscover(page, SEVEN);
  await search(page);

  const lookedUp = page.waitForRequest((request) => request.url().endsWith('/api/competitors/preview'));
  await group(page, TRAIL).getByRole('button', { name: 'Add to watchlist' }).click();
  // The lookup is for the page of the result, with nothing typed.
  expect((await lookedUp).postDataJSON()).toMatchObject({ page: TRAIL.pageId });

  // The flow shows what it found for that page, and waits for the user as it does on the watchlist.
  const dialog = page.getByRole('dialog');
  const proposal = dialog.locator('[data-step="proposal"]');
  await expect(proposal.locator('[data-slot="proposed-match"]')).toHaveText(TRAIL.domain);
  await expect(proposal).toContainText(TRAIL.pageName);
  await proposal.getByRole('button', { name: 'Confirm' }).click();

  const review = dialog.locator('[data-step="preview"]');
  await expect(review.locator('[data-slot="estimate"]')).toHaveAttribute('aria-busy', 'false');
  await expect(review).toContainText(TRAIL.pageName);
  await review.getByRole('button', { name: 'Add competitor' }).click();
  await expect(page).toHaveURL(/\/competitors\/[0-9a-f-]{36}$/);
  const id = new URL(page.url()).pathname.split('/').at(-1);

  // Back on the results, the advertiser is marked as tracked, and nothing was searched again.
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Discover' }).click();
  await expect(group(page, TRAIL).getByRole('link', { name: /^Tracked/ })).toHaveAttribute(
    'href',
    `/competitors/${id}`,
  );
  expect(searches.count).toBe(1);
});

test('"Load more" adds further advertisers and further ads without repeating an ad', async ({ page }) => {
  // The second load starts two ads early, so it brings two ads the page holds already.
  await openDiscover(page, THIRTY_FOUR, { repeat: 2 });
  await search(page);

  const count = page.locator('[data-slot="results-count"]');
  await expect(count).toContainText('3 advertisers · 30 ads');
  await expect(groups(page).getByRole('heading')).toHaveText([KETTLE.pageName, TRAIL.pageName, CAMP.pageName]);
  await expect(group(page, CAMP).locator('[data-slot="brand-share"]')).toHaveText('10 of 30 ads found');
  // What a load costs stands next to its button.
  const results = page.locator('[data-slot="discover-results"]');
  await expect(results).toContainText('3 credits for the next ads');

  const loaded = page.waitForResponse((response) => new URL(response.url()).pathname === SEARCH_ADDRESS);
  await results.getByRole('button', { name: 'Load more' }).click();
  const answer = (await (await loaded).json()) as { groups: { creatives: unknown[] }[] };
  // The answer did repeat two ads: it carried six, and four of them are new.
  expect(answer.groups.reduce((sum, one) => sum + one.creatives.length, 0)).toBe(6);

  await expect(count).toContainText('4 advertisers · 34 ads');
  // The new advertiser comes after the ones that were there, which keep their places.
  await expect(groups(page).getByRole('heading')).toHaveText([
    KETTLE.pageName,
    TRAIL.pageName,
    CAMP.pageName,
    LANTERN.pageName,
  ]);
  const ids = await libraryIds(results);
  expect(ids).toHaveLength(34);
  expect(new Set(ids).size).toBe(34);

  // An advertiser that was held got its further ads, and its longest-running one is first now.
  const camp = await libraryIds(group(page, CAMP));
  expect(camp).toHaveLength(12);
  expect(camp[0]).toBe('990000000130');
  expect(camp.at(-1)).toBe('990000000132');
  expect(await libraryIds(group(page, LANTERN))).toEqual(['990000000133', '990000000131']);

  // The search has no more, so there is nothing more to load.
  await expect(results.getByRole('button', { name: 'Load more' })).toHaveCount(0);
  await expect(results).toContainText('These are all the ads the search found.');
});

test('an expired cursor on "Load more" restarts the search and says so', async ({ page }) => {
  await openDiscover(page, THIRTY_FOUR);
  await search(page);
  await expect(page.locator('[data-slot="results-count"]')).toContainText('3 advertisers · 30 ads');
  await expect(page.locator('[data-slot="discover-restarted"]')).toHaveCount(0);

  // The data source no longer keeps the place of this search.
  await control(page.request, 'fail', { failure: 'cursor_expired', on: 'list' });
  await page.getByRole('button', { name: 'Load more' }).click();

  await expect(page.locator('[data-slot="discover-restarted"]')).toContainText('it started again from the top');
  // The list is that of the new search: the first thirty ads once, and not thirty more on top of them.
  const ids = await libraryIds(page.locator('[data-slot="discover-results"]'));
  expect(ids).toHaveLength(30);
  expect(new Set(ids).size).toBe(30);
  await expect(page.locator('[data-slot="results-count"]')).toContainText('3 advertisers · 30 ads');
  await expect(page.getByRole('button', { name: 'Load more' })).toBeVisible();
});

test('an out-of-credits answer shows the reason with what is needed and the balance, and no results', async ({
  page,
}) => {
  await openDiscover(page, SEVEN);
  await control(page.request, 'balance', { balance: 0 });
  await search(page);

  const problem = page.locator('[data-slot="discover-problem"][data-problem="out_of_credits"]');
  await expect(problem).toContainText('Not enough credits for this search');
  await expect(problem.locator('dl')).toContainText(/Needed\s*up to 3 credits/);
  await expect(problem.locator('dl')).toContainText(/Balance\s*0 credits/);
  await expect(problem.getByRole('link', { name: 'Buy credits' })).toHaveAttribute('href', 'https://vexqo.dev');
  await expect(groups(page)).toHaveCount(0);

  // The form stays, so the search can run again once the account has credits.
  await control(page.request, 'balance', { balance: 100 });
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(groups(page)).toHaveCount(3);
  await expect(problem).toHaveCount(0);
});

test('a refused key shows the reason with the way to the settings, and no results', async ({ page }) => {
  await openDiscover(page, SEVEN);
  await control(page.request, 'fail', { failure: 'key_refused', on: 'list' });
  await search(page);

  const problem = page.locator('[data-slot="discover-problem"][data-problem="key"]');
  await expect(problem).toContainText('Vexqo refused the API key');
  await expect(groups(page)).toHaveCount(0);
  await problem.getByRole('link', { name: 'Check the key' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/settings`);
});

test('a search with no result shows the empty message with a hint to try another keyword', async ({ page }) => {
  await openDiscover(page, SEVEN);
  await search(page, 'glass harmonica');

  await expect(page.getByText('No ads found for "glass harmonica"')).toBeVisible();
  await expect(page.getByText('Try another keyword, fewer words, or all countries.')).toBeVisible();
  await expect(groups(page)).toHaveCount(0);
  await expect(page.locator('[data-slot="discover-results"]')).toHaveCount(0);
});

test('in sample mode the search box and its button are disabled, and the notice offers its action', async ({
  page,
}) => {
  const searches = countSearches(page);

  // A visitor with no account.
  await page.goto('/discover');
  const box = page.getByRole('searchbox', { name: 'Keyword' });
  const button = page.getByRole('button', { name: 'Search', exact: true });
  await expect(box).toBeVisible();
  await expect(box).toBeDisabled();
  await expect(button).toBeDisabled();
  await expect(page.locator('[data-slot="alert"][data-state="first_account"]').getByRole('link')).toHaveText([
    'Create the admin account',
  ]);

  // A signed-in workspace with no key reads sample data too.
  await createAdmin(page);
  await page.goto('/discover');
  const notice = page.locator('[data-slot="alert"][data-state="no_key"]');
  await expect(notice).toContainText('You are looking at sample data.');
  await expect(notice.getByRole('link')).toHaveText(['Enter a key']);
  await expect(box).toBeVisible();
  await expect(box).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'Country' })).toBeDisabled();
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription('Enter a Vexqo API key to add competitors.');
  // What a search does and costs still shows.
  await expect(page.locator('[data-slot="search-cost"]')).toHaveText('3 credits a search');
  expect(searches.count).toBe(0);

  await notice.getByRole('link', { name: 'Enter a key' }).click();
  await expect(page).toHaveURL(`${BASE_URL}/settings`);
});

test('once refreshes are stopped for lack of credits, the search is disabled and the notice offers to buy credits', async ({
  page,
}) => {
  await openDiscover(page, SEVEN);
  await trackCompetitor(page);
  await control(page.request, 'balance', { balance: 0 });
  await control(page.request, 'tick', { hoursAhead: 25 });

  await page.goto('/discover');
  const notice = page.locator('[data-slot="alert"][data-state="out_of_credits"]');
  await expect(notice.getByRole('link', { name: 'Buy credits' })).toBeVisible();
  await expect(page.getByRole('searchbox', { name: 'Keyword' })).toBeDisabled();
  const button = page.getByRole('button', { name: 'Search', exact: true });
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(
    'The Vexqo account is out of credits. Buy credits to add competitors.',
  );
});

test('going to the watchlist and back shows the results with no new search request', async ({ page }) => {
  const searches = countSearches(page);
  await openDiscover(page, SEVEN);
  await search(page);
  await expect(groups(page)).toHaveCount(3);
  expect(searches.count).toBe(1);

  const navigation = page.getByRole('navigation', { name: 'Main navigation' });
  await navigation.getByRole('link', { name: 'Watchlist' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Watchlist' })).toBeVisible();
  await expect(groups(page)).toHaveCount(0);

  await navigation.getByRole('link', { name: 'Discover' }).click();
  await expect(groups(page).getByRole('heading')).toHaveText([CAMP.pageName, KETTLE.pageName, TRAIL.pageName]);
  // The form holds the search the results belong to.
  await expect(page.getByRole('searchbox', { name: 'Keyword' })).toHaveValue(KEYWORD);
  expect(searches.count).toBe(1);
});

test('with an ad blocker on, the Discover page still shows its groups with their images', async ({ page }) => {
  await openDiscover(page, SEVEN);
  const blocker = await blockLikeAnAdBlocker(page);
  await page.goto('/discover');
  await search(page);

  await expect(groups(page)).toHaveCount(3);
  for (const one of await groups(page).all()) {
    await expect(one.getByRole('heading')).toBeVisible();
    await expect(one.locator('[data-slot="discover-creative"]').first()).toBeVisible();
    await expect(one.getByRole('button', { name: 'Add to watchlist' })).toBeVisible();
  }
  expect(await expectImagesDrawn(page.locator('[data-slot="discover-results"]'))).toBe(7);

  // The add flow opens from a result as well.
  await group(page, TRAIL).getByRole('button', { name: 'Add to watchlist' }).click();
  await expect(page.getByRole('dialog').locator('[data-step="proposal"]')).toBeVisible();

  // Nothing of the page looked like an ad to the blocker.
  expect(blocker.refused).toEqual([]);
  expect(await blocker.hidden()).toEqual([]);
});
