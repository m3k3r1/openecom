// The record of what the data source was asked and what each request cost.
// The client hands every answered request to `recordUsage`, and the usage
// page and the daily limit of an agent token read the totals from here.

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { startOfUtcDay } from '../../shared/time';
import type { UsageLine } from '../../shared/types';
import type { Database } from '../db/client';
import { usageEntry } from '../db/schema';
import type { UsageRecord } from '../vexqo/types';

/**
 * Writes one row for one answered request. Pass it to the client as its
 * `recordUsage`, bound to the database.
 */
export function recordUsage(db: Database, entry: UsageRecord): void {
  db.insert(usageEntry)
    .values({
      workspaceId: entry.workspaceId,
      competitorId: entry.competitorId,
      route: entry.call,
      credits: entry.credits,
      requestId: entry.requestId,
      actorKind: entry.actor.kind,
      agentTokenId: entry.actor.kind === 'token' ? entry.actor.tokenId : null,
      createdAt: entry.at,
    })
    .run();
}

/**
 * The credits a workspace used since `since`, for each competitor and each
 * day, the newest day first. A day runs from midnight to midnight UTC, which
 * is also when the data source starts a new day for a daily cap.
 */
export function creditsByCompetitorAndDay(db: Database, workspaceId: string, since: number): UsageLine[] {
  const day = sql<string>`strftime('%Y-%m-%d', ${usageEntry.createdAt} / 1000, 'unixepoch')`;
  return db
    .select({
      competitorId: usageEntry.competitorId,
      day,
      credits: sql<number>`sum(${usageEntry.credits})`,
      requests: sql<number>`count(*)`,
    })
    .from(usageEntry)
    .where(and(eq(usageEntry.workspaceId, workspaceId), gte(usageEntry.createdAt, since)))
    .groupBy(usageEntry.competitorId, day)
    .orderBy(desc(day))
    .all();
}

/**
 * The credits the requests of one agent token cost since midnight UTC of the
 * day `now` falls in. The token is looked for in the given workspace only.
 */
export function tokenCreditsToday(db: Database, workspaceId: string, tokenId: string, now: number): number {
  const midnight = startOfUtcDay(now);
  const row = db
    .select({ credits: sql<number>`coalesce(sum(${usageEntry.credits}), 0)` })
    .from(usageEntry)
    .where(
      and(
        eq(usageEntry.workspaceId, workspaceId),
        eq(usageEntry.agentTokenId, tokenId),
        gte(usageEntry.createdAt, midnight),
      ),
    )
    .get();
  return row?.credits ?? 0;
}
