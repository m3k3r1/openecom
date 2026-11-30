// Sign-in with email and password, on better-auth. Its tables are in
// db/auth-schema.ts. This file adds what the product needs on top: a
// workspace for each account, closed sign-up on a self-hosted install, a
// password reset that ends every other way into the account, and rate limits
// by client address.

import type { HttpBindings } from '@hono/node-server';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { APIError } from 'better-auth/api';
import { betterAuth } from 'better-auth/minimal';
import { and, eq, isNull } from 'drizzle-orm';
import type { Context } from 'hono';
import * as authSchema from '../db/auth-schema';
import { type Database, writeTransaction } from '../db/client';
import { agentToken, digestSettings, workspace, workspaceMember } from '../db/schema';
import type { Env } from '../env';
import type { SendMail } from '../mail';

export interface AuthDeps {
  env: Env;
  db: Database;
  /** Sends the reset mail. Without it, a password is reset from the command line only. */
  sendMail: SendMail | undefined;
}

// The page of the web app that takes the token from a reset mail and asks for
// the new password.
const RESET_PAGE = '/reset-password';
// How long a reset link works. The reset mail says "one hour".
const RESET_LINK_SECONDS = 60 * 60;

// Ten tries a minute from one address, for the routes that check a password
// or a reset token.
const ATTEMPTS = { window: 60, max: 10 };
// Three a minute, because each of these sends a mail.
const RESET_MAILS = { window: 60, max: 3 };

// better-auth reads the client address from this header and from no other.
// `handleAuth` sets it on every request, so a value a client sends is never read.
const CLIENT_ADDRESS_HEADER = 'x-client-address';

function signUpClosed(): APIError {
  return new APIError('FORBIDDEN', {
    code: 'SIGN_UP_CLOSED',
    message: 'This install already has its account, so sign-up is closed. Sign in with that account.',
  });
}

function hasWorkspace(db: Database): boolean {
  return db.select({ id: workspace.id }).from(workspace).limit(1).get() !== undefined;
}

/**
 * Whether a new account can be made now. A self-hosted install has one
 * account, so its sign-up is open only until that account exists. The hooks
 * below refuse a sign-up by the same rule.
 */
export function signUpOpen({ env, db }: { env: Pick<Env, 'APP_MODE'>; db: Database }): boolean {
  return env.APP_MODE !== 'selfhost' || !hasWorkspace(db);
}

/**
 * Ends every way into an account that was open before its password was
 * reset: the user's sessions, the agent tokens of the user's workspace, and
 * the workspace's digest destinations. Email addresses are not verified, so a reset
 * may hand an account to a new person, and whoever held it before must not
 * keep a way back in. Both reset paths call this.
 *
 * Deleting a session row ends that session at once. That holds while
 * better-auth's cookie cache stays off, which is its default.
 */
function endAccess(db: Database, userId: string, now: number): void {
  writeTransaction(db, (tx) => {
    tx.delete(authSchema.session).where(eq(authSchema.session.userId, userId)).run();

    const member = tx
      .select({ workspaceId: workspaceMember.workspaceId })
      .from(workspaceMember)
      .where(eq(workspaceMember.userId, userId))
      .get();
    if (!member) return;

    tx.update(agentToken)
      .set({ revokedAt: now })
      .where(and(eq(agentToken.workspaceId, member.workspaceId), isNull(agentToken.revokedAt)))
      .run();
    tx.update(digestSettings)
      .set({ emailEnabled: false, emailAddress: null, slackEnabled: false, slackWebhookEncrypted: null })
      .where(eq(digestSettings.workspaceId, member.workspaceId))
      .run();
  });
}

/**
 * Builds the sign-in service. The server makes one and puts it in `AppDeps`.
 * `createApp` mounts its HTTP routes under /api/auth/.
 */
export function createAuth({ env, db, sendMail }: AuthDeps) {
  const selfHosted = env.APP_MODE === 'selfhost';

  return betterAuth({
    // The public address is fixed here, so better-auth never derives it from
    // a request's Host header.
    baseURL: env.APP_URL,
    secret: env.APP_SECRET,
    // The adapter's `transaction` option stays off. This database driver is
    // synchronous, and its transactions cannot wait for the async steps
    // better-auth would run inside one.
    database: drizzleAdapter(db, { provider: 'sqlite', schema: authSchema }),

    emailAndPassword: {
      enabled: true,
      // Without a mail sender better-auth answers a reset request with an
      // error, and the password is reset with scripts/reset-password.ts.
      sendResetPassword:
        sendMail &&
        (async ({ user, token }) => {
          // better-auth also offers a ready link. It is not used, because it
          // carries a redirect address that came in with the request.
          const link = new URL(RESET_PAGE, env.APP_URL);
          link.searchParams.set('token', token);
          // Not awaited. The time a mail server takes to answer would tell
          // the caller whether the address has an account.
          sendMail({
            to: user.email,
            subject: 'Reset your password',
            text: [
              'Someone asked to reset the password of your account. To choose a new password, open this link:',
              link.href,
              'The link works for one hour. A reset signs you out everywhere, revokes your agent tokens and ' +
                'removes your digest destinations, so you will set those up again.',
              'If you did not ask for this, ignore this mail. Your password stays as it is.',
            ].join('\n\n'),
          }).catch((error: unknown) => {
            console.error('A password reset mail could not be sent.', error);
          });
        }),
      resetPasswordTokenExpiresIn: RESET_LINK_SECONDS,
      // better-auth deletes the user's sessions before it saves the new
      // password, so a failure in between leaves the old password and no
      // open session.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => endAccess(db, user.id, Date.now()),
    },

    rateLimit: {
      // better-auth limits only when NODE_ENV is production unless it is told to.
      enabled: true,
      customRules: {
        '/sign-in/email': ATTEMPTS,
        '/sign-up/email': ATTEMPTS,
        '/reset-password': ATTEMPTS,
        '/request-password-reset': RESET_MAILS,
      },
    },
    advanced: { ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] } },

    databaseHooks: {
      user: {
        create: {
          // A self-hosted install has one account. This refuses a later
          // sign-up before anything is written.
          before: async () => {
            if (selfHosted && hasWorkspace(db)) throw signUpClosed();
          },
          // Every account gets a workspace of its own. On a self-hosted
          // install the check runs again here, in the same transaction that
          // creates the workspace: first sign-ups that arrive together all
          // pass the check above, and only one of them may stay.
          after: async (user) => {
            const joined = writeTransaction(db, (tx) => {
              if (selfHosted && hasWorkspace(tx)) {
                // Deleting the user deletes its password and session with it.
                tx.delete(authSchema.user).where(eq(authSchema.user.id, user.id)).run();
                return false;
              }
              const created = tx
                .insert(workspace)
                .values({ name: user.name.trim() || user.email, createdAt: Date.now() })
                .returning({ id: workspace.id })
                .get();
              tx.insert(workspaceMember).values({ workspaceId: created.id, userId: user.id, role: 'admin' }).run();
              return true;
            });
            if (!joined) throw signUpClosed();
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * The address a request comes from, or undefined when it cannot be told. With
 * TRUSTED_CLIENT_ADDRESS_HEADER set it is read from that header, and
 * otherwise from the connection.
 */
export function clientAddress(c: Context, env: Pick<Env, 'TRUSTED_CLIENT_ADDRESS_HEADER'>): string | undefined {
  const header = env.TRUSTED_CLIENT_ADDRESS_HEADER;
  // A proxy appends the address it saw to whatever list the client sent, so
  // the last entry is the only one a client cannot choose.
  const forwarded = header ? c.req.header(header)?.split(',').at(-1)?.trim() : undefined;
  // A request that did not come through the proxy has no such header, and a
  // request made in a test has no connection.
  return forwarded || (c.env as Partial<HttpBindings> | undefined)?.incoming?.socket.remoteAddress;
}

/** The Hono handler for better-auth's routes. It tells better-auth the client address, for its rate limits. */
export function handleAuth({ auth, env }: { auth: Auth; env: Env }) {
  return (c: Context): Promise<Response> => {
    const headers = new Headers(c.req.raw.headers);
    const address = clientAddress(c, env);
    if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
    else headers.delete(CLIENT_ADDRESS_HEADER);
    return auth.handler(new Request(c.req.raw, { headers }));
  };
}

/** A password could not be reset from the command line. The message says why, for the person at the terminal. */
export class PasswordResetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PasswordResetError';
  }
}

/**
 * Sets a new password for the account with this email address, for an
 * install with no mail server. scripts/reset-password.ts calls it. Like a
 * reset by email, it ends the account's sessions, agent tokens and digest destinations.
 */
export async function resetPassword(
  { auth, db }: { auth: Auth; db: Database },
  email: string,
  newPassword: string,
): Promise<void> {
  const context = await auth.$context;

  const { minPasswordLength, maxPasswordLength } = context.password.config;
  if (newPassword.length < minPasswordLength || newPassword.length > maxPasswordLength) {
    throw new PasswordResetError(
      `The new password must have between ${minPasswordLength} and ${maxPasswordLength} characters.`,
    );
  }
  const found = await context.internalAdapter.findUserByEmail(email);
  if (!found) throw new PasswordResetError(`No account has the email address ${email}.`);

  const hash = await context.password.hash(newPassword);
  // Access ends before the password changes, in the order better-auth's own
  // reset uses. A failure in between then leaves the old password and no way
  // in, and never a new password with the old ways in still open.
  endAccess(db, found.user.id, Date.now());
  await context.internalAdapter.updatePassword(found.user.id, hash);
}
