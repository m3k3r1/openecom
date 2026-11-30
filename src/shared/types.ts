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

/** A page of the same brand that runs its creatives in another country, as Meta's library lists it. */
export interface RelatedPage {
  /** The id of the page in Meta's library, in digits. */
  id: string;
  /** Written by the party behind the page. Show it as plain text. */
  name: string | null;
  /** The country the page is for: a two-letter code where the library gave one, or else its name. */
  country: string | null;
}

/**
 * What Meta's library says about the page behind a competitor's creatives,
 * as a refresh last read it. A value the library did not give is null, and
 * never zero.
 *
 * `instagramName`, `confirmedOwner`, `about` and the name of a related page
 * are the words of the party behind the page. Show them as plain text, and
 * build no link from them, except the address of the Instagram profile from a
 * name that matches `^[A-Za-z0-9._]{1,30}$`.
 */
export interface PageDetails {
  /** How many people like the page. */
  likes: number | null;
  /** The name of the page's Instagram account, with no `@`. Null for a page with none. */
  instagramName: string | null;
  instagramFollowers: number | null;
  /** Whether Meta marks the page as verified. */
  pageVerified: boolean | null;
  instagramVerified: boolean | null;
  /** The category the page is listed under, such as "Clothing store". */
  category: string | null;
  /** The name of the business that Meta confirmed as the owner of the page. */
  confirmedOwner: string | null;
  /** When the page was created, in milliseconds since 1970. */
  createdAt: number | null;
  /** How many times the name of the page changed. */
  nameChanges: number | null;
  /**
   * The countries the people who manage the page are in, with the number of
   * people in each, in the order the library gives them. A country is a
   * two-letter code or a name, as the library wrote it.
   */
  managedFrom: { country: string; people: number }[];
  /** What the page says about itself. */
  about: string | null;
  /** The pages of the same brand in other countries. */
  relatedPages: RelatedPage[];
  /** When a refresh read all of this, in milliseconds since 1970. */
  readAt: number;
}

/**
 * `needs_page` is a competitor saved by its store address alone, because no
 * page was found for it. It is never refreshed until a page is added.
 */
export type CompetitorState = 'active' | 'paused' | 'needs_page';

/**
 * Why a competitor is stale. The code is stable, and the web app words it.
 *
 * - `incomplete`: the last refresh could not read a list to its end, so it
 *   may have missed creatives, and it recorded no stop.
 * - `failed`: the last refresh ended on an error before it was through.
 */
export type StaleReason = 'incomplete' | 'failed';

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
  /** When a refresh last read everything, in milliseconds since 1970. Null when none has yet. */
  lastSuccessAt: number | null;
  /**
   * True when the last two refreshes or more did not end complete, so what
   * the app shows may be out of date. A paused competitor is never stale.
   */
  isStale: boolean;
  /** Why the competitor is stale. Null unless `isStale` is true. */
  staleReason: StaleReason | null;
  /** False until the first load has finished. */
  firstLoadDone: boolean;
  createdAt: number;
  /**
   * True for a competitor of the built-in sample set. That is an invented
   * store, shown until the workspace can have data of its own, and it cannot
   * be changed or removed. False for a competitor of a workspace.
   */
  isSample: boolean;
  /** How many creatives the competitor runs now. */
  liveCreatives: number;
  /**
   * What the refreshes found in the 7 days before the answer was made. The
   * entries of a first load are left out: they are what was there before the
   * app started to watch, and no change.
   */
  lastWeek: WeekCounts;
  /** The live creatives that started last, five at most, for a row of small images. */
  newestCreatives: CreativePreview[];
}

/** The changes of a competitor in 7 days, by kind. */
export interface WeekCounts {
  /** The creatives that started, a restart included. */
  started: number;
  /** The creatives that stopped. */
  stopped: number;
  /** The changes of a price and of an availability together. */
  productChanges: number;
}

/** What a small image of a creative needs: its first file, and the texts that name it. */
export interface CreativePreview {
  id: string;
  /** The texts are the words of the party behind the creative. Show them as plain text. */
  title: string | null;
  text: string | null;
  /** The first image or video of the creative. Null when it has none. */
  media: CreativeMediaItem | null;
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
  /** What Meta's library says about the competitor's page. Null until a refresh has read it. */
  pageDetails: PageDetails | null;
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
 * store, another page of that store, or a page on another domain. A product
 * page on the store's internal Shopify address, which ends in
 * `.myshopify.com`, is a product page of the store.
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

/**
 * A product with the number of running creatives that lead to it, and three
 * things the store's Shopify data said about it at the last check that read
 * it. Each of the three is null until a check has read the product and stored
 * it.
 */
export interface TrackedProduct extends ProductSummary {
  liveCreatives: number;
  /** The brand the store names for the product. The store wrote it, so show it as plain text. */
  brand: string | null;
  /** What the store files the product under, such as "Backpacks". The store wrote it, so show it as plain text. */
  productType: string | null;
  /** How many variants the store lists for the product. */
  variantCount: number | null;
}

/** The answer of `GET /api/competitors/:id/products`: the products most running creatives lead to first. */
export interface ProductListResponse {
  products: TrackedProduct[];
}

/** One option a product comes in, such as "Size", with the values it can take. The store wrote both. */
export interface ProductOption {
  name: string;
  values: string[];
}

/** One variant of a product, as the store's Shopify data lists it. */
export interface ProductVariantDetail {
  id: string;
  /** The store's name for the variant, or the values of its options. The store wrote it. */
  title: string | null;
  /** The store's own code for the variant. The store wrote it. */
  sku: string | null;
  /** A decimal number in text, in the currency of the product. */
  price: string | null;
  compareAtPrice: string | null;
  /** Whether the store says the variant can be bought. Null when it did not say. */
  available: boolean | null;
  /**
   * How many the store says it has left. Null when the store publishes no
   * number, which most stores do not. It is never zero for that reason.
   */
  inventoryQuantity: number | null;
}

/**
 * What the store's Shopify data said about a product, beyond its name and
 * its prices, at the last check that read the product.
 *
 * All of it was written by the competitor's store: the description, the
 * tags, the names and values of the options, the titles and codes of the
 * variants and the addresses of the images. Show every text as plain text,
 * and build no link from any of it. An image is an address the store gave,
 * so load one only when it is an `https` address.
 *
 * Each list is cut at a number the server keeps, and the description at a
 * length, so one product stays small. A description that was cut ends in "…".
 */
export interface ProductDetails {
  /** The store's description of the product as plain text, with no markup. */
  description: string | null;
  tags: string[];
  options: ProductOption[];
  /** The variants that are kept. `variantCount` of the product is how many the store lists. */
  variants: ProductVariantDetail[];
  /** The addresses of the product's first images. Each is an http or https address. */
  images: string[];
  /** The rating the store shows for the product, on the store's own scale. Null when it publishes none. */
  rating: number | null;
  /** How many reviews the rating is from. */
  reviewCount: number | null;
}

/** What one check that read a product found, or the one check that found it removed. */
export interface PriceObservation {
  /** When the check ran, in milliseconds since 1970. */
  observedAt: number;
  currency: string | null;
  /** The lowest price among the variants, as a decimal number in text. Null for a check that found no price. */
  lowestPrice: string | null;
  highestPrice: string | null;
  compareAtPrice: string | null;
  available: boolean | null;
  /** `available` or `out_of_stock` for a check that read the product, and `removed` for one that found no page. */
  state: ProductState;
}

/** One product with everything the app holds about it. */
export interface ProductDetail extends TrackedProduct {
  /**
   * When a check last asked for the product, whether or not it could read
   * it, in milliseconds since 1970. Null when none has. `lastObservedAt` is
   * the last check that read it.
   */
  lastCheckedAt: number | null;
  /** Null until a check has read the product and stored what the store says about it. */
  details: ProductDetails | null;
  /** What the checks found, the newest first. It holds the newest ones when there are more than it keeps. */
  priceHistory: PriceObservation[];
  /** How many checks left an observation. More than `priceHistory` holds when the list was cut. */
  priceHistoryTotal: number;
  /**
   * The creatives whose links lead to the product: the ones that run, then
   * the ones that stopped, each list with the ones that started last first.
   * A list holds the first ones when there are more than it keeps, and its
   * total says how many there are.
   */
  linkedCreatives: {
    live: CreativeSummary[];
    liveTotal: number;
    stopped: CreativeSummary[];
    stoppedTotal: number;
  };
}

/** The answer of `GET /api/competitors/:id/products/:productId`. */
export interface ProductDetailResponse {
  product: ProductDetail;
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
  /**
   * How many creatives Meta's library groups with this one, itself included,
   * because they show the same thing. Null when the library did not say.
   */
  versionCount: number | null;
  /**
   * The id of the group Meta's library puts the creative in with its
   * versions. The versions of a creative are creatives of their own, each
   * with its own library id, dates and files, and they share this id. Null
   * for a creative the library gave no group, and for one whose group no
   * refresh has stored yet. A creative with none is a group of its own.
   */
  versionGroupId: string | null;
  /**
   * The format, in the library's own name for it: `IMAGE`, `VIDEO`,
   * `CAROUSEL`, `DCO` for one the library puts together from several texts
   * and files, `DPA` for one filled from a product catalog, or another name.
   * Null when the library did not say.
   */
  format: string | null;
  /** The two-letter codes of the countries the library says the creative reached. Empty when it did not say. */
  reachedCountries: string[];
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

/**
 * The answer of `GET /api/competitors/:id/timeline`: one page, the newest
 * entries first. With `kind` set to a `TimelineEventType`, the timeline holds
 * the entries of that type alone, over its whole length, and a cursor reads
 * on within them.
 */
export interface TimelineResponse {
  events: TimelineEntry[];
  /** Pass as `cursor` to read the next page. Null on the last page. */
  nextCursor: string | null;
}

/** The answer of `GET /api/competitors/:id/creatives`: every creative, the ones that started last first. */
export interface CreativeListResponse {
  creatives: CreativeSummary[];
}

/**
 * The creatives that Meta's library counts as versions of one creative, as
 * one entry of a list. A creative with no group is an entry of its own.
 */
export interface CreativeGroup {
  /**
   * The member that stands for the group: the one that started first among
   * the members in the state the list is of. Of two that started together it
   * is the one with the lower library id.
   */
  lead: CreativeSummary;
  /** How many creatives of the group the app holds, the stopped ones included. */
  storedMembers: number;
  /**
   * How many versions the group has: `storedMembers`, or the highest count
   * the library reports for a member when that is more. The library can
   * report more versions than a refresh has read.
   */
  versionCount: number;
}

/**
 * The answer of `GET /api/competitors/:id/creatives/groups`, which takes the
 * same `state` as the list of every creative. The groups whose lead started
 * last come first.
 */
export interface CreativeGroupListResponse {
  groups: CreativeGroup[];
  /** How many creatives of the competitor are in the state asked for. The groups stand for all of them. */
  creativesTotal: number;
}

/**
 * The answer of `GET /api/competitors/:id/creatives/:creativeId/versions`:
 * the group of one creative.
 */
export interface CreativeVersionsResponse {
  /**
   * The stored creatives of the group, the running and the stopped ones, in
   * the order they started. The creative that was asked for is one of them,
   * and the only one when it has no group. It holds the first ones when the
   * group has more than it keeps.
   */
  members: CreativeSummary[];
  /** How many creatives of the group the app holds. More than `members` holds when that list was cut. */
  storedMembers: number;
  /** As in `CreativeGroup`. */
  versionCount: number;
}

/**
 * Whether the account behind a workspace's requests can pay for them. The
 * code is stable, and the web app words it.
 *
 * - `ok`: nothing stands in the way of a refresh.
 * - `key_refused`: the data source refused the API key. Scheduled refreshes
 *   are stopped until the account answers again or another key is saved.
 * - `out_of_credits`: the account had too few credits for a request.
 *   Scheduled refreshes are stopped until the balance covers `creditsNeeded`.
 *
 * In both stopped states everything the app has stored stays readable.
 *
 * On a hosted server that sells subscriptions, the account is the
 * workspace's own balance: `out_of_credits` says that its allowance and its
 * top-ups do not cover a request, and `creditsNeeded` is in credits at the
 * server's rate. `key_refused` does not occur there, because the key is the
 * server's. `WorkspaceAppState.billing` has the reason in the hosted words.
 */
export type CreditState = 'ok' | 'key_refused' | 'out_of_credits';

export interface WorkspaceAppState {
  id: string;
  name: string;
  /**
   * True while the read routes answer this workspace from the sample set,
   * because it cannot have data of its own yet.
   */
  readsSampleData: boolean;
  /**
   * Whether the workspace has stored an API key of its own. A workspace on
   * the hosted version stores none, because every request there goes out
   * with the server's key.
   */
  hasKey: boolean;
  creditState: CreditState;
  /**
   * With `out_of_credits`: the credits the refused request needed. Null when
   * the data source did not say, and in every other state.
   */
  creditsNeeded: number | null;
  /** The address where credits for the data source are bought. */
  buyCreditsUrl: string;
  /**
   * Where the workspace stands with its subscription. It is there only on a
   * hosted server that sells subscriptions, and left out everywhere else.
   */
  billing?: WorkspaceBillingState;
}

/**
 * The answer of `GET /api/app-state`, which needs no session. The web app
 * loads it first and decides by it what to show.
 */
export interface AppStateResponse {
  mode: 'selfhost' | 'hosted';
  /** Whether a new account can be made now. A self-hosted install closes sign-up once it has its account. */
  signUpOpen: boolean;
  /** True for a self-hosted install with no account yet. The first visitor makes it. */
  needsFirstAccount: boolean;
  /**
   * Whether a forgotten password can be reset by mail. Without a mail server
   * it is reset with a command on the server's host.
   */
  passwordResetByMail: boolean;
  /** Null for a request with no session. */
  workspace: WorkspaceAppState | null;
}

/** What the API says about a stored secret: whether there is one, and its mask. It never returns the secret. */
export interface StoredSecret {
  stored: boolean;
  /** A few dots and the last four characters, so a user can tell two secrets apart. Null when none is stored. */
  mask: string | null;
}

/** The answer of `GET /api/settings` and `PATCH /api/settings`. */
export interface SettingsResponse {
  workspace: {
    name: string;
    /** An IANA time zone name, such as `Europe/Lisbon`. */
    timeZone: string;
  };
  /** The workspace's API key for the data source. */
  key: StoredSecret;
  creditState: CreditState;
  /** As in `WorkspaceAppState`. */
  creditsNeeded: number | null;
  /** Whether the server has a mail server to send through. Without one no digest goes out by mail. */
  mailConfigured: boolean;
}

/** The answer of `PUT /api/settings/key`: the key was accepted by the data source and is stored. */
export interface KeySavedResponse {
  key: StoredSecret;
  /** The plan of the key's account, in the data source's own name. */
  plan: string | null;
  /** The credits the account has left. */
  balance: number | null;
  /** The state after the save. A key the data source accepts ends `key_refused` at once. */
  creditState: CreditState;
  creditsNeeded: number | null;
}

/**
 * Why a digest did not go out. These are short words the server chose. What a
 * mail server or Slack answered is never kept or returned.
 * - `refused`: the other side took the connection and said no (a 404 from a webhook, a mail server that refused the message)
 * - `rate_limited`: Slack asked to slow down
 * - `unreachable`: no connection could be made
 * - `timeout`: no answer came in time
 * - `address_unreadable`: the stored Slack address cannot be decrypted, so it has to be entered again
 */
export type DigestFailureKind = 'refused' | 'rate_limited' | 'unreachable' | 'timeout' | 'address_unreadable';

/** The last time a digest was sent to a channel, or tried. */
export interface DigestChannelDelivery {
  state: 'sent' | 'failed';
  failureKind: DigestFailureKind | null;
  /** When the last try was made. A failed digest is tried again at every tick for a few hours. */
  attemptedAt: number;
  /** Null when the last try failed. */
  sentAt: number | null;
}

/**
 * The answer of `GET /api/settings/digest` and `PUT /api/settings/digest`. A
 * save takes the same fields, each one optional: a field that is left out
 * keeps its value. Its names are `frequency`, `sendHour`, `weekday`,
 * `emailEnabled`, `emailAddress`, `slackEnabled` and `slackWebhook`. A
 * `slackWebhook` is the whole address and must start with
 * `https://hooks.slack.com/services/`. An empty `slackWebhook` removes the
 * address and switches Slack off, and an empty `emailAddress` does the same
 * for email.
 */
export interface DigestSettingsResponse {
  frequency: 'off' | 'daily' | 'weekly';
  /** The hour of the day to send at, 0 to 23, in the workspace's time zone. */
  sendHour: number;
  /** The day a weekly digest goes out: 1 is Monday and 7 is Sunday. */
  weekday: number;
  /** The workspace's time zone, which the send hour is read in. */
  timeZone: string;
  /** Whether the server has a mail server. Without one the email channel sends nothing. */
  mailConfigured: boolean;
  email: {
    enabled: boolean;
    address: string | null;
    lastDelivery: DigestChannelDelivery | null;
  };
  slack: {
    enabled: boolean;
    /** The webhook address as a mask. The address itself never comes back. */
    webhook: StoredSecret;
    lastDelivery: DigestChannelDelivery | null;
  };
}

/** The credits a workspace used on one day for one competitor. */
export interface UsageLine {
  /**
   * Null for requests made for no competitor, such as a keyword search or an
   * account read, and for those of a competitor that was removed since.
   */
  competitorId: string | null;
  /** The day in UTC, as `YYYY-MM-DD`. */
  day: string;
  credits: number;
  requests: number;
}

/** What one competitor is expected to cost, worked out from what the app holds about it now. */
export interface CompetitorCost {
  id: string;
  name: string;
  /** The creatives the competitor runs now. */
  liveCreatives: number;
  /** The distinct products those creatives link to. */
  products: number;
  refreshIntervalHours: number;
  /** The credits one refresh is expected to cost. A creative that stops adds a lookup, which is left out. */
  perRun: number;
  /** The refreshes of 30 days at `refreshIntervalHours`. */
  perMonth: number;
}

/** The answer of `GET /api/usage`. */
export interface UsageResponse {
  /** How many days the lines cover: today so far and the whole days before it, in UTC. */
  days: number;
  /** The start of the first of those days, in milliseconds since 1970. */
  since: number;
  /** What was spent, the newest day first. */
  lines: UsageLine[];
  /** One entry for each competitor on the watchlist, by name. */
  competitors: CompetitorCost[];
  /** The credits the account has left. Null when the account could not be read, or no API key is set. */
  balance: number | null;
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
 * - `SELF_HOSTED_ONLY`: the request is for a self-hosted install, and this is the hosted version.
 * - `SUBSCRIPTION_REQUIRED`: the hosted workspace has no active subscription, which the request needs.
 * - `ALREADY_SUBSCRIBED`: the workspace has an active subscription, so no second one is started. A plan
 *   is changed in the customer portal.
 * - `NO_CUSTOMER_RECORD`: the workspace never started a checkout, so the payment provider has no
 *   customer to open the portal for.
 * - `RATE_LIMITED`: too many checkouts were started in a short time, or the data provider takes no
 *   more requests for now. The answer carries `Retry-After` when the wait is known.
 * - `PROVIDER_UNAVAILABLE`: the data provider does not answer for this server, or on a billing route
 *   the payment provider does not. Nothing the user did is wrong, there is nothing for the user to
 *   fix, and nothing was charged.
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
  | 'SAMPLE_READ_ONLY'
  | 'SELF_HOSTED_ONLY'
  | 'SUBSCRIPTION_REQUIRED'
  | 'ALREADY_SUBSCRIBED'
  | 'NO_CUSTOMER_RECORD'
  | 'RATE_LIMITED'
  | 'PROVIDER_UNAVAILABLE';

export interface ApiError {
  code: ApiErrorCode;
  /** A sentence for the user. */
  message: string;
  /** With `OUT_OF_CREDITS`: the most credits the refused request could cost. Null when the data source did not say. */
  needed?: number | null;
  /**
   * With `OUT_OF_CREDITS`: the credits the account has left. On a hosted
   * server that sells subscriptions, both numbers are the workspace's own:
   * what its allowance and top-up balance pay for, in credits at the
   * server's rate. They are never the numbers of the server's account.
   */
  balance?: number | null;
}

/** One creative of a keyword search result. It is read once and not stored, so its image is the library's own address. */
export interface DiscoverCreative {
  /** The id Meta's library gives the creative. */
  libraryId: string;
  /** The start time the library reports, in milliseconds since 1970. Null when it gave none. */
  startedAt: number | null;
  /** The texts are the words of the party behind the creative. Show them as plain text. */
  text: string | null;
  title: string | null;
  /** The addresses the creative leads to. Check that one is http or https before showing it as a link. */
  links: string[];
  /** The first image of the creative, or the still image of its video. Null when it has none. */
  imageUrl: string | null;
}

/** The creatives of one page among the results of a keyword search. */
export interface DiscoverGroup {
  page: PageSummary;
  /** How many of the creatives this answer returned belong to the page. It is not the page's total. */
  creativeCount: number;
  /** The domain most of the page's creatives lead to. Null when none leads to a web address. */
  domain: string | null;
  /** The creatives that run longest first. One with no start date comes last. */
  creatives: DiscoverCreative[];
  /** Whether the workspace follows this page already. */
  tracked: boolean;
  /** With `tracked`: the id of the competitor that follows the page. */
  competitorId: string | null;
}

/**
 * The answer of `POST /api/discover/search`. The groups are ordered by the
 * longest-running creative of each. With a cursor, the groups hold only the
 * creatives of that load, so the same page can come back in a later load and
 * the web app merges the two by `page.id` and drops a repeated `libraryId`.
 */
export interface DiscoverSearchResponse {
  groups: DiscoverGroup[];
  /** Pass as `cursor`, with the same query and country, to load the next creatives. Null when there are no more. */
  nextCursor: string | null;
  /**
   * True when the request carried a cursor that is no longer kept. The groups
   * are then those of a new search from the top, and replace what the web
   * app holds.
   */
  restarted: boolean;
  /** The credits the data source charged for this answer. */
  creditsUsed: number;
}

/**
 * One agent token: what an AI agent sends to reach the workspace through the
 * agent endpoint at `/mcp`. The secret is not part of it. The app keeps a
 * hash of the secret, so it can never show the secret again.
 */
export interface AgentTokenSummary {
  id: string;
  /** The name the user gave it, to tell the tokens apart. */
  name: string;
  /**
   * Whether the token may cause requests that cost credits: a keyword search,
   * and adding a competitor with its first load. A token that may not can
   * only read what the workspace holds.
   */
  maySpend: boolean;
  /**
   * The most credits the token's requests may cost in one day, which runs
   * from midnight to midnight UTC. Null for a token that may not spend.
   */
  dailyCreditLimit: number | null;
  createdAt: number;
  /** When an agent last reached the app with the token, in milliseconds since 1970. Null when none has. */
  lastUsedAt: number | null;
}

/** The answer of `GET /api/agent-tokens`: the tokens that are not revoked, the newest first. */
export interface AgentTokenListResponse {
  tokens: AgentTokenSummary[];
}

/**
 * The answer of `POST /api/agent-tokens`. The request takes `name`, and for a
 * token that may spend also `maySpend: true` and a `dailyCreditLimit` of at
 * least 1. This answer is the only place the secret ever appears.
 */
export interface AgentTokenCreatedResponse {
  token: AgentTokenSummary;
  /** What the agent sends as `Authorization: Bearer <secret>`. Show it once: it cannot be read again. */
  secret: string;
}

/**
 * Where a hosted workspace stands with its subscription.
 *
 * - `none`: it never had a paid subscription.
 * - `active`: its subscription runs. It stays active while the payment
 *   provider tries again to collect a renewal that failed.
 * - `ended`: it had a subscription that was cancelled or is no longer paid.
 */
export type SubscriptionState = 'none' | 'active' | 'ended';

/**
 * Why a hosted workspace gets no refresh now. The code is stable, and the web
 * app words it. When more than one reason holds, this is the first of them in
 * the order below, which puts what the user can act on first.
 *
 * - `not_subscribed`: the workspace never subscribed. It reads sample data.
 * - `subscription_ended`: the subscription has ended. What the app stored stays readable.
 * - `balance_used_up`: the allowance of the period and the top-up balance do
 *   not cover a request any more. A top-up or the next period starts refreshes again.
 * - `provider_unavailable`: the data provider does not answer for this
 *   server. The operator is told, and refreshes start again by themselves.
 */
export type HostedStopReason = 'not_subscribed' | 'subscription_ended' | 'balance_used_up' | 'provider_unavailable';

/** What the app state says about the subscription of a hosted workspace. */
export interface WorkspaceBillingState {
  subscriptionState: SubscriptionState;
  /** Null while nothing stands in the way of a refresh. */
  stopReason: HostedStopReason | null;
  /**
   * True while the data provider does not answer for this server. It is true
   * for every workspace at once, whatever `stopReason` says.
   */
  providerUnavailable: boolean;
}

/** One subscription tier on offer. */
export interface BillingTierOffer {
  id: string;
  name: string;
  /** What the tier costs a month, in cents. */
  monthlyPriceCents: number;
  /** The usage each paid month includes, in millionths of a dollar. */
  includedUsageMicros: number;
}

/** One top-up on offer. Buying it adds its amount to the top-up balance. */
export interface TopupOffer {
  id: string;
  amountCents: number;
}

/**
 * The answer of `GET /api/billing`. Money is in millionths of a dollar unless
 * the name of a field says cents.
 */
export interface BillingStateResponse {
  subscriptionState: SubscriptionState;
  /** The id of the tier of the last paid invoice. Null for a workspace that never subscribed. */
  tier: string | null;
  /** When the paid period ends, in milliseconds since 1970. Null for a workspace that never subscribed. */
  periodEndAt: number | null;
  /** What is left of the allowance of the period. It is spent before the top-up balance. */
  allowanceMicros: number;
  /** What is left of the top-ups the workspace bought. A new period keeps it. */
  topupMicros: number;
  /** What one credit of usage costs. A request that costs 2 credits takes twice this from the balance. */
  rateMicrosPerCredit: number;
  /** Whether the payment provider has a customer for the workspace, so that the portal can be opened. */
  hasCustomer: boolean;
  tiers: BillingTierOffer[];
  topups: TopupOffer[];
}

/**
 * The answer of `POST /api/billing/checkout/subscription`, which takes
 * `tierId`, of `POST /api/billing/checkout/topup`, which takes `topupId`, and
 * of `POST /api/billing/portal`, which takes nothing. Send the browser to the
 * address. A checkout comes back to `/billing?checkout=success` or
 * `/billing?checkout=cancelled`, and the portal to `/billing`.
 */
export interface BillingRedirectResponse {
  url: string;
}
