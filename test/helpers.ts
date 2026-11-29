// Shared set-up for server tests. It has no test-runner imports, so a script
// can use it as well.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { type AppDeps, createApp } from '../src/server/app';
import { createAuth } from '../src/server/auth/auth';
import { openDatabase } from '../src/server/db/client';
import { workspaceMember } from '../src/server/db/schema';
import { parseEnv } from '../src/server/env';
import { createMailer, type MailMessage } from '../src/server/mail';

// Long enough to pass the settings check, and not a real secret.
const TEST_APP_SECRET = 'f3a9c1d27b6e4805a1c93d5e7f20b4c68d1e';

export interface TestDeps {
  /** What `createApp` and the services take. */
  deps: AppDeps;
  /**
   * Every message the server sent, oldest first. It fills only when the
   * settings have the mail group. No test sends real mail.
   */
  mailbox: (MailMessage & { from: string })[];
  /** Closes the database and deletes its folder. Call it when the test ends. */
  cleanup(): void;
}

/**
 * Returns dependencies on a new, empty database with every migration applied.
 * The database is a real file in a temporary folder of its own, so tests do
 * not share data. `settings` adds to or replaces the environment the settings
 * are parsed from, for example `{ APP_MODE: 'hosted', APP_URL: 'https://app.example' }`.
 * The data folder is always the temporary one. With the five mail settings,
 * the server gets a mailer that puts each message in `mailbox` and connects
 * to nothing.
 */
export function createTestDeps(settings: Record<string, string> = {}): TestDeps {
  const dataDir = mkdtempSync(join(tmpdir(), 'tracker-test-'));
  const env = parseEnv({ APP_SECRET: TEST_APP_SECRET, ...settings, DATA_DIR: dataDir });
  const database = openDatabase(env.DATA_DIR);

  const mailbox: TestDeps['mailbox'] = [];
  const sendMail =
    env.mail &&
    createMailer(env.mail, {
      async sendMail(message) {
        mailbox.push(message);
      },
    });
  const auth = createAuth({ env, db: database.db, sendMail });

  return {
    deps: { env, db: database.db, auth, sendMail },
    mailbox,
    cleanup() {
      database.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * The third argument of `app.request` for a request that arrives from
 * `address`. A request made with no connection has no client address.
 */
export function connectionFrom(address: string) {
  return { incoming: { socket: { remoteAddress: address } } };
}

export interface SignedInUser {
  /** Send these with a request to make it as this user. They hold the session cookie. */
  headers: Record<string, string>;
  userId: string;
  workspaceId: string;
  email: string;
  password: string;
}

let signUps = 0;

/**
 * Signs a new user up through the app's own sign-up route and returns what a
 * test needs to act as that user. Each call uses a new email address unless
 * one is given. In self-hosted mode only the first sign-up on a database
 * succeeds, so a test that needs two users sets `APP_MODE: 'hosted'`.
 */
export async function signUp(
  deps: AppDeps,
  user: { email?: string; password?: string; name?: string } = {},
): Promise<SignedInUser> {
  signUps += 1;
  const email = user.email ?? `person-${signUps}@example.test`;
  const password = user.password ?? 'a test password';

  const response = await createApp(deps).request(
    '/api/auth/sign-up/email',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: user.name ?? `Person ${signUps}`, email, password }),
    },
    // Sign-up is rate limited by client address. A new address for each call
    // keeps a test file with many sign-ups under the limit.
    connectionFrom(`10.${(signUps >> 16) & 255}.${(signUps >> 8) & 255}.${signUps & 255}`),
  );
  if (response.status !== 200) {
    throw new Error(`Sign-up of ${email} answered ${response.status}: ${await response.text()}`);
  }

  const { user: created } = (await response.json()) as { user: { id: string } };
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  const member = deps.db
    .select({ workspaceId: workspaceMember.workspaceId })
    .from(workspaceMember)
    .where(eq(workspaceMember.userId, created.id))
    .get();
  if (!member) throw new Error(`Sign-up of ${email} made no workspace`);

  return { headers: { cookie }, userId: created.id, workspaceId: member.workspaceId, email, password };
}
