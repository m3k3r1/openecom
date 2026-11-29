// What a workspace spent on the data source and what its competitors are
// expected to cost, at /api/usage. The spending comes from the usage ledger,
// which has a row for every request. The estimates are worked out from what
// the app holds about each competitor now.

import { and, eq, ne, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import type { CompetitorCost, UsageResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import type { Database } from '../db/client';
import { competitor, creative, creativeLink } from '../db/schema';
import { estimateCredits } from '../usage/estimate';
import { creditsByCompetitorAndDay } from '../usage/ledger';
import { VexqoError } from '../vexqo/errors';
import type { RequestContext, VexqoAccount } from '../vexqo/types';
import { answerProblems, RequestProblem } from './problems';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_DAYS = 30;
const MAX_DAYS = 366;

/**
 * What each competitor of a workspace is expected to cost, by name. A refresh
 * reads the creatives that run and each product they link to, so those two
 * counts and the interval make the estimate. `creditCosts` is the price list
 * of the account. Without it the bundled list is used.
 */
function competitorCosts(
  db: Database,
  workspaceId: string,
  creditCosts: Record<string, unknown> | undefined,
): CompetitorCost[] {
  const counts = db
    .select({
      competitorId: creative.competitorId,
      liveCreatives: sql<number>`count(distinct ${creative.id})`,
      // A link that leads to no product has no product id, and is not counted.
      products: sql<number>`count(distinct ${creativeLink.productId})`,
    })
    .from(creative)
    .leftJoin(creativeLink, eq(creativeLink.creativeId, creative.id))
    // A creative that waits for its lookup has no confirmed stop, so it still counts as running.
    .where(and(eq(creative.workspaceId, workspaceId), ne(creative.state, 'stopped')))
    .groupBy(creative.competitorId)
    .all();
  const countsOf = new Map(counts.map((row) => [row.competitorId, row]));

  return db
    .select({ id: competitor.id, name: competitor.name, refreshIntervalHours: competitor.refreshIntervalHours })
    .from(competitor)
    .where(eq(competitor.workspaceId, workspaceId))
    .orderBy(sql`lower(${competitor.name})`, competitor.createdAt)
    .all()
    .map((row) => {
      const liveCreatives = countsOf.get(row.id)?.liveCreatives ?? 0;
      const products = countsOf.get(row.id)?.products ?? 0;
      const estimate = estimateCredits({
        liveCreatives,
        products,
        refreshIntervalHours: row.refreshIntervalHours,
        // The first load is over or was costed in the preview. Only the refreshes are estimated here.
        stoppedCreatives: 0,
        loadStoppedCreatives: false,
        creditCosts,
      });
      return { ...row, liveCreatives, products, perRun: estimate.perRun, perMonth: estimate.perMonth };
    });
}

export function usageRoutes({ db, vexqo }: Pick<AppDeps, 'db' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems());

  /** The account of the workspace's key, or null when there is no key or the account cannot be read. */
  async function accountOf(workspaceId: string): Promise<VexqoAccount | null> {
    const context: RequestContext = { workspaceId, actor: { kind: 'user' } };
    const provided = vexqo.clientFor(context);
    if (!provided.ok) return null;
    try {
      return await provided.client.readAccount(context);
    } catch (error) {
      // What was spent is worth showing without the balance. An error that is
      // no answer of the data source is logged, since nobody else sees it.
      if (!(error instanceof VexqoError)) console.error('The account could not be read for the usage page.', error);
      return null;
    }
  }

  // With `days`, the number of days to cover, from 1 to 366. Without it, 30.
  routes.get('/', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const given = c.req.query('days');
    const days = given === undefined ? DEFAULT_DAYS : /^\d+$/.test(given) ? Number(given) : 0;
    if (days < 1 || days > MAX_DAYS) {
      throw new RequestProblem({
        code: 'INVALID_REQUEST',
        message: `days must be a whole number from 1 to ${MAX_DAYS}.`,
      });
    }
    // The ledger counts a day from midnight to midnight UTC. The days asked
    // for are today so far and the whole days before it.
    const since = (Math.floor(Date.now() / DAY_MS) - (days - 1)) * DAY_MS;

    const account = await accountOf(workspaceId);
    return c.json({
      days,
      since,
      lines: creditsByCompetitorAndDay(db, workspaceId, since),
      competitors: competitorCosts(db, workspaceId, account?.creditCosts),
      balance: account?.balance ?? null,
    } satisfies UsageResponse);
  });

  return routes;
}
