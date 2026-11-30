// The sample set is three invented stores with their creatives, their
// products, what each store says about a product, and about five weeks of
// timeline. The read routes answer from it
// for a visitor with no session, and for a workspace that cannot have data of
// its own yet, so a first visit shows a working tracker.
//
// Nothing here is stored. The set is built in memory for the time it is read
// at, in the shapes the readers in ../tracker return. The read routes and the
// agent tools answer from it, each marking it as sample. A digest never
// carries it.
//
// Every store, product, text and address below is invented. The stores are on
// `.example` domains, and the images are drawn placeholders in
// src/web/public/sample, one for each creative that shows one.

import { eq } from 'drizzle-orm';
import type {
  CompetitorDetail,
  CompetitorSummary,
  CreativeGroupListResponse,
  CreativeLink,
  CreativeMediaItem,
  CreativeSummary,
  CreativeVersionsResponse,
  PageDetails,
  PriceObservation,
  ProductChange,
  ProductDetail,
  ProductDetails,
  ProductState,
  ProductSummary,
  ProductVariantDetail,
  TimelineEntry,
  TimelineEventType,
  TimelineResponse,
  TrackedProduct,
  WeekCounts,
} from '../../shared/types';
import { versionCountOf } from '../../shared/versions';
import type { AppDeps } from '../app';
import { competitor } from '../db/schema';
import { groupByVersion, VERSION_MEMBERS_CAP, versionGroupOf } from '../tracker/creatives';
import { classifyDestination } from '../tracker/links';
import { LINKED_CREATIVES_CAP, PRICE_HISTORY_CAP } from '../tracker/product-detail';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// The sample refreshes ran once a day at 09:30 UTC, and the library dates a
// start or an end at 08:00 UTC of its day. So a creative that started on the
// day a refresh found a new price shares that day with it, in UTC and in
// nearly every time zone.
const REFRESH_TIME_MS = 9.5 * HOUR_MS;
const LIBRARY_LEAD_MS = 1.5 * HOUR_MS;

/** The times of one build. Every time in the set is a whole number of days before the last refresh. */
interface Clock {
  /** When the refresh ran that came this many days before the last one. */
  refresh(daysAgo: number): number;
  /** The date the library gives a start or an end on that day. */
  library(daysAgo: number): number;
}

/** The last refresh is the latest 09:30 UTC that is not after `now`, so nothing in the set is in the future. */
function clockAt(now: number): Clock {
  const last = Math.floor((now - REFRESH_TIME_MS) / DAY_MS) * DAY_MS + REFRESH_TIME_MS;
  return {
    refresh: (daysAgo) => last - daysAgo * DAY_MS,
    library: (daysAgo) => last - daysAgo * DAY_MS - LIBRARY_LEAD_MS,
  };
}

/** What a later refresh found changed about a product, on the day it ran. */
type ProductChangeSpec =
  | { daysAgo: number; price: string; compareAtPrice?: string }
  | { daysAgo: number; state: 'available' | 'out_of_stock' | 'removed' };

/** A product of a store on Shopify, as the first check read it, with what later checks found. */
interface ReadProductSpec {
  handle: string;
  name: string;
  currency: string;
  /** The lowest price among the variants. A product whose price changes below has one price. */
  price: string;
  /** The price of the last variant, for a product whose variants do not all cost the same. */
  highestPrice?: string;
  compareAtPrice?: string;
  /** What the store files the product under. */
  type: string;
  tags: string[];
  description: string;
  /** The start of the code of each variant. */
  sku: string;
  /** The one option the product comes in, with a variant for each of its values. One variant when there is none. */
  option?: { name: string; values: string[] };
  /** The rating a store shows for the product, and how many reviews it is from. Most stores publish none. */
  rating?: { stars: number; reviews: number };
  /** Oldest first. */
  changes?: ProductChangeSpec[];
  /**
   * How many days ago a check last read the product. Zero when left out. It
   * is more for a product that no running creative leads to any more, and for
   * one whose later checks read nothing.
   */
  lastReadDaysAgo?: number;
  /** True when the last check got no answer it could read. The product keeps what the check before it read. */
  unreadable?: true;
}

/** A product address that no check has read, because the store is not on Shopify or no check was made yet. */
interface UnreadProductSpec {
  handle: string;
  state: 'not_shopify' | 'unknown';
}

type ProductSpec = ReadProductSpec | UnreadProductSpec;

interface CreativeSpec {
  /** Its number within the store. Its ids and its image file are named by it. */
  number: number;
  /** How many days ago it started, by the library's date. */
  started: number;
  /** For a creative that ended before the store was watched: how many days ago, by the library's date. */
  ended?: number;
  /** The refresh that found it stopped, in days ago. */
  stopped?: number;
  /** The refresh that found it running again after that stop, in days ago. */
  restarted?: number;
  text: string;
  title: string;
  description?: string;
  /** `Shop now` when left out. */
  callToAction?: string;
  /** Facebook and Instagram when left out. */
  platforms?: string[];
  /**
   * What stands in place of a stored image: a video that was too large to
   * store, shown by its still, or an image that could not be fetched.
   */
  media?: 'video' | 'missing';
  /** How many creatives the library groups with this one. One when left out. */
  versions?: number;
  /**
   * The number of the creative whose group of versions this one is in. A
   * creative is in a group of its own when it is left out.
   */
  versionOf?: number;
  /** The library's name for the format. `VIDEO` for a creative that shows a video and `IMAGE` for any other when left out. */
  format?: 'CAROUSEL' | 'DCO' | 'DPA';
  /** A product of the store, a path on the store's domain, or a whole address. */
  links: (ProductSpec | string)[];
}

/** What the library says about the page of a store, without the time it was read. */
type PageSpec = Omit<PageDetails, 'readAt'>;

interface StoreSpec {
  /** The store's name in its ids and its image files. */
  slug: string;
  name: string;
  domain: string;
  pageId: string;
  country: string;
  /** How many days ago the store was added. Its first load ran that day. */
  watchedDays: number;
  onShopify: boolean;
  /** True for a store that publishes how many of each variant it has left. Most stores do not. */
  publishesStock?: true;
  /**
   * The countries the library says each creative of the store reached. It
   * says so for the European Union and the United Kingdom, and gives none
   * for a store that sells elsewhere.
   */
  reachedCountries: string[];
  page: PageSpec;
  products: ProductSpec[];
  creatives: CreativeSpec[];
}

// An id of the library has at most 20 digits. The page ids below have 21, the
// creative ids 23 and the ids of the groups of versions 24, so a link built
// from one leads to no real page.
//
// An Instagram name is made of letters, digits, dots and underscores. Each
// name below has a hyphen, so no profile of that name can exist and the web
// app builds no link from it.

// An outdoor store. Its tent got cheaper on the day a creative for the sale
// started, and its jacket's creative stopped while the jacket was sold out.
const driftTent: ReadProductSpec = {
  handle: 'drift-2p-tent',
  name: 'Drift 2P Tent',
  currency: 'USD',
  price: '289.00',
  type: 'Tents',
  tags: ['tent', 'two person', 'three season', 'freestanding', 'trail week'],
  description:
    'A two-person tent for three seasons, with a door and a vestibule on each side. It weighs 1.9 kg with poles ' +
    'and pegs, packs down to 45 by 15 cm and goes up in about four minutes.\n\nThe fly is ripstop nylon with taped ' +
    'seams. A footprint comes in the bag.',
  sku: 'TF-DRIFT2P',
  option: { name: 'Colour', values: ['Moss', 'Rust'] },
  changes: [{ daysAgo: 9, price: '239.00', compareAtPrice: '289.00' }],
};
const screePack: ReadProductSpec = {
  handle: 'scree-45-pack',
  name: 'Scree 45L Pack',
  currency: 'USD',
  price: '164.00',
  type: 'Packs',
  tags: ['pack', '45 litre', 'multi-day', 'rain cover'],
  description:
    'A 45 litre pack for trips of up to five days. It weighs 1.4 kg, fits torsos from 43 to 53 cm and has a rain ' +
    'cover in its base. The hip belt has two pockets, and the lid comes off to save 90 grams.',
  sku: 'TF-SCREE45',
  option: { name: 'Colour', values: ['Granite', 'Slate'] },
  changes: [{ daysAgo: 22, price: '174.00' }],
};
const cinderJacket: ReadProductSpec = {
  handle: 'cinder-down-jacket',
  name: 'Cinder Down Jacket',
  currency: 'USD',
  price: '219.00',
  highestPrice: '239.00',
  type: 'Jackets',
  tags: ['jacket', 'down', '800 fill', 'packable'],
  description:
    'A down jacket with 800 fill power that weighs 390 grams in size M and packs into its own chest pocket. The ' +
    'shell sheds light rain, and the hem and the cuffs are elastic.',
  sku: 'TF-CINDER',
  option: { name: 'Size', values: ['S', 'M', 'L', 'XL', 'XXL'] },
  changes: [
    { daysAgo: 17, state: 'out_of_stock' },
    { daysAgo: 10, state: 'available' },
  ],
};
const flintStove: ReadProductSpec = {
  handle: 'flint-stove-kit',
  name: 'Flint Stove Kit',
  currency: 'USD',
  price: '74.00',
  type: 'Stoves',
  tags: ['stove', 'cook kit', 'gas'],
  description:
    'A gas burner, a 900 ml pot and a windscreen that pack into the pot. The burner brings half a litre to a ' +
    'rolling boil in under three minutes. The gas canister is not included.',
  sku: 'TF-FLINT',
};
const merinoCrew: ReadProductSpec = {
  handle: 'merino-base-crew',
  name: 'Merino Base Crew',
  currency: 'USD',
  price: '68.00',
  compareAtPrice: '85.00',
  type: 'Base layers',
  tags: ['base layer', 'merino', 'long sleeve'],
  description:
    'A long-sleeved base layer of merino wool at 150 grams a square metre. It has flat seams, a dropped back hem ' +
    'and no label in the neck.',
  sku: 'TF-MERINO',
  option: { name: 'Size', values: ['S', 'M', 'L'] },
  // Its one creative was found stopped 27 days ago, so the check of the day before was the last.
  lastReadDaysAgo: 28,
};

const tarnfell: StoreSpec = {
  slug: 'tarnfell',
  name: 'Tarnfell Outdoor',
  domain: 'tarnfell.example',
  pageId: '900000000000000000001',
  country: 'ALL',
  watchedDays: 36,
  onShopify: true,
  reachedCountries: [],
  page: {
    likes: 48_200,
    instagramName: 'tarnfell-outdoor',
    instagramFollowers: 61_500,
    pageVerified: false,
    instagramVerified: false,
    category: 'Outdoor equipment store',
    confirmedOwner: 'Tarnfell Outdoor Co.',
    createdAt: Date.UTC(2016, 2, 14),
    nameChanges: 1,
    managedFrom: [
      { country: 'US', people: 6 },
      { country: 'CA', people: 2 },
    ],
    about: 'Tents, packs and layers for people who sleep outside. We test everything on our own trips first.',
    relatedPages: [{ id: '900000000000000000011', name: 'Tarnfell Outdoor Canada', country: 'CA' }],
  },
  products: [driftTent, screePack, cinderJacket, flintStove, merinoCrew],
  creatives: [
    {
      number: 1,
      started: 81,
      ended: 52,
      text: 'Gear that has been out before you. Trade in any Tarnfell pack and take 20% off a new one.',
      title: 'Pack trade-in',
      description: 'Any Tarnfell pack, any age',
      callToAction: 'Learn more',
      links: ['/pages/trade-in'],
    },
    {
      number: 2,
      started: 68,
      ended: 43,
      text: 'We carried the Scree 45L for a week before we put our name on it. 1.4 kg, rain cover included.',
      title: 'Scree 45L Pack',
      description: 'Free returns for 60 days',
      links: [screePack],
    },
    {
      number: 3,
      started: 61,
      text: 'Room for five days, light enough for one. The Scree 45L weighs 1.4 kg and fits torsos from 43 to 53 cm.',
      title: 'Scree 45L Pack',
      description: 'Ships in two days',
      platforms: ['FACEBOOK', 'INSTAGRAM', 'MESSENGER'],
      links: [screePack],
    },
    {
      number: 4,
      started: 49,
      stopped: 16,
      restarted: 10,
      text: '800 fill down, 390 grams, packs into its own pocket. The Cinder Down Jacket lives in our car boot.',
      title: 'Cinder Down Jacket',
      description: 'From $219',
      links: [cinderJacket],
    },
    {
      number: 5,
      started: 44,
      stopped: 27,
      text: 'The base layer we wear on every trip. 100% merino, no itch, and it does not smell after three days.',
      title: 'Merino Base Crew',
      description: '$68, was $85',
      links: [merinoCrew],
    },
    {
      number: 6,
      started: 40,
      text: 'Half a litre at a rolling boil in under three minutes. Watch the Flint Stove Kit above the tree line.',
      title: 'Flint Stove Kit',
      description: 'Stove, pot and windscreen for $74',
      media: 'video',
      links: [flintStove],
    },
    {
      number: 7,
      started: 31,
      stopped: 9,
      text: 'New this month: the Drift 2P Tent. Two doors, two vestibules, 1.9 kg, and it goes up in four minutes.',
      title: 'Drift 2P Tent',
      description: '$289 with the footprint',
      links: [driftTent],
    },
    {
      number: 8,
      started: 24,
      stopped: 12,
      text: 'One burner, one pot, one windscreen. The whole Flint Stove Kit packs into its own pot.',
      title: 'Flint Stove Kit',
      description: '$74, all in',
      platforms: ['INSTAGRAM'],
      links: [flintStove],
    },
    // The library counts four versions of the sale's creative. Three of them are stored, each with its own image.
    {
      number: 9,
      started: 9,
      text: 'Trail Week is on. The Drift 2P Tent is $239 until Sunday, down from $289.',
      title: 'Drift 2P Tent, $50 off',
      description: 'Footprint included',
      callToAction: 'Get offer',
      versions: 4,
      links: [driftTent],
    },
    {
      number: 13,
      started: 9,
      text: 'Trail Week is on. The Drift 2P Tent is $239 until Sunday, down from $289.',
      title: 'Drift 2P Tent, $50 off',
      description: 'Footprint included',
      callToAction: 'Get offer',
      versions: 4,
      versionOf: 9,
      platforms: ['INSTAGRAM'],
      links: [driftTent],
    },
    {
      number: 14,
      started: 7,
      text: 'Trail Week is on. The Drift 2P Tent is $239 until Sunday, down from $289.',
      title: 'Drift 2P Tent, $50 off',
      description: 'Footprint included',
      callToAction: 'Get offer',
      versionOf: 9,
      links: [driftTent],
    },
    {
      number: 10,
      started: 8,
      text: 'Trail Week: up to 25% off tents, packs and layers. Ends Sunday night.',
      title: 'Trail Week sale',
      description: 'Free shipping over $75',
      format: 'CAROUSEL',
      links: ['/collections/trail-week', driftTent],
    },
    {
      number: 11,
      started: 5,
      text: 'Larchline Journal slept ten nights in the Drift 2P. Read what held up and what did not.',
      title: 'Field test: Drift 2P Tent',
      callToAction: 'Learn more',
      links: ['https://larchline-journal.example/reviews/drift-2p-tent'],
    },
    {
      number: 12,
      started: 0,
      text: 'The Scree 45L now comes in slate. Same frame, same 1.4 kg, new colour.',
      title: 'Scree 45L Pack in slate',
      description: '$174',
      versions: 2,
      links: [screePack],
    },
  ],
};

// A skincare store that sells in pounds. Its cream was cheaper for the two
// weeks a creative for the sale ran, one product is gone from the store, and
// two creatives still lead to a set that is sold out.
const oatCream: ReadProductSpec = {
  handle: 'oat-barrier-cream',
  name: 'Oat Barrier Cream 50ml',
  currency: 'GBP',
  price: '24.00',
  type: 'Moisturisers',
  tags: ['moisturiser', 'fragrance free', 'dry skin', 'barrier'],
  description:
    'A thick cream for dry and reactive skin, with colloidal oat, glycerin and shea butter. It has no fragrance ' +
    'and no essential oils. Use it morning and night after cleansing.',
  sku: 'PW-OATCREAM',
  rating: { stars: 4.7, reviews: 312 },
  changes: [
    { daysAgo: 20, price: '19.00', compareAtPrice: '24.00' },
    { daysAgo: 5, price: '24.00' },
  ],
};
const kelpCleanser: ReadProductSpec = {
  handle: 'kelp-gel-cleanser',
  name: 'Kelp Gel Cleanser 150ml',
  currency: 'GBP',
  price: '18.00',
  type: 'Cleansers',
  tags: ['cleanser', 'gel', 'fragrance free'],
  description:
    'A gel cleanser with sea kelp and glycerin at pH 5.5. It takes off sunscreen and light make-up and leaves no ' +
    'tight feeling. One pump is enough for the face and the neck.',
  sku: 'PW-KELPGEL',
  rating: { stars: 4.5, reviews: 188 },
};
const rosehipOil: ReadProductSpec = {
  handle: 'rosehip-night-oil',
  name: 'Rosehip Night Oil 30ml',
  currency: 'GBP',
  price: '32.00',
  type: 'Face oils',
  tags: ['face oil', 'night', 'rosehip'],
  description:
    'A cold-pressed rosehip oil with squalane and vitamin E, for the last step at night. Three drops are enough. ' +
    'The bottle is amber glass with a dropper.',
  sku: 'PW-ROSEHIP',
  rating: { stars: 4.6, reviews: 97 },
  unreadable: true,
  lastReadDaysAgo: 1,
};
const clayMask: ReadProductSpec = {
  handle: 'clay-reset-mask',
  name: 'Clay Reset Mask 75ml',
  currency: 'GBP',
  price: '21.00',
  type: 'Masks',
  tags: ['mask', 'clay', 'weekly'],
  description:
    'A kaolin clay mask for once a week. It rinses clean after ten minutes and does not dry to a crust. It has no ' +
    'fragrance.',
  sku: 'PW-CLAYMASK',
  rating: { stars: 4.3, reviews: 64 },
  changes: [{ daysAgo: 13, state: 'removed' }],
  // The check that found the page gone read nothing, so the one before it was the last to read the product.
  lastReadDaysAgo: 14,
};
const starterTrio: ReadProductSpec = {
  handle: 'starter-trio',
  name: 'The Starter Trio',
  currency: 'GBP',
  price: '49.00',
  compareAtPrice: '62.00',
  type: 'Sets',
  tags: ['set', 'travel size', 'gift'],
  description:
    'The cleanser, the cream and the night oil in travel sizes, in a card box. It is a routine of three steps ' +
    'that lasts about four weeks.',
  sku: 'PW-TRIO',
  rating: { stars: 4.8, reviews: 421 },
  changes: [{ daysAgo: 3, state: 'out_of_stock' }],
};

const pellwick: StoreSpec = {
  slug: 'pellwick',
  name: 'Pellwick Skin',
  domain: 'pellwick.example',
  pageId: '900000000000000000002',
  country: 'GB',
  watchedDays: 34,
  onShopify: true,
  // Its storefront is one of its own, which shows a rating and how many are left.
  publishesStock: true,
  reachedCountries: ['GB'],
  page: {
    likes: 126_000,
    instagramName: 'pellwick-skin',
    instagramFollowers: 212_000,
    pageVerified: true,
    instagramVerified: true,
    category: 'Skin care brand',
    confirmedOwner: 'Pellwick Skin Ltd',
    createdAt: Date.UTC(2019, 8, 3),
    nameChanges: 0,
    managedFrom: [
      { country: 'GB', people: 5 },
      { country: 'IE', people: 1 },
    ],
    about: 'Skincare in small batches for skin that reacts to everything. No fragrance, ever.',
    relatedPages: [{ id: '900000000000000000012', name: 'Pellwick Skin Ireland', country: 'IE' }],
  },
  products: [oatCream, kelpCleanser, rosehipOil, clayMask, starterTrio],
  creatives: [
    {
      number: 1,
      started: 96,
      ended: 47,
      text: 'Cleanser, cream and night oil in travel sizes. The Starter Trio is three steps and five minutes.',
      title: 'The Starter Trio',
      media: 'missing',
      links: [starterTrio],
    },
    {
      number: 2,
      started: 52,
      stopped: 12,
      text: 'A weekly reset for skin that feels heavy. Kaolin clay, no fragrance, rinses clean in ten minutes.',
      title: 'Clay Reset Mask',
      description: '£21 for 75ml',
      links: [clayMask],
    },
    {
      number: 3,
      started: 45,
      text: 'Dry, tight, red? Oat Barrier Cream is made for skin that reacts to everything.',
      title: 'Oat Barrier Cream',
      description: 'Fragrance free, made in small batches',
      links: [oatCream],
    },
    {
      number: 4,
      started: 41,
      stopped: 30,
      restarted: 22,
      text: 'A gel cleanser that does not leave your face squeaky. Sea kelp and glycerin at pH 5.5.',
      title: 'Kelp Gel Cleanser',
      description: '£18 for 150ml',
      links: [kelpCleanser],
    },
    {
      number: 5,
      started: 37,
      text: 'New to Pellwick? Start with the trio: cleanser, cream and night oil for £49.',
      title: 'The Starter Trio',
      description: 'Save £13 on the three',
      versions: 3,
      format: 'DCO',
      links: [starterTrio],
    },
    {
      number: 6,
      started: 20,
      stopped: 5,
      text: 'Barrier Week is here. Oat Barrier Cream is £19 until Sunday, down from £24.',
      title: 'Oat Barrier Cream, now £19',
      description: 'Barrier Week only',
      callToAction: 'Get offer',
      links: [oatCream],
    },
    {
      number: 7,
      started: 17,
      text: 'Three drops before bed. Rosehip Night Oil for skin that looks tired by Thursday.',
      title: 'Rosehip Night Oil',
      description: 'Cold pressed, £32',
      platforms: ['INSTAGRAM'],
      links: [rosehipOil],
    },
    {
      number: 8,
      started: 11,
      text: 'Cleanse, then seal it in. These are the two we would keep if we could only keep two.',
      title: 'The everyday pair',
      format: 'CAROUSEL',
      links: [kelpCleanser, oatCream],
    },
    {
      number: 9,
      started: 6,
      text: 'Not sure where to start? Answer six questions and we will suggest a routine.',
      title: 'Find your routine',
      description: 'Takes two minutes',
      callToAction: 'Learn more',
      links: ['/pages/skin-quiz'],
    },
    {
      number: 10,
      started: 1,
      text: 'A small box for someone who has everything. The Starter Trio, wrapped and ready to post.',
      title: 'Gift the trio',
      description: 'Free gift wrap',
      links: [starterTrio],
    },
  ],
};

// A coffee equipment store that is not on Shopify, so it has creatives and no
// product data. A store gets that mark once three of its product addresses
// answered as no Shopify product. After that one address is tried each week,
// which the newest product is still waiting for.
const handGrinder: UnreadProductSpec = { handle: 'b38-hand-grinder', state: 'not_shopify' };
const gooseneckKettle: UnreadProductSpec = { handle: 'brass-gooseneck-kettle', state: 'not_shopify' };
const brewScale: UnreadProductSpec = { handle: 'slim-brew-scale', state: 'not_shopify' };
const flatDripper: UnreadProductSpec = { handle: 'flat-dripper-02', state: 'not_shopify' };
const brewDuo: UnreadProductSpec = { handle: 'brew-duo', state: 'unknown' };

const brassfinch: StoreSpec = {
  slug: 'brassfinch',
  name: 'Brassfinch Coffee Tools',
  domain: 'brassfinch.example',
  pageId: '900000000000000000003',
  country: 'ALL',
  watchedDays: 31,
  onShopify: false,
  reachedCountries: ['DE', 'NL', 'FR', 'AT', 'BE'],
  page: {
    likes: 9_840,
    instagramName: 'brassfinch-coffee',
    instagramFollowers: 23_100,
    pageVerified: false,
    instagramVerified: false,
    category: 'Kitchen and cooking',
    // The library names an owner only for a page whose owner Meta has confirmed.
    confirmedOwner: null,
    createdAt: Date.UTC(2021, 4, 20),
    nameChanges: 2,
    managedFrom: [{ country: 'PT', people: 3 }],
    about: 'Hand grinders, kettles and drippers for a slower cup of coffee.',
    relatedPages: [],
  },
  products: [handGrinder, gooseneckKettle, brewScale, flatDripper, brewDuo],
  creatives: [
    {
      number: 1,
      started: 72,
      ended: 44,
      text: 'Everything for a first pour-over in one box: dripper, 40 filters, a glass server and a scoop.',
      title: 'Pour-over starter box',
      description: '€54',
      links: ['/products/pour-over-starter-box'],
    },
    {
      number: 2,
      started: 65,
      ended: 38,
      text: 'Free delivery on orders over €60, anywhere in the EU.',
      title: 'Free EU delivery over €60',
      links: ['/'],
    },
    {
      number: 3,
      started: 56,
      text: '38 grind steps, steel burrs and no wobble. The B38 hand grinder goes from espresso to French press.',
      title: 'B38 Hand Grinder',
      description: '€89 with a spare burr set',
      versions: 2,
      links: [handGrinder],
    },
    {
      number: 4,
      started: 47,
      stopped: 19,
      restarted: 8,
      text: 'A slow, steady pour without the wrist ache. Brass gooseneck kettle, 600 ml, works on induction.',
      title: 'Brass Gooseneck Kettle',
      description: '€64',
      links: [gooseneckKettle],
    },
    {
      number: 5,
      started: 36,
      stopped: 29,
      text: '0.1 gram steps and a timer that starts when you pour. The Slim Brew Scale fits under any dripper.',
      title: 'Slim Brew Scale',
      description: '€39',
      links: [brewScale],
    },
    {
      number: 6,
      started: 26,
      text: 'Why does a hand grinder cost €89? We took the B38 apart on the workbench to show you.',
      title: 'Inside the B38',
      callToAction: 'Learn more',
      links: [handGrinder],
    },
    {
      number: 7,
      started: 14,
      text: 'Flat bottom, three holes, even extraction. Dripper 02 is here in brass and in black.',
      title: 'Flat Dripper 02',
      description: '€32',
      platforms: ['FACEBOOK', 'INSTAGRAM', 'THREADS'],
      links: [flatDripper],
    },
    {
      number: 8,
      started: 7,
      text: 'Bramblecup Notes tested six hand grinders under €100. Guess which one stayed on their counter.',
      title: 'B38 review on Bramblecup Notes',
      callToAction: 'Learn more',
      links: ['https://bramblecup-notes.example/reviews/hand-grinders-under-100'],
    },
    {
      number: 9,
      started: 1,
      text: 'Grinder and kettle together for €128. That is €25 less than buying them apart.',
      title: 'The Brew Duo',
      description: 'The B38 and the brass kettle',
      format: 'DPA',
      links: [brewDuo],
    },
  ],
};

const STORES = [brassfinch, pellwick, tarnfell];

function sampleIdOf(store: StoreSpec): string {
  return `sample-${store.slug}`;
}

const SAMPLE_COMPETITOR_IDS = new Set(STORES.map(sampleIdOf));

/**
 * Whether an id is the id of a sample competitor. A real competitor has a
 * random UUID for an id, so it never is.
 */
export function isSampleCompetitorId(id: string): boolean {
  return SAMPLE_COMPETITOR_IDS.has(id);
}

/** One store of the set, as the readers answer about it. */
interface BuiltStore {
  summary: CompetitorSummary;
  detail: CompetitorDetail;
  /** The ones that started last first, as the reader of real creatives orders them. */
  creatives: CreativeSummary[];
  /** The ones most running creatives lead to first. */
  products: TrackedProduct[];
  /** Each product as it reads when it is opened, by its id. */
  opened: Map<string, ProductDetail>;
  /** The newest first. */
  events: TimelineEntry[];
}

/** A timeline entry before it has its id. */
type EntryDraft = Omit<TimelineEntry, 'id'>;

interface FoundChange {
  at: number;
  type: Extract<TimelineEventType, 'price_changed' | 'availability_changed'>;
  change: ProductChange;
}

/** The prices and the availability of a product on one day. */
interface ProductValuesOn {
  lowestPrice: string;
  highestPrice: string;
  compareAtPrice: string | null;
  available: boolean;
  state: ProductState;
}

/** A product as the checks of the sample refreshes left it. */
interface BuiltProduct {
  summary: ProductSummary;
  /** What the refreshes found changed on the way, oldest first. */
  changes: FoundChange[];
  /** The three things the list of products says about it beyond its summary. */
  listed: Pick<TrackedProduct, 'brand' | 'productType' | 'variantCount'>;
  details: ProductDetails | null;
  /**
   * What the checks found, the newest first, for a product whose first check
   * ran `firstCheckDaysAgo` days ago. A check ran with every daily refresh
   * from then on, up to the last one that read the product.
   */
  history(firstCheckDaysAgo: number): PriceObservation[];
  /** When a check last asked for the product, given that same day and whether a creative that leads to it runs. */
  lastCheckedAt(firstCheckDaysAgo: number | null, hasLiveCreative: boolean): number | null;
}

/**
 * The variants of a sample product: one for each value of its option, or one
 * for a product with none, which Shopify names "Default Title". Every variant
 * costs the lowest price, and the last one the highest where the two differ.
 */
function buildVariants(
  spec: ReadProductSpec,
  id: string,
  now: ProductValuesOn,
  publishesStock: boolean,
): ProductVariantDetail[] {
  const values = spec.option?.values ?? [null];
  return values.map((value, index): ProductVariantDetail => {
    const last = index === values.length - 1;
    return {
      id: `${id}-variant-${String(index + 1).padStart(2, '0')}`,
      title: value ?? 'Default Title',
      sku: value === null ? spec.sku : `${spec.sku}-${value.toUpperCase().replace(/[^A-Z0-9]/g, '')}`,
      price: last ? now.highestPrice : now.lowestPrice,
      compareAtPrice: now.compareAtPrice,
      available: now.available,
      // Invented numbers, each a little other than the one before it.
      inventoryQuantity: publishesStock ? (now.available ? 14 + 9 * index : 0) : null,
    };
  });
}

/** A product as it is now, with the changes the refreshes found on the way and what its checks recorded. */
function buildProduct(spec: ProductSpec, id: string, url: string, store: StoreSpec, clock: Clock): BuiltProduct {
  if ('state' in spec) {
    const summary: ProductSummary = {
      id,
      url,
      name: null,
      currency: null,
      lowestPrice: null,
      highestPrice: null,
      compareAtPrice: null,
      available: null,
      state: spec.state,
      lastObservedAt: null,
    };
    return {
      summary,
      changes: [],
      listed: { brand: null, productType: null, variantCount: null },
      details: null,
      history: () => [],
      // An address that answered as no Shopify product was asked for once, on the day it was first linked.
      lastCheckedAt: (firstCheckDaysAgo) =>
        spec.state === 'unknown' || firstCheckDaysAgo === null ? null : clock.refresh(firstCheckDaysAgo),
    };
  }

  const { currency } = spec;
  let values: ProductValuesOn = {
    lowestPrice: spec.price,
    highestPrice: spec.highestPrice ?? spec.price,
    compareAtPrice: spec.compareAtPrice ?? null,
    available: true,
    state: 'available',
  };
  // The values the product had from each day on, oldest first. The first ones hold from before it was watched.
  const steps: { daysAgo: number; values: ProductValuesOn }[] = [{ daysAgo: Number.POSITIVE_INFINITY, values }];
  const changes: FoundChange[] = [];

  for (const found of spec.changes ?? []) {
    const at = clock.refresh(found.daysAgo);
    if ('price' in found) {
      changes.push({
        at,
        type: 'price_changed',
        change: {
          before: { currency, lowestPrice: values.lowestPrice },
          after: { currency, lowestPrice: found.price },
        },
      });
      values = {
        ...values,
        lowestPrice: found.price,
        highestPrice: found.price,
        compareAtPrice: found.compareAtPrice ?? null,
      };
    } else {
      const after = { available: found.state === 'available', state: found.state };
      changes.push({
        at,
        type: 'availability_changed',
        change: { before: { available: values.available, state: values.state }, after },
      });
      values = { ...values, ...after };
    }
    steps.push({ daysAgo: found.daysAgo, values });
  }

  const lastReadDaysAgo = spec.lastReadDaysAgo ?? 0;
  const summary: ProductSummary = {
    id,
    url,
    name: spec.name,
    currency,
    lowestPrice: values.lowestPrice,
    highestPrice: values.highestPrice,
    compareAtPrice: values.compareAtPrice,
    available: values.available,
    state: spec.unreadable ? 'unreadable' : values.state,
    lastObservedAt: clock.refresh(lastReadDaysAgo),
  };
  const variants = buildVariants(spec, id, values, store.publishesStock ?? false);

  /** What a check that read the product on that day found. */
  const seenOn = (daysAgo: number): PriceObservation => {
    const on = steps.findLast((step) => step.daysAgo >= daysAgo)?.values ?? values;
    return {
      observedAt: clock.refresh(daysAgo),
      currency,
      lowestPrice: on.lowestPrice,
      highestPrice: on.highestPrice,
      compareAtPrice: on.compareAtPrice,
      available: on.available,
      state: on.state,
    };
  };
  // A check that finds no page at the address reads no price, and leaves one entry for it.
  const removals = steps.filter((step) => step.values.state === 'removed');
  const lastAskedDaysAgo = Math.min(lastReadDaysAgo, ...removals.map((step) => step.daysAgo));

  return {
    summary,
    changes,
    listed: { brand: store.name, productType: spec.type, variantCount: variants.length },
    details: {
      description: spec.description,
      tags: spec.tags,
      options: spec.option ? [spec.option] : [],
      variants,
      // An image address on a real site could show a real image, so a sample product has none.
      images: [],
      rating: spec.rating?.stars ?? null,
      reviewCount: spec.rating?.reviews ?? null,
    },
    history(firstCheckDaysAgo) {
      const seen: PriceObservation[] = removals.map((step) => ({
        observedAt: clock.refresh(step.daysAgo),
        currency: null,
        lowestPrice: null,
        highestPrice: null,
        compareAtPrice: null,
        available: false,
        state: 'removed',
      }));
      for (let daysAgo = lastReadDaysAgo; daysAgo <= Math.max(firstCheckDaysAgo, lastReadDaysAgo); daysAgo++) {
        seen.push(seenOn(daysAgo));
      }
      return seen.sort((a, b) => b.observedAt - a.observedAt);
    },
    // A product is asked for at every refresh while a creative that leads to it runs.
    lastCheckedAt: (_firstCheckDaysAgo, hasLiveCreative) => clock.refresh(hasLiveCreative ? 0 : lastAskedDaysAgo),
  };
}

// The same numbers as the reader of real competitors works with.
const WEEK_MS = 7 * DAY_MS;
const NEWEST_CREATIVES = 5;

/**
 * What a set of timeline entries holds for the 7 days before `now`, by the
 * rule the watchlist of a workspace counts by: by the day a change happened,
 * and with what a first load recorded left out.
 */
export function weekCountsOf(entries: TimelineEntry[], now: number): WeekCounts {
  const thisWeek = entries.filter((entry) => !entry.isBaseline && entry.happenedAt >= now - WEEK_MS);
  const found = (...types: TimelineEventType[]) => thisWeek.filter((entry) => types.includes(entry.type)).length;
  return {
    started: found('creative_started'),
    stopped: found('creative_stopped'),
    productChanges: found('price_changed', 'availability_changed'),
  };
}

function buildStore(spec: StoreSpec, clock: Clock, now: number): BuiltStore {
  const id = sampleIdOf(spec);
  const firstLoad = clock.refresh(spec.watchedDays);
  const lastRefresh = clock.refresh(0);
  const drafts: EntryDraft[] = [];

  const products = new Map(
    spec.products.map((one) => [
      one,
      buildProduct(one, `${id}-product-${one.handle}`, `https://${spec.domain}/products/${one.handle}`, spec, clock),
    ]),
  );
  // The day of the first check of each product: the day a creative that leads to it was first seen running.
  const firstCheckDaysAgo = new Map<ProductSpec, number>();
  for (const one of spec.creatives) {
    // A creative that ended before the store was watched adds no product to check.
    if (one.ended !== undefined) continue;
    for (const link of one.links) {
      if (typeof link === 'string') continue;
      const seenDaysAgo = Math.min(one.started, spec.watchedDays);
      firstCheckDaysAgo.set(link, Math.max(firstCheckDaysAgo.get(link) ?? 0, seenDaysAgo));
    }
  }

  const creatives = spec.creatives.map((one): CreativeSummary => {
    const number = String(one.number).padStart(2, '0');
    const image = `/sample/${spec.slug}-creative-${number}.svg`;
    const startedAt = clock.library(one.started);
    // A creative that ran before the store was watched was first seen by the first load.
    const firstSeenAt = clock.refresh(Math.min(one.started, spec.watchedDays));
    const isBaseline = one.started >= spec.watchedDays;
    // The first load reads a creative that ended before it as history, with the library's date for its end.
    const history = one.ended !== undefined;
    // How the creative stopped for good. One that ran again after its stop has none.
    const stop =
      one.ended !== undefined
        ? { at: clock.library(one.ended), source: 'library' as const, lastSeenAt: firstLoad }
        : one.stopped !== undefined && one.restarted === undefined
          ? // The refresh that found it stopped saw it running the day before.
            { at: clock.refresh(one.stopped), source: 'observed' as const, lastSeenAt: clock.refresh(one.stopped + 1) }
          : null;

    const noFile = { url: null, contentType: null };
    const media: CreativeMediaItem[] =
      one.media === 'video'
        ? [{ kind: 'video', state: 'not_stored', ...noFile, posterUrl: image }]
        : one.media === 'missing'
          ? [{ kind: 'image', state: 'missing', ...noFile, posterUrl: null }]
          : [{ kind: 'image', state: 'stored', url: image, contentType: 'image/svg+xml', posterUrl: null }];

    const links = one.links.map((link): CreativeLink => {
      if (typeof link === 'string') {
        const url = link.startsWith('/') ? `https://${spec.domain}${link}` : link;
        return { url, kind: classifyDestination(url, spec.domain), product: null };
      }
      const product = products.get(link)?.summary;
      if (!product) throw new Error(`${spec.name} links to ${link.handle}, which is not among its products`);
      // A product is tracked for the creatives that ran while the store was watched.
      return { url: product.url, kind: 'product', product: history ? null : product };
    });

    const creative: CreativeSummary = {
      id: `${id}-creative-${number}`,
      libraryId: `${spec.pageId}${number}`,
      state: stop ? 'stopped' : 'live',
      startedAt,
      stoppedAt: stop?.at ?? null,
      stoppedSource: stop?.source ?? null,
      firstSeenAt,
      lastSeenAt: stop?.lastSeenAt ?? lastRefresh,
      text: one.text,
      title: one.title,
      description: one.description ?? null,
      callToAction: one.callToAction ?? 'Shop now',
      platforms: one.platforms ?? ['FACEBOOK', 'INSTAGRAM'],
      versionCount: one.versions ?? 1,
      versionGroupId: `${spec.pageId}7${String(one.versionOf ?? one.number).padStart(2, '0')}`,
      format: one.format ?? (one.media === 'video' ? 'VIDEO' : 'IMAGE'),
      reachedCountries: spec.reachedCountries,
      isBaseline,
      media,
      links,
    };

    const entry = { creative, product: null, change: null, linkedCreatives: [], isRestart: false };
    drafts.push({ ...entry, type: 'creative_started', happenedAt: startedAt, observedAt: firstSeenAt, isBaseline });
    if (stop?.source === 'library') {
      drafts.push({ ...entry, type: 'creative_stopped', happenedAt: stop.at, observedAt: firstLoad, isBaseline: true });
    }
    // A stop and a restart that a refresh found are dated by that refresh.
    if (one.stopped !== undefined) {
      const at = clock.refresh(one.stopped);
      drafts.push({ ...entry, type: 'creative_stopped', happenedAt: at, observedAt: at, isBaseline: false });
    }
    if (one.restarted !== undefined) {
      const at = clock.refresh(one.restarted);
      drafts.push({
        ...entry,
        type: 'creative_started',
        happenedAt: at,
        observedAt: at,
        isBaseline: false,
        isRestart: true,
      });
    }
    return creative;
  });
  creatives.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0) || a.libraryId.localeCompare(b.libraryId));

  const leadsTo = (creative: CreativeSummary, product: ProductSummary) =>
    creative.links.some((link) => link.product === product);

  const tracked: TrackedProduct[] = [];
  const opened = new Map<string, ProductDetail>();
  for (const [productSpec, built] of products) {
    const { summary, changes } = built;
    const linkedCreatives = creatives.filter((creative) => leadsTo(creative, summary));
    const live = linkedCreatives.filter((creative) => creative.state === 'live');
    const stopped = linkedCreatives.filter((creative) => creative.state === 'stopped');
    const listed: TrackedProduct = { ...summary, liveCreatives: live.length, ...built.listed };
    tracked.push(listed);

    const firstCheck = firstCheckDaysAgo.get(productSpec) ?? null;
    const history = firstCheck === null ? [] : built.history(firstCheck);
    opened.set(summary.id, {
      ...listed,
      lastCheckedAt: built.lastCheckedAt(firstCheck, live.length > 0),
      details: built.details,
      priceHistory: history.slice(0, PRICE_HISTORY_CAP),
      priceHistoryTotal: history.length,
      linkedCreatives: {
        live: live.slice(0, LINKED_CREATIVES_CAP),
        liveTotal: live.length,
        stopped: stopped.slice(0, LINKED_CREATIVES_CAP),
        stoppedTotal: stopped.length,
      },
    });
    for (const { at, type, change } of changes) {
      drafts.push({
        type,
        happenedAt: at,
        observedAt: at,
        isBaseline: false,
        isRestart: false,
        creative: null,
        product: summary,
        change,
        linkedCreatives,
      });
    }
  }
  tracked.sort((a, b) => b.liveCreatives - a.liveCreatives || a.url.localeCompare(b.url));

  // The sort keeps the order of entries of one moment, so the ids count up in the order of time.
  const events = drafts
    .sort((a, b) => a.happenedAt - b.happenedAt)
    .map((draft, index): TimelineEntry => ({ id: `${id}-event-${String(index + 1).padStart(2, '0')}`, ...draft }))
    .reverse();

  // The counts follow from the creatives and the entries above, by the rule the watchlist of a workspace has.
  const live = creatives.filter((creative) => creative.state === 'live');

  const summary: CompetitorSummary = {
    id,
    name: spec.name,
    storeDomain: spec.domain,
    // It has no profile address, because one on a real site could be the address of a real page.
    page: { id: spec.pageId, name: spec.name, profileUrl: null },
    country: spec.country,
    state: 'active',
    refreshIntervalHours: 24,
    nextRunAt: lastRefresh + DAY_MS,
    lastSuccessAt: lastRefresh,
    // Every sample refresh ran through.
    isStale: false,
    staleReason: null,
    firstLoadDone: true,
    // The store was added two minutes before its first load ran.
    createdAt: firstLoad - 2 * 60 * 1000,
    isSample: true,
    liveCreatives: live.length,
    lastWeek: weekCountsOf(events, now),
    newestCreatives: live.slice(0, NEWEST_CREATIVES).map((creative) => ({
      id: creative.id,
      title: creative.title,
      text: creative.text,
      media: creative.media[0] ?? null,
    })),
  };
  const detail: CompetitorDetail = {
    ...summary,
    loadStoppedCreatives: true,
    storePlatform: spec.onShopify ? 'shopify' : 'not_shopify',
    missingProductData: spec.onShopify ? null : 'store_not_shopify',
    pageDetails: { ...spec.page, readAt: lastRefresh },
  };

  return { summary, detail, creatives, products: tracked, opened, events };
}

/**
 * The sample set as it reads at one time. Each function answers what the
 * reader of the same name in ../tracker answers for a workspace's own data,
 * and null for an id that is no sample competitor.
 */
export interface SampleData {
  /** The three sample competitors, by name. */
  listCompetitors(): CompetitorSummary[];
  getCompetitor(id: string): CompetitorDetail | null;
  /** The whole timeline on one page, the newest entries first. With a `kind`, only its entries of that type. */
  listTimeline(id: string, kind?: TimelineEventType): TimelineResponse | null;
  listCreatives(id: string, state?: CreativeSummary['state']): CreativeSummary[] | null;
  /** The creatives with the versions of a creative put together, by the rule of the reader of real creatives. */
  listCreativeGroups(id: string, state?: CreativeSummary['state']): CreativeGroupListResponse | null;
  /** The group of one creative of a sample competitor. Null also for a creative of another sample competitor. */
  creativeVersions(id: string, creativeId: string): CreativeVersionsResponse | null;
  listProducts(id: string): TrackedProduct[] | null;
  /** One product of a sample competitor. Null also for a product of another sample competitor. */
  getProduct(id: string, productId: string): ProductDetail | null;
}

/**
 * Builds the sample set for a reader at `now`, in milliseconds since 1970.
 * Its last refresh is less than a day before `now` and everything else counts
 * back from there, so the set always reads as recent.
 */
export function sampleData(now: number): SampleData {
  const clock = clockAt(now);
  const stores = new Map(STORES.map((spec) => [sampleIdOf(spec), buildStore(spec, clock, now)]));

  return {
    listCompetitors: () =>
      [...stores.values()]
        .map((store) => store.summary)
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase())),
    getCompetitor: (id) => stores.get(id)?.detail ?? null,
    listTimeline(id, kind) {
      const store = stores.get(id);
      if (!store) return null;
      const events = kind === undefined ? store.events : store.events.filter((entry) => entry.type === kind);
      return { events, nextCursor: null };
    },
    listCreatives(id, state) {
      const creatives = stores.get(id)?.creatives;
      if (!creatives) return null;
      return state === undefined ? creatives : creatives.filter((creative) => creative.state === state);
    },
    listCreativeGroups(id, state) {
      const creatives = stores.get(id)?.creatives;
      if (!creatives) return null;
      const { groups, creativesTotal } = groupByVersion(creatives, state);
      return {
        groups: groups.map(({ lead, members }) => ({
          lead,
          storedMembers: members.length,
          versionCount: versionCountOf(members),
        })),
        creativesTotal,
      };
    },
    creativeVersions(id, creativeId) {
      const members = versionGroupOf(stores.get(id)?.creatives ?? [], creativeId);
      if (!members) return null;
      return {
        members: members.slice(0, VERSION_MEMBERS_CAP),
        storedMembers: members.length,
        versionCount: versionCountOf(members),
      };
    },
    listProducts: (id) => stores.get(id)?.products ?? null,
    getProduct: (id, productId) => stores.get(id)?.opened.get(productId) ?? null,
  };
}

/**
 * Whether a workspace reads the sample set in place of its own data. It does
 * while it cannot have data of its own yet, which is while it has no data
 * source to read from and no competitor either. A workspace with a competitor
 * reads its own data even with no key, so adding the first competitor ends
 * the sample.
 *
 * On a hosted server that sells subscriptions, a workspace has a data source
 * while its subscription is active: the provider gives it no client before
 * that. So a new account reads the sample set until it subscribes, and an
 * account whose subscription ended keeps reading the competitors it has.
 *
 * This is the one place that decides it. A part of the server that knows
 * another reason why a workspace cannot have data yet adds that reason here.
 */
export function readsSampleData({ db, vexqo }: Pick<AppDeps, 'db' | 'vexqo'>, workspaceId: string): boolean {
  const own = db
    .select({ id: competitor.id })
    .from(competitor)
    .where(eq(competitor.workspaceId, workspaceId))
    .limit(1)
    .get();
  if (own) return false;
  return !vexqo.clientFor({ workspaceId, actor: { kind: 'user' } }).ok;
}
