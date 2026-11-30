// What a refresh does with the products that a competitor's creatives lead
// to: which ones it tracks, when it reads them, which changes reach the
// timeline, and what the web app reads back.

import { asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type RawProductSpec, type RawRecord, rawCreative, rawProduct } from '../../../test/fake-vexqo';
import { DAY_MS, HOUR_MS, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type {
  CompetitorDetail,
  CompetitorResponse,
  CreativeListResponse,
  CreativeSummary,
  ProductDetail,
  ProductDetailResponse,
  ProductListResponse,
  TimelineEntry,
  TimelineResponse,
  TrackedProduct,
} from '../../shared/types';
import { creative, creativeLink, priceObservation, product, timelineEvent } from '../db/schema';
import { updateCompetitor } from './competitors';
import { reclassifyLinks } from './creatives';
import { runRefresh } from './refresh';

const STORE = 'https://north-peak.example';
const PACK = `${STORE}/products/pack`;
const BOTTLE = `${STORE}/products/bottle`;

// The store's internal Shopify address, and a product page of another store.
const INTERNAL_PACK = 'https://north-peak-store.myshopify.com/products/pack';
const OUTLET_STOVE = 'https://gear-outlet.example/products/stove';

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

/** The stored links of the competitor's creatives, by the library id of the creative. */
function storedLinks() {
  return tracker.deps.db
    .select({
      libraryId: creative.libraryId,
      url: creativeLink.destinationUrl,
      kind: creativeLink.kind,
      productId: creativeLink.productId,
    })
    .from(creativeLink)
    .innerJoin(creative, eq(creative.id, creativeLink.creativeId))
    .where(eq(creative.competitorId, competitorId))
    .orderBy(asc(creative.libraryId), asc(creativeLink.position))
    .all();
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

/** The address that reads one product of a competitor. */
function productRoute(productId: string, ofCompetitor = competitorId): string {
  return `/api/competitors/${ofCompetitor}/products/${productId}`;
}

/** One product of the competitor, as the web app reads it. */
async function readProduct(url: string): Promise<ProductDetail> {
  const response = await tracker.send('GET', productRoute(productAt(url).id));
  expect(response.status).toBe(200);
  return ((await response.json()) as ProductDetailResponse).product;
}

/** Makes the store sell the product at `url` with everything `spec` says about it. */
function sellWith(url: string, spec: Omit<RawProductSpec, 'url'>): void {
  tracker.fake.failProduct(url, null);
  tracker.fake.setProduct(rawProduct({ url, ...spec }));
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

describe("a product page on a store's internal Shopify address", () => {
  it('is a product of a competitor whose store is on another domain: it is read at that address and listed with its price', async () => {
    sell(INTERNAL_PACK, '60.00', { compareAtPrice: '75.00' });
    setLive([linking(FIRST, `${INTERNAL_PACK}?variant=44000000000901&utm_source=facebook`), linking(SECOND, OUTLET_STOVE)]);

    await tracker.refresh(competitorId);

    expect(tracker.competitor(competitorId).storeDomain).toBe('north-peak.example');
    expect(storedLinks()).toEqual([
      {
        libraryId: FIRST,
        url: `${INTERNAL_PACK}?variant=44000000000901`,
        kind: 'product',
        productId: productAt(INTERNAL_PACK).id,
      },
      // A product page of any other domain stays another store's, and nothing is read for it.
      { libraryId: SECOND, url: OUTLET_STOVE, kind: 'other_store', productId: null },
    ]);
    expect(productReads()).toEqual([INTERNAL_PACK]);
    expect(products()).toMatchObject([
      { url: INTERNAL_PACK, storeDomain: 'north-peak-store.myshopify.com', handle: 'pack' },
    ]);
    expect(await listedProducts()).toMatchObject([
      {
        url: INTERNAL_PACK,
        name: 'Product pack',
        currency: 'USD',
        lowestPrice: '60.00',
        compareAtPrice: '75.00',
        state: 'available',
        liveCreatives: 1,
      },
    ]);
    expect((await creatives()).get(FIRST)?.links[0]?.product).toMatchObject({ url: INTERNAL_PACK, lowestPrice: '60.00' });
    expect((await creatives()).get(SECOND)?.links).toEqual([{ url: OUTLET_STOVE, kind: 'other_store', product: null }]);
    // The store answered with a product, so it is known to be on Shopify.
    expect((await detail()).storePlatform).toBe('shopify');
  });

  it('is a product of a competitor that has no store', async () => {
    const withNoStore = tracker.follow({ pageId: '700100200556', pageName: 'North Peak Outlet', store: undefined });
    sell(INTERNAL_PACK, '60.00');
    tracker.fake.setPage('700100200556', {
      live: [rawCreative({ pageId: '700100200556', pageName: 'North Peak Outlet', id: FIRST, linkUrl: INTERNAL_PACK })],
    });

    await tracker.refresh(withNoStore);

    expect(tracker.competitor(withNoStore).storeDomain).toBeNull();
    expect(productReads()).toEqual([INTERNAL_PACK]);
    const response = await tracker.send('GET', `/api/competitors/${withNoStore}/products`);
    expect(((await response.json()) as ProductListResponse).products).toMatchObject([
      { url: INTERNAL_PACK, lowestPrice: '60.00', liveCreatives: 1 },
    ]);
  });
});

describe('the stored links of a competitor', () => {
  it('are re-classed at once when the store address changes, and a link that is no product link any more loses its product', async () => {
    sell(PACK, '60.00');
    sell(OUTLET_STOVE, '35.00');
    setLive([linking(FIRST, PACK), linking(SECOND, OUTLET_STOVE), linking(THIRD, `${STORE}/collections/autumn`)]);
    await tracker.refresh(competitorId);
    const pack = productAt(PACK).id;
    expect(storedLinks().map((link) => [link.libraryId, link.kind, link.productId])).toEqual([
      [FIRST, 'product', pack],
      [SECOND, 'other_store', null],
      [THIRD, 'not_product', null],
    ]);
    const requestsBefore = tracker.fake.requests.length;

    const changed = await tracker.send('PATCH', `/api/competitors/${competitorId}`, { store: 'gear-outlet.example' });

    expect(changed.status).toBe(200);
    expect(storedLinks().map((link) => [link.libraryId, link.kind, link.productId])).toEqual([
      [FIRST, 'other_store', null],
      [SECOND, 'product', null],
      [THIRD, 'other_store', null],
    ]);
    const listed = await creatives();
    expect(listed.get(FIRST)?.links).toEqual([{ url: PACK, kind: 'other_store', product: null }]);
    expect(listed.get(SECOND)?.links).toEqual([{ url: OUTLET_STOVE, kind: 'product', product: null }]);
    // Changing the address asks the data source nothing.
    expect(tracker.fake.requests).toHaveLength(requestsBefore);

    // The next refresh reads the product of the link that became a product link, and no other.
    await tracker.refreshNextDay(competitorId);

    expect(productReads()).toEqual([PACK, OUTLET_STOVE]);
    expect((await creatives()).get(SECOND)?.links[0]?.product).toMatchObject({
      url: OUTLET_STOVE,
      lowestPrice: '35.00',
      state: 'available',
    });
    // The pack keeps what the last check found, with no running creative that leads to it.
    expect(await listedProducts()).toMatchObject([
      { url: OUTLET_STOVE, lowestPrice: '35.00', liveCreatives: 1 },
      { url: PACK, lowestPrice: '60.00', liveCreatives: 0 },
    ]);
  });

  it('stay as they are when a change of the competitor leaves the store address as it was', async () => {
    sell(PACK, '60.00');
    setLive([linking(FIRST, PACK)]);
    await tracker.refresh(competitorId);
    const before = storedLinks();

    await tracker.send('PATCH', `/api/competitors/${competitorId}`, { name: 'North Peak Outdoor', store: 'www.north-peak.example' });

    expect(storedLinks()).toEqual(before);
  });

  it('are re-classed by a refresh when they were stored with a wrong kind, and the same run reads their products', async () => {
    sell(PACK, '60.00');
    sell(INTERNAL_PACK, '45.00');
    setLive([linking(FIRST, PACK), linking(SECOND, INTERNAL_PACK), linking(THIRD, OUTLET_STOVE)]);
    await tracker.refresh(competitorId);
    // What an older rule and an older store address left behind: every link
    // of the store as another store's with no product, and a link to another
    // store as a product link with a product.
    const { db } = tracker.deps;
    const outlet = db
      .insert(product)
      .values({
        competitorId,
        workspaceId: tracker.user.workspaceId,
        url: OUTLET_STOVE,
        storeDomain: 'gear-outlet.example',
        handle: 'stove',
      })
      .returning({ id: product.id })
      .get();
    db.update(creativeLink).set({ kind: 'other_store', productId: null }).run();
    db.update(creativeLink)
      .set({ kind: 'product', productId: outlet.id })
      .where(eq(creativeLink.destinationUrl, OUTLET_STOVE))
      .run();
    db.delete(product).where(eq(product.url, PACK)).run();
    db.delete(product).where(eq(product.url, INTERNAL_PACK)).run();
    expect(storedLinks().map((link) => [link.libraryId, link.kind, link.productId])).toEqual([
      [FIRST, 'other_store', null],
      [SECOND, 'other_store', null],
      [THIRD, 'product', outlet.id],
    ]);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(storedLinks().map((link) => [link.libraryId, link.kind, link.productId])).toEqual([
      [FIRST, 'product', productAt(PACK).id],
      [SECOND, 'product', productAt(INTERNAL_PACK).id],
      [THIRD, 'other_store', null],
    ]);
    // The first load read the two products of the store, and this run read them again. The outlet's is never read.
    expect(productReads()).toEqual([INTERNAL_PACK, PACK, INTERNAL_PACK, PACK]);
    expect(await listedProducts()).toMatchObject([
      { url: INTERNAL_PACK, lowestPrice: '45.00', state: 'available', lastObservedAt: tracker.ranAt, liveCreatives: 1 },
      { url: PACK, lowestPrice: '60.00', state: 'available', lastObservedAt: tracker.ranAt, liveCreatives: 1 },
      { url: OUTLET_STOVE, lowestPrice: null, state: 'unknown', liveCreatives: 0 },
    ]);
  });

  it('are re-classed also by a run that the data source turns down at its first request', async () => {
    setLive([linking(FIRST, INTERNAL_PACK)]);
    await tracker.refresh(competitorId);
    tracker.deps.db.update(creativeLink).set({ kind: 'other_store', productId: null }).run();
    tracker.fake.failNext('source_failed');

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('failed');
    expect(storedLinks().map((link) => link.kind)).toEqual(['product']);
  });

  it('are written only where the kind differs: a second pass changes nothing', async () => {
    sell(PACK, '60.00');
    setLive([linking(FIRST, PACK), linking(SECOND, INTERNAL_PACK), linking(THIRD, OUTLET_STOVE)]);
    await tracker.refresh(competitorId);
    const { db } = tracker.deps;
    const row = tracker.competitor(competitorId);
    db.update(creativeLink).set({ kind: 'other_store' }).where(eq(creativeLink.destinationUrl, INTERNAL_PACK)).run();
    const before = storedLinks();

    expect(reclassifyLinks(db, row)).toBe(1);
    expect(reclassifyLinks(db, row)).toBe(0);

    // The link that was right keeps its product.
    expect(storedLinks()).toEqual(
      before.map((link) => (link.url === INTERNAL_PACK ? { ...link, kind: 'product' } : link)),
    );
    expect(storedLinks().find((link) => link.url === PACK)?.productId).toBe(productAt(PACK).id);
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
        brand: 'Fixture Trail Co',
        productType: null,
        variantCount: 1,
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
        brand: 'Fixture Trail Co',
        productType: null,
        variantCount: 1,
      },
    ]);
  });

  it('answers the list of products with 404 for no session, and for a competitor the workspace does not have', async () => {
    // A request with no session reads the sample set, which has no competitor of a workspace.
    expect((await tracker.send('GET', `/api/competitors/${competitorId}/products`, undefined, null)).status).toBe(404);
    expect((await tracker.send('GET', `/api/competitors/${crypto.randomUUID()}/products`)).status).toBe(404);
  });
});

describe('what a check keeps of a product', () => {
  // The pack as an ordinary Shopify storefront answers about it.
  const HARBOUR_PACK: Omit<RawProductSpec, 'url'> = {
    name: 'Harbour Pack 30L',
    brand: 'North Peak Supply',
    type: 'Packs',
    description: '<p>A 30 litre pack for a <b>weekend</b> away.</p><p>It weighs 900 grams.</p>',
    tags: ['pack', 'weekend'],
    options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
    images: [`${STORE}/cdn/pack-fern.jpg`, `${STORE}/cdn/pack-ink.jpg`],
    variants: [
      { id: '44000000000901', title: 'Fern', sku: 'NP-HP30-FERN', price: '120.00', compareAtPrice: '150.00' },
      { id: '44000000000902', title: 'Ink', sku: 'NP-HP30-INK', price: '125.00', available: false },
    ],
  };

  beforeEach(() => {
    setLive([linking(FIRST, PACK)]);
  });

  it('is the brand, the type, the tags, the options, the variants, the images and the description as plain text', async () => {
    sellWith(PACK, HARBOUR_PACK);

    await tracker.refresh(competitorId);

    expect(productAt(PACK)).toMatchObject({
      title: 'Harbour Pack 30L',
      brand: 'North Peak Supply',
      productType: 'Packs',
      description: 'A 30 litre pack for a weekend away.\nIt weighs 900 grams.',
      tags: ['pack', 'weekend'],
      options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
      variants: [
        {
          id: '44000000000901',
          title: 'Fern',
          sku: 'NP-HP30-FERN',
          price: '120.00',
          compareAtPrice: '150.00',
          available: true,
          inventoryQuantity: null,
        },
        {
          id: '44000000000902',
          title: 'Ink',
          sku: 'NP-HP30-INK',
          price: '125.00',
          compareAtPrice: null,
          available: false,
          inventoryQuantity: null,
        },
      ],
      variantCount: 2,
      imageUrls: [`${STORE}/cdn/pack-fern.jpg`, `${STORE}/cdn/pack-ink.jpg`],
      // An ordinary storefront publishes no rating.
      rating: null,
      reviewCount: null,
    });
  });

  it('is also the quantity of each variant and the rating, for a store with a storefront of its own', async () => {
    sellWith(PACK, {
      shape: 'custom',
      name: 'Harbour Pack 30L',
      type: 'Packs',
      rating: 4.6,
      reviewCount: 128,
      variants: [
        { id: '44000000000901', title: 'S', sku: 'NP-HP30-S', price: '120.00', inventoryQuantity: 14 },
        { id: '44000000000902', title: 'M', sku: 'NP-HP30-M', price: '120.00', available: false, inventoryQuantity: 0 },
      ],
    });

    await tracker.refresh(competitorId);

    expect(productAt(PACK)).toMatchObject({
      state: 'available',
      lowestPrice: '120.00',
      productType: 'Packs',
      // A store of this kind lists no tags and no options.
      tags: [],
      options: [],
      variants: [
        { title: 'S', sku: 'NP-HP30-S', price: '120.00', available: true, inventoryQuantity: 14 },
        { title: 'M', sku: 'NP-HP30-M', price: '120.00', available: false, inventoryQuantity: 0 },
      ],
      variantCount: 2,
      rating: 4.6,
      reviewCount: 128,
    });
  });

  it('is replaced by what the next read finds', async () => {
    sellWith(PACK, HARBOUR_PACK);
    await tracker.refresh(competitorId);

    // The store drops a colour, a tag and its images, and names another brand.
    sellWith(PACK, {
      name: 'Harbour Pack 30L',
      brand: 'North Peak',
      tags: ['pack'],
      variants: [{ id: '44000000000901', title: 'Fern', sku: 'NP-HP30-FERN', price: '120.00' }],
    });
    await tracker.refreshNextDay(competitorId);

    const kept = productAt(PACK);
    expect(kept).toMatchObject({
      brand: 'North Peak',
      productType: null,
      description: null,
      tags: ['pack'],
      options: [],
      variantCount: 1,
      imageUrls: [],
    });
    expect(kept.variants?.map((variant) => variant.title)).toEqual(['Fern']);
  });

  it('stays as the last read left it when a later check reads nothing', async () => {
    sellWith(PACK, HARBOUR_PACK);
    await tracker.refresh(competitorId);
    tracker.fake.failProduct(PACK, 'store_refused');

    await tracker.refreshNextDay(competitorId);

    expect(productAt(PACK)).toMatchObject({
      state: 'unreadable',
      brand: 'North Peak Supply',
      tags: ['pack', 'weekend'],
      variantCount: 2,
    });
  });

  it('is at most 250 variants, 12 images, 100 tags and 4,000 characters of description, however much the store lists', async () => {
    sellWith(PACK, {
      description: 'Warm and dry all day. '.repeat(400),
      tags: Array.from({ length: 130 }, (_, index) => `tag-${index + 1}`),
      options: [{ name: 'Size', values: Array.from({ length: 260 }, (_, index) => `Size ${index + 1}`) }],
      images: Array.from({ length: 30 }, (_, index) => `${STORE}/cdn/pack-${index + 1}.jpg`),
      variants: Array.from({ length: 260 }, (_, index) => ({
        id: String(44000000001000 + index),
        title: `Size ${index + 1}`,
        price: '120.00',
      })),
    });

    await tracker.refresh(competitorId);

    const kept = productAt(PACK);
    expect(kept.variants).toHaveLength(250);
    expect(kept.variants?.at(-1)?.title).toBe('Size 250');
    // The number the store listed stays, so the app can say that it kept the first ones.
    expect(kept.variantCount).toBe(260);
    expect(kept.imageUrls).toHaveLength(12);
    expect(kept.imageUrls?.at(-1)).toBe(`${STORE}/cdn/pack-12.jpg`);
    expect(kept.tags).toHaveLength(100);
    expect(kept.tags?.at(-1)).toBe('tag-100');
    expect(kept.options?.[0]?.values).toHaveLength(100);
    expect(kept.description).toHaveLength(4000);
    // A description that was cut says so with its last character.
    expect(kept.description?.endsWith('…')).toBe(true);
    expect(kept.description?.startsWith('Warm and dry all day. Warm and dry')).toBe(true);
  });

  it('cuts a text that is far too long for what it is, and leaves out an address or a price that is', async () => {
    const long = 'x'.repeat(5000);
    sellWith(PACK, {
      brand: long,
      type: long,
      tags: [long, 'pack'],
      options: [{ name: long, values: [long] }],
      images: [`${STORE}/cdn/${long}.jpg`, `${STORE}/cdn/pack.jpg`],
      variants: [{ id: '44000000000901', title: long, sku: long, price: '120.00', compareAtPrice: '9'.repeat(60) }],
    });

    await tracker.refresh(competitorId);

    const kept = productAt(PACK);
    for (const cut of [
      kept.brand,
      kept.productType,
      kept.tags?.[0],
      kept.options?.[0]?.name,
      kept.options?.[0]?.values[0],
      kept.variants?.[0]?.title,
      kept.variants?.[0]?.sku,
    ]) {
      expect(cut).toHaveLength(200);
      expect(cut?.endsWith('…')).toBe(true);
    }
    expect(kept.tags).toEqual([expect.any(String), 'pack']);
    expect(kept.imageUrls).toEqual([`${STORE}/cdn/pack.jpg`]);
    expect(kept.variants?.[0]).toMatchObject({ price: '120.00', compareAtPrice: null });
    // All of it together stays far below a megabyte.
    expect(JSON.stringify(kept).length).toBeLessThan(20_000);
  });

  it('keeps only web addresses as images, each once, and reads one with no scheme as https', async () => {
    const product = rawProduct({ url: PACK, variants: [{ id: '44000000000901', price: '120.00' }] });
    product.images = [
      '//cdn.north-peak.example/files/pack-fern.jpg',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      'not an address',
      `${STORE}/cdn/pack-ink.jpg`,
      `${STORE}/cdn/pack-ink.jpg`,
      'http://north-peak.example/cdn/pack-old.jpg',
    ];
    tracker.fake.setProduct(product);

    await tracker.refresh(competitorId);

    expect(productAt(PACK).imageUrls).toEqual([
      'https://cdn.north-peak.example/files/pack-fern.jpg',
      `${STORE}/cdn/pack-ink.jpg`,
      'http://north-peak.example/cdn/pack-old.jpg',
    ]);
  });
});

describe('one product, as the web app reads it', () => {
  beforeEach(async () => {
    sellWith(PACK, {
      name: 'Harbour Pack 30L',
      brand: 'North Peak Supply',
      type: 'Packs',
      description: 'A 30 litre pack for a weekend away.',
      tags: ['pack', 'weekend'],
      options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
      images: [`${STORE}/cdn/pack-fern.jpg`],
      variants: [
        { id: '44000000000901', title: 'Fern', sku: 'NP-HP30-FERN', price: '60.00', compareAtPrice: '75.00' },
        { id: '44000000000902', title: 'Ink', sku: 'NP-HP30-INK', price: '64.00', available: false },
      ],
    });
    sell(BOTTLE, '20.00');
    setLive([linking(FIRST, PACK), linking(SECOND, `${PACK}?utm_source=facebook`), linking(THIRD, BOTTLE)]);
    await tracker.refresh(competitorId);
  });

  it('comes with what the list gives, what the store says about it, its price history newest first and its creatives, the running ones first', async () => {
    const firstRun = tracker.ranAt;
    // The second refresh finds a lower price.
    sell(PACK, '48.00', { compareAtPrice: '75.00' });
    await tracker.refreshNextDay(competitorId);
    const secondRun = tracker.ranAt;
    // The third finds the first creative gone from the library, and records its stop.
    setLive([linking(SECOND, `${PACK}?utm_source=facebook`), linking(THIRD, BOTTLE)]);
    await tracker.refreshNextDay(competitorId);

    const read = await readProduct(PACK);

    const listed = (await listedProducts()).find((one) => one.url === PACK);
    if (!listed) throw new Error('The pack is not on the list');
    expect(read).toMatchObject(listed);
    expect(read).toMatchObject({
      name: 'Product pack',
      currency: 'USD',
      lowestPrice: '48.00',
      compareAtPrice: '75.00',
      state: 'available',
      lastObservedAt: tracker.ranAt,
      lastCheckedAt: tracker.ranAt,
      liveCreatives: 1,
      // The last read replaced what the first one kept.
      brand: 'Fixture Trail Co',
      productType: null,
      variantCount: 1,
      details: {
        description: null,
        tags: [],
        options: [],
        variants: [
          {
            id: '44000000000901',
            title: 'Default Title',
            sku: 'SKU-44000000000901',
            price: '48.00',
            compareAtPrice: '75.00',
            available: true,
            inventoryQuantity: null,
          },
        ],
        images: [],
        rating: null,
        reviewCount: null,
      },
    });

    expect(read.priceHistory).toEqual([
      {
        observedAt: tracker.ranAt,
        currency: 'USD',
        lowestPrice: '48.00',
        highestPrice: '48.00',
        compareAtPrice: '75.00',
        available: true,
        state: 'available',
      },
      {
        observedAt: secondRun,
        currency: 'USD',
        lowestPrice: '48.00',
        highestPrice: '48.00',
        compareAtPrice: '75.00',
        available: true,
        state: 'available',
      },
      {
        observedAt: firstRun,
        currency: 'USD',
        lowestPrice: '60.00',
        highestPrice: '64.00',
        compareAtPrice: '75.00',
        available: true,
        state: 'available',
      },
    ]);
    expect(read.priceHistoryTotal).toBe(3);

    const listedCreatives = await creatives();
    expect(read.linkedCreatives).toEqual({
      live: [listedCreatives.get(SECOND)],
      liveTotal: 1,
      stopped: [listedCreatives.get(FIRST)],
      stoppedTotal: 1,
    });
    expect(read.linkedCreatives.live[0]?.state).toBe('live');
    expect(read.linkedCreatives.stopped[0]?.state).toBe('stopped');
  });

  it('comes with the details the store gave, cut as they are kept', async () => {
    const read = await readProduct(PACK);

    expect(read).toMatchObject({
      name: 'Harbour Pack 30L',
      lowestPrice: '60.00',
      highestPrice: '64.00',
      brand: 'North Peak Supply',
      productType: 'Packs',
      variantCount: 2,
      liveCreatives: 2,
    });
    expect(read.details).toEqual({
      description: 'A 30 litre pack for a weekend away.',
      tags: ['pack', 'weekend'],
      options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
      variants: [
        {
          id: '44000000000901',
          title: 'Fern',
          sku: 'NP-HP30-FERN',
          price: '60.00',
          compareAtPrice: '75.00',
          available: true,
          inventoryQuantity: null,
        },
        {
          id: '44000000000902',
          title: 'Ink',
          sku: 'NP-HP30-INK',
          price: '64.00',
          compareAtPrice: null,
          available: false,
          inventoryQuantity: null,
        },
      ],
      images: [`${STORE}/cdn/pack-fern.jpg`],
      rating: null,
      reviewCount: null,
    });
    expect(read.linkedCreatives).toMatchObject({ liveTotal: 2, stoppedTotal: 0, stopped: [] });
    expect(read.linkedCreatives.live.map((creative) => creative.libraryId)).toEqual([FIRST, SECOND]);
  });

  it('says that the details are not known for a product whose last read stored none, with no error', async () => {
    // A product that was read when a read kept its price and nothing else of what the store says.
    tracker.deps.db
      .update(product)
      .set({
        brand: null,
        productType: null,
        description: null,
        tags: null,
        options: null,
        variants: null,
        variantCount: null,
        imageUrls: null,
        rating: null,
        reviewCount: null,
      })
      .where(eq(product.url, PACK))
      .run();

    const read = await readProduct(PACK);

    expect(read).toMatchObject({
      name: 'Harbour Pack 30L',
      lowestPrice: '60.00',
      state: 'available',
      brand: null,
      productType: null,
      variantCount: null,
      details: null,
      liveCreatives: 2,
    });
    expect(read.priceHistory).toHaveLength(1);
    expect((await listedProducts())[0]).toMatchObject({ url: PACK, brand: null, productType: null, variantCount: null });

    // Its next read fills them in.
    await tracker.refreshNextDay(competitorId);

    expect((await readProduct(PACK)).details?.tags).toEqual(['pack', 'weekend']);
  });

  it('comes with no price, no details and no history for a product that no check has read', async () => {
    const mug = `${STORE}/products/mug`;
    tracker.fake.failProduct(mug, 'not_shopify');
    setLive([...tracker.fake.page(NORTH_PEAK).live, linking('880000000004', mug)]);
    await tracker.refreshNextDay(competitorId);

    const read = await readProduct(mug);

    expect(read).toMatchObject({
      url: mug,
      name: null,
      lowestPrice: null,
      state: 'not_shopify',
      lastObservedAt: null,
      lastCheckedAt: tracker.ranAt,
      brand: null,
      variantCount: null,
      details: null,
      priceHistory: [],
      priceHistoryTotal: 0,
      liveCreatives: 1,
    });
    expect(read.linkedCreatives.live.map((creative) => creative.libraryId)).toEqual(['880000000004']);
  });

  it('shows the check that found the product removed in its history, and keeps the last values and details', async () => {
    tracker.fake.failProduct(PACK, 'removed');
    await tracker.refreshNextDay(competitorId);

    const read = await readProduct(PACK);

    expect(read).toMatchObject({ state: 'removed', lowestPrice: '60.00', brand: 'North Peak Supply' });
    expect(read.priceHistory.map((seen) => [seen.state, seen.lowestPrice])).toEqual([
      ['removed', null],
      ['available', '60.00'],
    ]);
  });

  it('cuts a long history and long lists of creatives, and says how many there are', async () => {
    const { db } = tracker.deps;
    const pack = productAt(PACK);
    const base = tracker.ranAt;
    // 129 more checks, an hour apart, the newest last.
    db.insert(priceObservation)
      .values(
        Array.from({ length: 129 }, (_, index) => ({
          productId: pack.id,
          observedAt: base + (index + 1) * HOUR_MS,
          currency: 'USD',
          lowestPrice: `${60 + index}.00`,
          highestPrice: `${60 + index}.00`,
          available: true,
          state: 'available' as const,
        })),
      )
      .run();
    // 40 more running creatives and 45 stopped ones that lead to the pack. The first of them leads to it twice.
    const added = db
      .insert(creative)
      .values(
        Array.from({ length: 85 }, (_, index) => ({
          competitorId,
          workspaceId: tracker.user.workspaceId,
          libraryId: String(990000000001 + index),
          state: index < 40 ? ('live' as const) : ('stopped' as const),
          // Each one started a day after the one before it.
          startedAt: base + index * DAY_MS,
          firstSeenAt: base,
          lastSeenAt: base,
        })),
      )
      .returning({ id: creative.id })
      .all();
    db.insert(creativeLink)
      .values(
        added.flatMap(({ id }, index) => [
          { creativeId: id, position: 0, destinationUrl: PACK, kind: 'product' as const, productId: pack.id },
          ...(index === 0
            ? [{ creativeId: id, position: 1, destinationUrl: `${PACK}?variant=2`, kind: 'product' as const, productId: pack.id }]
            : []),
        ]),
      )
      .run();

    const read = await readProduct(PACK);

    expect(read.priceHistoryTotal).toBe(130);
    expect(read.priceHistory).toHaveLength(100);
    expect(read.priceHistory[0]?.lowestPrice).toBe('188.00');
    expect(read.priceHistory.map((seen) => seen.observedAt)).toEqual(
      read.priceHistory.map((seen) => seen.observedAt).sort((a, b) => b - a),
    );

    // The two creatives of the refresh and the 40 that were added.
    expect(read.liveCreatives).toBe(42);
    expect(read.linkedCreatives.liveTotal).toBe(42);
    expect(read.linkedCreatives.stoppedTotal).toBe(45);
    expect(read.linkedCreatives.live).toHaveLength(30);
    expect(read.linkedCreatives.stopped).toHaveLength(30);
    // The ones that started last come first, and none comes twice.
    expect(read.linkedCreatives.live[0]?.libraryId).toBe('990000000040');
    expect(read.linkedCreatives.stopped[0]?.libraryId).toBe('990000000085');
    const shown = [...read.linkedCreatives.live, ...read.linkedCreatives.stopped].map((one) => one.id);
    expect(new Set(shown).size).toBe(shown.length);
    expect(read.linkedCreatives.live.every((one) => one.state === 'live')).toBe(true);
    expect(read.linkedCreatives.stopped.every((one) => one.state === 'stopped')).toBe(true);
  });

  it('counts a creative that waits for its lookup among the running ones', async () => {
    tracker.deps.db.update(creative).set({ state: 'missing' }).where(eq(creative.libraryId, FIRST)).run();

    const read = await readProduct(PACK);

    expect(read.linkedCreatives).toMatchObject({ liveTotal: 2, stoppedTotal: 0 });
    expect(read.liveCreatives).toBe(2);
  });

  it('answers 404 for a product of another competitor of the same workspace, and for an id that is no product', async () => {
    const other = tracker.follow({ pageId: '700100200556', pageName: 'North Peak Outlet', store: 'gear-outlet.example' });
    sell(OUTLET_STOVE, '35.00');
    tracker.fake.setPage('700100200556', {
      live: [rawCreative({ pageId: '700100200556', pageName: 'North Peak Outlet', id: '880000000009', linkUrl: OUTLET_STOVE })],
    });
    await tracker.refresh(other);
    const stove = tracker.deps.db.select().from(product).where(eq(product.url, OUTLET_STOVE)).get();
    if (!stove) throw new Error('The outlet has no product');
    const pack = productAt(PACK);

    // Each product is found under its own competitor.
    expect((await tracker.send('GET', productRoute(stove.id, other))).status).toBe(200);
    expect((await tracker.send('GET', productRoute(pack.id))).status).toBe(200);

    for (const address of [
      productRoute(stove.id),
      productRoute(pack.id, other),
      productRoute(crypto.randomUUID()),
      productRoute(pack.id, crypto.randomUUID()),
    ]) {
      const response = await tracker.send('GET', address);
      expect(response.status, address).toBe(404);
      expect(((await response.json()) as { code: string }).code, address).toBe('NOT_FOUND');
    }
  });

  it('answers 404 to a request with no session, which reads the sample set', async () => {
    const response = await tracker.send('GET', productRoute(productAt(PACK).id), undefined, null);

    expect(response.status).toBe(404);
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
