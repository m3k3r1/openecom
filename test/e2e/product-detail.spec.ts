// The view of one product, in the browser and against the fake data source:
// a row of the list of products opens it with its ads, its price history and
// what the store's Shopify data says, an ad in it opens the detail of that
// ad, and the address carries the product, so a reload opens it again and
// the back button closes it.

import type { Page } from '@playwright/test';
import { control, createAdmin, expect, expectImagesDrawn, saveKey, test, trackCompetitor } from './fixtures';
import { BASE_URL, STORE_DOMAIN } from './shared';

const PACK = `https://${STORE_DOMAIN}/products/ridge-daypack`;
const PACK_NAME = 'Ridge Daypack 22L';
const SHOPIFY_DATA = "From the store's Shopify data";

const PIXEL = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#5b7a99"/></svg>`;

/**
 * Answers every request to the store's own domain, so nothing is asked of
 * the network: an image of the product with a small image, and its page with
 * a few words.
 */
async function serveStore(page: Page): Promise<void> {
  await page.context().route(/^https:\/\/fixture-trail\.example\//, (route) =>
    new URL(route.request().url()).pathname.startsWith('/cdn/')
      ? route.fulfill({ contentType: 'image/svg+xml', body: PIXEL })
      : route.fulfill({ contentType: 'text/html', body: '<title>The store</title><p>The page of a product.</p>' }),
  );
}

/** What the store says about the pack, at one price. */
function pack(price: string, compareAtPrice?: string) {
  return {
    url: PACK,
    name: PACK_NAME,
    brand: 'Fixture Trail Co',
    type: 'Backpacks',
    description:
      'A 22 litre pack for long days out. It weighs 640 grams and takes a 2 litre bladder. ' +
      'The back panel is foam with an air channel, and the hip belt comes off.',
    tags: ['daypack', 'hiking', '22 litre', 'bladder sleeve', 'rain cover'],
    options: [{ name: 'Colour', values: ['Moss', 'Slate', 'Ember'] }],
    images: [
      `https://${STORE_DOMAIN}/cdn/shop/files/ridge-daypack-moss.jpg`,
      `https://${STORE_DOMAIN}/cdn/shop/files/ridge-daypack-slate.jpg`,
    ],
    variants: [
      { id: '44000000000001', title: 'Moss', sku: 'FT-RDP-MOSS', price, compareAtPrice },
      { id: '44000000000002', title: 'Slate', sku: 'FT-RDP-SLATE', price, compareAtPrice, available: false },
      { id: '44000000000003', title: 'Ember', sku: 'FT-RDP-EMBER', price, compareAtPrice },
    ],
  };
}

/** A signed-in workspace that follows the store, after a first load and a refresh that found the pack cheaper. */
async function followStore(page: Page): Promise<string> {
  await serveStore(page);
  await createAdmin(page);
  await saveKey(page);
  await control(page.request, 'product', pack('89.00'));
  const id = await trackCompetitor(page);
  await control(page.request, 'product', pack('74.00', '89.00'));
  await control(page.request, 'tick', { hoursAhead: 25 });
  return id;
}

const rows = (page: Page) => page.locator('[data-slot="product-table"] tbody tr');
/** The dialog of the product. The detail of an ad opens over it as a dialog of its own. */
const productDialog = (page: Page) => page.locator('[data-slot="dialog-content"][data-product-id]');
const productTitle = (page: Page) => productDialog(page).locator('[data-slot="dialog-title"]');
const region = (page: Page, name: string) => productDialog(page).getByRole('region', { name });

test('a row of the products opens the product with its ads, its price history and its Shopify details', async ({
  page,
}) => {
  const id = await followStore(page);
  await page.goto(`/competitors/${id}?view=products`);
  const row = rows(page).filter({ hasText: PACK_NAME });

  // A click anywhere on the row but its link opens the product.
  await row.getByRole('cell').nth(1).click();

  const dialog = productDialog(page);
  await expect(productTitle(page)).toHaveText(PACK_NAME);
  await expect(dialog).toHaveRole('dialog');
  await expect(page).toHaveURL(new RegExp(`/competitors/${id}\\?view=products&product=[0-9a-f-]{36}$`));

  // The head: its state, its price with the price before, when it was checked, and its page on the store.
  await expect(dialog.locator('[data-slot="dialog-header"] [data-slot="badge"]')).toHaveText('In stock');
  const fact = (label: string) => dialog.locator('dt', { hasText: label }).first().locator('xpath=following-sibling::dd[1]');
  await expect(fact('Price')).toContainText('74.00');
  await expect(fact('Price')).toContainText('was');
  await expect(fact('Price')).toContainText('89.00');
  await expect(fact('Last checked')).not.toHaveText('Never');
  const store = dialog.getByRole('link', { name: 'View on the store' });
  await expect(store).toHaveAttribute('href', PACK);
  await expect(store).toHaveAttribute('target', '_blank');
  await expect(store).toHaveAttribute('rel', 'noreferrer noopener');

  // The two running ads that lead to it, as cards.
  const ads = region(page, 'Ads that lead here');
  await expect(ads).toContainText('2 running ads');
  await expect(ads.locator('[data-slot="creative-card"]')).toHaveCount(2);
  await expect(ads.locator('[data-slot="creative-card"]').getByRole('heading')).toHaveText([
    PACK_NAME,
    'The autumn kit',
  ]);

  // What the two checks found: the price now, and the price of the first load.
  const history = region(page, 'Price history').getByRole('listitem');
  await expect(history).toHaveCount(2);
  await expect(history.nth(0)).toContainText('74.00');
  await expect(history.nth(0)).toContainText('In stock');
  await expect(history.nth(1)).toContainText('89.00');

  // What the store's data says about it.
  const data = region(page, SHOPIFY_DATA);
  const said = (label: string) => data.locator('dt', { hasText: label }).locator('xpath=following-sibling::dd[1]');
  await expect(said('Brand')).toHaveText('Fixture Trail Co');
  await expect(said('Type')).toHaveText('Backpacks');
  await expect(said('Colour')).toHaveText('Moss, Slate, Ember');
  const variants = data.getByRole('table').locator('tbody tr');
  await expect(variants).toHaveCount(3);
  await expect(variants.nth(1)).toContainText('Slate');
  await expect(variants.nth(1)).toContainText('FT-RDP-SLATE');
  await expect(variants.nth(1)).toContainText('Out of stock');
  await expect(data.locator('[data-slot="product-tags"] [data-slot="badge"]')).toHaveText([
    'daypack',
    'hiking',
    '22 litre',
    'bladder sleeve',
    'rain cover',
  ]);
  await expect(data).toContainText('It weighs 640 grams and takes a 2 litre bladder.');
  expect(await expectImagesDrawn(data.locator('[data-slot="product-images"]'))).toBe(2);
  // An image of the store is asked for with no referrer.
  await expect(data.locator('[data-slot="product-images"] img').first()).toHaveAttribute('referrerpolicy', 'no-referrer');
});

test('an ad of a product opens the detail of that ad over the product, and closing it leaves the product open', async ({
  page,
}) => {
  const id = await followStore(page);
  await page.goto(`/competitors/${id}?view=products`);
  await rows(page).filter({ hasText: PACK_NAME }).getByRole('cell').nth(1).click();
  const product = productDialog(page);
  await expect(productTitle(page)).toHaveText(PACK_NAME);
  const view = product
    .locator('[data-slot="creative-card"]')
    .filter({ hasText: 'The autumn kit' })
    .getByRole('button', { name: /^View ad/ });

  await view.click();

  const detail = page.getByRole('dialog').filter({ hasText: 'View in the Ad Library' });
  await expect(detail.getByRole('heading', { name: 'The autumn kit' })).toBeVisible();
  await expect(detail.locator('dt', { hasText: 'Format' }).locator('xpath=following-sibling::dd[1]')).toHaveText('Carousel');

  await page.keyboard.press('Escape');
  await expect(detail).toHaveCount(0);
  await expect(productTitle(page)).toHaveText(PACK_NAME);
  await expect(page).toHaveURL(/product=/);

  // The key is for the detail alone also when it comes right after the detail opened.
  for (let round = 0; round < 3; round++) {
    await view.click();
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    await expect(productTitle(page)).toHaveText(PACK_NAME);
    await expect(page).toHaveURL(/product=/);
  }

  // Its close button closes the detail alone as well.
  await view.click();
  await detail.getByRole('button', { name: 'Close' }).click();
  await expect(detail).toHaveCount(0);
  await expect(productTitle(page)).toHaveText(PACK_NAME);
});

test('the address carries the product: a reload opens it again, the back button closes it, and so does the close button', async ({
  page,
}) => {
  const id = await followStore(page);
  const list = `${BASE_URL}/competitors/${id}?view=products`;
  await page.goto(list);
  await rows(page).filter({ hasText: PACK_NAME }).getByRole('cell').nth(1).click();
  const heading = productTitle(page).filter({ hasText: PACK_NAME });
  await expect(heading).toBeVisible();
  const opened = page.url();
  expect(opened).toContain('&product=');

  await page.reload();
  await expect(heading).toBeVisible();
  await expect(page).toHaveURL(opened);

  await page.goBack();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(list);
  await expect(rows(page).filter({ hasText: PACK_NAME })).toBeVisible();

  // Forward opens it again, since it is a step of the history.
  await page.goForward();
  await expect(heading).toBeVisible();

  // Opened from the list and closed by its button, it leaves no step behind that would open it again.
  await page.goto(list);
  await rows(page).filter({ hasText: PACK_NAME }).getByRole('cell').nth(1).click();
  await expect(heading).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(list);

  // A link to a product that is not there says so, and leads back to the list.
  await page.goto(`${list}&product=${crypto.randomUUID()}`);
  await expect(page.getByRole('dialog').getByRole('heading', { name: 'No such product' })).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Back to the products' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).toHaveURL(list);
});

test('a row opens by the keyboard with a visible focus, and the link in it still leads to the store', async ({ page }) => {
  const id = await followStore(page);
  await page.goto(`/competitors/${id}?view=products`);
  const row = rows(page).filter({ hasText: PACK_NAME });
  const heading = productTitle(page).filter({ hasText: PACK_NAME });

  // The row takes the focus by the Tab key, on the way down from the tabs above the list.
  await page.getByRole('tab', { name: /Products/ }).focus();
  for (let presses = 0; presses < 12 && !(await row.evaluate((element) => element === document.activeElement)); presses++) {
    await page.keyboard.press('Tab');
  }
  await expect(row).toBeFocused();
  // The focus shows as an outline on the row.
  expect(await row.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe('none');
  expect(await row.evaluate((element) => Number.parseFloat(getComputedStyle(element).outlineWidth))).toBeGreaterThan(0);

  await page.keyboard.press('Enter');
  await expect(heading).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Space opens it as well.
  await row.focus();
  await page.keyboard.press('Space');
  await expect(heading).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The name is still the link to the product's page, and following it opens no product here.
  const link = row.getByRole('link', { name: PACK_NAME });
  await expect(link).toHaveAttribute('href', PACK);
  const [storePage] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
  await expect(storePage).toHaveURL(PACK);
  await storePage.close();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page).not.toHaveURL(/product=/);

  // Enter on the link is the link's, and not the row's.
  await link.focus();
  const [again] = await Promise.all([page.context().waitForEvent('page'), page.keyboard.press('Enter')]);
  await again.close();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a product of the sample data opens too, by a click and by its address', async ({ page }) => {
  await page.goto('/competitors/sample-tarnfell?view=products');
  await rows(page).filter({ hasText: 'Drift 2P Tent' }).getByRole('cell').nth(1).click();

  await expect(productTitle(page)).toHaveText('Drift 2P Tent');
  await expect(page).toHaveURL(`${BASE_URL}/competitors/sample-tarnfell?view=products&product=sample-tarnfell-product-drift-2p-tent`);

  // Four running ads lead to the tent, and three of them are versions of one.
  const ads = region(page, 'Ads that lead here');
  await expect(ads).toContainText('4 running ads in 2 groups');
  await expect(ads.locator('[data-slot="creative-card"]')).toHaveCount(2);
  await expect(ads.locator('[data-slot="creative-card"]').filter({ hasText: '$50 off' }).locator('[data-slot="badge"]', { hasText: 'versions' })).toHaveText('4 versions');
  expect(await expectImagesDrawn(ads)).toBe(2);
  // The ad that stopped is behind its count.
  await ads.getByRole('button', { name: '1 stopped ad' }).click();
  await expect(ads.locator('[data-slot="creative-card"]')).toHaveCount(3);

  // The price before the sale and the price since.
  const history = region(page, 'Price history').getByRole('listitem');
  await expect(history).toHaveCount(2);
  await expect(history.nth(0)).toContainText('239.00');
  await expect(history.nth(1)).toContainText('289.00');

  const data = region(page, SHOPIFY_DATA);
  await expect(data.locator('dt', { hasText: 'Brand' }).locator('xpath=following-sibling::dd[1]')).toHaveText('Tarnfell Outdoor');
  await expect(data.locator('dt', { hasText: 'Colour' }).locator('xpath=following-sibling::dd[1]')).toHaveText('Moss, Rust');
  await expect(data.getByRole('table').locator('tbody tr')).toHaveCount(2);
  await expect(data).toContainText('A two-person tent for three seasons');

  // The address alone opens it, for a visitor who was sent the link.
  await page.goto('/');
  await page.goto('/competitors/sample-tarnfell?view=products&product=sample-tarnfell-product-drift-2p-tent');
  await expect(productTitle(page)).toHaveText('Drift 2P Tent');
});

test('a product that could not be read says so in words, in the list and when it is opened', async ({ page }) => {
  // A store that is not on Shopify: no check has read its products.
  await page.goto('/competitors/sample-brassfinch?view=products');
  await expect(rows(page)).toHaveCount(5);
  const states = rows(page).locator('td:nth-child(3)');
  await expect(states.filter({ hasText: 'Not a Shopify product' })).toHaveCount(4);
  await expect(states.filter({ hasText: 'Not checked yet' })).toHaveCount(1);
  await expect(rows(page).locator('td:nth-child(2)').filter({ hasText: 'Not known' })).toHaveCount(5);
  await expect(rows(page).locator('td:nth-child(5)').filter({ hasText: 'Never' })).toHaveCount(5);
  // No cell of the list is a bare dash.
  await expect(rows(page).locator('td').filter({ hasText: /^-$/ })).toHaveCount(0);

  await rows(page).filter({ hasText: 'Not checked yet' }).getByRole('cell').nth(1).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('No check has read this product yet. The next refresh reads it.');
  await expect(region(page, SHOPIFY_DATA)).toContainText('Not known yet.');
  await expect(region(page, 'Price history')).toContainText('No check has read a price yet.');
  await page.keyboard.press('Escape');

  // A product whose last check failed keeps what the check before it read.
  await page.goto('/competitors/sample-pellwick?view=products');
  const oil = rows(page).filter({ hasText: 'Rosehip Night Oil' });
  await expect(oil.locator('td:nth-child(3)')).toHaveText('Last check failed');
  await oil.getByRole('cell').nth(1).click();
  await expect(dialog).toContainText(
    'The last check could not read this product. It is tried again at the next refresh.',
  );
  await expect(dialog.locator('dt', { hasText: 'Price' }).first().locator('xpath=following-sibling::dd[1]')).toContainText('32.00');
  // This store publishes how many it has left, and a rating.
  const data = region(page, SHOPIFY_DATA);
  await expect(data.getByRole('columnheader', { name: 'Quantity' })).toBeVisible();
  await expect(data.locator('dt', { hasText: 'Rating' }).locator('xpath=following-sibling::dd[1]')).toHaveText('4.6 from 97 reviews');
});
