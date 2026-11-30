// The sample set: what it holds, who reads it through the read routes, and
// that nobody can change it.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { findViolations } from '../../../scripts/check-names';
import { rawCreative, rawPageInfo, rawProduct } from '../../../test/fake-vexqo';
import { createTestDeps, giveVexqoKey, signUp, type TestDeps } from '../../../test/helpers';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type {
  ApiError,
  CompetitorAddedResponse,
  CompetitorDetail,
  CompetitorListResponse,
  CompetitorResponse,
  CompetitorSummary,
  CreativeGroupListResponse,
  CreativeListResponse,
  CreativeSummary,
  CreativeVersionsResponse,
  PageDetails,
  ProductDetail,
  ProductDetailResponse,
  ProductListResponse,
  TimelineEntry,
  TimelineResponse,
  TrackedProduct,
} from '../../shared/types';
import { createApp } from '../app';
import { sampleData, weekCountsOf } from './data';

type App = ReturnType<typeof createApp>;
type Headers = Record<string, string>;

const DAY_MS = 24 * 60 * 60 * 1000;

// The sample competitors, in the order the watchlist shows them.
const SAMPLE_IDS = ['sample-brassfinch', 'sample-pellwick', 'sample-tarnfell'];

const PUBLIC_FOLDER = join(import.meta.dirname, '../../web/public');

/** Everything the read routes answer about one competitor. */
interface StoreRead {
  detail: CompetitorDetail;
  timeline: TimelineResponse;
  creatives: CreativeSummary[];
  products: TrackedProduct[];
  /** Each product of the list, read by itself, in the order of the list. */
  opened: ProductDetail[];
  /** The creatives with the versions of a creative put together. */
  grouped: CreativeGroupListResponse;
  /** The group of the lead of each of those groups, in their order. */
  versions: CreativeVersionsResponse[];
}

/** Everything the eight read routes answer to one reader. */
interface Watchlist {
  competitors: CompetitorSummary[];
  stores: StoreRead[];
}

async function get<Answer>(app: App, path: string, headers: Headers = {}): Promise<Answer> {
  const response = await app.request(path, { headers });
  expect(response.status, path).toBe(200);
  return (await response.json()) as Answer;
}

/** Reads the watchlist and then every competitor on it. With no headers it reads as a visitor with no session. */
async function readAll(app: App, headers: Headers = {}): Promise<Watchlist> {
  const { competitors } = await get<CompetitorListResponse>(app, '/api/competitors', headers);
  const stores: StoreRead[] = [];
  for (const { id } of competitors) {
    const address = `/api/competitors/${id}`;
    const { products } = await get<ProductListResponse>(app, `${address}/products`, headers);
    const opened: ProductDetail[] = [];
    for (const product of products) {
      const read = await get<ProductDetailResponse>(app, `${address}/products/${product.id}`, headers);
      opened.push(read.product);
    }
    const grouped = await get<CreativeGroupListResponse>(app, `${address}/creatives/groups`, headers);
    const versions: CreativeVersionsResponse[] = [];
    for (const { lead } of grouped.groups) {
      versions.push(await get<CreativeVersionsResponse>(app, `${address}/creatives/${lead.id}/versions`, headers));
    }
    stores.push({
      grouped,
      versions,
      detail: (await get<CompetitorResponse>(app, address, headers)).competitor,
      timeline: await get<TimelineResponse>(app, `${address}/timeline`, headers),
      creatives: (await get<CreativeListResponse>(app, `${address}/creatives`, headers)).creatives,
      products,
      opened,
    });
  }
  return { competitors, stores };
}

async function send(app: App, method: string, path: string, body?: unknown, headers: Headers = {}): Promise<Response> {
  return app.request(path, {
    method,
    headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** The status and the code of a request that was turned down. */
async function refusal(response: Response): Promise<{ status: number; code: string }> {
  return { status: response.status, code: ((await response.json()) as ApiError).code };
}

// A product and a creative of the sample set, and the competitor they belong to.
const SAMPLE_TENT = 'sample-tarnfell-product-drift-2p-tent';
const SAMPLE_TENT_SALE = 'sample-tarnfell-creative-09';
const SAMPLE_TENT_STORE = 'sample-tarnfell';

/**
 * The eight addresses that read one competitor: the six of the competitor,
 * one product of it and the versions of one creative of it.
 */
function readAddresses(id: string, productId = SAMPLE_TENT, creativeId = SAMPLE_TENT_SALE): string[] {
  const address = `/api/competitors/${id}`;
  return [
    address,
    `${address}/timeline`,
    `${address}/creatives`,
    `${address}/creatives/groups`,
    `${address}/creatives/${creativeId}/versions`,
    `${address}/products`,
    `${address}/products/${productId}`,
  ];
}

/** Every creative a reader was shown: on the lists, on the timelines and with the products. */
function creativesOf(read: Watchlist): CreativeSummary[] {
  return read.stores.flatMap((store) => [
    ...store.creatives,
    ...store.timeline.events.flatMap((entry) => [
      ...(entry.creative ? [entry.creative] : []),
      ...entry.linkedCreatives,
    ]),
    ...store.opened.flatMap((product) => [...product.linkedCreatives.live, ...product.linkedCreatives.stopped]),
    ...store.grouped.groups.map((group) => group.lead),
    ...store.versions.flatMap((group) => group.members),
  ]);
}

/**
 * The type of every value of an object, to compare two objects of one kind
 * by: `text`, `number`, `flag` or `list`, and `null` where there is none.
 */
function valueTypes(value: object): Record<string, string> {
  const typeOf = (one: unknown) =>
    Array.isArray(one) ? 'list' : one === null ? 'null' : typeof one === 'boolean' ? 'flag' : typeof one;
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, typeOf(one)]));
}

/**
 * The type of every value of a creative that the library gives beyond its
 * words and files, so two creatives can be compared by it.
 */
function libraryFactTypes(creative: CreativeSummary): Record<string, string> {
  const { versionCount, format, reachedCountries } = creative;
  return {
    versionCount: versionCount === null || (Number.isInteger(versionCount) && versionCount >= 1) ? 'count' : 'other',
    format: format === null || (typeof format === 'string' && /^[A-Z][A-Z0-9_]*$/.test(format)) ? 'name' : 'other',
    reachedCountries:
      Array.isArray(reachedCountries) && reachedCountries.every((code) => /^[A-Z]{2}$/.test(code)) ? 'codes' : 'other',
  };
}

const AS_THE_LIBRARY_GIVES_IT = { versionCount: 'count', format: 'name', reachedCountries: 'codes' };

/** The type of every value of the details of a page: `text`, `count`, `flag`, `time` or `list`, with `null` where it may be none. */
function pageDetailTypes(details: PageDetails): Record<string, string> {
  const typeOf = (value: unknown) => (Array.isArray(value) ? 'list' : value === null ? 'null' : typeof value);
  return Object.fromEntries(Object.entries(details).map(([key, value]) => [key, typeOf(value)]));
}

/** The day a time falls on in UTC. */
function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

describe('the sample set', () => {
  let test: TestDeps;
  let app: App;

  beforeEach(() => {
    test = createTestDeps();
    app = createApp(test.deps);
  });

  afterEach(() => {
    test.cleanup();
  });

  it('shows a fresh install with no key three competitors marked as sample, with timelines in date order', async () => {
    const user = await signUp(test.deps);

    const read = await readAll(app, user.headers);

    expect(read.competitors.map((competitor) => competitor.id)).toEqual(SAMPLE_IDS);
    expect(read.competitors.map((competitor) => competitor.isSample)).toEqual([true, true, true]);
    for (const { detail, timeline } of read.stores) {
      expect(detail.isSample).toBe(true);
      const times = timeline.events.map((entry) => entry.happenedAt);
      expect(times.length).toBeGreaterThan(10);
      expect(times).toEqual([...times].sort((a, b) => b - a));
      expect(timeline.nextCursor).toBeNull();
    }
  });

  it('shows a visitor with no session the same three competitors, with timelines, creatives and products', async () => {
    const read = await readAll(app);

    expect(read.competitors.map((competitor) => competitor.id)).toEqual(SAMPLE_IDS);
    for (const { detail, timeline, creatives, products } of read.stores) {
      expect(detail.isSample).toBe(true);
      expect(timeline.events.length).toBeGreaterThan(10);
      expect(creatives.length).toBeGreaterThanOrEqual(8);
      expect(creatives.length).toBeLessThanOrEqual(14);
      expect(products.length).toBeGreaterThan(0);
    }
  });

  it('lists only the running or only the stopped creatives of a sample competitor when asked for a state', async () => {
    for (const id of SAMPLE_IDS) {
      const address = `/api/competitors/${id}/creatives`;
      const all = (await get<CreativeListResponse>(app, address)).creatives;
      const live = (await get<CreativeListResponse>(app, `${address}?state=live`)).creatives;
      const stopped = (await get<CreativeListResponse>(app, `${address}?state=stopped`)).creatives;

      expect(live.length).toBeGreaterThan(0);
      expect(stopped.length).toBeGreaterThan(0);
      expect(live.every((creative) => creative.state === 'live')).toBe(true);
      expect(stopped.every((creative) => creative.state === 'stopped')).toBe(true);
      expect(live.length + stopped.length).toBe(all.length);
    }
  });

  it('says for each competitor how many creatives run and what the last 7 days held, by the rule of its timeline', () => {
    const now = Date.UTC(2026, 10, 29, 14);
    const sample = sampleData(now);
    const competitors = sample.listCompetitors();

    for (const competitor of competitors) {
      const live = sample.listCreatives(competitor.id, 'live') ?? [];
      const week = (sample.listTimeline(competitor.id)?.events ?? []).filter(
        (entry) => !entry.isBaseline && entry.happenedAt >= now - 7 * DAY_MS,
      );

      expect(competitor.liveCreatives).toBe(live.length);
      expect(competitor.lastWeek).toEqual({
        started: week.filter((entry) => entry.type === 'creative_started').length,
        stopped: week.filter((entry) => entry.type === 'creative_stopped').length,
        productChanges: week.filter(
          (entry) => entry.type === 'price_changed' || entry.type === 'availability_changed',
        ).length,
      });
      expect(competitor.newestCreatives).toEqual(
        live.slice(0, 5).map((creative) => ({
          id: creative.id,
          title: creative.title,
          text: creative.text,
          media: creative.media[0] ?? null,
        })),
      );
      expect(competitor.newestCreatives).toHaveLength(5);
      // The one competitor reads the same as its line on the watchlist.
      expect(sample.getCompetitor(competitor.id)).toMatchObject({
        liveCreatives: competitor.liveCreatives,
        lastWeek: competitor.lastWeek,
        newestCreatives: competitor.newestCreatives,
      });
    }
    // The watchlist of a new visitor has something to show in each of the three counts.
    const total = (count: 'started' | 'stopped' | 'productChanges') =>
      competitors.reduce((sum, competitor) => sum + competitor.lastWeek[count], 0);
    expect(total('started')).toBeGreaterThan(0);
    expect(total('stopped')).toBeGreaterThan(0);
    expect(total('productChanges')).toBeGreaterThan(0);
  });

  it('counts a week by the day a change happened, and leaves out what a first load recorded', () => {
    const now = Date.UTC(2026, 10, 29, 14);
    const [template] = sampleData(now).listTimeline('sample-tarnfell')?.events ?? [];
    if (!template) throw new Error('The sample timeline is empty');
    const entry = (type: TimelineEntry['type'], daysAgo: number, isBaseline = false): TimelineEntry => ({
      ...template,
      id: `${type}-${daysAgo}-${isBaseline}`,
      type,
      happenedAt: now - daysAgo * DAY_MS,
      isBaseline,
    });

    expect(
      weekCountsOf(
        [
          entry('creative_started', 1),
          entry('creative_started', 6.9),
          entry('creative_stopped', 2),
          entry('price_changed', 3),
          entry('availability_changed', 4),
          // What the first load found, although it happened this week.
          entry('creative_started', 1, true),
          entry('creative_stopped', 2, true),
          // Older than 7 days.
          entry('creative_started', 7.1),
          entry('price_changed', 20),
        ],
        now,
      ),
    ).toEqual({ started: 2, stopped: 1, productChanges: 2 });
  });

  it('narrows a sample timeline to one kind of entry when asked, as the timeline of a real competitor does', async () => {
    const address = '/api/competitors/sample-tarnfell/timeline';
    const whole = (await get<TimelineResponse>(app, address)).events;

    for (const kind of ['creative_started', 'creative_stopped', 'price_changed', 'availability_changed'] as const) {
      const narrowed = await get<TimelineResponse>(app, `${address}?kind=${kind}`);

      expect(narrowed.nextCursor).toBeNull();
      expect(narrowed.events.length, kind).toBeGreaterThan(0);
      expect(narrowed.events).toEqual(whole.filter((entry) => entry.type === kind));
    }
    expect(await refusal(await app.request(`${address}?kind=everything`))).toEqual({
      status: 400,
      code: 'INVALID_REQUEST',
    });
  });

  it('holds every event type, a restart, both creative states, a price change and a non-Shopify store', async () => {
    const read = await readAll(app);
    const entries = read.stores.flatMap((store) => store.timeline.events);

    expect([...new Set(entries.map((entry) => entry.type))].sort()).toEqual([
      'availability_changed',
      'creative_started',
      'creative_stopped',
      'price_changed',
    ]);
    expect(entries.some((entry) => entry.type === 'creative_started' && entry.isRestart)).toBe(true);
    for (const { creatives } of read.stores) {
      expect(creatives.map((creative) => creative.state)).toEqual(expect.arrayContaining(['live', 'stopped']));
    }
    // What was there before the store was watched, and what a refresh found since.
    expect(entries.some((entry) => entry.isBaseline)).toBe(true);
    expect(entries.some((entry) => entry.type === 'creative_stopped' && !entry.isBaseline)).toBe(true);

    const priceChange = entries.find((entry) => entry.type === 'price_changed');
    expect(priceChange?.product?.name).toEqual(expect.any(String));
    expect(priceChange?.change?.before.lowestPrice).toEqual(expect.any(String));
    expect(priceChange?.change?.after.lowestPrice).not.toBe(priceChange?.change?.before.lowestPrice);
    expect(priceChange?.change?.after.currency).toBe(priceChange?.change?.before.currency);

    const currencies = read.stores.flatMap((store) => store.products.flatMap((product) => product.currency ?? []));
    expect(new Set(currencies).size).toBe(2);

    const withoutProductData = read.stores.filter((store) => store.detail.missingProductData === 'store_not_shopify');
    expect(withoutProductData).toHaveLength(1);
    const [notOnShopify] = withoutProductData;
    expect(notOnShopify?.detail.storePlatform).toBe('not_shopify');
    expect(notOnShopify?.creatives.length).toBeGreaterThanOrEqual(8);
    expect(notOnShopify?.products.every((product) => product.lowestPrice === null && product.name === null)).toBe(true);
    expect(notOnShopify?.timeline.events.every((entry) => entry.product === null)).toBe(true);
  });

  it('gives every creative how many versions it has, its format and the countries it reached, as the library gives them', async () => {
    const read = await readAll(app);
    const creatives = creativesOf(read);

    for (const creative of creatives) {
      expect(libraryFactTypes(creative), creative.id).toEqual(AS_THE_LIBRARY_GIVES_IT);
    }
    // The set shows each fact at least once, and a creative with one version too.
    expect(creatives.some((creative) => (creative.versionCount ?? 0) > 1)).toBe(true);
    expect(creatives.some((creative) => creative.versionCount === 1)).toBe(true);
    expect(creatives.some((creative) => creative.reachedCountries.length > 0)).toBe(true);
    expect(creatives.some((creative) => creative.reachedCountries.length === 0)).toBe(true);
    expect([...new Set(creatives.map((creative) => creative.format))].sort()).toEqual([
      'CAROUSEL',
      'DCO',
      'DPA',
      'IMAGE',
      'VIDEO',
    ]);
    // A creative that shows a video has the format of one.
    for (const creative of creatives.filter((one) => one.media[0]?.kind === 'video')) {
      expect(creative.format, creative.id).toBe('VIDEO');
    }
  });

  it('gives every competitor what the library says about its page, with nothing that could lead to a real profile', async () => {
    const read = await readAll(app);

    for (const { detail } of read.stores) {
      const details = detail.pageDetails;
      if (!details) throw new Error(`${detail.name} has no page details`);
      expect(details.likes).toEqual(expect.any(Number));
      expect(details.instagramFollowers).toEqual(expect.any(Number));
      expect(details.category).toEqual(expect.any(String));
      expect(details.about).toEqual(expect.any(String));
      expect(details.createdAt).toBeLessThan(detail.createdAt);
      expect(details.managedFrom.length).toBeGreaterThan(0);
      // It was read by the last refresh.
      expect(details.readAt).toBe(detail.lastSuccessAt);
      // Instagram takes letters, digits, dots and underscores in a name. A
      // sample name has a hyphen, so no profile of that name can exist and
      // the web app builds no link from it.
      expect(details.instagramName).toMatch(/-/);
      expect(details.instagramName).not.toMatch(/^[A-Za-z0-9._]{1,30}$/);
      // An id of the library has at most 20 digits.
      for (const related of details.relatedPages) expect(related.id).toMatch(/^\d{21}$/);
    }
    const all = read.stores.flatMap((store) => store.detail.pageDetails ?? []);
    expect(all.some((details) => details.pageVerified === true)).toBe(true);
    expect(all.some((details) => details.pageVerified === false)).toBe(true);
    expect(all.some((details) => details.confirmedOwner === null)).toBe(true);
    expect(all.some((details) => details.relatedPages.length > 0)).toBe(true);
  });

  it('opens every product on a sample list by itself, with what the list says about it and the ads that lead to it', async () => {
    const read = await readAll(app);

    for (const { products, opened, creatives } of read.stores) {
      expect(opened.map((product) => product.id)).toEqual(products.map((product) => product.id));
      for (const [index, product] of opened.entries()) {
        // The product by itself says what its line on the list says.
        expect(product, product.id).toMatchObject(products[index] ?? {});

        const leadsHere = (creative: CreativeSummary) => creative.links.some((link) => link.product?.id === product.id);
        expect(product.linkedCreatives, product.id).toEqual({
          live: creatives.filter((creative) => creative.state === 'live' && leadsHere(creative)),
          liveTotal: product.liveCreatives,
          stopped: creatives.filter((creative) => creative.state === 'stopped' && leadsHere(creative)),
          stoppedTotal: creatives.filter((creative) => creative.state === 'stopped' && leadsHere(creative)).length,
        });
        expect(product.linkedCreatives.live, product.id).toHaveLength(product.liveCreatives);
      }
    }
    // The set shows a product with running ads, one with only stopped ads, and one with both.
    const all = read.stores.flatMap((store) => store.opened);
    const counts = all.map((product) => [product.linkedCreatives.liveTotal, product.linkedCreatives.stoppedTotal]);
    expect(counts.some(([live, stopped]) => (live ?? 0) > 0 && stopped === 0)).toBe(true);
    expect(counts.some(([live, stopped]) => live === 0 && (stopped ?? 0) > 0)).toBe(true);
    expect(counts.some(([live, stopped]) => (live ?? 0) > 0 && (stopped ?? 0) > 0)).toBe(true);
  });

  it('gives a sample product that a check has read what the store says about it, and a history that ends in what it shows now', async () => {
    const read = await readAll(app);
    const all = read.stores.flatMap((store) => store.opened);
    const readOnce = all.filter((product) => product.lastObservedAt !== null);
    expect(readOnce.length).toBeGreaterThanOrEqual(10);

    for (const product of readOnce) {
      const { details, priceHistory } = product;
      if (!details) throw new Error(`${product.id} has no details`);
      expect(product.brand, product.id).toEqual(expect.any(String));
      expect(product.productType, product.id).toEqual(expect.any(String));
      expect(details.description?.length, product.id).toBeGreaterThan(80);
      expect(details.tags.length, product.id).toBeGreaterThan(0);
      expect(details.variants.length, product.id).toBeGreaterThan(0);
      expect(product.variantCount, product.id).toBe(details.variants.length);
      // Each value of an option is a variant.
      for (const option of details.options) {
        expect(details.variants.map((variant) => variant.title), product.id).toEqual(option.values);
      }
      // The prices of the variants are the prices of the product.
      const prices = details.variants.map((variant) => Number(variant.price));
      expect(Math.min(...prices), product.id).toBe(Number(product.lowestPrice));
      expect(Math.max(...prices), product.id).toBe(Number(product.highestPrice));
      // An image address on a real site could show a real image, and one on a sample domain loads nothing.
      expect(details.images, product.id).toEqual([]);

      const times = priceHistory.map((seen) => seen.observedAt);
      expect(times.length, product.id).toBeGreaterThan(1);
      expect(times, product.id).toEqual([...times].sort((a, b) => b - a));
      expect(new Set(times).size, product.id).toBe(times.length);
      expect(product.priceHistoryTotal, product.id).toBe(priceHistory.length);
      // The last check that read the product found what the product shows now.
      const lastRead = priceHistory.find((seen) => seen.state !== 'removed');
      expect(lastRead, product.id).toMatchObject({
        observedAt: product.lastObservedAt,
        currency: product.currency,
        lowestPrice: product.lowestPrice,
        highestPrice: product.highestPrice,
        compareAtPrice: product.compareAtPrice,
      });
      expect(product.lastCheckedAt, product.id).toBeGreaterThanOrEqual(product.lastObservedAt ?? 0);
    }

    // The history of the tent holds the price it had before the sale and the one since.
    const tent = all.find((product) => product.id === SAMPLE_TENT);
    expect([...new Set(tent?.priceHistory.map((seen) => seen.lowestPrice))]).toEqual(['239.00', '289.00']);
    // A product that is gone from its store ends in the check that found it gone, which read no price.
    const gone = all.find((product) => product.state === 'removed');
    expect(gone?.priceHistory[0]).toMatchObject({ state: 'removed', lowestPrice: null, currency: null });
    expect(gone?.priceHistory[1]).toMatchObject({ state: 'available', lowestPrice: gone?.lowestPrice });
    // One store publishes how many it has left and a rating, and the others do not.
    const quantities = all.flatMap((product) => product.details?.variants.map((variant) => variant.inventoryQuantity) ?? []);
    expect(quantities.some((quantity) => quantity === null)).toBe(true);
    expect(quantities.some((quantity) => typeof quantity === 'number' && quantity > 0)).toBe(true);
    expect(all.some((product) => product.details?.rating === null)).toBe(true);
    expect(all.some((product) => typeof product.details?.rating === 'number')).toBe(true);
    // A variant of a product that is sold out can be bought nowhere, and none is left of it.
    const soldOut = all.find((product) => product.state === 'out_of_stock');
    expect(soldOut?.details?.variants.every((variant) => variant.available === false)).toBe(true);
    expect(soldOut?.details?.variants.every((variant) => variant.inventoryQuantity === 0)).toBe(true);
  });

  it('gives a sample product that no check has read no details and no history', async () => {
    const read = await readAll(app);
    const unread = read.stores.flatMap((store) => store.opened).filter((product) => product.lastObservedAt === null);

    expect(unread.map((product) => product.state).sort()).toEqual([
      'not_shopify',
      'not_shopify',
      'not_shopify',
      'not_shopify',
      'unknown',
    ]);
    for (const product of unread) {
      expect(product, product.id).toMatchObject({
        name: null,
        brand: null,
        productType: null,
        variantCount: null,
        details: null,
        priceHistory: [],
        priceHistoryTotal: 0,
      });
      // A product no check has asked for yet has no time of a check.
      expect(product.lastCheckedAt === null, product.id).toBe(product.state === 'unknown');
    }
  });

  it('answers 404 for a sample product under another sample competitor, and for an id that is no product', async () => {
    expect((await app.request(`/api/competitors/${SAMPLE_TENT_STORE}/products/${SAMPLE_TENT}`)).status).toBe(200);

    for (const address of [
      `/api/competitors/sample-pellwick/products/${SAMPLE_TENT}`,
      `/api/competitors/${SAMPLE_TENT_STORE}/products/no-such-product`,
      `/api/competitors/no-such-store/products/${SAMPLE_TENT}`,
    ]) {
      expect(await refusal(await app.request(address)), address).toEqual({ status: 404, code: 'NOT_FOUND' });
    }
  });

  it('puts the versions of a creative together by the rule of a real competitor, and holds a group of three', async () => {
    const read = await readAll(app);

    for (const { creatives, grouped, versions, detail } of read.stores) {
      // Every creative is in one group, and the groups stand for all of them.
      expect(grouped.creativesTotal, detail.name).toBe(creatives.length);
      expect(
        versions.reduce((sum, group) => sum + group.storedMembers, 0),
        detail.name,
      ).toBe(creatives.length);
      for (const [index, group] of grouped.groups.entries()) {
        const members = creatives.filter((creative) => creative.versionGroupId === group.lead.versionGroupId);
        expect(group.storedMembers, group.lead.id).toBe(members.length);
        expect(group.versionCount, group.lead.id).toBe(
          Math.max(members.length, ...members.map((member) => member.versionCount ?? 0)),
        );
        // The lead is the member that started first, and the group of the lead is that group.
        const starts = members.map((member) => member.startedAt ?? Number.POSITIVE_INFINITY);
        expect(group.lead.startedAt, group.lead.id).toBe(Math.min(...starts));
        expect(versions[index]?.members.map((member) => member.id).sort(), group.lead.id).toEqual(
          members.map((member) => member.id).sort(),
        );
        expect(versions[index], group.lead.id).toMatchObject({
          storedMembers: group.storedMembers,
          versionCount: group.versionCount,
        });
      }
      // An id of the library has at most 20 digits, and the id of a sample group has more.
      for (const creative of creatives) expect(creative.versionGroupId, creative.id).toMatch(/^\d{24}$/);
    }

    const tarnfell = read.stores.find((store) => store.detail.id === SAMPLE_TENT_STORE);
    const sale = tarnfell?.grouped.groups.find((group) => group.lead.id === SAMPLE_TENT_SALE);
    // The library reports four versions of the sale's creative, and three of them are stored.
    expect(sale).toMatchObject({ storedMembers: 3, versionCount: 4 });
    const members = tarnfell?.versions[tarnfell.grouped.groups.indexOf(sale as never)]?.members ?? [];
    expect(members.map((member) => member.id)).toEqual([
      'sample-tarnfell-creative-09',
      'sample-tarnfell-creative-13',
      'sample-tarnfell-creative-14',
    ]);
    // The versions say the same and show an image of their own each.
    expect(new Set(members.map((member) => member.text)).size).toBe(1);
    expect(new Set(members.map((member) => member.media[0]?.url)).size).toBe(3);
    // Its running creatives are fewer groups than creatives, and every other sample group has one member.
    const live = await get<CreativeGroupListResponse>(app, `/api/competitors/${SAMPLE_TENT_STORE}/creatives/groups?state=live`);
    expect([live.creativesTotal, live.groups.length]).toEqual([9, 7]);
    const stopped = await get<CreativeGroupListResponse>(app, `/api/competitors/${SAMPLE_TENT_STORE}/creatives/groups?state=stopped`);
    expect(stopped.creativesTotal).toBe(stopped.groups.length);
    expect(live.creativesTotal + stopped.creativesTotal).toBe(tarnfell?.creatives.length);
  });

  it('answers 404 for the versions of a sample creative under another sample competitor, and for an id that is no creative', async () => {
    const versions = (store: string, creativeId: string) => `/api/competitors/${store}/creatives/${creativeId}/versions`;
    expect((await app.request(versions(SAMPLE_TENT_STORE, SAMPLE_TENT_SALE))).status).toBe(200);

    for (const address of [
      versions('sample-pellwick', SAMPLE_TENT_SALE),
      versions(SAMPLE_TENT_STORE, 'no-such-creative'),
      versions('no-such-store', SAMPLE_TENT_SALE),
      '/api/competitors/no-such-store/creatives/groups',
    ]) {
      expect(await refusal(await app.request(address)), address).toEqual({ status: 404, code: 'NOT_FOUND' });
    }
    expect(await refusal(await app.request(`/api/competitors/${SAMPLE_TENT_STORE}/creatives/groups?state=all`))).toEqual({
      status: 400,
      code: 'INVALID_REQUEST',
    });
  });

  it('holds a product whose price dropped on the day a creative that leads to it started', async () => {
    const read = await readAll(app);
    const entries = read.stores.flatMap((store) => store.timeline.events);

    const drops = entries.filter(
      (entry) =>
        entry.type === 'price_changed' &&
        Number(entry.change?.after.lowestPrice) < Number(entry.change?.before.lowestPrice) &&
        entry.linkedCreatives.some(
          (creative) => creative.startedAt !== null && dayOf(creative.startedAt) === dayOf(entry.happenedAt),
        ),
    );

    expect(drops.length).toBeGreaterThan(0);
  });

  it('dates what it holds up to the time it is read at, whenever that is', () => {
    for (const now of [Date.UTC(2026, 10, 29, 3), Date.UTC(2027, 5, 14, 22, 15)]) {
      const sample = sampleData(now);

      expect(sample.listCompetitors()).toHaveLength(3);
      for (const competitor of sample.listCompetitors()) {
        const entries = sample.listTimeline(competitor.id)?.events ?? [];
        const times = entries.flatMap((entry) => [entry.happenedAt, entry.observedAt]);
        const found = entries.filter((entry) => !entry.isBaseline).map((entry) => entry.happenedAt);

        expect(Math.max(...times)).toBeLessThanOrEqual(now);
        expect(now - Math.max(...times)).toBeLessThan(3 * DAY_MS);
        // About five weeks of changes that a refresh found.
        expect(now - Math.min(...found)).toBeGreaterThan(28 * DAY_MS);
        expect(now - competitor.createdAt).toBeLessThan(42 * DAY_MS);
        expect(competitor.lastSuccessAt).toBeLessThanOrEqual(now);
        expect(competitor.nextRunAt).toBeGreaterThan(now);
      }
    }
  });

  it('points every image at a file of its own in the public folder, under a name the name check passes', async () => {
    const read = await readAll(app);
    const byCreative = new Map(creativesOf(read).map((creative) => [creative.id, creative.media]));
    const addresses = [...byCreative.values()].flatMap((media) =>
      media.flatMap((file) => [file.url, file.posterUrl].flatMap((address) => address ?? [])),
    );

    expect(addresses.length).toBeGreaterThan(20);
    expect(new Set(addresses).size).toBe(addresses.length);
    for (const address of addresses) {
      expect(address).toMatch(/^\/sample\/[a-z0-9-]+\.svg$/);
      expect(existsSync(join(PUBLIC_FOLDER, address)), address).toBe(true);
    }
    const stored = [...byCreative.values()].flat().filter((file) => file.state === 'stored');
    expect(stored.every((file) => file.contentType === 'image/svg+xml')).toBe(true);

    const ids = [
      ...read.competitors.map((competitor) => competitor.id),
      ...byCreative.keys(),
      ...read.stores.flatMap((store) => store.products.map((product) => product.id)),
      ...read.stores.flatMap((store) => store.timeline.events.map((entry) => entry.id)),
    ];
    const names = [
      ...addresses.map((name) => ({ kind: 'file' as const, name, file: `src/web/public${name}` })),
      ...ids.map((name) => ({ kind: 'id' as const, name, file: 'src/server/sample/data.ts' })),
    ];
    expect(findViolations(names)).toEqual([]);
  });

  it('refuses a change and a removal aimed at a sample competitor, and says the sample set is read-only', async () => {
    const user = await signUp(test.deps);
    const [id] = SAMPLE_IDS;

    const changed = await send(app, 'PATCH', `/api/competitors/${id}`, { name: 'Mine now' }, user.headers);
    const removed = await send(app, 'DELETE', `/api/competitors/${id}`, undefined, user.headers);

    expect(await refusal(changed)).toEqual({ status: 403, code: 'SAMPLE_READ_ONLY' });
    expect(await refusal(removed)).toEqual({ status: 403, code: 'SAMPLE_READ_ONLY' });
    const after = await get<CompetitorListResponse>(app, '/api/competitors', user.headers);
    expect(after.competitors.map((competitor) => competitor.id)).toEqual(SAMPLE_IDS);
    expect(after.competitors.map((competitor) => competitor.name)).not.toContain('Mine now');
  });

  it('answers 401 to a write with no session, also when it is aimed at a sample competitor', async () => {
    const [id] = SAMPLE_IDS;

    const writes = [
      await send(app, 'POST', '/api/competitors', { store: 'quiet-shop.example' }),
      await send(app, 'POST', '/api/competitors/preview', { store: 'quiet-shop.example' }),
      await send(app, 'PATCH', `/api/competitors/${id}`, { name: 'Mine now' }),
      await send(app, 'DELETE', `/api/competitors/${id}`),
      await send(app, 'DELETE', `/api/competitors/${crypto.randomUUID()}`),
    ];

    expect(writes.map((response) => response.status)).toEqual([401, 401, 401, 401, 401]);
  });

  it('shows a workspace that has a key no sample competitor, and answers 404 for a sample id', async () => {
    const user = await signUp(test.deps);
    giveVexqoKey(test.deps, user.workspaceId, 'vx_live_a_key_of_this_test');
    const [id] = SAMPLE_IDS as [string];

    expect(await readAll(app, user.headers)).toEqual({ competitors: [], stores: [] });
    for (const address of readAddresses(id)) {
      expect(await refusal(await app.request(address, { headers: user.headers })), address).toEqual({
        status: 404,
        code: 'NOT_FOUND',
      });
    }
    // To this workspace there is no such competitor, so there is nothing to call read-only either.
    const changed = await send(app, 'PATCH', `/api/competitors/${id}`, { name: 'Mine now' }, user.headers);
    const removed = await send(app, 'DELETE', `/api/competitors/${id}`, undefined, user.headers);
    expect([changed.status, removed.status]).toEqual([404, 404]);
  });

  it('shows a workspace with one competitor of its own and no key only that competitor', async () => {
    const user = await signUp(test.deps);
    const added = await send(app, 'POST', '/api/competitors', { store: 'quiet-shop.example' }, user.headers);
    expect(added.status).toBe(201);
    const { competitor: own } = (await added.json()) as CompetitorAddedResponse;

    const read = await readAll(app, user.headers);

    expect(read.competitors.map((competitor) => [competitor.id, competitor.isSample])).toEqual([[own.id, false]]);
    expect(read.stores.map((store) => store.detail.isSample)).toEqual([false]);
    for (const address of readAddresses(SAMPLE_IDS[0] as string)) {
      expect((await app.request(address, { headers: user.headers })).status, address).toBe(404);
    }
  });
});

describe('the sample set next to a real competitor', () => {
  const PACK = 'https://north-peak.example/products/pack';

  let tracker: TrackerTest;
  let competitorId: string;

  /** A signed-in workspace with a key, and one competitor that two refreshes have read. */
  beforeEach(async () => {
    tracker = await startTracker();
    competitorId = tracker.follow();
    // The store says everything about the product that a store can say, so every kind of object shows.
    const sell = (price: string, available: boolean) =>
      tracker.fake.setProduct(
        rawProduct({
          url: PACK,
          brand: 'North Peak Supply',
          type: 'Packs',
          description: 'A 30 litre pack for a weekend away.',
          tags: ['pack', 'weekend'],
          options: [{ name: 'Colour', values: ['Fern'] }],
          images: ['https://north-peak.example/cdn/pack-fern.jpg'],
          variants: [{ id: '44000000000901', title: 'Fern', price, compareAtPrice: '75.00', available }],
        }),
      );

    sell('60.00', true);
    tracker.fake.setPage(NORTH_PEAK, {
      live: [rawCreative({ ...northPeak, id: '880000000001', linkUrl: PACK, versions: 3, countries: ['GB'] })],
      stopped: [rawCreative({ ...northPeak, id: '880000000002', active: false })],
    });
    tracker.fake.setPageInfo(
      NORTH_PEAK,
      rawPageInfo({
        pageId: NORTH_PEAK,
        pageName: 'North Peak',
        relatedPages: [{ pageId: '700100200560', pageName: 'North Peak UK', country: 'GB', countryName: 'United Kingdom' }],
      }),
    );
    await tracker.refresh(competitorId);
    // The second refresh finds a lower price and the product out of stock.
    sell('48.00', false);
    await tracker.refreshNextDay(competitorId);
  });

  afterEach(() => {
    tracker.cleanup();
  });

  /**
   * The sets of keys of every kind of object a reader was shown. Two readers
   * that were shown objects of the same shapes give the same answer.
   */
  function shapesOf(read: Watchlist): Record<string, string[]> {
    const shapes = new Map<string, Set<string>>();
    const note = (kind: string, value: object | null) => {
      if (value === null) return;
      shapes.set(kind, (shapes.get(kind) ?? new Set()).add(Object.keys(value).sort().join(' ')));
    };

    for (const competitor of read.competitors) {
      note('a competitor on the watchlist', competitor);
      note('the counts of a week', competitor.lastWeek);
      for (const creative of competitor.newestCreatives) note('a newest creative', creative);
    }
    for (const { detail, timeline, products, opened, grouped, versions } of read.stores) {
      note('the creatives of a competitor by group', grouped);
      for (const group of grouped.groups) note('a group of creatives', group);
      for (const group of versions) note('the versions of a creative', group);
      note('a competitor', detail);
      note('a page', detail.page);
      note('the details of a page', detail.pageDetails);
      for (const entry of detail.pageDetails?.managedFrom ?? []) note('a country a page is managed from', entry);
      for (const related of detail.pageDetails?.relatedPages ?? []) note('a related page', related);
      note('a timeline page', timeline);
      for (const entry of timeline.events) {
        note('a timeline entry', entry);
        note('the product of an entry', entry.product);
        note('a change', entry.change);
        note(`the values before a ${entry.type}`, entry.change?.before ?? null);
        note(`the values after a ${entry.type}`, entry.change?.after ?? null);
      }
      for (const product of products) note('a product on the list', product);
      for (const product of opened) {
        note('a product read by itself', product);
        note('what the store says about a product', product.details);
        for (const option of product.details?.options ?? []) note('an option of a product', option);
        for (const variant of product.details?.variants ?? []) note('a variant of a product', variant);
        for (const seen of product.priceHistory) note('what a check of a product found', seen);
        note('the creatives that lead to a product', product.linkedCreatives);
      }
    }
    for (const creative of creativesOf(read)) {
      note('a creative', creative);
      for (const file of creative.media) note('a file', file);
      for (const link of creative.links) {
        note('a link', link);
        note('the product of a link', link.product);
      }
    }
    return Object.fromEntries([...shapes].sort().map(([kind, keys]) => [kind, [...keys].sort()]));
  }

  it('gives every sample object the keys that the same object of a real competitor has', async () => {
    const real = await readAll(tracker.app, tracker.user.headers);
    const sample = await readAll(tracker.app);

    expect(real.competitors.map((competitor) => [competitor.id, competitor.isSample])).toEqual([[competitorId, false]]);
    expect(sample.competitors.map((competitor) => competitor.id)).toEqual(SAMPLE_IDS);
    expect(shapesOf(sample)).toEqual(shapesOf(real));
  });

  it('gives the new values of a sample creative and of a sample page the types that a real one has', async () => {
    const real = await readAll(tracker.app, tracker.user.headers);
    const sample = await readAll(tracker.app);

    const realCreatives = creativesOf(real);
    expect(realCreatives.length).toBeGreaterThan(0);
    for (const creative of [...realCreatives, ...creativesOf(sample)]) {
      expect(libraryFactTypes(creative), creative.id).toEqual(AS_THE_LIBRARY_GIVES_IT);
    }
    expect(realCreatives.find((creative) => creative.libraryId === '880000000001')).toMatchObject({
      versionCount: 3,
      format: 'IMAGE',
      reachedCountries: ['GB'],
    });

    const realDetails = real.stores[0]?.detail.pageDetails;
    if (!realDetails) throw new Error('The real competitor has no page details');
    const realTypes = pageDetailTypes(realDetails);
    // The page the fake describes has a value for everything.
    expect(Object.values(realTypes)).not.toContain('null');
    for (const { detail } of sample.stores) {
      if (!detail.pageDetails) throw new Error(`${detail.name} has no page details`);
      for (const [key, type] of Object.entries(pageDetailTypes(detail.pageDetails))) {
        // A sample page may lack a value. Where it has one, its type is that of the real one.
        if (type !== 'null') expect(type, `${detail.name} ${key}`).toBe(realTypes[key]);
      }
    }
  });

  it('gives what a sample product says about itself the types that a real one has', async () => {
    const real = await readAll(tracker.app, tracker.user.headers);
    const sample = await readAll(tracker.app);

    const [realProduct] = real.stores[0]?.opened ?? [];
    if (!realProduct?.details) throw new Error('The real competitor has no product with details');
    const [realVariant] = realProduct.details.variants;
    const [realSeen] = realProduct.priceHistory;
    if (!realVariant || !realSeen) throw new Error('The real product has no variant or no check');
    const realTypes = { ...valueTypes(realProduct), ...valueTypes(realProduct.details) };
    // The product the fake describes has a value for everything but a rating, which an ordinary store publishes none of.
    expect(Object.entries(realTypes).filter(([, type]) => type === 'null').map(([key]) => key).sort()).toEqual([
      'rating',
      'reviewCount',
    ]);

    const fits = (types: Record<string, string>, like: Record<string, string>, what: string) => {
      for (const [key, type] of Object.entries(types)) {
        // A sample value may be missing. Where there is one, its type is that of the real one.
        if (type !== 'null' && like[key] !== 'null') expect(type, `${what} ${key}`).toBe(like[key]);
      }
    };
    const sampleProducts = sample.stores.flatMap((store) => store.opened);
    for (const product of sampleProducts) {
      fits(valueTypes(product), realTypes, product.id);
      if (product.details) fits(valueTypes(product.details), realTypes, product.id);
      for (const variant of product.details?.variants ?? []) fits(valueTypes(variant), valueTypes(realVariant), product.id);
      for (const seen of product.priceHistory) fits(valueTypes(seen), valueTypes(realSeen), product.id);
      for (const tag of product.details?.tags ?? []) expect(tag, product.id).toEqual(expect.any(String));
    }
    // A rating and a quantity are numbers where the sample has them.
    const rated = sampleProducts.filter((product) => product.details?.rating != null);
    expect(rated.length).toBeGreaterThan(0);
    for (const product of rated) {
      expect(product.details?.rating, product.id).toEqual(expect.any(Number));
      expect(product.details?.reviewCount, product.id).toEqual(expect.any(Number));
    }
  });

  it('answers 404 to a visitor with no session who asks for the real competitor', async () => {
    const [realProduct] = (await readAll(tracker.app, tracker.user.headers)).stores[0]?.products ?? [];
    if (!realProduct) throw new Error('The real competitor has no product');

    const [realCreative] = (await readAll(tracker.app, tracker.user.headers)).stores[0]?.creatives ?? [];
    if (!realCreative) throw new Error('The real competitor has no creative');

    for (const address of readAddresses(competitorId, realProduct.id, realCreative.id)) {
      expect(await refusal(await tracker.app.request(address)), address).toEqual({ status: 404, code: 'NOT_FOUND' });
    }
    // A sample competitor has no creative of a workspace either.
    const mixedCreative = `/api/competitors/${SAMPLE_TENT_STORE}/creatives/${realCreative.id}/versions`;
    expect(await refusal(await tracker.app.request(mixedCreative))).toEqual({ status: 404, code: 'NOT_FOUND' });
    // A sample competitor has no product of a workspace either.
    const mixed = `/api/competitors/${SAMPLE_TENT_STORE}/products/${realProduct.id}`;
    expect(await refusal(await tracker.app.request(mixed))).toEqual({ status: 404, code: 'NOT_FOUND' });
  });
});
