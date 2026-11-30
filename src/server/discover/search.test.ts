import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createFakeVexqo,
  FAKE_API_KEY,
  type FakeVexqo,
  type RawRecord,
  rawCreative,
  rawCreatives,
} from '../../../test/fake-vexqo';
import { createTestDeps, giveVexqoKey, type SignedInUser, signUp, type TestDeps } from '../../../test/helpers';
import { listCredits } from '../../shared/credits';
import type { ApiError, CompetitorAddedResponse, DiscoverSearchResponse } from '../../shared/types';
import { createApp } from '../app';
import { usageEntry } from '../db/schema';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example', VEXQO_API_KEY: FAKE_API_KEY };

const KEYWORD = 'trail pack';

// A start time, in seconds since 1970, a number of days before the newest one.
const NEWEST = 1_792_652_400;
const daysBefore = (days: number) => NEWEST - days * 86_400;

let test: TestDeps;
let fake: FakeVexqo;
let app: ReturnType<typeof createApp>;
let user: SignedInUser;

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

async function send(path: string, body: unknown, as: SignedInUser | null = user): Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers: { ...as?.headers, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function search(body: unknown, as: SignedInUser | null = user): Promise<DiscoverSearchResponse> {
  const response = await send('/api/discover/search', body, as);
  expect(response.status).toBe(200);
  return (await response.json()) as DiscoverSearchResponse;
}

/** The answer of a request that was turned down. */
async function refusal(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

function listReads() {
  return fake.requests.filter((request) => request.route === 'list');
}

interface PageSpec {
  pageId: string;
  pageName: string;
  /** For each creative, the days before the newest start that it started, and the address it leads to. */
  creatives: { daysAgo: number; link?: string }[];
}

/** The records of several pages, in the order given, with library ids that count up. */
function recordsOf(pages: PageSpec[], firstId = 880000000001): RawRecord[] {
  let next = firstId;
  return pages.flatMap((page) =>
    page.creatives.map((creative) =>
      rawCreative({
        id: String(next++),
        pageId: page.pageId,
        pageName: page.pageName,
        start: daysBefore(creative.daysAgo),
        linkUrl: creative.link,
      }),
    ),
  );
}

// 30 creatives from four pages, mixed so that neither the page order nor the
// start order of the records is the order of the answer.
const FOUR_PAGES: PageSpec[] = [
  {
    pageId: '700000000001',
    pageName: 'Alder Outdoors',
    creatives: [{ daysAgo: 20 }, { daysAgo: 90 }, { daysAgo: 5 }, { daysAgo: 40 }, { daysAgo: 12 }],
  },
  {
    pageId: '700000000002',
    pageName: 'Birch Supply',
    creatives: Array.from({ length: 12 }, (_, index) => ({ daysAgo: 100 + index })),
  },
  {
    pageId: '700000000003',
    pageName: 'Cedar Camp',
    creatives: Array.from({ length: 8 }, (_, index) => ({ daysAgo: 300 - index * 10 })),
  },
  {
    pageId: '700000000004',
    pageName: 'Dune Gear',
    creatives: Array.from({ length: 5 }, (_, index) => ({ daysAgo: 1 + index })),
  },
];

describe('searching for brands by keyword', () => {
  it('groups 30 creatives from four pages, each group oldest first and the groups by their longest-running creative', async () => {
    fake.setSearch(KEYWORD, recordsOf(FOUR_PAGES));

    const answer = await search({ query: KEYWORD });

    expect(answer.groups.map((group) => group.page.name)).toEqual([
      'Cedar Camp', // 300 days
      'Birch Supply', // 111 days
      'Alder Outdoors', // 90 days
      'Dune Gear', // 5 days
    ]);
    expect(answer.groups.map((group) => group.creativeCount)).toEqual([8, 12, 5, 5]);
    expect(answer.groups.map((group) => group.page.id)).toEqual([
      '700000000003',
      '700000000002',
      '700000000001',
      '700000000004',
    ]);

    const alder = answer.groups.find((group) => group.page.name === 'Alder Outdoors');
    expect(alder?.creatives.map((creative) => creative.startedAt)).toEqual(
      [90, 40, 20, 12, 5].map((days) => daysBefore(days) * 1000),
    );
    for (const group of answer.groups) {
      const starts = group.creatives.map((creative) => creative.startedAt ?? Number.POSITIVE_INFINITY);
      expect(starts).toEqual([...starts].sort((a, b) => a - b));
      expect(group.creatives).toHaveLength(group.creativeCount);
    }
    expect(answer.groups.flatMap((group) => group.creatives)).toHaveLength(30);

    // The request asked for the 30 that a search answers by default, in all countries.
    expect(listReads()).toHaveLength(1);
    expect(listReads()[0]?.query).toMatchObject({ q: KEYWORD, country: 'ALL', limit: '30' });
  });

  it('gives each group the name and profile address of its page', async () => {
    fake.setSearch(KEYWORD, recordsOf([FOUR_PAGES[3] as PageSpec]));

    const answer = await search({ query: KEYWORD });

    expect(answer.groups[0]?.page).toEqual({
      id: '700000000004',
      name: 'Dune Gear',
      profileUrl: 'https://www.facebook.com/page-700000000004-example/',
    });
  });

  it('puts a creative with no start date after those that have one, and passes the country on', async () => {
    const records = recordsOf([{ pageId: '700000000001', pageName: 'Alder Outdoors', creatives: [{ daysAgo: 3 }] }]);
    const noStart = rawCreative({ id: '880000000099', pageId: '700000000001', pageName: 'Alder Outdoors' });
    delete noStart.start_date;
    delete noStart.start_date_formatted;
    fake.setSearch(KEYWORD, [noStart, ...records]);

    const answer = await search({ query: KEYWORD, country: 'de' });

    expect(answer.groups[0]?.creatives.map((creative) => creative.libraryId)).toEqual(['880000000001', '880000000099']);
    expect(answer.groups[0]?.creatives[1]?.startedAt).toBeNull();
    expect(listReads()[0]?.query.country).toBe('DE');
  });

  it('marks a page the workspace tracks, with the competitor id, and not a page it does not', async () => {
    fake.setSearch(KEYWORD, recordsOf(FOUR_PAGES));
    const added = await send('/api/competitors', { pageId: '700000000002', pageName: 'Birch Supply' });
    const { competitor } = (await added.json()) as CompetitorAddedResponse;

    const answer = await search({ query: KEYWORD });

    const tracked = Object.fromEntries(
      answer.groups.map((group) => [group.page.name, { tracked: group.tracked, competitorId: group.competitorId }]),
    );
    expect(tracked).toEqual({
      'Cedar Camp': { tracked: false, competitorId: null },
      'Birch Supply': { tracked: true, competitorId: competitor.id },
      'Alder Outdoors': { tracked: false, competitorId: null },
      'Dune Gear': { tracked: false, competitorId: null },
    });
  });

  it("does not mark a page that only another workspace tracks", async () => {
    test.cleanup();
    await start(HOSTED);
    const other = await signUp(test.deps);
    fake.setSearch(KEYWORD, recordsOf(FOUR_PAGES));
    const theirs = await send('/api/competitors', { pageId: '700000000002', pageName: 'Birch Supply' }, other);
    expect(theirs.status).toBe(201);

    const mine = await search({ query: KEYWORD });
    const theirsToo = await search({ query: KEYWORD }, other);

    expect(mine.groups.map((group) => group.tracked)).toEqual([false, false, false, false]);
    expect(mine.groups.map((group) => group.competitorId)).toEqual([null, null, null, null]);
    expect(theirsToo.groups.filter((group) => group.tracked).map((group) => group.page.name)).toEqual(['Birch Supply']);
  });

  it('gives each group the domain that most of its creatives lead to', async () => {
    fake.setSearch(
      KEYWORD,
      recordsOf([
        {
          pageId: '700000000001',
          pageName: 'Alder Outdoors',
          creatives: [
            { daysAgo: 30, link: 'https://alder-outdoors.example/products/pack' },
            { daysAgo: 20, link: 'https://www.alder-outdoors.example/products/cap' },
            { daysAgo: 10, link: 'https://linktr.example/alder' },
          ],
        },
        {
          pageId: '700000000002',
          pageName: 'Birch Supply',
          creatives: [{ daysAgo: 5, link: 'not an address' }],
        },
      ]),
    );

    const answer = await search({ query: KEYWORD });

    const domains = Object.fromEntries(answer.groups.map((group) => [group.page.name, group.domain]));
    expect(domains).toEqual({ 'Alder Outdoors': 'alder-outdoors.example', 'Birch Supply': null });
  });

  it('says what the search cost, which for a page of 30 is what the price list gives', async () => {
    fake.setSearch(KEYWORD, rawCreatives(30));

    const answer = await search({ query: KEYWORD });

    expect(answer.creditsUsed).toBe(listCredits(30));
    expect(answer.creditsUsed).toBe(fake.creditsCharged);
  });

  it('answers 200 with no groups when nothing matches', async () => {
    const answer = await search({ query: 'nothing matches this' });

    expect(answer).toEqual({ groups: [], nextCursor: null, restarted: false, creditsUsed: 1 });
  });

  it('records a search of 30 creatives under the user at the credits of the price list', async () => {
    fake.setSearch(KEYWORD, rawCreatives(30));

    await search({ query: KEYWORD });

    const rows = test.deps.db.select().from(usageEntry).where(eq(usageEntry.workspaceId, user.workspaceId)).all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      route: 'creative_search',
      credits: listCredits(30),
      actorKind: 'user',
      agentTokenId: null,
      competitorId: null,
    });
  });
});

describe('loading more results', () => {
  it('gives a cursor when more match, and the cursor returns the next creatives and not the first ones', async () => {
    const records = rawCreatives(75, { pageName: 'Alder Outdoors', pageId: '700000000001' });
    fake.setSearch(KEYWORD, records);

    const first = await search({ query: KEYWORD });
    expect(first.nextCursor).not.toBeNull();
    const second = await search({ query: KEYWORD, cursor: first.nextCursor });

    const libraryIds = (answer: DiscoverSearchResponse) =>
      answer.groups.flatMap((group) => group.creatives.map((creative) => creative.libraryId));
    const firstIds = libraryIds(first);
    const secondIds = libraryIds(second);
    expect(firstIds).toHaveLength(30);
    expect(secondIds).toHaveLength(30);
    expect(secondIds.filter((id) => firstIds.includes(id))).toEqual([]);
    expect(secondIds[0]).toBe('880000000031');
    expect(second.restarted).toBe(false);
    expect(second.nextCursor).not.toBeNull();

    const third = await search({ query: KEYWORD, cursor: second.nextCursor });
    expect(libraryIds(third)).toHaveLength(15);
    expect(third.nextCursor).toBeNull();

    // The follow-up goes to the data source with the cursor and the same search.
    expect(listReads()[1]?.query).toMatchObject({ q: KEYWORD, country: 'ALL', limit: '30', cursor: first.nextCursor });
    // A search names no page, so none of its requests asks for the details of one.
    expect(listReads()).toHaveLength(3);
    for (const request of listReads()) expect(request.query).not.toHaveProperty('include_page_info');
  });

  it('gives no cursor when the 30 creatives are all there is', async () => {
    fake.setSearch(KEYWORD, rawCreatives(30));

    expect((await search({ query: KEYWORD })).nextCursor).toBeNull();
  });

  it('starts the search again from the top when the cursor has expired, and says so', async () => {
    fake.setSearch(KEYWORD, rawCreatives(75));
    const first = await search({ query: KEYWORD });
    fake.failNext('cursor_expired');

    const again = await search({ query: KEYWORD, cursor: first.nextCursor });

    expect(again.restarted).toBe(true);
    expect(again.groups.flatMap((group) => group.creatives.map((creative) => creative.libraryId))[0]).toBe(
      '880000000001',
    );
    expect(again.groups.flatMap((group) => group.creatives)).toHaveLength(30);
    expect(again.nextCursor).not.toBeNull();
    // The refused follow-up cost nothing, and the new search cost a page.
    expect(again.creditsUsed).toBe(listCredits(30));
    expect(listReads().map((request) => request.status)).toEqual([200, 410, 200]);
    expect('cursor' in (listReads()[2]?.query ?? {})).toBe(false);
  });

  it('does not say it restarted for a search that went on from its cursor', async () => {
    fake.setSearch(KEYWORD, rawCreatives(75));
    const first = await search({ query: KEYWORD });

    expect((await search({ query: KEYWORD, cursor: first.nextCursor })).restarted).toBe(false);
  });
});

describe('searches that are turned down', () => {
  it('answers out of credits with the amount needed and the balance, and no groups', async () => {
    fake.setSearch(KEYWORD, rawCreatives(30));
    fake.balance = 2;

    const response = await send('/api/discover/search', { query: KEYWORD });

    const answer = await refusal(response);
    expect(answer).toMatchObject({ status: 402, code: 'OUT_OF_CREDITS', needed: 3, balance: 2 });
    expect(answer).not.toHaveProperty('groups');
  });

  it('answers key refused when the data source refuses the key', async () => {
    fake.failNext('key_refused');

    expect(await refusal(await send('/api/discover/search', { query: KEYWORD }))).toMatchObject({
      status: 409,
      code: 'KEY_REFUSED',
    });
  });

  it('answers key missing for a workspace with no key, and sends no request', async () => {
    test.cleanup();
    await start({}, false);

    expect(await refusal(await send('/api/discover/search', { query: KEYWORD }))).toMatchObject({
      status: 409,
      code: 'KEY_MISSING',
    });
    expect(fake.requests).toEqual([]);
  });

  it('refuses an empty keyword and one of 101 characters, and sends no request', async () => {
    for (const query of ['', '   ']) {
      expect(await refusal(await send('/api/discover/search', { query }))).toMatchObject({
        status: 400,
        code: 'INVALID_REQUEST',
      });
    }
    expect(await refusal(await send('/api/discover/search', { query: 'a'.repeat(101) }))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
    expect(await refusal(await send('/api/discover/search', {}))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
    expect(await refusal(await send('/api/discover/search', { query: KEYWORD, country: 'Germany' }))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
    expect(fake.requests).toEqual([]);
  });

  it('accepts a keyword of exactly 100 characters', async () => {
    const response = await send('/api/discover/search', { query: 'a'.repeat(100) });

    expect(response.status).toBe(200);
    expect(listReads()).toHaveLength(1);
  });

  it('answers 401 to a request with no session, and sends no request', async () => {
    const response = await send('/api/discover/search', { query: KEYWORD }, null);

    expect(response.status).toBe(401);
    expect(fake.requests).toEqual([]);
  });
});
