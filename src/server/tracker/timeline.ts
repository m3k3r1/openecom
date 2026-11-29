// The timeline of a competitor, as the web app reads it: its events in order
// of the day they happened. An event about a creative comes with the creative.
// An event about a product comes with the product, what changed, and the
// creatives that link to it.

import { and, asc, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type {
  CreativeSummary,
  ProductValues,
  TimelineEntry,
  TimelineEventType,
  TimelineResponse,
} from '../../shared/types';
import type { Database } from '../db/client';
import { competitor, creative, creativeLink, product, timelineEvent } from '../db/schema';
import { creativeSummaries } from './creatives';
import { productSummary } from './products';

/** How many entries one page of the timeline holds. */
export const TIMELINE_PAGE_SIZE = 50;

/** The place in a timeline where a page ended: the time and the id of its last entry. */
export interface TimelineCursor {
  happenedAt: number;
  id: string;
}

const CURSOR = /^(\d{1,16})_([0-9a-f-]{36})$/;

/** The kinds of entry a timeline has, which are the kinds it can be narrowed to. */
export const TIMELINE_KINDS: readonly TimelineEventType[] = [
  'creative_started',
  'creative_stopped',
  'price_changed',
  'availability_changed',
];

/** Reads the kind a request narrows a timeline to. Null for any other text. */
export function parseTimelineKind(text: string): TimelineEventType | null {
  return TIMELINE_KINDS.find((kind) => kind === text) ?? null;
}

/** Reads a cursor that `listTimeline` gave. Null for any other text. */
export function parseTimelineCursor(text: string): TimelineCursor | null {
  const parts = CURSOR.exec(text);
  return parts?.[1] && parts[2] ? { happenedAt: Number(parts[1]), id: parts[2] } : null;
}

/**
 * One page of the timeline of a competitor of a workspace, the newest entries
 * first. Pass the `nextCursor` of a page to read the page after it. Null when
 * the workspace has no competitor with this id.
 *
 * With a `kind`, the timeline is the entries of that kind alone. A page then
 * holds fifty of them, however many entries of other kinds lie between, and
 * a cursor reads on within them.
 */
export function listTimeline(
  db: Database,
  workspaceId: string,
  competitorId: string,
  cursor: TimelineCursor | null,
  kind?: TimelineEventType,
): TimelineResponse | null {
  const owned = db
    .select({ id: competitor.id })
    .from(competitor)
    .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.id, competitorId)))
    .get();
  if (!owned) return null;

  // Entries of one moment are told apart by their ids, so no entry is left
  // out or shown twice where a page ends between them.
  const after =
    cursor === null
      ? undefined
      : or(
          lt(timelineEvent.happenedAt, cursor.happenedAt),
          and(eq(timelineEvent.happenedAt, cursor.happenedAt), lt(timelineEvent.id, cursor.id)),
        );
  const rows = db
    .select()
    .from(timelineEvent)
    .where(
      and(
        eq(timelineEvent.workspaceId, workspaceId),
        eq(timelineEvent.competitorId, competitorId),
        kind === undefined ? undefined : eq(timelineEvent.type, kind),
        after,
      ),
    )
    .orderBy(desc(timelineEvent.happenedAt), desc(timelineEvent.id))
    // One more than a page holds, to know whether another page follows.
    .limit(TIMELINE_PAGE_SIZE + 1)
    .all();
  const page = rows.slice(0, TIMELINE_PAGE_SIZE);
  const last = page.at(-1);

  const productIds = [...new Set(page.flatMap((row) => row.productId ?? []))];
  const products = new Map(
    productIds.length === 0
      ? []
      : db
          .select()
          .from(product)
          .where(inArray(product.id, productIds))
          .all()
          .map((row) => [row.id, productSummary(row)]),
  );
  const linked =
    productIds.length === 0
      ? []
      : db
          .select({ productId: creativeLink.productId, creative })
          .from(creativeLink)
          .innerJoin(creative, eq(creative.id, creativeLink.creativeId))
          .where(inArray(creativeLink.productId, productIds))
          .orderBy(sql`${creative.startedAt} DESC NULLS LAST`, asc(creative.libraryId))
          .all();

  const creativeIds = [...new Set(page.flatMap((row) => row.creativeId ?? []))];
  const creativeRows = new Map(
    creativeIds.length === 0
      ? []
      : db
          .select()
          .from(creative)
          .where(inArray(creative.id, creativeIds))
          .all()
          .map((row) => [row.id, row]),
  );
  for (const { creative: row } of linked) creativeRows.set(row.id, row);
  const creatives = new Map(
    creativeSummaries(db, [...creativeRows.values()]).map((summary) => [summary.id, summary]),
  );

  // A creative with two links to one product is beside it once.
  const linkedTo = new Map<string, Map<string, CreativeSummary>>();
  for (const { productId, creative: row } of linked) {
    const summary = creatives.get(row.id);
    if (productId === null || !summary) continue;
    const beside = linkedTo.get(productId) ?? new Map<string, CreativeSummary>();
    beside.set(row.id, summary);
    linkedTo.set(productId, beside);
  }

  const events: TimelineEntry[] = page.map((row) => ({
    id: row.id,
    type: row.type,
    happenedAt: row.happenedAt,
    observedAt: row.observedAt,
    isBaseline: row.isBaseline,
    isRestart: row.isRestart,
    creative: (row.creativeId && creatives.get(row.creativeId)) || null,
    product: (row.productId && products.get(row.productId)) || null,
    // The two values are what `recordProductEvent` stored, so they have the shape it takes.
    change:
      row.beforeValue && row.afterValue
        ? { before: row.beforeValue as ProductValues, after: row.afterValue as ProductValues }
        : null,
    linkedCreatives: row.productId ? [...(linkedTo.get(row.productId)?.values() ?? [])] : [],
  }));
  return {
    events,
    nextCursor: rows.length > TIMELINE_PAGE_SIZE && last ? `${last.happenedAt}_${last.id}` : null,
  };
}
