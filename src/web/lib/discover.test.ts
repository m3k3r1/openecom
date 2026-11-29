import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiError, DiscoverCreative, DiscoverGroup, DiscoverSearchResponse } from '../../shared/types';
import {
  type DiscoverResults,
  discoverStateQuery,
  loadMore,
  mergeGroups,
  resultsWithMore,
  startSearch,
} from './discover';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 12);

function creative(libraryId: string, daysRunning: number | null): DiscoverCreative {
  return {
    libraryId,
    startedAt: daysRunning === null ? null : NOW - daysRunning * DAY_MS,
    text: `Text of ${libraryId}`,
    title: `Title of ${libraryId}`,
    links: [],
    imageUrl: null,
  };
}

function group(pageId: string, creatives: DiscoverCreative[], overrides: Partial<DiscoverGroup> = {}): DiscoverGroup {
  return {
    page: { id: pageId, name: `Page ${pageId}`, profileUrl: null },
    creativeCount: creatives.length,
    domain: `${pageId}.example`,
    creatives,
    tracked: false,
    competitorId: null,
    ...overrides,
  };
}

function ids(groups: DiscoverGroup[]): Record<string, string[]> {
  return Object.fromEntries(groups.map((one) => [one.page.id, one.creatives.map((entry) => entry.libraryId)]));
}

describe('adding the next ads of a search to the ones held', () => {
  it('adds the ads of an advertiser that is held to its group, with the longest-running first', () => {
    const held = [group('a', [creative('a1', 90), creative('a2', 10)])];
    const merged = mergeGroups(held, [group('a', [creative('a4', 5), creative('a3', 200)])]);

    expect(ids(merged)).toEqual({ a: ['a3', 'a1', 'a2', 'a4'] });
    expect(merged[0]?.creativeCount).toBe(4);
  });

  it('drops an ad that is held already, so no ad shows twice', () => {
    const held = [group('a', [creative('a1', 90), creative('a2', 10)]), group('b', [creative('b1', 40)])];
    const merged = mergeGroups(held, [
      group('a', [creative('a2', 10), creative('a3', 3)]),
      group('b', [creative('b1', 40)]),
    ]);

    expect(ids(merged)).toEqual({ a: ['a1', 'a2', 'a3'], b: ['b1'] });
    expect(merged.map((one) => one.creativeCount)).toEqual([3, 1]);
  });

  it('puts an advertiser that is new after the ones held, which keep their places', () => {
    const held = [group('a', [creative('a1', 30)]), group('b', [creative('b1', 20)])];
    // The new advertiser runs an older ad than the ones held, and still comes after them.
    const merged = mergeGroups(held, [group('c', [creative('c1', 400)]), group('b', [creative('b2', 300)])]);

    expect(merged.map((one) => one.page.id)).toEqual(['a', 'b', 'c']);
    expect(ids(merged)).toEqual({ a: ['a1'], b: ['b2', 'b1'], c: ['c1'] });
  });

  it('leaves out an advertiser whose ads are all held already', () => {
    const held = [group('a', [creative('a1', 30)])];
    // The same ad came back under its page, and nothing else.
    const merged = mergeGroups(held, [group('a', [creative('a1', 30)])]);
    expect(merged).toEqual(held);
  });

  it('keeps an ad with no start date after the dated ones', () => {
    const merged = mergeGroups([group('a', [creative('a1', null)])], [group('a', [creative('a2', 2)])]);
    expect(ids(merged)).toEqual({ a: ['a2', 'a1'] });
  });

  it('takes the name and the domain the later answer gives when the held group has none', () => {
    const held = [group('a', [creative('a1', 30)], { page: { id: 'a', name: null, profileUrl: null }, domain: null })];
    const merged = mergeGroups(held, [
      group('a', [creative('a2', 2)], { page: { id: 'a', name: 'Named Later', profileUrl: 'https://p.example/a' } }),
    ]);

    expect(merged[0]?.page).toEqual({ id: 'a', name: 'Named Later', profileUrl: 'https://p.example/a' });
    expect(merged[0]?.domain).toBe('a.example');
  });
});

describe('what the page holds after "Load more"', () => {
  const held: DiscoverResults = {
    query: 'bottle',
    country: 'ALL',
    groups: [group('a', [creative('a1', 30)])],
    nextCursor: 'cursor-1',
    restarted: false,
  };

  function answer(overrides: Partial<DiscoverSearchResponse>): DiscoverSearchResponse {
    return { groups: [], nextCursor: null, restarted: false, creditsUsed: 3, ...overrides };
  }

  it('merges the answer of a cursor into the groups and takes its cursor', () => {
    const next = resultsWithMore(held, answer({ groups: [group('b', [creative('b1', 9)])], nextCursor: 'cursor-2' }));

    expect(next.groups.map((one) => one.page.id)).toEqual(['a', 'b']);
    expect(next.nextCursor).toBe('cursor-2');
    expect(next.restarted).toBe(false);
    expect(next).toMatchObject({ query: 'bottle', country: 'ALL' });
  });

  it('replaces the groups when the search started again, and says so', () => {
    const fresh = [group('z', [creative('z1', 5)]), group('a', [creative('a1', 30)])];
    const next = resultsWithMore(held, answer({ groups: fresh, nextCursor: 'cursor-9', restarted: true }));

    // The answer is a new search from the top, so nothing of the held list is merged into it.
    expect(next.groups).toEqual(fresh);
    expect(next.restarted).toBe(true);
    expect(next.nextCursor).toBe('cursor-9');
  });
});

describe('a search and its "Load more", as the page holds them', () => {
  afterEach(() => vi.unstubAllGlobals());

  type Answer = { status: number; body: DiscoverSearchResponse | ApiError };

  /** Answers each search request with the next of `answers`, and keeps what each request sent. */
  function serve(answers: Answer[]): { sent: unknown[] } {
    const sent: unknown[] = [];
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
      sent.push(JSON.parse(String(init.body)));
      const next = answers.shift();
      if (!next) throw new Error('The test has no answer for this request');
      return Response.json(next.body, { status: next.status });
    });
    return { sent };
  }

  function found(groups: DiscoverGroup[], nextCursor: string | null, restarted = false): Answer {
    return { status: 200, body: { groups, nextCursor, restarted, creditsUsed: 3 } };
  }

  const state = (client: QueryClient) => client.getQueryData(discoverStateQuery.queryKey);

  it('holds the groups of a search, and merges the answer of "Load more" with the cursor it was given', async () => {
    const client = new QueryClient();
    const { sent } = serve([
      found([group('a', [creative('a1', 30)])], 'cursor-1'),
      found([group('a', [creative('a1', 30), creative('a2', 4)]), group('b', [creative('b1', 9)])], null),
    ]);

    await startSearch(client, { query: 'bottle', country: 'PT' });
    await loadMore(client);

    expect(sent).toEqual([
      { query: 'bottle', country: 'PT' },
      { query: 'bottle', country: 'PT', cursor: 'cursor-1' },
    ]);
    const held = state(client);
    expect(held).toMatchObject({ status: 'done', loadingMore: false, moreProblem: null });
    if (held?.status !== 'done') throw new Error('The search did not end');
    expect(ids(held.results.groups)).toEqual({ a: ['a1', 'a2'], b: ['b1'] });
    expect(held.results.nextCursor).toBeNull();

    // With no cursor left there is nothing to load, and no request goes out.
    await loadMore(client);
    expect(sent).toHaveLength(2);
  });

  it('holds the reason and no results when a search is turned down, and the results of the search after it', async () => {
    const client = new QueryClient();
    serve([
      { status: 402, body: { code: 'OUT_OF_CREDITS', message: 'Too few credits.', needed: 3, balance: 0 } },
      found([group('a', [creative('a1', 30)])], null),
    ]);

    await startSearch(client, { query: 'bottle', country: 'ALL' });
    expect(state(client)).toMatchObject({
      status: 'failed',
      query: 'bottle',
      problem: { code: 'OUT_OF_CREDITS', needed: 3, balance: 0 },
    });

    await startSearch(client, { query: 'bottle', country: 'ALL' });
    expect(state(client)).toMatchObject({ status: 'done', results: { query: 'bottle', groups: [{ page: { id: 'a' } }] } });
  });

  it('keeps what is held when "Load more" is turned down, with the reason', async () => {
    const client = new QueryClient();
    serve([
      found([group('a', [creative('a1', 30)])], 'cursor-1'),
      { status: 402, body: { code: 'OUT_OF_CREDITS', message: 'Too few credits.', needed: 3, balance: 1 } },
    ]);

    await startSearch(client, { query: 'bottle', country: 'ALL' });
    await loadMore(client);

    const held = state(client);
    if (held?.status !== 'done') throw new Error('The results were dropped');
    expect(ids(held.results.groups)).toEqual({ a: ['a1'] });
    expect(held.results.nextCursor).toBe('cursor-1');
    expect(held.moreProblem).toMatchObject({ code: 'OUT_OF_CREDITS', balance: 1 });
    expect(held.loadingMore).toBe(false);
  });

  it('drops an answer that comes after the state was cleared, as a sign-out does', async () => {
    const client = new QueryClient();
    let answer: (response: Response) => void = () => {};
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));

    const running = startSearch(client, { query: 'bottle', country: 'ALL' });
    expect(state(client)).toMatchObject({ status: 'searching', query: 'bottle' });
    await client.resetQueries();
    answer(Response.json(found([group('a', [creative('a1', 30)])], null).body));
    await running;

    expect(state(client)).toBeUndefined();
  });

  it('drops the answer of an older search when a newer one has started', async () => {
    const client = new QueryClient();
    const waiting: ((response: Response) => void)[] = [];
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => waiting.push(resolve)));

    const first = startSearch(client, { query: 'old words', country: 'ALL' });
    const second = startSearch(client, { query: 'new words', country: 'ALL' });
    waiting[1]?.(Response.json(found([group('n', [creative('n1', 3)])], null).body));
    await second;
    waiting[0]?.(Response.json(found([group('o', [creative('o1', 3)])], null).body));
    await first;

    expect(state(client)).toMatchObject({ status: 'done', results: { query: 'new words', groups: [{ page: { id: 'n' } }] } });
  });
});
