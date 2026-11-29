// Ties a request to one workspace. `resolveSession` runs for every route under
// /api/ and reads the session cookie. A handler then asks for the workspace id
// and passes it to each data function, which filters by it.

import { eq } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { Database } from '../db/client';
import { workspaceMember } from '../db/schema';
import type { Auth } from './auth';

/** Who makes the request, and the one workspace that user belongs to. */
export interface WorkspaceSession {
  userId: string;
  workspaceId: string;
}

/** The type argument of the app and of every route group: `new Hono<AppEnv>()`. */
export type AppEnv = { Variables: { session: WorkspaceSession | undefined } };

function signInRequired(): Response {
  return Response.json({ code: 'UNAUTHORIZED', message: 'Sign in to continue.' }, { status: 401 });
}

/**
 * Reads the session cookie and puts the user id and workspace id on the
 * context. A request with no valid session goes on with nothing set, so a
 * handler can tell the two apart with `currentSession`.
 */
export function resolveSession({ auth, db }: { auth: Auth; db: Database }): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const signedIn = await auth.api.getSession({ headers: c.req.raw.headers });
    if (signedIn) {
      const member = db
        .select({ workspaceId: workspaceMember.workspaceId })
        .from(workspaceMember)
        .where(eq(workspaceMember.userId, signedIn.user.id))
        .get();
      // A user with no workspace has nothing to act on, so it counts as signed out.
      if (member) c.set('session', { userId: signedIn.user.id, workspaceId: member.workspaceId });
    }
    await next();
  };
}

/** Answers 401 to a request with no session. Put it in front of a route or a group of routes. */
export const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!currentSession(c)) return signInRequired();
  await next();
};

/** The session of the request, or undefined when it has none. */
export function currentSession(c: Context<AppEnv>): WorkspaceSession | undefined {
  return c.get('session');
}

/**
 * The workspace id of the request, to pass to a data function. With no
 * session it ends the request with 401, so a route that forgot
 * `requireSession` still cannot read or write without one.
 */
export function currentWorkspaceId(c: Context<AppEnv>): string {
  const session = currentSession(c);
  if (!session) throw new HTTPException(401, { res: signInRequired() });
  return session.workspaceId;
}
