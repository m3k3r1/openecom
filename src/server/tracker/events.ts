// The one place a timeline event is written. A stage of a refresh can run
// twice, after an interruption or on a list that returns a creative twice, and
// must then write nothing twice. So every event gets a key that names the
// change, and a second event with the key of a first is dropped.

import type { ProductValues, TimelineEventType } from '../../shared/types';
import type { Database } from '../db/client';
import { timelineEvent } from '../db/schema';

export interface CreativeEvent {
  competitorId: string;
  workspaceId: string;
  creativeId: string;
  type: Extract<TimelineEventType, 'creative_started' | 'creative_stopped'>;
  /** When the change happened, by the library's own date where it has one. */
  happenedAt: number;
  /** When the refresh found the change. */
  observedAt: number;
  /** True for an event of the first load. Digests leave these out. */
  isBaseline: boolean;
  /** True for a start of a creative that had stopped before. */
  isRestart?: boolean;
}

export interface ProductEvent {
  competitorId: string;
  workspaceId: string;
  productId: string;
  type: Extract<TimelineEventType, 'price_changed' | 'availability_changed'>;
  /**
   * When the check found the change. A store gives no date for a change, so
   * the event is dated by the check as well.
   */
  observedAt: number;
  /** True for an event of a first load. Digests leave these out. */
  isBaseline: boolean;
  before: ProductValues;
  after: ProductValues;
}

/** The day a time falls on in UTC, as `YYYY-MM-DD`. */
function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/** Writes the event, unless the competitor has one with its key. Returns whether it was written. */
function record(tx: Database, event: typeof timelineEvent.$inferInsert): boolean {
  const written = tx
    .insert(timelineEvent)
    .values(event)
    .onConflictDoNothing({ target: [timelineEvent.competitorId, timelineEvent.dedupeKey] })
    .run();
  return written.changes > 0;
}

/**
 * Writes the event, unless the competitor already has one of this type for
 * this creative on the day it happened. Returns whether it was written.
 */
export function recordCreativeEvent(tx: Database, event: CreativeEvent): boolean {
  return record(tx, {
    competitorId: event.competitorId,
    workspaceId: event.workspaceId,
    type: event.type,
    happenedAt: event.happenedAt,
    observedAt: event.observedAt,
    isBaseline: event.isBaseline,
    isRestart: event.isRestart ?? false,
    creativeId: event.creativeId,
    dedupeKey: `${event.type}:${event.creativeId}:${dayOf(event.happenedAt)}`,
  });
}

/**
 * Writes the event, unless the competitor already has one of this type for
 * this product from the same check. Returns whether it was written.
 *
 * The key holds the time of the check and not its day: a competitor can be
 * refreshed every hour, and a price that drops in the morning and goes back
 * up in the afternoon changed twice.
 */
export function recordProductEvent(tx: Database, event: ProductEvent): boolean {
  return record(tx, {
    competitorId: event.competitorId,
    workspaceId: event.workspaceId,
    type: event.type,
    happenedAt: event.observedAt,
    observedAt: event.observedAt,
    isBaseline: event.isBaseline,
    productId: event.productId,
    beforeValue: { ...event.before },
    afterValue: { ...event.after },
    dedupeKey: `${event.type}:${event.productId}:${event.observedAt}`,
  });
}
