// The timeline of a competitor, as the web app reads it: its events in order
// of the day they happened, each with the creative it is about.

import { and, desc, eq, inArray, lt, or } from 'drizzle-orm';
import type { TimelineEntry, TimelineResponse } from '../../shared/types';
import type { Database } from '../db/client';
import { competitor, creative, timelineEvent } from '../db/schema';
import { creativeSummaries } from './creatives';

/** How many entries one page of the timeline holds. */
export const TIMELINE_PAGE_SIZE = 50;

/** The place in a timeline where a page ended: the time and the id of its last entry. */
export interface TimelineCursor {
  happenedAt: number;
  id: string;
}

const CURSOR = /^(\d{1,16})_([0-9a-f-]{36})$/;

/** Reads a cursor that `listTimeline` gave. Null for any other text. */
export function parseTimelineCursor(text: string): TimelineCursor | null {
  const parts = CURSOR.exec(text);
  return parts?.[1] && parts[2] ? { happenedAt: Number(parts[1]), id: parts[2] } : null;
}

/**
 * One page of the timeline of a competitor of a workspace, the newest entries
 * first, each with its creative. Pass the `nextCursor` of a page to read the
 * page after it. Null when the workspace has no competitor with this id.
 */
export function listTimeline(
  db: Database,
  workspaceId: string,
  competitorId: string,
  cursor: TimelineCursor | null,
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
    .where(and(eq(timelineEvent.workspaceId, workspaceId), eq(timelineEvent.competitorId, competitorId), after))
    .orderBy(desc(timelineEvent.happenedAt), desc(timelineEvent.id))
    // One more than a page holds, to know whether another page follows.
    .limit(TIMELINE_PAGE_SIZE + 1)
    .all();
  const page = rows.slice(0, TIMELINE_PAGE_SIZE);
  const last = page.at(-1);

  const creativeIds = [...new Set(page.flatMap((row) => row.creativeId ?? []))];
  const creativeRows =
    creativeIds.length === 0 ? [] : db.select().from(creative).where(inArray(creative.id, creativeIds)).all();
  const creatives = new Map(creativeSummaries(db, creativeRows).map((summary) => [summary.id, summary]));

  const events: TimelineEntry[] = page.map((row) => ({
    id: row.id,
    type: row.type,
    happenedAt: row.happenedAt,
    observedAt: row.observedAt,
    isBaseline: row.isBaseline,
    isRestart: row.isRestart,
    creative: (row.creativeId && creatives.get(row.creativeId)) || null,
  }));
  return {
    events,
    nextCursor: rows.length > TIMELINE_PAGE_SIZE && last ? `${last.happenedAt}_${last.id}` : null,
  };
}
