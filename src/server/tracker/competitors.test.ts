import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFakeVexqo,
  FIXTURE_PAGE_ID,
  type FakeVexqo,
  type RawRecord,
  rawCreative,
  rawCreatives,
} from '../../../test/fake-vexqo';
import { createTestDeps, giveVexqoKey, type SignedInUser, signUp, type TestDeps } from '../../../test/helpers';
import type {
  ApiError,
  CompetitorAddedResponse,
  CompetitorDetail,
  CompetitorListResponse,
  CompetitorPreview,
  CompetitorPreviewResponse,
  CompetitorResponse,
  CompetitorSummary,
} from '../../shared/types';
import { createApp } from '../app';
import { competitor as competitorTable, creative, usageEntry } from '../db/schema';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };

// A page of the tests' own, next to the fixture page the fake starts with.
const NORTH_PEAK = '700100200555';
const northPeak = { pageId: NORTH_PEAK, pageName: 'North Peak' };

let test: TestDeps;
let fake: FakeVexqo;
let app: ReturnType<typeof createApp>;
let user: SignedInUser;

/** A new server on a new fake, with one signed-in user whose workspace has the fake's key unless `withKey` is false. */
async function start(settings: Record<string, string> = {}, withKey = true): Promise<void> {
  fake = createFakeVexqo();
  test = createTestDeps(settings, { vexqoFetch: fake.fetch });
  app = createApp(test.deps);
  user = await signUp(test.deps);
  if (withKey) giveVexqoKey(test.deps, user.workspaceId, fake.apiKey);
}

beforeEach(() => start());

afterEach(() => {
  test.cleanup();
});

async function send(method: string, path: string, body?: unknown, as: SignedInUser | null = user): Promise<Response> {
  return app.request(path, {
    method,
    headers: { ...as?.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function preview(body: unknown): Promise<CompetitorPreview> {
  const response = await send('POST', '/api/competitors/preview', body);
  expect(response.status).toBe(200);
  return ((await response.json()) as CompetitorPreviewResponse).preview;
}

/** The answer of a request that was turned down. */
async function refusal(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

async function add(body: unknown, as: SignedInUser = user): Promise<CompetitorAddedResponse & { status: number }> {
  const response = await send('POST', '/api/competitors', body, as);
  expect([200, 201]).toContain(response.status);
  return { status: response.status, ...((await response.json()) as CompetitorAddedResponse) };
}

async function change(id: string, body: unknown): Promise<CompetitorDetail> {
  const response = await send('PATCH', `/api/competitors/${id}`, body);
  expect(response.status).toBe(200);
  return ((await response.json()) as CompetitorResponse).competitor;
}

async function watchlist(as: SignedInUser = user): Promise<CompetitorSummary[]> {
  const response = await send('GET', '/api/competitors', undefined, as);
  expect(response.status).toBe(200);
  return ((await response.json()) as CompetitorListResponse).competitors;
}

/** Whether a refresh would pick the competitor up now: it is active and its next run is not in the future. */
function isDue(competitor: CompetitorSummary): boolean {
  return competitor.state === 'active' && competitor.nextRunAt !== null && competitor.nextRunAt <= Date.now();
}

/** The list requests the fake got for stopped creatives. */
function stoppedReads() {
  return fake.requests.filter((request) => request.query.active_status === 'inactive');
}

function searches() {
  return fake.requests.filter((request) => request.query.q !== undefined);
}

function withoutLinks(records: RawRecord[]): RawRecord[] {
  for (const record of records) (record.snapshot as RawRecord).link_url = null;
  return records;
}

describe('previewing a competitor', () => {
  it('shows the page name, the live total and an estimate for a page id, and creates nothing', async () => {
    const found = await preview({ page: FIXTURE_PAGE_ID });

    expect(found).toEqual({
      page: {
        id: FIXTURE_PAGE_ID,
        name: 'Fixture Trail Co',
        profileUrl: 'https://www.facebook.com/fixture-trail-co-example/',
      },
      storeDomain: 'fixture-trail.example',
      proposed: 'store',
      country: 'ALL',
      loadStoppedCreatives: true,
      liveCreatives: 5,
      stoppedCreatives: 2,
      // One credit for the 5 live creatives and 2 for each of the 4 products
      // they link to, then one more for the stopped list on the first load.
      estimate: { perRun: 9, firstLoad: 10, perMonth: 270, products: 4, refreshIntervalHours: 24 },
      balanceWarning: null,
    });
    expect(await watchlist()).toEqual([]);
  });

  it('reads the page id out of an Ad Library address', async () => {
    const found = await preview({
      page: `https://www.facebook.com/ads/library/?active_status=active&country=ALL&view_all_page_id=${FIXTURE_PAGE_ID}`,
    });

    expect(found.page?.id).toBe(FIXTURE_PAGE_ID);
    expect(searches()).toEqual([]);
  });

  it('shows a first load of at least 106 credits for a page with 60 live and 1,000 stopped creatives', async () => {
    fake.setPage(NORTH_PEAK, {
      live: rawCreatives(60, northPeak),
      stopped: rawCreatives(1000, { ...northPeak, active: false, firstId: 870000000001 }),
    });

    const found = await preview({ page: NORTH_PEAK });

    expect(found).toMatchObject({ liveCreatives: 60, stoppedCreatives: 1000 });
    expect(found.estimate?.firstLoad).toBeGreaterThanOrEqual(106);
  });

  it('scales the products on the first 30 creatives up to the live total', async () => {
    // Every creative links to a product of its own, so the 30 that are read
    // show 30 products and the 60 that run are taken to show 60.
    fake.setPage(NORTH_PEAK, {
      live: rawCreatives(60, northPeak),
      stopped: rawCreatives(1000, { ...northPeak, active: false, firstId: 870000000001 }),
    });

    const found = await preview({ page: NORTH_PEAK });

    expect(found.estimate).toEqual({
      perRun: 6 + 60 * 2,
      firstLoad: 6 + 60 * 2 + 100,
      perMonth: (6 + 60 * 2) * 30,
      products: 60,
      refreshIntervalHours: 24,
    });
  });

  it('reads 30 live creatives and one stopped creative, whatever the page holds', async () => {
    fake.setPage(NORTH_PEAK, {
      live: rawCreatives(60, northPeak),
      stopped: rawCreatives(1000, { ...northPeak, active: false, firstId: 870000000001 }),
    });

    await preview({ page: NORTH_PEAK, country: 'gb' });

    const lists = fake.requests.filter((request) => request.route === 'list');
    expect(lists.map((request) => request.query)).toMatchObject([
      { page_id: NORTH_PEAK, active_status: 'active', limit: '30', country: 'GB' },
      { page_id: NORTH_PEAK, active_status: 'inactive', limit: '1', country: 'GB' },
    ]);
    // The details of the page are read by a refresh, and the lookup asks for none.
    for (const request of fake.requests) expect(request.query).not.toHaveProperty('include_page_info');
  });

  it('makes no request for the stopped list when that load is off', async () => {
    const found = await preview({ page: FIXTURE_PAGE_ID, loadStoppedCreatives: false });

    expect(stoppedReads()).toEqual([]);
    expect(found).toMatchObject({ loadStoppedCreatives: false, liveCreatives: 5, stoppedCreatives: null });
    expect(found.estimate).toMatchObject({ perRun: 9, firstLoad: 9 });
  });

  it('resolves a facebook.com address to the page with that profile address, with one search', async () => {
    fake.setSearch('fixture-trail-co-example', [
      // A search by name also finds pages that only mention it.
      rawCreative({ id: '880000000900', pageId: '700100200777', pageName: 'Gear Outlet' }),
      ...fake.page(FIXTURE_PAGE_ID).live,
    ]);

    const found = await preview({ page: 'https://www.facebook.com/fixture-trail-co-example' });

    expect(found.page).toMatchObject({ id: FIXTURE_PAGE_ID, name: 'Fixture Trail Co' });
    expect(found.liveCreatives).toBe(5);
    expect(searches().map((request) => request.query.q)).toEqual(['fixture-trail-co-example']);
  });

  it('asks for the Ad Library address when no page has the facebook.com address given', async () => {
    fake.setSearch('fixture-trail', fake.page(FIXTURE_PAGE_ID).live);

    const answer = await refusal(
      await send('POST', '/api/competitors/preview', { page: 'https://www.facebook.com/fixture-trail/' }),
    );

    expect(answer).toMatchObject({ status: 422, code: 'PAGE_NOT_FOUND' });
    expect(answer.message).toContain('Ad Library');
    expect(searches()).toHaveLength(1);
  });

  it('proposes the domain most of the creatives link to as the store of a page', async () => {
    fake.setPage(NORTH_PEAK, {
      live: [
        rawCreative({ ...northPeak, id: '880000000001', linkUrl: 'https://linktree.example/north-peak' }),
        rawCreative({ ...northPeak, id: '880000000002', linkUrl: 'https://www.north-peak.example/products/pack' }),
        rawCreative({ ...northPeak, id: '880000000003', linkUrl: 'https://north-peak.example/collections/new' }),
        rawCreative({ ...northPeak, id: '880000000004', linkUrl: 'https://north-peak.example/' }),
      ],
    });

    const found = await preview({ page: NORTH_PEAK });

    expect(found).toMatchObject({ storeDomain: 'north-peak.example', proposed: 'store' });
  });

  it('proposes the page whose creatives link to a store address, with one search for the brand word', async () => {
    const live = rawCreatives(3, { ...northPeak, linkUrl: 'https://north-peak.example/products/pack' });
    fake.setPage(NORTH_PEAK, { live });
    fake.setSearch('north-peak', [
      rawCreative({
        id: '880000000900',
        pageId: '700100200777',
        pageName: 'Gear Outlet',
        linkUrl: 'https://gear-outlet.example/products/north-peak-pack',
      }),
      ...live,
    ]);

    const found = await preview({ store: 'https://www.north-peak.example/collections/all' });

    expect(found).toMatchObject({
      page: { id: NORTH_PEAK, name: 'North Peak' },
      storeDomain: 'north-peak.example',
      proposed: 'page',
      liveCreatives: 3,
      estimate: { perRun: 3, firstLoad: 4 },
    });
    expect(searches().map((request) => request.query.q)).toEqual(['north-peak']);
  });

  it('proposes nothing for a store address that no page links to', async () => {
    fake.setSearch('quiet-shop', rawCreatives(2, { linkUrl: 'https://fixture-trail.example/' }));

    const found = await preview({ store: 'quiet-shop.example' });

    expect(found).toEqual({
      page: null,
      storeDomain: 'quiet-shop.example',
      proposed: null,
      country: 'ALL',
      loadStoppedCreatives: true,
      liveCreatives: null,
      stoppedCreatives: null,
      estimate: null,
      balanceWarning: null,
    });
  });

  it('proposes nothing when a store address and a page are both given', async () => {
    const found = await preview({ page: FIXTURE_PAGE_ID, store: 'elsewhere.example' });

    expect(found).toMatchObject({ page: { id: FIXTURE_PAGE_ID }, storeDomain: 'elsewhere.example', proposed: null });
    expect(searches()).toEqual([]);
  });

  it('warns with both numbers when the balance is lower than the first load', async () => {
    fake.setPage(NORTH_PEAK, {
      live: rawCreatives(60, northPeak),
      stopped: rawCreatives(1000, { ...northPeak, active: false, firstId: 870000000001 }),
    });
    fake.balance = 100;

    const found = await preview({ page: NORTH_PEAK });

    // The preview itself cost 4 credits: 3 for the live read and 1 for the stopped total.
    expect(found.balanceWarning).toEqual({ balance: 96, firstLoad: 226 });
  });

  it('creates nothing and says the account is out of credits when a read is refused for that', async () => {
    fake.balance = 0;

    const answer = await refusal(await send('POST', '/api/competitors/preview', { page: FIXTURE_PAGE_ID }));

    expect(answer).toMatchObject({ status: 402, code: 'OUT_OF_CREDITS', needed: 3, balance: 0 });
    expect(await watchlist()).toEqual([]);
  });

  it('says the key was refused when the data source turns it down', async () => {
    fake.failNext('key_refused');

    const answer = await refusal(await send('POST', '/api/competitors/preview', { page: FIXTURE_PAGE_ID }));

    expect(answer).toMatchObject({ status: 409, code: 'KEY_REFUSED' });
  });

  it('says the key is missing for a workspace that has none, and asks the data source nothing', async () => {
    test.cleanup();
    await start({}, false);

    const answer = await refusal(await send('POST', '/api/competitors/preview', { page: FIXTURE_PAGE_ID }));

    expect(answer).toMatchObject({ status: 409, code: 'KEY_MISSING' });
    expect(fake.requests).toEqual([]);
  });

  it('says there is nothing to match when neither a store address nor a page is given', async () => {
    const answer = await refusal(await send('POST', '/api/competitors/preview', { country: 'US' }));

    expect(answer).toMatchObject({ status: 422, code: 'NOTHING_TO_MATCH' });
    expect(fake.requests).toEqual([]);
  });

  it('turns down a request with a field it cannot read, before it asks the data source anything', async () => {
    const answer = await refusal(
      await send('POST', '/api/competitors/preview', { page: FIXTURE_PAGE_ID, country: 'Germany' }),
    );

    expect(answer).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect(answer.message).toContain('country');
    expect(fake.requests).toEqual([]);
  });

  it('writes every request it made to the usage ledger, with the user as actor', async () => {
    fake.setSearch('fixture-trail-co-example', fake.page(FIXTURE_PAGE_ID).live);

    await preview({ page: 'facebook.com/fixture-trail-co-example' });

    const rows = test.deps.db.select().from(usageEntry).where(eq(usageEntry.workspaceId, user.workspaceId)).all();
    // A search, the live read, the stopped total and the account read.
    expect(fake.requests).toHaveLength(4);
    expect(rows.map((row) => String(row.requestId)).sort()).toEqual(
      fake.requests.map((request) => String(request.requestId)).sort(),
    );
    expect(rows.map((row) => row.actorKind)).toEqual(['user', 'user', 'user', 'user']);
    expect(rows.reduce((sum, row) => sum + row.credits, 0)).toBe(fake.creditsCharged);
  });

  it('answers 401 to a request with no session', async () => {
    const response = await send('POST', '/api/competitors/preview', { page: FIXTURE_PAGE_ID }, null);

    expect(response.status).toBe(401);
    expect(fake.requests).toEqual([]);
  });
});

describe('adding a competitor', () => {
  it('saves what the preview found with its first load due, and loads nothing yet', async () => {
    const found = await preview({ page: FIXTURE_PAGE_ID });
    const requestsOfThePreview = fake.requests.length;

    const added = await add({
      pageId: found.page?.id,
      pageName: found.page?.name,
      pageProfileUrl: found.page?.profileUrl,
      store: found.storeDomain,
    });

    expect(added.status).toBe(201);
    expect(added.created).toBe(true);
    expect(added.competitor).toMatchObject({
      name: 'Fixture Trail Co',
      storeDomain: 'fixture-trail.example',
      page: {
        id: FIXTURE_PAGE_ID,
        name: 'Fixture Trail Co',
        profileUrl: 'https://www.facebook.com/fixture-trail-co-example/',
      },
      country: 'ALL',
      state: 'active',
      refreshIntervalHours: 24,
      firstLoadDone: false,
      loadStoppedCreatives: true,
    });
    expect(isDue(added.competitor)).toBe(true);
    expect(fake.requests).toHaveLength(requestsOfThePreview);
    expect((await watchlist()).map((competitor) => competitor.id)).toEqual([added.competitor.id]);
  });

  it('keeps the country and the choice to leave the stopped creatives out', async () => {
    const added = await add({ pageId: NORTH_PEAK, country: 'gb', loadStoppedCreatives: false, name: 'North Peak UK' });

    expect(added.competitor).toMatchObject({ name: 'North Peak UK', country: 'GB', loadStoppedCreatives: false });
  });

  it('returns the first competitor when the same page is added twice', async () => {
    const first = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    const second = await add({ pageId: NORTH_PEAK, pageName: 'North Peak again', store: 'north-peak.example' });

    expect(second.status).toBe(200);
    expect(second.created).toBe(false);
    expect(second.competitor).toEqual(first.competitor);
    expect(await watchlist()).toHaveLength(1);
  });

  it('takes a store address with www., bare or with a path as one identity', async () => {
    const first = await add({ store: 'www.quiet-shop.example' });

    const bare = await add({ store: 'quiet-shop.example' });
    const withPath = await add({ store: 'https://quiet-shop.example/collections/all?sort=new' });

    expect(first.competitor.storeDomain).toBe('quiet-shop.example');
    expect([bare.competitor.id, withPath.competitor.id]).toEqual([first.competitor.id, first.competitor.id]);
    expect([bare.created, withPath.created]).toEqual([false, false]);
    expect(await watchlist()).toHaveLength(1);
  });

  it('saves a store address with no matching page as needing its page, and never due to run', async () => {
    const found = await preview({ store: 'quiet-shop.example' });
    expect(found.page).toBeNull();

    const added = await add({ store: 'quiet-shop.example' });

    expect(added.status).toBe(201);
    expect(added.competitor).toMatchObject({
      name: 'quiet-shop.example',
      storeDomain: 'quiet-shop.example',
      page: null,
      state: 'needs_page',
      nextRunAt: null,
    });
    expect(isDue(added.competitor)).toBe(false);
  });

  it('follows a page that no store can be matched to with no store, and takes a store address later', async () => {
    fake.setPage(NORTH_PEAK, { live: withoutLinks(rawCreatives(3, northPeak)) });
    const found = await preview({ page: NORTH_PEAK });
    expect(found).toMatchObject({ page: { id: NORTH_PEAK, name: 'North Peak' }, storeDomain: null, proposed: null });

    const added = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    expect(added.competitor).toMatchObject({ storeDomain: null, state: 'active' });
    expect(isDue(added.competitor)).toBe(true);

    const changed = await change(added.competitor.id, { store: 'https://www.north-peak.example/collections/all' });

    expect(changed.storeDomain).toBe('north-peak.example');
    expect(changed.page?.id).toBe(NORTH_PEAK);
  });

  it('says there is nothing to match when neither a store address nor a page is given', async () => {
    const answer = await refusal(await send('POST', '/api/competitors', { name: 'Nobody' }));

    expect(answer).toMatchObject({ status: 422, code: 'NOTHING_TO_MATCH' });
    expect(await watchlist()).toEqual([]);
  });
});

describe('the watchlist', () => {
  it('shows a workspace its own competitors only', async () => {
    test.cleanup();
    await start(HOSTED);
    const other = await signUp(test.deps);
    const mine = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });
    const theirs = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' }, other);

    expect(theirs.created).toBe(true);
    expect((await watchlist()).map((competitor) => competitor.id)).toEqual([mine.competitor.id]);
    expect((await watchlist(other)).map((competitor) => competitor.id)).toEqual([theirs.competitor.id]);
  });

  it('shows a request with no session the sample competitors, and none of a workspace', async () => {
    const mine = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    const response = await send('GET', '/api/competitors', undefined, null);

    expect(response.status).toBe(200);
    const { competitors } = (await response.json()) as CompetitorListResponse;
    expect(competitors.length).toBeGreaterThan(0);
    expect(competitors.every((competitor) => competitor.isSample)).toBe(true);
    expect(competitors.map((competitor) => competitor.id)).not.toContain(mine.competitor.id);
  });
});

describe('changing a competitor', () => {
  it('changes the name, the country and the refresh interval', async () => {
    const { competitor } = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    const changed = await change(competitor.id, { name: 'North Peak UK', country: 'gb', refreshIntervalHours: 12 });

    expect(changed).toEqual({
      ...competitor,
      name: 'North Peak UK',
      country: 'GB',
      refreshIntervalHours: 12,
      nextRunAt: expect.any(Number),
    });
    const read = await send('GET', `/api/competitors/${competitor.id}`);
    expect(((await read.json()) as CompetitorResponse).competitor).toEqual(changed);
  });

  /** A competitor whose first load is done and whose next run is a day away. */
  async function loadedCompetitor(): Promise<CompetitorDetail> {
    const { competitor } = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });
    test.deps.db
      .update(competitorTable)
      .set({ firstLoadDone: true, nextRunAt: Date.now() + 24 * 60 * 60 * 1000 })
      .where(eq(competitorTable.id, competitor.id))
      .run();
    return competitor;
  }

  it('makes the next run a first load again, due now, when the country changes', async () => {
    const competitor = await loadedCompetitor();

    const changed = await change(competitor.id, { country: 'de' });

    expect(changed).toMatchObject({ country: 'DE', firstLoadDone: false });
    expect(isDue(changed)).toBe(true);
  });

  it('keeps the first load done and the next run where it was when the country stays the same', async () => {
    const competitor = await loadedCompetitor();

    const changed = await change(competitor.id, { country: 'all', name: 'North Peak everywhere' });

    expect(changed).toMatchObject({ country: 'ALL', firstLoadDone: true });
    expect(isDue(changed)).toBe(false);
  });

  it('gives a paused competitor no next run when its country changes', async () => {
    const competitor = await loadedCompetitor();
    await change(competitor.id, { paused: true });

    const changed = await change(competitor.id, { country: 'de' });

    expect(changed).toMatchObject({ state: 'paused', nextRunAt: null, firstLoadDone: false });
  });

  it('makes a paused competitor not due, and a resumed one due again', async () => {
    const { competitor } = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    const paused = await change(competitor.id, { paused: true });

    expect(paused.state).toBe('paused');
    expect(isDue(paused)).toBe(false);
    expect(paused.nextRunAt).toBeNull();

    const resumed = await change(competitor.id, { paused: false });

    expect(resumed.state).toBe('active');
    expect(isDue(resumed)).toBe(true);
  });

  it('makes a competitor that needed its page active and due when the page is added', async () => {
    const { competitor } = await add({ store: 'quiet-shop.example' });

    const changed = await change(competitor.id, {
      pageId: NORTH_PEAK,
      pageName: 'North Peak',
      pageProfileUrl: 'https://www.facebook.com/north-peak-example/',
    });

    expect(changed).toMatchObject({
      storeDomain: 'quiet-shop.example',
      page: { id: NORTH_PEAK, name: 'North Peak', profileUrl: 'https://www.facebook.com/north-peak-example/' },
      state: 'active',
    });
    expect(isDue(changed)).toBe(true);
  });

  it('refuses a page that another competitor on the watchlist follows', async () => {
    await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });
    const { competitor } = await add({ store: 'quiet-shop.example' });

    const answer = await refusal(await send('PATCH', `/api/competitors/${competitor.id}`, { pageId: NORTH_PEAK }));

    expect(answer).toMatchObject({ status: 409, code: 'ALREADY_TRACKED' });
    expect((await watchlist()).find((entry) => entry.id === competitor.id)).toMatchObject({ state: 'needs_page' });
  });

  it('refuses to swap the page of a competitor for another', async () => {
    const { competitor } = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });

    const answer = await refusal(
      await send('PATCH', `/api/competitors/${competitor.id}`, { pageId: FIXTURE_PAGE_ID }),
    );

    expect(answer).toMatchObject({ status: 409, code: 'PAGE_ALREADY_SET' });
    expect((await watchlist())[0]?.page?.id).toBe(NORTH_PEAK);
  });
});

describe('removing a competitor', () => {
  it('deletes it with its history, and its id then answers 404', async () => {
    const { competitor } = await add({ pageId: NORTH_PEAK, pageName: 'North Peak' });
    test.deps.db
      .insert(creative)
      .values({
        competitorId: competitor.id,
        workspaceId: user.workspaceId,
        libraryId: '880000000001',
        state: 'live',
        firstSeenAt: Date.now(),
        lastSeenAt: Date.now(),
      })
      .run();

    const removed = await send('DELETE', `/api/competitors/${competitor.id}`);

    expect(removed.status).toBe(204);
    expect(await refusal(await send('GET', `/api/competitors/${competitor.id}`))).toMatchObject({
      status: 404,
      code: 'NOT_FOUND',
    });
    expect(await watchlist()).toEqual([]);
    expect(test.deps.db.select().from(creative).all()).toEqual([]);
  });
});
