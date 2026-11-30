// The ledger of a hosted workspace: what a request to the data source takes
// from the balance, what happens when the balance does not cover one, and
// what a workspace with no subscription may do. The data source is the fake
// Vexqo and the payment provider is the fake one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type HostedTest,
  hostedBilling,
  OPERATOR_EMAIL,
  planWithAllowance,
  RATE,
  startHosted,
  TEST_PLAN,
} from '../../../test/billing';
import { FAKE_API_KEY, FIXTURE_PAGE_ID, FIXTURE_PRODUCT_URL, rawCreatives } from '../../../test/fake-vexqo';
import { connectAgent, createToken, type SignedInUser, signUp } from '../../../test/helpers';
import { HOUR_MS, NORTH_PEAK, northPeak, startTracker } from '../../../test/tracker';
import type {
  ApiError,
  AppStateResponse,
  CompetitorAddedResponse,
  CompetitorListResponse,
  CompetitorPreviewResponse,
  UsageResponse,
} from '../../shared/types';
import { balanceEntry, balanceHold, billingAccount } from '../db/schema';
import { accountCheckTask, createScheduler, refreshTask, type Scheduler } from '../scheduler/scheduler';
import { addCompetitor } from '../tracker/competitors';
import { KeyRefusedError, OutOfCreditsError, SourceFailureError } from '../vexqo/errors';
import type { Actor } from '../vexqo/types';
import { BalanceUsedUpError, recoverBalanceHolds } from './allowance';

const MINUTE_MS = 60 * 1000;
const STARTER = 10_000_000;
const TEN_DOLLARS = 10_000_000;

// Creatives of the tests' own page that lead to its home page, so that a run reads no product.
const noProducts = { ...northPeak, linkUrl: 'https://north-peak.example/' };

let hosted: HostedTest;
let scheduler: Scheduler;

async function start(plan = TEST_PLAN): Promise<void> {
  hosted = await startHosted(plan);
  scheduler = createScheduler([accountCheckTask(hosted.deps), refreshTask(hosted.deps)]);
}

beforeEach(() => start());

afterEach(() => {
  hosted.cleanup();
});

function tick(): Promise<void> {
  return scheduler.tick(hosted.clock.now());
}

async function tickEachMinute(times: number): Promise<void> {
  for (let count = 0; count < times; count += 1) {
    hosted.clock.advance(MINUTE_MS);
    await tick();
  }
}

/** Reads one product for a workspace, which can cost 2 credits and costs 2. */
async function readProduct(workspaceId = hosted.user.workspaceId, actor: Actor = { kind: 'user' }): Promise<void> {
  const context = { workspaceId, actor };
  const provided = hosted.deps.vexqo.clientFor(context);
  if (!provided.ok) throw new Error(`No client: ${provided.reason}`);
  await provided.client.readProduct(FIXTURE_PRODUCT_URL, context);
}

/** Lets the queue of the server's key start `count` requests side by side. */
async function letQueueStart(count: number): Promise<void> {
  hosted.fake.limits = { requests_per_minute: 600, max_concurrency: count, daily_credit_cap: null };
  const context = { workspaceId: hosted.user.workspaceId, actor: { kind: 'user' } as const };
  const provided = hosted.deps.vexqo.clientFor(context);
  if (!provided.ok) throw new Error(`No client: ${provided.reason}`);
  await provided.client.readAccount(context);
}

/** A page id of the tests' own for each number. The fake has no creatives for it, so its runs are short. */
function pageId(number: number): string {
  return `7001002006${String(number).padStart(2, '0')}`;
}

/** Follows a page that runs no creatives, with a first load of one request that can cost 10 credits. */
function followPage(number: number, workspaceId = hosted.user.workspaceId): string {
  return addCompetitor(
    hosted.deps.db,
    workspaceId,
    { pageId: pageId(number), pageName: `Page ${number}`, country: 'ALL', loadStoppedCreatives: false },
    hosted.clock.now(),
  ).competitor.id;
}

function productRequests(): number {
  return hosted.fake.requests.filter((request) => request.route === 'product').length;
}

async function problemOf(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

describe('a hosted account that has not subscribed', () => {
  it('reads sample data and cannot add a competitor until it subscribes', async () => {
    const sample = await hosted.send('GET', '/api/competitors');
    const { competitors } = (await sample.json()) as CompetitorListResponse;

    expect(competitors.length).toBeGreaterThan(0);
    expect(competitors.every((one) => one.isSample)).toBe(true);
    expect(await hosted.workspaceState()).toMatchObject({
      readsSampleData: true,
      creditState: 'ok',
      billing: { subscriptionState: 'none', stopReason: 'not_subscribed', providerUnavailable: false },
    });

    // Neither adding nor looking one up works, and the data source is not asked.
    const add = { pageId: NORTH_PEAK, pageName: 'North Peak', store: 'north-peak.example' };
    expect(await problemOf(await hosted.send('POST', '/api/competitors', add))).toMatchObject({
      status: 402,
      code: 'SUBSCRIPTION_REQUIRED',
    });
    expect(await problemOf(await hosted.send('POST', '/api/competitors/preview', { page: NORTH_PEAK }))).toMatchObject(
      { status: 402, code: 'SUBSCRIPTION_REQUIRED' },
    );
    expect(hosted.fake.requests).toEqual([]);
    expect(((await (await hosted.send('GET', '/api/competitors')).json()) as CompetitorListResponse).competitors).toEqual(
      competitors,
    );

    await hosted.subscribe();

    const added = await hosted.send('POST', '/api/competitors', add);
    expect(added.status).toBe(201);
    const { competitor } = (await added.json()) as CompetitorAddedResponse;
    const own = (await (await hosted.send('GET', '/api/competitors')).json()) as CompetitorListResponse;
    expect(own.competitors.map((one) => [one.id, one.isSample])).toEqual([[competitor.id, false]]);
  });

  it('starts no scheduled run for a competitor it somehow has', async () => {
    const id = followPage(1);

    await tick();
    await tickEachMinute(3);

    expect(hosted.runs(id)).toEqual([]);
    expect(hosted.fake.requests).toEqual([]);
  });
});

describe('a request of a subscribed workspace', () => {
  it('recovers an interrupted reservation once and ignores a later settlement', async () => {
    hosted.cleanup();
    let recover = false;
    hosted = await startHosted(TEST_PLAN, (fake) => async (input, init) => {
      if (recover) {
        recover = false;
        expect(hosted.deps.db.select().from(balanceHold).all()).toHaveLength(1);
        expect(recoverBalanceHolds(hosted.deps.db, hosted.clock.now())).toBe(1);
        expect(recoverBalanceHolds(hosted.deps.db, hosted.clock.now())).toBe(0);
      }
      return fake.fetch(input, init);
    });
    await hosted.subscribe();
    await letQueueStart(1);
    recover = true;
    await readProduct();
    expect(hosted.balance()).toBe(STARTER);
    expect(hosted.deps.db.select().from(balanceHold).all()).toHaveLength(0);
    expect(hosted.ledger().filter((row) => row.kind === 'release')).toHaveLength(1);
    expect(hosted.ledger().reduce((sum, row) => sum + row.amountMicros, 0)).toBe(STARTER);
  });

  it('takes 6,272 millionths for 2 credits at 3,136 a credit, and 313,600 for fifty such requests', async () => {
    await hosted.subscribe();

    await readProduct();

    expect(hosted.balance()).toBe(STARTER - 6272);

    for (let count = 1; count < 50; count += 1) await readProduct();

    expect(hosted.balance()).toBe(STARTER - 313_600);
    expect(productRequests()).toBe(50);
  });

  it('writes one ledger row for the hold and one for the settlement, each with a reference of its own', async () => {
    await hosted.subscribe();

    // The page has 5 creatives. A read of up to 30 can cost 3 credits and costs 1.
    const context = { workspaceId: hosted.user.workspaceId, actor: { kind: 'user' } as const };
    const provided = hosted.deps.vexqo.clientFor(context);
    if (!provided.ok) throw new Error('No client');
    await provided.client.readPageCreatives({ pageId: FIXTURE_PAGE_ID, state: 'live', max: 30 }, context);
    await readProduct();

    const rows = hosted.ledger().slice(1);
    expect(rows.map((row) => [row.kind, row.amountMicros])).toEqual([
      ['hold', -3 * RATE],
      ['settle', 2 * RATE],
      ['hold', -2 * RATE],
      ['settle', 0],
    ]);
    expect(new Set(rows.map((row) => row.reference)).size).toBe(4);
    expect(hosted.balance()).toBe(STARTER - 3 * RATE);
    // The rows of a workspace add up to what it has left.
    expect(hosted.ledger().reduce((sum, row) => sum + row.amountMicros, 0)).toBe(hosted.balance());
  });

  it('is paid from the balance whoever caused it: a user, the schedule or an agent token', async () => {
    await hosted.subscribe();
    const token = await createToken(hosted.deps, hosted.user, { dailyCreditLimit: 100 });

    await readProduct(hosted.user.workspaceId, { kind: 'user' });
    await readProduct(hosted.user.workspaceId, { kind: 'schedule' });
    await readProduct(hosted.user.workspaceId, { kind: 'token', tokenId: token.id });

    expect(hosted.balance()).toBe(STARTER - 3 * 2 * RATE);
  });

  it('takes nothing from the balance of another workspace', async () => {
    await hosted.subscribe();
    const other = await signUp(hosted.deps);
    await hosted.subscribe(other);

    await readProduct(other.workspaceId);

    expect(hosted.balance()).toBe(STARTER);
    expect(hosted.balance(other.workspaceId)).toBe(STARTER - 2 * RATE);
  });

  it('spends the allowance before the top-up balance', async () => {
    hosted.cleanup();
    // An allowance of 3 credits: the second request takes its last credit and one from the top-up.
    await start(planWithAllowance(3 * RATE));
    await hosted.subscribe();
    await hosted.topUp(1000);

    await readProduct();

    expect(hosted.account()).toMatchObject({ allowanceMicros: RATE, topupMicros: TEN_DOLLARS });

    await readProduct();

    expect(hosted.account()).toMatchObject({ allowanceMicros: 0, topupMicros: TEN_DOLLARS - RATE });
  });

  it('gets the held amount back when the request fails', async () => {
    await hosted.subscribe();
    hosted.fake.failNext('source_failed', { on: 'product' });

    await expect(readProduct()).rejects.toBeInstanceOf(SourceFailureError);

    expect(hosted.balance()).toBe(STARTER);
    expect(
      hosted
        .ledger()
        .slice(1)
        .map((row) => [row.kind, row.amountMicros]),
    ).toEqual([
      ['hold', -2 * RATE],
      ['release', 2 * RATE],
    ]);
  });

  it('does not add a hold from the old allowance to the allowance of a period that began meanwhile', async () => {
    hosted.cleanup();
    let whileOnItsWay: (() => Promise<unknown>) | null = null;
    hosted = await startHosted(TEST_PLAN, (fake) => async (input, init) => {
      const act = whileOnItsWay;
      whileOnItsWay = null;
      await act?.();
      return fake.fetch(input, init);
    });
    const { customerId } = await hosted.subscribe();
    // The request is held from the first period's allowance. While it is on
    // its way, the next period is paid, and then the request fails.
    hosted.fake.failNext('source_failed', { on: 'product' });
    whileOnItsWay = () => {
      hosted.payments.payInvoice(customerId, {
        priceId: 'price_fake_starter',
        periodEndAt: hosted.clock.now() + 60 * 24 * HOUR_MS,
      });
      return hosted.deliverEvent(customerId);
    };

    await expect(readProduct()).rejects.toBeInstanceOf(SourceFailureError);

    // The new allowance is the tier's amount, and not that plus the 2 credits that came back.
    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER, topupMicros: 0 });
    expect(hosted.ledger().reduce((sum, row) => sum + row.amountMicros, 0)).toBe(STARTER);
  });

  it('gives a held top-up amount back to the top-up balance', async () => {
    hosted.cleanup();
    await start(planWithAllowance(RATE));
    await hosted.subscribe();
    await hosted.topUp(1000);
    hosted.fake.failNext('source_failed', { on: 'product' });

    await expect(readProduct()).rejects.toBeInstanceOf(SourceFailureError);

    expect(hosted.account()).toMatchObject({ allowanceMicros: RATE, topupMicros: TEN_DOLLARS });
  });
});

describe('a workspace whose balance does not cover a request', () => {
  it('lets one of two requests through when they start together and the balance covers one hold', async () => {
    hosted.cleanup();
    await start(planWithAllowance(2 * RATE));
    await hosted.subscribe();
    await letQueueStart(2);

    const outcomes = await Promise.allSettled([readProduct(), readProduct()]);

    expect(outcomes.map((outcome) => outcome.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = outcomes.find((outcome) => outcome.status === 'rejected');
    expect(refused?.reason).toBeInstanceOf(BalanceUsedUpError);
    expect(productRequests()).toBe(1);
    expect(hosted.balance()).toBe(0);
  });

  it('says what the request needed and what the workspace has, in credits and in millionths', async () => {
    hosted.cleanup();
    await start(planWithAllowance(RATE + 500));
    await hosted.subscribe();

    const error = await readProduct().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(BalanceUsedUpError);
    // It is no answer of the data source, so it has no status.
    expect(error).toMatchObject({
      kind: 'out_of_credits',
      status: null,
      needed: 2,
      balance: 1,
      neededMicros: 2 * RATE,
      balanceMicros: RATE + 500,
    });
    expect(hosted.fake.requests).toEqual([]);
    expect(hosted.balance()).toBe(RATE + 500);
    expect(hosted.ledger()).toHaveLength(1);
  });

  it('makes no request and enters the stopped state with the hosted reason', async () => {
    hosted.cleanup();
    // The first load of a page starts with a request that can cost 10 credits. The allowance covers 9.
    await start(planWithAllowance(9 * RATE));
    await hosted.subscribe();
    const first = followPage(1);
    hosted.clock.advance(MINUTE_MS);
    const second = followPage(2);

    await tick();
    await tickEachMinute(30);

    expect(hosted.fake.requests).toEqual([]);
    expect(hosted.runs(first)).toMatchObject([{ state: 'failed', errorKind: 'out_of_credits' }]);
    // The scheduled runs of the workspace are stopped, so the second competitor never starts.
    expect(hosted.runs(second)).toEqual([]);
    expect(hosted.balance()).toBe(9 * RATE);
    expect(await hosted.workspaceState()).toMatchObject({
      readsSampleData: false,
      creditState: 'out_of_credits',
      creditsNeeded: 10,
      billing: { subscriptionState: 'active', stopReason: 'balance_used_up', providerUnavailable: false },
    });
    // What the app holds stays readable.
    expect((await hosted.send('GET', `/api/competitors/${first}/timeline`)).status).toBe(200);
  });

  it('ends the stopped state with a completed top-up payment, and the next tick runs what is due', async () => {
    hosted.cleanup();
    await start(planWithAllowance(9 * RATE));
    await hosted.subscribe();
    const first = followPage(1);
    hosted.clock.advance(MINUTE_MS);
    const second = followPage(2);
    await tick();
    expect((await hosted.workspaceState()).creditState).toBe('out_of_credits');

    await hosted.topUp(1000);

    expect(hosted.account()).toMatchObject({ allowanceMicros: 9 * RATE, topupMicros: TEN_DOLLARS });
    expect(await hosted.workspaceState()).toMatchObject({
      creditState: 'ok',
      creditsNeeded: null,
      billing: { stopReason: null },
    });

    await tickEachMinute(1);

    expect(hosted.runs(second).map((run) => run.state)).toEqual(['complete']);
    // The run that was refused is due again one interval after it started.
    expect(hosted.runs(first)).toHaveLength(1);
    expect(hosted.balance()).toBe(9 * RATE + TEN_DOLLARS - RATE);
  });

  it("ends the stopped state with a new period's allowance", async () => {
    hosted.cleanup();
    await start(planWithAllowance(9 * RATE));
    const { customerId } = await hosted.subscribe();
    followPage(1);
    hosted.clock.advance(MINUTE_MS);
    const second = followPage(2);
    await tick();
    expect((await hosted.workspaceState()).creditState).toBe('out_of_credits');

    // The next period is paid on the larger tier, whose allowance covers the request.
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_growth',
      periodEndAt: hosted.clock.now() + 60 * 24 * HOUR_MS,
    });
    await hosted.deliverEvent(customerId);

    expect(await hosted.workspaceState()).toMatchObject({ creditState: 'ok', billing: { stopReason: null } });

    await tickEachMinute(1);

    expect(hosted.runs(second).map((run) => run.state)).toEqual(['complete']);
  });

  it('stays stopped when a new period brings an allowance that still does not cover the refused request', async () => {
    hosted.cleanup();
    await start(planWithAllowance(9 * RATE));
    const { customerId } = await hosted.subscribe();
    followPage(1);
    await tick();

    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 60 * 24 * HOUR_MS,
    });
    await hosted.deliverEvent(customerId);

    expect(await hosted.workspaceState()).toMatchObject({
      creditState: 'out_of_credits',
      creditsNeeded: 10,
      billing: { stopReason: 'balance_used_up' },
    });
  });
});

describe('the numbers of the add flow on the hosted version', () => {
  it("warns by the workspace's own balance when the first load is expected to cost more than it has", async () => {
    hosted.cleanup();
    // 12 credits. The server's own account has 500.
    await start(planWithAllowance(12 * RATE));
    await hosted.subscribe();
    hosted.fake.setPage(NORTH_PEAK, { live: rawCreatives(120, noProducts) });

    const response = await hosted.send('POST', '/api/competitors/preview', {
      page: NORTH_PEAK,
      loadStoppedCreatives: false,
    });

    expect(response.status).toBe(200);
    const { preview } = (await response.json()) as CompetitorPreviewResponse;
    // The preview read 30 creatives for 3 credits, which leaves 9. The first load reads 120 for 12.
    expect(preview.estimate?.firstLoad).toBe(12);
    expect(preview.balanceWarning).toEqual({ balance: 9, firstLoad: 12 });
    expect(hosted.balance()).toBe(9 * RATE);
  });

  it('gives no warning when the balance covers the first load, whatever the server account holds', async () => {
    await hosted.subscribe();
    hosted.fake.setPage(NORTH_PEAK, { live: rawCreatives(120, noProducts) });
    // The server's account is nearly empty. That is not the workspace's balance.
    hosted.fake.balance = 5;

    const response = await hosted.send('POST', '/api/competitors/preview', {
      page: NORTH_PEAK,
      loadStoppedCreatives: false,
    });

    expect(((await response.json()) as CompetitorPreviewResponse).preview.balanceWarning).toBeNull();
  });

  it("answers a lookup the balance cannot pay for with the workspace's own numbers, and asks the data source nothing", async () => {
    hosted.cleanup();
    await start(planWithAllowance(2 * RATE));
    await hosted.subscribe();

    const response = await hosted.send('POST', '/api/competitors/preview', { page: NORTH_PEAK });

    // The first request of a preview can cost 3 credits, and the workspace has 2.
    expect(await problemOf(response)).toMatchObject({ status: 402, code: 'OUT_OF_CREDITS', needed: 3, balance: 2 });
    expect(hosted.fake.requests).toEqual([]);
  });

  it("shows the workspace's own balance on the usage page", async () => {
    hosted.cleanup();
    await start(planWithAllowance(40 * RATE));
    await hosted.subscribe();

    const usage = (await (await hosted.send('GET', '/api/usage')).json()) as UsageResponse;

    expect(usage.balance).toBe(40);
  });
});

describe("the server's own key on the hosted version", () => {
  let other: SignedInUser;
  let mine: string;
  let theirs: string;

  /** Two subscribed workspaces, each with a competitor that is due. */
  async function twoWorkspaces(): Promise<void> {
    await hosted.subscribe();
    other = await signUp(hosted.deps);
    await hosted.subscribe(other);
    mine = followPage(1);
    hosted.clock.advance(MINUTE_MS);
    theirs = followPage(2, other.workspaceId);
    hosted.test.mailbox.length = 0;
  }

  it('pauses every workspace with the provider-unavailable state and sends one operator email when it runs out of credits', async () => {
    await twoWorkspaces();
    hosted.fake.balance = 0;

    await tick();
    await tickEachMinute(45);

    // One run met the refusal. No run of either workspace was started after it.
    expect(hosted.runs(mine)).toMatchObject([{ state: 'failed', errorKind: 'source_failure' }]);
    expect(hosted.runs(theirs)).toEqual([]);
    expect(hosted.fake.requests).toMatchObject([{ route: 'list', status: 402 }]);

    // No workspace is told that a key of its own failed, or that its own credits ran out.
    for (const user of [hosted.user, other]) {
      expect(await hosted.workspaceState(user), user.email).toMatchObject({
        creditState: 'ok',
        creditsNeeded: null,
        billing: { subscriptionState: 'active', stopReason: 'provider_unavailable', providerUnavailable: true },
      });
    }
    // The hold of the refused request went back to the workspace.
    expect(hosted.balance()).toBe(STARTER);

    // One message for the incident, not one for each workspace or each tick.
    expect(hosted.test.mailbox.map((message) => message.to)).toEqual([OPERATOR_EMAIL]);
    expect(hosted.test.mailbox[0]?.subject).toMatch(/out of credits/);
    // It says which server, and what the refused request needed.
    expect(hosted.test.mailbox[0]?.text).toContain('https://app.example');
    expect(hosted.test.mailbox[0]?.text).toContain('10 credits');
  });

  it('pauses every workspace and sends one operator email when the key is refused', async () => {
    await twoWorkspaces();
    hosted.fake.suspended = true;

    await tick();
    await tickEachMinute(45);
    // A user who tries to look a competitor up meets the same refusal, which opens no second incident.
    const lookup = await hosted.send('POST', '/api/competitors/preview', { page: NORTH_PEAK });

    expect(await problemOf(lookup)).toMatchObject({ status: 503, code: 'PROVIDER_UNAVAILABLE' });
    expect(hosted.runs(mine)).toMatchObject([{ state: 'failed', errorKind: 'source_failure' }]);
    expect(hosted.runs(theirs)).toEqual([]);
    expect((await hosted.workspaceState(other)).billing).toMatchObject({ providerUnavailable: true });
    expect((await hosted.workspaceState(other)).creditState).toBe('ok');
    expect(hosted.test.mailbox.map((message) => message.to)).toEqual([OPERATOR_EMAIL]);
    expect(hosted.test.mailbox[0]?.subject).toMatch(/refused/);
  });

  it('answers a keyword search and an agent the same way: the provider is unavailable, and no key is named', async () => {
    await hosted.subscribe();
    const token = await createToken(hosted.deps, hosted.user, { dailyCreditLimit: 100 });
    const agent = await connectAgent(hosted.deps, token.secret);
    hosted.fake.suspended = true;

    const search = await hosted.send('POST', '/api/discover/search', { query: 'tent' });
    const asked = await agent.call<{ refused: string; message: string }>('search_brands', {
      query: 'tent',
      confirm: true,
    });
    await agent.close();

    expect(await problemOf(search)).toMatchObject({ status: 503, code: 'PROVIDER_UNAVAILABLE' });
    expect(asked).toMatchObject({ isError: true, body: { refused: 'data_source_failed' } });
    expect(asked.body.message).not.toMatch(/key/i);
  });

  it('never hands the refusal of the key to a caller as an error about a key or about credits', async () => {
    await hosted.subscribe();
    hosted.fake.failNext('key_refused', { on: 'product' });

    const error = await readProduct().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(SourceFailureError);
    expect(error).not.toBeInstanceOf(KeyRefusedError);
    expect(error).not.toBeInstanceOf(OutOfCreditsError);
  });

  it('clears the state once the account answers again, and the runs that are due start', async () => {
    await twoWorkspaces();
    hosted.fake.balance = 0;
    await tick();
    await tickEachMinute(10);
    expect((await hosted.workspaceState()).billing?.providerUnavailable).toBe(true);

    // The operator buys credits. The server looks at its account once an hour.
    hosted.fake.balance = 500;
    await tickEachMinute(45);
    expect((await hosted.workspaceState()).billing?.providerUnavailable).toBe(true);

    await tickEachMinute(6);

    for (const user of [hosted.user, other]) {
      expect((await hosted.workspaceState(user)).billing, user.email).toMatchObject({
        stopReason: null,
        providerUnavailable: false,
      });
    }
    expect(hosted.runs(theirs).map((run) => run.state)).toEqual(['complete']);
    expect(hosted.test.mailbox).toHaveLength(1);
  });

  it('stays unavailable while the account answers with too few credits for the refused request', async () => {
    await twoWorkspaces();
    hosted.fake.balance = 0;
    await tick();

    // The refused request could cost 10 credits.
    hosted.fake.balance = 9;
    await tickEachMinute(130);

    expect((await hosted.workspaceState()).billing?.providerUnavailable).toBe(true);
    expect(hosted.runs(theirs)).toEqual([]);
    expect(hosted.test.mailbox).toHaveLength(1);
  });

  it('sends a second email for a second incident', async () => {
    await twoWorkspaces();
    hosted.fake.suspended = true;
    await tick();
    hosted.fake.suspended = false;
    await tickEachMinute(61);
    expect((await hosted.workspaceState()).billing?.providerUnavailable).toBe(false);

    hosted.fake.suspended = true;
    hosted.clock.advance(24 * HOUR_MS);
    await tick();

    expect(hosted.test.mailbox.map((message) => message.to)).toEqual([OPERATOR_EMAIL, OPERATOR_EMAIL]);
  });
});

describe('a self-hosted install', () => {
  it('holds nothing for a request, even with the billing settings set', async () => {
    const tracker = await startTracker({ ...hostedBilling(), APP_MODE: 'selfhost' });
    try {
      const context = { workspaceId: tracker.user.workspaceId, actor: { kind: 'user' } as const };
      const provided = tracker.deps.vexqo.clientFor(context);
      if (!provided.ok) throw new Error(`No client: ${provided.reason}`);

      await provided.client.readProduct(FIXTURE_PRODUCT_URL, context);

      expect(tracker.fake.requests).toMatchObject([{ route: 'product', status: 200 }]);
      expect(tracker.deps.db.select().from(balanceEntry).all()).toEqual([]);
      expect(tracker.deps.db.select().from(billingAccount).all()).toEqual([]);
    } finally {
      tracker.cleanup();
    }
  });
});

describe('a hosted server with no billing settings', () => {
  it("lets every account use the server's key with no subscription, and holds nothing", async () => {
    const tracker = await startTracker({
      APP_MODE: 'hosted',
      APP_URL: 'https://app.example',
      VEXQO_API_KEY: FAKE_API_KEY,
    });
    try {
      const context = { workspaceId: tracker.user.workspaceId, actor: { kind: 'user' } as const };
      const provided = tracker.deps.vexqo.clientFor(context);
      if (!provided.ok) throw new Error(`No client: ${provided.reason}`);

      await provided.client.readProduct(FIXTURE_PRODUCT_URL, context);

      expect(tracker.fake.requests).toMatchObject([{ route: 'product', status: 200 }]);
      expect(tracker.deps.db.select().from(balanceEntry).all()).toEqual([]);
      const response = await tracker.send('GET', '/api/app-state');
      const { workspace } = (await response.json()) as AppStateResponse;
      expect(workspace).toMatchObject({ readsSampleData: false });
      expect(workspace).not.toHaveProperty('billing');
    } finally {
      tracker.cleanup();
    }
  });
});

describe('a hosted account, from sign-up to a refill', () => {
  it('subscribes, spends its allowance, is stopped, tops up and resumes', async () => {
    hosted.cleanup();
    // An allowance of 33 credits.
    await start(planWithAllowance(33 * RATE));
    const as = await signUp(hosted.deps, { email: 'mara@example.test' });
    const state = () => hosted.workspaceState(as);
    const left = () => hosted.balance(as.workspaceId);
    const states = (id: string) => hosted.runs(id).map((run) => run.state);

    // A new account reads the sample set.
    expect(await state()).toMatchObject({ readsSampleData: true, billing: { stopReason: 'not_subscribed' } });

    // It subscribes, and follows two pages. The first runs 120 creatives, the second none.
    await hosted.subscribe(as);
    expect(await hosted.billingState(as)).toMatchObject({
      subscriptionState: 'active',
      tier: 'starter',
      allowanceMicros: 33 * RATE,
      topupMicros: 0,
    });
    expect((await state()).readsSampleData).toBe(false);
    hosted.fake.setPage(NORTH_PEAK, { live: rawCreatives(120, noProducts) });
    const first = addCompetitor(
      hosted.deps.db,
      as.workspaceId,
      { pageId: NORTH_PEAK, store: 'north-peak.example', country: 'ALL', loadStoppedCreatives: false },
      hosted.clock.now(),
    ).competitor.id;
    hosted.clock.advance(MINUTE_MS);
    const second = followPage(7, as.workspaceId);

    // The first load of the first reads 100 creatives for 10 credits and 20 for 2.
    await tick();
    expect(states(first)).toEqual(['complete']);
    expect(left()).toBe(21 * RATE);

    // The queue starts one run at a time, so the second is next. Its one request costs 1 credit.
    await tickEachMinute(1);
    expect(states(second)).toEqual(['complete']);
    expect(left()).toBe(20 * RATE);

    // A day on, the refresh of the first takes 12 credits. The 8 that are left
    // do not cover the 10 that a request of the second can cost.
    hosted.clock.advance(24 * HOUR_MS);
    await tick();
    await tickEachMinute(2);
    expect(states(first)).toEqual(['complete', 'complete']);
    expect(hosted.runs(second).map((run) => [run.state, run.errorKind])).toEqual([
      ['complete', null],
      ['failed', 'out_of_credits'],
    ]);
    expect(left()).toBe(8 * RATE);
    expect(await state()).toMatchObject({
      creditState: 'out_of_credits',
      creditsNeeded: 10,
      billing: { stopReason: 'balance_used_up' },
    });
    const requestsWhenStopped = hosted.fake.requests.length;

    // Stopped means stopped: a day later, with both due, the data source is asked nothing.
    hosted.clock.advance(24 * HOUR_MS);
    await tick();
    await tickEachMinute(3);
    expect(hosted.fake.requests).toHaveLength(requestsWhenStopped);

    // The account buys a top-up, and the next tick runs what is due.
    const checkout = await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10' }, as);
    expect(checkout.status).toBe(200);
    await hosted.topUp(1000, as);
    expect(await state()).toMatchObject({ creditState: 'ok', creditsNeeded: null, billing: { stopReason: null } });

    await tickEachMinute(1);

    // The refresh takes the 8 credits of the allowance first and 4 from the top-up.
    expect(states(first)).toEqual(['complete', 'complete', 'complete']);
    expect(await hosted.billingState(as)).toMatchObject({ allowanceMicros: 0, topupMicros: TEN_DOLLARS - 4 * RATE });
  });
});
