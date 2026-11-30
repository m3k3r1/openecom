// The products behind a competitor's creatives: which ones are tracked, the
// check that reads each one at a refresh, and what the web app reads back.
//
// A product is checked while a running creative links to it. After that it
// keeps its history and what the last check found.
//
// A check that reads a product also keeps what the store's Shopify data says
// about it: its brand, its type, its tags, its options, its variants, its
// images and its description. It comes with the same answer as the price, so
// it costs no request. Every read replaces all of it.
//
// A check compares what it read with the last observation in the same
// currency, and only a difference becomes an event. A store that sells in
// several currencies can answer in another one from one day to the next, and
// a price in dollars says nothing about a price in euros. So the first
// observation of a product, and the first in a new currency, write no event.

import { and, asc, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { WEEK_MS } from '../../shared/time';
import type { ProductSummary, TrackedProduct } from '../../shared/types';
import { type Database, writeTransaction } from '../db/client';
import { competitor, creative, creativeLink, priceObservation, product } from '../db/schema';
import { KeyRefusedError, OutOfCreditsError, VexqoError } from '../vexqo/errors';
import type { ProductRead, ShopifyProduct } from '../vexqo/types';
import type { Sighting } from './creatives';
import { recordProductEvent } from './events';
import { productAddress } from './links';
import { ownsCompetitor, stillRunning } from './queries';
import type { StageContext } from './refresh';

type CompetitorRow = typeof competitor.$inferSelect;
type ProductRow = typeof product.$inferSelect;

// The most that is kept of what a store says about one product. A store can
// list any number of variants, tags and images and write a description of any
// length, and one product must not hold megabytes. Shopify itself publishes
// at most 250 variants of a product.
const MAX_VARIANTS = 250;
const MAX_IMAGES = 12;
const MAX_TAGS = 100;
const MAX_OPTIONS = 5;
const MAX_OPTION_VALUES = 100;
const MAX_DESCRIPTION_CHARACTERS = 4000;
/** The longest brand, type, tag, name or value of an option, and title or code of a variant. */
const MAX_NAME_CHARACTERS = 200;
/** A price is a decimal number in text. A longer text is no price. */
const MAX_PRICE_CHARACTERS = 40;
const MAX_ADDRESS_CHARACTERS = 2048;


// A store counts as not on Shopify once this many of its product addresses
// answered as no Shopify product, while none of its products was ever read.
const ADDRESSES_THAT_MARK_A_STORE = 3;

/**
 * A decimal number in text in one spelling, so that `60.00` and `60.0` give
 * the same text. It works on the digits, because a price turned into a
 * floating-point number can come out a hair off. Text that is no plain
 * decimal number stays as it is.
 */
function decimal(text: string): string {
  const parts = /^0*(\d+)(?:\.(\d*?)0*)?$/.exec(text.trim());
  if (!parts) return text;
  const whole = parts[1] ?? '';
  return parts[2] ? `${whole}.${parts[2]}` : whole;
}

/** A text cut at `max` characters. One that was cut ends in "…", so a reader can tell. */
function cut(text: string, max: number): string {
  if (text.length <= max) return text;
  // A cut between the two halves of one character would leave half a character.
  const kept = text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '');
  return `${kept}…`;
}

function cutOrNull(text: string | null, max: number): string | null {
  return text === null ? null : cut(text, max);
}

/** A price as it came, or null for a text too long to be one. A cut price would be another price. */
function price(text: string | null): string | null {
  return text !== null && text.length <= MAX_PRICE_CHARACTERS ? text : null;
}

/**
 * The address of an image as the app keeps it: an http or https address. A
 * store often writes one with no scheme, as `//cdn.example/file.jpg`, which
 * stands for https on a store's own pages. Null for anything else, and for an
 * address too long to be kept whole.
 */
function imageAddress(written: string): string | null {
  const address = written.startsWith('//') ? `https:${written}` : written;
  if (address.length > MAX_ADDRESS_CHARACTERS) return null;
  try {
    const { protocol, href } = new URL(address);
    return protocol === 'https:' || protocol === 'http:' ? href : null;
  } catch {
    return null;
  }
}

/** What a read keeps of what the store says about the product, cut to what one product may hold. */
function detailsOf(found: ShopifyProduct) {
  const images = [...new Set(found.images.flatMap((address) => imageAddress(address) ?? []))];
  return {
    brand: cutOrNull(found.brand, MAX_NAME_CHARACTERS),
    productType: cutOrNull(found.productType, MAX_NAME_CHARACTERS),
    description: cutOrNull(found.description, MAX_DESCRIPTION_CHARACTERS),
    tags: found.tags.slice(0, MAX_TAGS).map((tag) => cut(tag, MAX_NAME_CHARACTERS)),
    options: found.options.slice(0, MAX_OPTIONS).map((option) => ({
      name: cut(option.name, MAX_NAME_CHARACTERS),
      values: option.values.slice(0, MAX_OPTION_VALUES).map((value) => cut(value, MAX_NAME_CHARACTERS)),
    })),
    variants: found.variants.slice(0, MAX_VARIANTS).map((variant) => ({
      id: cut(variant.id, MAX_NAME_CHARACTERS),
      title: cutOrNull(variant.title, MAX_NAME_CHARACTERS),
      sku: cutOrNull(variant.sku, MAX_NAME_CHARACTERS),
      price: price(variant.price),
      compareAtPrice: price(variant.compareAtPrice),
      available: variant.available,
      inventoryQuantity: variant.inventoryQuantity,
    })),
    // The number the store listed, which the list above may hold fewer of.
    variantCount: found.variants.length,
    imageUrls: images.slice(0, MAX_IMAGES),
    rating: found.rating,
    reviewCount: found.reviewCount,
  } satisfies Partial<typeof product.$inferInsert>;
}

/**
 * Gives every product link of a running creative its product, and adds the
 * product when the competitor does not have it yet. The link of a creative
 * that has stopped gets none, so the creatives loaded as history add no
 * product to read.
 */
function linkProducts(tx: Database, tracked: Pick<CompetitorRow, 'id' | 'workspaceId'>): void {
  const running = tx
    .select({ id: creative.id })
    .from(creative)
    .where(and(eq(creative.competitorId, tracked.id), stillRunning));
  const unlinked = and(
    eq(creativeLink.kind, 'product'),
    isNull(creativeLink.productId),
    inArray(creativeLink.creativeId, running),
  );
  const destinations = tx.selectDistinct({ url: creativeLink.destinationUrl }).from(creativeLink).where(unlinked).all();

  for (const { url } of destinations) {
    const address = productAddress(url);
    if (!address) continue;
    // The update changes nothing. It is there so that the statement returns
    // the id of a product the competitor has already.
    const { id } = tx
      .insert(product)
      .values({ competitorId: tracked.id, workspaceId: tracked.workspaceId, ...address })
      .onConflictDoUpdate({ target: [product.competitorId, product.url], set: { url: address.url } })
      .returning({ id: product.id })
      .get();
    tx.update(creativeLink)
      .set({ productId: id })
      .where(and(unlinked, eq(creativeLink.destinationUrl, url)))
      .run();
  }
}

/**
 * The products a running creative of the competitor links to. The one whose
 * last check is the longest ago comes first. So a run that ended early is
 * followed by one that starts with the products it did not reach, and the one
 * address that is tried for a store marked as not on Shopify is another one
 * each time.
 */
function dueProducts(db: Database, competitorId: string): ProductRow[] {
  const linkedByRunning = db
    .select({ productId: creativeLink.productId })
    .from(creativeLink)
    .innerJoin(creative, eq(creative.id, creativeLink.creativeId))
    .where(and(eq(creative.competitorId, competitorId), stillRunning));
  return db
    .select()
    .from(product)
    .where(and(eq(product.competitorId, competitorId), inArray(product.id, linkedByRunning)))
    .orderBy(sql`${product.lastCheckedAt} ASC NULLS FIRST`, asc(product.url))
    .all();
}

/**
 * The last observation of a product: of all of them, or only of those that
 * read it in one currency. A check that found the product removed leaves an
 * observation too, with no currency.
 */
function lastObservation(tx: Database, productId: string, read?: { currency: string | null }) {
  return tx
    .select()
    .from(priceObservation)
    .where(
      and(
        eq(priceObservation.productId, productId),
        // `IS` also compares two missing currencies as equal.
        read && and(ne(priceObservation.state, 'removed'), sql`${priceObservation.currency} IS ${read.currency}`),
      ),
    )
    .orderBy(desc(priceObservation.observedAt))
    .limit(1)
    .get();
}

/**
 * Takes over what the answer says about the store. A store that returned a
 * product is on Shopify for good. A store that never did is marked as not on
 * Shopify once enough of its addresses answered as no Shopify product.
 */
function storeAnswer(
  tx: Database,
  competitorId: string,
  platform: CompetitorRow['storePlatform'],
  outcome: ProductRead['outcome'],
  now: number,
): void {
  const mark = (changes: Partial<typeof competitor.$inferInsert>) =>
    tx.update(competitor).set(changes).where(eq(competitor.id, competitorId)).run();

  if (outcome === 'read') {
    if (platform !== 'shopify') mark({ storePlatform: 'shopify', storePlatformRetriedAt: null });
  } else if (platform === 'not_shopify') {
    // This was the one address a marked store is asked for, and the week counts again from it.
    mark({ storePlatformRetriedAt: now });
  } else if (platform === 'unknown' && outcome === 'not_shopify') {
    const answered = tx
      .select({ addresses: sql<number>`count(*)` })
      .from(product)
      .where(and(eq(product.competitorId, competitorId), eq(product.state, 'not_shopify')))
      .get();
    if ((answered?.addresses ?? 0) >= ADDRESSES_THAT_MARK_A_STORE) {
      mark({ storePlatform: 'not_shopify', storePlatformRetriedAt: now });
    }
  }
}

/** What every event of one check has in common. */
function eventOf(checked: ProductRow, at: Sighting) {
  return {
    competitorId: checked.competitorId,
    workspaceId: checked.workspaceId,
    productId: checked.id,
    observedAt: at.now,
    // A product event is always a difference from an earlier observation, so
    // it is news also when the run is a first load of the creatives.
    isBaseline: false,
  };
}

/**
 * Stores a check that read the product: an observation, the product's current
 * values with what the store says about it, and an event for a lowest price
 * or an availability that differs from the last observation in the same
 * currency. The compare-at price is stored and raises no event, and neither
 * does anything else the store says about the product.
 */
function storeRead(tx: Database, checked: ProductRow, found: ShopifyProduct, at: Sighting): void {
  const seen = {
    currency: found.currency,
    lowestPrice: found.priceMin,
    highestPrice: found.priceMax,
    compareAtPrice: found.compareAtPrice,
    available: found.available,
    // A store that does not say whether the product can be bought is not taken to be out of stock.
    state: found.available === false ? ('out_of_stock' as const) : ('available' as const),
  };
  const last = lastObservation(tx, checked.id);
  const inCurrency = lastObservation(tx, checked.id, seen);

  if (
    inCurrency?.lowestPrice != null &&
    seen.lowestPrice !== null &&
    decimal(inCurrency.lowestPrice) !== decimal(seen.lowestPrice)
  ) {
    recordProductEvent(tx, {
      ...eventOf(checked, at),
      type: 'price_changed',
      before: { currency: seen.currency, lowestPrice: inCurrency.lowestPrice },
      after: { currency: seen.currency, lowestPrice: seen.lowestPrice },
    });
  }
  // A removal has no currency, so a product that is back is compared with it whatever currency it comes in.
  const before = last?.state === 'removed' ? last : inCurrency;
  if (before && before.state !== seen.state) {
    recordProductEvent(tx, {
      ...eventOf(checked, at),
      type: 'availability_changed',
      before: { available: before.available, state: before.state },
      after: { available: seen.available, state: seen.state },
    });
  }

  tx.insert(priceObservation)
    .values({ productId: checked.id, observedAt: at.now, ...seen })
    .run();
  tx.update(product)
    .set({ ...seen, ...detailsOf(found), title: found.name, lastCheckedAt: at.now, lastObservedAt: at.now })
    .where(eq(product.id, checked.id))
    .run();
}

/**
 * Stores a check that found no page at the product's address. The first such
 * check leaves an observation, and an availability event when the product was
 * known before. A product that stays removed gets neither again. The prices
 * of the last read stay on the product.
 */
function storeRemoval(tx: Database, checked: ProductRow, at: Sighting): void {
  const last = lastObservation(tx, checked.id);
  if (last?.state !== 'removed') {
    if (last) {
      recordProductEvent(tx, {
        ...eventOf(checked, at),
        type: 'availability_changed',
        before: { available: last.available, state: last.state },
        after: { available: false, state: 'removed' },
      });
    }
    tx.insert(priceObservation)
      .values({ productId: checked.id, observedAt: at.now, available: false, state: 'removed' })
      .run();
  }
  tx.update(product)
    .set({ state: 'removed', available: false, lastCheckedAt: at.now })
    .where(eq(product.id, checked.id))
    .run();
}

/** Stores what one check of a product answered, about the product and about its store. */
function storeCheck(
  tx: Database,
  checked: ProductRow,
  read: ProductRead,
  platform: CompetitorRow['storePlatform'],
  at: Sighting,
): void {
  if (read.outcome === 'read') {
    storeRead(tx, checked, read.product, at);
  } else if (read.outcome === 'removed') {
    storeRemoval(tx, checked, at);
  } else {
    // Unreadable, or no Shopify product: nothing was observed, so there is no
    // event, and the product keeps the values of the last check that read it.
    tx.update(product).set({ state: read.outcome, lastCheckedAt: at.now }).where(eq(product.id, checked.id)).run();
  }
  storeAnswer(tx, checked.competitorId, platform, read.outcome, at.now);
}

/**
 * The stage of a refresh that reads the products: one request for each
 * product that a running creative of the competitor links to.
 *
 * Each check is stored as it is made. A run that is interrupted here goes on
 * with the products it has not checked yet, and pays for none twice. A
 * request that the account cannot make, for a refused key or for too few
 * credits, ends the run, and the checks made before it stay.
 *
 * A store marked as not on Shopify is asked nothing, except for one address
 * a week. When that address answers with a product the mark is gone, and the
 * run reads the rest.
 */
export async function checkProducts(context: StageContext): Promise<void> {
  const { db } = context.deps;
  const { id: competitorId } = context.competitor;
  const at = { now: context.now, baseline: context.baseline };

  writeTransaction(db, (tx) => linkProducts(tx, context.competitor));

  // A call that goes on with an interrupted run leaves out what the run has
  // checked already: those checks carry a time from the start of the run on.
  const due = dueProducts(db, competitorId).filter(
    (one) => one.lastCheckedAt === null || one.lastCheckedAt < context.runStartedAt,
  );
  for (const one of due) {
    const store = db
      .select({ platform: competitor.storePlatform, retriedAt: competitor.storePlatformRetriedAt })
      .from(competitor)
      .where(eq(competitor.id, competitorId))
      .get();
    // The competitor was removed while the run went on.
    if (!store) return;
    // Read again for each product, because the check before this one can have set or lifted the mark.
    if (store.platform === 'not_shopify' && context.now - (store.retriedAt ?? 0) < WEEK_MS) return;

    let read: ProductRead;
    try {
      read = await context.client.readProduct(one.url, context.request);
    } catch (error) {
      // A refused key or an empty balance stops every later request as well,
      // so the run ends there. Any other failure of the data source is about
      // this one request: the product counts as unreadable, the run goes on,
      // and the product is due again at the next refresh.
      const endsTheRun = error instanceof KeyRefusedError || error instanceof OutOfCreditsError;
      if (!(error instanceof VexqoError) || endsTheRun) throw error;
      read = { outcome: 'unreadable', detail: error.detail ?? error.message };
    }
    const checked = read;
    writeTransaction(db, (tx) => storeCheck(tx, one, checked, store.platform, at));
  }
}

/** The columns a product summary is made of. A read that needs no more leaves the rest of the row in the database. */
export const productSummaryColumns = {
  id: product.id,
  url: product.url,
  title: product.title,
  currency: product.currency,
  lowestPrice: product.lowestPrice,
  highestPrice: product.highestPrice,
  compareAtPrice: product.compareAtPrice,
  available: product.available,
  state: product.state,
  lastObservedAt: product.lastObservedAt,
};

/** Turns a stored product into the shape the web app receives. */
export function productSummary(row: Pick<ProductRow, keyof typeof productSummaryColumns>): ProductSummary {
  return {
    id: row.id,
    url: row.url,
    name: row.title,
    currency: row.currency,
    lowestPrice: row.lowestPrice,
    highestPrice: row.highestPrice,
    compareAtPrice: row.compareAtPrice,
    available: row.available,
    state: row.state,
    lastObservedAt: row.lastObservedAt,
  };
}

/** How many running creatives lead to a product, in a read that joins the product to its links and their creatives. */
const liveCreativeCount = sql<number>`count(distinct case when ${creative.state} <> 'stopped' then ${creative.id} end)`;

/** The columns a product on the list is made of, beside that count. */
const trackedProductColumns = {
  ...productSummaryColumns,
  brand: product.brand,
  productType: product.productType,
  variantCount: product.variantCount,
};

/**
 * The products of one competitor of a workspace with their current values,
 * the ones that most running creatives lead to first. A product stays on the
 * list when no running creative leads to it any more. Null when the workspace
 * has no competitor with this id.
 */
export function listProducts(db: Database, workspaceId: string, competitorId: string): TrackedProduct[] | null {
  if (!ownsCompetitor(db, workspaceId, competitorId)) return null;

  return db
    .select({ row: trackedProductColumns, liveCreatives: liveCreativeCount })
    .from(product)
    .leftJoin(creativeLink, eq(creativeLink.productId, product.id))
    .leftJoin(creative, eq(creative.id, creativeLink.creativeId))
    .where(and(eq(product.workspaceId, workspaceId), eq(product.competitorId, competitorId)))
    .groupBy(product.id)
    .orderBy(desc(liveCreativeCount), asc(product.url))
    .all()
    .map(({ row, liveCreatives }) => ({
      ...productSummary(row),
      liveCreatives,
      brand: row.brand,
      productType: row.productType,
      variantCount: row.variantCount,
    }));
}
