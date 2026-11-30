// A stand-in for the Vexqo API that runs inside the test process. It is a
// replacement for `fetch`: it opens no port and makes no network request.
//
// It answers the four routes the app uses the way the Vexqo documentation
// says the API does: the same parameters and defaults, the same paging, the
// same statuses and texts, the same credit prices and headers. Like the API,
// it ignores a query parameter it does not know, so a test has to look at
// `requests` to catch a misspelled one.
//
// Not copied: it does not filter by `country`, it serves the raw view only,
// and it never limits the rate by itself. A test asks for an error with
// `failNext`.

import { readFileSync } from 'node:fs';

export type RawRecord = Record<string, unknown>;

function fixture(name: string): RawRecord {
  return JSON.parse(readFileSync(new URL(`./fixtures/vexqo/${name}.json`, import.meta.url), 'utf8')) as RawRecord;
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

export const FAKE_API_URL = 'https://vexqo.test';

/** Not a real key. The fake accepts this one and refuses every other. */
export const FAKE_API_KEY = 'vx_live_fake_key_for_tests_only';

/** The page whose creatives `test/fixtures/vexqo/page-creatives.json` holds. */
export const FIXTURE_PAGE_ID = '700100200301';

/** The product `test/fixtures/vexqo/product.json` holds. */
export const FIXTURE_PRODUCT_URL = 'https://fixture-trail.example/products/ridge-daypack';

export interface RawCreativeSpec {
  /** The library id, in digits. */
  id: string;
  pageId?: string;
  pageName?: string;
  /** False builds a stopped creative. */
  active?: boolean;
  /** Start and end, in seconds since 1970. */
  start?: number;
  end?: number | null;
  text?: string;
  title?: string;
  linkUrl?: string;
  /** How many creatives the library groups with this one. 1 when left out, and `null` for a library that does not say. */
  versions?: number | null;
  /**
   * The id of the group the library puts the creative in with its versions.
   * The creatives of one group are separate records that share it. A group
   * of its own when left out, and `null` for a creative the library gives no
   * group, as it does for a few.
   */
  groupId?: string | null;
  /** The library's name for the format, such as `VIDEO` or `DCO`. `IMAGE` when left out. */
  format?: string;
  /** The codes of the countries the library says the creative reached. None when left out. */
  countries?: string[];
}

/**
 * Builds one creative record in the shape the API returns, with one image in
 * both of its sizes. For a carousel, a video or a catalog creative, copy a
 * record from the fixture file and change it. The format named here changes
 * the `display_format` alone, and the record keeps its one image.
 */
export function rawCreative(spec: RawCreativeSpec): RawRecord {
  const pageId = spec.pageId ?? FIXTURE_PAGE_ID;
  const pageName = spec.pageName ?? 'Fixture Trail Co';
  const active = spec.active ?? true;
  const start = spec.start ?? 1792652400;
  const end = spec.end === undefined ? 1795852800 : spec.end;
  const formatted = (seconds: number | null) => (seconds === null ? null : new Date(seconds * 1000).toISOString());

  return {
    ad_archive_id: spec.id,
    ad_library_url: `https://www.facebook.com/ads/library/?id=${spec.id}`,
    page_id: pageId,
    page_name: pageName,
    is_active: active,
    start_date: start,
    start_date_formatted: formatted(start),
    end_date: end,
    end_date_formatted: formatted(end),
    collation_count: spec.versions === undefined ? 1 : spec.versions,
    collation_id: spec.groupId === undefined ? `101${spec.id}` : spec.groupId,
    publisher_platform: ['FACEBOOK', 'INSTAGRAM'],
    targeted_or_reached_countries: spec.countries ?? [],
    snapshot: {
      page_id: pageId,
      page_name: pageName,
      page_profile_uri: `https://www.facebook.com/page-${pageId}-example/`,
      body: { text: spec.text ?? `Creative ${spec.id}` },
      title: spec.title ?? `Title ${spec.id}`,
      link_description: null,
      cta_text: 'Shop now',
      cta_type: 'SHOP_NOW',
      display_format: spec.format ?? 'IMAGE',
      link_url: spec.linkUrl ?? `https://fixture-trail.example/products/item-${spec.id}`,
      images: [
        {
          original_image_url: `https://media.fixture-trail.example/creatives/${spec.id}-original.jpg`,
          resized_image_url: `https://media.fixture-trail.example/creatives/${spec.id}-resized.jpg`,
          watermarked_resized_image_url: '',
          image_crops: [],
        },
      ],
      videos: [],
      cards: [],
    },
  };
}

/** Builds `count` creatives with library ids that count up from `firstId`. */
export function rawCreatives(
  count: number,
  spec: Omit<RawCreativeSpec, 'id'> & { firstId?: number } = {},
): RawRecord[] {
  const { firstId = 880000000001, ...rest } = spec;
  return Array.from({ length: count }, (_, index) => rawCreative({ ...rest, id: String(firstId + index) }));
}

export interface RawPageInfoSpec {
  pageId: string;
  pageName?: string;
  likes?: number;
  /** The library's word for the page's verification, such as `BLUE_VERIFIED` or `NOT_VERIFIED`. */
  verification?: string;
  category?: string;
  /** `null` builds a page with no Instagram account. */
  instagram?: { username: string; followers: number; verified?: boolean } | null;
  /** The name of the confirmed owner. `null` builds a page with none. */
  owner?: string | null;
  /** `null` builds a page with no about text. */
  about?: string | null;
  /** When the page was created, in seconds since 1970. */
  createdAt?: number;
  /** When its name changed, in seconds since 1970, once for each change. */
  nameChangedAt?: number[];
  /** The countries the page is managed from, with the number of people in each. */
  managedFrom?: { country: string; people: number }[];
  /** The pages of the same brand in other countries. */
  relatedPages?: { pageId: string; pageName: string; country: string; countryName: string }[];
}

/**
 * Builds what the API returns as `page_info` for a list request that asks
 * for it, in the shape of a real answer. Every value is invented.
 */
export function rawPageInfo(spec: RawPageInfoSpec): RawRecord {
  const { pageId } = spec;
  const pageName = spec.pageName ?? 'Fixture Trail Co';
  const profile = `https://www.facebook.com/page-${pageId}-example/`;
  const instagram =
    spec.instagram === undefined ? { username: 'fixture_trail_example', followers: 9400 } : spec.instagram;
  const owner = spec.owner === undefined ? 'Fixture Trail Holdings Example' : spec.owner;
  const about = spec.about === undefined ? 'Packs, bottles and caps for long days out.' : spec.about;
  const verification = spec.verification ?? 'NOT_VERIFIED';
  const category = spec.category ?? 'Outdoor equipment store';

  return {
    page: {
      name: pageName,
      id: pageId,
      url: profile,
      about: about === null ? null : { text: about },
      is_delegate_page_with_linked_primary_profile: false,
      confirmed_page_owner:
        owner === null
          ? null
          : {
              name: owner,
              information: {
                address: { city: null, country: 'US', postal_code: null, state: null },
                phone_number: null,
              },
              id: `61${pageId}`,
            },
      pages_transparency_info: {
        history_items: [
          { event_time: spec.createdAt ?? 1394611200, item_type: 'CREATION' },
          ...(spec.nameChangedAt ?? []).map((changedAt) => ({ event_time: changedAt, item_type: 'NAME_CHANGE' })),
        ],
        state_media_country_label: null,
        id: pageId,
        admin_locations: {
          admin_country_counts: (
            spec.managedFrom ?? [
              { country: 'United States', people: 4 },
              { country: 'Canada', people: 1 },
            ]
          ).map((entry, index) => ({
            count: entry.people,
            country: { iso_name: entry.country, id: `71${pageId}${index}` },
          })),
        },
      },
    },
    ad_library_page_info: {
      page_info: {
        page_name: pageName,
        page_is_deleted: false,
        page_is_actioned: false,
        profile_photo: `https://media.fixture-trail.example/pages/${pageId}-profile.jpg`,
        related_pages: (spec.relatedPages ?? []).map((related) => ({
          category_name: category,
          country: related.country,
          country_name: related.countryName,
          page_id: related.pageId,
          page_name: related.pageName,
          page_verification: verification,
          profile_image_uri: `https://media.fixture-trail.example/pages/${related.pageId}-profile.jpg`,
        })),
        has_blank_ads: false,
        hidden_ads: 0,
        page_profile_uri: profile,
        page_id: pageId,
        page_verification: verification,
        entity_type: 'PAGE',
        page_alias: `page-${pageId}-example`,
        likes: spec.likes ?? 18250,
        page_category: category,
        ig_verification: instagram?.verified ?? false,
        ig_username: instagram?.username ?? null,
        ig_followers: instagram?.followers ?? null,
      },
    },
    ad_library_user: null,
    ad_library_system_status: { system_status: { status: 'OK', active_issues: [] } },
    xfb_ad_library_is_captcha_required: false,
  };
}

export interface RawVariantSpec {
  id: string;
  title?: string;
  /** A decimal number in text, such as `89.00`. */
  price: string;
  compareAtPrice?: string | null;
  available?: boolean;
  /** The stock-keeping code. `SKU-<id>` when left out. */
  sku?: string;
  /** How many the store says it has left. Only a product in the `custom` shape carries it. */
  inventoryQuantity?: number;
}

/**
 * The two shapes the API answers a product in. `standard` is the one of an
 * ordinary Shopify storefront. `custom` is the one of a store with a
 * storefront of its own: its variants carry other keys, with an inventory
 * quantity among them, the product carries a rating, and it has no tags and
 * no options.
 */
export type RawProductShape = 'standard' | 'custom';

export interface RawProductSpec {
  /** The product's address, as `https://<store>/products/<handle>`. */
  url: string;
  name?: string;
  currency?: string | null;
  variants: RawVariantSpec[];
  /** `standard` when left out. */
  shape?: RawProductShape;
  /** The store's name when left out. */
  brand?: string;
  /** What the store files the product under. None when left out. */
  type?: string;
  /** None when left out. The API gives it as the store wrote it, which can be markup. */
  description?: string;
  /** None when left out. A product in the `custom` shape has none. */
  tags?: string[];
  /** None when left out. A product in the `custom` shape has none. */
  options?: { name: string; values: string[] }[];
  /** The addresses of the product's images. None when left out. */
  images?: string[];
  /** Only a product in the `custom` shape carries a rating and a review count. */
  rating?: number;
  reviewCount?: number;
}

function lowest(values: (string | null | undefined)[]): string | null {
  const numbers = values.filter((value): value is string => typeof value === 'string');
  return numbers.reduce<string | null>(
    (least, value) => (least === null || Number(value) < Number(least) ? value : least),
    null,
  );
}

function highest(values: string[]): string | null {
  return values.reduce<string | null>(
    (most, value) => (most === null || Number(value) > Number(most) ? value : most),
    null,
  );
}

/** One variant with the keys an ordinary Shopify storefront gives it. */
function standardVariant(variant: RawVariantSpec, productName: string): RawRecord {
  const title = variant.title ?? 'Default Title';
  return {
    id: variant.id,
    title,
    option1: title,
    option2: null,
    option3: null,
    sku: variant.sku ?? `SKU-${variant.id}`,
    requires_shipping: true,
    taxable: true,
    featured_image: null,
    available: variant.available ?? true,
    name: `${productName} - ${title}`,
    public_title: title,
    options: [title],
    price: variant.price,
    weight: 500,
    compare_at_price: variant.compareAtPrice ?? null,
    inventory_management: 'shopify',
    barcode: `00${variant.id}`,
    quantity_rule: { min: 1, max: null, increment: 1 },
    quantity_price_breaks: [],
    requires_selling_plan: false,
    selling_plan_allocations: [],
  };
}

/** One variant with the keys a store with a storefront of its own gives it. */
function customVariant(variant: RawVariantSpec): RawRecord {
  const title = variant.title ?? 'One size';
  const available = variant.available ?? true;
  return {
    id: variant.id,
    inStock: available,
    inventoryQuantity: variant.inventoryQuantity ?? (available ? 5 : 0),
    price: variant.price,
    size: title,
    sku: variant.sku ?? `SKU-${variant.id}`,
    barcode: `00${variant.id}`,
    title,
    available,
    compare_at_price: variant.compareAtPrice ?? null,
  };
}

/** The images of a product as the list of media that goes with them, in the keys of its shape. */
function mediaOf(images: string[], shape: RawProductShape): RawRecord[] {
  return images.map((src, index) =>
    shape === 'custom'
      ? { src, id: `gid-example-media-${index + 1}`, url: src, altText: null, width: 1600, height: 1600 }
      : {
          alt: null,
          id: 31000000000101 + index,
          position: index + 1,
          preview_image: { aspect_ratio: 1, height: 1600, width: 1600, src },
          aspect_ratio: 1,
          height: 1600,
          media_type: 'image',
          src,
          width: 1600,
        },
  );
}

/**
 * Builds one product in the shape the API returns, with the store of the
 * fixture product. The product's own prices and availability follow from its
 * variants, the way a Shopify store reports them: the lowest price, and
 * available when any variant is. Every value is invented.
 */
export function rawProduct(spec: RawProductSpec): RawRecord {
  const base = copy(fixture('product').product) as RawRecord;
  const store = base.store as RawRecord;
  const address = new URL(spec.url);
  const handle = address.pathname.split('/products/')[1]?.replace(/\/$/, '') ?? '';
  const name = spec.name ?? `Product ${handle}`;
  const shape = spec.shape ?? 'standard';
  const custom = shape === 'custom';

  const variants = spec.variants.map((variant) => (custom ? customVariant(variant) : standardVariant(variant, name)));
  const prices = spec.variants.map((variant) => variant.price);
  const images = spec.images ?? [];
  const page = `${address.origin}/products/${handle}`;

  return {
    url: page,
    id: base.id,
    handle,
    name,
    brand: spec.brand ?? store.name,
    description: spec.description ?? null,
    type: spec.type ?? null,
    tags: custom ? [] : (spec.tags ?? []),
    options: custom ? [] : (spec.options ?? []).map((option, index) => ({ ...option, position: index + 1 })),
    price: lowest(prices),
    price_min: lowest(prices),
    price_max: highest(prices),
    compare_at_price: lowest(spec.variants.map((variant) => variant.compareAtPrice)),
    currency: spec.currency === undefined ? 'USD' : spec.currency,
    available: spec.variants.some((variant) => variant.available ?? true),
    images,
    media: mediaOf(images, shape),
    variants,
    selected_variant_id: null,
    variants_complete: custom ? null : true,
    selected_variant_found: true,
    store: { ...store, domain: address.hostname.replace(/^www\./, '') },
    platform: 'shopify',
    ...(custom
      ? {
          colour: 'Slate',
          locale: 'en-GB',
          extraction: 'storefront',
          rating: spec.rating ?? 4.5,
          review_count: spec.reviewCount ?? 12,
          mpn: null,
        }
      : {}),
    source: { urls: [page], observed_at: '2026-11-28T09:00:00+00:00' },
  };
}

/** The texts the product route answers with a 422, word for word. */
export const PRODUCT_FAILURE_TEXTS = {
  /** The store has no page at the address. */
  removed: 'The store answered HTTP 404',
  /** The page is there and holds no Shopify product data. */
  not_shopify:
    'Could not read Shopify product data at this URL. The store may block access or use a custom storefront.',
  store_refused: 'The store refused the product request',
  store_error: 'The store answered HTTP 500',
  store_slow: 'The store took too long to answer',
} as const;

export type ProductFailureSwitch = keyof typeof PRODUCT_FAILURE_TEXTS;

/** What the API says for a product address its request check turns down. It is a list, not a text. */
export const INVALID_PRODUCT_URL_TEXT =
  'Value error, Enter a public Shopify product URL, such as https://store.com/products/product-name';

export type FakeRoute = 'list' | 'creative' | 'product' | 'account';

/**
 * The errors a test can ask for.
 * - `key_refused` 401, `suspended` 403
 * - `rate_limited`, `in_flight`, `daily_cap` 429 with `Retry-After`
 * - `cursor_expired` 410, on the next request that carries a cursor
 * - `source_failed` 502, `busy` 503 with `Retry-After`, `server_timeout` 504, `server_error` 500
 * - `hang` gives no answer until the caller gives up
 */
export type FakeFailure =
  | 'key_refused'
  | 'suspended'
  | 'rate_limited'
  | 'in_flight'
  | 'daily_cap'
  | 'cursor_expired'
  | 'source_failed'
  | 'busy'
  | 'server_timeout'
  | 'server_error'
  | 'hang';

export interface FailOptions {
  /** How many requests fail. One when left out. */
  times?: number;
  /** The seconds in `Retry-After`. `null` leaves the header out of a `busy` answer. */
  retryAfter?: number | null;
  /** Fail only requests to this route. */
  on?: FakeRoute;
}

/** One request the fake received, and how it answered. */
export interface FakeRequest {
  route: FakeRoute | 'unknown';
  method: string;
  path: string;
  /** The query parameters as they were sent, unknown ones included. */
  query: Record<string, string>;
  /** The parsed JSON body, or null. */
  body: unknown;
  status: number;
  /** The credits this request was charged. */
  creditsUsed: number;
  requestId: string | null;
}

export interface FakeVexqoOptions {
  /** The credits the account starts with. 500 when left out, as a trial account has. */
  balance?: number;
  limits?: { requests_per_minute: number; max_concurrency: number; daily_credit_cap: number | null };
  /** Prices that differ from the public list, in the names of `credit_costs`. */
  creditCosts?: Record<string, number>;
}

export interface FakeVexqo {
  /** Pass as the API address. */
  readonly url: string;
  /** The only key the fake accepts. */
  readonly apiKey: string;
  /** Pass in place of `fetch`. */
  fetch: typeof fetch;

  /** The credits left. A test may set it between calls. */
  balance: number;
  /** True makes every request answer 403. */
  suspended: boolean;
  limits: { requests_per_minute: number; max_concurrency: number; daily_credit_cap: number | null };
  /** The price list the fake charges by and shows in the account read. */
  creditCosts: Record<string, number>;

  /** Sets the creatives a page runs now, the ones that stopped, or both. A list left out stays as it is. */
  setPage(pageId: string, creatives: { live?: RawRecord[]; stopped?: RawRecord[] }): void;
  /** The lists of a page, to read or to change in place. */
  page(pageId: string): { live: RawRecord[]; stopped: RawRecord[] };
  /**
   * Sets what a list request that asks for the page's details answers as
   * `page_info`. `null` makes it answer none, as the API does when it could
   * not get them. A page that was never set answers details made up from its
   * id and the name on its creatives.
   */
  setPageInfo(pageId: string, pageInfo: RawRecord | null): void;
  /** Sets what a keyword search for `query` finds. */
  setSearch(query: string, records: RawRecord[]): void;
  /**
   * Sets what the read of one creative answers for the id of `record`, ahead
   * of the page lists. Without it, that read looks the id up in every list.
   */
  setCreative(record: RawRecord): void;
  /** Adds or replaces a product, under the address in its `url`. */
  setProduct(product: RawRecord): void;
  /** Makes the reads of a product answer 422 with the text of `failure`. `null` lets them succeed again. */
  failProduct(url: string, failure: ProductFailureSwitch | null): void;

  /** Makes the next request, or the next `times` requests, fail. */
  failNext(failure: FakeFailure, options?: FailOptions): void;
  /**
   * Cuts the next list answer short after `kept` creatives, the way the API
   * answers when it could not get the rest: `refused_requests` is 1 and
   * `next_cursor` points at the first creative that is missing.
   */
  refuseNextPage(kept: number): void;
  /**
   * Makes each page after the first start `count` creatives early, so it
   * repeats the last creatives of the page before. The library's list is
   * live, and a creative can move between two requests.
   */
  repeatAcrossPages(count: number): void;
  /**
   * Makes every cursor answer the top of the results. The documentation says
   * this can happen for a cursor that is no longer known, with no error.
   */
  forgetCursors(): void;

  /** Every request received, oldest first. */
  readonly requests: FakeRequest[];
  /** The credits charged over all requests. */
  readonly creditsCharged: number;
}

interface Answer {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  creditsUsed?: number;
  requestId?: string | null;
}

/** A 422 in the list shape the API gives for a parameter or a body it turns down. */
function invalid(location: string[], message: string, input: unknown): Answer {
  return { status: 422, body: { detail: [{ type: 'value_error', loc: location, msg: message, input }] } };
}

function isTrue(value: string | undefined): boolean {
  return value !== undefined && ['true', '1', 'yes', 'on'].includes(value.toLowerCase());
}

/** The product address the API keeps: the store and the handle, with no query. */
function productAddress(url: string): { address: string; variant: string | null } | null {
  let parts: URL;
  try {
    parts = new URL(url);
  } catch {
    return null;
  }
  const path = /^(\/[a-zA-Z]{2}(?:-[a-zA-Z]{2})?)?(?:\/collections\/[^/]+)?\/products\/([^/]+?)\/?$/.exec(
    parts.pathname,
  );
  if (!['http:', 'https:'].includes(parts.protocol) || !path) return null;
  if (parts.hostname === 'localhost' || /^[\d.]+$/.test(parts.hostname)) return null;
  return {
    address: `${parts.protocol}//${parts.host.toLowerCase()}${path[1] ?? ''}/products/${path[2]}`,
    variant: parts.searchParams.get('variant'),
  };
}

// A cursor of the API is a count, a colon and a text. A client passes it back
// as it came and never reads it. This one holds the place in the list.
const CURSOR = /^0:fk([0-9a-z]+)$/;

function cursorFor(offset: number): string {
  return `0:fk${offset.toString(36)}`;
}

function offsetOf(cursor: string): number | null {
  const match = CURSOR.exec(cursor);
  return match?.[1] ? Number.parseInt(match[1], 36) : null;
}

export function createFakeVexqo(options: FakeVexqoOptions = {}): FakeVexqo {
  const pageFixture = fixture('page-creatives');
  const accountFixture = fixture('account');

  const pages = new Map<string, { live: RawRecord[]; stopped: RawRecord[] }>();
  const pageInfos = new Map<string, RawRecord | null>();
  const searches = new Map<string, RawRecord[]>();
  const singles = new Map<string, RawRecord>();
  const products = new Map<string, RawRecord>();
  const productFailures = new Map<string, ProductFailureSwitch>();

  const failures: { failure: FakeFailure; left: number; retryAfter: number | null | undefined; on?: FakeRoute }[] = [];
  let refuseAfter: number | null = null;
  let repeat = 0;
  let cursorsForgotten = false;

  const requests: FakeRequest[] = [];
  let creditsCharged = 0;
  let requestCount = 0;

  pages.set(FIXTURE_PAGE_ID, {
    live: copy(pageFixture.live) as RawRecord[],
    stopped: copy(pageFixture.stopped) as RawRecord[],
  });
  const fixtureProduct = copy(fixture('product').product) as RawRecord;
  products.set(String(fixtureProduct.url), fixtureProduct);

  const fake: FakeVexqo = {
    url: FAKE_API_URL,
    apiKey: FAKE_API_KEY,
    fetch: (input, init) => handle(input, init),
    balance: options.balance ?? 500,
    suspended: false,
    limits: options.limits ?? (copy(accountFixture.limits) as FakeVexqo['limits']),
    creditCosts: { ...(accountFixture.credit_costs as Record<string, number>), ...options.creditCosts },

    setPage(pageId, creatives) {
      const lists = fake.page(pageId);
      if (creatives.live) lists.live = creatives.live;
      if (creatives.stopped) lists.stopped = creatives.stopped;
    },
    page(pageId) {
      let lists = pages.get(pageId);
      if (!lists) {
        lists = { live: [], stopped: [] };
        pages.set(pageId, lists);
      }
      return lists;
    },
    setPageInfo(pageId, pageInfo) {
      pageInfos.set(pageId, pageInfo);
    },
    setSearch(query, records) {
      searches.set(query.trim().toLowerCase(), records);
    },
    setCreative(record) {
      singles.set(String(record.ad_archive_id), record);
    },
    setProduct(product) {
      products.set(String(product.url), product);
    },
    failProduct(url, failure) {
      const address = productAddress(url)?.address ?? url;
      if (failure === null) productFailures.delete(address);
      else productFailures.set(address, failure);
    },
    failNext(failure, failOptions = {}) {
      failures.push({ failure, left: failOptions.times ?? 1, retryAfter: failOptions.retryAfter, on: failOptions.on });
    },
    refuseNextPage(kept) {
      refuseAfter = kept;
    },
    repeatAcrossPages(count) {
      repeat = count;
    },
    forgetCursors() {
      cursorsForgotten = true;
    },
    requests,
    get creditsCharged() {
      return creditsCharged;
    },
  };

  /** Takes the next failure that applies to the request, if one waits. */
  function nextFailure(route: FakeRoute, hasCursor: boolean, among: FakeFailure[]) {
    const index = failures.findIndex(
      (entry) =>
        among.includes(entry.failure) &&
        (entry.on === undefined || entry.on === route) &&
        (entry.failure !== 'cursor_expired' || hasCursor),
    );
    const entry = failures[index];
    if (!entry) return null;
    entry.left -= 1;
    if (entry.left <= 0) failures.splice(index, 1);
    return entry;
  }

  function units(count: number, perCredit: number): number {
    return Math.max(1, Math.ceil(count / perCredit));
  }

  /** The headers of a request that got past the account checks, charged or not. */
  function metered(requestId: string, credits: number): Record<string, string> {
    return {
      'Cache-Control': 'private, no-store',
      'X-Request-Id': requestId,
      'X-Credits-Used': String(credits),
      'X-Credits-Remaining': String(fake.balance),
    };
  }

  /** The key check every route starts with. */
  function refusedKey(key: string | null, route: FakeRoute): Answer | null {
    if (key === null) {
      return {
        status: 401,
        body: { detail: 'The X-API-Key header is missing' },
        headers: { 'WWW-Authenticate': 'APIKey' },
      };
    }
    if (key !== FAKE_API_KEY || nextFailure(route, false, ['key_refused'])) {
      return {
        status: 401,
        body: { detail: 'The API key is unknown or was revoked' },
        headers: { 'WWW-Authenticate': 'APIKey' },
      };
    }
    if (fake.suspended || nextFailure(route, false, ['suspended'])) {
      return { status: 403, body: { detail: 'This account is suspended' } };
    }
    return null;
  }

  /**
   * The account checks of a request that costs credits: the limits, then the
   * hold. A request refused here was not let in, so it gets no request id and
   * no credit headers.
   */
  function refusedByAccount(route: FakeRoute, hold: number): Answer | null {
    const limited = nextFailure(route, false, ['rate_limited', 'in_flight', 'daily_cap']);
    if (limited?.failure === 'rate_limited') {
      return {
        status: 429,
        body: { detail: `Rate limit reached: ${fake.limits.requests_per_minute} requests a minute` },
        headers: { 'Retry-After': String(limited.retryAfter ?? 1) },
      };
    }
    if (limited?.failure === 'in_flight') {
      return {
        status: 429,
        body: { detail: `Too many requests in flight: this account runs ${fake.limits.max_concurrency} at a time` },
        headers: { 'Retry-After': '1' },
      };
    }
    if (limited?.failure === 'daily_cap') {
      return {
        status: 429,
        body: {
          detail:
            `The daily cap of ${fake.limits.daily_credit_cap ?? 100} credits of this account is reached: ` +
            'it starts again at midnight UTC',
        },
        headers: { 'Retry-After': String(limited.retryAfter ?? 43200) },
      };
    }
    if (fake.balance < hold) {
      return {
        status: 402,
        body: {
          detail: `Not enough credits: this request can cost up to ${hold} and the balance is ${fake.balance}`,
        },
      };
    }
    return null;
  }

  /** The failures of the work itself. The request was let in, so it has an id and is charged nothing. */
  function failedWork(route: FakeRoute, hasCursor: boolean, requestId: string): Answer | null {
    const failed = nextFailure(route, hasCursor, [
      'cursor_expired',
      'source_failed',
      'busy',
      'server_timeout',
      'server_error',
    ]);
    if (!failed) return null;
    if (failed.failure === 'server_error') {
      // An error the API has no status for answers as a plain 500, with no JSON.
      return { status: 500, body: 'Internal Server Error' };
    }
    const headers = metered(requestId, 0);
    let status = 502;
    let detail = 'The Ad Library answered no search';
    if (failed.failure === 'cursor_expired') {
      status = 410;
      detail =
        'The cursor is no longer kept. The cursor of a long search lasts 24 hours, and 15 minutes once a ' +
        'request has read on from it: start the search again';
    } else if (failed.failure === 'busy') {
      status = 503;
      detail = 'The service is busy';
      if (failed.retryAfter !== null) headers['Retry-After'] = String(failed.retryAfter ?? 60);
    } else if (failed.failure === 'server_timeout') {
      status = 504;
      detail = 'Timed out';
    }
    return { status, body: { detail }, headers, creditsUsed: 0, requestId };
  }

  function charge(credits: number): void {
    fake.balance -= credits;
    creditsCharged += credits;
  }

  function withLinks(record: RawRecord): RawRecord {
    return { ...copy(record), links: { details: `${FAKE_API_URL}/facebook/ads/${String(record.ad_archive_id)}` } };
  }

  /** What a list request that asks for the details of a page gets as `page_info`. */
  function pageInfoOf(pageId: string): RawRecord | null {
    const set = pageInfos.get(pageId);
    if (set !== undefined) return copy(set);
    const lists = pages.get(pageId) ?? { live: [], stopped: [] };
    const named = [...lists.live, ...lists.stopped].find((record) => typeof record.page_name === 'string');
    return rawPageInfo({ pageId, pageName: named ? String(named.page_name) : `Page ${pageId}` });
  }

  function list(query: Record<string, string>): Answer {
    const q = (query.q ?? '').trim() || null;
    const pageId = query.page_id ?? null;
    const limit = query.limit === undefined ? 30 : Number(query.limit);
    const country = query.country ?? 'ALL';
    const status = query.active_status ?? 'active';
    const view = query.view ?? 'raw';
    const cursor = query.cursor ?? null;

    if (query.q !== undefined && query.q.length > 100) {
      return invalid(['query', 'q'], 'String should have at most 100 characters', query.q);
    }
    if (pageId !== null && !/^\d+$/.test(pageId)) {
      return invalid(['query', 'page_id'], "String should match pattern '^[0-9]+$'", pageId);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return invalid(['query', 'limit'], 'Input should be a whole number from 1 to 100', query.limit);
    }
    if (!/^(?:ALL|[A-Za-z]{2})$/.test(country)) {
      return invalid(['query', 'country'], "String should match pattern '^(?:ALL|[A-Za-z]{2})$'", country);
    }
    if (!['active', 'inactive', 'all'].includes(status)) {
      return invalid(['query', 'active_status'], "Input should be 'active', 'inactive' or 'all'", status);
    }
    if (!['raw', 'compact'].includes(view)) {
      return invalid(['query', 'view'], "Input should be 'raw' or 'compact'", view);
    }
    if (cursor !== null && (cursor.length < 2 || cursor.length > 4200)) {
      return invalid(['query', 'cursor'], 'String should have from 2 to 4200 characters', cursor);
    }
    if (q === null && pageId === null) {
      return { status: 422, body: { detail: 'Give a search text as q, a page_id, or both' } };
    }
    const withPageInfo = isTrue(query.include_page_info);
    if (withPageInfo && pageId === null) {
      return { status: 422, body: { detail: 'include_page_info needs a page_id: it describes one page' } };
    }
    if (withPageInfo && cursor !== null) {
      return {
        status: 422,
        body: { detail: 'include_page_info goes with the first ads of a search, not with a cursor' },
      };
    }
    const cursorOffset = cursor === null ? 0 : offsetOf(cursor);
    if (cursorOffset === null) {
      return {
        status: 422,
        body: { detail: 'The cursor is not one this API gave: pass next_cursor of an answer as it came' },
      };
    }
    if (view !== 'raw') {
      throw new Error('The fake Vexqo serves the raw view only');
    }

    // The most the request can cost is held before it runs. The two options
    // below raise that hold far above the price of the search itself.
    const hold =
      units(limit, fake.creditCosts.facebook_ads_per_credit ?? 10) +
      (isTrue(query.include_products) ? 100 * (fake.creditCosts.product_link ?? 1) : 0) +
      (isTrue(query.include_ad_details) ? limit * (fake.creditCosts.facebook_ad_details ?? 2) : 0);
    const refused = refusedByAccount('list', hold);
    if (refused) return refused;

    requestCount += 1;
    const requestId = `fake-request-${requestCount}`;
    const failed = failedWork('list', cursor !== null, requestId);
    if (failed) return failed;

    let records: RawRecord[];
    if (pageId !== null) {
      const lists = pages.get(pageId) ?? { live: [], stopped: [] };
      records =
        status === 'active' ? lists.live : status === 'inactive' ? lists.stopped : [...lists.live, ...lists.stopped];
    } else {
      records = searches.get((q ?? '').toLowerCase()) ?? [];
    }

    let offset = cursor === null || cursorsForgotten ? 0 : Math.max(0, cursorOffset - repeat);
    offset = Math.min(offset, records.length);
    let returned = records.slice(offset, offset + limit);
    let refusedRequests = 0;
    if (refuseAfter !== null) {
      if (returned.length > refuseAfter) {
        returned = returned.slice(0, refuseAfter);
        refusedRequests = 1;
      }
      refuseAfter = null;
    }
    const end = offset + returned.length;
    const hasMore = end < records.length;
    const nextCursor = hasMore ? cursorFor(end) : null;

    const credits = Math.min(hold, units(returned.length, fake.creditCosts.facebook_ads_per_credit ?? 10));
    charge(credits);

    const parameters = {
      q,
      page_id: pageId,
      search_type: 'keyword_unordered',
      country: country.toUpperCase(),
      active_status: status,
      ad_type: 'all',
      media_type: 'all',
      start_date: null,
      end_date: null,
      platforms: [],
      languages: [],
      sort_by: 'total_impressions',
      limit,
      cursor,
      include_products: false,
      include_page_info: withPageInfo,
      include_creative_assets: false,
      view: 'raw',
    };
    const address = (extra: Record<string, string>) =>
      `${FAKE_API_URL}/facebook/ads?${new URLSearchParams({ ...query, ...extra }).toString()}`;

    return {
      status: 200,
      body: {
        search_parameters: parameters,
        search_information: {
          // The library gives the total with its first page only.
          total_results: cursor === null ? records.length : null,
          ads_returned: returned.length,
          has_more: hasMore,
          next_cursor: nextCursor,
          refused_requests: refusedRequests,
          ad_library_url: `https://www.facebook.com/ads/library/?active_status=${status}&country=${parameters.country}`,
        },
        // The details of the page come only with a request that asks for them.
        ...(withPageInfo && pageId !== null ? { page_info: pageInfoOf(pageId) } : {}),
        ads: returned.map(withLinks),
        links: { self: address({}), next: nextCursor === null ? null : address({ cursor: nextCursor }) },
        response_metadata: {
          view: 'raw',
          schema_version: '2026-11-25',
          missing_values: 'Unknown or not supplied by the source; never infer zero.',
        },
      },
      headers: metered(requestId, credits),
      creditsUsed: credits,
      requestId,
    };
  }

  function creative(libraryId: string): Answer {
    if (!/^\d+$/.test(libraryId)) {
      return invalid(['path', 'ad_id'], "String should match pattern '^[0-9]+$'", libraryId);
    }
    const price = fake.creditCosts.facebook_ad_details ?? 2;
    const refused = refusedByAccount('creative', price);
    if (refused) return refused;

    requestCount += 1;
    const requestId = `fake-request-${requestCount}`;
    const failed = failedWork('creative', false, requestId);
    if (failed) return failed;

    const everyList = [...pages.values()].flatMap((lists) => [...lists.live, ...lists.stopped]);
    const record =
      singles.get(libraryId) ??
      [...everyList, ...[...searches.values()].flat()].find((entry) => String(entry.ad_archive_id) === libraryId);
    if (!record) {
      return {
        status: 404,
        body: { detail: `The Ad Library shows no ad with the ID ${libraryId}` },
        headers: metered(requestId, 0),
        creditsUsed: 0,
        requestId,
      };
    }

    charge(price);
    return {
      status: 200,
      body: {
        ad: withLinks(record),
        ad_details: {
          violation_types: [],
          transparency_by_location: { br_transparency: null, eu_transparency: null, uk_transparency: null },
        },
        refused_requests: 0,
        links: { self: `${FAKE_API_URL}/facebook/ads/${libraryId}` },
        response_metadata: {
          view: 'raw',
          schema_version: '2026-11-25',
          missing_values: 'Unknown or not supplied by the source; never infer zero.',
        },
      },
      headers: metered(requestId, price),
      creditsUsed: price,
      requestId,
    };
  }

  function product(body: unknown): Answer {
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return invalid(['body'], 'Input should be a valid dictionary or object to extract fields from', body);
    }
    const fields = body as RawRecord;
    // The body takes `url` and nothing else. An unknown field is turned down, not ignored.
    const extra = Object.keys(fields).find((name) => name !== 'url');
    if (extra !== undefined) {
      return {
        status: 422,
        body: {
          detail: [
            {
              type: 'extra_forbidden',
              loc: ['body', extra],
              msg: 'Extra inputs are not permitted',
              input: fields[extra],
            },
          ],
        },
      };
    }
    const url = typeof fields.url === 'string' ? fields.url.trim() : '';
    const target = url.length >= 10 && url.length <= 2048 ? productAddress(url) : null;
    if (!target) return invalid(['body', 'url'], INVALID_PRODUCT_URL_TEXT, fields.url);

    const price = fake.creditCosts.shopify_product ?? 2;
    const refused = refusedByAccount('product', price);
    if (refused) return refused;

    requestCount += 1;
    const requestId = `fake-request-${requestCount}`;
    const failed = failedWork('product', false, requestId);
    if (failed) return failed;

    const found = products.get(target.address);
    // A store answers 404 for a product it does not have.
    const failure = productFailures.get(target.address) ?? (found ? null : 'removed');
    if (failure !== null || !found) {
      return {
        status: 422,
        body: { detail: PRODUCT_FAILURE_TEXTS[failure ?? 'removed'] },
        headers: metered(requestId, 0),
        creditsUsed: 0,
        requestId,
      };
    }

    const answered = copy(found);
    if (target.variant !== null) {
      const variants = Array.isArray(answered.variants) ? (answered.variants as RawRecord[]) : [];
      const chosen = variants.find((variant) => String(variant.id) === target.variant);
      answered.selected_variant_id = target.variant;
      answered.selected_variant_found = chosen !== undefined;
      if (chosen) {
        answered.price = chosen.price;
        answered.compare_at_price = chosen.compare_at_price ?? null;
        answered.available = chosen.available;
      }
    }

    charge(price);
    return {
      status: 200,
      body: { product: answered, credits_charged: price },
      headers: metered(requestId, price),
      creditsUsed: price,
      requestId,
    };
  }

  function account(): Answer {
    // The account read is free and is no counted request, so it has no credit headers.
    return {
      status: 200,
      body: {
        ...copy(accountFixture),
        credits: { balance: fake.balance },
        limits: { ...fake.limits },
        credit_costs: { ...fake.creditCosts },
      },
    };
  }

  async function handle(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): Promise<Response> {
    const request = input instanceof Request ? input : null;
    const address = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    const signal = init?.signal ?? request?.signal ?? null;
    const query = Object.fromEntries(address.searchParams.entries());

    let body: unknown = null;
    if (typeof init?.body === 'string' && init.body !== '') {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }

    const single = /^\/facebook\/ads\/([^/]+)$/.exec(address.pathname);
    let route: FakeRequest['route'] = 'unknown';
    if (method === 'GET' && address.pathname === '/facebook/ads') route = 'list';
    else if (method === 'GET' && single) route = 'creative';
    else if (method === 'POST' && address.pathname === '/shopify') route = 'product';
    else if (method === 'GET' && address.pathname === '/account') route = 'account';

    const entry: FakeRequest = {
      route,
      method,
      path: address.pathname,
      query,
      body,
      status: 0,
      creditsUsed: 0,
      requestId: null,
    };
    requests.push(entry);

    if (route !== 'unknown' && nextFailure(route, false, ['hang'])) {
      // Like a server that never answers: the request ends when the caller gives up.
      return new Promise<Response>((_, reject) => {
        const giveUp = () => reject(new DOMException('This operation was aborted', 'AbortError'));
        if (signal?.aborted) giveUp();
        else signal?.addEventListener('abort', giveUp, { once: true });
      });
    }

    const bearer = /^bearer\s+(.+)$/i.exec(headers.get('authorization') ?? '');
    const key = headers.get('x-api-key') ?? bearer?.[1]?.trim() ?? null;

    let answer: Answer;
    if (route === 'unknown') {
      answer = { status: 404, body: { detail: 'Not Found' } };
    } else {
      answer =
        refusedKey(key, route) ??
        (route === 'list'
          ? list(query)
          : route === 'creative'
            ? creative(decodeURIComponent(single?.[1] ?? ''))
            : route === 'product'
              ? product(body)
              : account());
    }

    entry.status = answer.status;
    entry.creditsUsed = answer.creditsUsed ?? 0;
    entry.requestId = answer.requestId ?? null;

    if (typeof answer.body === 'string') {
      return new Response(answer.body, {
        status: answer.status,
        headers: { 'Content-Type': 'text/plain; charset=utf-8', ...answer.headers },
      });
    }
    return new Response(JSON.stringify(answer.body), {
      status: answer.status,
      headers: { 'Content-Type': 'application/json', ...answer.headers },
    });
  }

  return fake;
}
