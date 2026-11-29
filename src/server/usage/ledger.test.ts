import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createFakeVexqo, FIXTURE_PRODUCT_URL, rawCreatives } from '../../../test/fake-vexqo';
import { createTestDeps, type TestDeps } from '../../../test/helpers';
import type { Database } from '../db/client';
import { agentToken, competitor, usageEntry, workspace } from '../db/schema';
import { createVexqoClient } from '../vexqo/client';
import { SourceFailureError } from '../vexqo/errors';
import { createRequestQueue } from '../vexqo/queue';
import type { RequestContext, UsageRecord } from '../vexqo/types';
import { creditsByCompetitorAndDay, recordUsage, tokenCreditsToday } from './ledger';

const DAY = 24 * 60 * 60 * 1000;
// 2026-11-29T10:00:00Z
const NOW = Date.UTC(2026, 10, 29, 10);

let test: TestDeps;
let db: Database;
let workspaceId: string;
let competitorId: string;
let tokenId: string;

function seedWorkspace(name: string): string {
  return db.insert(workspace).values({ name, createdAt: NOW }).returning().get().id;
}

function seedCompetitor(inWorkspace: string, name: string): string {
  return db
    .insert(competitor)
    .values({ workspaceId: inWorkspace, name, state: 'active', createdAt: NOW })
    .returning()
    .get().id;
}

function seedToken(inWorkspace: string, name: string): string {
  return db
    .insert(agentToken)
    .values({ workspaceId: inWorkspace, name, tokenHash: `hash-of-${name}`, createdAt: NOW })
    .returning()
    .get().id;
}

function entry(values: Partial<UsageRecord> = {}): UsageRecord {
  return {
    workspaceId,
    competitorId,
    call: 'page_creatives',
    credits: 1,
    requestId: null,
    actor: { kind: 'schedule' },
    at: NOW,
    ...values,
  };
}

beforeEach(() => {
  test = createTestDeps();
  db = test.deps.db;
  workspaceId = seedWorkspace('Northwind');
  competitorId = seedCompetitor(workspaceId, 'Rival');
  tokenId = seedToken(workspaceId, 'agent');
});

afterEach(() => {
  test.cleanup();
});

describe('recordUsage', () => {
  it('writes one row with the call, the credits, the request id, the competitor and the actor', () => {
    recordUsage(db, entry({ credits: 6, requestId: 'request-1', actor: { kind: 'token', tokenId } }));
    recordUsage(db, entry({ call: 'account', credits: 0, competitorId: null, actor: { kind: 'user' }, at: NOW + 5 }));

    const rows = db.select().from(usageEntry).orderBy(usageEntry.createdAt).all();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      workspaceId,
      competitorId,
      route: 'page_creatives',
      credits: 6,
      requestId: 'request-1',
      actorKind: 'token',
      agentTokenId: tokenId,
      createdAt: NOW,
    });
    expect(rows[1]).toMatchObject({
      competitorId: null,
      route: 'account',
      credits: 0,
      requestId: null,
      actorKind: 'user',
      agentTokenId: null,
      createdAt: NOW + 5,
    });
  });

  it('writes a row for each request the client got an answer to, and their total is what the API charged', async () => {
    const fake = createFakeVexqo();
    const page = '700100200999';
    fake.setPage(page, { live: rawCreatives(250) });
    fake.setSearch('trail', rawCreatives(8, { firstId: 770000000001 }));
    const client = createVexqoClient({
      apiUrl: fake.url,
      apiKey: fake.apiKey,
      fetch: fake.fetch,
      queue: createRequestQueue({ limits: { requestsPerMinute: 1000, maxConcurrency: 1 } }),
      time: { now: () => NOW, sleep: async () => {} },
      recordUsage: (usage) => recordUsage(db, usage),
    });
    const context: RequestContext = { workspaceId, competitorId, actor: { kind: 'token', tokenId } };

    await client.readPageCreatives({ pageId: page, state: 'live' }, context);
    await client.searchCreatives({ query: 'trail' }, context);
    await client.readCreative('880000000001', context);
    await client.readProduct(FIXTURE_PRODUCT_URL, context);
    fake.failProduct(FIXTURE_PRODUCT_URL, 'removed');
    await client.readProduct(FIXTURE_PRODUCT_URL, context);
    fake.failNext('source_failed');
    await expect(client.readCreative('880000000001', context)).rejects.toBeInstanceOf(SourceFailureError);
    await client.readAccount(context);

    const rows = db.select().from(usageEntry).all();
    // One row for each request, also for the ones that failed or cost nothing.
    expect(rows).toHaveLength(fake.requests.length);
    expect(rows).toHaveLength(9);
    expect(rows.map((row) => row.route)).toEqual([
      'page_creatives',
      'page_creatives',
      'page_creatives',
      'creative_search',
      'creative_lookup',
      'product',
      'product',
      'creative_lookup',
      'account',
    ]);
    expect(rows.map((row) => [row.credits, row.requestId])).toEqual(
      fake.requests.map((request) => [request.creditsUsed, request.requestId]),
    );
    // 25 for the 250 creatives, 1 for the search, 2 for the creative and 2
    // for the product that was read. The other three requests cost nothing.
    const total = rows.reduce((sum, row) => sum + row.credits, 0);
    expect(total).toBe(30);
    expect(total).toBe(fake.creditsCharged);
    expect(tokenCreditsToday(db, workspaceId, tokenId, NOW)).toBe(30);
  });
});

describe('creditsByCompetitorAndDay', () => {
  it('adds up the credits of a workspace for each competitor and each day, the newest day first', () => {
    const other = seedCompetitor(workspaceId, 'Other rival');
    const yesterday = NOW - DAY;
    recordUsage(db, entry({ credits: 6 }));
    recordUsage(db, entry({ credits: 2, call: 'product' }));
    recordUsage(db, entry({ credits: 10, at: yesterday }));
    recordUsage(db, entry({ credits: 3, competitorId: other }));
    // A keyword search belongs to no competitor.
    recordUsage(db, entry({ credits: 1, competitorId: null, call: 'creative_search', actor: { kind: 'user' } }));

    const lines = creditsByCompetitorAndDay(db, workspaceId, NOW - 30 * DAY);

    expect(lines).toHaveLength(4);
    expect(lines).toEqual(
      expect.arrayContaining([
        { competitorId, day: '2026-11-29', credits: 8, requests: 2 },
        { competitorId: other, day: '2026-11-29', credits: 3, requests: 1 },
        { competitorId: null, day: '2026-11-29', credits: 1, requests: 1 },
        { competitorId, day: '2026-11-28', credits: 10, requests: 1 },
      ]),
    );
    expect(lines.map((line) => line.day)).toEqual(['2026-11-29', '2026-11-29', '2026-11-29', '2026-11-28']);
  });

  it('splits the days at midnight UTC', () => {
    recordUsage(db, entry({ credits: 4, at: Date.UTC(2026, 10, 28, 23, 59, 59) }));
    recordUsage(db, entry({ credits: 5, at: Date.UTC(2026, 10, 29, 0, 0, 0) }));

    expect(creditsByCompetitorAndDay(db, workspaceId, NOW - 30 * DAY)).toEqual([
      { competitorId, day: '2026-11-29', credits: 5, requests: 1 },
      { competitorId, day: '2026-11-28', credits: 4, requests: 1 },
    ]);
  });

  it('leaves out the rows of another workspace and the rows before the start', () => {
    const elsewhere = seedWorkspace('Elsewhere');
    recordUsage(db, entry({ credits: 7, workspaceId: elsewhere, competitorId: seedCompetitor(elsewhere, 'Theirs') }));
    recordUsage(db, entry({ credits: 9, at: NOW - 40 * DAY }));
    recordUsage(db, entry({ credits: 2 }));

    expect(creditsByCompetitorAndDay(db, workspaceId, NOW - 30 * DAY)).toEqual([
      { competitorId, day: '2026-11-29', credits: 2, requests: 1 },
    ]);
  });
});

describe('tokenCreditsToday', () => {
  it('adds up the credits one token caused since midnight UTC', () => {
    const otherToken = seedToken(workspaceId, 'other agent');
    const midnight = Date.UTC(2026, 10, 29);
    recordUsage(db, entry({ credits: 6, actor: { kind: 'token', tokenId }, at: midnight }));
    recordUsage(db, entry({ credits: 2, actor: { kind: 'token', tokenId } }));
    // Not counted: the day before, another token, the user and the schedule.
    recordUsage(db, entry({ credits: 50, actor: { kind: 'token', tokenId }, at: midnight - 1 }));
    recordUsage(db, entry({ credits: 30, actor: { kind: 'token', tokenId: otherToken } }));
    recordUsage(db, entry({ credits: 20, actor: { kind: 'user' } }));
    recordUsage(db, entry({ credits: 10, actor: { kind: 'schedule' } }));

    expect(tokenCreditsToday(db, workspaceId, tokenId, NOW)).toBe(8);
    expect(tokenCreditsToday(db, workspaceId, otherToken, NOW)).toBe(30);
  });

  it('is zero for a token that caused nothing today, and for a token asked about in another workspace', () => {
    recordUsage(db, entry({ credits: 6, actor: { kind: 'token', tokenId } }));

    expect(tokenCreditsToday(db, workspaceId, seedToken(workspaceId, 'idle agent'), NOW)).toBe(0);
    expect(tokenCreditsToday(db, seedWorkspace('Elsewhere'), tokenId, NOW)).toBe(0);
  });
});
