import { afterEach, describe, expect, it } from 'vitest';
import { createFakeVexqo, FAKE_API_KEY, FIXTURE_PAGE_ID, type FakeVexqo } from '../../../test/fake-vexqo';
import { createTestDeps, giveVexqoKey, type TestDeps } from '../../../test/helpers';
import { usageEntry, workspace } from '../db/schema';
import type { VexqoClient } from './client';
import { createVexqoProvider, type SpendGuardFactory, type VexqoProvider } from './provider';
import type { RequestContext } from './types';

let test: TestDeps;
let fake: FakeVexqo;

function setup(settings: Record<string, string> = {}, guards: SpendGuardFactory[] = []): VexqoProvider {
  fake = createFakeVexqo();
  test = createTestDeps(settings);
  return createVexqoProvider({ env: test.deps.env, db: test.deps.db, fetch: fake.fetch, guards });
}

function seedWorkspace(name: string): string {
  return test.deps.db.insert(workspace).values({ name, createdAt: Date.now() }).returning().get().id;
}

function clientOf(provider: VexqoProvider, context: RequestContext): VexqoClient {
  const provided = provider.clientFor(context);
  if (!provided.ok) throw new Error(`No client: ${provided.reason}`);
  return provided.client;
}

const readFixturePage = (client: VexqoClient, context: RequestContext) =>
  client.readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live' }, context);

afterEach(() => {
  test.cleanup();
});

describe('on a self-hosted install', () => {
  it('gives a workspace a client on the key it stored', async () => {
    const provider = setup();
    const workspaceId = seedWorkspace('Northwind');
    giveVexqoKey(test.deps, workspaceId, fake.apiKey);
    const context: RequestContext = { workspaceId, actor: { kind: 'user' } };

    // The fake answers this key only, so a read that works was sent with it.
    const read = await readFixturePage(clientOf(provider, context), context);

    expect(read.creatives).toHaveLength(5);
  });

  it('says the key is missing for a workspace that stored none', () => {
    const provider = setup();
    const workspaceId = seedWorkspace('Northwind');

    expect(provider.clientFor({ workspaceId, actor: { kind: 'user' } })).toEqual({ ok: false, reason: 'key_missing' });
  });
});

describe('on the hosted version', () => {
  const HOSTED = { APP_MODE: 'hosted', APP_URL: 'https://app.example' };

  it("gives every workspace a client on the server's key", async () => {
    const provider = setup({ ...HOSTED, VEXQO_API_KEY: FAKE_API_KEY });

    for (const name of ['Northwind', 'Southwind']) {
      const context: RequestContext = { workspaceId: seedWorkspace(name), actor: { kind: 'user' } };
      const read = await readFixturePage(clientOf(provider, context), context);

      expect(read.creatives, name).toHaveLength(5);
    }
  });

  it('says the key is missing when the server has none', () => {
    const provider = setup(HOSTED);
    const workspaceId = seedWorkspace('Northwind');

    expect(provider.clientFor({ workspaceId, actor: { kind: 'user' } })).toEqual({ ok: false, reason: 'key_missing' });
  });
});

describe('a client from the provider', () => {
  it('writes every answered request to the usage ledger', async () => {
    const provider = setup();
    const workspaceId = seedWorkspace('Northwind');
    giveVexqoKey(test.deps, workspaceId, fake.apiKey);
    const context: RequestContext = { workspaceId, actor: { kind: 'schedule' } };

    await readFixturePage(clientOf(provider, context), context);

    expect(test.deps.db.select().from(usageEntry).all()).toMatchObject([
      { workspaceId, route: 'page_creatives', credits: 1, requestId: 'fake-request-1', actorKind: 'schedule' },
    ]);
  });

  it('holds the most a request can cost with every guard, and settles each with what it did cost', async () => {
    const events: string[] = [];
    const guardNamed =
      (name: string): SpendGuardFactory =>
      () =>
      (_context, maxCredits) => {
        events.push(`${name} holds ${maxCredits}`);
        return { settle: (creditsUsed) => void events.push(`${name} settles ${creditsUsed}`) };
      };
    // A factory with nothing to check for a context makes no guard for it.
    const tokensOnly: SpendGuardFactory = (context) =>
      context.actor.kind === 'token' ? guardNamed('token limit')(context) : undefined;
    const provider = setup({}, [guardNamed('first'), tokensOnly, guardNamed('second')]);
    const workspaceId = seedWorkspace('Northwind');
    giveVexqoKey(test.deps, workspaceId, fake.apiKey);
    const context: RequestContext = { workspaceId, actor: { kind: 'user' } };

    // The page has 5 creatives. A read of up to 30 can cost 3 credits and costs 1.
    await clientOf(provider, context).readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live', max: 30 }, context);

    expect(events).toEqual(['first holds 3', 'second holds 3', 'first settles 1', 'second settles 1']);
  });

  it('sends nothing when a guard refuses, and gives back what the guards before it held', async () => {
    const events: string[] = [];
    const holding: SpendGuardFactory = () => (_context, maxCredits) => {
      events.push(`holds ${maxCredits}`);
      return { settle: (creditsUsed) => void events.push(`settles ${creditsUsed}`) };
    };
    const refusing: SpendGuardFactory = () => () => {
      throw new Error('Over the limit');
    };
    const provider = setup({}, [holding, refusing]);
    const workspaceId = seedWorkspace('Northwind');
    giveVexqoKey(test.deps, workspaceId, fake.apiKey);
    const context: RequestContext = { workspaceId, actor: { kind: 'user' } };

    await expect(readFixturePage(clientOf(provider, context), context)).rejects.toThrow('Over the limit');

    expect(fake.requests).toEqual([]);
    expect(events).toEqual(['holds 10', 'settles 0']);
  });
});
