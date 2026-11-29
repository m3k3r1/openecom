import { afterEach, describe, expect, it } from 'vitest';
import type { BillingStateResponse } from '../../shared/types';
import { ApiProblem } from './api';
import {
  billingProblemMessage,
  checkoutConfirmed,
  forgetCheckout,
  type PendingCheckout,
  pendingCheckout,
  rememberCheckout,
} from './billing';

function billing(overrides: Partial<BillingStateResponse> = {}): BillingStateResponse {
  return {
    subscriptionState: 'none',
    tier: null,
    periodEndAt: null,
    allowanceMicros: 0,
    topupMicros: 0,
    rateMicrosPerCredit: 3136,
    hasCustomer: false,
    tiers: [{ id: 'starter', name: 'Starter', monthlyPriceCents: 1000, includedUsageMicros: 10_000_000 }],
    topups: [{ id: 'topup-10', amountCents: 1000 }],
    ...overrides,
  };
}

const active = billing({
  subscriptionState: 'active',
  tier: 'starter',
  periodEndAt: Date.UTC(2026, 11, 30),
  allowanceMicros: 10_000_000,
  hasCustomer: true,
});

afterEach(() => {
  forgetCheckout();
});

describe('whether the payment of a checkout has arrived', () => {
  it('has for a subscription once the subscription is active, and not before', () => {
    const pending: PendingCheckout = { kind: 'subscription', topupMicros: 0 };

    expect(checkoutConfirmed(pending, billing())).toBe(false);
    expect(checkoutConfirmed(pending, billing({ subscriptionState: 'ended', tier: 'starter' }))).toBe(false);
    expect(checkoutConfirmed(pending, active)).toBe(true);
  });

  it('has for a top-up once the top-up balance has grown, since the subscription was active all along', () => {
    const pending: PendingCheckout = { kind: 'topup', topupMicros: 2_000_000 };

    expect(checkoutConfirmed(pending, { ...active, topupMicros: 2_000_000 })).toBe(false);
    // A request that spent from the top-ups while the payment was on its way is no payment.
    expect(checkoutConfirmed(pending, { ...active, topupMicros: 1_500_000 })).toBe(false);
    expect(checkoutConfirmed(pending, { ...active, topupMicros: 12_000_000 })).toBe(true);
  });

  it('goes by the subscription when the page remembers no checkout', () => {
    expect(checkoutConfirmed(null, billing())).toBe(false);
    expect(checkoutConfirmed(null, active)).toBe(true);
  });
});

describe('what the page remembers of a checkout it sent the browser to', () => {
  it('is the kind of checkout and the top-up balance of that moment, until it is forgotten', () => {
    expect(pendingCheckout()).toBeNull();

    rememberCheckout('topup', { ...active, topupMicros: 2_000_000 });
    expect(pendingCheckout()).toEqual({ kind: 'topup', topupMicros: 2_000_000 });

    forgetCheckout();
    expect(pendingCheckout()).toBeNull();
  });

  it('is nothing when what the browser kept cannot be read', () => {
    window.sessionStorage.setItem('billing-checkout', '{"kind":"gift"');
    expect(pendingCheckout()).toBeNull();
    window.sessionStorage.setItem('billing-checkout', JSON.stringify({ kind: 'gift', topupMicros: 1 }));
    expect(pendingCheckout()).toBeNull();
  });
});

describe('what a refused checkout says', () => {
  const refused = (code: string, status: number) => new ApiProblem({ code, status, message: 'What the server said.' });

  it('words each reason for the account, in its own sentence', () => {
    expect(billingProblemMessage(refused('ALREADY_SUBSCRIBED', 409))).toBe(
      'This account has a subscription already. Change the plan under "Manage subscription".',
    );
    expect(billingProblemMessage(refused('SUBSCRIPTION_REQUIRED', 402))).toBe(
      'A top-up needs an active subscription. Subscribe first, then buy the top-up.',
    );
    expect(billingProblemMessage(refused('RATE_LIMITED', 429))).toBe(
      'Too many checkouts were started in a short time. Try again in a few minutes.',
    );
    expect(billingProblemMessage(refused('PROVIDER_UNAVAILABLE', 503))).toBe(
      'The payment provider is not available right now. Nothing was charged. Try again in a few minutes.',
    );
    expect(billingProblemMessage(refused('NO_CUSTOMER_RECORD', 409))).toBe(
      'There is no subscription to manage yet. Subscribe first.',
    );
  });

  it('says that nothing was charged when the server failed with no reason', () => {
    expect(billingProblemMessage(refused('UNKNOWN', 500))).toBe(
      'The payment provider is not available right now. Nothing was charged. Try again in a few minutes.',
    );
  });

  it('keeps the sentence of the server for anything else', () => {
    expect(billingProblemMessage(refused('INVALID_REQUEST', 400))).toBe('What the server said.');
    expect(billingProblemMessage(refused('NETWORK', 0))).toBe('What the server said.');
  });
});
