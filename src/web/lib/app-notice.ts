// Where the install and the workspace stand, as one message and one action.
// The notice strip above the pages shows it, and a control that the state
// blocks carries its reason. This is the one place that words a state, so a
// new state is added here and nowhere else.

import { dataSourceName } from '../../shared/name';
import type { AppStateResponse, HostedStopReason, WorkspaceAppState } from '../../shared/types';
import { formatCredits } from './format';

/** Where an action leads: a page of this app, or an address outside it. */
export type NoticeAction =
  | { kind: 'page'; label: string; to: '/sign-up' | '/sign-in' | '/settings' | '/billing' }
  | { kind: 'external'; label: string; href: string };

export interface AppNotice {
  /** A stable name for the state, for tests and for styling by state. */
  state:
    | 'first_account'
    | 'visitor'
    | 'visitor_sign_in'
    | 'no_key'
    | 'key_refused'
    | 'out_of_credits'
    | 'hosted_no_data'
    | 'hosted_source_down'
    | 'hosted_out_of_credits'
    | 'hosted_not_subscribed'
    | 'hosted_subscription_ended'
    | 'hosted_balance_used_up'
    | 'hosted_provider_unavailable';
  tone: 'info' | 'warning' | 'destructive';
  message: string;
  /** What the user can do about it. Null when there is nothing to do but wait. */
  action: NoticeAction | null;
  /** A second way on, for a visitor who has an account already. */
  secondaryAction: NoticeAction | null;
  /**
   * Why a competitor cannot be added or looked up now. Null when it can. The
   * controls that need it stay visible, are disabled, and show this sentence.
   */
  blocksAdding: string | null;
}

const SAMPLE = 'You are looking at sample data.';
const HISTORY_STAYS = 'Your history stays readable.';

/**
 * The notice for a workspace on a server that sells subscriptions, by the
 * reason its refreshes are stopped. The key and the account at the data
 * source are the operator's there, so no sentence names either.
 *
 * The first three reasons are the account's own to end, on the billing page,
 * and each blocks adding and searching. The last is the operator's: the
 * account can do nothing about it, so the notice has no action. It leaves
 * adding open, because the next request that the data provider answers is
 * what ends it.
 */
function billingNotice(workspace: WorkspaceAppState, reason: HostedStopReason | null): AppNotice | null {
  const toBilling = (label: string): NoticeAction => ({ kind: 'page', label, to: '/billing' });

  switch (reason) {
    case null:
      return null;
    case 'not_subscribed':
      return {
        state: 'hosted_not_subscribed',
        tone: 'info',
        message: `${SAMPLE} Subscribe to track your own competitors.`,
        action: toBilling('Subscribe'),
        secondaryAction: null,
        blocksAdding: 'Subscribe to add competitors.',
      };
    case 'subscription_ended':
      return {
        state: 'hosted_subscription_ended',
        tone: 'warning',
        // An account that ended before it tracked anything reads the sample set again.
        message: workspace.readsSampleData
          ? `${SAMPLE} Your subscription has ended. Subscribe again to track your own competitors.`
          : `Your subscription has ended, so refreshes are stopped. ${HISTORY_STAYS}`,
        action: toBilling('Subscribe again'),
        secondaryAction: null,
        blocksAdding: 'Your subscription has ended. Subscribe again to add competitors.',
      };
    case 'balance_used_up':
      return {
        state: 'hosted_balance_used_up',
        tone: 'warning',
        message: `Your allowance and your top-up balance are used up, so refreshes are stopped. ${HISTORY_STAYS} A top-up or the next paid period starts them again.`,
        action: toBilling('Top up'),
        secondaryAction: null,
        blocksAdding: 'Your balance is used up. Top up to add competitors.',
      };
    case 'provider_unavailable':
      return {
        state: 'hosted_provider_unavailable',
        tone: 'warning',
        message: `The data provider is unavailable, so refreshes are stopped. ${HISTORY_STAYS} Tracking resumes by itself, and there is nothing you need to do.`,
        action: null,
        secondaryAction: null,
        blocksAdding: null,
      };
  }
}

/**
 * The notice for the app state, or null when nothing stands in the way. Each
 * row of the table of modes has one answer here:
 *
 * - no session: sample data, and the action is to make an account or sign in
 * - self-hosted with no key: sample data, and the action is to enter a key
 * - self-hosted with a valid key: nothing
 * - self-hosted with a refused key or no credits: refreshes are stopped, and
 *   the action is to check the key or to buy credits
 * - hosted, on a server that sells subscriptions: by the reason the server
 *   gives, with the action on the billing page (`billingNotice`)
 * - hosted with no billing and no data source for the workspace: sample data,
 *   and waiting
 * - hosted with no billing and the server's own account failing: refreshes
 *   are stopped, and waiting
 */
export function noticeFor(appState: AppStateResponse): AppNotice | null {
  const { workspace, mode } = appState;

  if (workspace === null) {
    if (appState.needsFirstAccount) {
      return {
        state: 'first_account',
        tone: 'info',
        message: `${SAMPLE} Create the admin account to track your own competitors.`,
        action: { kind: 'page', label: 'Create the admin account', to: '/sign-up' },
        secondaryAction: null,
        blocksAdding: 'Create the admin account to add competitors.',
      };
    }
    if (appState.signUpOpen) {
      return {
        state: 'visitor',
        tone: 'info',
        message: `${SAMPLE} Create an account to track your own competitors.`,
        action: { kind: 'page', label: 'Create account', to: '/sign-up' },
        secondaryAction: { kind: 'page', label: 'Sign in', to: '/sign-in' },
        blocksAdding: 'Create an account or sign in to add competitors.',
      };
    }
    return {
      state: 'visitor_sign_in',
      tone: 'info',
      message: `${SAMPLE} Sign in to see your own competitors.`,
      action: { kind: 'page', label: 'Sign in', to: '/sign-in' },
      secondaryAction: null,
      blocksAdding: 'Sign in to add competitors.',
    };
  }

  // A server that sells subscriptions says in its own words why a workspace is stopped.
  if (workspace.billing) return billingNotice(workspace, workspace.billing.stopReason);

  if (mode === 'hosted') {
    if (workspace.creditState === 'out_of_credits') {
      return {
        state: 'hosted_out_of_credits',
        tone: 'warning',
        message: `The credits of this period are used up, so refreshes are stopped. ${HISTORY_STAYS} Refreshes start again when the next period begins.`,
        action: null,
        secondaryAction: null,
        blocksAdding: 'The credits of this period are used up, so no competitor can be added until the next period.',
      };
    }
    if (workspace.creditState === 'key_refused') {
      return {
        state: 'hosted_source_down',
        tone: 'warning',
        message: `${dataSourceName} is not answering for this server, so refreshes are stopped. ${HISTORY_STAYS} They start again by themselves, and there is nothing you need to do.`,
        action: null,
        secondaryAction: null,
        blocksAdding: `${dataSourceName} is not answering for this server, so no competitor can be added right now.`,
      };
    }
    if (workspace.readsSampleData) {
      return {
        state: 'hosted_no_data',
        tone: 'info',
        message: `${SAMPLE} Tracking is not switched on for this workspace yet.`,
        action: null,
        secondaryAction: null,
        blocksAdding: 'Tracking is not switched on for this workspace yet.',
      };
    }
    return null;
  }

  if (!workspace.hasKey) {
    const enterKey: NoticeAction = { kind: 'page', label: 'Enter a key', to: '/settings' };
    return {
      state: 'no_key',
      tone: workspace.readsSampleData ? 'info' : 'warning',
      message: workspace.readsSampleData
        ? `${SAMPLE} Enter your ${dataSourceName} API key to track your own competitors.`
        : `No ${dataSourceName} API key is set, so refreshes are stopped. ${HISTORY_STAYS}`,
      action: enterKey,
      secondaryAction: null,
      blocksAdding: `Enter a ${dataSourceName} API key to add competitors.`,
    };
  }

  if (workspace.creditState === 'key_refused') {
    return {
      state: 'key_refused',
      tone: 'destructive',
      message: `${dataSourceName} refused the API key, so refreshes are stopped. ${HISTORY_STAYS}`,
      action: { kind: 'page', label: 'Check the key', to: '/settings' },
      secondaryAction: null,
      blocksAdding: `${dataSourceName} refused the API key. Save a working key to add competitors.`,
    };
  }

  if (workspace.creditState === 'out_of_credits') {
    const needed =
      workspace.creditsNeeded === null
        ? 'Refreshes start again once the account has credits.'
        : `Refreshes start again once the balance covers ${formatCredits(workspace.creditsNeeded)}.`;
    return {
      state: 'out_of_credits',
      tone: 'warning',
      message: `The ${dataSourceName} account is out of credits, so refreshes are stopped. ${HISTORY_STAYS} ${needed}`,
      action: { kind: 'external', label: 'Buy credits', href: workspace.buyCreditsUrl },
      secondaryAction: null,
      blocksAdding: `The ${dataSourceName} account is out of credits. Buy credits to add competitors.`,
    };
  }

  return null;
}
