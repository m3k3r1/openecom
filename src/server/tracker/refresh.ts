// One refresh of one competitor. `runRefresh` is the only way a run starts:
// the scheduler calls it for a competitor that is due.
//
// A run goes through its stages in order and notes each finished stage on its
// `refresh_run` row. A run that was interrupted is found by that row the next
// time, and goes on after the last stage it finished, so a list that was read
// and paid for is not read again. Every stage is safe to repeat all the same.

import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { HOUR_MS } from '../../shared/time';
import type { AppDeps } from '../app';
import { type Database, writeTransaction } from '../db/client';
import { competitor, refreshRun, usageEntry } from '../db/schema';
import type { VexqoClient } from '../vexqo/client';
import { KeyRefusedError, OutOfCreditsError, VexqoError, type VexqoErrorKind } from '../vexqo/errors';
import type { Actor, CreativeList, RequestContext } from '../vexqo/types';
import { reclassifyLinks, storeLiveRead, storeStoppedRead } from './creatives';
import { storePendingMedia } from './media';
import { checkProducts } from './products';
import { resolveMissingCreatives } from './stops';

export type RefreshDeps = Pick<AppDeps, 'env' | 'db' | 'vexqo' | 'media'>;

type CompetitorRow = typeof competitor.$inferSelect;
type RunRow = typeof refreshRun.$inferSelect;

/** Why a run failed: one of the ways a request to the data source fails, or no API key at all. */
export type RefreshFailureKind = VexqoErrorKind | 'key_missing';

/**
 * How a run ended.
 * - `complete`: every stage ran and every list was read to its end.
 * - `partial`: every stage ran, but a list was not read to its end, so no
 *   stop was recorded.
 * - `failed`: the run stopped at a request the data source turned down or
 *   could not answer, or at another error. What it stored up to there is kept.
 */
export type RefreshOutcome =
  | { state: 'complete' | 'partial'; runId: string }
  | {
      state: 'failed';
      runId: string;
      kind: RefreshFailureKind;
      /** What the data source said, when it said anything. */
      detail: string | null;
      /** With `out_of_credits`: the most credits the refused request could cost, when the answer said. */
      creditsNeeded: number | null;
    };

/**
 * What the stages of one run tell each other, kept on the run's row so that a
 * run that goes on after an interruption knows it too. A stage may add a key
 * of its own.
 */
export interface RunProgress {
  /** True once a list of this run was not read to its end. The run then ends as partial. */
  partial?: boolean;
  /** Whether the list of running creatives was read to its end. Only then can it show that one is gone. */
  liveReadComplete?: boolean;
  [key: string]: unknown;
}

/** What a stage works with. */
export interface StageContext {
  deps: RefreshDeps;
  client: VexqoClient;
  /** Pass it to every call made with `client`, so the request is recorded under the competitor and the actor. */
  request: RequestContext;
  /** The competitor as it was when this call of the run began. */
  competitor: CompetitorRow & { pageId: string };
  /** True for the first load of the competitor. Every event such a run writes is marked baseline. */
  baseline: boolean;
  /** The time of this call of the run. */
  now: number;
  /**
   * The time of the first call of the run. It is earlier than `now` when this
   * call goes on with a run that was interrupted. A stage that stores each
   * small step with its time tells by it what the run has done already.
   */
  runStartedAt: number;
  progress: RunProgress;
}

/** A stage's last writes. The run makes them in one transaction with the note that the stage is finished. */
export type StageWrite = (tx: Database) => void;

/**
 * One step of a run. A stage that reads a list hands back the writes that
 * store it, so an interruption cannot fall between the storing and the note
 * that the list was read. A stage that works through many small steps stores
 * each as it goes and hands back nothing. Throwing ends the run as failed.
 */
export interface RefreshStage {
  /** Stored on the run's row. Changing it makes an interrupted run repeat the stage. */
  name: string;
  run(context: StageContext): Promise<StageWrite | void>;
}

/**
 * A list that ended early because the key was refused or the credits ran
 * out. No later request of the run can succeed then, so the run ends there.
 */
function accountErrorOf(read: CreativeList): VexqoError | null {
  const error = read.pagingError;
  return error instanceof KeyRefusedError || error instanceof OutOfCreditsError ? error : null;
}

/**
 * Hands back the writes that store a list. When the list ended on an account
 * error, it stores what was read at once and ends the run with that error.
 */
function storing(context: StageContext, read: CreativeList, store: StageWrite): StageWrite {
  if (!read.complete) context.progress.partial = true;
  const accountError = accountErrorOf(read);
  if (accountError) {
    writeTransaction(context.deps.db, store);
    throw accountError;
  }
  return store;
}

const liveCreatives: RefreshStage = {
  name: 'live_creatives',
  async run(context) {
    const { competitor: tracked, now, baseline } = context;
    // This is the one read of a run that names the page and starts at the top
    // of its list, so it also asks what the library says about the page.
    const read = await context.client.readPageCreatives(
      { pageId: tracked.pageId, state: 'live', country: tracked.country, includePageDetails: true },
      context.request,
    );
    context.progress.liveReadComplete = read.complete;
    return storing(context, read, (tx) => storeLiveRead(tx, tracked, read, { now, baseline }));
  },
};

const stops: RefreshStage = {
  name: 'stops',
  run: (context) => resolveMissingCreatives(context),
};

const stoppedCreatives: RefreshStage = {
  name: 'stopped_creatives',
  async run(context) {
    const { competitor: tracked, now } = context;
    // The creatives that stopped before the app started to watch are history,
    // and history is loaded once, with the first load.
    if (!context.baseline || !tracked.loadStoppedCreatives) return;
    const read = await context.client.readPageCreatives(
      { pageId: tracked.pageId, state: 'stopped', country: tracked.country },
      context.request,
    );
    return storing(context, read, (tx) => storeStoppedRead(tx, tracked, read, now));
  },
};

// After the stops are settled and the history is loaded, so that only the
// creatives that run decide which products are read.
const products: RefreshStage = {
  name: 'products',
  run: (context) => checkProducts(context),
};

const media: RefreshStage = {
  name: 'media',
  run: (context) => storePendingMedia(context.deps, context.competitor.id),
};

/** The stages of a run, in the order they run. A new stage is one more entry. */
const STAGES: RefreshStage[] = [liveCreatives, stops, stoppedCreatives, products, media];

/** The run to go on with: the one an interruption left unfinished, or a new one. */
function unfinishedOrNewRun(db: Database, tracked: CompetitorRow, now: number, actor: Actor): RunRow {
  const unfinished = db
    .select()
    .from(refreshRun)
    .where(and(eq(refreshRun.competitorId, tracked.id), eq(refreshRun.state, 'running')))
    .orderBy(desc(refreshRun.startedAt))
    .get();
  if (unfinished) return unfinished;

  return db
    .insert(refreshRun)
    .values({
      competitorId: tracked.id,
      kind: tracked.firstLoadDone ? 'refresh' : 'first_load',
      state: 'running',
      stageProgress: {},
      startedAt: now,
      actorKind: actor.kind,
      agentTokenId: actor.kind === 'token' ? actor.tokenId : null,
    })
    .returning()
    .get();
}

type Failure = Omit<Extract<RefreshOutcome, { state: 'failed' }>, 'state' | 'runId'>;

function failureOf(error: VexqoError): Failure {
  return {
    kind: error.kind,
    detail: error.detail ?? error.message,
    creditsNeeded: error instanceof OutOfCreditsError ? error.needed : null,
  };
}

/**
 * Runs one refresh of a competitor at the time `now`, or goes on with the run
 * that an interruption left unfinished, and returns how it ended. The
 * requests it makes are recorded under `actor`.
 *
 * It reads the competitor by its id alone. A caller that got the id from a
 * user has to check first that the competitor belongs to that user's workspace.
 *
 * When the run is over, it sets what the scheduler goes by: the next run is
 * due one interval after this run started, the count of missed runs is zero
 * after a complete run and one higher after any other, and the lease is free.
 * A first load is done once its stages ran through.
 *
 * Whatever goes wrong while the run is going on comes back as a failed
 * outcome, with the run closed in the same way. A failure that is no answer
 * of the data source, such as a network that is down, has the kind
 * `unexpected` and is logged. It throws only for a competitor it cannot run
 * at all: one that does not exist, or one with no page.
 */
export async function runRefresh(
  deps: RefreshDeps,
  competitorId: string,
  now: number,
  actor: Actor,
): Promise<RefreshOutcome> {
  const { db } = deps;
  const tracked = db.select().from(competitor).where(eq(competitor.id, competitorId)).get();
  if (!tracked) throw new Error(`No competitor has the id ${competitorId}`);
  const { pageId } = tracked;
  if (pageId === null) throw new Error(`The competitor ${competitorId} has no page, so there is nothing to read`);

  const run = unfinishedOrNewRun(db, tracked, now, actor);
  const baseline = run.kind === 'first_load';
  const progress: RunProgress = { ...run.stageProgress };

  let failure: Failure | null = null;
  let stagesRan = false;
  try {
    // Before any stage, so the products stage of this run works on links of
    // the kind they have now. A link stored under an older rule, or before
    // the store address changed, is put right here with no request.
    writeTransaction(db, (tx) => reclassifyLinks(tx, tracked));

    const request: RequestContext = { workspaceId: tracked.workspaceId, competitorId, actor };
    const provided = deps.vexqo.clientFor(request);
    if (!provided.ok) {
      failure = { kind: 'key_missing', detail: null, creditsNeeded: null };
    } else {
      const context: StageContext = {
        deps,
        client: provided.client,
        request,
        competitor: { ...tracked, pageId },
        baseline,
        now,
        runStartedAt: run.startedAt,
        progress,
      };
      const finished = STAGES.findIndex((stage) => stage.name === run.stage);
      for (const stage of STAGES.slice(finished + 1)) {
        const write = await stage.run(context);
        writeTransaction(db, (tx) => {
          write?.(tx);
          tx.update(refreshRun)
            .set({ stage: stage.name, stageProgress: progress })
            .where(eq(refreshRun.id, run.id))
            .run();
        });
      }
      stagesRan = true;
    }
  } catch (error) {
    if (error instanceof VexqoError) {
      failure = failureOf(error);
    } else {
      // Not an answer of the data source: the network is down, or the code has
      // a fault. The run row keeps the message only, so the error is logged whole.
      console.error(`The refresh of competitor ${competitorId} ended on an error.`, error);
      failure = {
        kind: 'unexpected',
        detail: error instanceof Error ? error.message : String(error),
        creditsNeeded: null,
      };
    }
  }

  const state = failure ? 'failed' : progress.partial ? 'partial' : 'complete';
  writeTransaction(db, (tx) => {
    // The ledger has a row for every request the run made for the competitor.
    const spent = tx
      .select({ credits: sql<number>`coalesce(sum(${usageEntry.credits}), 0)` })
      .from(usageEntry)
      .where(and(eq(usageEntry.competitorId, competitorId), gte(usageEntry.createdAt, run.startedAt)))
      .get();
    tx.update(refreshRun)
      .set({
        state,
        stageProgress: progress,
        finishedAt: now,
        errorKind: failure?.kind ?? null,
        errorDetail: failure?.detail ?? null,
        creditsUsed: spent?.credits ?? 0,
      })
      .where(eq(refreshRun.id, run.id))
      .run();

    const current = tx.select().from(competitor).where(eq(competitor.id, competitorId)).get();
    // The competitor was removed while the run went on.
    if (!current) return;
    // A change of country while the run went on asks for a first load of the
    // new country, due at once. This run read the old country, so it must not
    // mark that load as done or put it off by an interval.
    const sameCountry = current.country === tracked.country;
    tx.update(competitor)
      .set({
        leaseExpiresAt: null,
        missedRuns: state === 'complete' ? 0 : current.missedRuns + 1,
        lastSuccessAt: state === 'complete' ? now : current.lastSuccessAt,
        ...(sameCountry
          ? {
              nextRunAt: run.startedAt + current.refreshIntervalHours * HOUR_MS,
              // A first load is done once the live list was read to its end.
              // Had a cut-short read counted, the creatives it missed would
              // arrive on the next run as new starts and go out in a digest.
              firstLoadDone:
                current.firstLoadDone || (baseline && stagesRan && progress.liveReadComplete === true),
            }
          : {}),
      })
      .where(eq(competitor.id, competitorId))
      .run();
  });

  if (failure) return { state: 'failed', runId: run.id, ...failure };
  return { state: progress.partial ? 'partial' : 'complete', runId: run.id };
}
