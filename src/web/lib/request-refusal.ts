// How a request that costs credits is worded when the server turns it down
// for a reason the account can end or has to wait out: no subscription, a
// balance that does not cover it, the data provider being unavailable, or too
// many requests. The Discover page and the add flow both ask here, so a
// search and a lookup say the same, with the same action.
//
// On the hosted version the key and the account at the data source are the
// operator's, so no sentence here names either.

import type { AppStateResponse } from '../../shared/types';
import type { NoticeAction } from './app-notice';

/** What the server said about a request it turned down. */
interface RefusedRequest {
  /** The stable code of the answer. */
  code: string;
  /** With a shortage of credits: what the request could cost, and what the account has, in credits. */
  needed: number | null;
  balance: number | null;
}

export interface Refusal {
  /** A stable name for the reason, for tests and for styling. */
  kind: 'subscription_required' | 'balance_used_up' | 'provider_unavailable' | 'rate_limited';
  title: string;
  message: string;
  /** Where the account ends it: the billing page. Null when there is nothing to do but wait. */
  action: Extract<NoticeAction, { kind: 'page' }> | null;
  /** Whether asking again by hand makes sense. False when the account has to act or to wait first. */
  canRetry: boolean;
}

/**
 * Where credits are bought, or null. They are bought at the data source only
 * for a key of the user's own, so only a self-hosted install has the address.
 */
export function buyCreditsUrlOf(appState: AppStateResponse | undefined): string | null {
  return appState?.mode === 'selfhost' ? (appState.workspace?.buyCreditsUrl ?? null) : null;
}

const DONE = { search: 'searched', lookup: 'looked up' } as const;

/**
 * The words for a refused search or lookup, or null for a refusal that is
 * none of the four, which the caller words itself. A shortage of credits is
 * worded here only on a server that bills the account itself: on any other,
 * the credits are those of the key's own account.
 */
export function refusalFor(
  problem: RefusedRequest,
  appState: AppStateResponse | undefined,
  what: 'search' | 'lookup',
): Refusal | null {
  const billing = appState?.workspace?.billing;
  const nothing = `Nothing was ${DONE[what]}`;

  switch (problem.code) {
    case 'SUBSCRIPTION_REQUIRED': {
      const label = billing?.subscriptionState === 'ended' ? 'Subscribe again' : 'Subscribe';
      return {
        kind: 'subscription_required',
        title: `A ${what} needs a subscription`,
        message: `${nothing}. ${label} to search ads and to track competitors.`,
        action: { kind: 'page', label, to: '/billing' },
        canRetry: false,
      };
    }
    case 'OUT_OF_CREDITS':
      if (!billing) return null;
      return {
        kind: 'balance_used_up',
        title: `Your balance does not cover this ${what}`,
        message: `Your allowance and your top-up balance do not cover what it can cost, so ${nothing.toLowerCase()}.`,
        action: { kind: 'page', label: 'Top up', to: '/billing' },
        canRetry: false,
      };
    case 'PROVIDER_UNAVAILABLE':
      return {
        kind: 'provider_unavailable',
        title: 'The data provider is unavailable',
        message: `${nothing}, and nothing is wrong on your side. It comes back by itself, so try again later.`,
        action: null,
        canRetry: false,
      };
    case 'RATE_LIMITED':
      return {
        kind: 'rate_limited',
        title: 'Too many requests right now',
        message: `${nothing}. Try again in a few minutes.`,
        action: null,
        canRetry: true,
      };
    default:
      return null;
  }
}
