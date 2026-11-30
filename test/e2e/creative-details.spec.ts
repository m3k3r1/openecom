// What the app shows beyond the words and files of an ad, in the browser and
// against the fake data source: how many versions an ad has, its format and
// its place in the Ad Library, what the library says about the page behind
// the ads, and the products of a store whose ads lead to its internal
// Shopify address.

import { control, createAdmin, expect, saveKey, test, trackCompetitor } from './fixtures';
import { STORE_PAGE_ID, STORE_PAGE_NAME } from './shared';

// A store whose ads lead to its internal Shopify address and not to its own domain.
const LOOM_PAGE_ID = '700100200999';
const LOOM_PAGE_NAME = 'Loomfield Home';
const LOOM_STORE = 'www.loomfield-home.example';
const LOOM_THROW = 'https://loomfield-home-example.myshopify.com/products/linen-throw';

test('the detail of an ad shows how many versions it has, its format and a link to the Ad Library', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);
  const id = await trackCompetitor(page);

  await page.goto(`/competitors/${id}?view=creatives`);
  const cards = page.locator('[data-slot="creative-card"]');
  await expect(cards).toHaveCount(5);

  // An ad with several versions says so on its card. An ad with one says nothing.
  const carousel = cards.filter({ hasText: 'The autumn kit' });
  await expect(carousel.locator('[data-slot="badge"]', { hasText: '3 versions' })).toBeVisible();
  await expect(cards.locator('[data-slot="badge"]', { hasText: /version/ })).toHaveText(['3 versions', '6 versions']);

  await carousel.getByRole('button', { name: /^View ad/ }).click();
  const detail = page.getByRole('dialog');
  const fact = (label: string) => detail.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  await expect(fact('Versions')).toHaveText('3');
  await expect(fact('Format')).toHaveText('Carousel');

  const link = detail.getByRole('link', { name: 'View in the Ad Library' });
  await expect(link).toHaveAttribute('href', 'https://www.facebook.com/ads/library/?id=900800700603');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);

  // A catalog ad is named in plain words.
  await cards.filter({ hasText: '6 versions' }).getByRole('button', { name: /^View ad/ }).click();
  await expect(fact('Versions')).toHaveText('6');
  await expect(fact('Format')).toHaveText('Catalog');
});

test('the page of a competitor shows what the Ad Library says about the advertiser', async ({ page }) => {
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'page-info', {
    pageId: STORE_PAGE_ID,
    pageName: STORE_PAGE_NAME,
    likes: 3_480_000,
    verification: 'BLUE_VERIFIED',
    category: 'Outdoor equipment store',
    instagram: { username: 'fixture_trail_example', followers: 1_760_000, verified: true },
    owner: 'Fixture Trail Holdings Example',
    about: 'Packs, bottles and caps for long days out.',
    // Noon in UTC, so it is the same day in the time zone of any browser.
    createdAt: 1394625600,
    managedFrom: [
      { country: 'United States', people: 12 },
      { country: 'Canada', people: 3 },
    ],
  });
  const id = await trackCompetitor(page);

  await page.goto(`/competitors/${id}`);
  const block = page.getByRole('region', { name: 'Advertiser' });
  await expect(block.getByRole('heading', { name: 'Advertiser' })).toBeVisible();
  const value = (label: string) => block.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');

  await expect(value('Page likes')).toHaveText('3.5M');
  await expect(value('Instagram')).toContainText('@fixture_trail_example');
  await expect(value('Instagram')).toContainText('1.8M followers');
  await expect(value('Category')).toHaveText('Outdoor equipment store');
  await expect(value('Confirmed owner')).toHaveText('Fixture Trail Holdings Example');
  await expect(value('Created')).toHaveText('Mar 12, 2014');
  await expect(value('Managed from')).toHaveText('United States (12), Canada (3)');
  await expect(block.locator('[data-slot="badge"]', { hasText: 'Verified page' })).toBeVisible();
  await expect(block).toContainText('Packs, bottles and caps for long days out.');

  // The one link of the block is the Instagram profile.
  await expect(block.getByRole('link')).toHaveCount(1);
  await expect(block.getByRole('link', { name: '@fixture_trail_example' })).toHaveAttribute(
    'href',
    'https://www.instagram.com/fixture_trail_example/',
  );

  // The block stays above every view of the page.
  await page.getByRole('tab', { name: /Products/ }).click();
  await expect(block).toBeVisible();
});

test('a competitor whose ads lead to its internal Shopify address shows the product with its price after a refresh', async ({
  page,
}) => {
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'page', {
    pageId: LOOM_PAGE_ID,
    live: [
      {
        id: '900800700801',
        pageName: LOOM_PAGE_NAME,
        title: 'Linen Throw',
        text: 'Stonewashed linen, woven for the sofa and the bed.',
        linkUrl: `${LOOM_THROW}?variant=44000000000801&utm_source=facebook`,
        format: 'DPA',
        versions: 4,
      },
      {
        id: '900800700802',
        pageName: LOOM_PAGE_NAME,
        title: 'New for autumn',
        text: 'Throws, cushions and bed linen in six new colours.',
        linkUrl: `https://${LOOM_STORE}/collections/autumn`,
      },
    ],
    stopped: [],
  });
  await control(page.request, 'product', {
    url: LOOM_THROW,
    name: 'Linen Throw',
    variants: [{ id: '44000000000801', price: '89.00' }],
  });
  const id = await trackCompetitor(page, { pageId: LOOM_PAGE_ID, pageName: LOOM_PAGE_NAME, store: LOOM_STORE });

  await page.goto(`/competitors/${id}?view=products`);
  const rows = page.locator('[data-slot="product-table"] tbody tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole('link', { name: 'Linen Throw' })).toHaveAttribute('href', LOOM_THROW);
  await expect(rows.first()).toContainText('89.00');
  await expect(rows.first()).toContainText('In stock');

  // The store lowers the price, and the next refresh finds it.
  await control(page.request, 'product', {
    url: LOOM_THROW,
    name: 'Linen Throw',
    variants: [{ id: '44000000000801', price: '74.00', compareAtPrice: '89.00' }],
  });
  await control(page.request, 'tick', { hoursAhead: 25 });
  await page.reload();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('74.00');
  await expect(rows.first()).toContainText('was');

  // The ad itself shows the product it leads to, and the change is on the timeline.
  await page.getByRole('tab', { name: /Live ads/ }).click();
  const product = page
    .locator('[data-slot="creative-card"]')
    .filter({ hasText: 'Linen Throw' })
    .locator('[data-slot="product-line"]');
  await expect(product).toContainText('Linen Throw');
  await expect(product).toContainText('74.00');
  await page.getByRole('tab', { name: 'Timeline' }).click();
  await expect(page.locator('[data-entry-type="price_changed"]')).toContainText('Linen Throw');
});
