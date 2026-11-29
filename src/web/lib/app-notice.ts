// Where the install and the workspace stand, as one message and one action.
// The notice strip above the pages shows it, and a control that the state
// blocks carries its reason. This is the one place that words a state, so a
// new state is added here and nowhere else.

import { dataSourceName } from '../../shared/name';
import type { AppStateResponse } from '../../shared/types';
import { formatCredits } from './format';

/** Where an action leads: a page of this app, or an address outside it. */
export type NoticeAction =
  | { kind: 'page'; label: string; to: '/sign-up' | '/sign-in' | '/settings' }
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
    | 'hosted_out_of_credits';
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
 * The notice for the app state, or null when nothing stands in the way. Each
 * row of the table of modes has one answer here:
 *
 * - no session: sample data, and the action is to make an account or sign in
 * - self-hosted with no key: sample data, and the action is to enter a key
 * - self-hosted with a valid key: nothing
 * - self-hosted with a refused key or no credits: refreshes are stopped, and
 *   the action is to check the key or to buy credits
 * - hosted with no data source for the workspace: sample data, and waiting
 * - hosted with a balance: nothing
 * - hosted with the credits used up or the server's key failing: refreshes are
 *   stopped, and waiting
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
