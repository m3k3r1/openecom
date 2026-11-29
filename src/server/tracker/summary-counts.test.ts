// What the watchlist says about each competitor without a second request:
// how many creatives run now, what the refreshes found in the last 7 days,
// and the newest running creatives for a row of small images.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type RawRecord, rawCreative, rawCreatives, rawProduct } from '../../../test/fake-vexqo';
import { DAY_MS, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type { CompetitorListResponse, CompetitorSummary } from '../../shared/types';
import { getCompetitor, listCompetitors } from './competitors';

const PACK = 'https://north-peak.example/products/pack';

let tracker: TrackerTest;
let competitorId: string;

beforeEach(async () => {
  tracker = await startTracker();
  competitorId = tracker.follow({ loadStoppedCreatives: false });
});

afterEach(() => {
  tracker.cleanup();
});

function setLive(records: RawRecord[]): void {
  tracker.fake.setPage(NORTH_PEAK, { live: records });
}

/** The library's times are in seconds. This one is `days` before the clock's time. */
function daysAgo(days: number): number {
  return Math.floor((tracker.clock.now() - days * DAY_MS) / 1000);
}

function sell(price: string): void {
  tracker.fake.setProduct(rawProduct({ url: PACK, variants: [{ id: '44000000000901', price }] }));
}

/** The competitor as the watchlist lists it at the clock's time. */
function summary(): CompetitorSummary {
  const found = listCompetitors(tracker.deps.db, tracker.user.workspaceId, tracker.clock.now()).find(
    (one) => one.id === competitorId,
  );
  if (!found) throw new Error('The competitor is not on the watchlist');
  return found;
}

describe('the counts of a competitor on the watchlist', () => {
  it('are zero for a competitor that no run has read yet', () => {
    expect(summary()).toMatchObject({
      liveCreatives: 0,
      lastWeek: { started: 0, stopped: 0, productChanges: 0 },
      newestCreatives: [],
    });
  });

  it('count the running creatives, and the starts, the stops and the product changes of the last 7 days', async () => {
    const pack = rawCreative({ ...northPeak, id: '880000000001', start: daysAgo(30), linkUrl: PACK });
    const bottle = rawCreative({ ...northPeak, id: '880000000002', start: daysAgo(20) });
    sell('89.00');
    setLive([pack, bottle]);
    await tracker.refresh(competitorId);

    // The next day one creative is gone, one is new, and the pack costs less.
    tracker.clock.advance(DAY_MS);
    const cap = rawCreative({ ...northPeak, id: '880000000003', start: daysAgo(0.5) });
    sell('79.00');
    setLive([pack, cap]);
    await tracker.refresh(competitorId);

    expect(summary()).toMatchObject({
      liveCreatives: 2,
      lastWeek: { started: 1, stopped: 1, productChanges: 1 },
    });
  });

  it('leave out what the first load recorded, also when it started within the week', async () => {
    // Both started two days ago, so only the first load keeps them out of the week.
    setLive(rawCreatives(2, { ...northPeak, start: daysAgo(2) }));
    await tracker.refresh(competitorId);

    expect(tracker.events(competitorId).map((event) => [event.type, event.isBaseline])).toEqual([
      ['creative_started', true],
      ['creative_started', true],
    ]);
    expect(summary()).toMatchObject({
      liveCreatives: 2,
      lastWeek: { started: 0, stopped: 0, productChanges: 0 },
    });
  });

  it('leave out what happened more than 7 days ago', async () => {
    const pack = rawCreative({ ...northPeak, id: '880000000001', start: daysAgo(30), linkUrl: PACK });
    const bottle = rawCreative({ ...northPeak, id: '880000000002', start: daysAgo(20) });
    sell('89.00');
    setLive([pack, bottle]);
    await tracker.refresh(competitorId);
    tracker.clock.advance(DAY_MS);
    sell('79.00');
    setLive([pack, rawCreative({ ...northPeak, id: '880000000003', start: daysAgo(0.5) })]);
    await tracker.refresh(competitorId);
    expect(summary().lastWeek).toEqual({ started: 1, stopped: 1, productChanges: 1 });

    // Six days on, all of it is still within the week.
    tracker.clock.advance(6 * DAY_MS);
    expect(summary().lastWeek).toEqual({ started: 1, stopped: 1, productChanges: 1 });
    // The new creative started half a day before the run that found the stop
    // and the price, so its start leaves the week first.
    tracker.clock.advance(0.6 * DAY_MS);
    expect(summary().lastWeek).toEqual({ started: 0, stopped: 1, productChanges: 1 });
    tracker.clock.advance(2 * DAY_MS);

    expect(summary()).toMatchObject({
      liveCreatives: 2,
      lastWeek: { started: 0, stopped: 0, productChanges: 0 },
    });
  });

  it('count a creative that waits for its lookup as running, like the list of live creatives does', async () => {
    const [first, second, third] = rawCreatives(3, northPeak) as [RawRecord, RawRecord, RawRecord];
    setLive([first, second, third]);
    await tracker.refresh(competitorId);
    // The next list leaves the second one out, and the read that would decide about it fails.
    tracker.clock.advance(DAY_MS);
    setLive([first, third]);
    tracker.fake.failNext('source_failed', { on: 'creative' });
    await tracker.refresh(competitorId);
    expect([...tracker.creatives(competitorId).values()].map((creative) => creative.state).sort()).toEqual([
      'live',
      'live',
      'missing',
    ]);

    const live = await tracker.send('GET', `/api/competitors/${competitorId}/creatives?state=live`);
    const listed = ((await live.json()) as { creatives: unknown[] }).creatives.length;

    expect(listed).toBe(3);
    expect(summary().liveCreatives).toBe(3);
    expect(summary().newestCreatives).toHaveLength(3);
    // No stop was confirmed, so none is counted.
    expect(summary().lastWeek.stopped).toBe(0);
  });

  it('come with the five running creatives that started last, each with its first file', async () => {
    // Seven creatives, each started a day after the one before.
    const records = Array.from({ length: 7 }, (_, index) =>
      rawCreative({ ...northPeak, id: String(880000000001 + index), start: daysAgo(20 - index) }),
    );
    setLive(records);
    await tracker.refresh(competitorId);

    const { newestCreatives } = summary();

    expect(newestCreatives.map((creative) => creative.title)).toEqual([
      'Title 880000000007',
      'Title 880000000006',
      'Title 880000000005',
      'Title 880000000004',
      'Title 880000000003',
    ]);
    for (const creative of newestCreatives) {
      expect(creative.text).toMatch(/^Creative 88000000000\d$/);
      expect(creative.media).toMatchObject({ kind: 'image', state: 'stored' });
      expect(creative.media?.url).toMatch(/^\/api\/media\/[0-9a-f]{64}$/);
    }
  });

  it('are on the one competitor as well, and in the answer of the watchlist route', async () => {
    setLive(rawCreatives(3, northPeak));
    await tracker.refresh(competitorId);

    const detail = getCompetitor(tracker.deps.db, tracker.user.workspaceId, competitorId, tracker.clock.now());
    expect(detail).toMatchObject({ liveCreatives: 3, lastWeek: { started: 0, stopped: 0, productChanges: 0 } });

    const response = await tracker.send('GET', '/api/competitors');
    const [listed] = ((await response.json()) as CompetitorListResponse).competitors;
    expect(listed).toMatchObject({ id: competitorId, liveCreatives: 3 });
    expect(listed?.newestCreatives).toHaveLength(3);
    expect(listed?.lastWeek).toEqual({ started: 0, stopped: 0, productChanges: 0 });
  });

  it('never count the creatives of another competitor', async () => {
    setLive(rawCreatives(3, northPeak));
    await tracker.refresh(competitorId);
    const other = tracker.follow({ pageId: '700100200999', pageName: 'Other Page', store: 'other.example' });

    const listed = listCompetitors(tracker.deps.db, tracker.user.workspaceId, tracker.clock.now());

    expect(listed.find((one) => one.id === other)).toMatchObject({ liveCreatives: 0, newestCreatives: [] });
    expect(listed.find((one) => one.id === competitorId)).toMatchObject({ liveCreatives: 3 });
  });
});
