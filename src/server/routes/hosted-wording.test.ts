// What an account on the hosted version is told when a request of its own is
// turned down. The key and the account at the data source are the
// operator's, so no answer names either: an account hears about its
// subscription, about its own balance, or that the data provider is
// unavailable. The data source is the fake Vexqo and the payment provider is
// the fake one.

import { afterEach, describe, expect, it } from 'vitest';
import { type HostedTest, planWithAllowance, RATE, startHosted, TEST_PLAN } from '../../../test/billing';
import { createFakeVexqo, FAKE_API_KEY, type FakeVexqo, rawCreatives } from '../../../test/fake-vexqo';
import {
  connectAgent,
  createTestDeps,
  createToken,
  giveVexqoKey,
  type SignedInUser,
  signUp,
  type TestAgent,
  type TestDeps,
} from '../../../test/helpers';
import { NORTH_PEAK } from '../../../test/tracker';
import type { ApiError } from '../../shared/types';
import { createApp } from '../app';
import { billingAccount } from '../db/schema';
import { accountFailed } from '../scheduler/credit-state';

let hosted: HostedTest | undefined;
let plain: TestDeps | undefined;

afterEach(() => {
  hosted?.cleanup();
  plain?.cleanup();
  hosted = undefined;
  plain = undefined;
});

async function start(plan = TEST_PLAN): Promise<HostedTest> {
  hosted = await startHosted(plan);
  hosted.fake.setSearch('tent', rawCreatives(3));
  return hosted;
}

async function problemOf(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

interface Refused {
  refused: string;
  message: string;
  creditsNeeded?: number | null;
  balance?: number | null;
}

/** An agent of the hosted user, on a token that may spend. */
async function agentOf(test: HostedTest): Promise<TestAgent> {
  const token = await createToken(test.deps, test.user, { dailyCreditLimit: 500 });
  return connectAgent(test.deps, token.secret);
}

const SEARCH = { query: 'tent' };

// What no hosted account may read: the operator's key, and the operator's account at the data source.
const OPERATORS_BUSINESS = /\bkey\b|Vexqo account|too few credits/i;

describe('a hosted account that has not subscribed', () => {
  it('is told that a keyword search needs a subscription, and the data source is not asked', async () => {
    const test = await start();

    const answer = await problemOf(await test.send('POST', '/api/discover/search', SEARCH));

    expect(answer).toMatchObject({ status: 402, code: 'SUBSCRIPTION_REQUIRED' });
    expect(answer.message).toBe('Searching needs an active subscription.');
    expect(test.fake.requests).toEqual([]);
  });

  it('has its agent told the same by the search tool and by the add tool', async () => {
    const test = await start();
    const agent = await agentOf(test);

    const searched = await agent.call<Refused>('search_brands', { ...SEARCH, confirm: true });
    const added = await agent.call<Refused>('add_competitor', { page: NORTH_PEAK, confirm: true });
    await agent.close();

    expect(searched).toMatchObject({ isError: true, body: { refused: 'subscription_required' } });
    expect(added).toMatchObject({ isError: true, body: { refused: 'subscription_required' } });
    expect(searched.body.message).toMatch(/subscription/);
    expect(test.fake.requests).toEqual([]);
  });
});

describe('a hosted account whose balance does not cover a request', () => {
  // A search can cost 3 credits. The allowance pays for one and a half.
  const SHORT = planWithAllowance(RATE + RATE / 2);

  it('gets its own numbers from a keyword search, in words about its balance', async () => {
    const test = await start(SHORT);
    await test.subscribe();

    const answer = await problemOf(await test.send('POST', '/api/discover/search', SEARCH));

    expect(answer).toMatchObject({ status: 402, code: 'OUT_OF_CREDITS', needed: 3, balance: 1 });
    expect(answer.message).toBe('The allowance and the top-up balance of this account do not cover this request.');
    expect(test.fake.requests.filter((request) => request.route === 'list')).toEqual([]);
  });

  it('has its agent told about the balance of the account, with the same numbers', async () => {
    const test = await start(SHORT);
    await test.subscribe();
    const agent = await agentOf(test);

    const searched = await agent.call<Refused>('search_brands', { ...SEARCH, confirm: true });
    await agent.close();

    expect(searched).toMatchObject({
      isError: true,
      body: { refused: 'out_of_credits', creditsNeeded: 3, balance: 1 },
    });
    expect(searched.body.message).toBe(
      'The allowance and the top-up balance of this account do not cover this request.',
    );
  });
});

/** Leaves a subscribed workspace with half a credit, and stopped as a refresh that the balance did not cover stops it. */
function useUpBalance(test: HostedTest): void {
  test.deps.db.update(billingAccount).set({ allowanceMicros: RATE / 2, topupMicros: 0 }).run();
  accountFailed(test.deps.db, test.user.workspaceId, { kind: 'out_of_credits', creditsNeeded: 10 }, test.clock.now());
}

describe('the credit state an agent reads on a server that sells subscriptions', () => {
  it('says that the balance of the account does not cover a refresh, and where it is topped up', async () => {
    const test = await start();
    await test.subscribe();
    useUpBalance(test);
    const agent = await agentOf(test);

    const state = await agent.call<{ creditState: string; creditsNeeded: number | null; note: string | null }>(
      'get_credit_state',
    );
    await agent.close();

    expect(state.body).toMatchObject({ creditState: 'out_of_credits', creditsNeeded: 10 });
    expect(state.body.note).toBe(
      'The allowance and the top-up balance of the account do not cover a refresh, so refreshes are stopped. ' +
        'The user tops up on the billing page of the app. What the app holds stays readable and may be out of date.',
    );
  });
});

describe('what a hosted account reads in every stopped state', () => {
  /** Every answer that can carry a sentence for the account: the three routes and the three tools. */
  async function sentences(test: HostedTest): Promise<Record<string, string>> {
    const agent = await agentOf(test);
    const routes = {
      search: await test.send('POST', '/api/discover/search', SEARCH),
      preview: await test.send('POST', '/api/competitors/preview', { page: NORTH_PEAK }),
      add: await test.send('POST', '/api/competitors', { pageId: '700100200999', pageName: 'Other Page' }),
    };
    const tools = {
      'search tool': await agent.call<Refused & { note?: string | null }>('search_brands', { ...SEARCH, confirm: true }),
      'add tool': await agent.call<Refused & { note?: string | null }>('add_competitor', { page: NORTH_PEAK }),
      'credit state tool': await agent.call<Refused & { note?: string | null }>('get_credit_state'),
    };
    await agent.close();

    const read: Record<string, string> = {};
    for (const [name, response] of Object.entries(routes)) {
      const body = (await response.json()) as Partial<ApiError>;
      read[name] = response.ok ? '' : `${body.code}: ${body.message}`;
    }
    for (const [name, answer] of Object.entries(tools)) read[name] = answer.text;
    return read;
  }

  it('never names a key or the account at the data source', async () => {
    const states: Record<string, (test: HostedTest) => Promise<void>> = {
      'not subscribed': async () => {},
      'balance used up': async (test) => {
        await test.subscribe();
        useUpBalance(test);
      },
      'the key of the server refused': async (test) => {
        await test.subscribe();
        test.fake.suspended = true;
      },
      'the account of the server out of credits': async (test) => {
        await test.subscribe();
        test.fake.balance = 0;
      },
    };

    for (const [state, enter] of Object.entries(states)) {
      const test = await start();
      await enter(test);

      const read = await sentences(test);

      for (const [where, text] of Object.entries(read)) {
        expect(text, `${state}, ${where}: ${text}`).not.toMatch(OPERATORS_BUSINESS);
      }
      // Each state did turn the search down, so the sweep read real refusals.
      expect(read.search, state).not.toBe('');
      if (state === 'balance used up') {
        expect(read.search).toMatch(/^OUT_OF_CREDITS: /);
        expect(read['credit state tool']).toContain('"creditState":"out_of_credits"');
      }
      test.cleanup();
      hosted = undefined;
    }
  });
});

describe('a hosted server with no billing', () => {
  const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };

  async function startPlain(settings: Record<string, string>): Promise<{
    fake: FakeVexqo;
    user: SignedInUser;
    send(path: string, body: unknown): Promise<Response>;
  }> {
    const fake = createFakeVexqo();
    fake.setSearch('tent', rawCreatives(3));
    const test = createTestDeps({ ...HOSTED, ...settings }, { vexqoFetch: fake.fetch });
    plain = test;
    const app = createApp(test.deps);
    const user = await signUp(test.deps);
    return {
      fake,
      user,
      send: async (path, body) =>
        app.request(path, {
          method: 'POST',
          headers: { ...user.headers, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
    };
  }

  it('answers a refused server key and an empty server account as the provider being unavailable', async () => {
    const { fake, send } = await startPlain({ VEXQO_API_KEY: FAKE_API_KEY });

    fake.suspended = true;
    const refused = await problemOf(await send('/api/discover/search', SEARCH));
    const refusedLookup = await problemOf(await send('/api/competitors/preview', { page: NORTH_PEAK }));
    fake.suspended = false;
    fake.balance = 0;
    const empty = await problemOf(await send('/api/discover/search', SEARCH));

    for (const answer of [refused, refusedLookup, empty]) {
      expect(answer).toMatchObject({ status: 503, code: 'PROVIDER_UNAVAILABLE' });
      expect(answer.message).not.toMatch(OPERATORS_BUSINESS);
    }
  });

  it('answers the same on a server whose operator set no key', async () => {
    const { fake, send } = await startPlain({});

    const search = await problemOf(await send('/api/discover/search', SEARCH));
    const lookup = await problemOf(await send('/api/competitors/preview', { page: NORTH_PEAK }));

    for (const answer of [search, lookup]) {
      expect(answer).toMatchObject({ status: 503, code: 'PROVIDER_UNAVAILABLE' });
      expect(answer.message).not.toMatch(OPERATORS_BUSINESS);
    }
    expect(fake.requests).toEqual([]);
  });
});

describe('a request the data provider limits', () => {
  it('is answered as rate limited, with the wait the provider named, on a self-hosted install too', async () => {
    const fake = createFakeVexqo();
    fake.setSearch('tent', rawCreatives(3));
    const test = createTestDeps({}, { vexqoFetch: fake.fetch });
    plain = test;
    const app = createApp(test.deps);
    const user = await signUp(test.deps);
    giveVexqoKey(test.deps, user.workspaceId, fake.apiKey);
    // Longer than the client waits by itself, so the limit reaches the caller.
    fake.failNext('daily_cap', { retryAfter: 43200 });

    const response = await app.request('/api/discover/search', {
      method: 'POST',
      headers: { ...user.headers, 'content-type': 'application/json' },
      body: JSON.stringify(SEARCH),
    });

    expect(await problemOf(response)).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect(response.headers.get('Retry-After')).toBe('43200');
  });
});
