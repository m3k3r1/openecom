// The one place the app talks to the Vexqo API. Everything it asks goes
// through `createVexqoClient`: five calls, each sent through the queue of the
// key, held and settled with the spend guard, and written to the usage ledger.

import { BUNDLED_CREDIT_PRICES, listCredits } from '../../shared/credits';
import {
  CursorExpiredError,
  KeyRefusedError,
  OutOfCreditsError,
  RateLimitedError,
  SourceFailureError,
  TimedOutError,
  VexqoError,
} from './errors';
import { count, fields, text } from './json';
import { mapPageDetails } from './page';
import { mapProduct } from './product';
import { type QueueTime, type RequestQueue, systemTime } from './queue';
import { mapCreative } from './snapshot';
import type {
  Creative,
  CreativeList,
  CreativeState,
  ProductFailure,
  ProductRead,
  RequestContext,
  SpendGuard,
  UsageRecord,
  VexqoAccount,
  VexqoCall,
} from './types';

// By its documented defaults the API gives a request about 210 seconds
// before it answers with a timeout of its own. Waiting a little longer lets
// that answer arrive, and with it the word that the request cost nothing.
const DEFAULT_TIMEOUT_MS = 240_000;

// A `Retry-After` for a rate limit or a busy service is a minute at most. The
// one for a daily cap runs until midnight UTC, and no request should sit
// that out, so a longer wait is handed to the caller as an error.
const DEFAULT_MAX_RETRY_WAIT_MS = 120_000;

// The most creatives one list request returns.
const PAGE_SIZE = 100;

const DEFAULT_SEARCH_LIMIT = 30;

// The only query parameters this client ever sends. The API ignores a name it
// does not know and applies its default, so a misspelled name would change
// what a request costs without any error. Every query is built from these
// lists, and their types allow no other name.
//
// Two documented options are left out on purpose: `include_products` and
// `include_ad_details`. Either one raises the credits held for a request far
// above the price of the read: by 100, and by 2 for each creative asked for.
//
// `include_page_info` costs nothing. The API takes it only with a `page_id`
// and only on a request with no `cursor`, and turns down any other request
// that carries it. `readList` is the one place that sets it.
const LIST_PARAMETERS = [
  'q',
  'page_id',
  'country',
  'active_status',
  'limit',
  'cursor',
  'include_page_info',
  'view',
] as const;
const LOOKUP_PARAMETERS = ['view'] as const;

type Query<Names extends readonly string[]> = Partial<Record<Names[number], string>>;
type ListQuery = Query<typeof LIST_PARAMETERS>;

function queryString<Names extends readonly string[]>(names: Names, values: Query<Names>): string {
  const parameters = new URLSearchParams();
  for (const name of names as readonly Names[number][]) {
    const value = values[name];
    if (value !== undefined) parameters.set(name, value);
  }
  return parameters.toString();
}

export interface VexqoClientOptions {
  /** The address of the API, such as `https://api.vexqo.dev`. */
  apiUrl: string;
  apiKey: string;
  /** The queue of this key. Get it from the server's queue registry, so every client on the key shares it. */
  queue: RequestQueue;
  /** A replacement for `fetch`. Tests pass the fake API here. */
  fetch?: typeof fetch;
  /** The clock for usage rows and the wait for a `Retry-After`. */
  time?: QueueTime;
  /** How long to wait for an answer. */
  timeoutMs?: number;
  /** The longest `Retry-After` the client waits out before it tries once more. */
  maxRetryWaitMs?: number;
  /** Asked before every request, and settled after it. See `SpendGuard`. */
  guard?: SpendGuard;
  /** Called once for every request that was answered, whatever the answer. */
  recordUsage?: (entry: UsageRecord) => void;
}

export interface PageCreativesInput {
  /** The id of the page in Meta's library, in digits. */
  pageId: string;
  /** `live` reads the creatives that run now, `stopped` the ones that ended. */
  state: CreativeState;
  /** A two-letter country code, or `ALL`, which is the default. */
  country?: string;
  /** Read no more creatives than this. Without it the whole list is read. */
  max?: number;
  /**
   * True also asks what the library says about the page itself, with the
   * first request of the read. It costs nothing more. The answer is the
   * `pageDetails` of the list.
   */
  includePageDetails?: boolean;
}

export interface CreativeSearchInput {
  /** The search text, 100 characters at most. */
  query: string;
  country?: string;
  /** The most creatives to return. 30 when left out. */
  limit?: number;
  /**
   * The `nextCursor` of an earlier search with the same `query` and
   * `country`. The search then returns the creatives that follow that one.
   * A cursor that is no longer kept throws a `CursorExpiredError`, because
   * starting over would hand the caller creatives it already has.
   */
  cursor?: string;
}

export interface VexqoClient {
  /** Reads the creatives of one page, through every page of the result. */
  readPageCreatives(input: PageCreativesInput, context: RequestContext): Promise<CreativeList>;
  /**
   * Searches the running creatives of every page by keyword. A search matches
   * text, so it also finds other parties that mention a brand.
   */
  searchCreatives(input: CreativeSearchInput, context: RequestContext): Promise<CreativeList>;
  /** Reads one creative by its library id. Null when the library shows no such creative. */
  readCreative(libraryId: string, context: RequestContext): Promise<Creative | null>;
  /** Reads one Shopify product by its address. A product that cannot be read is an outcome, not an error. */
  readProduct(url: string, context: RequestContext): Promise<ProductRead>;
  /** Reads the account of the key, and gives its limits to the queue. It costs nothing. */
  readAccount(context: RequestContext): Promise<VexqoAccount>;
}

interface Outgoing {
  call: VexqoCall;
  method: 'GET' | 'POST';
  path: string;
  query?: string;
  body?: unknown;
  /** The most credits the request can cost. */
  maxCredits: number;
}

interface Answer {
  status: number;
  /** The parsed JSON of the body, or its text when it is no JSON. */
  body: unknown;
  creditsUsed: number;
  requestId: string | null;
  retryAfterSeconds: number | null;
}

interface ListPage {
  records: unknown[];
  /** What the answer carried about the page, as it came. */
  pageInfo: unknown;
  nextCursor: string | null;
  refusedRequests: number;
  totalResults: number | null;
  creditsUsed: number;
}

function wholeNumber(header: string | null): number | null {
  return header !== null && /^\d+$/.test(header.trim()) ? Number(header.trim()) : null;
}

/**
 * What an error answer says went wrong. The API writes it as a text in
 * `detail`, and as a list of problems when it turns the request itself down.
 */
function detailOf(body: unknown): string | null {
  if (typeof body === 'string') return text(body.trim().slice(0, 500));
  const detail = fields(body)?.detail;
  if (Array.isArray(detail)) {
    const messages = detail.flatMap((entry) => text(fields(entry)?.msg) ?? []);
    return messages.length > 0 ? messages.join('; ') : null;
  }
  return text(detail);
}

function failure(answer: Answer): VexqoError {
  const details = { status: answer.status, detail: detailOf(answer.body), requestId: answer.requestId };
  switch (answer.status) {
    case 401:
    case 403:
      return new KeyRefusedError(details);
    case 402:
      return new OutOfCreditsError(details);
    case 410:
      return new CursorExpiredError(details);
    case 429:
      return new RateLimitedError({ ...details, retryAfterSeconds: answer.retryAfterSeconds });
    case 500:
    case 502:
    case 503:
    case 504:
      return new SourceFailureError({ ...details, retryAfterSeconds: answer.retryAfterSeconds });
    default:
      return new VexqoError(`The data source answered with status ${answer.status}`, details);
  }
}

/**
 * The product route answers 422 for every product it could not read, so the
 * text is the only thing that tells the reasons apart.
 */
function productFailure(detail: string): ProductFailure {
  if (/The store answered HTTP 404\b/.test(detail)) return 'removed';
  if (detail.includes('Could not read Shopify product data') || detail.includes('Enter a public Shopify product URL')) {
    return 'not_shopify';
  }
  return 'unreadable';
}

export function createVexqoClient(options: VexqoClientOptions): VexqoClient {
  const fetchImpl = options.fetch ?? fetch;
  const time = options.time ?? systemTime;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxRetryWaitMs = options.maxRetryWaitMs ?? DEFAULT_MAX_RETRY_WAIT_MS;
  const baseUrl = options.apiUrl.replace(/\/+$/, '');
  const prices = BUNDLED_CREDIT_PRICES;

  /** Sends one request and reads its answer. Throws only when no answer came. */
  async function exchange(outgoing: Outgoing): Promise<Answer> {
    const headers: Record<string, string> = { 'X-API-Key': options.apiKey, Accept: 'application/json' };
    if (outgoing.body !== undefined) headers['Content-Type'] = 'application/json';

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    try {
      const response = await fetchImpl(`${baseUrl}${outgoing.path}${outgoing.query ? `?${outgoing.query}` : ''}`, {
        method: outgoing.method,
        headers,
        body: outgoing.body === undefined ? undefined : JSON.stringify(outgoing.body),
        signal: abort.signal,
      });
      const raw = await response.text();
      let body: unknown = raw;
      try {
        body = JSON.parse(raw);
      } catch {
        // An error from in front of the API can be plain text. It is kept as it came.
      }
      return {
        status: response.status,
        body,
        creditsUsed: wholeNumber(response.headers.get('X-Credits-Used')) ?? 0,
        requestId: text(response.headers.get('X-Request-Id')),
        retryAfterSeconds: wholeNumber(response.headers.get('Retry-After')),
      };
    } catch (error) {
      if (abort.signal.aborted) throw new TimedOutError(timeoutMs);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** One request, between the guard's hold and its settle, with its usage row. */
  async function attempt(outgoing: Outgoing, context: RequestContext): Promise<Answer> {
    const hold = options.guard ? await options.guard(context, outgoing.maxCredits) : null;

    let answer: Answer;
    try {
      answer = await exchange(outgoing);
    } catch (error) {
      // The hold is given back in full. After a timeout that can be too
      // generous, since the data source may have charged.
      await hold?.settle(0);
      throw error;
    }
    await hold?.settle(answer.creditsUsed);

    options.recordUsage?.({
      workspaceId: context.workspaceId,
      competitorId: context.competitorId ?? null,
      call: outgoing.call,
      credits: answer.creditsUsed,
      requestId: answer.requestId,
      actor: context.actor,
      at: time.now(),
    });
    return answer;
  }

  /**
   * Sends a request, and once more when the answer was a 429 or a 503 that
   * says when to come back. Each try takes its own place in the queue. The
   * account read goes around the queue, because the API does not count it
   * against the limits.
   */
  async function send(outgoing: Outgoing, context: RequestContext): Promise<Answer> {
    const once = () =>
      outgoing.call === 'account' ? attempt(outgoing, context) : options.queue.run(() => attempt(outgoing, context));

    const first = await once();
    const told = (first.status === 429 || first.status === 503) && first.retryAfterSeconds !== null;
    const waitMs = (first.retryAfterSeconds ?? 0) * 1000;
    if (!told || waitMs > maxRetryWaitMs) return first;

    await time.sleep(waitMs);
    return once();
  }

  async function listPage(call: VexqoCall, query: ListQuery, context: RequestContext): Promise<ListPage> {
    const answer = await send(
      {
        call,
        method: 'GET',
        path: '/facebook/ads',
        query: queryString(LIST_PARAMETERS, query),
        maxCredits: listCredits(Number(query.limit), prices),
      },
      context,
    );
    if (answer.status !== 200) throw failure(answer);

    const body = fields(answer.body);
    const information = fields(body?.search_information);
    if (!body || !information || !Array.isArray(body.ads)) {
      throw new VexqoError('The data source returned a list the client cannot read', {
        status: answer.status,
        requestId: answer.requestId,
      });
    }
    return {
      records: body.ads,
      pageInfo: body.page_info,
      nextCursor: text(information.next_cursor),
      refusedRequests: count(information.refused_requests) ?? 0,
      totalResults: count(information.total_results),
      creditsUsed: answer.creditsUsed,
    };
  }

  /**
   * Reads a list page by page, up to `max` creatives. Each page is asked for
   * with the same parameters and the cursor of the page before, as the API
   * requires. With `startCursor` the first page is the one that cursor points
   * at, and an expired `startCursor` is the caller's to handle.
   *
   * With `pageDetails`, the first request of the read also asks for the
   * details of the page. Only a read of one page from its top may set it.
   */
  async function readList(
    call: VexqoCall,
    base: ListQuery,
    max: number,
    context: RequestContext,
    options: { startCursor?: string | null; pageDetails?: boolean } = {},
  ): Promise<CreativeList> {
    const { startCursor = null, pageDetails: wantsPageDetails = false } = options;
    const creatives = new Map<string, Creative>();
    let pageDetails: CreativeList['pageDetails'] = null;
    // The library's list is live: a creative can move while it is read and
    // show up on two pages. The ids seen since the top of this pass tell a
    // page with a repeat from a page that brings nothing new at all.
    let seenThisPass = new Set<string>();
    let complete = true;
    let pagingError: Error | null = null;
    let totalResults: number | null = null;
    let cursor: string | null = startCursor;
    // Where a later read continues: the cursor the last page read gave.
    let resumeFrom: string | null = null;
    let creditsUsed = 0;
    let pagesRead = 0;
    let restarted = false;

    for (;;) {
      const limit = Math.min(PAGE_SIZE, max - creatives.size);
      const query: ListQuery = { ...base, limit: String(limit) };
      if (cursor !== null) query.cursor = cursor;
      // A read that starts over after an expired cursor has the details from its first request.
      else if (wantsPageDetails && pagesRead === 0) query.include_page_info = 'true';

      let page: ListPage;
      let mapped: Creative[];
      try {
        page = await listPage(call, query, context);
        mapped = page.records.map(mapCreative);
      } catch (error) {
        if (error instanceof CursorExpiredError && pagesRead > 0 && cursor !== null && !restarted) {
          // The API keeps a cursor for a limited time. The read starts over
          // once. What was read stays, and the second pass adds the rest.
          restarted = true;
          cursor = null;
          seenThisPass = new Set();
          continue;
        }
        if (pagesRead === 0) throw error;
        complete = false;
        pagingError = error instanceof Error ? error : new Error(String(error));
        break;
      }
      pagesRead += 1;
      pageDetails ??= mapPageDetails(page.pageInfo);
      creditsUsed += page.creditsUsed;
      resumeFrom = page.nextCursor;
      totalResults ??= page.totalResults;
      if (page.refusedRequests > 0) complete = false;

      let fresh = 0;
      for (const creative of mapped) {
        if (!seenThisPass.has(creative.libraryId)) fresh += 1;
        seenThisPass.add(creative.libraryId);
        if (!creatives.has(creative.libraryId)) creatives.set(creative.libraryId, creative);
      }

      if (page.nextCursor === null) break;
      if (creatives.size >= max) {
        // More follow than were asked for, so this is not the whole list.
        complete = false;
        break;
      }
      if (cursor !== null && fresh === 0) {
        // The cursor led to creatives this pass already read. Going on could
        // circle through the same pages and pay for each one again.
        complete = false;
        resumeFrom = null;
        break;
      }
      cursor = page.nextCursor;
    }

    return {
      creatives: [...creatives.values()].slice(0, max),
      pageDetails,
      complete,
      pagingError,
      totalResults,
      nextCursor: resumeFrom,
      creditsUsed,
    };
  }

  return {
    readPageCreatives(input, context) {
      return readList(
        'page_creatives',
        {
          page_id: input.pageId,
          country: (input.country ?? 'ALL').toUpperCase(),
          // Always named. Left out, the API picks a status by its own rules.
          active_status: input.state === 'live' ? 'active' : 'inactive',
          view: 'raw',
        },
        input.max ?? Number.POSITIVE_INFINITY,
        context,
        { pageDetails: input.includePageDetails },
      );
    },

    searchCreatives(input, context) {
      return readList(
        'creative_search',
        { q: input.query, country: (input.country ?? 'ALL').toUpperCase(), active_status: 'active', view: 'raw' },
        input.limit ?? DEFAULT_SEARCH_LIMIT,
        context,
        { startCursor: input.cursor ?? null },
      );
    },

    async readCreative(libraryId, context) {
      const answer = await send(
        {
          call: 'creative_lookup',
          method: 'GET',
          path: `/facebook/ads/${encodeURIComponent(libraryId)}`,
          query: queryString(LOOKUP_PARAMETERS, { view: 'raw' }),
          maxCredits: prices.creativeLookup,
        },
        context,
      );
      if (answer.status === 404) return null;
      if (answer.status !== 200) throw failure(answer);
      return mapCreative(fields(answer.body)?.ad);
    },

    async readProduct(url, context) {
      const answer = await send(
        // The body takes `url` alone. The API turns down a body with any other field.
        { call: 'product', method: 'POST', path: '/shopify', body: { url }, maxCredits: prices.shopifyProduct },
        context,
      );
      if (answer.status === 422) {
        const detail = detailOf(answer.body) ?? '';
        return { outcome: productFailure(detail), detail };
      }
      if (answer.status !== 200) throw failure(answer);

      const product = fields(fields(answer.body)?.product);
      if (!product) {
        throw new VexqoError('The data source returned a product the client cannot read', {
          status: answer.status,
          requestId: answer.requestId,
        });
      }
      return { outcome: 'read', product: mapProduct(product) };
    },

    async readAccount(context) {
      const answer = await send({ call: 'account', method: 'GET', path: '/account', maxCredits: 0 }, context);
      if (answer.status !== 200) throw failure(answer);

      const body = fields(answer.body) ?? {};
      const account = fields(body.account) ?? {};
      const limits = fields(body.limits) ?? {};
      const requestsPerMinute = count(limits.requests_per_minute);
      const maxConcurrency = count(limits.max_concurrency);

      // A limit of zero would stop the queue for good, so only real limits are taken over.
      if (requestsPerMinute && maxConcurrency) {
        options.queue.setLimits({ requestsPerMinute, maxConcurrency });
      }

      return {
        plan: text(account.plan),
        status: text(account.status),
        balance: count(fields(body.credits)?.balance),
        limits: { requestsPerMinute, maxConcurrency, dailyCreditCap: count(limits.daily_credit_cap) },
        creditCosts: fields(body.credit_costs) ?? {},
      };
    },
  };
}
