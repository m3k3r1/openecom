// Set-up for tests that run refreshes: a server on a fake Vexqo and a fake
// media host, a clock the test moves, one signed-in user with the fake's key,
// and short ways to run a refresh and to read what it left in the database.

import { asc, eq } from 'drizzle-orm';
import { type AppDeps, createApp } from '../src/server/app';
import { competitor, creative, creativeMedia, refreshRun, timelineEvent } from '../src/server/db/schema';
import { addCompetitor, type NewCompetitor } from '../src/server/tracker/competitors';
import { type RefreshOutcome, runRefresh } from '../src/server/tracker/refresh';
import { createVexqoProvider } from '../src/server/vexqo/provider';
import type { FakeMediaHost } from './fake-media';
import { createFakeVexqo, type FakeRequest, type FakeVexqo, type RawRecord } from './fake-vexqo';
import {
  createTestClock,
  createTestDeps,
  giveVexqoKey,
  type SignedInUser,
  signUp,
  type TestClock,
  type TestDeps,
} from './helpers';

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;

// A page of the tests' own, next to the fixture page the fake starts with.
export const NORTH_PEAK = '700100200555';
export const northPeak = { pageId: NORTH_PEAK, pageName: 'North Peak' };

/** One timeline event, with the library id of its creative in place of the row's id. */
export interface SeenEvent {
  type: string;
  libraryId: string | null;
  isBaseline: boolean;
  isRestart: boolean;
  happenedAt: number;
  observedAt: number;
}

export interface TrackerTest {
  test: TestDeps;
  deps: AppDeps;
  fake: FakeVexqo;
  mediaHost: FakeMediaHost;
  clock: TestClock;
  app: ReturnType<typeof createApp>;
  user: SignedInUser;
  /** Closes the database and deletes its folder. */
  cleanup(): void;
  /** Adds a competitor to the user's watchlist and returns its id. Without a page it follows the tests' own page. */
  follow(input?: Partial<NewCompetitor>): string;
  /** Runs one refresh at the clock's time, as the scheduler would. */
  refresh(competitorId: string): Promise<RefreshOutcome>;
  /**
   * The time the last refresh was run at. The clock can be later than this
   * after a run: a run with many requests waits on the clock, which moves it.
   */
  ranAt: number;
  /** Moves the clock a day on, then runs one refresh. */
  refreshNextDay(competitorId: string): Promise<RefreshOutcome>;
  /**
   * The dependencies a server would have after a restart: the same database
   * and a new Vexqo provider, whose queue holds no request of the old one.
   */
  restarted(): AppDeps;
  /** Sends a request to the app, as the user unless `as` says otherwise. `null` sends it with no session. */
  send(method: string, path: string, body?: unknown, as?: SignedInUser | null): Promise<Response>;
  /** The competitor's row. */
  competitor(competitorId: string): typeof competitor.$inferSelect;
  /** The competitor's timeline events, in the order they were written. */
  events(competitorId: string): SeenEvent[];
  /** The competitor's stored creatives, by library id. */
  creatives(competitorId: string): Map<string, typeof creative.$inferSelect>;
  /** The stored files of one creative, in their order. */
  mediaOf(competitorId: string, libraryId: string): (typeof creativeMedia.$inferSelect)[];
  /** The competitor's runs, oldest first. */
  runs(competitorId: string): (typeof refreshRun.$inferSelect)[];
  /** The requests the fake got for one creative by its id. */
  lookups(): FakeRequest[];
  /** The list requests the fake got for creatives that run, or for those that stopped. */
  listReads(state: 'live' | 'stopped'): FakeRequest[];
}

/**
 * Starts a server for one test. `vexqoFetch` stands between the server and
 * the fake, for a test that needs to act in the middle of a run.
 */
export async function startTracker(
  settings: Record<string, string> = {},
  wrap: (fake: FakeVexqo) => typeof fetch = (fake) => fake.fetch,
): Promise<TrackerTest> {
  const fake = createFakeVexqo();
  const clock = createTestClock();
  const test = createTestDeps(settings, { vexqoFetch: wrap(fake), time: clock });
  const { deps } = test;
  const { db } = deps;
  const app = createApp(deps);
  const user = await signUp(deps);
  giveVexqoKey(deps, user.workspaceId, fake.apiKey);

  const tracker: TrackerTest = {
    test,
    deps,
    fake,
    mediaHost: test.mediaHost,
    clock,
    app,
    user,
    cleanup: () => test.cleanup(),

    follow(input = {}) {
      const added = addCompetitor(
        db,
        user.workspaceId,
        {
          pageId: NORTH_PEAK,
          pageName: 'North Peak',
          store: 'north-peak.example',
          country: 'ALL',
          loadStoppedCreatives: true,
          ...input,
        },
        clock.now(),
      );
      return added.competitor.id;
    },
    ranAt: clock.now(),
    refresh(competitorId) {
      tracker.ranAt = clock.now();
      return runRefresh(deps, competitorId, tracker.ranAt, { kind: 'schedule' });
    },
    refreshNextDay(competitorId) {
      clock.advance(DAY_MS);
      return tracker.refresh(competitorId);
    },
    restarted: () => ({
      ...deps,
      vexqo: createVexqoProvider({ env: deps.env, db, fetch: fake.fetch, time: clock }),
    }),

    async send(method, path, body, as = user) {
      return app.request(path, {
        method,
        headers: { ...as?.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },

    competitor(competitorId) {
      const row = db.select().from(competitor).where(eq(competitor.id, competitorId)).get();
      if (!row) throw new Error(`No competitor ${competitorId}`);
      return row;
    },
    events(competitorId) {
      return db
        .select({
          type: timelineEvent.type,
          libraryId: creative.libraryId,
          isBaseline: timelineEvent.isBaseline,
          isRestart: timelineEvent.isRestart,
          happenedAt: timelineEvent.happenedAt,
          observedAt: timelineEvent.observedAt,
        })
        .from(timelineEvent)
        .leftJoin(creative, eq(creative.id, timelineEvent.creativeId))
        .where(eq(timelineEvent.competitorId, competitorId))
        .orderBy(asc(timelineEvent.observedAt), asc(creative.libraryId), asc(timelineEvent.type))
        .all();
    },
    creatives(competitorId) {
      const rows = db.select().from(creative).where(eq(creative.competitorId, competitorId)).all();
      return new Map(rows.map((row) => [row.libraryId, row]));
    },
    mediaOf(competitorId, libraryId) {
      const found = tracker.creatives(competitorId).get(libraryId);
      if (!found) throw new Error(`No creative ${libraryId}`);
      return db
        .select()
        .from(creativeMedia)
        .where(eq(creativeMedia.creativeId, found.id))
        .orderBy(asc(creativeMedia.position), asc(creativeMedia.role))
        .all();
    },
    runs(competitorId) {
      return db
        .select()
        .from(refreshRun)
        .where(eq(refreshRun.competitorId, competitorId))
        .orderBy(asc(refreshRun.startedAt))
        .all();
    },
    lookups: () => fake.requests.filter((request) => request.route === 'creative'),
    listReads: (state) =>
      fake.requests.filter(
        (request) =>
          request.route === 'list' && request.query.active_status === (state === 'live' ? 'active' : 'inactive'),
      ),
  };
  return tracker;
}

/** The library id of a record the fake serves. */
export function idOf(record: RawRecord): string {
  return String(record.ad_archive_id);
}

/** Gives a record one image at `url` in place of the files it has. */
export function withImage(record: RawRecord, url: string): RawRecord {
  const snapshot = record.snapshot as RawRecord;
  snapshot.images = [{ original_image_url: url, resized_image_url: url, image_crops: [] }];
  snapshot.videos = [];
  return record;
}

/** Gives a record one video at `url`, with the still at `posterUrl`, in place of the files it has. */
export function withVideo(record: RawRecord, url: string, posterUrl: string): RawRecord {
  const snapshot = record.snapshot as RawRecord;
  snapshot.images = [];
  snapshot.videos = [{ video_hd_url: url, video_sd_url: url, video_preview_image_url: posterUrl }];
  return record;
}
