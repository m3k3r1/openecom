// The shapes the rest of the app works with. A "creative" is one entry of
// Meta's library and a "page" is the party that runs it. The names of the
// data source's own fields stay inside this folder.

import type { PageDetails, ProductOption } from '../../shared/types';

/** Who caused a request: a signed-in user, the scheduler, or one agent token. */
export type Actor = { kind: 'user' } | { kind: 'schedule' } | { kind: 'token'; tokenId: string };

/** What every request carries, so its credits can be held, limited and recorded. */
export interface RequestContext {
  workspaceId: string;
  /** The competitor the request is made for, when there is one. */
  competitorId?: string;
  actor: Actor;
}

/** The five things the app asks the data source. A usage row names one of them. */
export type VexqoCall = 'page_creatives' | 'creative_search' | 'creative_lookup' | 'product' | 'account';

/** One request that the data source answered, as the usage ledger keeps it. */
export interface UsageRecord {
  workspaceId: string;
  competitorId: string | null;
  call: VexqoCall;
  /** The credits the answer reported. Zero for an answer that reported none. */
  credits: number;
  /** The request id the answer carried, for a question to the data source's support. */
  requestId: string | null;
  actor: Actor;
  /** When the answer came, in milliseconds since 1970. */
  at: number;
}

/**
 * Stands between the client and a request. Before each request the client
 * calls it with the most credits the request can cost. Throwing refuses the
 * request, and then nothing is sent. Otherwise it returns the hold, and the
 * client settles that hold exactly once.
 */
export type SpendGuard = (context: RequestContext, maxCredits: number) => SpendHold | Promise<SpendHold>;

export interface SpendHold {
  /**
   * Called once when the request is over, with the credits the answer
   * reported. That is zero for a request that failed, and also for one that
   * timed out, although the data source may have charged that one.
   */
  settle(creditsUsed: number): void | Promise<void>;
}

/** Whether a page's creatives are read as running now or as stopped. */
export type CreativeState = 'live' | 'stopped';

export type CreativeMedia =
  | { kind: 'image'; url: string }
  | { kind: 'video'; url: string; /** The still image shown before the video plays. */ posterUrl: string | null };

/** One creative, mapped from the record the data source returns. */
export interface Creative {
  libraryId: string;
  pageId: string | null;
  pageName: string | null;
  /** The address of the page's profile. */
  pageProfileUrl: string | null;
  /** Whether the library says the creative runs now. Null when it does not say. */
  isActive: boolean | null;
  /** The start time the library reports, in milliseconds since 1970. */
  startedAt: number | null;
  /**
   * The end time the library reports. The library also gives one for a
   * creative that still runs, so only `isActive` says that a creative stopped.
   */
  endedAt: number | null;
  /** The platforms the creative runs on, as the library spells them. */
  platforms: string[];
  /** How many creatives the library groups with this one, itself included. Null when it does not say. */
  versionCount: number | null;
  /**
   * The id of the group the library puts the creative in with its versions.
   * The members of a group come as separate creatives that share it. Null
   * when the library gives none, as it does for a few creatives.
   */
  versionGroupId: string | null;
  /** The library's name for the format, such as `IMAGE`, `VIDEO` or `DCO`. Null when it gives none. */
  format: string | null;
  /** The two-letter codes of the countries the library says the creative reached, in upper case. */
  reachedCountries: string[];
  text: string | null;
  title: string | null;
  description: string | null;
  callToAction: string | null;
  /** The addresses the creative leads to, each once: its own link first, then those of its cards. */
  links: string[];
  /** The images and videos, each once: the creative's own first, then those of its cards. */
  media: CreativeMedia[];
}

/** What the library says about a page, mapped from the answer that carries it. The caller adds when it was read. */
export type PageDetailsRead = Omit<PageDetails, 'readAt'>;

/** What a list read or a keyword search returns. */
export interface CreativeList {
  creatives: Creative[];
  /**
   * What the library says about the page of the list. Null for a read that
   * did not ask for it, and for one whose answer carried none.
   */
  pageDetails: PageDetailsRead | null;
  /**
   * True when every page was read and none reported a refused request. Only a
   * complete read can show that a creative is gone. When this is false,
   * `creatives` still holds everything that was read.
   */
  complete: boolean;
  /** The error that ended the read after its first page, when one did. */
  pagingError: Error | null;
  /** The count the library gives for the whole result, when it gave one. */
  totalResults: number | null;
  /**
   * Where a later read continues, as the data source gave it: pass it back
   * with the same parameters. Null when the read reached the end of the list.
   * After a read that stopped on an error, it is the cursor of the page that
   * failed.
   */
  nextCursor: string | null;
  /** The credits the answers of this read reported, added up. */
  creditsUsed: number;
}

export interface ProductVariant {
  id: string;
  /** The store's name for the variant, or the values of its options when it gave no name. */
  title: string | null;
  /** The store's own code for the variant. */
  sku: string | null;
  /** A decimal number in text, as the data source returns it. */
  price: string | null;
  compareAtPrice: string | null;
  available: boolean | null;
  /**
   * How many the store says it has left. Null when the store publishes no
   * number, which is the rule: it is never read from whether the variant can
   * be bought.
   */
  inventoryQuantity: number | null;
}

export interface ShopifyProduct {
  /** The product's address without a variant or tracking parameters. */
  url: string | null;
  id: string | null;
  handle: string | null;
  name: string | null;
  brand: string | null;
  /** What the store files the product under, such as "Backpacks". */
  productType: string | null;
  /** The store's description of the product as plain text, with no markup. */
  description: string | null;
  tags: string[];
  options: ProductOption[];
  currency: string | null;
  /** Prices are decimal numbers in text. `price` is the selected variant's, or the product's own. */
  price: string | null;
  priceMin: string | null;
  priceMax: string | null;
  compareAtPrice: string | null;
  /** Whether the store says it can be bought. It is not a stock count. */
  available: boolean | null;
  images: string[];
  variants: ProductVariant[];
  /** The rating the store shows for the product, on the store's own scale. Null when the answer has none. */
  rating: number | null;
  /** How many reviews the rating is from. */
  reviewCount: number | null;
  store: {
    name: string | null;
    domain: string | null;
    /** The Facebook and Instagram addresses the store's page links to. */
    socialProfiles: string[];
  };
  /** When the data source read the store, as an ISO 8601 time. */
  observedAt: string | null;
}

/** Why a product could not be read. */
export type ProductFailure = 'removed' | 'not_shopify' | 'unreadable';

/** A product read ends in the product or in the reason there is none. */
export type ProductRead =
  | { outcome: 'read'; product: ShopifyProduct }
  | { outcome: ProductFailure; /** What the data source said. */ detail: string };

/** The account behind an API key. */
export interface VexqoAccount {
  plan: string | null;
  /** `active`, or the state that makes the data source refuse the key. */
  status: string | null;
  /** The credits left. */
  balance: number | null;
  limits: {
    requestsPerMinute: number | null;
    maxConcurrency: number | null;
    /** The credits the account may spend in a day. Null when it has no such cap. */
    dailyCreditCap: number | null;
  };
  /** The account's live price list, in the data source's own names. */
  creditCosts: Record<string, unknown>;
}
