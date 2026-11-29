// The shapes the server sends and the web app receives. Both sides import
// them from here, so this file imports nothing from the server.

/** A page in Meta's library: the party that runs a competitor's creatives. */
export interface PageSummary {
  /** The id of the page in Meta's library, in digits. */
  id: string;
  /** Null when no creative that carries the name was read. */
  name: string | null;
  /** The address of the page's profile. */
  profileUrl: string | null;
}

/**
 * `needs_page` is a competitor saved by its store address alone, because no
 * page was found for it. It is never refreshed until a page is added.
 */
export type CompetitorState = 'active' | 'paused' | 'needs_page';

/** One competitor, as the watchlist shows it. */
export interface CompetitorSummary {
  id: string;
  name: string;
  /** The store's domain, with no `www.` and no path. Null for a competitor followed by its page alone. */
  storeDomain: string | null;
  page: PageSummary | null;
  /** A two-letter country code, or `ALL`. */
  country: string;
  state: CompetitorState;
  refreshIntervalHours: number;
  /**
   * When the next refresh is due, in milliseconds since 1970. Null means
   * never: the competitor is paused or has no page yet.
   */
  nextRunAt: number | null;
  lastSuccessAt: number | null;
  /** False until the first load has finished. */
  firstLoadDone: boolean;
  createdAt: number;
  /**
   * True for a competitor of the built-in sample set. That is an invented
   * store, shown until the workspace can have data of its own, and it cannot
   * be changed or removed. False for a competitor of a workspace.
   */
  isSample: boolean;
}

/**
 * Why a competitor's creatives come without product data. The code is stable,
 * and the web app words it.
 *
 * - `store_not_shopify`: product data is read from Shopify stores only, and
 *   this store answered as none.
 */
export type MissingProductDataReason = 'store_not_shopify';

/** One competitor with its settings. */
export interface CompetitorDetail extends CompetitorSummary {
  /** Whether the first load also reads the creatives that already stopped. */
  loadStoppedCreatives: boolean;
  storePlatform: 'unknown' | 'shopify' | 'not_shopify';
  /** Why no product data is read for the competitor. Null while it is read. */
  missingProductData: MissingProductDataReason | null;
}

/** What following a competitor is expected to cost, in credits. */
export interface PreviewEstimate {
  /** One refresh. */
  perRun: number;
  /** The first load: one refresh, plus the stopped creatives when that load is on. */
  firstLoad: number;
  /** The refreshes of 30 days at `refreshIntervalHours`. */
  perMonth: number;
  /** The distinct products the estimate counts on. */
  products: number;
  refreshIntervalHours: number;
}

/** What the app found for a store address, a page or both, before anything is saved. */
export interface CompetitorPreview {
  /** The page the preview read. Null when a store address matched no page. */
  page: PageSummary | null;
  /** The store's domain, as given or as proposed. Null when there is none. */
  storeDomain: string | null;
  /**
   * The half the app found by itself, which the user has yet to confirm. Null
   * when both were given or nothing was found.
   */
  proposed: 'store' | 'page' | null;
  country: string;
  loadStoppedCreatives: boolean;
  /** The creatives the page runs now. Null when there is no page. */
  liveCreatives: number | null;
  /** The creatives of the page that stopped. Null when there is no page or the stopped load is off. */
  stoppedCreatives: number | null;
  /** Null when there is no page, since nothing would be read. */
  estimate: PreviewEstimate | null;
  /** Set when the account has fewer credits left than the first load is expected to cost. */
  balanceWarning: { balance: number; firstLoad: number } | null;
}

/** The answers of the competitor routes. */
export interface CompetitorListResponse {
  competitors: CompetitorSummary[];
}

export interface CompetitorResponse {
  competitor: CompetitorDetail;
}

export interface CompetitorAddedResponse extends CompetitorResponse {
  /** False when the competitor was on the watchlist already, and the answer is that one. */
  created: boolean;
}

export interface CompetitorPreviewResponse {
  preview: CompetitorPreview;
}

/**
 * What an address a creative leads to is: a product page of the competitor's
 * store, another page of that store, or a page on another domain.
 */
export type LinkKind = 'product' | 'not_product' | 'other_store';

/**
 * What the last check of a product found.
 *
 * - `unknown`: no check has answered for the product yet.
 * - `available`, `out_of_stock`: the check read the product.
 * - `removed`: the store has no page at the product's address.
 * - `unreadable`: the store gave no answer that could be read. The next
 *   refresh tries again.
 * - `not_shopify`: the page holds no Shopify product.
 */
export type ProductState = 'unknown' | 'available' | 'out_of_stock' | 'removed' | 'unreadable' | 'not_shopify';

/**
 * One product of a competitor's store. The name, the prices and the
 * availability are what the last check that read the product found, at
 * `lastObservedAt`. They stay when a later check reads nothing.
 */
export interface ProductSummary {
  id: string;
  /**
   * The product's address, with no variant and no tracking. It is an http or
   * https address, so it is safe to show as a link.
   */
  url: string;
  /** The store's own name for the product. Show it as plain text. */
  name: string | null;
  currency: string | null;
  /** A price is a decimal number in text, as the store gives it. This one is the lowest among the variants. */
  lowestPrice: string | null;
  highestPrice: string | null;
  /** The price the store shows as the one before a discount. */
  compareAtPrice: string | null;
  /** Whether the store says the product can be bought. Null when it did not say. */
  available: boolean | null;
  state: ProductState;
  /** When a check last read the product, in milliseconds since 1970. Null when none has. */
  lastObservedAt: number | null;
}

/** A product with the number of running creatives that lead to it. */
export interface TrackedProduct extends ProductSummary {
  liveCreatives: number;
}

/** The answer of `GET /api/competitors/:id/products`: the products most running creatives lead to first. */
export interface ProductListResponse {
  products: TrackedProduct[];
}

/** One destination of a creative. Only http and https addresses are kept, so it is safe to show as a link. */
export interface CreativeLink {
  /** The address without its tracking parameters. */
  url: string;
  /** Says why a link has no product: it is no product page, or it leads to another store. */
  kind: LinkKind;
  /**
   * The product the link leads to. Null for a link that is no `product` link,
   * and for one of a creative that had stopped before the app started to
   * watch, whose product is not tracked.
   */
  product: ProductSummary | null;
}

/**
 * Whether the app holds a copy of a file. `missing` is a file that could not
 * be fetched yet, and the next refresh tries it again. `not_stored` is one the
 * app left out for good: it is above the size limit, or the disk was too full.
 */
export type MediaState = 'stored' | 'missing' | 'not_stored';

/** One image or video of a creative. */
export interface CreativeMediaItem {
  kind: 'image' | 'video';
  state: MediaState;
  /**
   * Where this app serves the stored file, as `/api/media/<hash>`. A file of
   * the sample set is at `/sample/<name>.svg`, which needs no session. Null
   * unless the state is `stored`.
   */
  url: string | null;
  /** The type of the stored file, such as `image/jpeg`. Null unless the state is `stored`. */
  contentType: string | null;
  /**
   * For a video: where this app serves its still image, at an address of the
   * same two forms as `url`. Null for an image, and for a video with no
   * stored still.
   */
  posterUrl: string | null;
}

/** One creative of a competitor, with the copies of its files and the products its links lead to. */
export interface CreativeSummary {
  id: string;
  /** The id Meta's library gives the creative. */
  libraryId: string;
  state: 'live' | 'stopped';
  /** The start time the library reports, in milliseconds since 1970. */
  startedAt: number | null;
  /** Null for a creative that runs, and for a stopped one the library gave no end for. */
  stoppedAt: number | null;
  /** `observed` when a refresh saw the stop, `library` when the library gave the date. */
  stoppedSource: 'observed' | 'library' | null;
  firstSeenAt: number;
  lastSeenAt: number;
  /** The texts are the words of the party behind the creative. Show them as plain text. */
  text: string | null;
  title: string | null;
  description: string | null;
  callToAction: string | null;
  platforms: string[];
  /** True for a creative that the first load of its competitor recorded. */
  isBaseline: boolean;
  media: CreativeMediaItem[];
  links: CreativeLink[];
}

export type TimelineEventType = 'creative_started' | 'creative_stopped' | 'price_changed' | 'availability_changed';

/**
 * A product on one side of a change. A `price_changed` entry carries
 * `currency` and `lowestPrice`, and both sides are in the same currency. An
 * `availability_changed` entry carries `available` and `state`.
 */
export interface ProductValues {
  currency?: string | null;
  lowestPrice?: string | null;
  available?: boolean | null;
  state?: ProductState;
}

/** What a refresh found changed about a product. */
export interface ProductChange {
  before: ProductValues;
  after: ProductValues;
}

/** One entry of a competitor's timeline. */
export interface TimelineEntry {
  id: string;
  type: TimelineEventType;
  /**
   * When the change happened, by the library's own date where it has one. A
   * store gives no date for a change of a product, so such an entry is dated
   * by the refresh that found it.
   */
  happenedAt: number;
  /** When a refresh found the change. */
  observedAt: number;
  /** True for an entry of the first load: what was there before the app started to watch. */
  isBaseline: boolean;
  /** True for a start of a creative that had stopped before. */
  isRestart: boolean;
  /** The creative the entry is about. Null for an entry about a product. */
  creative: CreativeSummary | null;
  /** The product the entry is about, as it is now. Null for an entry about a creative. */
  product: ProductSummary | null;
  /** For an entry about a product: what changed. Null for an entry about a creative. */
  change: ProductChange | null;
  /**
   * For an entry about a product: the creatives whose links lead to it, the
   * ones that started last first. Empty for an entry about a creative.
   */
  linkedCreatives: CreativeSummary[];
}

/** The answer of `GET /api/competitors/:id/timeline`: one page, the newest entries first. */
export interface TimelineResponse {
  events: TimelineEntry[];
  /** Pass as `cursor` to read the next page. Null on the last page. */
  nextCursor: string | null;
}

/** The answer of `GET /api/competitors/:id/creatives`. */
export interface CreativeListResponse {
  creatives: CreativeSummary[];
}

/**
 * Why a request was turned down. The code is stable, so the web app decides
 * by it and never by the message.
 *
 * - `UNAUTHORIZED`: no session.
 * - `INVALID_REQUEST`: a field of the request is missing or wrong.
 * - `NOT_FOUND`: no such record in this workspace.
 * - `KEY_MISSING`: no API key for the data source is set.
 * - `KEY_REFUSED`: the data source refused the API key.
 * - `OUT_OF_CREDITS`: the account has too few credits. Carries `needed` and `balance`.
 * - `PAGE_NOT_FOUND`: the page could not be told from what was given.
 * - `NOTHING_TO_MATCH`: neither a store address nor a page was given.
 * - `ALREADY_TRACKED`: another competitor on the watchlist has this page or store.
 * - `PAGE_ALREADY_SET`: the competitor follows a page already, and a page cannot be swapped.
 * - `SAMPLE_READ_ONLY`: the competitor is one of the sample set, which cannot be changed or removed.
 */
export type ApiErrorCode =
  | 'UNAUTHORIZED'
  | 'INVALID_REQUEST'
  | 'NOT_FOUND'
  | 'KEY_MISSING'
  | 'KEY_REFUSED'
  | 'OUT_OF_CREDITS'
  | 'PAGE_NOT_FOUND'
  | 'NOTHING_TO_MATCH'
  | 'ALREADY_TRACKED'
  | 'PAGE_ALREADY_SET'
  | 'SAMPLE_READ_ONLY';

export interface ApiError {
  code: ApiErrorCode;
  /** A sentence for the user. */
  message: string;
  /** With `OUT_OF_CREDITS`: the most credits the refused request could cost. Null when the data source did not say. */
  needed?: number | null;
  /** With `OUT_OF_CREDITS`: the credits the account has left. */
  balance?: number | null;
}
