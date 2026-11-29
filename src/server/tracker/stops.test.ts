// The rules that decide when a creative counts as stopped. A digest tells a
// user that a competitor stopped a creative, so a stop must never be recorded
// on a guess: only a complete read that misses the creative, and a look at
// the creative itself, make one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rawCreative, rawCreatives } from '../../../test/fake-vexqo';
import { idOf, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import { updateCompetitor } from './competitors';

let tracker: TrackerTest;
let competitorId: string;

// Three creatives the page runs when the test starts. Each test loads them
// first, so every later change is seen by a run that is no first load.
const [FIRST, SECOND, THIRD] = ['880000000001', '880000000002', '880000000003'] as const;

/** The creatives the page runs, by library id. */
function setLive(ids: readonly string[]): void {
  tracker.fake.setPage(NORTH_PEAK, { live: ids.map((id) => rawCreative({ ...northPeak, id })) });
}

/** Makes the read of one creative say that it runs, although the page's list leaves it out. */
function stillRuns(id: string): void {
  tracker.fake.setCreative(rawCreative({ ...northPeak, id, active: true }));
}

/** Makes the read of one creative say that it stopped. */
function hasStopped(id: string): void {
  tracker.fake.setCreative(rawCreative({ ...northPeak, id, active: false }));
}

function stops() {
  return tracker.events(competitorId).filter((event) => event.type === 'creative_stopped');
}

function stateOf(id: string): string | undefined {
  return tracker.creatives(competitorId).get(id)?.state;
}

function lookedUp(): string[] {
  return tracker.lookups().map((request) => request.path.split('/').at(-1) ?? '');
}

beforeEach(async () => {
  tracker = await startTracker();
  competitorId = tracker.follow({ loadStoppedCreatives: false });
  setLive([FIRST, SECOND, THIRD]);
  await tracker.refresh(competitorId);
});

afterEach(() => {
  tracker.cleanup();
});

describe('a creative that a complete read misses', () => {
  it('is recorded as stopped today when its own read says so, and its stored file is still served', async () => {
    const [image] = tracker.mediaOf(competitorId, SECOND);
    setLive([FIRST, THIRD]);
    hasStopped(SECOND);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(lookedUp()).toEqual([SECOND]);
    expect(stops()).toEqual([
      {
        type: 'creative_stopped',
        libraryId: SECOND,
        isBaseline: false,
        isRestart: false,
        happenedAt: tracker.ranAt,
        observedAt: tracker.ranAt,
      },
    ]);
    expect(tracker.creatives(competitorId).get(SECOND)).toMatchObject({
      state: 'stopped',
      stoppedAt: tracker.ranAt,
      stoppedSource: 'observed',
    });

    const served = await tracker.send('GET', `/api/media/${image?.mediaHash}`);
    expect(served.status).toBe(200);
    expect(new Uint8Array(await served.arrayBuffer())).toEqual(tracker.mediaHost.defaultFile(String(image?.sourceUrl)));
  });

  it('gets no event and stays live when its own read says it still runs', async () => {
    setLive([FIRST, THIRD]);
    stillRuns(SECOND);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(lookedUp()).toEqual([SECOND]);
    expect(stops()).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');
  });

  it('gets no event and stays live when its own read does not say whether it runs', async () => {
    setLive([FIRST, THIRD]);
    const unclear = rawCreative({ ...northPeak, id: SECOND });
    delete unclear.is_active;
    tracker.fake.setCreative(unclear);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp()).toEqual([SECOND]);
    expect(stops()).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');
  });

  it('is recorded as stopped when the library no longer has it', async () => {
    setLive([FIRST, THIRD]);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp()).toEqual([SECOND]);
    expect(stops().map((event) => event.libraryId)).toEqual([SECOND]);
    expect(stateOf(SECOND)).toBe('stopped');
  });

  it('is looked up once, and never again after its stop is recorded', async () => {
    setLive([FIRST, THIRD]);
    await tracker.refreshNextDay(competitorId);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp()).toEqual([SECOND]);
    expect(stops()).toHaveLength(1);
  });
});

describe('a read that is not complete', () => {
  it('records the new creatives and no stop, makes no lookup, and marks the run partial', async () => {
    const added = '880000000009';
    // The second creative is gone from the list, but the read is cut short, so
    // the list cannot show that it is gone.
    setLive([FIRST, added, THIRD]);
    tracker.fake.refuseNextPage(2);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('partial');
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ kind: 'refresh', state: 'partial' });
    expect(tracker.lookups()).toEqual([]);
    expect(stops()).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');
    expect(
      tracker
        .events(competitorId)
        .filter((event) => !event.isBaseline)
        .map((event) => [event.type, event.libraryId]),
    ).toEqual([['creative_started', added]]);
  });
});

describe('a creative that a run left unsettled because its own read failed', () => {
  beforeEach(async () => {
    setLive([FIRST, THIRD]);
    tracker.fake.failNext('source_failed', { on: 'creative' });
    const failed = await tracker.refreshNextDay(competitorId);
    expect(failed).toMatchObject({ state: 'failed', kind: 'source_failure' });
    expect(stops()).toEqual([]);
  });

  it('is not settled by a run whose read is not complete', async () => {
    tracker.fake.refuseNextPage(1);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('partial');
    expect(lookedUp()).toEqual([SECOND]);
    expect(stops()).toEqual([]);
  });

  it('is settled by the next run whose read is complete', async () => {
    await tracker.refreshNextDay(competitorId);

    expect(lookedUp()).toEqual([SECOND, SECOND]);
    expect(stops().map((event) => [event.libraryId, event.happenedAt])).toEqual([[SECOND, tracker.ranAt]]);
  });

  it('is live again, with no event, when the next read of the list shows it', async () => {
    setLive([FIRST, SECOND, THIRD]);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp()).toEqual([SECOND]);
    expect(tracker.events(competitorId).filter((event) => !event.isBaseline)).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');
  });
});

describe('more than twenty creatives missing from one read', () => {
  const many = rawCreatives(30, { ...northPeak, firstId: 881000000001 });
  const manyIds = many.map(idOf);

  beforeEach(async () => {
    tracker.fake.setPage(NORTH_PEAK, { live: [...tracker.fake.page(NORTH_PEAK).live, ...many] });
    await tracker.refreshNextDay(competitorId);
    setLive([FIRST, SECOND, THIRD]);
  });

  it('cause three lookups, and all are recorded as stopped when those three stopped', async () => {
    await tracker.refreshNextDay(competitorId);

    expect(tracker.lookups()).toHaveLength(3);
    expect(
      stops()
        .map((event) => event.libraryId)
        .sort(),
    ).toEqual(manyIds);
    expect(stops().every((event) => event.happenedAt === tracker.ranAt && !event.isBaseline)).toBe(true);
    expect(manyIds.map(stateOf)).toEqual(manyIds.map(() => 'stopped'));
  });

  it('cause a lookup for each one when one of the first three still runs', async () => {
    // The three that are looked up first are the three lowest library ids.
    const running = manyIds[0] as string;
    stillRuns(running);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp().sort()).toEqual(manyIds);
    expect(
      stops()
        .map((event) => event.libraryId)
        .sort(),
    ).toEqual(manyIds.slice(1));
    expect(stateOf(running)).toBe('live');
  });

  it('cause a lookup for each one when there are exactly twenty', async () => {
    setLive([FIRST, SECOND, THIRD, ...manyIds.slice(20)]);

    await tracker.refreshNextDay(competitorId);

    expect(lookedUp().sort()).toEqual(manyIds.slice(0, 20));
  });
});

describe('a creative whose own read keeps saying it runs while complete reads miss it', () => {
  beforeEach(() => {
    setLive([FIRST, THIRD]);
    stillRuns(SECOND);
  });

  it('is recorded as stopped on the third run in a row, and looked up no more', async () => {
    await tracker.refreshNextDay(competitorId);
    await tracker.refreshNextDay(competitorId);
    expect(stops()).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');

    await tracker.refreshNextDay(competitorId);

    expect(stops().map((event) => [event.libraryId, event.happenedAt])).toEqual([[SECOND, tracker.ranAt]]);
    expect(stateOf(SECOND)).toBe('stopped');

    await tracker.refreshNextDay(competitorId);
    expect(lookedUp()).toEqual([SECOND, SECOND, SECOND]);
  });

  it('starts the count again once a read of the list shows it', async () => {
    await tracker.refreshNextDay(competitorId);
    await tracker.refreshNextDay(competitorId);
    setLive([FIRST, SECOND, THIRD]);
    await tracker.refreshNextDay(competitorId);
    setLive([FIRST, THIRD]);

    await tracker.refreshNextDay(competitorId);
    await tracker.refreshNextDay(competitorId);

    expect(stops()).toEqual([]);
    expect(stateOf(SECOND)).toBe('live');
  });
});

describe('a stopped creative that a read of the list shows again', () => {
  it('gets a new start event marked as a restart, and is live again', async () => {
    setLive([FIRST, THIRD]);
    await tracker.refreshNextDay(competitorId);
    expect(stateOf(SECOND)).toBe('stopped');
    setLive([FIRST, SECOND, THIRD]);

    await tracker.refreshNextDay(competitorId);

    const starts = tracker
      .events(competitorId)
      .filter((event) => event.type === 'creative_started' && event.libraryId === SECOND);
    expect(starts).toHaveLength(2);
    expect(starts.at(-1)).toEqual({
      type: 'creative_started',
      libraryId: SECOND,
      isBaseline: false,
      isRestart: true,
      happenedAt: tracker.ranAt,
      observedAt: tracker.ranAt,
    });
    expect(tracker.creatives(competitorId).get(SECOND)).toMatchObject({
      state: 'live',
      stoppedAt: null,
      stoppedSource: null,
    });
  });
});

describe('the first run after a change of country', () => {
  it('is a baseline: it makes no lookup, and marks what the new list leaves out as stopped', async () => {
    const elsewhere = '880000000044';
    const changedAt = tracker.clock.now();
    updateCompetitor(tracker.deps.db, tracker.user.workspaceId, competitorId, { country: 'DE' }, changedAt);
    expect(tracker.competitor(competitorId)).toMatchObject({ firstLoadDone: false, nextRunAt: changedAt });
    setLive([FIRST, elsewhere]);
    stillRuns(SECOND);
    stillRuns(THIRD);

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(tracker.listReads('live').at(-1)?.query).toMatchObject({ country: 'DE' });
    expect(tracker.lookups()).toEqual([]);
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ kind: 'first_load', state: 'complete' });
    expect(
      tracker
        .events(competitorId)
        .filter((event) => event.observedAt === tracker.ranAt)
        .map((event) => [event.type, event.libraryId, event.isBaseline]),
    ).toEqual([
      ['creative_stopped', SECOND, true],
      ['creative_stopped', THIRD, true],
      ['creative_started', elsewhere, true],
    ]);
    expect(tracker.competitor(competitorId).firstLoadDone).toBe(true);
  });
});
