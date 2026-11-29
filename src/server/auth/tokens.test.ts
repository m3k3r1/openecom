// Agent tokens: making, listing and revoking them through the routes of the
// signed-in user, and the daily credit limit that stands between a token and
// the requests it causes.

import { createHash } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeVexqo, type FakeVexqo, rawCreatives } from '../../../test/fake-vexqo';
import {
  createTestClock,
  createTestDeps,
  createToken,
  giveVexqoKey,
  type SignedInUser,
  signUp,
  type TestClock,
  type TestDeps,
} from '../../../test/helpers';
import type { AgentTokenCreatedResponse, AgentTokenListResponse, ApiError } from '../../shared/types';
import { createApp } from '../app';
import { tokenBudget } from './tokens';
import { agentToken, competitor } from '../db/schema';
import { addCompetitor } from '../tracker/competitors';
import { recordUsage } from '../usage/ledger';
import { VexqoError } from '../vexqo/errors';
import type { RequestContext } from '../vexqo/types';

const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };
const DAY_MS = 24 * 60 * 60 * 1000;

let test: TestDeps;
let fake: FakeVexqo;
let clock: TestClock;
let app: ReturnType<typeof createApp>;
let user: SignedInUser;

async function start(settings: Record<string, string> = {}): Promise<void> {
  fake = createFakeVexqo();
  clock = createTestClock();
  // The routes and the agent endpoint read the system time, and the requests
  // to the data source read the clock. Both stand at the same moment.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(clock.now());
  test = createTestDeps(settings, { vexqoFetch: fake.fetch, time: clock });
  app = createApp(test.deps);
  user = await signUp(test.deps);
  giveVexqoKey(test.deps, user.workspaceId, fake.apiKey);
}

beforeEach(() => start());

afterEach(() => {
  test.cleanup();
  vi.useRealTimers();
});

async function send(method: string, path: string, body?: unknown, as: SignedInUser | null = user): Promise<Response> {
  return app.request(path, {
    method,
    headers: { ...as?.headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function listed(as: SignedInUser = user): Promise<AgentTokenListResponse['tokens']> {
  const response = await send('GET', '/api/agent-tokens', undefined, as);
  expect(response.status).toBe(200);
  return ((await response.json()) as AgentTokenListResponse).tokens;
}

describe('agent tokens', () => {
  it('returns the secret of a new token by the create call only, and keeps a hash of it', async () => {
    const response = await send('POST', '/api/agent-tokens', { name: 'Review agent' });
    expect(response.status).toBe(201);
    const created = (await response.json()) as AgentTokenCreatedResponse;

    expect(created.secret).toMatch(/^oe_agent_[0-9a-f]{64}$/);
    expect(created.token).toEqual({
      id: expect.any(String),
      name: 'Review agent',
      maySpend: false,
      dailyCreditLimit: null,
      createdAt: clock.now(),
      lastUsedAt: null,
    });

    const hash = createHash('sha256').update(created.secret).digest('hex');
    const list = await send('GET', '/api/agent-tokens');
    const text = await list.text();
    expect(JSON.parse(text)).toEqual({ tokens: [created.token] });
    expect(text).not.toContain(created.secret);
    expect(text).not.toContain(hash);

    const stored = test.deps.db.select().from(agentToken).where(eq(agentToken.id, created.token.id)).get();
    expect(stored?.tokenHash).toBe(hash);
    expect(JSON.stringify(stored)).not.toContain(created.secret);
  });

  it('lists the newest token first', async () => {
    const older = await createToken(test.deps, user, { name: 'Older' });
    vi.setSystemTime(clock.now() + 60_000);
    const newer = await createToken(test.deps, user, { name: 'Newer' });

    expect((await listed()).map((token) => token.id)).toEqual([newer.id, older.id]);
  });

  it('gives every token a secret of its own', async () => {
    const first = await createToken(test.deps, user);
    const second = await createToken(test.deps, user);

    expect(first.secret).not.toBe(second.secret);
  });

  it('makes a spending token with the daily credit limit it was given', async () => {
    const response = await send('POST', '/api/agent-tokens', {
      name: 'Scout',
      maySpend: true,
      dailyCreditLimit: 40,
    });

    expect(response.status).toBe(201);
    expect(((await response.json()) as AgentTokenCreatedResponse).token).toMatchObject({
      maySpend: true,
      dailyCreditLimit: 40,
    });
  });

  it('refuses a spending token with no daily credit limit, or with one that is no whole number above zero', async () => {
    for (const dailyCreditLimit of [undefined, null, 0, -5, 2.5]) {
      const response = await send('POST', '/api/agent-tokens', { name: 'Scout', maySpend: true, dailyCreditLimit });

      expect(response.status).toBe(400);
      expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
    }
    expect(await listed()).toEqual([]);
  });

  it('keeps no limit for a read-only token', async () => {
    const response = await send('POST', '/api/agent-tokens', { name: 'Reader', dailyCreditLimit: 40 });

    expect(response.status).toBe(201);
    expect(((await response.json()) as AgentTokenCreatedResponse).token).toMatchObject({
      maySpend: false,
      dailyCreditLimit: null,
    });
  });

  it('refuses a token with no name', async () => {
    const response = await send('POST', '/api/agent-tokens', { name: '  ' });

    expect(response.status).toBe(400);
  });

  it('answers 401 to a request with no session', async () => {
    const token = await createToken(test.deps, user);

    expect((await send('GET', '/api/agent-tokens', undefined, null)).status).toBe(401);
    expect((await send('POST', '/api/agent-tokens', { name: 'Reader' }, null)).status).toBe(401);
    expect((await send('DELETE', `/api/agent-tokens/${token.id}`, undefined, null)).status).toBe(401);
    expect(await listed()).toHaveLength(1);
  });

  it('revokes a token, which leaves the list', async () => {
    const kept = await createToken(test.deps, user, { name: 'Kept' });
    const revoked = await createToken(test.deps, user, { name: 'Revoked' });

    expect((await send('DELETE', `/api/agent-tokens/${revoked.id}`)).status).toBe(204);

    expect((await listed()).map((token) => token.id)).toEqual([kept.id]);
    // There is nothing left to revoke.
    expect((await send('DELETE', `/api/agent-tokens/${revoked.id}`)).status).toBe(404);
  });

  it('notes when a token was last used', async () => {
    const token = await createToken(test.deps, user);
    expect((await listed())[0]?.lastUsedAt).toBeNull();

    vi.setSystemTime(clock.now() + 5000);
    const response = await app.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token.secret}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    expect(response.status).toBe(200);
    expect((await listed())[0]?.lastUsedAt).toBe(clock.now() + 5000);
  });
});

describe('the tokens of two workspaces', () => {
  beforeEach(async () => {
    test.cleanup();
    await start(HOSTED);
  });

  it('are listed for the workspace of the session only', async () => {
    const other = await signUp(test.deps);
    const mine = await createToken(test.deps, user, { name: 'Mine' });
    const theirs = await createToken(test.deps, other, { name: 'Theirs' });

    expect((await listed(user)).map((token) => token.id)).toEqual([mine.id]);
    expect((await listed(other)).map((token) => token.id)).toEqual([theirs.id]);
  });
});

describe('a competitor that a token added', () => {
  function addedBy(tokenId: string, page: { pageId?: string; store?: string }): string {
    return addCompetitor(
      test.deps.db,
      user.workspaceId,
      { ...page, country: 'ALL', loadStoppedCreatives: true, addedBy: { tokenId, firstLoadCredits: 30 } },
      clock.now(),
    ).competitor.id;
  }

  it('has its first load reserved against the daily limit of the token', async () => {
    const token = await createToken(test.deps, user, { dailyCreditLimit: 50 });

    addedBy(token.id, { pageId: '700100200801' });

    expect(tokenBudget(test.deps.db, user.workspaceId, token.id, clock.now())).toEqual({
      dailyCreditLimit: 50,
      usedToday: 0,
      reserved: 30,
    });
  });

  it('reserves nothing while it has no page, since nothing is loaded for it', async () => {
    const token = await createToken(test.deps, user, { dailyCreditLimit: 50 });

    addedBy(token.id, { store: 'no-page.example' });

    expect(tokenBudget(test.deps.db, user.workspaceId, token.id, clock.now())?.reserved).toBe(0);
  });

  it('stays, with no token named, when the row of its token is deleted', async () => {
    const token = await createToken(test.deps, user, { dailyCreditLimit: 50 });
    const added = addedBy(token.id, { pageId: '700100200801' });

    test.deps.db.delete(agentToken).where(eq(agentToken.id, token.id)).run();

    const row = test.deps.db.select().from(competitor).where(eq(competitor.id, added)).get();
    expect(row).toMatchObject({ id: added, addedByTokenId: null });
  });
});

describe('the daily credit limit of a token', () => {
  // A search for 30 creatives can cost 3 credits, and that is what the limit is held against.
  const SEARCH_MAX = 3;

  let context: RequestContext;

  async function tokenWithLimit(dailyCreditLimit: number): Promise<string> {
    const token = await createToken(test.deps, user, { dailyCreditLimit });
    context = { workspaceId: user.workspaceId, actor: { kind: 'token', tokenId: token.id } };
    return token.id;
  }

  function spent(credits: number, at = clock.now()): void {
    recordUsage(test.deps.db, {
      workspaceId: context.workspaceId,
      competitorId: null,
      call: 'creative_search',
      credits,
      requestId: null,
      actor: context.actor,
      at,
    });
  }

  function search(as: RequestContext = context) {
    const provided = test.deps.vexqo.clientFor(as);
    if (!provided.ok) throw new Error('The workspace has no key');
    return provided.client.searchCreatives({ query: 'trail', limit: 30 }, as);
  }

  beforeEach(() => {
    fake.setSearch('trail', rawCreatives(30));
  });

  it('lets a request through whose largest cost still fits', async () => {
    await tokenWithLimit(50);
    spent(50 - SEARCH_MAX);

    await expect(search()).resolves.toMatchObject({ creditsUsed: 3 });
  });

  it('refuses a request whose largest cost would pass the limit, and sends nothing', async () => {
    await tokenWithLimit(50);
    spent(50 - SEARCH_MAX + 1);

    await expect(search()).rejects.toThrow(VexqoError);
    await expect(search()).rejects.toThrow(/daily credit limit/);
    expect(fake.requests).toHaveLength(0);
  });

  it('counts what the token used since midnight UTC and nothing from the day before', async () => {
    await tokenWithLimit(50);
    spent(50, clock.now() - DAY_MS);

    await expect(search()).resolves.toMatchObject({ creditsUsed: 3 });
  });

  it('counts the requests of the token alone', async () => {
    await tokenWithLimit(50);
    const unused = context;
    await tokenWithLimit(50);
    spent(50);

    await expect(search()).rejects.toThrow(/daily credit limit/);
    await expect(search(unused)).resolves.toMatchObject({ creditsUsed: 3 });
  });

  it('does not hold a signed-in user or the schedule to it', async () => {
    await tokenWithLimit(1);

    for (const kind of ['user', 'schedule'] as const) {
      await expect(search({ workspaceId: user.workspaceId, actor: { kind } })).resolves.toMatchObject({
        creditsUsed: 3,
      });
    }
  });

  it('refuses every request of a token that was revoked', async () => {
    const tokenId = await tokenWithLimit(50);
    await send('DELETE', `/api/agent-tokens/${tokenId}`);

    await expect(search()).rejects.toThrow(/may not spend/);
    expect(fake.requests).toHaveLength(0);
  });

  it('counts a request that is on its way, so two at once cannot pass a limit that covers one', async () => {
    await tokenWithLimit(SEARCH_MAX + 1);
    // The queue of a key starts one request at a time until a read of the
    // account gives it the real limits.
    fake.limits = { requests_per_minute: 60, max_concurrency: 4, daily_credit_cap: null };
    const asUser = { workspaceId: user.workspaceId, actor: { kind: 'user' } as const };
    const provided = test.deps.vexqo.clientFor(asUser);
    if (!provided.ok) throw new Error('The workspace has no key');
    await provided.client.readAccount(asUser);

    const outcomes = await Promise.allSettled([search(), search()]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(fake.requests.filter((request) => request.route === 'list')).toHaveLength(1);
  });
});
