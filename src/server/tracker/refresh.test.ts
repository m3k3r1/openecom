import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_PAGE_ID, type FakeVexqo, rawCreative, rawCreatives } from '../../../test/fake-vexqo';
import { DAY_MS, HOUR_MS, idOf, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import { competitor, creative, creativeLink, usageEntry, workspace } from '../db/schema';
import { updateCompetitor } from './competitors';
import { runRefresh } from './refresh';

let tracker: TrackerTest;

beforeEach(async () => {
  tracker = await startTracker();
});

afterEach(() => {
  tracker.cleanup();
});

/** The library's times are in seconds, and the app keeps milliseconds. */
const ms = (seconds: number) => seconds * 1000;

describe('the first load of a competitor', () => {
  it('stores the creatives and writes baseline start events only, dated by the library', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, {
      live: [
        rawCreative({
          ...northPeak,
          id: '880000000001',
          start: 1790000000,
          text: 'Built for the ridge',
          title: 'Pack',
        }),
        rawCreative({ ...northPeak, id: '880000000002', start: 1791000000 }),
      ],
    });

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toEqual({ state: 'complete', runId: tracker.runs(competitorId)[0]?.id });
    const stored = tracker.creatives(competitorId);
    expect([...stored.keys()].sort()).toEqual(['880000000001', '880000000002']);
    expect(stored.get('880000000001')).toMatchObject({
      workspaceId: tracker.user.workspaceId,
      state: 'live',
      startedAt: ms(1790000000),
      stoppedAt: null,
      firstSeenAt: tracker.ranAt,
      lastSeenAt: tracker.ranAt,
      text: 'Built for the ridge',
      title: 'Pack',
      callToAction: 'Shop now',
      platforms: ['FACEBOOK', 'INSTAGRAM'],
      isBaseline: true,
    });
    expect(tracker.events(competitorId)).toEqual([
      {
        type: 'creative_started',
        libraryId: '880000000001',
        isBaseline: true,
        isRestart: false,
        happenedAt: ms(1790000000),
        observedAt: tracker.ranAt,
      },
      {
        type: 'creative_started',
        libraryId: '880000000002',
        isBaseline: true,
        isRestart: false,
        happenedAt: ms(1791000000),
        observedAt: tracker.ranAt,
      },
    ]);
    expect(tracker.lookups()).toEqual([]);
    expect(tracker.competitor(competitorId).firstLoadDone).toBe(true);
    expect(tracker.runs(competitorId)).toMatchObject([
      { kind: 'first_load', state: 'complete', actorKind: 'schedule', finishedAt: tracker.ranAt },
    ]);
  });

  it('reads the list for the country of the competitor', async () => {
    const competitorId = tracker.follow({ country: 'GB', loadStoppedCreatives: false });

    await tracker.refresh(competitorId);

    expect(tracker.listReads('live').map((request) => request.query)).toMatchObject([
      { page_id: NORTH_PEAK, country: 'GB' },
    ]);
  });

  it('stores the stopped creatives as stopped with the dates of the library, as baseline', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID, store: 'fixture-trail.example' });

    const outcome = await tracker.refresh(competitorId);

    expect(outcome.state).toBe('complete');
    const stored = tracker.creatives(competitorId);
    expect(stored.size).toBe(7);
    expect(stored.get('900800700501')).toMatchObject({
      state: 'stopped',
      startedAt: ms(1780297200),
      stoppedAt: ms(1786777200),
      stoppedSource: 'library',
      isBaseline: true,
    });
    expect(stored.get('900800700502')).toMatchObject({ state: 'stopped', stoppedAt: ms(1793343600) });

    const events = tracker.events(competitorId);
    expect(events.every((event) => event.isBaseline)).toBe(true);
    expect(
      events
        .filter((event) => event.libraryId === '900800700501')
        .map((event) => [event.type, event.happenedAt]),
    ).toEqual([
      ['creative_started', ms(1780297200)],
      ['creative_stopped', ms(1786777200)],
    ]);
    expect(events.filter((event) => event.type === 'creative_stopped')).toHaveLength(2);
    // Storing a stopped creative asks nothing about it or its products.
    expect(tracker.fake.requests.map((request) => request.route)).toEqual(['list', 'list']);
  });

  it('reads the stopped creatives on the first load only', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID });
    await tracker.refresh(competitorId);

    await tracker.refreshNextDay(competitorId);

    expect(tracker.listReads('stopped')).toHaveLength(1);
    expect(tracker.listReads('live')).toHaveLength(2);
  });

  it('writes nothing twice when a later first load reads the same stopped creatives again', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID });
    await tracker.refresh(competitorId);
    const before = tracker.events(competitorId);
    updateCompetitor(tracker.deps.db, tracker.user.workspaceId, competitorId, { country: 'DE' }, tracker.clock.now());

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(tracker.listReads('stopped')).toHaveLength(2);
    expect(tracker.creatives(competitorId).size).toBe(7);
    expect(tracker.events(competitorId)).toEqual(before);
  });

  it('leaves the stopped creatives out for a competitor that asked for that', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID, loadStoppedCreatives: false });

    await tracker.refresh(competitorId);

    expect(tracker.listReads('stopped')).toEqual([]);
    expect(tracker.creatives(competitorId).size).toBe(5);
  });

  it('stores one link for each distinct destination of a creative, with its kind', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID, store: 'fixture-trail.example' });

    await tracker.refresh(competitorId);

    const carousel = tracker.creatives(competitorId).get('900800700603');
    const links = tracker.deps.db
      .select({
        position: creativeLink.position,
        destinationUrl: creativeLink.destinationUrl,
        kind: creativeLink.kind,
        productId: creativeLink.productId,
      })
      .from(creativeLink)
      .where(eq(creativeLink.creativeId, String(carousel?.id)))
      .orderBy(creativeLink.position)
      .all();
    expect(links).toEqual([
      {
        position: 0,
        destinationUrl: 'https://fixture-trail.example/collections/autumn-kit',
        kind: 'not_product',
        productId: null,
      },
      {
        position: 1,
        destinationUrl: 'https://fixture-trail.example/products/ridge-daypack',
        kind: 'product',
        productId: null,
      },
      {
        position: 2,
        destinationUrl: 'https://fixture-trail.example/products/summit-bottle',
        kind: 'product',
        productId: null,
      },
      {
        position: 3,
        destinationUrl: 'https://fixture-trail.example/products/trail-cap',
        kind: 'product',
        productId: null,
      },
    ]);
  });

  it('gives ten creatives that link to one product with different tracking the same stored address', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, {
      live: Array.from({ length: 10 }, (_, index) =>
        rawCreative({
          ...northPeak,
          id: String(880000000001 + index),
          linkUrl: `https://north-peak.example/products/pack?utm_content=creative-${index}&fbclid=click-${index}`,
        }),
      ),
    });

    await tracker.refresh(competitorId);

    const links = tracker.deps.db
      .select({ destinationUrl: creativeLink.destinationUrl, kind: creativeLink.kind })
      .from(creativeLink)
      .innerJoin(creative, eq(creative.id, creativeLink.creativeId))
      .where(eq(creative.competitorId, competitorId))
      .all();
    expect(links).toHaveLength(10);
    expect(new Set(links.map((link) => `${link.kind} ${link.destinationUrl}`))).toEqual(
      new Set(['product https://north-peak.example/products/pack']),
    );
  });

  it('takes the name and the profile address of the page from what it read', async () => {
    const competitorId = tracker.follow({ pageName: 'An old name', loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(2, { ...northPeak, pageName: 'North Peak Outdoor' }) });

    await tracker.refresh(competitorId);

    expect(tracker.competitor(competitorId)).toMatchObject({
      pageName: 'North Peak Outdoor',
      pageProfileUrl: `https://www.facebook.com/page-${NORTH_PEAK}-example/`,
    });
  });

  it('keeps the profile address it has when the one it read is no web address', async () => {
    const competitorId = tracker.follow({
      pageProfileUrl: 'https://www.facebook.com/north-peak/',
      loadStoppedCreatives: false,
    });
    const record = rawCreative({ ...northPeak, id: '880000000001' });
    (record.snapshot as Record<string, unknown>).page_profile_uri = 'javascript:alert(1)';
    tracker.fake.setPage(NORTH_PEAK, { live: [record] });

    await tracker.refresh(competitorId);

    expect(tracker.competitor(competitorId).pageProfileUrl).toBe('https://www.facebook.com/north-peak/');
  });
});

describe('a run after the first load', () => {
  let competitorId: string;
  const first = rawCreatives(3, northPeak);

  beforeEach(async () => {
    competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, { live: [...first] });
    await tracker.refresh(competitorId);
  });

  it('writes one start event that is no baseline for one new creative', async () => {
    const added = rawCreative({ ...northPeak, id: '880000000777', start: 1794350000 });
    tracker.fake.setPage(NORTH_PEAK, { live: [added, ...first] });

    const outcome = await tracker.refreshNextDay(competitorId);

    expect(outcome.state).toBe('complete');
    expect(tracker.events(competitorId).filter((event) => !event.isBaseline)).toEqual([
      {
        type: 'creative_started',
        libraryId: '880000000777',
        isBaseline: false,
        isRestart: false,
        happenedAt: ms(1794350000),
        observedAt: tracker.ranAt,
      },
    ]);
    expect(tracker.events(competitorId)).toHaveLength(4);
    expect(tracker.creatives(competitorId).get('880000000777')).toMatchObject({ state: 'live', isBaseline: false });
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ kind: 'refresh', state: 'complete' });
  });

  it('writes nothing when nothing changed, and notes when it last saw each creative', async () => {
    await tracker.refreshNextDay(competitorId);

    expect(tracker.events(competitorId)).toHaveLength(3);
    expect(tracker.lookups()).toEqual([]);
    expect([...tracker.creatives(competitorId).values()].map((row) => row.lastSeenAt)).toEqual([
      tracker.ranAt,
      tracker.ranAt,
      tracker.ranAt,
    ]);
  });
});

describe('what a run leaves on the competitor and on its run', () => {
  it('sets the last success, the next run and no missed run after a complete run, and frees the lease', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.deps.db
      .update(competitor)
      .set({ leaseExpiresAt: tracker.clock.now() + HOUR_MS, missedRuns: 2, refreshIntervalHours: 12 })
      .where(eq(competitor.id, competitorId))
      .run();

    await tracker.refresh(competitorId);

    expect(tracker.competitor(competitorId)).toMatchObject({
      lastSuccessAt: tracker.ranAt,
      nextRunAt: tracker.ranAt + 12 * HOUR_MS,
      missedRuns: 0,
      leaseExpiresAt: null,
    });
  });

  it('counts a partial run as missed and keeps the last success, and a complete run ends the count', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(3, northPeak) });
    await tracker.refresh(competitorId);
    const firstSuccess = tracker.ranAt;

    tracker.fake.refuseNextPage(1);
    const partial = await tracker.refreshNextDay(competitorId);

    expect(partial.state).toBe('partial');
    expect(tracker.competitor(competitorId)).toMatchObject({
      lastSuccessAt: firstSuccess,
      missedRuns: 1,
      nextRunAt: tracker.ranAt + DAY_MS,
      leaseExpiresAt: null,
    });

    await tracker.refreshNextDay(competitorId);

    expect(tracker.competitor(competitorId)).toMatchObject({ lastSuccessAt: tracker.ranAt, missedRuns: 0 });
  });

  it('keeps a first load that read only part of the live list as a first load, so the rest arrives as baseline', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(3, northPeak) });
    tracker.fake.refuseNextPage(1);

    const first = await tracker.refresh(competitorId);

    expect(first.state).toBe('partial');
    expect(tracker.competitor(competitorId).firstLoadDone).toBe(false);

    // A creative the cut-short read did not return. It ran before the app
    // started to watch, so it is history and not news.
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(4, northPeak) });
    await tracker.refreshNextDay(competitorId);

    expect(tracker.competitor(competitorId).firstLoadDone).toBe(true);
    expect(tracker.events(competitorId).filter((event) => !event.isBaseline)).toEqual([]);
  });

  it('writes the credits the run cost on its row', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID });

    await tracker.refresh(competitorId);

    const [run] = tracker.runs(competitorId);
    expect(run?.creditsUsed).toBe(tracker.fake.creditsCharged);
    expect(run?.creditsUsed).toBeGreaterThan(0);
  });

  it('records every request under the competitor and the actor of the run', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID });

    await tracker.refresh(competitorId);

    const usage = tracker.deps.db.select().from(usageEntry).all();
    expect(usage.map((row) => [row.competitorId, row.actorKind, row.route])).toEqual([
      [competitorId, 'schedule', 'page_creatives'],
      [competitorId, 'schedule', 'page_creatives'],
    ]);
  });

  it('leaves a competitor whose country changed while the run went on due, and its first load not done', async () => {
    tracker.cleanup();
    let midRun: (() => void) | null = null;
    tracker = await startTracker({}, (fake: FakeVexqo) => (input, init) => {
      midRun?.();
      midRun = null;
      return fake.fetch(input, init);
    });
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    const changedAt = tracker.clock.now() + 1;
    midRun = () => {
      updateCompetitor(tracker.deps.db, tracker.user.workspaceId, competitorId, { country: 'DE' }, changedAt);
    };

    await tracker.refresh(competitorId);

    // The run read the list of the old country, so the load for the new one is still to come.
    expect(tracker.competitor(competitorId)).toMatchObject({
      country: 'DE',
      firstLoadDone: false,
      nextRunAt: changedAt,
      leaseExpiresAt: null,
    });
  });
});

describe('a run that the data source turns down', () => {
  it('stops when the account runs out of credits, keeps what was stored, and says so', async () => {
    const competitorId = tracker.follow({ pageId: FIXTURE_PAGE_ID });
    // Enough for the read of the creatives that run, and one credit short for the read of the stopped ones.
    tracker.fake.balance = 10;

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind: 'out_of_credits', creditsNeeded: 10 });
    expect(tracker.creatives(competitorId).size).toBe(5);
    expect(tracker.events(competitorId)).toHaveLength(5);
    expect(tracker.runs(competitorId)).toMatchObject([
      { state: 'failed', errorKind: 'out_of_credits', finishedAt: tracker.ranAt },
    ]);
    expect(tracker.competitor(competitorId)).toMatchObject({
      firstLoadDone: false,
      lastSuccessAt: null,
      missedRuns: 1,
      nextRunAt: tracker.ranAt + DAY_MS,
      leaseExpiresAt: null,
    });
  });

  it('stops when the credits run out in the middle of a list, and keeps the part of the list it read', async () => {
    const competitorId = tracker.follow();
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(150, northPeak) });
    // The first hundred creatives cost 10 credits. The rest would need 10 more.
    tracker.fake.balance = 15;

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind: 'out_of_credits' });
    expect(tracker.creatives(competitorId).size).toBe(100);
    expect(tracker.events(competitorId)).toHaveLength(100);
    expect(tracker.listReads('stopped')).toEqual([]);
  });

  it.each([
    ['key_refused', 'key_refused'],
    ['source_failed', 'source_failure'],
  ] as const)('says %s when the data source answers that', async (failure, kind) => {
    const competitorId = tracker.follow();
    tracker.fake.failNext(failure);

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind });
    expect(tracker.runs(competitorId)).toMatchObject([{ state: 'failed', errorKind: kind }]);
    expect(tracker.competitor(competitorId)).toMatchObject({ missedRuns: 1, firstLoadDone: false });
  });

  it('ends as failed, and frees the competitor, when the data source cannot be reached', async () => {
    tracker.cleanup();
    tracker = await startTracker({}, () => async () => {
      throw new TypeError('fetch failed');
    });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const competitorId = tracker.follow();
    tracker.deps.db
      .update(competitor)
      .set({ leaseExpiresAt: tracker.clock.now() + HOUR_MS })
      .where(eq(competitor.id, competitorId))
      .run();

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind: 'unexpected', detail: 'fetch failed' });
    expect(tracker.runs(competitorId)).toMatchObject([{ state: 'failed', errorKind: 'unexpected' }]);
    expect(tracker.competitor(competitorId)).toMatchObject({
      missedRuns: 1,
      nextRunAt: tracker.ranAt + DAY_MS,
      leaseExpiresAt: null,
    });
    // The error itself is logged, since the run row keeps its message only.
    expect(logged).toHaveBeenCalledWith(expect.stringContaining(competitorId), expect.any(TypeError));
    logged.mockRestore();
  });

  it('says the key is missing for a workspace that has none, and asks the data source nothing', async () => {
    const competitorId = tracker.follow();
    tracker.deps.db
      .update(workspace)
      .set({ vexqoKeyEncrypted: null })
      .where(eq(workspace.id, tracker.user.workspaceId))
      .run();

    const outcome = await tracker.refresh(competitorId);

    expect(outcome).toMatchObject({ state: 'failed', kind: 'key_missing' });
    expect(tracker.fake.requests).toEqual([]);
  });
});

describe('a run that was interrupted after it read the list', () => {
  it('goes on from there when it is started again: it reads the list once and writes no event twice', async () => {
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    const first = rawCreatives(3, northPeak);
    tracker.fake.setPage(NORTH_PEAK, { live: [...first] });
    await tracker.refresh(competitorId);

    // The second run finds one new creative and misses one. It reads the list
    // and stores what it found, and then the server stops while the run waits
    // for an answer about the missing creative.
    const added = rawCreative({ ...northPeak, id: '880000000777' });
    const [gone, ...kept] = first;
    tracker.fake.setPage(NORTH_PEAK, { live: [added, ...kept] });
    tracker.fake.failNext('hang', { on: 'creative' });
    tracker.clock.advance(DAY_MS);
    const startedAt = tracker.clock.now();
    void runRefresh(tracker.deps, competitorId, startedAt, { kind: 'schedule' });
    await expect.poll(() => tracker.lookups().length).toBe(1);
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ state: 'running', startedAt });

    tracker.clock.advance(HOUR_MS);
    const outcome = await runRefresh(tracker.restarted(), competitorId, tracker.clock.now(), { kind: 'schedule' });

    expect(outcome.state).toBe('complete');
    expect(tracker.listReads('live')).toHaveLength(2);
    expect(tracker.runs(competitorId)).toHaveLength(2);
    expect(tracker.runs(competitorId).at(-1)).toMatchObject({ kind: 'refresh', state: 'complete', startedAt });
    expect(
      tracker
        .events(competitorId)
        .filter((event) => !event.isBaseline)
        .map((event) => [event.type, event.libraryId]),
    ).toEqual([
      ['creative_started', '880000000777'],
      ['creative_stopped', idOf(gone as Record<string, unknown>)],
    ]);
    // The next run counts from the start of the run that was interrupted.
    expect(tracker.competitor(competitorId).nextRunAt).toBe(startedAt + DAY_MS);
  });
});
