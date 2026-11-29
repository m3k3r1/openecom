// What a refresh does with the products that a competitor's creatives lead
// to: which ones it tracks, when it reads them, which changes reach the
// timeline, and what the web app reads back.

import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type RawRecord, rawCreative, rawProduct } from '../../../test/fake-vexqo';
import { DAY_MS, HOUR_MS, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type {
  CompetitorDetail,
  CompetitorResponse,
  CreativeListResponse,
  CreativeSummary,
  ProductListResponse,
  TimelineEntry,
  TimelineResponse,
  TrackedProduct,
} from '../../shared/types';
import { priceObservation, product, timelineEvent } from '../db/schema';
import { updateCompetitor } from './competitors';
import { runRefresh } from './refresh';

const STORE = 'https://north-peak.example';
const PACK = `${STORE}/products/pack`;
const BOTTLE = `${STORE}/products/bottle`;

const [FIRST, SECOND, THIRD] = ['880000000001', '880000000002', '880000000003'] as const;

let tracker: TrackerTest;
let competitorId: string;

beforeEach(async () => {
  tracker = await startTracker();
  competitorId = tracker.follow();
});

afterEach(() => {
  tracker.cleanup();
});

function setLive(records: RawRecord[]): void {
  tracker.fake.setPage(NORTH_PEAK, { live: records });
}

/** A creative of the page that leads to `url`. */
function linking(id: string, url: string): RawRecord {
  return rawCreative({ ...northPeak, id, linkUrl: url });
}

/** A creative of the page that leads to no page of the competitor's store. */
function elsewhere(id: string): RawRecord {
  return rawCreative({ ...northPeak, id, linkUrl: 'https://linktree.example/north-peak' });
}

/** Makes the store sell the product at `url` for `price`. */
function sell(
  url: string,
  price: string,
  extra: { currency?: string; compareAtPrice?: string; available?: boolean } = {},
): void {
  tracker.fake.failProduct(url, null);
  tracker.fake.setProduct(
    rawProduct({
      url,
      currency: extra.currency,
      variants: [{ id: '44000000000901', price, compareAtPrice: extra.compareAtPrice, available: extra.available }],
    }),
  );
}

/** The addresses of the product reads the fake got, oldest first. */
function productReads(): string[] {
  return tracker.fake.requests
    .filter((request) => request.route === 'product')
    .map((request) => String((request.body as { url?: unknown } | null)?.url));
}

/** The competitor's products, by address. */
function products() {
  return tracker.deps.db
    .select()
    .from(product)
    .where(eq(product.competitorId, competitorId))
    .orderBy(asc(product.url))
    .all();
}

function productAt(url: string) {
  const found = products().find((row) => row.url === url);
  if (!found) throw new Error(`No product at ${url}`);
  return found;
}

/** What the checks of one product recorded, oldest first. */
function observations(url: string) {
  return tracker.deps.db
    .select({
      observedAt: priceObservation.observedAt,
      currency: priceObservation.currency,
      lowestPrice: priceObservation.lowestPrice,
      highestPrice: priceObservation.highestPrice,
      compareAtPrice: priceObservation.compareAtPrice,
      available: priceObservation.available,
      state: priceObservation.state,
    })
    .from(priceObservation)
    .where(eq(priceObservation.productId, productAt(url).id))
    .orderBy(asc(priceObservation.observedAt))
    .all();
}

/** The competitor's timeline events about products, oldest first. */
function productEvents() {
  return tracker.deps.db
    .select({
      type: timelineEvent.type,
      url: product.url,
      isBaseline: timelineEvent.isBaseline,
      happenedAt: timelineEvent.happenedAt,
      before: timelineEvent.beforeValue,
      after: timelineEvent.afterValue,
    })
    .from(timelineEvent)
    .innerJoin(product, eq(product.id, timelineEvent.productId))
    .where(eq(timelineEvent.competitorId, competitorId))
    .orderBy(asc(timelineEvent.happenedAt), asc(timelineEvent.type))
    .all();
}

async function timeline(): Promise<TimelineEntry[]> {
  const response = await tracker.send('GET', `/api/competitors/${competitorId}/timeline`);
  expect(response.status).toBe(200);
  return ((await response.json()) as TimelineResponse).events;
}

async function creatives(): Promise<Map<string, CreativeSummary>> {
  const response = await tracker.send('GET', `/api/competitors/${competitorId}/creatives`);
  expect(response.status).toBe(200);
  const listed = ((await response.json()) as CreativeListResponse).creatives;
  return new Map(listed.map((creative) => [creative.libraryId, creative]));
}

async function detail(): Promise<CompetitorDetail> {
  const response = await tracker.send('GET', `/api/competitors/${competitorId}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as CompetitorResponse).competitor;
}

async function listedProducts(): Promise<TrackedProduct[]> {
  const response = await tracker.send('GET', `/api/competitors/${competitorId}/products`);
  expect(response.status).toBe(200);
  return ((await response.json()) as ProductListResponse).products;
}

describe('the products a refresh tracks', () => {
  it('are one product and one read for each refresh, for ten creatives that link to it with different tracking', async () => {
    sell(PACK, '60.00');
    setLive(
      Array.from({ length: 10 }, (_, index) =>
        linking(String(880000000001 + index), `${PACK}?utm_content=creative-${index}&fbclid=click-${index}`),
      ),
    );

    await tracker.refresh(competitorId);

    expect(products().map((row) => row.url)).toEqual([PACK]);
    expect(productReads()).toEqual([PACK]);

    await tracker.refreshNextDay(competitorId);

    expect(products()).toHaveLength(1);
    expect(productReads()).toEqual([PACK, PACK]);
  });

  it('are one product for links that pick a variant, go through a collection or end in a slash', async () => {
    sell(PACK, '60.00');
    setLive([
      linking(FIRST, `${PACK}?variant=44000000000901`),
      linking(SECOND, `${STORE}/collections/autumn/products/pack?variant=44000000000902&utm_source=facebook`),
      linking(THIRD, `${PACK}/`),
    ]);

    await tracker.refresh(competitorId);

    expect(products()).toMatchObject([{ url: PACK, storeDomain: 'north-peak.example', handle: 'pack' }]);
    expect(productReads()).toEqual([PACK]);
  });

  it('leave out the stopped creatives that the first load reads as history: no product, and no read', async () => {
    sell(PACK, '60.00');
    tracker.fake.setPage(NORTH_PEAK, {
      live: [elsewhere(FIRST)],
      stopped: [rawCreative({ ...northPeak, id: SECOND, active: false, linkUrl: PACK })],
    });

    await tracker.refresh(competitorId);

    expect(tracker.creatives(competitorId).get(SECOND)?.state).toBe('stopped');
    expect(products()).toEqual([]);
    expect(productReads()).toEqual([]);
    expect((await creatives()).get(SECOND)?.links).toEqual([{ url: PACK, kind: 'product', product: null }]);
  });

  it('are not read once their creatives have all stopped, and are read again when a running creative links to them', async () => {
    sell(PACK, '60.00');
    setLive([linking(FIRST, PACK), elsewhere(SECOND)]);
    await tracker.refresh(competitorId);
    const firstRun = tracker.ranAt;

    // The library no longer has the first creative, so the run records its stop.
    setLive([elsewhere(SECOND)]);
    await tracker.refreshNextDay(competitorId);

    expect(tracker.creatives(competitorId).get(FIRST)?.state).toBe('stopped');
    expect(productReads()).toEqual([PACK]);
    // It keeps what the last check found.
    expect(productAt(PACK)).toMatchObject({ state: 'available', lowestPrice: '60.00', lastObservedAt: firstRun });

    setLive([elsewhere(SECOND), linking(THIRD, `${PACK}?utm_campaign=winter`)]);
    await tracker.refreshNextDay(competitorId);

    expect(productReads()).toEqual([PACK, PACK]);
    expect(products()).toHaveLength(1);
    expect(productAt(PACK).lastObservedAt).toBe(tracker.ranAt);
  });
});

describe('a check of a product', () => {
  // Two creatives lead to the pack and one to the bottle. The first load has
  // read both products, so every later check is of a run that is no first load.
  beforeEach(async () => {
    sell(PACK, '60.00');
    sell(BOTTLE, '20.00');
    setLive([linking(FIRST, PACK), linking(SECOND, `${PACK}?utm_source=facebook`), linking(THIRD, BOTTLE)]);
    await tracker.refresh(competitorId);
  });

  it('writes an observation and no event the first time it reads a product', async () => {
    const mug = `${STORE}/products/mug`;
    sell(mug, '15.00', { compareAtPrice: '19.00' });
    setLive([...tracker.fake.page(NORTH_PEAK).live, linking('880000000004', mug)]);

    await tracker.refreshNextDay(competitorId);

    expect(observations(mug)).toEqual([
      {
        observedAt: tracker.ranAt,
        currency: 'USD',
        lowestPrice: '15.00',
        highestPrice: '15.00',
        compareAtPrice: '19.00',
        available: true,
        state: 'available',
      },
    ]);
    expect(productAt(mug)).toMatchObject({
      title: 'Product mug',
      state: 'available',
      currency: 'USD',
      lowestPrice: '15.00',
      highestPrice: '15.00',
      compareAtPrice: '19.00',
      available: true,
      lastCheckedAt: tracker.ranAt,
      lastObservedAt: tracker.ranAt,
    });
    expect(productEvents()).toEqual([]);
  });

  it('wrote no event during the first load', () => {
    expect(observations(PACK)).toHaveLength(1);
    expect(observations(BOTTLE)).toHaveLength(1);
    expect(productEvents()).toEqual([]);
  });

  it('writes a price change with both prices when the lowest price differs in the same currency', async () => {
    sell(PACK, '48.00');

    await tracker.refreshNextDay(competitorId);

    expect(productEvents()).toEqual([
      {
        type: 'price_changed',
        url: PACK,
        isBaseline: false,
        happenedAt: tracker.ranAt,
        before: { currency: 'USD', lowestPrice: '60.00' },
        after: { currency: 'USD', lowestPrice: '48.00' },
      },
    ]);
    expect(productAt(PACK)).toMatchObject({ lowestPrice: '48.00', lastObservedAt: tracker.ranAt });
    expect(observations(PACK).map((seen) => seen.lowestPrice)).toEqual(['60.00', '48.00']);
  });

  it('shows a product at 60.00 that a refresh reads at 48.00 as a price change on the timeline, on that day and beside the creatives that link to it', async () => {
    sell(PACK, '48.00');

    await tracker.refreshNextDay(competitorId);

    const entries = await timeline();
    // The newest entry comes first, and the price change is the only news of the day.
    expect(entries.map((entry) => entry.type)).toEqual([
      'price_changed',
      'creative_started',
      'creative_started',
      'creative_started',
    ]);
    const [change] = entries;
    expect(change).toMatchObject({
      type: 'price_changed',
      happenedAt: tracker.ranAt,
      observedAt: tracker.ranAt,
      isBaseline: false,
      creative: null,
      product: { url: PACK, name: 'Product pack', currency: 'USD', lowestPrice: '48.00', state: 'available' },
      change: {
        before: { currency: 'USD', lowestPrice: '60.00' },
        after: { currency: 'USD', lowestPrice: '48.00' },
      },
    });
    // The creative that leads to the bottle is not beside the pack's price change.
    expect(change?.linkedCreatives.map((creative) => creative.libraryId).sort()).toEqual([FIRST, SECOND]);
    // An entry about a creative has no product change, and shows the product its creative leads to.
    const started = entries.find((entry) => entry.creative?.libraryId === THIRD);
    expect(started).toMatchObject({ product: null, change: null, linkedCreatives: [] });
    expect(started?.creative?.links).toMatchObject([
      { kind: 'product', product: { url: BOTTLE, lowestPrice: '20.00' } },
    ]);
  });

  it('reports a change that a later first load finds, because it is measured against an earlier price', async () => {
    // A new country makes the next run a first load again.
    updateCompetitor(tracker.deps.db, tracker.user.workspaceId, competitorId, { country: 'DE' }, tracker.clock.now());
    sell(PACK, '48.00');

    await tracker.refreshNextDay(competitorId);

    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ kind: 'first_load', state: 'complete' });
    expect(productEvents().map((event) => [event.type, event.isBaseline])).toEqual([['price_changed', false]]);
  });

  it('writes an observation and no event when the price comes in another currency', async () => {
    sell(PACK, '55.00', { currency: 'EUR' });

    await tracker.refreshNextDay(competitorId);

    expect(observations(PACK).map((seen) => [seen.currency, seen.lowestPrice])).toEqual([
      ['USD', '60.00'],
      ['EUR', '55.00'],
    ]);
    expect(productAt(PACK)).toMatchObject({ currency: 'EUR', lowestPrice: '55.00' });
    expect(productEvents()).toEqual([]);
  });

  it('takes the first observation in a new currency as the start for the availability too', async () => {
    sell(PACK, '55.00', { currency: 'EUR', available: false });

    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({ currency: 'EUR', state: 'out_of_stock' });
    expect(productEvents()).toEqual([]);
  });

  it('compares a price with the last one in the same currency, also when another currency came between', async () => {
    sell(PACK, '55.00', { currency: 'EUR' });
    await tracker.refreshNextDay(competitorId);
    sell(PACK, '48.00');

    await tracker.refreshNextDay(competitorId);

    expect(productEvents().map((event) => [event.type, event.before, event.after])).toEqual([
      ['price_changed', { currency: 'USD', lowestPrice: '60.00' }, { currency: 'USD', lowestPrice: '48.00' }],
    ]);
  });

  it('writes no event when the price is the same number written another way', async () => {
    sell(PACK, '60.0');

    await tracker.refreshNextDay(competitorId);

    expect(observations(PACK).map((seen) => seen.lowestPrice)).toEqual(['60.00', '60.0']);
    expect(productEvents()).toEqual([]);
  });

  it('records a new compare-at price and writes no event for it', async () => {
    sell(PACK, '60.00', { compareAtPrice: '80.00' });

    await tracker.refreshNextDay(competitorId);

    expect(observations(PACK).map((seen) => seen.compareAtPrice)).toEqual([null, '80.00']);
    expect(productAt(PACK).compareAtPrice).toBe('80.00');
    expect(productEvents()).toEqual([]);
  });

  it('writes an availability change when a product turns unavailable, and another when it returns', async () => {
    sell(PACK, '60.00', { available: false });
    await tracker.refreshNextDay(competitorId);
    const soldOutAt = tracker.ranAt;

    expect(productAt(PACK)).toMatchObject({ state: 'out_of_stock', available: false });
    expect(productEvents()).toEqual([
      {
        type: 'availability_changed',
        url: PACK,
        isBaseline: false,
        happenedAt: soldOutAt,
        before: { available: true, state: 'available' },
        after: { available: false, state: 'out_of_stock' },
      },
    ]);

    sell(PACK, '60.00');
    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({ state: 'available', available: true });
    expect(productEvents().map((event) => [event.type, event.happenedAt, event.before, event.after])).toEqual([
      ['availability_changed', soldOutAt, { available: true, state: 'available' }, expect.anything()],
      [
        'availability_changed',
        tracker.ranAt,
        { available: false, state: 'out_of_stock' },
        { available: true, state: 'available' },
      ],
    ]);
  });

  it('moves a product the store no longer has to removed with one availability change, and writes no second one at the next refresh', async () => {
    tracker.fake.failProduct(PACK, 'removed');
    await tracker.refreshNextDay(competitorId);
    const removedAt = tracker.ranAt;

    expect(productAt(PACK)).toMatchObject({ state: 'removed', lastCheckedAt: removedAt });
    const removal = {
      type: 'availability_changed',
      url: PACK,
      isBaseline: false,
      happenedAt: removedAt,
      before: { available: true, state: 'available' },
      after: { available: false, state: 'removed' },
    };
    expect(productEvents()).toEqual([removal]);

    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({ state: 'removed', lastCheckedAt: tracker.ranAt });
    expect(productEvents()).toEqual([removal]);
  });

  it('writes an availability change when a removed product is back in the store', async () => {
    tracker.fake.failProduct(PACK, 'removed');
    await tracker.refreshNextDay(competitorId);
    sell(PACK, '60.00');

    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({ state: 'available', available: true });
    expect(productEvents().map((event) => [event.type, event.before, event.after])).toEqual([
      ['availability_changed', { available: true, state: 'available' }, { available: false, state: 'removed' }],
      ['availability_changed', { available: false, state: 'removed' }, { available: true, state: 'available' }],
    ]);
  });

  it('writes no event for a product the store could not show, and reads it again at the next refresh', async () => {
    const firstRun = tracker.ranAt;
    tracker.fake.failProduct(PACK, 'store_refused');

    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({
      state: 'unreadable',
      lowestPrice: '60.00',
      lastCheckedAt: tracker.ranAt,
      lastObservedAt: firstRun,
    });
    expect(productEvents()).toEqual([]);
    const readsOfThePack = () => productReads().filter((url) => url === PACK).length;
    expect(readsOfThePack()).toBe(2);

    await tracker.refreshNextDay(competitorId);
    expect(readsOfThePack()).toBe(3);

    // The store shows it again at the price it had, so there is still nothing to tell.
    sell(PACK, '60.00');
    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({ state: 'available', lastObservedAt: tracker.ranAt });
    expect(productEvents()).toEqual([]);
  });

  it('goes on with the other products when the data source fails for one, and reads that one again at the next refresh', async () => {
    sell(PACK, '48.00');
    sell(BOTTLE, '18.00');
    // The first product request of the run fails at the data source.
    tracker.fake.failNext('source_failed', { on: 'product' });

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(productEvents().map((event) => event.type)).toEqual(['price_changed']);
    expect(products().filter((one) => one.state === 'unreadable')).toHaveLength(1);

    await tracker.refreshNextDay(competitorId);

    expect(productEvents().map((event) => event.type)).toEqual(['price_changed', 'price_changed']);
    expect(products().filter((one) => one.state === 'unreadable')).toEqual([]);
  });
});

describe('a store that is not on Shopify', () => {
  const ADDRESSES = ['boots', 'cap', 'mug', 'pack'].map((handle) => `${STORE}/products/${handle}`);

  /** Makes every address answer as a page that holds no Shopify product. */
  function answerAsNoShopifyStore(): void {
    for (const url of ADDRESSES) tracker.fake.failProduct(url, 'not_shopify');
  }

  /** Makes every address answer with a product. */
  function answerWithProducts(): void {
    for (const url of ADDRESSES) sell(url, '30.00');
  }

  beforeEach(() => {
    setLive(ADDRESSES.map((url, index) => linking(String(880000000001 + index), url)));
    answerAsNoShopifyStore();
  });

  it('is marked once three of its addresses answered as no Shopify product and none was ever read, and is asked nothing after that', async () => {
    expect(await detail()).toMatchObject({ storePlatform: 'unknown', missingProductData: null });

    await tracker.refresh(competitorId);

    expect(productReads()).toHaveLength(3);
    expect(tracker.competitor(competitorId).storePlatform).toBe('not_shopify');
    expect(await detail()).toMatchObject({ storePlatform: 'not_shopify', missingProductData: 'store_not_shopify' });
    expect(productEvents()).toEqual([]);

    await tracker.refreshNextDay(competitorId);

    expect(productReads()).toHaveLength(3);
  });

  it('shows its creatives with their start dates and no price or availability, and its detail says product data is read from Shopify stores only', async () => {
    await tracker.refresh(competitorId);

    const entries = await timeline();

    expect(entries.map((entry) => entry.type)).toEqual(ADDRESSES.map(() => 'creative_started'));
    for (const entry of entries) {
      expect(entry.creative?.startedAt).toEqual(expect.any(Number));
      expect(entry.creative?.links).toHaveLength(1);
      const [link] = entry.creative?.links ?? [];
      expect(link).toMatchObject({
        kind: 'product',
        product: { name: null, currency: null, lowestPrice: null, available: null, lastObservedAt: null },
      });
    }
    // The web app words the reason. The code for it is `store_not_shopify`.
    expect((await detail()).missingProductData).toBe('store_not_shopify');
  });

  it('is not marked when it has returned a product, whatever its later answers', async () => {
    answerWithProducts();
    await tracker.refresh(competitorId);
    expect(tracker.competitor(competitorId).storePlatform).toBe('shopify');
    answerAsNoShopifyStore();

    await tracker.refreshNextDay(competitorId);
    await tracker.refreshNextDay(competitorId);

    expect(tracker.competitor(competitorId).storePlatform).toBe('shopify');
    expect((await detail()).missingProductData).toBeNull();
    // Every product is still asked for at every refresh.
    expect(productReads()).toHaveLength(3 * ADDRESSES.length);
    expect(productEvents()).toEqual([]);
  });

  it('has one address tried again a week after it was marked, and stays marked when that answers as before', async () => {
    await tracker.refresh(competitorId);
    expect(productReads()).toHaveLength(3);

    tracker.clock.advance(6 * DAY_MS);
    await tracker.refresh(competitorId);
    expect(productReads()).toHaveLength(3);

    await tracker.refreshNextDay(competitorId);
    expect(productReads()).toHaveLength(4);
    // It is the address that was not asked for before.
    expect(productReads().at(-1)).toBe(ADDRESSES[3]);
    expect(tracker.competitor(competitorId).storePlatform).toBe('not_shopify');

    // The week counts again from that try.
    await tracker.refreshNextDay(competitorId);
    expect(productReads()).toHaveLength(4);
  });

  it('loses its mark when the address tried a week later answers with a product, and its products are read from then on', async () => {
    await tracker.refresh(competitorId);
    answerWithProducts();

    tracker.clock.advance(7 * DAY_MS);
    await tracker.refresh(competitorId);

    expect(tracker.competitor(competitorId).storePlatform).toBe('shopify');
    expect(await detail()).toMatchObject({ storePlatform: 'shopify', missingProductData: null });
    expect(products().map((row) => [row.state, row.lowestPrice])).toEqual(ADDRESSES.map(() => ['available', '30.00']));

    await tracker.refreshNextDay(competitorId);
    expect(productReads()).toHaveLength(3 + 2 * ADDRESSES.length);
  });
});

describe('what the web app reads about products', () => {
  beforeEach(async () => {
    sell(PACK, '60.00', { compareAtPrice: '75.00' });
    sell(BOTTLE, '20.00');
    setLive([linking(FIRST, PACK), linking(SECOND, `${PACK}?utm_source=facebook`), linking(THIRD, BOTTLE)]);
    await tracker.refresh(competitorId);
    sell(PACK, '48.00', { compareAtPrice: '75.00' });
    await tracker.refreshNextDay(competitorId);
  });

  it('gives a creative its product, with the current price and currency', async () => {
    const listed = await creatives();

    expect(listed.get(FIRST)?.links).toEqual([
      {
        url: PACK,
        kind: 'product',
        product: {
          id: expect.any(String),
          url: PACK,
          name: 'Product pack',
          currency: 'USD',
          lowestPrice: '48.00',
          highestPrice: '48.00',
          compareAtPrice: '75.00',
          available: true,
          state: 'available',
          lastObservedAt: tracker.ranAt,
        },
      },
    ]);
    // A link with other tracking leads to the same product.
    expect(listed.get(SECOND)?.links[0]?.product?.id).toBe(listed.get(FIRST)?.links[0]?.product?.id);
  });

  it('lists the products of a competitor with their current values and the count of running creatives that lead to each', async () => {
    // The creative that leads to the bottle stops. The bottle stays on the list.
    setLive([linking(FIRST, PACK), linking(SECOND, `${PACK}?utm_source=facebook`)]);
    await tracker.refreshNextDay(competitorId);

    const listed = await listedProducts();

    expect(listed).toEqual([
      {
        id: expect.any(String),
        url: PACK,
        name: 'Product pack',
        currency: 'USD',
        lowestPrice: '48.00',
        highestPrice: '48.00',
        compareAtPrice: '75.00',
        available: true,
        state: 'available',
        lastObservedAt: tracker.ranAt,
        liveCreatives: 2,
      },
      {
        id: expect.any(String),
        url: BOTTLE,
        name: 'Product bottle',
        currency: 'USD',
        lowestPrice: '20.00',
        highestPrice: '20.00',
        compareAtPrice: null,
        available: true,
        state: 'available',
        lastObservedAt: tracker.ranAt - DAY_MS,
        liveCreatives: 0,
      },
    ]);
  });

  it('answers the list of products with 404 for no session, and for a competitor the workspace does not have', async () => {
    // A request with no session reads the sample set, which has no competitor of a workspace.
    expect((await tracker.send('GET', `/api/competitors/${competitorId}/products`, undefined, null)).status).toBe(404);
    expect((await tracker.send('GET', `/api/competitors/${crypto.randomUUID()}/products`)).status).toBe(404);
  });
});

describe('a run that ends during the product checks', () => {
  const ADDRESSES = ['a', 'b', 'c', 'd', 'e', 'f'].map((handle) => `${STORE}/products/item-${handle}`);

  it('ends as out of credits when the account runs out there and keeps what it wrote, and the next run starts with the rest', async () => {
    for (const url of ADDRESSES) sell(url, '30.00');
    setLive(ADDRESSES.map((url, index) => linking(String(880000000001 + index), url)));
    await tracker.refresh(competitorId);
    // The read of the list holds 10 credits and costs 1. The 9 that are left
    // pay for four product reads at 2 credits each.
    tracker.fake.balance = 10;

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind: 'out_of_credits', creditsNeeded: 2 });
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ state: 'failed', errorKind: 'out_of_credits' });
    const checkedByThisRun = ADDRESSES.filter((url) => observations(url).at(-1)?.observedAt === tracker.ranAt);
    expect(checkedByThisRun).toEqual(ADDRESSES.slice(0, 4));
    expect(products().filter((row) => row.lastCheckedAt === tracker.ranAt)).toHaveLength(4);

    // The next run starts with the two products this one did not reach.
    tracker.fake.balance = 500;
    const readsBefore = productReads().length;
    await tracker.refreshNextDay(competitorId);

    expect(productReads().slice(readsBefore, readsBefore + 2)).toEqual(ADDRESSES.slice(4));
  });

  it('reads no product twice when it was interrupted there and is started again', async () => {
    tracker.cleanup();
    let beforeRequest: ((address: string) => void) | null = null;
    tracker = await startTracker({}, (fake) => (input, init) => {
      beforeRequest?.(input instanceof Request ? input.url : String(input));
      return fake.fetch(input, init);
    });
    competitorId = tracker.follow();
    const [one, two, three] = ADDRESSES as [string, string, string];
    for (const url of [one, two, three]) sell(url, '30.00');
    setLive([linking(FIRST, one), linking(SECOND, two), linking(THIRD, three)]);
    await tracker.refresh(competitorId);
    expect(productReads()).toEqual([one, two, three]);

    // The second run reads the first product, and then the server stops while
    // the run waits for the answer about the second.
    let productRequests = 0;
    beforeRequest = (address) => {
      if (new URL(address).pathname !== '/shopify') return;
      productRequests += 1;
      if (productRequests === 2) tracker.fake.failNext('hang', { on: 'product' });
    };
    tracker.clock.advance(DAY_MS);
    const startedAt = tracker.clock.now();
    void runRefresh(tracker.deps, competitorId, startedAt, { kind: 'schedule' });
    await expect.poll(() => productReads().length).toBe(5);
    beforeRequest = null;

    tracker.clock.advance(HOUR_MS);
    const outcome = await runRefresh(tracker.restarted(), competitorId, tracker.clock.now(), { kind: 'schedule' });

    expect(outcome.state).toBe('complete');
    expect(tracker.runs(competitorId)).toHaveLength(2);
    expect(productReads().slice(5)).toEqual([two, three]);
    expect(observations(one).map((seen) => seen.observedAt)).toEqual([tracker.ranAt, startedAt]);
  });
});
