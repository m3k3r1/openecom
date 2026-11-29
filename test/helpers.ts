// Shared set-up for server tests. It has no test-runner imports, so a script
// can use it as well.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { eq } from 'drizzle-orm';
import { type AppDeps, createApp } from '../src/server/app';
import { createAuth } from '../src/server/auth/auth';
import { tokenSpendGuard } from '../src/server/auth/tokens';
import { balanceGuard, createHostedBilling, hostedKeyRules } from '../src/server/billing/allowance';
import { createFakeBillingProvider, type FakeBillingProvider } from '../src/server/billing/provider';
import { openDatabase } from '../src/server/db/client';
import { encryptSecret } from '../src/server/db/crypto';
import { workspace, workspaceMember } from '../src/server/db/schema';
import { parseEnv } from '../src/server/env';
import { createMailer, type MailMessage } from '../src/server/mail';
import { createVexqoProvider } from '../src/server/vexqo/provider';
import type { QueueTime } from '../src/server/vexqo/queue';
import type { AgentTokenCreatedResponse } from '../src/shared/types';
import { createFakeMediaHost, type FakeMediaHost } from './fake-media';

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
  /**
   * What the server reaches in place of the hosts of images and videos. It
   * also says how much disk space is free. No test fetches a real file.
   */
  mediaHost: FakeMediaHost;
  /**
   * What the server reaches in place of the payment provider, when the
   * settings make it a hosted server that sells subscriptions. A test decides
   * what it reports as paid. No test reaches a real payment provider.
   */
  payments: FakeBillingProvider;
  /** Closes the database and deletes its folder. Call it when the test ends. */
  cleanup(): void;
}

export interface TestDepsOptions {
  /**
   * What the server calls in place of `fetch` to reach Vexqo. Pass the
   * `fetch` of a `createFakeVexqo()`. Without it, a request to Vexqo throws.
   */
  vexqoFetch?: typeof fetch;
  /**
   * The clock of the requests to Vexqo, and of the billing ledger. Pass a
   * `createTestClock()`, or a test that sends more requests than a minute
   * allows waits out that minute.
   */
  time?: QueueTime;
}

/** A clock a test moves by hand. Waiting on it takes no time: the wait moves the clock on and ends at once. */
export interface TestClock extends QueueTime {
  /** Moves the clock on by `ms`. */
  advance(ms: number): void;
}

/** A clock that starts at `start`, in milliseconds since 1970, and stands still until it is moved. */
export function createTestClock(start = Date.UTC(2026, 10, 10, 9)): TestClock {
  let current = start;
  return {
    now: () => current,
    sleep: async (ms) => {
      current += ms;
    },
    advance(ms) {
      current += ms;
    },
  };
}

// A test that reaches Vexqo without a fake would call the real API.
const noVexqo: typeof fetch = async () => {
  throw new Error('This test made a request to Vexqo. Pass the fetch of a fake to createTestDeps as `vexqoFetch`.');
};

/**
 * Returns dependencies on a new, empty database with every migration applied.
 * The database is a real file in a temporary folder of its own, so tests do
 * not share data. `settings` adds to or replaces the environment the settings
 * are parsed from, for example `{ APP_MODE: 'hosted', APP_URL: 'https://app.example' }`.
 * The data folder is always the temporary one. With the five mail settings,
 * the server gets a mailer that puts each message in `mailbox` and connects
 * to nothing. The images and videos of creatives come from `mediaHost`, which
 * answers every address with a small file of its own. With hosted mode and the
 * four billing settings, the server sells subscriptions through `payments`,
 * a payment provider that runs inside the test.
 */
export function createTestDeps(settings: Record<string, string> = {}, options: TestDepsOptions = {}): TestDeps {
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
  const payments = createFakeBillingProvider();
  // The settings decide whether there is billing, as in src/server/main.ts. The provider is always the fake.
  const billing = createHostedBilling({ env, sendMail, provider: () => payments, time: options.time });
  const vexqo = createVexqoProvider({
    env,
    db: database.db,
    fetch: options.vexqoFetch ?? noVexqo,
    time: options.time,
    // The same guards and rules as the server in src/server/main.ts.
    guards: [tokenSpendGuard({ db: database.db, time: options.time }), balanceGuard({ db: database.db, billing })],
    hosted: hostedKeyRules({ db: database.db, billing }),
  });
  const mediaHost = createFakeMediaHost();

  return {
    deps: { env, db: database.db, auth, sendMail, vexqo, media: mediaHost.access, billing },
    mailbox,
    mediaHost,
    payments,
    cleanup() {
      database.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

/**
 * Stores a Vexqo API key for a workspace, encrypted as the server keeps it.
 * On a self-hosted install a workspace reaches Vexqo with its own key, so a
 * test stores the key of its fake here. On the hosted version the key is the
 * `VEXQO_API_KEY` setting, and this does nothing for it.
 */
export function giveVexqoKey(deps: Pick<AppDeps, 'db' | 'env'>, workspaceId: string, apiKey: string): void {
  deps.db
    .update(workspace)
    .set({ vexqoKeyEncrypted: encryptSecret(apiKey, deps.env.APP_SECRET) })
    .where(eq(workspace.id, workspaceId))
    .run();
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

export interface TestToken {
  id: string;
  /** What an agent sends in its Authorization header. */
  secret: string;
}

/**
 * Makes an agent token for the user's workspace through the app's own route.
 * The token is read-only unless `access` gives it a daily credit limit.
 */
export async function createToken(
  deps: AppDeps,
  user: SignedInUser,
  access: { name?: string; dailyCreditLimit?: number } = {},
): Promise<TestToken> {
  const response = await createApp(deps).request('/api/agent-tokens', {
    method: 'POST',
    headers: { ...user.headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      name: access.name ?? 'Test agent',
      maySpend: access.dailyCreditLimit !== undefined,
      dailyCreditLimit: access.dailyCreditLimit,
    }),
  });
  if (response.status !== 201) {
    throw new Error(`Creating a token answered ${response.status}: ${await response.text()}`);
  }
  const created = (await response.json()) as AgentTokenCreatedResponse;
  return { id: created.token.id, secret: created.secret };
}

/** What a tool answered: whether it refused or failed, and the JSON of its text. */
export interface ToolAnswer<Body> {
  isError: boolean;
  body: Body;
  /** The text as the agent receives it. */
  text: string;
}

export interface TestAgent {
  client: Client;
  /** Calls a tool and reads the JSON it answered with. */
  call<Body = Record<string, unknown>>(name: string, input?: Record<string, unknown>): Promise<ToolAnswer<Body>>;
  close(): Promise<void>;
}

/**
 * Connects an MCP client to the app's agent endpoint with a token, the way an
 * agent would, with no port: the client's requests go straight into the app.
 * It throws when the endpoint refuses the token.
 */
export async function connectAgent(deps: AppDeps, secret: string): Promise<TestAgent> {
  const app = createApp(deps);
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', deps.env.APP_URL), {
    fetch: async (address, init) => app.request(address, init),
    requestInit: { headers: { authorization: `Bearer ${secret}` } },
  });
  await client.connect(transport);

  return {
    client,
    async call<Body>(name: string, input: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: input });
      const first = result.content[0];
      const text = first?.type === 'text' ? first.text : '';
      return { isError: result.isError === true, body: JSON.parse(text) as Body, text };
    },
    close: () => client.close(),
  };
}
