import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreativeSummary, PriceObservation, ProductDetail, ProductDetails } from '../../shared/types';
import { productQuery } from '../lib/queries';
import { ProductDetailDialog, pricePeriods } from './product-detail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

// Noon in local time, so a day is the same day in every time zone the test runs in.
const day = (dayOfMonth: number) => new Date(2026, 10, dayOfMonth, 12).getTime();
const NOW = day(28);
const PACK = 'https://north-peak.example/products/pack';

function creative(id: string, overrides: Partial<CreativeSummary> = {}): CreativeSummary {
  return {
    id,
    libraryId: `9008007${id.replace(/\D/g, '').padStart(5, '0')}`,
    state: 'live',
    startedAt: day(20),
    stoppedAt: null,
    stoppedSource: null,
    firstSeenAt: day(20),
    lastSeenAt: day(27),
    text: `Text of ${id}`,
    title: `Title of ${id}`,
    description: null,
    callToAction: 'Shop now',
    platforms: ['FACEBOOK'],
    versionCount: 1,
    versionGroupId: null,
    format: 'IMAGE',
    reachedCountries: [],
    isBaseline: false,
    media: [],
    links: [],
    ...overrides,
  };
}

function seen(dayOfMonth: number, overrides: Partial<PriceObservation> = {}): PriceObservation {
  return {
    observedAt: day(dayOfMonth),
    currency: 'USD',
    lowestPrice: '48.00',
    highestPrice: '48.00',
    compareAtPrice: null,
    available: true,
    state: 'available',
    ...overrides,
  };
}

function details(overrides: Partial<ProductDetails> = {}): ProductDetails {
  return {
    description: 'A 30 litre pack for a weekend away.',
    tags: ['pack', 'weekend'],
    options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
    variants: [
      {
        id: '44000000000901',
        title: 'Fern',
        sku: 'NP-HP30-FERN',
        price: '48.00',
        compareAtPrice: '75.00',
        available: true,
        inventoryQuantity: null,
      },
      {
        id: '44000000000902',
        title: 'Ink',
        sku: 'NP-HP30-INK',
        price: '52.00',
        compareAtPrice: null,
        available: false,
        inventoryQuantity: null,
      },
    ],
    images: ['https://north-peak.example/cdn/pack-fern.jpg', 'https://north-peak.example/cdn/pack-ink.jpg'],
    rating: null,
    reviewCount: null,
    ...overrides,
  };
}

function product(overrides: Partial<ProductDetail> = {}): ProductDetail {
  return {
    id: 'product-pack',
    url: PACK,
    name: 'Harbour Pack 30L',
    currency: 'USD',
    lowestPrice: '48.00',
    highestPrice: '52.00',
    compareAtPrice: '75.00',
    available: true,
    state: 'available',
    lastObservedAt: day(27),
    liveCreatives: 0,
    brand: 'North Peak Supply',
    productType: 'Packs',
    variantCount: 2,
    lastCheckedAt: day(27),
    details: details(),
    priceHistory: [seen(27), seen(26), seen(25, { lowestPrice: '60.00', highestPrice: '64.00' })],
    priceHistoryTotal: 3,
    linkedCreatives: { live: [], liveTotal: 0, stopped: [], stoppedTotal: 0 },
    ...overrides,
  };
}

/** Opens the product with the answer of the server already there, so nothing is asked. */
function open(overrides: Partial<ProductDetail> = {}): HTMLElement {
  const shown = product(overrides);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } } });
  client.setQueryData(productQuery('rival', shown.id).queryKey, { product: shown });
  vi.stubGlobal('fetch', async (input: string) => {
    throw new Error(`The test asked the server for ${String(input)}`);
  });
  render(
    <QueryClientProvider client={client}>
      <ProductDetailDialog competitorId="rival" productId={shown.id} now={NOW} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return screen.getByRole('dialog');
}

const section = (dialog: HTMLElement, name: string) => within(dialog).getByRole('region', { name });

/** The text of an element, with the space a price has between its currency and its amount as a plain space. */
function textOf(element: Element | null | undefined): string {
  return (element?.textContent ?? '').replace(/\u00a0/g, ' ');
}

/** The value next to a label in a list of facts of the dialog, or null when there is no such label. */
function fact(scope: HTMLElement, label: string): string | null {
  const term = within(scope)
    .queryAllByRole('term')
    .find((one) => one.textContent === label);
  return term?.nextElementSibling ? textOf(term.nextElementSibling) : null;
}

/** The cells of every row of the table of variants, the header first. */
function variantRows(scope: HTMLElement): string[][] {
  return within(within(scope).getByRole('table'))
    .getAllByRole('row')
    .map((row) => [...row.querySelectorAll('th, td')].map(textOf));
}

describe('the head of a product', () => {
  it('names the product, links to its page on the store in a new tab, and says its state, its price and when it was checked', () => {
    const dialog = open();

    expect(within(dialog).getByRole('heading', { name: 'Harbour Pack 30L' })).toBeTruthy();
    const link = within(dialog).getByRole('link', { name: 'View on the store' });
    expect(link.getAttribute('href')).toBe(PACK);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer noopener');
    expect(within(dialog).getByText('In stock', { selector: '[data-slot="dialog-header"] [data-slot="badge"]' })).toBeTruthy();
    expect(fact(dialog, 'Price')).toContain('USD 48.00 to USD 52.00');
    expect(fact(dialog, 'Price')).toContain('was USD 75.00');
    expect(fact(dialog, 'Availability')).toBe('In stock');
    expect(fact(dialog, 'Last checked')).toContain('Nov 27, 2026');
  });

  it('says in plain words that the last check failed and that the product is tried again at the next refresh', () => {
    const dialog = open({ state: 'unreadable', lastCheckedAt: day(28), lastObservedAt: day(26) });

    const notice = within(dialog).getByText(/The last check could not read this product/);
    expect(notice.textContent).toBe(
      'The last check could not read this product. It is tried again at the next refresh. What shows here is from the last check that read it, on Nov 26, 2026.',
    );
    expect(within(dialog).getByText('Last check failed', { selector: '[data-slot="badge"]' })).toBeTruthy();
    // What the last read found still shows.
    expect(fact(dialog, 'Price')).toContain('USD 48.00');
    expect(fact(dialog, 'Last checked')).toContain('Nov 28, 2026');
  });

  it('says so for a product that is gone from the store, for one that is no Shopify product and for one no check has read', () => {
    expect(open({ state: 'removed', available: false }).textContent).toContain(
      'The store has no page at this address any more. What shows here is from the last check that read it, on Nov 27, 2026.',
    );
    cleanup();

    const unread = { name: null, currency: null, lowestPrice: null, highestPrice: null, compareAtPrice: null, available: null };
    const none = { ...unread, lastObservedAt: null, details: null, priceHistory: [], priceHistoryTotal: 0, brand: null, productType: null, variantCount: null };
    const notShopify = open({ ...none, state: 'not_shopify' });
    expect(notShopify.textContent).toContain('The page at this address holds no Shopify product, so there is no price to read.');
    expect(within(notShopify).getByText('Not a Shopify product', { selector: '[data-slot="badge"]' })).toBeTruthy();
    // A product with no name is called by the last part of its address.
    expect(within(notShopify).getByRole('heading', { name: 'pack' })).toBeTruthy();
    expect(fact(notShopify, 'Price')).toBe('Not known');
    cleanup();

    const unknown = open({ ...none, state: 'unknown', lastCheckedAt: null });
    expect(unknown.textContent).toContain('No check has read this product yet. The next refresh reads it.');
    expect(fact(unknown, 'Last checked')).toBe('Never');
  });

  it('builds no link from an address that is no web address', () => {
    const dialog = open({ url: 'javascript:alert(1)' });

    expect(within(dialog).queryAllByRole('link')).toEqual([]);
  });
});

describe('the ads that lead to a product', () => {
  it('says so in one sentence when no ad leads to it', () => {
    const ads = section(open(), 'Ads that lead here');

    expect(ads.textContent).toContain('No ad that the app holds leads to this product.');
    expect(within(ads).queryAllByRole('article')).toEqual([]);
  });

  it('shows the running ads as cards and keeps the stopped ones behind their count', () => {
    const dialog = open({
      liveCreatives: 2,
      linkedCreatives: {
        live: [creative('live-1'), creative('live-2')],
        liveTotal: 2,
        stopped: [creative('gone-1', { state: 'stopped', stoppedAt: day(24), stoppedSource: 'observed' })],
        stoppedTotal: 1,
      },
    });
    const ads = section(dialog, 'Ads that lead here');

    expect(within(ads).getAllByRole('article').map((card) => within(card).getByRole('heading').textContent)).toEqual([
      'Title of live-1',
      'Title of live-2',
    ]);
    expect(ads.textContent).toContain('2 running ads');
    const more = within(ads).getByRole('button', { name: '1 stopped ad' });
    expect(more.getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(more);

    expect(more.getAttribute('aria-expanded')).toBe('true');
    expect(within(ads).getAllByRole('article')).toHaveLength(3);
    expect(within(ads).getByRole('heading', { name: 'Title of gone-1' })).toBeTruthy();
  });

  it('opens the detail of an ad from its card', () => {
    const dialog = open({
      liveCreatives: 1,
      linkedCreatives: { live: [creative('live-1', { text: 'Carry less.' })], liveTotal: 1, stopped: [], stoppedTotal: 0 },
    });

    fireEvent.click(within(dialog).getByRole('button', { name: 'View ad: Title of live-1' }));

    const detail = screen.getAllByRole('dialog').at(-1) as HTMLElement;
    expect(detail).not.toBe(dialog);
    expect(within(detail).getByRole('heading', { name: 'Title of live-1' })).toBeTruthy();
    expect(within(detail).getByText('View in the Ad Library')).toBeTruthy();
  });

  it('closes the detail of an ad on Escape and stays open itself, and closes on the next Escape', () => {
    const closed = vi.fn();
    const shown = product({
      liveCreatives: 1,
      linkedCreatives: { live: [creative('live-1')], liveTotal: 1, stopped: [], stoppedTotal: 0 },
    });
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } } });
    client.setQueryData(productQuery('rival', shown.id).queryKey, { product: shown });
    render(
      <QueryClientProvider client={client}>
        <ProductDetailDialog competitorId="rival" productId={shown.id} now={NOW} onClose={closed} />
      </QueryClientProvider>,
    );
    const outer = document.querySelector<HTMLElement>('[data-product-id]');
    if (!outer) throw new Error('The product is not open');
    fireEvent.click(within(outer).getByRole('button', { name: 'View ad: Title of live-1' }));
    expect(screen.getByText('View in the Ad Library')).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    expect(screen.queryByText('View in the Ad Library')).toBeNull();
    expect(document.querySelector('[data-product-id]')).not.toBeNull();
    expect(closed).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('shows the versions of one ad as one card with their count, and says how many ads the cards stand for', () => {
    const version = (id: string, dayOfMonth: number, versionCount: number | null) =>
      creative(id, { versionGroupId: 'tent-sale', startedAt: day(dayOfMonth), versionCount });
    const dialog = open({
      liveCreatives: 4,
      linkedCreatives: {
        // The ones that started last come first, as the server gives them.
        live: [version('late-3', 24, null), creative('alone-9'), version('twin-2', 22, 5), version('first-1', 21, 2)],
        liveTotal: 4,
        stopped: [],
        stoppedTotal: 0,
      },
    });
    const ads = section(dialog, 'Ads that lead here');

    const cards = within(ads).getAllByRole('article');
    expect(cards.map((card) => within(card).getByRole('heading').textContent)).toEqual([
      'Title of first-1',
      'Title of alone-9',
    ]);
    // Three are listed and one of them reports five.
    expect(within(cards[0] as HTMLElement).getByText('5 versions', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(within(cards[1] as HTMLElement).queryByText(/version/)).toBeNull();
    expect(ads.textContent).toContain('4 running ads in 2 groups');
  });

  it('says how many are shown when more ads lead to the product than one answer holds', () => {
    const dialog = open({
      liveCreatives: 80,
      linkedCreatives: { live: [creative('live-1'), creative('live-2')], liveTotal: 80, stopped: [], stoppedTotal: 0 },
    });

    expect(section(dialog, 'Ads that lead here').textContent).toContain(
      'The 2 that started last are shown, of 80 running ads.',
    );
  });
});

describe('the price history of a product', () => {
  it('says that no change was seen yet for one observation, with that observation', () => {
    const history = section(open({ priceHistory: [seen(27)], priceHistoryTotal: 1 }), 'Price history');

    expect(history.textContent).toContain('No change seen yet');
    const rows = within(history).getAllByRole('listitem').map(textOf);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('Nov 27, 2026');
    expect(rows[0]).toContain('USD 48.00');
    expect(rows[0]).toContain('In stock');
  });

  it('says the same for many checks that all found the same, as one line with their number', () => {
    const history = section(
      open({ priceHistory: [seen(27), seen(26), seen(25), seen(24)], priceHistoryTotal: 4 }),
      'Price history',
    );

    expect(history.textContent).toContain('No change seen yet');
    const rows = within(history).getAllByRole('listitem');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('Since Nov 24, 2026');
    expect(rows[0]?.textContent).toContain('4 checks');
  });

  it('lists what the checks found as one line for each run of checks that found the same, the newest first', () => {
    const history = section(
      open({
        priceHistory: [
          seen(27),
          seen(26),
          seen(25, { state: 'out_of_stock', available: false }),
          seen(24, { lowestPrice: '60.00', highestPrice: '60.00', compareAtPrice: '75.00' }),
          seen(23, { lowestPrice: '60.00', highestPrice: '60.00', compareAtPrice: '75.00' }),
        ],
        priceHistoryTotal: 5,
      }),
      'Price history',
    );

    expect(history.textContent).not.toContain('No change seen yet');
    const rows = within(history).getAllByRole('listitem').map(textOf);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain('Since Nov 26, 2026');
    expect(rows[0]).toContain('USD 48.00');
    expect(rows[0]).toContain('In stock');
    expect(rows[0]).toContain('2 checks');
    expect(rows[1]).toContain('Nov 25, 2026');
    expect(rows[1]).toContain('Out of stock');
    expect(rows[1]).toContain('1 check');
    expect(rows[2]).toContain('Nov 23, 2026 to Nov 24, 2026');
    expect(rows[2]).toContain('USD 60.00');
    expect(rows[2]).toContain('was USD 75.00');
  });

  it('shows the check that found the product gone, says when older checks are left out, and says when there is none', () => {
    const gone = section(
      open({
        state: 'removed',
        priceHistory: [
          seen(27, { state: 'removed', available: false, currency: null, lowestPrice: null, highestPrice: null }),
          seen(26),
        ],
        priceHistoryTotal: 140,
      }),
      'Price history',
    );
    const rows = within(gone).getAllByRole('listitem');
    expect(rows[0]?.textContent).toContain('Removed from store');
    expect(rows[0]?.textContent).not.toContain('No price');
    expect(gone.textContent).toContain('The 2 newest of 140 checks are shown.');
    cleanup();

    const none = section(open({ priceHistory: [], priceHistoryTotal: 0 }), 'Price history');
    expect(none.textContent).toContain('No check has read a price yet.');
    expect(within(none).queryAllByRole('listitem')).toEqual([]);
  });

  it('puts neighbouring checks together only when they found the same price, compare-at price, currency and state', () => {
    const periods = pricePeriods([
      seen(27, { lowestPrice: '48.00' }),
      // The same number written another way is the same price.
      seen(26, { lowestPrice: '48.0' }),
      seen(25, { currency: 'EUR' }),
      seen(24, { compareAtPrice: '75.00' }),
      seen(23, { highestPrice: '52.00' }),
      seen(22),
    ]);

    expect(periods.map((period) => [period.checks, period.from, period.to])).toEqual([
      [2, day(26), day(27)],
      [1, day(25), day(25)],
      [1, day(24), day(24)],
      [1, day(23), day(23)],
      [1, day(22), day(22)],
    ]);
  });
});

describe("what the store's Shopify data says about a product", () => {
  const NAME = "From the store's Shopify data";

  it('shows the brand, the type, the options, the variants, the tags, the images and the description', () => {
    const data = section(open(), NAME);

    expect(fact(data, 'Brand')).toBe('North Peak Supply');
    expect(fact(data, 'Type')).toBe('Packs');
    expect(fact(data, 'Colour')).toBe('Fern, Ink');
    expect(variantRows(data)).toEqual([
      ['Variant', 'SKU', 'Price', 'Availability'],
      ['Fern', 'NP-HP30-FERN', 'USD 48.00was USD 75.00', 'In stock'],
      ['Ink', 'NP-HP30-INK', 'USD 52.00', 'Out of stock'],
    ]);
    expect(within(data).getAllByText(/^(pack|weekend)$/, { selector: '[data-slot="badge"]' })).toHaveLength(2);
    expect([...data.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual([
      'https://north-peak.example/cdn/pack-fern.jpg',
      'https://north-peak.example/cdn/pack-ink.jpg',
    ]);
    expect(within(data).getByText('A 30 litre pack for a weekend away.')).toBeTruthy();
    // An ordinary store publishes no rating, and the block says nothing about one.
    expect(fact(data, 'Rating')).toBeNull();
  });

  it('shows what the store wrote as plain text, markup characters and all, and builds no link from it', () => {
    const markup = '<a href="https://phish.example">Click</a> <img src=x onerror=alert(1)> & <script>alert(2)</script>';
    const dialog = open({
      name: `Pack ${markup}`,
      brand: `Brand ${markup}`,
      productType: 'https://phish.example/type',
      details: details({
        description: `See https://phish.example and ${markup}`,
        tags: [markup, 'javascript:alert(3)'],
        options: [{ name: `<b>Colour</b>`, values: ['<i>Fern</i>', 'https://phish.example'] }],
        variants: [
          {
            id: '1',
            title: '<u>Fern</u>',
            sku: '<s>SKU</s>',
            price: '48.00',
            compareAtPrice: null,
            available: true,
            inventoryQuantity: null,
          },
        ],
        images: [],
      }),
    });
    const data = section(dialog, NAME);

    expect(within(dialog).getByRole('heading', { name: `Pack ${markup}` })).toBeTruthy();
    expect(fact(data, 'Brand')).toBe(`Brand ${markup}`);
    expect(fact(data, 'Type')).toBe('https://phish.example/type');
    expect(fact(data, '<b>Colour</b>')).toBe('<i>Fern</i>, https://phish.example');
    expect(within(data).getByText(`See https://phish.example and ${markup}`)).toBeTruthy();
    expect(within(data).getByText(markup, { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(within(data).getByRole('cell', { name: '<u>Fern</u>' })).toBeTruthy();
    expect(within(data).getByRole('cell', { name: '<s>SKU</s>' })).toBeTruthy();
    // None of it became an element, and the one link of the dialog is the product's own page.
    expect(dialog.querySelector('script, b, i, u, s, [onerror]')).toBeNull();
    expect(data.querySelector('a, img')).toBeNull();
    expect(within(dialog).getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([PACK]);
  });

  it('loads an image only from an https address, with no referrer and only when it comes into view', () => {
    const data = section(
      open({
        details: details({
          images: [
            'http://north-peak.example/cdn/pack-old.jpg',
            'https://north-peak.example/cdn/pack-fern.jpg',
            'javascript:alert(1)',
            'data:image/svg+xml,<svg onload=alert(1)>',
            '//cdn.north-peak.example/pack.jpg',
            '/sample/pack.svg',
            'not an address',
          ],
        }),
      }),
      NAME,
    );

    const images = [...data.querySelectorAll('img')];
    expect(images.map((image) => image.getAttribute('src'))).toEqual(['https://north-peak.example/cdn/pack-fern.jpg']);
    expect(images[0]?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(images[0]?.getAttribute('loading')).toBe('lazy');
  });

  it('removes an image that fails to load, and the others stay', () => {
    const data = section(open(), NAME);
    const [first, second] = [...data.querySelectorAll('img')];

    fireEvent.error(first as HTMLImageElement);

    expect([...data.querySelectorAll('img')]).toEqual([second]);
    expect(data.textContent).not.toContain('could not be shown');

    fireEvent.error(second as HTMLImageElement);
    expect(data.querySelector('img')).toBeNull();
  });

  it('shows a quantity only for the variants whose store publishes one, and a rating when the store has one', () => {
    const data = section(
      open({
        details: details({
          rating: 4.6,
          reviewCount: 128,
          variants: [
            { id: '1', title: 'S', sku: null, price: '48.00', compareAtPrice: null, available: true, inventoryQuantity: 14 },
            { id: '2', title: 'M', sku: 'NP-M', price: '48.00', compareAtPrice: null, available: false, inventoryQuantity: 0 },
            { id: '3', title: null, sku: null, price: null, compareAtPrice: null, available: null, inventoryQuantity: null },
          ],
        }),
        variantCount: 3,
      }),
      NAME,
    );

    expect(variantRows(data)).toEqual([
      ['Variant', 'SKU', 'Price', 'Availability', 'Quantity'],
      ['S', 'None', 'USD 48.00', 'In stock', '14'],
      // A quantity the store publishes as zero is a zero.
      ['M', 'NP-M', 'USD 48.00', 'Out of stock', '0'],
      // What the store did not say is not known: no price is no zero, and no word on stock is not out of stock.
      ['No title', 'None', 'No price', 'Not known', 'Not known'],
    ]);
    expect(fact(data, 'Rating')).toBe('4.6 from 128 reviews');
  });

  it('shows the first variants and tags of a long list, and all of them on request', () => {
    const data = section(
      open({
        variantCount: 260,
        details: details({
          tags: Array.from({ length: 70 }, (_, index) => `tag-${index + 1}`),
          variants: Array.from({ length: 250 }, (_, index) => ({
            id: String(index + 1),
            title: `Size ${index + 1}`,
            sku: null,
            price: '48.00',
            compareAtPrice: null,
            available: true,
            inventoryQuantity: null,
          })),
        }),
      }),
      NAME,
    );
    const table = within(data).getByRole('table');
    const badges = () => data.querySelectorAll('[data-slot="product-tags"] [data-slot="badge"]');

    expect(within(table).getAllByRole('row')).toHaveLength(1 + 8);
    expect(badges()).toHaveLength(12);
    // The store lists more variants than the app keeps.
    expect(data.textContent).toContain('The store lists 260 variants. The first 250 are kept.');

    fireEvent.click(within(data).getByRole('button', { name: 'Show all 250 variants' }));
    fireEvent.click(within(data).getByRole('button', { name: 'Show all 70 tags' }));

    expect(within(table).getAllByRole('row')).toHaveLength(1 + 250);
    expect(badges()).toHaveLength(70);
    expect(within(data).getByRole('button', { name: 'Show fewer variants' })).toBeTruthy();
    expect(within(data).getByRole('button', { name: 'Show fewer tags' })).toBeTruthy();
  });

  it('clamps a long description and shows all of it on request', () => {
    const long = 'Warm and dry all day. '.repeat(40).trim();
    const data = section(open({ details: details({ description: long }) }), NAME);
    const text = within(data).getByText(long);

    expect(text.className).toContain('line-clamp');
    fireEvent.click(within(data).getByRole('button', { name: 'Show more' }));
    expect(text.className).not.toContain('line-clamp');
    fireEvent.click(within(data).getByRole('button', { name: 'Show less' }));
    expect(text.className).toContain('line-clamp');
    cleanup();

    // A short one needs no such control.
    const short = section(open(), NAME);
    expect(within(short).queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('says that these parts are not known yet for a product whose last read stored none of them', () => {
    const data = section(open({ details: null, brand: null, productType: null, variantCount: null }), NAME);

    expect(data.textContent).toContain(
      'Not known yet. The next refresh that reads this product fills this in.',
    );
    expect(within(data).queryByRole('table')).toBeNull();
    expect(within(data).queryAllByRole('term')).toEqual([]);
  });

  it('leaves out what the store did not give', () => {
    const data = section(
      open({
        brand: null,
        productType: null,
        variantCount: 0,
        details: details({ description: null, tags: [], options: [], variants: [], images: [] }),
      }),
      NAME,
    );

    expect(within(data).queryByRole('table')).toBeNull();
    expect(within(data).queryAllByRole('term')).toEqual([]);
    expect(data.textContent).toContain('The store gave nothing more about this product.');
  });
});

describe('a product that the server does not have', () => {
  it('says that there is no such product, and can be closed', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('fetch', async () =>
      Response.json({ code: 'NOT_FOUND', message: 'No such product.' }, { status: 404 }),
    );
    const closed = vi.fn();
    render(
      <QueryClientProvider client={client}>
        <ProductDetailDialog competitorId="rival" productId="gone" now={NOW} onClose={closed} />
      </QueryClientProvider>,
    );

    return screen.findByRole('heading', { name: 'No such product' }).then(() => {
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
      expect(closed).toHaveBeenCalledTimes(1);
    });
  });

  it('shows nothing while no product is asked for', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <ProductDetailDialog competitorId="rival" productId={null} now={NOW} onClose={() => {}} />
      </QueryClientProvider>,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
