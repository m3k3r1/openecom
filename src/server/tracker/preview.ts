// The lookup before a competitor is added: from a store address it proposes
// the page, from a page the store, and for a page it estimates what following
// it costs. The lookup asks the data source, so it costs credits. It saves
// nothing: adding is `addCompetitor`, with what the lookup returned.

import { dataSourceName } from '../../shared/name';
import type { CompetitorPreview, PageSummary } from '../../shared/types';
import { estimateCredits } from '../usage/estimate';
import type { VexqoProvider } from '../vexqo/provider';
import type { Actor, RequestContext } from '../vexqo/types';
import { CompetitorError, DEFAULT_REFRESH_INTERVAL_HOURS, storeDomainOf } from './competitors';
import {
  brandWord,
  countProductLinks,
  mostLinkedDomain,
  pageLinkingTo,
  pageWithProfile,
  parsePageReference,
} from './matching';

// The preview reads this many live creatives.
const PREVIEW_LIVE_CREATIVES = 30;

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
 * Each request is recorded under `actor`.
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
