import { describe, expect, it } from 'vitest';
import type { AppStateResponse, SubscriptionState } from '../../shared/types';
import { refusalFor } from './request-refusal';

function appState(billing: SubscriptionState | null, mode: AppStateResponse['mode'] = 'hosted'): AppStateResponse {
  return {
    mode,
    signUpOpen: mode === 'hosted',
    needsFirstAccount: false,
    passwordResetByMail: false,
    workspace: {
      id: 'w1',
      name: 'Workspace',
      readsSampleData: false,
      hasKey: mode === 'selfhost',
      creditState: 'ok',
      creditsNeeded: null,
      buyCreditsUrl: 'https://credits.example/buy',
      ...(billing ? { billing: { subscriptionState: billing, stopReason: null, providerUnavailable: false } } : {}),
    },
  };
}

const problem = (code: string, needed: number | null = null, balance: number | null = null) => ({
  code,
  needed,
  balance,
});

describe('how a request that the hosted version turned down is worded', () => {
  it('sends an account with no subscription to the billing page to subscribe', () => {
    const search = refusalFor(problem('SUBSCRIPTION_REQUIRED'), appState('none'), 'search');
    const lookup = refusalFor(problem('SUBSCRIPTION_REQUIRED'), appState('none'), 'lookup');

    expect(search).toEqual({
      kind: 'subscription_required',
      title: 'A search needs a subscription',
      message: 'Nothing was searched. Subscribe to search ads and to track competitors.',
      action: { kind: 'page', label: 'Subscribe', to: '/billing' },
      canRetry: false,
    });
    expect(lookup).toMatchObject({
      title: 'A lookup needs a subscription',
      message: 'Nothing was looked up. Subscribe to search ads and to track competitors.',
    });
  });

  it('offers an account whose subscription ended to subscribe again', () => {
    const refusal = refusalFor(problem('SUBSCRIPTION_REQUIRED'), appState('ended'), 'search');

    expect(refusal?.action).toEqual({ kind: 'page', label: 'Subscribe again', to: '/billing' });
    expect(refusal?.message).toBe('Nothing was searched. Subscribe again to search ads and to track competitors.');
  });

  it('sends an account whose balance does not cover the request to the billing page to top up', () => {
    const refusal = refusalFor(problem('OUT_OF_CREDITS', 3, 1), appState('active'), 'search');

    expect(refusal).toEqual({
      kind: 'balance_used_up',
      title: 'Your balance does not cover this search',
      message: 'Your allowance and your top-up balance do not cover what it can cost, so nothing was searched.',
      action: { kind: 'page', label: 'Top up', to: '/billing' },
      canRetry: false,
    });
  });

  it('leaves a shortage of credits to the caller where the account is not billed here', () => {
    // On a self-hosted install the credits are those of the key's own account, bought elsewhere.
    expect(refusalFor(problem('OUT_OF_CREDITS', 3, 1), appState(null, 'selfhost'), 'search')).toBeNull();
    expect(refusalFor(problem('OUT_OF_CREDITS', 3, 1), undefined, 'search')).toBeNull();
  });

  it('tells an account to wait when the data provider is unavailable, with nothing to do', () => {
    const refusal = refusalFor(problem('PROVIDER_UNAVAILABLE'), appState('active'), 'lookup');

    expect(refusal).toEqual({
      kind: 'provider_unavailable',
      title: 'The data provider is unavailable',
      message:
        'Nothing was looked up, and nothing is wrong on your side. It comes back by itself, so try again later.',
      action: null,
      canRetry: false,
    });
  });

  it('asks for another try in a few minutes when too many requests were sent', () => {
    const refusal = refusalFor(problem('RATE_LIMITED'), appState(null, 'selfhost'), 'search');

    expect(refusal).toEqual({
      kind: 'rate_limited',
      title: 'Too many requests right now',
      message: 'Nothing was searched. Try again in a few minutes.',
      action: null,
      canRetry: true,
    });
  });

  it('never names a key or the account at the data source', () => {
    for (const code of ['SUBSCRIPTION_REQUIRED', 'OUT_OF_CREDITS', 'PROVIDER_UNAVAILABLE', 'RATE_LIMITED']) {
      for (const what of ['search', 'lookup'] as const) {
        const refusal = refusalFor(problem(code, 3, 1), appState('active'), what);
        expect(`${refusal?.title} ${refusal?.message} ${refusal?.action?.label}`, code).not.toMatch(/\bkey\b|Vexqo/i);
      }
    }
  });

  it('has no words for any other code, which the caller words itself', () => {
    for (const code of ['KEY_REFUSED', 'KEY_MISSING', 'INVALID_REQUEST', 'UNKNOWN', 'NETWORK']) {
      expect(refusalFor(problem(code), appState('active'), 'search'), code).toBeNull();
    }
  });
});
