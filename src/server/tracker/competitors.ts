// The watchlist: previewing a competitor before it is added, adding it, and
// changing or removing it afterwards. Every function takes the workspace id
// and filters by it, so a competitor of another workspace is never found.
//
// Adding loads nothing. It marks the first load as due, and the refresh
// picks the competitor up from there.

import { and, asc, count, desc, eq, gte, inArray, isNull, ne, sql } from 'drizzle-orm';
import { dataSourceName } from '../../shared/name';
import type {
  ApiErrorCode,
  CompetitorDetail,
  CompetitorPreview,
  CompetitorSummary,
  CreativePreview,
  PageSummary,
  StaleReason,
  WeekCounts,
} from '../../shared/types';
import { type Database, writeTransaction } from '../db/client';
import { competitor, creative, refreshRun, timelineEvent } from '../db/schema';
import { estimateCredits } from '../usage/estimate';
import type { VexqoProvider } from '../vexqo/provider';
import type { Actor, RequestContext } from '../vexqo/types';
import { creativeSummaries } from './creatives';
import {
  brandWord,
  countProductLinks,
  mostLinkedDomain,
  normaliseStoreAddress,
  pageLinkingTo,
  pageWithProfile,
  parsePageReference,
} from './matching';
import { deleteMediaFiles, forgetUnusedMedia, mediaHashesOf } from './media';

/** How often a new competitor is refreshed. The preview estimates a month at this interval. */
export const DEFAULT_REFRESH_INTERVAL_HOURS = 24;

// A competitor is stale once this many runs in a row did not end complete.
const STALE_AFTER_RUNS = 2;

// The watchlist counts what happened in this much time before it is read.
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// A competitor on the watchlist comes with this many of its newest running creatives.
const NEWEST_CREATIVES = 5;

// The preview reads this many live creatives. They show the page's name, the
// store it links to and a sample of its products, for 3 credits.
const PREVIEW_LIVE_CREATIVES = 30;

/** The reasons this file turns a request down. Each is a code of the API. */
export type CompetitorErrorCode = Extract<
  ApiErrorCode,
  | 'INVALID_REQUEST'
  | 'KEY_MISSING'
  | 'SUBSCRIPTION_REQUIRED'
  | 'PAGE_NOT_FOUND'
  | 'NOTHING_TO_MATCH'
  | 'ALREADY_TRACKED'
  | 'PAGE_ALREADY_SET'
>;

/** A request the user can put right. The message is written for the user. */
export class CompetitorError extends Error {
  readonly code: CompetitorErrorCode;

  constructor(code: CompetitorErrorCode, message: string) {
    super(message);
    this.name = 'CompetitorError';
    this.code = code;
  }
}

type CompetitorRow = typeof competitor.$inferSelect;

/**
 * Why a competitor is stale, or null when it is not. A paused competitor is
 * never stale, because nobody expects it to be up to date. The reason is how
 * the last of the runs that did not end complete ended.
 */
function staleReasonOf(db: Database, row: CompetitorRow): StaleReason | null {
  if (row.state !== 'active' || row.missedRuns < STALE_AFTER_RUNS) return null;
  const last = db
    .select({ state: refreshRun.state })
    .from(refreshRun)
    .where(and(eq(refreshRun.competitorId, row.id), inArray(refreshRun.state, ['partial', 'failed'])))
    .orderBy(desc(refreshRun.startedAt))
    .limit(1)
    .get();
  return last?.state === 'partial' ? 'incomplete' : 'failed';
}

/**
 * A creative that waits for its lookup has no confirmed stop, so it counts
 * as running here, as it does in the list of live creatives.
 */
const stillRunning = ne(creative.state, 'stopped');

/**
 * What the refreshes found for a competitor in the 7 days before `now`, by
 * the day each change happened. What a first load recorded is left out: it
 * was there before the app started to watch.
 */
function weekCountsOf(db: Database, competitorId: string, now: number): WeekCounts {
  const rows = db
    .select({ type: timelineEvent.type, events: count() })
    .from(timelineEvent)
    .where(
      and(
        eq(timelineEvent.competitorId, competitorId),
        gte(timelineEvent.happenedAt, now - WEEK_MS),
        eq(timelineEvent.isBaseline, false),
      ),
    )
    .groupBy(timelineEvent.type)
    .all();
  const of = (type: (typeof rows)[number]['type']) => rows.find((row) => row.type === type)?.events ?? 0;
  return {
    started: of('creative_started'),
    stopped: of('creative_stopped'),
    productChanges: of('price_changed') + of('availability_changed'),
  };
}

/** The running creatives of a competitor that started last, in the order the list of live creatives has. */
function newestCreativesOf(db: Database, competitorId: string): CreativePreview[] {
  const rows = db
    .select()
    .from(creative)
    .where(and(eq(creative.competitorId, competitorId), stillRunning))
    .orderBy(sql`${creative.startedAt} DESC NULLS LAST`, asc(creative.libraryId))
    .limit(NEWEST_CREATIVES)
    .all();
  return creativeSummaries(db, rows).map((one) => ({
    id: one.id,
    title: one.title,
    text: one.text,
    media: one.media[0] ?? null,
  }));
}

function toSummary(db: Database, row: CompetitorRow, now: number): CompetitorSummary {
  const staleReason = staleReasonOf(db, row);
  const live = db
    .select({ creatives: count() })
    .from(creative)
    .where(and(eq(creative.competitorId, row.id), stillRunning))
    .get();
  return {
    id: row.id,
    name: row.name,
    storeDomain: row.storeDomain,
    page: row.pageId === null ? null : { id: row.pageId, name: row.pageName, profileUrl: row.pageProfileUrl },
    country: row.country,
    state: row.state,
    refreshIntervalHours: row.refreshIntervalHours,
    nextRunAt: row.nextRunAt,
    lastSuccessAt: row.lastSuccessAt,
    isStale: staleReason !== null,
    staleReason,
    firstLoadDone: row.firstLoadDone,
    createdAt: row.createdAt,
    // A competitor in the database is always a workspace's own.
    isSample: false,
    liveCreatives: live?.creatives ?? 0,
    lastWeek: weekCountsOf(db, row.id, now),
    newestCreatives: newestCreativesOf(db, row.id),
  };
}

function toDetail(db: Database, row: CompetitorRow, now: number): CompetitorDetail {
  return {
    ...toSummary(db, row, now),
    loadStoppedCreatives: row.loadStoppedCreatives,
    storePlatform: row.storePlatform,
    // Product data is read from Shopify stores only.
    missingProductData: row.storePlatform === 'not_shopify' ? 'store_not_shopify' : null,
  };
}

function findRow(db: Database, workspaceId: string, id: string): CompetitorRow | undefined {
  return db
    .select()
    .from(competitor)
    .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.id, id)))
    .get();
}

function findByPage(db: Database, workspaceId: string, pageId: string): CompetitorRow | undefined {
  return db
    .select()
    .from(competitor)
    .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.pageId, pageId)))
    .get();
}

/** The competitor that is known by this store alone. One that has a page is known by its page. */
function findByStoreAlone(db: Database, workspaceId: string, storeDomain: string): CompetitorRow | undefined {
  return db
    .select()
    .from(competitor)
    .where(
      and(eq(competitor.workspaceId, workspaceId), eq(competitor.storeDomain, storeDomain), isNull(competitor.pageId)),
    )
    .get();
}

function storeDomainOf(address: string): string {
  const domain = normaliseStoreAddress(address);
  if (domain === null) {
    throw new CompetitorError(
      'INVALID_REQUEST',
      'The store address could not be read. Give it as a web address, such as store.com.',
    );
  }
  return domain;
}

function alreadyTracked(what: string): CompetitorError {
  return new CompetitorError('ALREADY_TRACKED', `Another competitor on your watchlist already has this ${what}.`);
}

/**
 * The competitors of a workspace, by name. Each comes with what the last 7
 * days before `now` held for it.
 */
export function listCompetitors(db: Database, workspaceId: string, now: number): CompetitorSummary[] {
  return db
    .select()
    .from(competitor)
    .where(eq(competitor.workspaceId, workspaceId))
    .orderBy(sql`lower(${competitor.name})`, competitor.createdAt)
    .all()
    .map((row) => toSummary(db, row, now));
}

/** One competitor of a workspace as it reads at `now`, or null when the workspace has none with this id. */
export function getCompetitor(db: Database, workspaceId: string, id: string, now: number): CompetitorDetail | null {
  const row = findRow(db, workspaceId, id);
  return row ? toDetail(db, row, now) : null;
}

export interface PreviewInput {
  /** The store's address, in any form a person would type it. */
  store?: string;
  /** The page as its numeric id, the address of its Ad Library page, or its facebook.com address. */
  page?: string;
  /** A two-letter country code in upper case, or `ALL`. */
  country: string;
  loadStoppedCreatives: boolean;
}

/**
 * Looks a competitor up before it is added, and saves nothing. From a store
 * address alone it proposes the page, from a page alone the store, and for a
 * page it counts the creatives and estimates the cost.
 *
 * It costs credits: 3 for the live creatives it reads, 1 for the total of the
 * stopped ones when that load is on, and up to 3 for the one search that a
 * store address alone or a facebook.com address needs. Each request is
 * recorded under `actor`.
 *
 * The balance it warns by is the one the account read gives. On a hosted
 * server that sells subscriptions, that is the workspace's own balance in
 * credits, and not the balance of the server's account.
 *
 * Throws a `CompetitorError` for input the user can put right, and the
 * client's own errors, such as `OutOfCreditsError`, for a request that failed.
 */
export async function previewCompetitor(
  vexqo: VexqoProvider,
  workspaceId: string,
  input: PreviewInput,
  actor: Actor,
): Promise<CompetitorPreview> {
  const { country, loadStoppedCreatives } = input;
  const storeDomain = input.store === undefined ? null : storeDomainOf(input.store);
  const reference = input.page === undefined ? null : parsePageReference(input.page);

  if (input.page !== undefined && reference === null) {
    throw new CompetitorError(
      'PAGE_NOT_FOUND',
      'The page could not be read from that. Give its numeric id, the address of its Ad Library page, ' +
        'or its facebook.com address.',
    );
  }
  if (reference === null && storeDomain === null) {
    throw new CompetitorError('NOTHING_TO_MATCH', 'Give a store address, a page, or both.');
  }

  const context: RequestContext = { workspaceId, actor };
  const provided = vexqo.clientFor(context);
  if (!provided.ok) {
    throw provided.reason === 'not_subscribed'
      ? new CompetitorError('SUBSCRIPTION_REQUIRED', 'Looking a competitor up needs an active subscription.')
      : new CompetitorError('KEY_MISSING', `No ${dataSourceName} API key is set, so nothing can be looked up.`);
  }
  const { client } = provided;

  let page: PageSummary | null = null;
  let proposed: CompetitorPreview['proposed'] = null;

  if (reference?.kind === 'id') {
    page = { id: reference.pageId, name: null, profileUrl: null };
  } else if (reference?.kind === 'profile') {
    // A profile address does not carry the page's id. One search by the name
    // in the address finds creatives of the page, and with them its id.
    const { pathName } = reference;
    const found = pathName === null ? null : await client.searchCreatives({ query: pathName, country }, context);
    page = found && pageWithProfile(found.creatives, reference.address);
    if (!page) {
      throw new CompetitorError(
        'PAGE_NOT_FOUND',
        'No page was found for that facebook.com address. Give the address of its Ad Library page instead.',
      );
    }
  } else if (storeDomain !== null) {
    const found = await client.searchCreatives({ query: brandWord(storeDomain), country }, context);
    page = pageLinkingTo(found.creatives, storeDomain);
    if (page) proposed = 'page';
  }

  if (!page) {
    return {
      page: null,
      storeDomain,
      proposed: null,
      country,
      loadStoppedCreatives,
      liveCreatives: null,
      stoppedCreatives: null,
      estimate: null,
      balanceWarning: null,
    };
  }

  const live = await client.readPageCreatives(
    { pageId: page.id, state: 'live', country, max: PREVIEW_LIVE_CREATIVES },
    context,
  );
  // One stopped creative is enough: the answer carries the total of the list.
  const stopped = loadStoppedCreatives
    ? await client.readPageCreatives({ pageId: page.id, state: 'stopped', country, max: 1 }, context)
    : null;

  const read = [...live.creatives, ...(stopped?.creatives ?? [])];
  const named = read.find((creative) => creative.pageName !== null);
  const withProfile = read.find((creative) => creative.pageProfileUrl !== null);
  page = {
    id: page.id,
    name: page.name ?? named?.pageName ?? null,
    profileUrl: page.profileUrl ?? withProfile?.pageProfileUrl ?? null,
  };

  let store = storeDomain;
  if (store === null) {
    store = mostLinkedDomain(read);
    if (store !== null) proposed = 'store';
  }

  const liveTotal = Math.max(live.totalResults ?? 0, live.creatives.length);
  const stoppedTotal = stopped && Math.max(stopped.totalResults ?? 0, stopped.creatives.length);
  // The products are counted on the creatives that were read, and the rest of
  // the page is taken to link to products at the same rate.
  const products =
    live.creatives.length === 0
      ? 0
      : Math.ceil((countProductLinks(live.creatives) * liveTotal) / live.creatives.length);

  // The account is read last, so the balance is the one left after the reads above.
  const account = await client.readAccount(context);
  const estimate = estimateCredits({
    liveCreatives: liveTotal,
    stoppedCreatives: stoppedTotal ?? 0,
    products,
    loadStoppedCreatives,
    refreshIntervalHours: DEFAULT_REFRESH_INTERVAL_HOURS,
    creditCosts: account.creditCosts,
  });

  return {
    page,
    storeDomain: store,
    proposed,
    country,
    loadStoppedCreatives,
    liveCreatives: liveTotal,
    stoppedCreatives: stoppedTotal,
    estimate: {
      perRun: estimate.perRun,
      firstLoad: estimate.firstLoad,
      perMonth: estimate.perMonth,
      products,
      refreshIntervalHours: DEFAULT_REFRESH_INTERVAL_HOURS,
    },
    balanceWarning:
      account.balance !== null && account.balance < estimate.firstLoad
        ? { balance: account.balance, firstLoad: estimate.firstLoad }
        : null,
  };
}

export interface NewCompetitor {
  /** The store's address, in any form a person would type it. */
  store?: string;
  /** The id of the page, in digits, as a preview returned it. */
  pageId?: string;
  pageName?: string;
  pageProfileUrl?: string;
  /** The name on the watchlist. Without it, the page's name or the store's domain is used. */
  name?: string;
  /** A two-letter country code in upper case, or `ALL`. */
  country: string;
  loadStoppedCreatives: boolean;
  /**
   * Set when an agent token adds the competitor: the token, and the credits
   * its first load is estimated to cost. That load is then recorded under the
   * token, and the credits count against the token's daily limit until the
   * load is done. The caller checks the limit in the same transaction.
   */
  addedBy?: { tokenId: string; firstLoadCredits: number };
}

/**
 * Adds a competitor and marks its first load as due at `now`. A competitor is
 * known by its page when it has one, and by its store's domain otherwise.
 * Adding one that the watchlist has returns that one, unchanged, with
 * `created` false.
 *
 * A store address with no page is saved as `needs_page`. It has no next run,
 * because there is nothing to read for it until a page is added.
 */
export function addCompetitor(
  db: Database,
  workspaceId: string,
  input: NewCompetitor,
  now: number,
): { competitor: CompetitorDetail; created: boolean } {
  const storeDomain = input.store === undefined ? null : storeDomainOf(input.store);
  const pageId = input.pageId ?? null;
  if (pageId === null && storeDomain === null) {
    throw new CompetitorError('NOTHING_TO_MATCH', 'Give a store address, a page, or both.');
  }

  return writeTransaction(db, (tx) => {
    const existing =
      pageId !== null
        ? findByPage(tx, workspaceId, pageId)
        : storeDomain !== null
          ? findByStoreAlone(tx, workspaceId, storeDomain)
          : undefined;
    if (existing) return { competitor: toDetail(tx, existing, now), created: false };

    const row = tx
      .insert(competitor)
      .values({
        workspaceId,
        name: input.name ?? input.pageName ?? storeDomain ?? `Page ${pageId}`,
        storeDomain,
        pageId,
        pageName: pageId === null ? null : (input.pageName ?? null),
        pageProfileUrl: pageId === null ? null : (input.pageProfileUrl ?? null),
        country: input.country,
        state: pageId === null ? 'needs_page' : 'active',
        loadStoppedCreatives: input.loadStoppedCreatives,
        refreshIntervalHours: DEFAULT_REFRESH_INTERVAL_HOURS,
        nextRunAt: pageId === null ? null : now,
        addedByTokenId: input.addedBy?.tokenId ?? null,
        // A competitor with no page has no first load to reserve for.
        firstLoadReservedCredits: pageId === null ? null : (input.addedBy?.firstLoadCredits ?? null),
        createdAt: now,
      })
      .returning()
      .get();
    return { competitor: toDetail(tx, row, now), created: true };
  });
}

export interface CompetitorChanges {
  name?: string;
  country?: string;
  refreshIntervalHours?: number;
  /** True pauses an active competitor. False resumes a paused one. */
  paused?: boolean;
  /** The store's address, to add or to replace the one it has. */
  store?: string;
  /** The page to add to a competitor that has none. */
  pageId?: string;
  pageName?: string;
  pageProfileUrl?: string;
}

/**
 * Changes a competitor, and returns it, or null when the workspace has none
 * with this id.
 *
 * A paused competitor has no next run. Resuming it, and adding the page to a
 * competitor that needed one, make it active and due at `now`. A new refresh
 * interval counts from the next run on.
 *
 * A new country makes the next run a first load again, due at `now` for an
 * active competitor: that run records what the new country shows as the
 * baseline, and what it no longer shows as stopped, with no event for a digest.
 *
 * A page can be added and not swapped: the history of a competitor is the
 * history of its page, and a refresh would read every creative of the old
 * page as stopped. Throws `PAGE_ALREADY_SET` for that, and `ALREADY_TRACKED`
 * when another competitor of the workspace has the page or the store.
 */
export function updateCompetitor(
  db: Database,
  workspaceId: string,
  id: string,
  changes: CompetitorChanges,
  now: number,
): CompetitorDetail | null {
  return writeTransaction(db, (tx) => {
    const row = findRow(tx, workspaceId, id);
    if (!row) return null;

    const set: Partial<typeof competitor.$inferInsert> = {};
    if (changes.name !== undefined) set.name = changes.name;
    if (changes.refreshIntervalHours !== undefined) set.refreshIntervalHours = changes.refreshIntervalHours;

    const countryChanged = changes.country !== undefined && changes.country !== row.country;
    if (countryChanged) {
      set.country = changes.country;
      // The stored creatives were read for the old country. Read as a refresh,
      // the new list would show most of them as gone and the rest as new.
      set.firstLoadDone = false;
      // The load that follows is the user's. What an agent token had reserved
      // for the first load it asked for no longer waits for anything.
      set.firstLoadReservedCredits = null;
    }

    let pageId = row.pageId;
    if (changes.pageId !== undefined && changes.pageId !== row.pageId) {
      if (row.pageId !== null) {
        throw new CompetitorError(
          'PAGE_ALREADY_SET',
          'This competitor follows a page already. To follow another page, add it as a new competitor.',
        );
      }
      if (findByPage(tx, workspaceId, changes.pageId)) throw alreadyTracked('page');
      pageId = changes.pageId;
      set.pageId = pageId;
      set.pageName = changes.pageName ?? null;
      set.pageProfileUrl = changes.pageProfileUrl ?? null;
    }

    if (changes.store !== undefined) {
      const storeDomain = storeDomainOf(changes.store);
      if (storeDomain !== row.storeDomain) {
        if (pageId === null && findByStoreAlone(tx, workspaceId, storeDomain)) throw alreadyTracked('store');
        set.storeDomain = storeDomain;
      }
    }

    let state = row.state;
    if (state === 'needs_page' && pageId !== null) {
      state = 'active';
      set.nextRunAt = now;
    }
    if (changes.paused === true && state === 'active') {
      state = 'paused';
      set.nextRunAt = null;
    } else if (changes.paused === false && state === 'paused') {
      state = 'active';
      set.nextRunAt = now;
    }
    if (countryChanged && state === 'active') set.nextRunAt = now;
    set.state = state;

    const updated = tx
      .update(competitor)
      .set(set)
      .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.id, id)))
      .returning()
      .get();
    return updated ? toDetail(tx, updated, now) : null;
  });
}

/**
 * Removes a competitor with its history: its creatives, products, timeline
 * and runs go with it, and so do the stored files in `dataDir` that no
 * creative of another competitor shows. Its usage rows stay, since the
 * credits were spent. Returns false when the workspace has no competitor
 * with this id.
 */
export function removeCompetitor(db: Database, workspaceId: string, id: string, dataDir: string): boolean {
  const unused = writeTransaction(db, (tx) => {
    if (!findRow(tx, workspaceId, id)) return null;
    const shown = mediaHashesOf(tx, id);
    tx.delete(competitor)
      .where(and(eq(competitor.workspaceId, workspaceId), eq(competitor.id, id)))
      .run();
    return forgetUnusedMedia(tx, shown);
  });
  if (unused === null) return false;
  // After the transaction, so a file is deleted only once its row is gone for good.
  deleteMediaFiles(dataDir, unused);
  return true;
}
