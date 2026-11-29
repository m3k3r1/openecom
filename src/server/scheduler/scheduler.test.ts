// The scheduler: which competitors a tick claims, how a lease keeps two runs
// of one competitor apart, what a refused key or an empty balance does to a
// workspace, and when a competitor counts as stale.

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAKE_API_KEY, FIXTURE_PAGE_ID, rawCreatives } from '../../../test/fake-vexqo';
import { signUp } from '../../../test/helpers';
import { DAY_MS, HOUR_MS, NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import { dataSourceUrl } from '../../shared/name';
import type { AppDeps } from '../app';
import type {
  AppStateResponse,
  CompetitorListResponse,
  CompetitorSummary,
  TimelineResponse,
  WorkspaceAppState,
} from '../../shared/types';
import { competitor, workspace } from '../db/schema';
import { addCompetitor } from '../tracker/competitors';
import { accountCheckTask, createScheduler, LEASE_MS, refreshTask, type Scheduler } from './scheduler';

const MINUTE_MS = 60 * 1000;

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example', VEXQO_API_KEY: FAKE_API_KEY };

let tracker: TrackerTest;
let scheduler: Scheduler;

/** A scheduler with the tasks the server gives it. */
function schedulerOn(deps: AppDeps): Scheduler {
  return createScheduler([accountCheckTask(deps), refreshTask(deps)]);
}

async function start(settings: Record<string, string> = {}): Promise<void> {
  tracker = await startTracker(settings);
  scheduler = schedulerOn(tracker.deps);
}

beforeEach(() => start());

afterEach(() => {
  tracker.cleanup();
});

/** Runs one tick at the clock's time, and waits for the runs it started. */
function tick(): Promise<void> {
  return scheduler.tick(tracker.clock.now());
}

/** Moves the clock a minute on and then runs one tick, `times` times over. */
async function tickEachMinute(times: number): Promise<void> {
  for (let count = 0; count < times; count += 1) {
    tracker.clock.advance(MINUTE_MS);
    await tick();
  }
}

/** A page id of the tests' own for each number. The fake has no creatives for it, so its runs are short. */
function pageId(number: number): string {
  return `7001002006${String(number).padStart(2, '0')}`;
}

/** Follows a page that runs no creatives, with a first load of one request. */
function followPage(number: number): string {
  return tracker.follow({ pageId: pageId(number), pageName: `Page ${number}`, loadStoppedCreatives: false });
}

/**
 * Lets the queue of the user's key start `count` requests side by side. The
 * queue takes its limits from a read of the account, and starts one request
 * at a time until it has had one.
 */
async function letQueueStart(count: number): Promise<void> {
  tracker.fake.limits = { requests_per_minute: 60, max_concurrency: count, daily_credit_cap: null };
  const context = { workspaceId: tracker.user.workspaceId, actor: { kind: 'user' } as const };
  const provided = tracker.deps.vexqo.clientFor(context);
  if (!provided.ok) throw new Error('The workspace has no key');
  await provided.client.readAccount(context);
}

function setCompetitor(id: string, values: Partial<typeof competitor.$inferInsert>): void {
  tracker.deps.db.update(competitor).set(values).where(eq(competitor.id, id)).run();
}

/** The states of a competitor's runs, oldest first. */
function runStates(id: string): string[] {
  return tracker.runs(id).map((run) => run.state);
}

function requestsTo(route: string) {
  return tracker.fake.requests.filter((request) => request.route === route);
}

/** What the app state says about the user's workspace. */
async function workspaceState(): Promise<WorkspaceAppState> {
  const response = await tracker.send('GET', '/api/app-state');
  expect(response.status).toBe(200);
  const { workspace } = (await response.json()) as AppStateResponse;
  if (!workspace) throw new Error('The app state has no workspace for the session');
  return workspace;
}

/** The competitor as the watchlist shows it. */
async function onWatchlist(id: string): Promise<CompetitorSummary> {
  const response = await tracker.send('GET', '/api/competitors');
  expect(response.status).toBe(200);
  const { competitors } = (await response.json()) as CompetitorListResponse;
  const found = competitors.find((one) => one.id === id);
  if (!found) throw new Error(`The watchlist has no competitor ${id}`);
  return found;
}

describe('a tick', () => {
  it('runs a competitor that is due, as the schedule, and sets its next run one interval on', async () => {
    const id = followPage(1);
    const at = tracker.clock.now();

    await tick();

    expect(tracker.runs(id)).toMatchObject([{ state: 'complete', actorKind: 'schedule', startedAt: at }]);
    expect(tracker.competitor(id)).toMatchObject({ nextRunAt: at + DAY_MS, leaseExpiresAt: null });
  });

  it('starts one run for a competitor when two ticks fire together', async () => {
    // With room for two runs on the queue, only the lease keeps the second tick away.
    await letQueueStart(2);
    const id = followPage(1);

    await Promise.all([tick(), tick()]);

    expect(runStates(id)).toEqual(['complete']);
    expect(tracker.listReads('live')).toHaveLength(1);
  });

  it('never claims a paused competitor, or one that needs its page', async () => {
    const paused = followPage(1);
    const needsPage = tracker.follow({ pageId: undefined, store: 'no-page-yet.example' });
    // Neither state has a next run. One is set here all the same, so that
    // only the state can keep the tick away.
    setCompetitor(paused, { state: 'paused', nextRunAt: tracker.clock.now() });
    setCompetitor(needsPage, { nextRunAt: tracker.clock.now() });

    await tickEachMinute(3);

    expect(tracker.runs(paused)).toEqual([]);
    expect(tracker.runs(needsPage)).toEqual([]);
    expect(tracker.fake.requests).toEqual([]);
  });

  it('leaves the competitors of a workspace with no key where they are, and runs them once it has one', async () => {
    const id = followPage(1);
    const { db } = tracker.deps;
    const mine = eq(workspace.id, tracker.user.workspaceId);
    const kept = db.select().from(workspace).where(mine).get();
    db.update(workspace).set({ vexqoKeyEncrypted: null }).where(mine).run();

    await tickEachMinute(3);

    expect(tracker.runs(id)).toEqual([]);
    expect(tracker.competitor(id)).toMatchObject({ leaseExpiresAt: null, missedRuns: 0 });

    db.update(workspace).set({ vexqoKeyEncrypted: kept?.vexqoKeyEncrypted }).where(mine).run();
    await tickEachMinute(1);

    expect(runStates(id)).toEqual(['complete']);
  });

  it('claims two of twenty due competitors when the queue of the key can start two, longest due first', async () => {
    await letQueueStart(2);
    const ids: string[] = [];
    for (let number = 1; number <= 20; number += 1) {
      ids.push(followPage(number));
      tracker.clock.advance(MINUTE_MS);
    }

    await tick();

    expect(ids.filter((id) => tracker.runs(id).length > 0)).toEqual(ids.slice(0, 2));

    await tick();

    expect(ids.filter((id) => tracker.runs(id).length > 0)).toEqual(ids.slice(0, 4));
  });

  it('counts the competitors of every workspace on one key against the queue of that key', async () => {
    tracker.cleanup();
    await start(HOSTED);
    const { db } = tracker.deps;
    const other = await signUp(tracker.deps);
    const mine = followPage(1);
    tracker.clock.advance(MINUTE_MS);
    const theirs = addCompetitor(
      db,
      other.workspaceId,
      { pageId: pageId(2), country: 'ALL', loadStoppedCreatives: false },
      tracker.clock.now(),
    ).competitor.id;

    // Until an account read says otherwise, the queue of a key starts one request at a time.
    await tick();

    expect(runStates(mine)).toEqual(['complete']);
    expect(tracker.runs(theirs)).toEqual([]);

    await tick();

    expect(runStates(theirs)).toEqual(['complete']);
  });

  it('skips a competitor whose run is still going when its next time arrives, and records the skip once', async () => {
    const id = followPage(1);
    setCompetitor(id, { refreshIntervalHours: 1 });
    // The run gets no answer to its first request, so it never ends.
    tracker.fake.failNext('hang', { on: 'list' });
    const startedAt = tracker.clock.now();
    void tick();
    await expect.poll(() => tracker.listReads('live').length).toBe(1);

    await tickEachMinute(59);

    expect(runStates(id)).toEqual(['running']);

    await tickEachMinute(5);

    expect(tracker.runs(id)).toMatchObject([
      { state: 'running', startedAt },
      { state: 'skipped', startedAt: startedAt + HOUR_MS, actorKind: 'schedule' },
    ]);
    // The run that goes on is the only one that asked the data source anything.
    expect(tracker.fake.requests).toHaveLength(1);
  });

  it('claims a competitor again once its lease has expired, and goes on with its interrupted run', async () => {
    const id = tracker.follow({ pageId: FIXTURE_PAGE_ID, store: 'fixture-trail.example' });
    // The run reads both lists, and then the server stops while it waits for
    // the answer about the first product.
    tracker.fake.failNext('hang', { on: 'product' });
    const startedAt = tracker.clock.now();
    void tick();
    await expect.poll(() => requestsTo('product').length).toBe(1);
    const afterRestart = schedulerOn(tracker.restarted());

    tracker.clock.advance(MINUTE_MS);
    await afterRestart.tick(tracker.clock.now());

    expect(runStates(id)).toEqual(['running']);
    expect(requestsTo('product')).toHaveLength(1);

    tracker.clock.advance(LEASE_MS);
    await afterRestart.tick(tracker.clock.now());

    expect(tracker.runs(id)).toMatchObject([{ kind: 'first_load', state: 'complete', startedAt }]);
    // The lists were read before the interruption, and are not read again.
    expect(tracker.listReads('live')).toHaveLength(1);
    expect(tracker.listReads('stopped')).toHaveLength(1);
    expect(tracker.competitor(id)).toMatchObject({ leaseExpiresAt: null, firstLoadDone: true });
  });

  it('runs each competitor once in a day of ticks, and again the day after', async () => {
    const ids = [followPage(1), followPage(2), followPage(3)];

    for (let minute = 0; minute < 24 * 60; minute += 1) {
      await tick();
      tracker.clock.advance(MINUTE_MS);
    }

    expect(ids.map(runStates)).toEqual([['complete'], ['complete'], ['complete']]);

    await tickEachMinute(3);

    expect(ids.map((id) => tracker.runs(id).length)).toEqual([2, 2, 2]);
  });
});

describe('a scheduler', () => {
  it('runs every task of a tick, and reports the one that failed', async () => {
    const ran: string[] = [];
    const twoTasks = createScheduler([
      {
        name: 'the one that breaks',
        run: async () => {
          throw new Error('broken');
        },
      },
      {
        name: 'the one that works',
        run: async (now) => {
          ran.push(`worked at ${now}`);
        },
      },
    ]);

    const failure = await twoTasks.tick(1000).catch((error: unknown) => error);

    expect(ran).toEqual(['worked at 1000']);
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toMatchObject([
      { message: 'The scheduler task "the one that breaks" failed', cause: { message: 'broken' } },
    ]);
  });

  it('ticks once a minute by the system clock once it is started, until it is stopped', async () => {
    const startedAt = Date.UTC(2026, 10, 20, 12);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(startedAt);
      const times: number[] = [];
      const counting = createScheduler([
        {
          name: 'counting',
          run: async (now) => {
            times.push(now);
          },
        },
      ]);

      counting.start();
      await vi.advanceTimersByTimeAsync(3 * MINUTE_MS);
      counting.stop();
      await vi.advanceTimersByTimeAsync(3 * MINUTE_MS);

      expect(times).toEqual([startedAt + MINUTE_MS, startedAt + 2 * MINUTE_MS, startedAt + 3 * MINUTE_MS]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a workspace whose account cannot pay for a request', () => {
  let first: string;
  let second: string;

  /**
   * Two competitors are due. The queue starts one run at a time, so the tick
   * runs the first, and its second request is refused for too few credits:
   * the request can cost up to 10 and 9 are left.
   */
  async function runOutOfCredits(): Promise<void> {
    first = tracker.follow({ pageId: FIXTURE_PAGE_ID, store: 'fixture-trail.example' });
    tracker.clock.advance(MINUTE_MS);
    second = followPage(2);
    tracker.fake.balance = 10;
    await tick();
    expect(tracker.runs(first)).toMatchObject([{ state: 'failed', errorKind: 'out_of_credits' }]);
  }

  it('starts no scheduled run once the credits ran out, keeps the timelines readable and says what to do', async () => {
    await runOutOfCredits();

    await tickEachMinute(30);

    expect(tracker.runs(second)).toEqual([]);
    expect(tracker.runs(first)).toHaveLength(1);
    expect(requestsTo('list')).toHaveLength(2);

    // The app says the account is out of credits, how many the refused
    // request needed, and where to buy more.
    expect(await workspaceState()).toMatchObject({
      creditState: 'out_of_credits',
      creditsNeeded: 10,
      buyCreditsUrl: dataSourceUrl,
    });
    const timeline = await tracker.send('GET', `/api/competitors/${first}/timeline`);
    expect(timeline.status).toBe(200);
    expect(((await timeline.json()) as TimelineResponse).events).toHaveLength(5);
  });

  it('says the key was refused, and not that credits ran out, when the data source turns the key down', async () => {
    first = followPage(1);
    tracker.clock.advance(MINUTE_MS);
    second = followPage(2);
    tracker.fake.failNext('key_refused');

    await tick();
    await tickEachMinute(30);

    expect(tracker.runs(first)).toMatchObject([{ state: 'failed', errorKind: 'key_refused' }]);
    expect(tracker.runs(second)).toEqual([]);
    expect(await workspaceState()).toMatchObject({ creditState: 'key_refused', creditsNeeded: null });
  });

  it('stays stopped when the account read shows a balance of zero', async () => {
    await runOutOfCredits();
    tracker.fake.balance = 0;

    tracker.clock.advance(HOUR_MS);
    await tick();
    await tickEachMinute(3);

    // The account answered, which proves the key and says nothing about the credits.
    expect(requestsTo('account')).toMatchObject([{ status: 200 }]);
    expect(await workspaceState()).toMatchObject({ creditState: 'out_of_credits', creditsNeeded: 10 });
    expect(tracker.runs(second)).toEqual([]);
  });

  it('runs the competitors that are due again once the balance covers what the refused request needed', async () => {
    await runOutOfCredits();
    tracker.fake.balance = 10;

    tracker.clock.advance(HOUR_MS);
    await tick();

    expect(await workspaceState()).toMatchObject({ creditState: 'ok', creditsNeeded: null });

    await tickEachMinute(1);

    expect(runStates(second)).toEqual(['complete']);
  });

  it('reads the account at most once an hour while it is stopped', async () => {
    await runOutOfCredits();
    tracker.fake.balance = 0;

    await tickEachMinute(59);
    expect(requestsTo('account')).toHaveLength(0);

    // Two ticks that fire together when the hour is over read it once between them.
    tracker.clock.advance(MINUTE_MS);
    await Promise.all([tick(), tick()]);
    expect(requestsTo('account')).toHaveLength(1);

    await tickEachMinute(59);
    expect(requestsTo('account')).toHaveLength(1);

    await tickEachMinute(1);
    expect(requestsTo('account')).toHaveLength(2);
  });

  it('asks about a key that is still refused once an hour, and stays stopped', async () => {
    first = followPage(1);
    tracker.fake.suspended = true;
    await tick();
    expect(tracker.runs(first)).toMatchObject([{ state: 'failed', errorKind: 'key_refused' }]);

    await tickEachMinute(125);

    expect(requestsTo('account')).toMatchObject([{ status: 403 }, { status: 403 }]);
    expect(await workspaceState()).toMatchObject({ creditState: 'key_refused' });
    expect(tracker.runs(first)).toHaveLength(1);
  });

  it('takes a refused key up again once the account answers', async () => {
    first = followPage(1);
    tracker.clock.advance(MINUTE_MS);
    second = followPage(2);
    tracker.fake.failNext('key_refused');
    await tick();

    tracker.clock.advance(HOUR_MS);
    await tick();
    await tickEachMinute(1);

    expect(await workspaceState()).toMatchObject({ creditState: 'ok' });
    expect(runStates(second)).toEqual(['complete']);
  });
});

describe('the stale mark of a competitor', () => {
  /** A page with three creatives, of which the next read returns one and reports the rest as refused. */
  function cutNextReadShort(): void {
    tracker.fake.refuseNextPage(1);
  }

  async function followWithOneCompleteRun(): Promise<string> {
    const id = tracker.follow({ loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, { live: rawCreatives(3, northPeak) });
    await tracker.refresh(id);
    return id;
  }

  it('is set after two incomplete runs in a row, with that reason, and one complete run clears it', async () => {
    const id = await followWithOneCompleteRun();
    const lastSuccessAt = tracker.ranAt;

    cutNextReadShort();
    await tracker.refreshNextDay(id);

    expect(await onWatchlist(id)).toMatchObject({ isStale: false, staleReason: null });

    cutNextReadShort();
    await tracker.refreshNextDay(id);

    expect(await onWatchlist(id)).toMatchObject({ isStale: true, staleReason: 'incomplete', lastSuccessAt });

    await tracker.refreshNextDay(id);

    expect(await onWatchlist(id)).toMatchObject({ isStale: false, staleReason: null, lastSuccessAt: tracker.ranAt });
  });

  it('says the runs failed when the last one ended on an error', async () => {
    const id = await followWithOneCompleteRun();

    tracker.fake.failNext('source_failed', { on: 'list' });
    await tracker.refreshNextDay(id);
    tracker.fake.failNext('source_failed', { on: 'list' });
    await tracker.refreshNextDay(id);

    expect(await onWatchlist(id)).toMatchObject({ isStale: true, staleReason: 'failed' });
  });

  it('is never set for a paused competitor', async () => {
    const id = await followWithOneCompleteRun();
    cutNextReadShort();
    await tracker.refreshNextDay(id);
    cutNextReadShort();
    await tracker.refreshNextDay(id);

    const response = await tracker.send('PATCH', `/api/competitors/${id}`, { paused: true });

    expect(response.status).toBe(200);
    expect(await onWatchlist(id)).toMatchObject({ state: 'paused', isStale: false, staleReason: null });
  });
});
