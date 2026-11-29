// Discovery by keyword: one search reads up to 30 running creatives that match
// a word and groups them by the page that runs them, so a user sees which
// brands advertise for that word and for how long.
//
// A search costs credits and is recorded under `actor`. It saves nothing: a
// result is added to the watchlist through the preview and add routes of
// the competitors, with the page id.

import { and, eq, inArray } from 'drizzle-orm';
import { dataSourceName } from '../../shared/name';
import type {
  ApiErrorCode,
  DiscoverCreative,
  DiscoverGroup,
  DiscoverSearchResponse,
  PageSummary,
} from '../../shared/types';
import type { Database } from '../db/client';
import { competitor } from '../db/schema';
import { mostLinkedDomain } from '../tracker/matching';
import { CursorExpiredError } from '../vexqo/errors';
import type { VexqoProvider } from '../vexqo/provider';
import type { Actor, Creative, RequestContext } from '../vexqo/types';

/** How many creatives one search reads. The load of a cursor reads as many. */
export const SEARCH_PAGE_SIZE = 30;

// The data source takes a search text of 100 characters at most.
const MAX_KEYWORD_CHARACTERS = 100;

// The data source takes a cursor of 2 to 4,200 characters.
const MIN_CURSOR_CHARACTERS = 2;
const MAX_CURSOR_CHARACTERS = 4200;

const COUNTRY = /^(?:all|[a-z]{2})$/i;

/** The reasons this file turns a request down. Each is a code of the API. */
export type DiscoverErrorCode = Extract<ApiErrorCode, 'INVALID_REQUEST' | 'KEY_MISSING' | 'SUBSCRIPTION_REQUIRED'>;

/** A request the user can put right. The message is written for the user. */
export class DiscoverError extends Error {
  readonly code: DiscoverErrorCode;

  constructor(code: DiscoverErrorCode, message: string) {
    super(message);
    this.name = 'DiscoverError';
    this.code = code;
  }
}

export interface DiscoverInput {
  /** The word or words to search for, 100 characters at most. */
  query: string;
  /** A two-letter country code, or `ALL`. The default is `ALL`. */
  country?: string | null;
  /**
   * The `nextCursor` of the answer to an earlier search with the same query
   * and country. The search then returns the creatives that follow, and only
   * those. When the cursor is no longer kept, the search starts again from
   * the top and the answer says so with `restarted`.
   */
  cursor?: string | null;
}

/** What the search reads and writes besides its input. */
export interface DiscoverDeps {
  db: Database;
  vexqo: VexqoProvider;
}

function checked(input: DiscoverInput): { query: string; country: string; cursor: string | null } {
  const query = (typeof input.query === 'string' ? input.query : '').trim();
  if (query === '') {
    throw new DiscoverError('INVALID_REQUEST', 'Give a word to search for.');
  }
  // The data source counts characters, so a character outside the basic plane counts once.
  if ([...query].length > MAX_KEYWORD_CHARACTERS) {
    throw new DiscoverError(
      'INVALID_REQUEST',
      `The search text can have ${MAX_KEYWORD_CHARACTERS} characters at most.`,
    );
  }

  const country = (input.country ?? 'ALL').trim();
  if (!COUNTRY.test(country)) {
    throw new DiscoverError('INVALID_REQUEST', 'country must be a two-letter country code or ALL.');
  }

  const cursor = input.cursor ?? null;
  if (cursor !== null && (cursor.length < MIN_CURSOR_CHARACTERS || cursor.length > MAX_CURSOR_CHARACTERS)) {
    throw new DiscoverError('INVALID_REQUEST', 'cursor is not one that a search gave.');
  }
  return { query, country: country.toUpperCase(), cursor };
}

function summaryOf(creative: Creative): DiscoverCreative {
  const first = creative.media[0];
  return {
    libraryId: creative.libraryId,
    startedAt: creative.startedAt,
    text: creative.text,
    title: creative.title,
    links: creative.links,
    imageUrl: first === undefined ? null : first.kind === 'image' ? first.url : first.posterUrl,
  };
}

/** The oldest start first. A creative with no start date goes last. */
function byStart(a: DiscoverCreative, b: DiscoverCreative): number {
  return (a.startedAt ?? Number.POSITIVE_INFINITY) - (b.startedAt ?? Number.POSITIVE_INFINITY);
}

/**
 * The competitors of a workspace by the id of the page they follow. A page
 * can have one competitor in a workspace, and another workspace's never
 * shows here.
 */
function trackedPages(db: Database, workspaceId: string, pageIds: string[]): Map<string, string> {
  if (pageIds.length === 0) return new Map();
  const rows = db
    .select({ id: competitor.id, pageId: competitor.pageId })
    .from(competitor)
    .where(and(eq(competitor.workspaceId, workspaceId), inArray(competitor.pageId, pageIds)))
    .all();
  const tracked = new Map<string, string>();
  for (const row of rows) if (row.pageId !== null) tracked.set(row.pageId, row.id);
  return tracked;
}

/**
 * Groups creatives by their page, each group with its creatives oldest first
 * and the groups ordered by their longest-running creative. A creative that
 * names no page cannot be followed, so it is left out.
 */
function groupByPage(db: Database, workspaceId: string, creatives: Creative[]): DiscoverGroup[] {
  const byPage = new Map<string, Creative[]>();
  for (const creative of creatives) {
    if (creative.pageId === null) continue;
    const group = byPage.get(creative.pageId);
    if (group) group.push(creative);
    else byPage.set(creative.pageId, [creative]);
  }
  const tracked = trackedPages(db, workspaceId, [...byPage.keys()]);

  const groups = [...byPage].map(([pageId, own]): DiscoverGroup => {
    const page: PageSummary = {
      id: pageId,
      name: own.find((creative) => creative.pageName !== null)?.pageName ?? null,
      profileUrl: own.find((creative) => creative.pageProfileUrl !== null)?.pageProfileUrl ?? null,
    };
    const competitorId = tracked.get(pageId) ?? null;
    return {
      page,
      creativeCount: own.length,
      domain: mostLinkedDomain(own),
      creatives: own.map(summaryOf).sort(byStart),
      tracked: competitorId !== null,
      competitorId,
    };
  });

  // Each group's first creative is its oldest, so the groups sort by that one.
  return groups.sort((a, b) => byStart(a.creatives[0] as DiscoverCreative, b.creatives[0] as DiscoverCreative));
}

/**
 * Searches the running creatives for a keyword, 30 at a time, and groups them
 * by page.
 *
 * Throws a `DiscoverError` for input the user can put right, including a
 * workspace with no data source key and a hosted one with no subscription,
 * and the client's own errors, such as `OutOfCreditsError` and
 * `KeyRefusedError`, for a request that failed.
 */
export async function searchByKeyword(
  deps: DiscoverDeps,
  workspaceId: string,
  input: DiscoverInput,
  actor: Actor,
): Promise<DiscoverSearchResponse> {
  const { query, country, cursor } = checked(input);

  const context: RequestContext = { workspaceId, actor };
  const provided = deps.vexqo.clientFor(context);
  if (!provided.ok) {
    throw provided.reason === 'not_subscribed'
      ? new DiscoverError('SUBSCRIPTION_REQUIRED', 'Searching needs an active subscription.')
      : new DiscoverError('KEY_MISSING', `No ${dataSourceName} API key is set, so nothing can be searched.`);
  }
  const { client } = provided;

  let restarted = false;
  let read: Awaited<ReturnType<typeof client.searchCreatives>>;
  try {
    read = await client.searchCreatives(
      { query, country, limit: SEARCH_PAGE_SIZE, cursor: cursor ?? undefined },
      context,
    );
  } catch (error) {
    if (!(error instanceof CursorExpiredError) || cursor === null) throw error;
    // The refused request cost nothing. The search goes back to the top, and
    // the answer says so, since the creatives are not the ones that follow.
    restarted = true;
    read = await client.searchCreatives({ query, country, limit: SEARCH_PAGE_SIZE }, context);
  }

  return {
    groups: groupByPage(deps.db, workspaceId, read.creatives),
    nextCursor: read.nextCursor,
    restarted,
    creditsUsed: read.creditsUsed,
  };
}
