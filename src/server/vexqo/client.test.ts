import { describe, expect, it } from 'vitest';
import {
  createFakeVexqo,
  FIXTURE_PAGE_ID,
  FIXTURE_PRODUCT_URL,
  type FakeVexqoOptions,
  INVALID_PRODUCT_URL_TEXT,
  rawCreative,
  rawCreatives,
  rawPageInfo,
  rawProduct,
} from '../../../test/fake-vexqo';
import { createVexqoClient, type VexqoClientOptions } from './client';
import {
  CursorExpiredError,
  KeyRefusedError,
  OutOfCreditsError,
  RateLimitedError,
  SourceFailureError,
  TimedOutError,
  VexqoError,
} from './errors';
import { createRequestQueue, type QueueLimits, type QueueTime } from './queue';
import type { RequestContext, SpendGuard, UsageRecord } from './types';

const NOW = 1_800_000_000_000;
const PAGE = '700100200999';

const USER: RequestContext = { workspaceId: 'workspace-1', actor: { kind: 'user' } };

// Every parameter the API documents for a list read. Anything else it ignores
// without a word, so a name outside this list would change nothing but the bill.
const DOCUMENTED_LIST_PARAMETERS = [
  'q',
  'page_id',
  'search_type',
  'country',
  'active_status',
  'ad_type',
  'media_type',
  'platforms',
  'languages',
  'sort_by',
  'start_date',
  'end_date',
  'limit',
  'cursor',
  'include_products',
  'include_page_info',
  'include_ad_details',
  'include_creative_assets',
  'view',
];

interface SetupOptions {
  fake?: FakeVexqoOptions;
  client?: Partial<VexqoClientOptions>;
  limits?: QueueLimits;
}

/** A client on a fake API, with a clock that moves only when the client waits. */
function setup(options: SetupOptions = {}) {
  const fake = createFakeVexqo(options.fake);
  const waits: number[] = [];
  let now = NOW;
  const time: QueueTime = {
    now: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
  };
  const usage: UsageRecord[] = [];
  const queue = createRequestQueue({ time, limits: options.limits ?? { requestsPerMinute: 1000, maxConcurrency: 1 } });
  const client = createVexqoClient({
    apiUrl: fake.url,
    apiKey: fake.apiKey,
    fetch: fake.fetch,
    queue,
    time,
    recordUsage: (entry) => usage.push(entry),
    ...options.client,
  });
  return { fake, client, queue, waits, usage };
}

function ids(records: Record<string, unknown>[]): string[] {
  return records.map((record) => String(record.ad_archive_id));
}

describe('reading the creatives of a page', () => {
  it('sends only documented parameter names, and never the two options that raise the credit hold', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(150), stopped: rawCreatives(3, { firstId: 770000000001, active: false }) });

    await client.readPageCreatives({ pageId: PAGE, state: 'live', country: 'us' }, USER);
    await client.readPageCreatives({ pageId: PAGE, state: 'stopped' }, USER);

    expect(fake.requests.map((request) => request.path)).toEqual(['/facebook/ads', '/facebook/ads', '/facebook/ads']);
    for (const request of fake.requests) {
      const names = Object.keys(request.query);
      expect(names.filter((name) => !DOCUMENTED_LIST_PARAMETERS.includes(name))).toEqual([]);
      expect(names).not.toContain('include_products');
      expect(names).not.toContain('include_ad_details');
    }
    expect(fake.requests[0]?.query).toEqual({
      page_id: PAGE,
      country: 'US',
      active_status: 'active',
      limit: '100',
      view: 'raw',
    });
    expect(fake.requests[2]?.query).toEqual({
      page_id: PAGE,
      country: 'ALL',
      active_status: 'inactive',
      limit: '100',
      view: 'raw',
    });
  });

  it('follows the cursor through 250 creatives with the same parameters each time and returns each once', async () => {
    const { fake, client } = setup();
    const records = rawCreatives(250);
    fake.setPage(PAGE, { live: records });

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(result.creatives.map((creative) => creative.libraryId)).toEqual(ids(records));
    expect(result.complete).toBe(true);
    expect(result.pagingError).toBeNull();
    expect(result.totalResults).toBe(250);

    expect(fake.requests).toHaveLength(3);
    const [first, second, third] = fake.requests.map((request) => request.query);
    expect(first?.cursor).toBeUndefined();
    expect(second?.cursor).toBeDefined();
    expect(third?.cursor).toBeDefined();
    expect(third?.cursor).not.toBe(second?.cursor);
    for (const query of [second, third]) {
      const { cursor: _cursor, ...rest } = query ?? {};
      expect(rest).toEqual(first);
    }
  });

  it('returns a creative once when it sits on two pages', async () => {
    const { fake, client } = setup();
    const records = rawCreatives(250);
    fake.setPage(PAGE, { live: records });
    fake.repeatAcrossPages(1);

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    const libraryIds = result.creatives.map((creative) => creative.libraryId);
    expect(libraryIds).toHaveLength(250);
    expect(new Set(libraryIds).size).toBe(250);
    expect([...libraryIds].sort()).toEqual(ids(records).sort());
    expect(result.complete).toBe(true);
  });

  it('is incomplete when a page reports a refused request, and still returns the creatives read', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    fake.refuseNextPage(30);

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(result.complete).toBe(false);
    expect(result.pagingError).toBeNull();
    // The read goes on from the cursor of the short page.
    expect(result.creatives).toHaveLength(250);
  });

  it('is incomplete with the creatives read so far when a later page fails', async () => {
    const { fake, client } = setup({
      client: {
        // The second request finds the API failing.
        fetch: (input, init) => {
          if (fake.requests.length === 1) fake.failNext('source_failed');
          return fake.fetch(input, init);
        },
      },
    });
    fake.setPage(PAGE, { live: rawCreatives(250) });

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(result.complete).toBe(false);
    expect(result.creatives).toHaveLength(100);
    expect(result.pagingError).toBeInstanceOf(SourceFailureError);
  });

  it('throws when the first page fails, since nothing was read', async () => {
    const { fake, client } = setup();
    fake.failNext('source_failed');

    await expect(client.readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live' }, USER)).rejects.toBeInstanceOf(
      SourceFailureError,
    );
  });

  it('restarts the read from the top when a cursor has expired', async () => {
    const { fake, client } = setup();
    const records = rawCreatives(250);
    fake.setPage(PAGE, { live: records });
    fake.failNext('cursor_expired');

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(result.creatives.map((creative) => creative.libraryId)).toEqual(ids(records));
    expect(result.complete).toBe(true);
    // The first page, the expired cursor, then the three pages of the second read.
    expect(fake.requests.map((request) => request.status)).toEqual([200, 410, 200, 200, 200]);
    expect(fake.requests.map((request) => 'cursor' in request.query)).toEqual([false, true, false, true, true]);
  });

  it('restarts once only: a second expired cursor ends the read as incomplete', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    fake.failNext('cursor_expired', { times: 2 });

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(fake.requests.map((request) => request.status)).toEqual([200, 410, 200, 410]);
    expect(result.complete).toBe(false);
    expect(result.creatives).toHaveLength(100);
    expect(result.pagingError).toBeInstanceOf(CursorExpiredError);
  });

  it('stops when a cursor brings nothing new, so a read that goes in a circle cannot spend without end', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    fake.forgetCursors();

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(fake.requests).toHaveLength(2);
    expect(result.complete).toBe(false);
    expect(result.creatives).toHaveLength(100);
  });

  it('reads no more than `max` creatives, and is incomplete when the page has more', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });

    const capped = await client.readPageCreatives({ pageId: PAGE, state: 'live', max: 30 }, USER);

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.query.limit).toBe('30');
    expect(capped.creatives).toHaveLength(30);
    expect(capped.complete).toBe(false);
    expect(capped.totalResults).toBe(250);

    fake.setPage(PAGE, { live: rawCreatives(20) });
    const whole = await client.readPageCreatives({ pageId: PAGE, state: 'live', max: 30 }, USER);

    expect(whole.creatives).toHaveLength(20);
    expect(whole.complete).toBe(true);
  });

  it('asks for the page details with the first request alone when told to, and with no request that has a cursor', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    fake.setPageInfo(PAGE, rawPageInfo({ pageId: PAGE, likes: 5200, verification: 'BLUE_VERIFIED' }));

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live', includePageDetails: true }, USER);

    // The API turns the option down with a cursor, so a 422 here would show one that carried both.
    expect(fake.requests.map((request) => request.status)).toEqual([200, 200, 200]);
    expect(fake.requests.map((request) => request.query.include_page_info)).toEqual(['true', undefined, undefined]);
    const [first, second] = fake.requests.map((request) => request.query);
    const { include_page_info: _asked, ...firstWithoutIt } = first ?? {};
    const { cursor: _cursor, ...secondWithoutCursor } = second ?? {};
    expect(secondWithoutCursor).toEqual(firstWithoutIt);
    for (const request of fake.requests) {
      expect(Object.keys(request.query).filter((name) => !DOCUMENTED_LIST_PARAMETERS.includes(name))).toEqual([]);
    }
    expect(result.creatives).toHaveLength(250);
    expect(result.complete).toBe(true);
    expect(result.pageDetails).toMatchObject({ likes: 5200, pageVerified: true });
    // The option costs nothing: 25 credits for 250 creatives.
    expect(result.creditsUsed).toBe(25);
  });

  it('does not ask for the page details again when it starts a read over after an expired cursor', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    fake.failNext('cursor_expired');

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live', includePageDetails: true }, USER);

    expect(fake.requests.map((request) => request.status)).toEqual([200, 410, 200, 200, 200]);
    expect(fake.requests.map((request) => request.query.include_page_info)).toEqual([
      'true',
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(result.complete).toBe(true);
    expect(result.pageDetails).not.toBeNull();
  });

  it('returns no page details for a read that did not ask for them, and for an answer that carries none', async () => {
    const { fake, client } = setup();
    fake.setPage(PAGE, { live: rawCreatives(3) });

    const unasked = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(fake.requests[0]?.query).not.toHaveProperty('include_page_info');
    expect(unasked.pageDetails).toBeNull();

    fake.setPageInfo(PAGE, null);
    const withNone = await client.readPageCreatives({ pageId: PAGE, state: 'live', includePageDetails: true }, USER);

    expect(fake.requests[1]?.query.include_page_info).toBe('true');
    expect(withNone.pageDetails).toBeNull();
    expect(withNone.creatives).toHaveLength(3);
    expect(withNone.complete).toBe(true);
  });

  it('maps the fixture creatives: one file for each holder, and no template text', async () => {
    const { client } = setup();

    const { creatives } = await client.readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live' }, USER);

    const media = 'https://media.fixture-trail.example/creatives';
    const store = 'https://fixture-trail.example';
    expect(creatives.map((creative) => creative.libraryId)).toEqual([
      '900800700601',
      '900800700602',
      '900800700603',
      '900800700604',
      '900800700605',
    ]);
    expect(creatives[0]).toMatchObject({
      pageId: FIXTURE_PAGE_ID,
      pageName: 'Fixture Trail Co',
      pageProfileUrl: 'https://www.facebook.com/fixture-trail-co-example/',
      isActive: true,
      title: 'Ridge Daypack 22L',
      links: [`${store}/products/ridge-daypack`],
      media: [{ kind: 'image', url: `${media}/c601-original.jpg` }],
    });
    expect(creatives[1]?.media).toEqual([
      { kind: 'video', url: `${media}/c602-hd.mp4`, posterUrl: `${media}/c602-preview.jpg` },
    ]);
    expect(creatives[2]?.media).toEqual([
      { kind: 'image', url: `${media}/c603-1-original.jpg` },
      { kind: 'image', url: `${media}/c603-2-original.jpg` },
      { kind: 'image', url: `${media}/c603-3-original.jpg` },
    ]);
    // The catalog creative has templates of its own and real text on its cards.
    expect(creatives[3]).toMatchObject({
      title: 'Trail Cap',
      text: 'Back in stock in every colour.',
      description: '$24',
      links: [`${store}/`, `${store}/products/trail-cap`, `${store}/products/camp-mug`],
    });
    expect(creatives[4]?.media).toEqual([
      { kind: 'video', url: `${media}/c605-hd.mp4`, posterUrl: `${media}/c605-preview.jpg` },
    ]);
  });
});

describe('searching by keyword', () => {
  it('asks for the running creatives that match, in the raw view, and pages up to the limit', async () => {
    const { fake, client } = setup();
    const records = rawCreatives(180);
    fake.setSearch('trail pack', records);

    const result = await client.searchCreatives({ query: 'trail pack', country: 'de', limit: 150 }, USER);

    expect(result.creatives.map((creative) => creative.libraryId)).toEqual(ids(records).slice(0, 150));
    expect(result.totalResults).toBe(180);
    // More match than were asked for.
    expect(result.complete).toBe(false);
    expect(fake.requests).toHaveLength(2);
    expect(fake.requests[0]?.query).toEqual({
      q: 'trail pack',
      country: 'DE',
      active_status: 'active',
      limit: '100',
      view: 'raw',
    });
    expect(fake.requests[1]?.query.limit).toBe('50');
    for (const request of fake.requests) {
      const names = Object.keys(request.query);
      expect(names.filter((name) => !DOCUMENTED_LIST_PARAMETERS.includes(name))).toEqual([]);
      expect(names).not.toContain('include_products');
      expect(names).not.toContain('include_ad_details');
      // The details are those of one page, and a search names none.
      expect(names).not.toContain('include_page_info');
    }
    expect(result.pageDetails).toBeNull();
  });

  it('returns an empty list for a search that finds nothing', async () => {
    const { fake, client } = setup();

    const result = await client.searchCreatives({ query: 'nothing matches this' }, USER);

    expect(result).toEqual({
      creatives: [],
      pageDetails: null,
      complete: true,
      pagingError: null,
      totalResults: 0,
      nextCursor: null,
      creditsUsed: 1,
    });
    expect(fake.requests[0]?.query.limit).toBe('30');
  });

  it('gives the cursor to read on from, and continues a search from it with the same parameters', async () => {
    const { fake, client } = setup();
    const records = rawCreatives(75);
    fake.setSearch('trail pack', records);

    const first = await client.searchCreatives({ query: 'trail pack', country: 'de' }, USER);
    expect(first.creatives.map((creative) => creative.libraryId)).toEqual(ids(records).slice(0, 30));
    expect(first.nextCursor).not.toBeNull();

    const second = await client.searchCreatives(
      { query: 'trail pack', country: 'de', cursor: first.nextCursor ?? '' },
      USER,
    );
    expect(second.creatives.map((creative) => creative.libraryId)).toEqual(ids(records).slice(30, 60));
    expect(second.nextCursor).not.toBeNull();

    const third = await client.searchCreatives(
      { query: 'trail pack', country: 'de', cursor: second.nextCursor ?? '' },
      USER,
    );
    expect(third.creatives.map((creative) => creative.libraryId)).toEqual(ids(records).slice(60));
    expect(third.nextCursor).toBeNull();

    expect(fake.requests).toHaveLength(3);
    const { cursor, ...withoutCursor } = fake.requests[1]?.query ?? {};
    expect(cursor).toBe(first.nextCursor);
    expect(withoutCursor).toEqual(fake.requests[0]?.query);
    for (const request of fake.requests) {
      expect(Object.keys(request.query).filter((name) => !DOCUMENTED_LIST_PARAMETERS.includes(name))).toEqual([]);
      expect(request.query).not.toHaveProperty('include_page_info');
    }
  });

  it('reports the credits the answers charged', async () => {
    const { fake, client } = setup();
    fake.setSearch('trail pack', rawCreatives(75));

    const first = await client.searchCreatives({ query: 'trail pack' }, USER);
    const last = await client.searchCreatives({ query: 'trail pack', cursor: first.nextCursor ?? '', limit: 100 }, USER);

    expect(first.creditsUsed).toBe(3);
    expect(last.creditsUsed).toBe(5);
    expect(fake.creditsCharged).toBe(8);
  });

  it('tells the caller that a cursor it was given has expired, and does not restart the search itself', async () => {
    const { fake, client } = setup();
    fake.setSearch('trail pack', rawCreatives(75));
    const first = await client.searchCreatives({ query: 'trail pack' }, USER);
    fake.failNext('cursor_expired');

    await expect(
      client.searchCreatives({ query: 'trail pack', cursor: first.nextCursor ?? '' }, USER),
    ).rejects.toBeInstanceOf(CursorExpiredError);
    expect(fake.requests).toHaveLength(2);
  });
});

describe('reading one creative', () => {
  it('reads it by its library id in the raw view', async () => {
    const { fake, client } = setup();

    const creative = await client.readCreative('900800700502', USER);

    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]).toMatchObject({
      method: 'GET',
      path: '/facebook/ads/900800700502',
      query: { view: 'raw' },
    });
    expect(creative).toMatchObject({
      libraryId: '900800700502',
      isActive: false,
      title: 'Camp Mug',
      // 2026-10-30T07:00:00Z
      endedAt: 1793343600000,
    });
  });

  it('returns null for a creative the library does not show', async () => {
    const { client } = setup();

    await expect(client.readCreative('123456789', USER)).resolves.toBeNull();
  });
});

describe('reading a product', () => {
  it('posts the address and nothing else, and maps the product', async () => {
    const { fake, client } = setup();

    const result = await client.readProduct(FIXTURE_PRODUCT_URL, USER);

    expect(fake.requests[0]).toMatchObject({ method: 'POST', path: '/shopify', body: { url: FIXTURE_PRODUCT_URL } });
    expect(result).toEqual({
      outcome: 'read',
      product: {
        url: FIXTURE_PRODUCT_URL,
        id: '7300000000001',
        handle: 'ridge-daypack',
        name: 'Ridge Daypack 22L',
        brand: 'Fixture Trail Co',
        productType: 'Backpacks',
        description: 'A 22 litre pack for long days out. It weighs 640 grams and takes a 2 litre bladder.',
        tags: ['daypack', 'hiking'],
        options: [{ name: 'Colour', values: ['Moss', 'Slate'] }],
        currency: 'USD',
        price: '89.00',
        priceMin: '89.00',
        priceMax: '95.00',
        compareAtPrice: '110.00',
        available: true,
        images: [
          'https://fixture-trail.example/cdn/shop/files/ridge-daypack-moss.jpg',
          'https://fixture-trail.example/cdn/shop/files/ridge-daypack-slate.jpg',
        ],
        variants: [
          {
            id: '44000000000001',
            title: 'Moss',
            sku: 'FT-RDP-MOSS',
            price: '89.00',
            compareAtPrice: '110.00',
            available: true,
            inventoryQuantity: null,
          },
          {
            id: '44000000000002',
            title: 'Slate',
            sku: 'FT-RDP-SLATE',
            price: '95.00',
            compareAtPrice: '110.00',
            available: false,
            inventoryQuantity: null,
          },
        ],
        // An ordinary storefront publishes no rating.
        rating: null,
        reviewCount: null,
        store: {
          name: 'Fixture Trail Co',
          domain: 'fixture-trail.example',
          socialProfiles: [
            'https://www.facebook.com/fixture-trail-co-example/',
            'https://www.instagram.com/fixture.trail.co.example/',
          ],
        },
        observedAt: '2026-11-28T09:00:00+00:00',
      },
    });
  });

  it('reads the new price after the store changed it', async () => {
    const { fake, client } = setup();
    const url = 'https://fixture-trail.example/products/camp-mug';
    fake.setProduct(rawProduct({ url, name: 'Camp Mug', variants: [{ id: '1', price: '18.00' }] }));

    const before = await client.readProduct(url, USER);
    fake.setProduct(rawProduct({ url, name: 'Camp Mug', variants: [{ id: '1', price: '14.50', available: false }] }));
    const after = await client.readProduct(url, USER);

    expect(before).toMatchObject({ outcome: 'read', product: { priceMin: '18.00', available: true } });
    expect(after).toMatchObject({ outcome: 'read', product: { priceMin: '14.50', available: false } });
  });

  it.each([
    ['removed', 'removed', 'The store answered HTTP 404'],
    ['not_shopify', 'not_shopify', 'Could not read Shopify product data'],
    ['store_slow', 'unreadable', 'The store took too long to answer'],
    ['store_refused', 'unreadable', 'The store refused the product request'],
    ['store_error', 'unreadable', 'The store answered HTTP 500'],
  ] as const)('maps a 422 of the kind %s to "%s"', async (failure, outcome, text) => {
    const { fake, client } = setup();
    fake.failProduct(FIXTURE_PRODUCT_URL, failure);

    const result = await client.readProduct(FIXTURE_PRODUCT_URL, USER);

    expect(result.outcome).toBe(outcome);
    expect(result).toHaveProperty('detail', expect.stringContaining(text));
    expect(fake.requests[0]?.status).toBe(422);
  });

  it('maps an address the API turns down as no product address to "not_shopify"', async () => {
    const { fake, client } = setup();

    const result = await client.readProduct('https://fixture-trail.example/pages/about-us', USER);

    // The API answers this one with a list of problems, not with a text.
    expect(fake.requests[0]?.status).toBe(422);
    expect(result).toEqual({ outcome: 'not_shopify', detail: INVALID_PRODUCT_URL_TEXT });
  });

  it('throws for a failure that is not about the product', async () => {
    const { fake, client } = setup();
    fake.failNext('server_timeout');

    await expect(client.readProduct(FIXTURE_PRODUCT_URL, USER)).rejects.toBeInstanceOf(SourceFailureError);
  });
});

describe('reading the account', () => {
  it('returns the balance, the limits and the price list', async () => {
    const { fake, client } = setup({ fake: { balance: 420 } });

    const account = await client.readAccount(USER);

    expect(fake.requests[0]).toMatchObject({ method: 'GET', path: '/account', query: {} });
    expect(account).toMatchObject({
      plan: 'trial',
      status: 'active',
      balance: 420,
      limits: { requestsPerMinute: 10, maxConcurrency: 1, dailyCreditCap: null },
    });
    expect(account.creditCosts).toMatchObject({
      facebook_ads_per_credit: 10,
      facebook_ad_details: 2,
      shopify_product: 2,
    });
  });

  it('gives the limits of the account to the queue of the key', async () => {
    const { client, queue } = setup({
      fake: { limits: { requests_per_minute: 30, max_concurrency: 2, daily_credit_cap: 5000 } },
      limits: { requestsPerMinute: 10, maxConcurrency: 1 },
    });

    await client.readAccount(USER);

    expect(queue.limits()).toEqual({ requestsPerMinute: 30, maxConcurrency: 2 });
  });

  it('takes no place in the minute, because the API does not count an account read', async () => {
    const { fake, client, waits } = setup({ limits: { requestsPerMinute: 1, maxConcurrency: 1 } });
    fake.limits = { requests_per_minute: 1, max_concurrency: 1, daily_credit_cap: null };

    await client.readAccount(USER);
    await client.readAccount(USER);
    await client.readCreative('900800700601', USER);

    expect(waits).toEqual([]);
  });
});

describe('errors', () => {
  it('names a 401 "key refused"', async () => {
    const { client } = setup({ client: { apiKey: 'vx_live_not_the_key' } });

    const error = await client.readAccount(USER).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(KeyRefusedError);
    expect(error).toMatchObject({ kind: 'key_refused', status: 401, detail: 'The API key is unknown or was revoked' });
  });

  it('names a 403 "key refused" too', async () => {
    const { fake, client } = setup();
    fake.suspended = true;

    await expect(client.readCreative('900800700601', USER)).rejects.toMatchObject({ kind: 'key_refused', status: 403 });
  });

  it('names a 402 "out of credits", with the needed amount and the balance from the message', async () => {
    const { client } = setup({ fake: { balance: 3 } });

    const error = await client
      .readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live' }, USER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(OutOfCreditsError);
    // A read of up to 100 creatives can cost 10 credits, and the account has 3.
    expect(error).toMatchObject({ kind: 'out_of_credits', status: 402, needed: 10, balance: 3 });
  });

  it('leaves the needed amount and the balance unknown when a 402 names no numbers', () => {
    const error = new OutOfCreditsError({ status: 402, detail: 'Payment required' });

    expect(error).toMatchObject({ needed: null, balance: null, detail: 'Payment required' });
  });

  it('waits the two seconds of a 429 with Retry-After: 2 and tries once more', async () => {
    const { fake, client, waits } = setup();
    fake.failNext('rate_limited', { retryAfter: 2 });

    const creative = await client.readCreative('900800700601', USER);

    expect(creative?.libraryId).toBe('900800700601');
    expect(waits).toEqual([2000]);
    expect(fake.requests.map((request) => request.status)).toEqual([429, 200]);
  });

  it('names a second 429 in a row "rate limited" and does not try a third time', async () => {
    const { fake, client, waits } = setup();
    fake.failNext('rate_limited', { retryAfter: 2, times: 5 });

    const error = await client.readCreative('900800700601', USER).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(RateLimitedError);
    expect(error).toMatchObject({ kind: 'rate_limited', status: 429, retryAfterSeconds: 2 });
    expect(waits).toEqual([2000]);
    expect(fake.requests).toHaveLength(2);
  });

  it('does not sit out a wait of hours: a daily cap is thrown at once with its Retry-After', async () => {
    const { fake, client, waits } = setup();
    fake.failNext('daily_cap', { retryAfter: 43200 });

    const error = await client.readCreative('900800700601', USER).catch((caught: unknown) => caught);

    expect(error).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 43200 });
    expect(waits).toEqual([]);
    expect(fake.requests).toHaveLength(1);
  });

  it('waits out the Retry-After of a 503 and tries once more', async () => {
    const { fake, client, waits } = setup();
    fake.failNext('busy', { retryAfter: 5 });

    await expect(client.readProduct(FIXTURE_PRODUCT_URL, USER)).resolves.toMatchObject({ outcome: 'read' });
    expect(waits).toEqual([5000]);
  });

  it.each([
    ['source_failed', 502],
    ['busy', 503],
    ['server_timeout', 504],
    ['server_error', 500],
  ] as const)('names the failure %s "source failure"', async (failure, status) => {
    const { fake, client, waits } = setup();
    fake.failNext(failure, { retryAfter: null });

    const error = await client.readCreative('900800700601', USER).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SourceFailureError);
    expect(error).toMatchObject({ kind: 'source_failure', status });
    // Without a Retry-After there is nothing to wait for and no second try.
    expect(waits).toEqual([]);
    expect(fake.requests).toHaveLength(1);
  });

  it('names its own time limit "timed out" and says the request may have been charged', async () => {
    const { fake, client, usage } = setup({ client: { timeoutMs: 20 } });
    fake.failNext('hang');

    const error = await client.readCreative('900800700601', USER).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(TimedOutError);
    expect(error).toMatchObject({ kind: 'timed_out', status: null, mayHaveCharged: true });
    // What the request cost is not known, so nothing is written down for it.
    expect(usage).toEqual([]);
  });

  it('keeps what the API said for an answer it has no name for', async () => {
    const { client } = setup();

    const error = await client
      .readPageCreatives({ pageId: 'not-a-page-id', state: 'live' }, USER)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(VexqoError);
    expect(error).toMatchObject({ kind: 'unexpected', status: 422, detail: "String should match pattern '^[0-9]+$'" });
  });
});

describe('the spend guard', () => {
  function recordingGuard() {
    const holds: { context: RequestContext; maxCredits: number }[] = [];
    const settled: number[] = [];
    const guard: SpendGuard = (context, maxCredits) => {
      holds.push({ context, maxCredits });
      return { settle: (creditsUsed) => void settled.push(creditsUsed) };
    };
    return { guard, holds, settled };
  }

  it('stops the request from being made when it refuses', async () => {
    const refusal = new Error('The daily limit of this token is reached');
    const { fake, client, usage } = setup({
      client: {
        guard: () => {
          throw refusal;
        },
      },
    });

    await expect(client.readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live' }, USER)).rejects.toBe(refusal);
    await expect(client.readProduct(FIXTURE_PRODUCT_URL, USER)).rejects.toBe(refusal);

    expect(fake.requests).toEqual([]);
    expect(usage).toEqual([]);
  });

  it('is asked with the most each request can cost, and settles with the credits the answer reported', async () => {
    const { guard, holds, settled } = recordingGuard();
    const { fake, client } = setup({ client: { guard } });
    fake.setPage(PAGE, { live: rawCreatives(60) });
    fake.setSearch('trail', rawCreatives(8));
    const context: RequestContext = {
      workspaceId: 'workspace-1',
      competitorId: 'competitor-1',
      actor: { kind: 'token', tokenId: 'token-1' },
    };

    await client.readPageCreatives({ pageId: PAGE, state: 'live' }, context);
    await client.searchCreatives({ query: 'trail', limit: 25 }, context);
    await client.readCreative('900800700601', context);
    await client.readProduct(FIXTURE_PRODUCT_URL, context);
    await client.readAccount(context);

    // A list read of up to 100 can cost 10 and one of up to 25 can cost 3.
    // One creative and one product can cost 2 each, and the account read nothing.
    expect(holds.map((hold) => hold.maxCredits)).toEqual([10, 3, 2, 2, 0]);
    // 60 creatives cost 6 and 8 cost 1.
    expect(settled).toEqual([6, 1, 2, 2, 0]);
    expect(settled).toEqual(fake.requests.map((request) => request.creditsUsed));
    for (const hold of holds) expect(hold.context).toBe(context);
  });

  it('settles with zero for a request that failed or timed out', async () => {
    const { guard, settled } = recordingGuard();
    const { fake, client } = setup({ client: { guard, timeoutMs: 20 } });

    fake.failNext('source_failed');
    await expect(client.readCreative('900800700601', USER)).rejects.toBeInstanceOf(SourceFailureError);
    fake.failNext('hang');
    await expect(client.readCreative('900800700601', USER)).rejects.toBeInstanceOf(TimedOutError);

    expect(settled).toEqual([0, 0]);
  });

  it('is asked again for every request of a read, and a refusal partway ends the read as incomplete', async () => {
    const refusal = new Error('The balance is used up');
    let asked = 0;
    const { fake, client } = setup({
      client: {
        guard: () => {
          asked += 1;
          if (asked === 2) throw refusal;
          return { settle() {} };
        },
      },
    });
    fake.setPage(PAGE, { live: rawCreatives(250) });

    const result = await client.readPageCreatives({ pageId: PAGE, state: 'live' }, USER);

    expect(fake.requests).toHaveLength(1);
    expect(result.creatives).toHaveLength(100);
    expect(result.complete).toBe(false);
    expect(result.pagingError).toBe(refusal);
  });
});

describe('recording usage', () => {
  it('records each answered request with its credits, its request id, the competitor and the actor', async () => {
    const { fake, client, usage } = setup();
    fake.setPage(PAGE, { live: rawCreatives(250) });
    const context: RequestContext = {
      workspaceId: 'workspace-1',
      competitorId: 'competitor-1',
      actor: { kind: 'schedule' },
    };

    await client.readPageCreatives({ pageId: PAGE, state: 'live' }, context);
    await client.searchCreatives({ query: 'nothing matches this' }, USER);
    await client.readCreative('900800700601', context);
    await client.readProduct(FIXTURE_PRODUCT_URL, context);
    await client.readAccount(USER);

    expect(usage.map((entry) => [entry.call, entry.credits])).toEqual([
      // 250 creatives in pages of 100, 100 and 50, at 10 creatives a credit.
      ['page_creatives', 10],
      ['page_creatives', 10],
      ['page_creatives', 5],
      // A search that finds nothing still costs one credit.
      ['creative_search', 1],
      ['creative_lookup', 2],
      ['product', 2],
      ['account', 0],
    ]);
    expect(usage.map((entry) => entry.requestId)).toEqual(fake.requests.map((request) => request.requestId));
    expect(usage.slice(0, 6).every((entry) => entry.requestId !== null)).toBe(true);
    expect(usage[0]).toEqual({
      workspaceId: 'workspace-1',
      competitorId: 'competitor-1',
      call: 'page_creatives',
      credits: 10,
      requestId: fake.requests[0]?.requestId,
      actor: { kind: 'schedule' },
      at: NOW,
    });
    expect(usage[3]).toMatchObject({ competitorId: null, actor: { kind: 'user' } });
    expect(usage.reduce((sum, entry) => sum + entry.credits, 0)).toBe(30);
    expect(fake.creditsCharged).toBe(30);
  });

  it('records an answer that failed with zero credits', async () => {
    const { fake, client, usage } = setup();
    fake.failNext('rate_limited', { retryAfter: 1 });
    fake.failNext('source_failed');

    await expect(client.readCreative('900800700601', USER)).rejects.toBeInstanceOf(SourceFailureError);

    // The 429 came before the request was let in, so it has no request id. The 502 has one.
    expect(usage.map((entry) => [entry.credits, entry.requestId])).toEqual([
      [0, null],
      [0, fake.requests[1]?.requestId],
    ]);
    expect(fake.requests[1]?.requestId).not.toBeNull();
  });
});

describe('the fake API', () => {
  it('holds the most a request can cost, so the two enrichment options are refused on a small balance', async () => {
    // The documented hold for 30 creatives is 3 credits. With products it is
    // 100 more, and with details it is 2 more for each creative asked for.
    const fake = createFakeVexqo({ balance: 50 });
    const ask = async (extra: string) => {
      const response = await fake.fetch(`${fake.url}/facebook/ads?page_id=${FIXTURE_PAGE_ID}&limit=30${extra}`, {
        headers: { 'X-API-Key': fake.apiKey },
      });
      return { status: response.status, body: (await response.json()) as { detail?: string } };
    };

    await expect(ask('&include_products=true')).resolves.toEqual({
      status: 402,
      body: { detail: 'Not enough credits: this request can cost up to 103 and the balance is 50' },
    });
    await expect(ask('&include_ad_details=true')).resolves.toEqual({
      status: 402,
      body: { detail: 'Not enough credits: this request can cost up to 63 and the balance is 50' },
    });
    await expect(ask('')).resolves.toMatchObject({ status: 200 });
    // Five creatives came back, which is one credit.
    expect(fake.balance).toBe(49);
  });

  it('ignores a parameter name it does not know, as the API does', async () => {
    const fake = createFakeVexqo();
    fake.setPage(PAGE, { live: rawCreatives(40) });

    const response = await fake.fetch(`${fake.url}/facebook/ads?page_id=${PAGE}&max_results=5`, {
      headers: { Authorization: `Bearer ${fake.apiKey}` },
    });
    const body = (await response.json()) as { ads: unknown[] };

    // The misspelled limit changed nothing: the default of 30 applied.
    expect(body.ads).toHaveLength(30);
    expect(response.headers.get('X-Credits-Used')).toBe('3');
  });

  it('finds a creative that a test set for the lookup alone', async () => {
    const { fake, client } = setup();
    fake.setCreative(rawCreative({ id: '555000111', active: false, end: 1793343600 }));

    await expect(client.readCreative('555000111', USER)).resolves.toMatchObject({
      libraryId: '555000111',
      isActive: false,
    });
  });
});
