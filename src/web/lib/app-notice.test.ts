import { describe, expect, it } from 'vitest';
import type { AppStateResponse, WorkspaceAppState, WorkspaceBillingState } from '../../shared/types';
import { noticeFor } from './app-notice';

const BUY = 'https://credits.example/buy';

function workspace(overrides: Partial<WorkspaceAppState> = {}): WorkspaceAppState {
  return {
    id: 'w1',
    name: 'Workspace',
    readsSampleData: false,
    hasKey: true,
    creditState: 'ok',
    creditsNeeded: null,
    buyCreditsUrl: BUY,
    ...overrides,
  };
}

function state(overrides: Partial<AppStateResponse> = {}): AppStateResponse {
  return {
    mode: 'selfhost',
    signUpOpen: false,
    needsFirstAccount: false,
    passwordResetByMail: false,
    workspace: null,
    ...overrides,
  };
}

describe('the notice for the state of the app', () => {
  it('offers a fresh self-hosted install one action: to create the admin account', () => {
    const notice = noticeFor(state({ signUpOpen: true, needsFirstAccount: true }));
    expect(notice?.message).toContain('sample data');
    expect(notice?.action).toEqual({ kind: 'page', label: 'Create the admin account', to: '/sign-up' });
    expect(notice?.secondaryAction).toBeNull();
    expect(notice?.blocksAdding).toBeTruthy();
  });

  it('offers a visitor of an install with open sign-up both an account and the way in', () => {
    const notice = noticeFor(state({ mode: 'hosted', signUpOpen: true }));
    expect(notice?.action).toEqual({ kind: 'page', label: 'Create account', to: '/sign-up' });
    expect(notice?.secondaryAction).toEqual({ kind: 'page', label: 'Sign in', to: '/sign-in' });
  });

  it('offers a visitor only the way in once the admin account exists', () => {
    const notice = noticeFor(state({ signUpOpen: false }));
    expect(notice?.action).toEqual({ kind: 'page', label: 'Sign in', to: '/sign-in' });
    expect(notice?.secondaryAction).toBeNull();
    expect(notice?.message).not.toContain('Create');
  });

  it('asks a self-hosted workspace with no key to enter one, and says the data is a sample', () => {
    const notice = noticeFor(state({ workspace: workspace({ hasKey: false, readsSampleData: true }) }));
    expect(notice?.state).toBe('no_key');
    expect(notice?.message).toContain('sample data');
    expect(notice?.action).toEqual({ kind: 'page', label: 'Enter a key', to: '/settings' });
    expect(notice?.blocksAdding).toContain('API key');
  });

  it('says that refreshes are stopped when a workspace with competitors has no key any more', () => {
    const notice = noticeFor(state({ workspace: workspace({ hasKey: false, readsSampleData: false }) }));
    expect(notice?.message).not.toContain('sample data');
    expect(notice?.message).toContain('refreshes are stopped');
    expect(notice?.message).toContain('history stays readable');
  });

  it('says nothing for a self-hosted workspace whose key works', () => {
    expect(noticeFor(state({ workspace: workspace() }))).toBeNull();
  });

  it('sends a workspace whose key was refused to the settings, and keeps the history readable', () => {
    const notice = noticeFor(state({ workspace: workspace({ creditState: 'key_refused' }) }));
    expect(notice?.state).toBe('key_refused');
    expect(notice?.message).toContain('refused the API key');
    expect(notice?.message).toContain('history stays readable');
    expect(notice?.action).toEqual({ kind: 'page', label: 'Check the key', to: '/settings' });
    expect(notice?.blocksAdding).toBeTruthy();
  });

  it('links a workspace that is out of credits to where credits are bought, with what the refresh needs', () => {
    const notice = noticeFor(state({ workspace: workspace({ creditState: 'out_of_credits', creditsNeeded: 12 }) }));
    expect(notice?.state).toBe('out_of_credits');
    expect(notice?.message).toContain('out of credits');
    expect(notice?.message).toContain('12 credits');
    expect(notice?.message).toContain('history stays readable');
    expect(notice?.action).toEqual({ kind: 'external', label: 'Buy credits', href: BUY });
    expect(notice?.blocksAdding).toContain('out of credits');
  });

  it('tells a hosted workspace with no data source that it reads a sample, with nothing to do but wait', () => {
    const notice = noticeFor(state({ mode: 'hosted', workspace: workspace({ hasKey: false, readsSampleData: true }) }));
    expect(notice?.state).toBe('hosted_no_data');
    expect(notice?.message).toContain('sample data');
    expect(notice?.action).toBeNull();
    expect(notice?.blocksAdding).toBeTruthy();
  });

  it('says nothing for a hosted workspace with a balance, which stores no key of its own', () => {
    expect(noticeFor(state({ mode: 'hosted', workspace: workspace({ hasKey: false }) }))).toBeNull();
  });

  it('tells a hosted workspace whose credits are used up to wait, and never to enter a key', () => {
    const notice = noticeFor(
      state({ mode: 'hosted', workspace: workspace({ hasKey: false, creditState: 'out_of_credits' }) }),
    );
    expect(notice?.state).toBe('hosted_out_of_credits');
    expect(notice?.message).toContain('refreshes are stopped');
    expect(notice?.action).toBeNull();
  });

  it('tells a hosted workspace to wait when the key of the server is refused', () => {
    const notice = noticeFor(
      state({ mode: 'hosted', workspace: workspace({ hasKey: false, creditState: 'key_refused' }) }),
    );
    expect(notice?.state).toBe('hosted_source_down');
    expect(notice?.action).toBeNull();
    expect(notice?.blocksAdding).toBeTruthy();
  });
});

describe('the notice for a workspace on a server that sells subscriptions', () => {
  /** A hosted workspace as the app state describes it for one reason that stops its refreshes. */
  function hosted(
    stopReason: WorkspaceBillingState['stopReason'],
    overrides: Partial<WorkspaceAppState> = {},
  ): AppStateResponse {
    const subscriptionState =
      stopReason === 'not_subscribed' ? 'none' : stopReason === 'subscription_ended' ? 'ended' : 'active';
    return state({
      mode: 'hosted',
      signUpOpen: true,
      workspace: workspace({
        hasKey: false,
        billing: { subscriptionState, stopReason, providerUnavailable: stopReason === 'provider_unavailable' },
        ...overrides,
      }),
    });
  }

  it('offers an account that has not subscribed "Subscribe" on the billing page, and blocks adding with that reason', () => {
    const notice = noticeFor(hosted('not_subscribed', { readsSampleData: true }));

    expect(notice?.state).toBe('hosted_not_subscribed');
    expect(notice?.tone).toBe('info');
    expect(notice?.message).toBe('You are looking at sample data. Subscribe to track your own competitors.');
    expect(notice?.action).toEqual({ kind: 'page', label: 'Subscribe', to: '/billing' });
    expect(notice?.secondaryAction).toBeNull();
    expect(notice?.blocksAdding).toBe('Subscribe to add competitors.');
  });

  it('offers an account whose subscription ended "Subscribe again", and keeps its history readable', () => {
    const notice = noticeFor(hosted('subscription_ended'));

    expect(notice?.state).toBe('hosted_subscription_ended');
    expect(notice?.tone).toBe('warning');
    expect(notice?.message).toBe(
      'Your subscription has ended, so refreshes are stopped. Your history stays readable.',
    );
    expect(notice?.action).toEqual({ kind: 'page', label: 'Subscribe again', to: '/billing' });
    expect(notice?.blocksAdding).toBe('Your subscription has ended. Subscribe again to add competitors.');
  });

  it('says that the data is a sample to an account whose subscription ended before it tracked anything', () => {
    const notice = noticeFor(hosted('subscription_ended', { readsSampleData: true }));

    expect(notice?.message).toBe(
      'You are looking at sample data. Your subscription has ended. Subscribe again to track your own competitors.',
    );
    expect(notice?.action).toEqual({ kind: 'page', label: 'Subscribe again', to: '/billing' });
  });

  it('offers an account whose balance is used up "Top up", and blocks adding with that reason', () => {
    const notice = noticeFor(hosted('balance_used_up', { creditState: 'out_of_credits', creditsNeeded: 10 }));

    expect(notice?.state).toBe('hosted_balance_used_up');
    expect(notice?.tone).toBe('warning');
    expect(notice?.message).toBe(
      'Your allowance and your top-up balance are used up, so refreshes are stopped. Your history stays readable. ' +
        'A top-up or the next paid period starts them again.',
    );
    expect(notice?.action).toEqual({ kind: 'page', label: 'Top up', to: '/billing' });
    expect(notice?.blocksAdding).toBe('Your balance is used up. Top up to add competitors.');
  });

  it('tells an account that the data provider is unavailable, with no action, and leaves adding open', () => {
    const notice = noticeFor(hosted('provider_unavailable'));

    expect(notice?.state).toBe('hosted_provider_unavailable');
    expect(notice?.tone).toBe('warning');
    expect(notice?.message).toBe(
      'The data provider is unavailable, so refreshes are stopped. Your history stays readable. ' +
        'Tracking resumes by itself, and there is nothing you need to do.',
    );
    expect(notice?.action).toBeNull();
    expect(notice?.secondaryAction).toBeNull();
    expect(notice?.blocksAdding).toBeNull();
  });

  it('says nothing to a subscribed account that nothing stops', () => {
    expect(noticeFor(hosted(null))).toBeNull();
  });

  it('never tells such an account about a key or about the account at the data source', () => {
    for (const reason of ['not_subscribed', 'subscription_ended', 'balance_used_up', 'provider_unavailable'] as const) {
      const notice = noticeFor(hosted(reason, { creditState: reason === 'balance_used_up' ? 'out_of_credits' : 'ok' }));
      const words = `${notice?.message} ${notice?.blocksAdding ?? ''} ${notice?.action?.label ?? ''}`;
      expect(words, reason).not.toMatch(/\bkey\b|Vexqo/i);
    }
  });
});
