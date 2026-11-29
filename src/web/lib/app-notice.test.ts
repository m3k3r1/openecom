import { describe, expect, it } from 'vitest';
import type { AppStateResponse, WorkspaceAppState } from '../../shared/types';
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
