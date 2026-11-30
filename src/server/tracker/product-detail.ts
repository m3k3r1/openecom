// One product of a competitor, as the web app reads it when the product is
// opened: what the list of products gives about it, what the store's Shopify
// data said about it at the last check that read it, what its checks found,
// and the creatives that lead to it.

import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { CreativeSummary, PriceObservation, ProductDetail, ProductDetails } from '../../shared/types';
import type { Database } from '../db/client';
import { creative, creativeLink, priceObservation, product } from '../db/schema';
import { creativeSummaries } from './creatives';
import { productSummary } from './products';
import { stillRunning } from './queries';

type ProductRow = typeof product.$inferSelect;

/** The most checks one read of a product returns from its history, the newest ones. */
export const PRICE_HISTORY_CAP = 100;

/** The most running creatives, and the most stopped ones, one read of a product returns. */
export const LINKED_CREATIVES_CAP = 30;

/**
 * What the store said about a product at the last check that read it. Null
 * until a read has stored it, which a missing number of variants tells: every
 * read writes one.
 */
function storedDetails(row: ProductRow): ProductDetails | null {
  if (row.variantCount === null) return null;
  return {
    description: row.description,
    tags: row.tags ?? [],
    options: row.options ?? [],
    variants: row.variants ?? [],
    images: row.imageUrls ?? [],
    rating: row.rating,
    reviewCount: row.reviewCount,
  };
}

/**
 * The creatives of one state whose links lead to a product, the ones that
 * started last first, and how many there are. A creative with two links to
 * the product is there once.
 */
function linkedCreatives(
  db: Database,
  found: Pick<ProductRow, 'id' | 'competitorId'>,
  state: CreativeSummary['state'],
): { rows: (typeof creative.$inferSelect)[]; total: number } {
  const linked = db
    .select({ creativeId: creativeLink.creativeId })
    .from(creativeLink)
    .where(eq(creativeLink.productId, found.id));
  const inState = and(
    eq(creative.competitorId, found.competitorId),
    inArray(creative.id, linked),
    state === 'stopped' ? eq(creative.state, 'stopped') : stillRunning,
  );
  const rows = db
    .select()
    .from(creative)
    .where(inState)
    .orderBy(sql`${creative.startedAt} DESC NULLS LAST`, asc(creative.libraryId))
    .limit(LINKED_CREATIVES_CAP)
    .all();
  const counted = db.select({ total: sql<number>`count(*)` }).from(creative).where(inState).get();
  return { rows, total: counted?.total ?? 0 };
}

/**
 * One product of one competitor of a workspace: what the list gives about
 * it, what the store said about it, what its checks found, the newest first,
 * and the creatives that lead to it. Null when the workspace has no such
 * competitor, and when the product is no product of that competitor.
 */
export function getProduct(
  db: Database,
  workspaceId: string,
  competitorId: string,
  productId: string,
): ProductDetail | null {
  const row = db
    .select()
    .from(product)
    .where(
      and(eq(product.workspaceId, workspaceId), eq(product.competitorId, competitorId), eq(product.id, productId)),
    )
    .get();
  if (!row) return null;

  const ofProduct = eq(priceObservation.productId, row.id);
  const priceHistory: PriceObservation[] = db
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
    .where(ofProduct)
    .orderBy(desc(priceObservation.observedAt), desc(priceObservation.id))
    .limit(PRICE_HISTORY_CAP)
    .all();
  const checks = db.select({ total: sql<number>`count(*)` }).from(priceObservation).where(ofProduct).get();

  const live = linkedCreatives(db, row, 'live');
  const stopped = linkedCreatives(db, row, 'stopped');
  const summaries = creativeSummaries(db, [...live.rows, ...stopped.rows]);

  return {
    ...productSummary(row),
    liveCreatives: live.total,
    brand: row.brand,
    productType: row.productType,
    variantCount: row.variantCount,
    lastCheckedAt: row.lastCheckedAt,
    details: storedDetails(row),
    priceHistory,
    priceHistoryTotal: checks?.total ?? 0,
    linkedCreatives: {
      live: summaries.slice(0, live.rows.length),
      liveTotal: live.total,
      stopped: summaries.slice(live.rows.length),
      stoppedTotal: stopped.total,
    },
  };
}
