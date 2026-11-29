// Decides what became of the creatives that a complete read of the running
// list left out. A stop goes into a digest, so none is recorded on the word
// of a list alone: the list can leave a creative out and the creative still
// runs. Each missing creative is read by itself, and that read decides.
//
// Each decision is stored as it is made. A run that is interrupted here goes
// on with the creatives that are still `missing`, and pays for none twice.

import { and, asc, eq } from 'drizzle-orm';
import { writeTransaction } from '../db/client';
import { creative } from '../db/schema';
import { recordObservedStop } from './creatives';
import type { StageContext } from './refresh';

// Above this many missing creatives a few are read first. A page that took
// down a whole campaign would cost two credits for each creative otherwise.
const SAMPLED_ABOVE = 20;
const SAMPLE_SIZE = 3;

// A creative can run on in a country the competitor is not read for: the
// list never shows it again and its own read keeps saying that it runs. After
// this many runs it is recorded as stopped, so it is not paid for at every run.
const STILL_RUNNING_LIMIT = 3;

/**
 * Settles every `missing` creative of the competitor: it becomes stopped, with
 * a stop event dated now, or live again.
 *
 * - After a read that was not complete, nothing is settled.
 * - On a first load nothing is read: what the list left out is recorded as
 *   stopped, as part of the baseline.
 * - Otherwise each creative is read by itself. Stopped, or gone from the
 *   library, is a stop. Running is no stop, until the read has said so on
 *   three runs.
 * - With more than twenty missing, the three lowest library ids are read
 *   first. When all three stopped, the rest are recorded as stopped unread.
 */
export async function resolveMissingCreatives(context: StageContext): Promise<void> {
  const { db } = context.deps;
  if (!context.progress.liveReadComplete) return;

  const at = { now: context.now, baseline: context.baseline };
  const missing = db
    .select({
      id: creative.id,
      competitorId: creative.competitorId,
      workspaceId: creative.workspaceId,
      libraryId: creative.libraryId,
      stillRunningLookups: creative.stillRunningLookups,
    })
    .from(creative)
    .where(and(eq(creative.competitorId, context.competitor.id), eq(creative.state, 'missing')))
    .orderBy(asc(creative.libraryId))
    .all();
  type Missing = (typeof missing)[number];

  const recordStops = (stopped: Missing[]) =>
    writeTransaction(db, (tx) => {
      for (const one of stopped) recordObservedStop(tx, one, at);
    });

  if (context.baseline) {
    recordStops(missing);
    return;
  }

  /** Reads one creative, stores what the read says, and returns whether it stopped. */
  const settle = async (one: Missing): Promise<boolean> => {
    const found = await context.client.readCreative(one.libraryId, context.request);
    // Only a clear word that it stopped counts. A read that does not say is taken as running.
    const stopped = found === null || found.isActive === false;
    const lookups = one.stillRunningLookups + 1;
    if (stopped || lookups >= STILL_RUNNING_LIMIT) {
      recordStops([one]);
    } else {
      db.update(creative).set({ state: 'live', stillRunningLookups: lookups }).where(eq(creative.id, one.id)).run();
    }
    return stopped;
  };

  let unread = missing;
  if (missing.length > SAMPLED_ABOVE) {
    const sample = missing.slice(0, SAMPLE_SIZE);
    unread = missing.slice(SAMPLE_SIZE);
    let allStopped = true;
    for (const one of sample) {
      if (!(await settle(one))) allStopped = false;
    }
    if (allStopped) {
      recordStops(unread);
      return;
    }
  }
  for (const one of unread) await settle(one);
}
