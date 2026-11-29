// The one route the web app loads before anything else, at /api/app-state.
// It needs no session, because it also tells a visitor whether there is an
// account to sign in to. With a session it adds where the workspace stands.

import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { dataSourceUrl } from '../../shared/name';
import type {
  AppStateResponse,
  CreditState,
  HostedStopReason,
  WorkspaceAppState,
  WorkspaceBillingState,
} from '../../shared/types';
import type { AppDeps } from '../app';
import { signUpOpen } from '../auth/auth';
import { type AppEnv, currentSession } from '../auth/workspace';
import { billingAccountOf } from '../billing/allowance';
import { workspace } from '../db/schema';
import { readsSampleData } from '../sample/data';

export function appStateRoutes({
  db,
  env,
  sendMail,
  vexqo,
  billing,
}: Pick<AppDeps, 'db' | 'env' | 'sendMail' | 'vexqo' | 'billing'>) {
  const routes = new Hono<AppEnv>();

  /**
   * Where a workspace stands with its subscription, on a server that sells
   * them. The first reason that holds is the one given, and the ones a user
   * can act on come first.
   */
  function billingState(workspaceId: string, creditState: CreditState): WorkspaceBillingState | undefined {
    if (!billing) return undefined;
    const subscriptionState = billingAccountOf(db, workspaceId)?.subscriptionState ?? 'none';
    const providerUnavailable = billing.serverAccount.failure() !== null;

    let stopReason: HostedStopReason | null = null;
    if (subscriptionState === 'none') stopReason = 'not_subscribed';
    else if (subscriptionState === 'ended') stopReason = 'subscription_ended';
    // On such a server the stopped state of a workspace is about its own balance, never about a key.
    else if (creditState !== 'ok') stopReason = 'balance_used_up';
    else if (providerUnavailable) stopReason = 'provider_unavailable';
    return { subscriptionState, stopReason, providerUnavailable };
  }

  function workspaceState(workspaceId: string): WorkspaceAppState | null {
    const row = db.select().from(workspace).where(eq(workspace.id, workspaceId)).get();
    if (!row) return null;
    const hosted = billingState(workspaceId, row.creditState);
    return {
      id: row.id,
      name: row.name,
      readsSampleData: readsSampleData({ db, vexqo }, workspaceId),
      hasKey: row.vexqoKeyEncrypted !== null,
      creditState: row.creditState,
      creditsNeeded: row.creditsNeeded,
      buyCreditsUrl: dataSourceUrl,
      // Left out, and not null, on a server with no billing.
      ...(hosted ? { billing: hosted } : {}),
    };
  }

  routes.get('/', (c) => {
    const session = currentSession(c);
    const open = signUpOpen({ env, db });
    return c.json({
      mode: env.APP_MODE,
      signUpOpen: open,
      // On a self-hosted install sign-up is open exactly as long as no account exists.
      needsFirstAccount: env.APP_MODE === 'selfhost' && open,
      // The sign-in service sends a reset mail only when it has a sender.
      passwordResetByMail: sendMail !== undefined,
      workspace: session ? workspaceState(session.workspaceId) : null,
    } satisfies AppStateResponse);
  });

  return routes;
}
