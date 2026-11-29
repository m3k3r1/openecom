// The keyword search of the Discover page: what it holds, how the next ads of
// a search are added to the ones held, and the two requests that change it.
//
// What a search found is kept in the query cache and not in the page, so it is
// still there when the user comes back from another page, and coming back
// sends no request. A search costs credits, so it runs only when asked for.

import { type QueryClient, queryOptions, skipToken } from '@tanstack/react-query';
import { BUNDLED_CREDIT_PRICES, listCredits } from '../../shared/credits';
import type { DiscoverCreative, DiscoverGroup, DiscoverSearchResponse } from '../../shared/types';
import { ApiProblem, api, problemMessage } from './api';

/** How many ads one search reads, and one "Load more" after it. The server reads as many. */
export const SEARCH_SIZE = 30;

/** What one search costs, and one "Load more", by the public price list. */
export const SEARCH_CREDITS = listCredits(SEARCH_SIZE, BUNDLED_CREDIT_PRICES);

/** The oldest start first. A creative with no start date goes last. */
function byStart(a: DiscoverCreative, b: DiscoverCreative): number {
  return (a.startedAt ?? Number.POSITIVE_INFINITY) - (b.startedAt ?? Number.POSITIVE_INFINITY);
}

/**
 * Adds the groups of a later answer to the ones held. The answer to a cursor
 * holds only the creatives of that load, so a page can come back in it.
 *
 * - A page that is held gets the creatives it does not have yet, and its
 *   longest-running ones stay first.
 * - A creative that is held already is dropped, whichever page it comes under.
 * - A page that is new goes after the ones held, in the order the answer gave,
 *   so what the user is reading keeps its place.
 */
export function mergeGroups(held: DiscoverGroup[], more: DiscoverGroup[]): DiscoverGroup[] {
  const seen = new Set(held.flatMap((group) => group.creatives.map((creative) => creative.libraryId)));
  const merged = [...held];
  const placeOf = new Map(held.map((group, index) => [group.page.id, index]));

  for (const group of more) {
    const fresh = group.creatives.filter((creative) => {
      if (seen.has(creative.libraryId)) return false;
      seen.add(creative.libraryId);
      return true;
    });
    if (fresh.length === 0) continue;

    const place = placeOf.get(group.page.id);
    const before = place === undefined ? undefined : merged[place];
    if (place === undefined || before === undefined) {
      placeOf.set(group.page.id, merged.length);
      merged.push({ ...group, creatives: [...fresh].sort(byStart), creativeCount: fresh.length });
      continue;
    }

    const creatives = [...before.creatives, ...fresh].sort(byStart);
    merged[place] = {
      page: {
        id: before.page.id,
        name: before.page.name ?? group.page.name,
        profileUrl: before.page.profileUrl ?? group.page.profileUrl,
      },
      creativeCount: creatives.length,
      domain: before.domain ?? group.domain,
      creatives,
      // The later answer knows the watchlist as it is now.
      tracked: group.tracked,
      competitorId: group.competitorId,
    };
  }
  return merged;
}

/** What a search found so far: the first answer and every "Load more" after it. */
export interface DiscoverResults {
  /** The words and the country the search ran with, which a "Load more" sends again. */
  query: string;
  country: string;
  groups: DiscoverGroup[];
  /** Null when the search has no more ads. */
  nextCursor: string | null;
  /** True when the last "Load more" found its place gone, so the groups are those of a new search from the top. */
  restarted: boolean;
}

/** What the page holds after the answer to a "Load more". */
export function resultsWithMore(held: DiscoverResults, answer: DiscoverSearchResponse): DiscoverResults {
  return {
    query: held.query,
    country: held.country,
    // A search that started again answers from the top, so its groups stand in for the ones held.
    groups: answer.restarted ? answer.groups : mergeGroups(held.groups, answer.groups),
    nextCursor: answer.nextCursor,
    restarted: answer.restarted,
  };
}

/** A request the server turned down, as plain data that can stay in the cache. */
export interface SearchProblem {
  code: string;
  message: string;
  /** With `OUT_OF_CREDITS`: the credits the search needed and the ones the account has. */
  needed: number | null;
  balance: number | null;
}

function problemOf(error: unknown): SearchProblem {
  if (error instanceof ApiProblem) {
    return { code: error.code, message: error.message, needed: error.needed, balance: error.balance };
  }
  return { code: 'UNKNOWN', message: problemMessage(error), needed: null, balance: null };
}

/**
 * Where the Discover page stands. `searching` and `failed` hold no results.
 * `done` holds them, with how its last "Load more" went. `run` numbers the
 * request the state belongs to, so an answer can tell whether it is still
 * the one the page waits for.
 */
export type DiscoverState =
  | { run: number; status: 'searching'; query: string; country: string }
  | { run: number; status: 'failed'; query: string; country: string; problem: SearchProblem }
  | {
      run: number;
      status: 'done';
      results: DiscoverResults;
      loadingMore: boolean;
      moreProblem: SearchProblem | null;
    };

/**
 * The state of the Discover page, or null before the first search. It is
 * never fetched: `startSearch` and `loadMore` write it. It is kept for as
 * long as the app is open.
 */
export const discoverStateQuery = queryOptions<DiscoverState | null>({
  queryKey: ['discover'],
  queryFn: skipToken,
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: Number.POSITIVE_INFINITY,
});

function request(input: { query: string; country: string; cursor?: string }) {
  return api<DiscoverSearchResponse>('/api/discover/search', { body: input });
}

let runs = 0;

/**
 * Writes the outcome of a request, but only while the page still waits for
 * that request. After a sign-out the state is gone, and after a newer search
 * it has another number, and in both cases the late answer is dropped.
 */
function finish(client: QueryClient, run: number, next: DiscoverState): void {
  const key = discoverStateQuery.queryKey;
  if (client.getQueryData(key)?.run === run) client.setQueryData(key, next);
}

/** Runs a search from the top and writes how it went. The results held before are dropped as it starts. */
export async function startSearch(client: QueryClient, input: { query: string; country: string }): Promise<void> {
  const run = ++runs;
  const started: DiscoverState = { run, status: 'searching', ...input };
  client.setQueryData(discoverStateQuery.queryKey, started);

  let next: DiscoverState;
  try {
    const answer = await request(input);
    next = {
      run,
      status: 'done',
      results: { ...input, groups: answer.groups, nextCursor: answer.nextCursor, restarted: false },
      loadingMore: false,
      moreProblem: null,
    };
  } catch (error) {
    next = { run, status: 'failed', ...input, problem: problemOf(error) };
  }
  finish(client, run, next);
}

/** Loads the ads that follow the ones held. A load that fails keeps what is held and says why. */
export async function loadMore(client: QueryClient): Promise<void> {
  const before = client.getQueryData(discoverStateQuery.queryKey);
  if (before?.status !== 'done' || before.loadingMore) return;
  const { results } = before;
  const cursor = results.nextCursor;
  if (cursor === null) return;

  const run = ++runs;
  const loading: DiscoverState = { run, status: 'done', results, loadingMore: true, moreProblem: null };
  client.setQueryData(discoverStateQuery.queryKey, loading);

  let next: DiscoverState;
  try {
    const answer = await request({ query: results.query, country: results.country, cursor });
    next = { run, status: 'done', results: resultsWithMore(results, answer), loadingMore: false, moreProblem: null };
  } catch (error) {
    next = { run, status: 'done', results, loadingMore: false, moreProblem: problemOf(error) };
  }
  finish(client, run, next);
}
