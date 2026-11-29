// The billing of the hosted version, as the web app reads and starts it: the
// billing state, the three requests that answer with an address to send the
// browser to, and what the page remembers of a checkout while the browser is
// at the payment provider.
//
// A payment is confirmed by the server, which hears of it from the payment
// provider a moment after the browser is back. So the page that a checkout
// returns to reads the billing state until the payment shows in it.

import { queryOptions, useQuery } from '@tanstack/react-query';
import type { BillingRedirectResponse, BillingStateResponse } from '../../shared/types';
import { ApiProblem, api, problemMessage } from './api';
import { appStateQuery } from './queries';

/** The subscription, the balances and what is on offer. Only a server that sells subscriptions answers it. */
export const billingQuery = queryOptions({
  queryKey: ['billing'],
  queryFn: ({ signal }) => api<BillingStateResponse>('/api/billing', { signal }),
});

/**
 * What one credit costs the account, in millionths of a dollar, or null on a
 * server that bills nobody. With a rate, a number of credits is shown with
 * its dollar amount beside it. With null, nothing about money is shown.
 */
export function useCreditRate(): number | null {
  const { data: appState } = useQuery(appStateQuery);
  const billed = Boolean(appState?.workspace?.billing);
  // The rate does not change while the server runs, so it is read once.
  const { data } = useQuery({ ...billingQuery, enabled: billed, staleTime: Number.POSITIVE_INFINITY });
  return billed && data ? data.rateMicrosPerCredit : null;
}

/** Starts the checkout of a subscription to a tier, and returns the address of the payment page. */
export async function startSubscriptionCheckout(tierId: string): Promise<string> {
  const { url } = await api<BillingRedirectResponse>('/api/billing/checkout/subscription', { body: { tierId } });
  return url;
}

/** Starts the checkout of a top-up, and returns the address of the payment page. */
export async function startTopupCheckout(topupId: string): Promise<string> {
  const { url } = await api<BillingRedirectResponse>('/api/billing/checkout/topup', { body: { topupId } });
  return url;
}

/** Returns the address of the payment provider's own pages for the plan and the invoices. */
export async function openCustomerPortal(): Promise<string> {
  const { url } = await api<BillingRedirectResponse>('/api/billing/portal', { method: 'POST' });
  return url;
}

/** What the page remembers of the checkout it sent the browser to. */
export interface PendingCheckout {
  kind: 'subscription' | 'topup';
  /** The top-up balance when the browser left, in millionths of a dollar. */
  topupMicros: number;
}

// It is kept for the tab, so it is there when the payment page sends the browser back.
const PENDING_KEY = 'billing-checkout';

/** Notes a checkout as the browser leaves for the payment page. */
export function rememberCheckout(kind: PendingCheckout['kind'], state: BillingStateResponse): void {
  const pending: PendingCheckout = { kind, topupMicros: state.topupMicros };
  try {
    window.sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  } catch {
    // A browser that keeps nothing. The return then goes by the subscription alone.
  }
}

/** The checkout the browser was sent to, or null when the page remembers none. */
export function pendingCheckout(): PendingCheckout | null {
  try {
    const kept: unknown = JSON.parse(window.sessionStorage.getItem(PENDING_KEY) ?? 'null');
    if (typeof kept !== 'object' || kept === null) return null;
    const { kind, topupMicros } = kept as Partial<PendingCheckout>;
    if ((kind !== 'subscription' && kind !== 'topup') || typeof topupMicros !== 'number') return null;
    return { kind, topupMicros };
  } catch {
    return null;
  }
}

export function forgetCheckout(): void {
  try {
    window.sessionStorage.removeItem(PENDING_KEY);
  } catch {
    // Nothing was kept.
  }
}

/**
 * Whether the payment of a checkout shows in the billing state. A top-up is
 * bought by an account whose subscription is active already, so it shows as a
 * top-up balance that grew. Anything else is a subscription, which shows as
 * active. A return the page remembers no checkout for goes by the
 * subscription.
 */
export function checkoutConfirmed(pending: PendingCheckout | null, state: BillingStateResponse): boolean {
  if (pending?.kind === 'topup') return state.topupMicros > pending.topupMicros;
  return state.subscriptionState === 'active';
}

const PAYMENTS_DOWN = 'The payment provider is not available right now. Nothing was charged. Try again in a few minutes.';

/** The sentence for a checkout or a portal request that failed, in words for the account. */
export function billingProblemMessage(error: unknown): string {
  if (!(error instanceof ApiProblem)) return problemMessage(error);
  switch (error.code) {
    case 'ALREADY_SUBSCRIBED':
      return 'This account has a subscription already. Change the plan under "Manage subscription".';
    case 'SUBSCRIPTION_REQUIRED':
      return 'A top-up needs an active subscription. Subscribe first, then buy the top-up.';
    case 'RATE_LIMITED':
      return 'Too many checkouts were started in a short time. Try again in a few minutes.';
    case 'NO_CUSTOMER_RECORD':
      return 'There is no subscription to manage yet. Subscribe first.';
    case 'PROVIDER_UNAVAILABLE':
      return PAYMENTS_DOWN;
    default:
      // A failure of the server with no reason. These requests do nothing but ask the payment provider.
      return error.status >= 500 ? PAYMENTS_DOWN : error.message;
  }
}
