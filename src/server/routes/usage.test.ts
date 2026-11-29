// The usage route: what a workspace spent by competitor and day, what each
// competitor is expected to cost, and what the account has left.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rawCreative } from '../../../test/fake-vexqo';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type { ApiError, UsageResponse } from '../../shared/types';
import { workspace } from '../db/schema';
import { addCompetitor } from '../tracker/competitors';
import { recordUsage } from '../usage/ledger';
import type { UsageRecord } from '../vexqo/types';

const DAY_MS = 24 * 60 * 60 * 1000;
// The route counts its days back from the system clock, so the tests hold that clock still.
const NOW = Date.UTC(2026, 10, 20, 15, 30);
const TODAY = Date.UTC(2026, 10, 20);

let tracker: TrackerTest;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  tracker = await startTracker();
  // The requests to the data source are timed by the tracker's own clock. It
  // is set to the same moment, so that what they write to the ledger is of today.
  tracker.clock.advance(NOW - tracker.clock.now());
});

afterEach(() => {
  tracker.cleanup();
  vi.useRealTimers();
});

async function usage(query = ''): Promise<UsageResponse> {
  const response = await tracker.send('GET', `/api/usage${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as UsageResponse;
}

/** Writes one request to the ledger of the user's workspace, as the client does for each answer. */
function spend(values: Partial<UsageRecord> & { at: number; credits: number }): void {
  recordUsage(tracker.deps.db, {
    workspaceId: tracker.user.workspaceId,
    competitorId: null,
    call: 'page_creatives',
    requestId: null,
    actor: { kind: 'schedule' },
    ...values,
  });
}

/**
 * Gives the tests' page 60 running creatives that link to 15 products of its
 * store between them, and five stopped ones that link to five more.
 */
function setSixtyCreativesForFifteenProducts(): void {
  const creatives = (count: number, firstId: number, active: boolean, firstProduct: number) =>
    Array.from({ length: count }, (_, index) =>
      rawCreative({
        ...northPeak,
        id: String(firstId + index),
        active,
        linkUrl: `https://north-peak.example/products/item-${firstProduct + (index % 15)}`,
      }),
    );
  tracker.fake.setPage(NORTH_PEAK, {
    live: creatives(60, 880000000001, true, 1),
    stopped: creatives(5, 880000000101, false, 101),
  });
}

describe('GET /api/usage', () => {
  it('sums the ledger by competitor and day for the days asked for, the newest day first', async () => {
    const first = tracker.follow();
    const second = tracker.follow({ pageId: '700100200601', pageName: 'Second' });
    spend({ competitorId: first, at: TODAY + 1, credits: 3 });
    spend({ competitorId: first, at: NOW, credits: 2 });
    spend({ competitorId: second, at: TODAY + 5, credits: 7 });
    spend({ call: 'creative_search', at: TODAY + 9, credits: 1 });
    spend({ competitorId: first, at: TODAY - 1, credits: 4 });
    // Seven days are today and the six before it. The first of these is the first moment of them.
    spend({ competitorId: first, at: TODAY - 6 * DAY_MS, credits: 9 });
    spend({ competitorId: first, at: TODAY - 6 * DAY_MS - 1, credits: 100 });
    const other = tracker.deps.db.insert(workspace).values({ name: 'Other', createdAt: NOW }).returning().get();
    spend({ workspaceId: other.id, at: NOW, credits: 50 });

    const answer = await usage('?days=7');

    expect(answer).toMatchObject({ days: 7, since: TODAY - 6 * DAY_MS });
    expect(answer.lines).toHaveLength(5);
    expect(answer.lines).toEqual(
      expect.arrayContaining([
        { competitorId: first, day: '2026-11-20', credits: 5, requests: 2 },
        { competitorId: second, day: '2026-11-20', credits: 7, requests: 1 },
        // The search, and the read of the account for the balance, which is a request too and costs nothing.
        { competitorId: null, day: '2026-11-20', credits: 1, requests: 2 },
        { competitorId: first, day: '2026-11-19', credits: 4, requests: 1 },
        { competitorId: first, day: '2026-11-14', credits: 9, requests: 1 },
      ]),
    );
    expect(answer.lines.map((line) => line.day)).toEqual([
      '2026-11-20',
      '2026-11-20',
      '2026-11-20',
      '2026-11-19',
      '2026-11-14',
    ]);
  });

  it('covers 30 days when no number of days is asked for', async () => {
    spend({ at: TODAY - 29 * DAY_MS, credits: 6 });
    spend({ at: TODAY - 29 * DAY_MS - 1, credits: 100 });

    const answer = await usage();

    expect(answer).toMatchObject({ days: 30, since: TODAY - 29 * DAY_MS });
    expect(answer.lines).toEqual([
      // The read of the account for the balance.
      { competitorId: null, day: '2026-11-20', credits: 0, requests: 1 },
      { competitorId: null, day: '2026-10-22', credits: 6, requests: 1 },
    ]);
  });

  it.each(['0', '367', '1.5', 'week'])('turns down %s as the number of days', async (days) => {
    const response = await tracker.send('GET', `/api/usage?days=${days}`);

    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
  });

  it('shows 36 credits a run for a competitor with 60 live creatives that link to 15 products', async () => {
    setSixtyCreativesForFifteenProducts();
    const id = tracker.follow();
    await tracker.refresh(id);

    expect((await usage()).competitors).toEqual([
      {
        id,
        name: 'North Peak',
        liveCreatives: 60,
        products: 15,
        refreshIntervalHours: 24,
        perRun: 36,
        perMonth: 1080,
      },
    ]);
  });

  it('works the month out from the interval of the competitor', async () => {
    setSixtyCreativesForFifteenProducts();
    const id = tracker.follow();
    await tracker.refresh(id);
    await tracker.send('PATCH', `/api/competitors/${id}`, { refreshIntervalHours: 12 });

    expect((await usage()).competitors).toMatchObject([{ refreshIntervalHours: 12, perRun: 36, perMonth: 2160 }]);
  });

  it('estimates with the prices of the account, which can differ from the public list', async () => {
    setSixtyCreativesForFifteenProducts();
    const id = tracker.follow();
    await tracker.refresh(id);
    tracker.fake.creditCosts.shopify_product = 3;

    expect((await usage()).competitors).toMatchObject([{ perRun: 51 }]);
  });

  it('lists a competitor that was never loaded at one credit a run, and none of another workspace', async () => {
    const id = tracker.follow();
    const { db } = tracker.deps;
    const other = db.insert(workspace).values({ name: 'Other', createdAt: NOW }).returning().get();
    addCompetitor(db, other.id, { pageId: '700100200601', country: 'ALL', loadStoppedCreatives: true }, NOW);

    // A read that returns no creative is charged one credit all the same.
    expect((await usage()).competitors).toEqual([
      {
        id,
        name: 'North Peak',
        liveCreatives: 0,
        products: 0,
        refreshIntervalHours: 24,
        perRun: 1,
        perMonth: 30,
      },
    ]);
  });

  it('returns the credits the account has left', async () => {
    tracker.fake.balance = 123;

    expect((await usage()).balance).toBe(123);
  });

  it('returns the usage with no balance when the account cannot be read', async () => {
    spend({ at: NOW, credits: 2 });
    tracker.fake.suspended = true;

    const answer = await usage();

    expect(answer.balance).toBeNull();
    // The read that was refused is in the ledger as well, with no credits.
    expect(answer.lines).toEqual([{ competitorId: null, day: '2026-11-20', credits: 2, requests: 2 }]);
  });

  it('returns no balance, and asks the data source nothing, for a workspace with no key', async () => {
    tracker.deps.db
      .update(workspace)
      .set({ vexqoKeyEncrypted: null })
      .where(eq(workspace.id, tracker.user.workspaceId))
      .run();

    expect((await usage()).balance).toBeNull();
    expect(tracker.fake.requests).toEqual([]);
  });

  it('answers 401 to a request with no session', async () => {
    const response = await tracker.send('GET', '/api/usage', undefined, null);

    expect(response.status).toBe(401);
  });
});
