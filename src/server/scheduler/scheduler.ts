// The scheduler runs inside the server. Once a minute it ticks, and a tick
// runs every task it was given: today the refreshes that are due and the look
// at the accounts of stopped workspaces.
//
// A competitor is run by one run at a time. A tick claims a competitor by
// setting a lease on it, and `runRefresh` frees the lease when the run is
// over. The lease is short and is renewed on every tick for the runs this
// server has going, so a first load of many hours keeps its claim, and a run
// that a restart interrupted is free to claim again a few minutes later.
//
// Two servers on one database are not supported. Each would have a queue of
// its own for the same key, and together they would pass the account's limits.

import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lte } from 'drizzle-orm';
import type { AppDeps } from '../app';
import { runActorOf } from '../auth/tokens';
import { type Database, writeTransaction } from '../db/client';
import { competitor, refreshRun, workspace } from '../db/schema';
import { type RefreshDeps, runRefresh } from '../tracker/refresh';
import type { RequestQueue } from '../vexqo/queue';
import type { Actor } from '../vexqo/types';
import { accountFailed, recheckStoppedAccounts } from './credit-state';

const TICK_MS = 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * How long a claim holds without being renewed. It has to outlast the gap
 * between two ticks by a wide margin, and it is the longest an interrupted
 * run waits before a tick takes it up again.
 */
export const LEASE_MS = 15 * 60 * 1000;

/** One kind of work a tick does. A part of the server that has work to do on a schedule makes one. */
export interface TickTask {
  /** Names the task in the log when it fails. */
  name: string;
  /**
   * Does what is due at `now`, in milliseconds since 1970. The promise ends
   * when everything the call started is over. It is called again a minute
   * later whether or not the call before has ended, so a task has to keep
   * its own work from running twice.
   */
  run(now: number): Promise<void>;
}

export interface Scheduler {
  /**
   * Runs every task once for the time `now`, side by side, and ends when all
   * of them have. A task that fails does not stop the others. The promise
   * then rejects with the failures.
   */
  tick(now: number): Promise<void>;
  /** Ticks once a minute by the system clock, until `stop` is called. */
  start(): void;
  /** Ends the ticking. Work that a tick has started goes on. */
  stop(): void;
}

/**
 * Makes a scheduler from its tasks. The server makes one, starts it once it
 * listens and stops it when the process ends. To give the scheduler more to
 * do, add a task to the list it is made with.
 */
export function createScheduler(tasks: TickTask[]): Scheduler {
  let timer: ReturnType<typeof setInterval> | undefined;

  async function tick(now: number): Promise<void> {
    const results = await Promise.allSettled(tasks.map((task) => task.run(now)));
    const failures = results.flatMap((result, index) =>
      result.status === 'rejected'
        ? [new Error(`The scheduler task "${tasks[index]?.name}" failed`, { cause: result.reason })]
        : [],
    );
    if (failures.length > 0) throw new AggregateError(failures, 'A tick of the scheduler did not finish all its tasks');
  }

  return {
    tick,
    start() {
      timer = setInterval(() => {
        // A tick that fails is over. The next one tries everything again.
        tick(Date.now()).catch((error: unknown) => console.error(error));
      }, TICK_MS);
    },
    stop() {
      clearInterval(timer);
      timer = undefined;
    },
  };
}

interface Claim {
  competitorId: string;
  workspaceId: string;
  /**
   * Who the run is recorded under: the schedule, or the agent token that
   * added the competitor when the run is the first load that token asked for.
   */
  actor: Actor;
}

/**
 * Notes that a competitor's time to run arrived while its last run was still
 * going. Each such time is noted once, however many ticks see it.
 */
function recordSkip(tx: Database, due: { id: string; refreshIntervalHours: number }, now: number): void {
  const going = tx
    .select({ startedAt: refreshRun.startedAt })
    .from(refreshRun)
    .where(and(eq(refreshRun.competitorId, due.id), eq(refreshRun.state, 'running')))
    .orderBy(desc(refreshRun.startedAt))
    .limit(1)
    .get();
  if (!going) return;

  // The next run of a competitor is due one interval after the last one started.
  const intervalMs = due.refreshIntervalHours * HOUR_MS;
  const timesMissed = Math.floor((now - going.startedAt) / intervalMs);
  if (timesMissed < 1) return;
  const missedAt = going.startedAt + timesMissed * intervalMs;

  const noted = tx
    .select({ id: refreshRun.id })
    .from(refreshRun)
    .where(
      and(eq(refreshRun.competitorId, due.id), eq(refreshRun.state, 'skipped'), gte(refreshRun.startedAt, missedAt)),
    )
    .limit(1)
    .get();
  if (noted) return;

  tx.insert(refreshRun)
    .values({
      competitorId: due.id,
      kind: 'refresh',
      state: 'skipped',
      startedAt: missedAt,
      finishedAt: now,
      actorKind: 'schedule',
    })
    .run();
}

/**
 * Claims the competitors a tick may run now, the ones that are due longest
 * first, and returns them. A competitor is left where it is when it is paused
 * or has no page, when its workspace is stopped or has no API key, when a run
 * holds it, or when the queue of its key has no room. A key runs as many
 * competitors side by side as its account may have requests in flight.
 *
 * On a hosted server that sells subscriptions, a workspace with no active
 * subscription has no queue, so its competitors are left where they are. And
 * while the server's own account fails, no competitor of any workspace is
 * claimed: every run would end on the same refusal.
 *
 * It all happens in one write transaction, so two ticks that fire together
 * cannot claim the same competitor.
 */
function claimDue(
  { db, vexqo, billing }: Pick<AppDeps, 'db' | 'vexqo' | 'billing'>,
  going: ReadonlySet<string>,
  now: number,
): Claim[] {
  const paused = billing !== undefined && billing.serverAccount.failure() !== null;
  const queues = new Map<string, RequestQueue | null>();
  const queueOf = (workspaceId: string): RequestQueue | null => {
    let queue = queues.get(workspaceId);
    if (queue === undefined) {
      queue = vexqo.queueFor(workspaceId);
      queues.set(workspaceId, queue);
    }
    return queue;
  };

  return writeTransaction(db, (tx) => {
    // First the leases of the runs that go on in this server. A run frees its
    // lease when it is over, so a lease that is gone is not put back.
    if (going.size > 0) {
      tx.update(competitor)
        .set({ leaseExpiresAt: now + LEASE_MS })
        .where(and(inArray(competitor.id, [...going]), isNotNull(competitor.leaseExpiresAt)))
        .run();
    }

    // Every run that goes on takes one place on the queue of its key, also
    // the run of a competitor that was paused in the meantime.
    const places = new Map<RequestQueue, number>();
    const held = tx
      .select({ workspaceId: competitor.workspaceId })
      .from(competitor)
      .where(gt(competitor.leaseExpiresAt, now))
      .all();
    for (const { workspaceId } of held) {
      const queue = queueOf(workspaceId);
      if (queue) places.set(queue, (places.get(queue) ?? 0) + 1);
    }

    const due = tx
      .select({
        id: competitor.id,
        workspaceId: competitor.workspaceId,
        leaseExpiresAt: competitor.leaseExpiresAt,
        refreshIntervalHours: competitor.refreshIntervalHours,
        creditState: workspace.creditState,
      })
      .from(competitor)
      .innerJoin(workspace, eq(workspace.id, competitor.workspaceId))
      .where(and(eq(competitor.state, 'active'), lte(competitor.nextRunAt, now)))
      .orderBy(asc(competitor.nextRunAt), asc(competitor.createdAt))
      .all();

    const claims: Claim[] = [];
    for (const one of due) {
      if (paused || one.creditState !== 'ok') continue;
      if (one.leaseExpiresAt !== null && one.leaseExpiresAt > now) {
        recordSkip(tx, one, now);
        continue;
      }
      const queue = queueOf(one.workspaceId);
      if (!queue) continue;
      const taken = places.get(queue) ?? 0;
      if (taken >= queue.limits().maxConcurrency) continue;

      places.set(queue, taken + 1);
      tx.update(competitor)
        .set({ leaseExpiresAt: now + LEASE_MS })
        .where(eq(competitor.id, one.id))
        .run();
      claims.push({ competitorId: one.id, workspaceId: one.workspaceId, actor: runActorOf(tx, one.id) });
    }
    return claims;
  });
}

/**
 * The task that runs the refreshes that are due. A run that ends on a refused
 * key or on too few credits stops the scheduled runs of its workspace.
 */
export function refreshTask(deps: RefreshDeps & Pick<AppDeps, 'billing'>): TickTask {
  // The competitors whose runs this server has going. A lease that a run of
  // an earlier process left behind is not in here, so it runs out.
  const going = new Set<string>();

  async function run(claim: Claim, now: number): Promise<void> {
    going.add(claim.competitorId);
    try {
      const outcome = await runRefresh(deps, claim.competitorId, now, claim.actor);
      if (outcome.state === 'failed' && (outcome.kind === 'key_refused' || outcome.kind === 'out_of_credits')) {
        accountFailed(deps.db, claim.workspaceId, { kind: outcome.kind, creditsNeeded: outcome.creditsNeeded }, now);
      }
    } finally {
      going.delete(claim.competitorId);
    }
  }

  return {
    name: 'refreshes',
    async run(now) {
      const claims = claimDue(deps, going, now);
      // Each run is waited for, so one that throws does not leave the others unwatched.
      const runs = await Promise.allSettled(claims.map((claim) => run(claim, now)));
      for (const result of runs) {
        if (result.status === 'rejected') throw result.reason;
      }
    },
  };
}

/**
 * The task that looks at the accounts of stopped workspaces. A workspace it
 * finds able to pay again has its due competitors claimed by the next tick.
 */
export function accountCheckTask(deps: Pick<AppDeps, 'db' | 'vexqo' | 'billing'>): TickTask {
  return { name: 'account checks', run: (now) => recheckStoppedAccounts(deps, now) };
}
