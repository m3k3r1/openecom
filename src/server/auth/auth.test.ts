import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectionFrom, createTestDeps, type SignedInUser, signUp, type TestDeps } from '../../../test/helpers';
import { type AppDeps, createApp } from '../app';
import { user as userTable } from '../db/auth-schema';
import { encryptSecret } from '../db/crypto';
import { agentToken, digestSettings, workspace, workspaceMember } from '../db/schema';
import { resetPassword } from './auth';
import { currentSession, currentWorkspaceId, requireSession } from './workspace';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };
const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not-a-real-password',
  MAIL_FROM: 'Tracker <tracker@example.test>',
};
const NOW = 1_800_000_000_000;

let test: TestDeps;

function setUp(settings: Record<string, string> = {}): TestDeps {
  test = createTestDeps(settings);
  return test;
}

afterEach(() => {
  test.cleanup();
});

function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

let signIns = 0;

/**
 * Signs in through the app and returns the response. Each call comes from an
 * address of its own, so these calls never add up to the rate limit.
 */
async function signIn(deps: AppDeps, email: string, password: string): Promise<Response> {
  signIns += 1;
  return createApp(deps).request(
    '/api/auth/sign-in/email',
    post({ email, password }),
    connectionFrom(`172.16.${(signIns >> 8) & 255}.${signIns & 255}`),
  );
}

/** The app, plus routes that show what a handler sees. */
function appWithProbes(deps: AppDeps) {
  const app = createApp(deps);
  app.get('/api/probe', (c) => c.json({ session: currentSession(c) ?? null }));
  app.post('/api/probe', requireSession, (c) => c.json({ session: currentSession(c) ?? null }));
  app.get('/api/probe/workspace', (c) => c.json({ workspaceId: currentWorkspaceId(c) }));
  return app;
}

async function sessionSeenBy(deps: AppDeps, headers: Record<string, string>): Promise<unknown> {
  const response = await appWithProbes(deps).request('/api/probe', { headers });
  return ((await response.json()) as { session: unknown }).session;
}

describe('sign-up on a self-hosted install', () => {
  it('makes the first person the admin of the one workspace, and refuses a second sign-up', async () => {
    const { deps } = setUp();
    const app = createApp(deps);

    const first = await app.request(
      '/api/auth/sign-up/email',
      post({ name: 'Ada', email: 'ada@example.test', password: 'correct horse battery' }),
      connectionFrom('203.0.113.1'),
    );

    expect(first.status).toBe(200);
    const { user } = (await first.json()) as { user: { id: string } };
    const workspaces = deps.db.select().from(workspace).all();
    expect(workspaces).toHaveLength(1);
    expect(deps.db.select().from(workspaceMember).all()).toEqual([
      expect.objectContaining({ userId: user.id, workspaceId: workspaces[0]?.id, role: 'admin' }),
    ]);

    const second = await app.request(
      '/api/auth/sign-up/email',
      post({ name: 'Grace', email: 'grace@example.test', password: 'another long password' }),
      connectionFrom('203.0.113.2'),
    );

    expect(second.status).toBe(403);
    expect(await second.json()).toEqual({
      code: 'SIGN_UP_CLOSED',
      message: expect.stringContaining('sign-up is closed'),
    });
    expect(deps.db.select().from(userTable).all()).toHaveLength(1);
    expect(deps.db.select().from(workspace).all()).toHaveLength(1);
    expect((await signIn(deps, 'grace@example.test', 'another long password')).status).toBe(401);
  });

  it('lets one first sign-up through when several arrive at the same moment', async () => {
    const { deps } = setUp();
    const app = createApp(deps);

    // Several, because password hashing runs a few at a time off the main
    // thread, and only sign-ups that finish it together reach the check together.
    const responses = await Promise.all(
      ['ada', 'grace', 'joan', 'mary', 'edith', 'hedy'].map((name, index) =>
        app.request(
          '/api/auth/sign-up/email',
          post({ name, email: `${name}@example.test`, password: 'correct horse battery' }),
          connectionFrom(`203.0.113.${index + 10}`),
        ),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([200, 403, 403, 403, 403, 403]);
    const users = deps.db.select().from(userTable).all();
    expect(users).toHaveLength(1);
    expect(deps.db.select().from(workspace).all()).toHaveLength(1);
    expect(deps.db.select().from(workspaceMember).all()).toEqual([
      expect.objectContaining({ userId: users[0]?.id, role: 'admin' }),
    ]);
  });
});

describe('sign-up on the hosted version', () => {
  it('gives each person a workspace of their own', async () => {
    const { deps } = setUp(HOSTED);

    const ada = await signUp(deps);
    const grace = await signUp(deps);

    expect(ada.workspaceId).not.toBe(grace.workspaceId);
    expect(deps.db.select().from(workspace).all()).toHaveLength(2);
    expect(deps.db.select().from(workspaceMember).all()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: ada.userId, workspaceId: ada.workspaceId, role: 'admin' }),
        expect.objectContaining({ userId: grace.userId, workspaceId: grace.workspaceId, role: 'admin' }),
      ]),
    );
  });
});

describe('a person', () => {
  it('can create the first account, sign out and sign back in', async () => {
    const { deps } = setUp();
    const app = createApp(deps);
    const ada = await signUp(deps, { email: 'ada@example.test', password: 'correct horse battery' });
    expect(await sessionSeenBy(deps, ada.headers)).toEqual({ userId: ada.userId, workspaceId: ada.workspaceId });

    const signedOut = await app.request('/api/auth/sign-out', post({}, ada.headers));

    expect(signedOut.status).toBe(200);
    expect(await sessionSeenBy(deps, ada.headers)).toBeNull();

    const signedIn = await signIn(deps, 'ada@example.test', 'correct horse battery');

    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ');
    expect(await sessionSeenBy(deps, { cookie })).toEqual({ userId: ada.userId, workspaceId: ada.workspaceId });
  });
});

describe('the workspace middleware', () => {
  it('hands a handler the user id and workspace id of a valid session', async () => {
    const { deps } = setUp();
    const ada = await signUp(deps);

    const response = await appWithProbes(deps).request('/api/probe', post({}, ada.headers));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ session: { userId: ada.userId, workspaceId: ada.workspaceId } });
  });

  it('lets a request with no session through to a handler, which sees that there is none', async () => {
    const { deps } = setUp();

    const response = await appWithProbes(deps).request('/api/probe');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ session: null });
  });

  it('answers 401 to a write with no session', async () => {
    const { deps } = setUp();

    const response = await appWithProbes(deps).request('/api/probe', post({}));

    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ code: 'UNAUTHORIZED', message: expect.any(String) });
  });

  it('answers 401 to a write with a cookie that is no session', async () => {
    const { deps } = setUp();
    const ada = await signUp(deps);
    const forged = ada.headers.cookie?.replace(/=[^.;]+/, '=someone-elses-token');

    const response = await appWithProbes(deps).request('/api/probe', post({}, { cookie: forged ?? '' }));

    expect(forged).not.toBe(ada.headers.cookie);
    expect(response.status).toBe(401);
  });

  it('answers 401 when a handler reads the workspace id and there is no session', async () => {
    const { deps } = setUp();
    const ada = await signUp(deps);
    const app = appWithProbes(deps);

    const signedOut = await app.request('/api/probe/workspace');
    const signedIn = await app.request('/api/probe/workspace', { headers: ada.headers });

    expect(signedOut.status).toBe(401);
    expect(await signedIn.json()).toEqual({ workspaceId: ada.workspaceId });
  });
});

describe('the reset script', () => {
  it('changes the password, and the old one no longer signs in', async () => {
    const { deps } = setUp();
    const ada = await signUp(deps, { password: 'the old password' });

    const { stdout } = await promisify(execFile)(
      'node_modules/.bin/tsx',
      ['scripts/reset-password.ts', ada.email, 'the new password'],
      { env: { ...process.env, APP_SECRET: deps.env.APP_SECRET, DATA_DIR: deps.env.DATA_DIR } },
    );

    expect(stdout).toContain(ada.email);
    expect((await signIn(deps, ada.email, 'the old password')).status).toBe(401);
    expect((await signIn(deps, ada.email, 'the new password')).status).toBe(200);
  }, 30_000);

  it('says so, and changes nothing, when no account has the email address', async () => {
    const { deps } = setUp();
    const ada = await signUp(deps, { password: 'the old password' });

    await expect(resetPassword(deps, 'nobody@example.test', 'the new password')).rejects.toThrow(
      'No account has the email address nobody@example.test',
    );

    expect(await sessionSeenBy(deps, ada.headers)).not.toBeNull();
    expect((await signIn(deps, ada.email, 'the old password')).status).toBe(200);
  });
});

/** Gives a workspace an agent token and a Slack address, as later parts of the app will. */
function seedAccess(deps: AppDeps, workspaceId: string): void {
  deps.db
    .insert(agentToken)
    .values({ workspaceId, name: 'Laptop', tokenHash: `hash-of-${workspaceId}`, createdAt: NOW })
    .run();
  deps.db
    .insert(digestSettings)
    .values({
      workspaceId,
      emailEnabled: true,
      emailAddress: 'previous-owner@example.test',
      slackEnabled: true,
      slackWebhookEncrypted: encryptSecret('https://hooks.slack.com/services/T0/B0/x', deps.env.APP_SECRET),
    })
    .run();
}

function accessOf(deps: AppDeps, workspaceId: string) {
  const token = deps.db.select().from(agentToken).where(eq(agentToken.workspaceId, workspaceId)).get();
  const digest = deps.db.select().from(digestSettings).where(eq(digestSettings.workspaceId, workspaceId)).get();
  return {
    tokenRevokedAt: token?.revokedAt,
    emailEnabled: digest?.emailEnabled,
    emailAddress: digest?.emailAddress,
    slackEnabled: digest?.slackEnabled,
    slackWebhook: digest?.slackWebhookEncrypted,
  };
}

/** Reads the reset link out of the one message in the mailbox. */
async function resetLink(mailbox: TestDeps['mailbox']): Promise<URL> {
  // The server does not wait for the mail to go out before it answers.
  await vi.waitFor(() => expect(mailbox).toHaveLength(1));
  const link = mailbox[0]?.text.match(/https?:\/\/\S+/)?.[0];
  if (!link) throw new Error('The reset mail has no link');
  return new URL(link);
}

let emailResets = 0;
async function resetByEmail({ deps, mailbox }: TestDeps, user: SignedInUser, newPassword: string): Promise<void> {
  emailResets += 1;
  const app = createApp(deps);
  const from = connectionFrom(`198.51.100.${emailResets}`);
  const asked = await app.request('/api/auth/request-password-reset', post({ email: user.email }), from);
  expect(asked.status).toBe(200);
  const token = (await resetLink(mailbox)).searchParams.get('token');
  const reset = await app.request('/api/auth/reset-password', post({ newPassword, token }), from);
  expect(reset.status).toBe(200);
}

async function resetFromCommandLine({ deps }: TestDeps, user: SignedInUser, newPassword: string): Promise<void> {
  await resetPassword(deps, user.email, newPassword);
}

describe.each([
  ['from the command line', resetFromCommandLine],
  ['by email', resetByEmail],
])('after a password reset %s', (_path, reset) => {
  it('refuses a session opened before it, revokes the agent tokens and clears the Slack address', async () => {
    const { deps } = setUp({ ...HOSTED, ...MAIL });
    const ada = await signUp(deps, { password: 'the old password' });
    seedAccess(deps, ada.workspaceId);
    expect(await sessionSeenBy(deps, ada.headers)).not.toBeNull();

    await reset(test, ada, 'the new password');

    expect(await sessionSeenBy(deps, ada.headers)).toBeNull();
    const write = await appWithProbes(deps).request('/api/probe', post({}, ada.headers));
    expect(write.status).toBe(401);
    expect(accessOf(deps, ada.workspaceId)).toEqual({
      tokenRevokedAt: expect.any(Number),
      emailEnabled: false,
      emailAddress: null,
      slackEnabled: false,
      slackWebhook: null,
    });
    expect((await signIn(deps, ada.email, 'the old password')).status).toBe(401);
    expect((await signIn(deps, ada.email, 'the new password')).status).toBe(200);
  });

  it('leaves the sessions, agent tokens and Slack address of another workspace alone', async () => {
    const { deps } = setUp({ ...HOSTED, ...MAIL });
    const ada = await signUp(deps);
    const grace = await signUp(deps);
    seedAccess(deps, ada.workspaceId);
    seedAccess(deps, grace.workspaceId);

    await reset(test, ada, 'the new password');

    expect(await sessionSeenBy(deps, grace.headers)).toEqual({
      userId: grace.userId,
      workspaceId: grace.workspaceId,
    });
    expect(accessOf(deps, grace.workspaceId)).toEqual({
      tokenRevokedAt: null,
      emailEnabled: true,
      emailAddress: 'previous-owner@example.test',
      slackEnabled: true,
      slackWebhook: expect.stringMatching(/^v1:/),
    });
  });
});

describe('a reset by email', () => {
  it('sends a link that is built from APP_URL and from nothing in the request', async () => {
    const { deps, mailbox } = setUp({ ...HOSTED, ...MAIL });
    const ada = await signUp(deps);

    const response = await createApp(deps).request(
      'http://attacker.example/api/auth/request-password-reset',
      post({ email: ada.email, redirectTo: 'https://attacker.example/steal' }, { host: 'attacker.example' }),
      connectionFrom('198.51.100.200'),
    );

    expect(response.status).toBe(200);
    const link = await resetLink(mailbox);
    expect(link.origin).toBe('https://app.example');
    expect(link.pathname).toBe('/reset-password');
    expect(link.searchParams.get('token')).toBeTruthy();
    expect(mailbox[0]).toMatchObject({ to: ada.email, from: MAIL.MAIL_FROM });
    expect(JSON.stringify(mailbox)).not.toContain('attacker.example');
  });
});

describe('rate limits per client address', () => {
  const tooShort = 'short';

  it.each([
    ['sign-in', '/api/auth/sign-in/email', { email: 'ada@example.test', password: 'a wrong password' }],
    ['sign-up', '/api/auth/sign-up/email', { name: 'Ada', email: 'ada@example.test', password: tooShort }],
    ['reset', '/api/auth/reset-password', { newPassword: 'the new password', token: 'not-a-token' }],
  ])('refuse the eleventh %s attempt from one address within a minute', async (_name, path, body) => {
    const { deps } = setUp();
    const app = createApp(deps);

    const statuses: number[] = [];
    for (let attempt = 1; attempt <= 11; attempt++) {
      statuses.push((await app.request(path, post(body), connectionFrom('192.0.2.1'))).status);
    }

    expect(statuses.slice(0, 10)).not.toContain(429);
    expect(statuses[10]).toBe(429);
    const elsewhere = await app.request(path, post(body), connectionFrom('192.0.2.2'));
    expect(elsewhere.status).not.toBe(429);
  });

  it('refuse the fourth request for a reset mail from one address within a minute', async () => {
    const { deps } = setUp(MAIL);
    const app = createApp(deps);
    const ask = () =>
      app.request(
        '/api/auth/request-password-reset',
        post({ email: 'nobody@example.test' }),
        connectionFrom('192.0.2.50'),
      );

    const statuses = [await ask(), await ask(), await ask(), await ask()].map((response) => response.status);

    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('take the address from the trusted header when one is set, and from its last entry', async () => {
    const { deps } = setUp({ TRUSTED_CLIENT_ADDRESS_HEADER: 'X-Forwarded-For' });
    const app = createApp(deps);
    const attempt = (forwardedFor: string, connection: string) =>
      app.request(
        '/api/auth/sign-in/email',
        post({ email: 'ada@example.test', password: 'a wrong password' }, { 'x-forwarded-for': forwardedFor }),
        connectionFrom(connection),
      );

    // One client behind the proxy. It sends a made-up first entry each time,
    // and the proxy appends the address it saw.
    const statuses: number[] = [];
    for (let n = 1; n <= 11; n++) {
      statuses.push((await attempt(`198.18.0.${n}, 192.0.2.77`, '10.9.9.9')).status);
    }

    expect(statuses.slice(0, 10)).not.toContain(429);
    expect(statuses[10]).toBe(429);
    // Another client through the same proxy has a count of its own.
    expect((await attempt('192.0.2.78', '10.9.9.9')).status).not.toBe(429);
  });

  it('ignore a forwarded header when no trusted header is set', async () => {
    const { deps } = setUp();
    const app = createApp(deps);
    const attempt = (forwardedFor: string) =>
      app.request(
        '/api/auth/sign-in/email',
        post({ email: 'ada@example.test', password: 'a wrong password' }, { 'x-forwarded-for': forwardedFor }),
        connectionFrom('192.0.2.90'),
      );

    const statuses: number[] = [];
    for (let n = 1; n <= 11; n++) statuses.push((await attempt(`198.18.1.${n}`)).status);

    expect(statuses[10]).toBe(429);
  });
});
