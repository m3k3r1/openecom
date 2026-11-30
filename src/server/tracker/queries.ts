// Query parts that several files of the tracker share. This file imports none
// of them, so each of them can import it.

import { and, eq, ne } from 'drizzle-orm';
import type { Database } from '../db/client';
import { competitor, creative } from '../db/schema';

/** A creative that waits for its lookup has no confirmed stop, so it still counts as running. */
export const stillRunning = ne(creative.state, 'stopped');

/** Whether the workspace has a competitor with this id. */
export function ownsCompetitor(db: Database, workspaceId: string, competitorId: string): boolean {
  const owned = db
    .select({ id: competitor.id })
    .from(competitor)
    .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.id, competitorId)))
    .get();
  return owned !== undefined;
}
