// The one route the web app loads before anything else, at /api/app-state.
// It needs no session, because it also tells a visitor whether there is an
// account to sign in to. With a session it adds where the workspace stands.

import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { dataSourceUrl } from '../../shared/name';
import type { AppStateResponse, WorkspaceAppState } from '../../shared/types';
import type { AppDeps } from '../app';
import { signUpOpen } from '../auth/auth';
import { type AppEnv, currentSession } from '../auth/workspace';
import { workspace } from '../db/schema';
import { readsSampleData } from '../sample/data';

export function appStateRoutes({ db, env, sendMail, vexqo }: Pick<AppDeps, 'db' | 'env' | 'sendMail' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  function workspaceState(workspaceId: string): WorkspaceAppState | null {
    const row = db.select().from(workspace).where(eq(workspace.id, workspaceId)).get();
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      readsSampleData: readsSampleData({ db, vexqo }, workspaceId),
      hasKey: row.vexqoKeyEncrypted !== null,
      creditState: row.creditState,
      creditsNeeded: row.creditsNeeded,
      buyCreditsUrl: dataSourceUrl,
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
