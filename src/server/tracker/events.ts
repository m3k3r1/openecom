// The one place a timeline event of a creative is written. A stage of a
// refresh can run twice, after an interruption or on a list that returns a
// creative twice, and must then write nothing twice. So every event gets a key
// that names the change, and a second event with the key of a first is dropped.

import type { Database } from '../db/client';
import { timelineEvent } from '../db/schema';

export interface CreativeEvent {
  competitorId: string;
  workspaceId: string;
  creativeId: string;
  type: 'creative_started' | 'creative_stopped';
  /** When the change happened, by the library's own date where it has one. */
  happenedAt: number;
  /** When the refresh found the change. */
  observedAt: number;
  /** True for an event of the first load. Digests leave these out. */
  isBaseline: boolean;
  /** True for a start of a creative that had stopped before. */
  isRestart?: boolean;
}

/** The day a time falls on in UTC, as `YYYY-MM-DD`. */
function dayOf(time: number): string {
  return new Date(time).toISOString().slice(0, 10);
}

/**
 * Writes the event, unless the competitor already has one of this type for
 * this creative on the day it happened. Returns whether it was written.
 */
export function recordCreativeEvent(tx: Database, event: CreativeEvent): boolean {
  const written = tx
    .insert(timelineEvent)
    .values({
      competitorId: event.competitorId,
      workspaceId: event.workspaceId,
      type: event.type,
      happenedAt: event.happenedAt,
      observedAt: event.observedAt,
      isBaseline: event.isBaseline,
      isRestart: event.isRestart ?? false,
      creativeId: event.creativeId,
      dedupeKey: `${event.type}:${event.creativeId}:${dayOf(event.happenedAt)}`,
    })
    .onConflictDoNothing({ target: [timelineEvent.competitorId, timelineEvent.dedupeKey] })
    .run();
  return written.changes > 0;
}
