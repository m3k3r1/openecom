// The webhook and the sync behind it: what an event from the payment provider
// may change, and what it grants. Every payment here is one the fake provider
// reports. No test reaches a payment provider.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type HostedTest,
  planWithAllowance,
  RATE,
  signatureOf,
  startHosted,
  TEST_PLAN,
} from '../../../test/billing';
import { FIXTURE_PRODUCT_URL, rawCreatives } from '../../../test/fake-vexqo';
import { signUp } from '../../../test/helpers';
import { DAY_MS, HOUR_MS, NORTH_PEAK, northPeak } from '../../../test/tracker';
import type { CompetitorListResponse, TimelineResponse } from '../../shared/types';
import { accountCheckTask, createScheduler, refreshTask } from '../scheduler/scheduler';

const STARTER = 10_000_000;
const TEN_DOLLARS = 10_000_000;

let hosted: HostedTest;

async function start(plan = TEST_PLAN): Promise<void> {
  hosted = await startHosted(plan);
}

beforeEach(() => start());

afterEach(() => {
  hosted.cleanup();
});

/** Starts a checkout for the user, so the provider has a customer for the workspace, and returns the customer. */
async function startCheckout(): Promise<string> {
  const response = await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'starter' });
  expect(response.status).toBe(200);
  const customerId = hosted.payments.customerOf(hosted.user.workspaceId);
  if (!customerId) throw new Error('The checkout made no customer');
  return customerId;
}

/** Makes one request that costs 2 credits, as the user. */
async function spendTwoCredits(): Promise<void> {
  const context = { workspaceId: hosted.user.workspaceId, actor: { kind: 'user' } as const };
  const provided = hosted.deps.vexqo.clientFor(context);
  if (!provided.ok) throw new Error(`No client: ${provided.reason}`);
  await provided.client.readProduct(FIXTURE_PRODUCT_URL, context);
}

function reads(): number {
  return hosted.payments.calls.filter((call) => call.kind === 'read').length;
}

describe('POST /api/billing/webhook', () => {
  it('answers 400 to a bad signature and changes nothing', async () => {
    const customerId = await startCheckout();
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });
    const body = JSON.stringify({
      id: 'evt_test_forged',
      object: 'event',
      type: 'invoice.paid',
      data: { object: { object: 'invoice', customer: customerId } },
    });

    const answers = [
      // Signed with a secret that is not the server's.
      await hosted.postWebhook(body, signatureOf(body, 'whsec_somebody_elses_secret')),
      // No signature at all.
      await hosted.postWebhook(body, null),
      // A real signature of another body.
      await hosted.postWebhook(body, signatureOf(body.replace(customerId, 'cus_other'))),
    ];

    expect(answers.map((answer) => answer.status)).toEqual([400, 400, 400]);
    // The provider was not asked anything, and nothing was granted.
    expect(reads()).toBe(0);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'none', allowanceMicros: 0, topupMicros: 0 });
    expect(hosted.ledger()).toEqual([]);

    // The same body with the right signature is taken.
    const signed = await hosted.postWebhook(body, signatureOf(body));

    expect(signed.status).toBe(200);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'active', allowanceMicros: STARTER });
  });

  it('runs one sync for the customer a verified event names', async () => {
    const customerId = await startCheckout();

    const answer = await hosted.deliverEvent(customerId, 'customer.subscription.updated');

    expect(answer.status).toBe(200);
    expect(hosted.payments.calls.filter((call) => call.kind === 'read')).toEqual([{ kind: 'read', customerId }]);
  });

  it('reads the customer of an event that is about the customer itself', async () => {
    const customerId = await startCheckout();
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });

    const answer = await hosted.deliverEvent(customerId, 'customer.updated');

    expect(answer.status).toBe(200);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'active', allowanceMicros: STARTER });
  });

  it('takes an event about no customer and asks the provider nothing', async () => {
    await startCheckout();
    const body = JSON.stringify({
      id: 'evt_test_price',
      object: 'event',
      type: 'price.updated',
      data: { object: { object: 'price', id: 'price_fake_starter' } },
    });

    const answer = await hosted.postWebhook(body, signatureOf(body));

    expect(answer.status).toBe(200);
    expect(reads()).toBe(0);
  });

  it('takes an event about a customer it does not know and changes nothing', async () => {
    await hosted.subscribe();
    const before = hosted.account();

    const answer = await hosted.deliverEvent('cus_of_nobody_here');

    expect(answer.status).toBe(200);
    expect(hosted.account()).toEqual(before);
    expect(hosted.ledger()).toHaveLength(1);
  });
});

describe('a sync of a customer', () => {
  it("sets the allowance to the tier's amount and the period end for a paid invoice of the base tier", async () => {
    const periodEndAt = hosted.clock.now() + 30 * DAY_MS;

    const { customerId, invoice } = await hosted.subscribe(hosted.user, { tierId: 'starter', periodEndAt });

    expect(hosted.account()).toMatchObject({
      customerId,
      subscriptionId: invoice.subscriptionId,
      tier: 'starter',
      subscriptionState: 'active',
      periodEndAt,
      allowanceMicros: STARTER,
      topupMicros: 0,
    });
    expect(hosted.ledger()).toEqual([
      { kind: 'grant', amountMicros: STARTER, reference: `invoice:${invoice.id}` },
    ]);

    // The account now reads its own watchlist, which is empty, and no sample.
    const watchlist = await hosted.send('GET', '/api/competitors');
    expect(((await watchlist.json()) as CompetitorListResponse).competitors).toEqual([]);
    expect(await hosted.workspaceState()).toMatchObject({
      readsSampleData: false,
      billing: { subscriptionState: 'active', stopReason: null },
    });
  });

  it('grants nothing for an event whose payload claims a paid invoice that the provider does not report', async () => {
    const customerId = await startCheckout();

    const answer = await hosted.deliverEvent(customerId, 'invoice.paid', {
      id: 'in_claimed',
      status: 'paid',
      amount_paid: 10000,
      parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_claimed' } },
      lines: { data: [{ pricing: { price_details: { price: 'price_fake_growth' } }, period: { end: 1999999999 } }] },
      metadata: { workspaceId: hosted.user.workspaceId, kind: 'topup' },
    });

    expect(answer.status).toBe(200);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'none', tier: null, allowanceMicros: 0, topupMicros: 0 });
    expect(hosted.ledger()).toEqual([]);
    expect((await hosted.workspaceState()).readsSampleData).toBe(true);
  });

  it('grants the allowance of an invoice once when two events for it arrive in the wrong order', async () => {
    // The event about the payment comes first and the one about the new
    // subscription after it. Some of the allowance is spent in between.
    const { customerId, invoice } = await hosted.subscribe();
    await spendTwoCredits();

    const answers = [
      await hosted.deliverEvent(customerId, 'customer.subscription.created'),
      await hosted.deliverEvent(customerId, 'invoice.paid', { id: invoice.id }),
      // Two events that arrive together are no different.
      ...(await Promise.all([
        hosted.deliverEvent(customerId),
        hosted.deliverEvent(customerId, 'checkout.session.completed'),
      ])),
    ];

    // Each one is taken, so the provider does not send it again.
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200]);
    expect(hosted.ledger().filter((row) => row.kind === 'grant')).toEqual([
      { kind: 'grant', amountMicros: STARTER, reference: `invoice:${invoice.id}` },
    ]);
    // A second grant would have put back the 2 credits that were spent.
    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER - 2 * RATE });
  });

  it('keeps the newest report when an earlier read of the same customer answers late', async () => {
    const { customerId } = await hosted.subscribe();
    hosted.payments.endSubscription(customerId);
    await hosted.deliverEvent(customerId, 'customer.subscription.deleted');
    expect(hosted.account()).toMatchObject({ subscriptionState: 'ended' });
    const starter = hosted.plan.tiers.find((tier) => tier.id === 'starter');
    if (!starter) throw new Error('The test plan has no starter tier');

    // The first read from here on gets its answer late. The answer is the
    // report as it stood when the read was made.
    const read = hosted.payments.readPayments.bind(hosted.payments);
    let answerFirstRead = () => {};
    const firstReadMayAnswer = new Promise<void>((resolve) => {
      answerFirstRead = resolve;
    });
    let asked = 0;
    vi.spyOn(hosted.payments, 'readPayments').mockImplementation(async (customer) => {
      asked += 1;
      const first = asked === 1;
      const report = await read(customer);
      if (first) await firstReadMayAnswer;
      return report;
    });

    // An event from before the new payment is read first.
    const early = hosted.deliverEvent(customerId, 'customer.updated');
    await vi.waitFor(() => expect(asked).toBe(1));
    // Then the account pays for a new period, and the event about it arrives.
    hosted.clock.advance(31 * DAY_MS);
    hosted.payments.payInvoice(customerId, {
      priceId: starter.priceId,
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });
    const late = hosted.deliverEvent(customerId);
    // The second event gets the time to go as far as it can before the first read answers.
    for (let turn = 0; turn < 5; turn += 1) await new Promise<void>((resolve) => setImmediate(resolve));
    answerFirstRead();

    expect((await early).status).toBe(200);
    expect((await late).status).toBe(200);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'active' });
  });

  it('adds the amount of a completed top-up payment to the top-up balance, once', async () => {
    const { customerId } = await hosted.subscribe();

    const payment = await hosted.topUp(1000);
    await hosted.deliverEvent(customerId, 'checkout.session.completed');

    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER, topupMicros: TEN_DOLLARS });
    expect(hosted.ledger().filter((row) => row.kind === 'topup')).toEqual([
      { kind: 'topup', amountMicros: TEN_DOLLARS, reference: `topup:${payment.id}` },
    ]);
  });

  it('grants the allowance and no top-up for a subscription invoice whose payment is among the payments', async () => {
    const customerId = await startCheckout();
    const invoice = hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });
    // The checkout that paid the invoice is a completed payment of the
    // customer too. It is given every sign of a top-up but one: it has an invoice.
    hosted.payments.completePayment(customerId, { amountCents: 1000, topup: true, invoiceId: invoice.id });

    await hosted.deliverEvent(customerId, 'checkout.session.completed');

    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER, topupMicros: 0 });
    expect(hosted.ledger().map((row) => row.kind)).toEqual(['grant']);
  });

  it('adds nothing for a payment with no top-up mark, or with the mark of another workspace', async () => {
    const { customerId } = await hosted.subscribe();
    const other = await signUp(hosted.deps);
    hosted.payments.completePayment(customerId, { amountCents: 1000, topup: false });
    hosted.payments.completePayment(customerId, { amountCents: 2500, workspaceId: other.workspaceId });
    hosted.payments.completePayment(customerId, { amountCents: 2500, workspaceId: null });

    await hosted.deliverEvent(customerId, 'checkout.session.completed');

    expect(hosted.account()).toMatchObject({ topupMicros: 0 });
    expect(hosted.balance(other.workspaceId)).toBe(0);
  });

  it("resets the allowance for a new period's paid invoice and keeps the unused top-up balance", async () => {
    hosted.cleanup();
    // An allowance of 2 credits, so that the second request is paid from the top-up.
    await start(planWithAllowance(2 * RATE));
    const firstPeriodEnd = hosted.clock.now() + 30 * DAY_MS;
    const { customerId } = await hosted.subscribe(hosted.user, { periodEndAt: firstPeriodEnd });
    await hosted.topUp(1000);
    await spendTwoCredits();
    await spendTwoCredits();
    expect(hosted.account()).toMatchObject({ allowanceMicros: 0, topupMicros: TEN_DOLLARS - 2 * RATE });

    const next = hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: firstPeriodEnd + 30 * DAY_MS,
    });
    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({
      allowanceMicros: 2 * RATE,
      topupMicros: TEN_DOLLARS - 2 * RATE,
      periodEndAt: firstPeriodEnd + 30 * DAY_MS,
      subscriptionState: 'active',
    });
    expect(hosted.ledger().at(-1)).toEqual({ kind: 'grant', amountMicros: 2 * RATE, reference: `invoice:${next.id}` });
  });

  it('does not add what is left of the old allowance to the new one', async () => {
    const { customerId } = await hosted.subscribe();
    await spendTwoCredits();

    const next = hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 60 * DAY_MS,
    });
    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER });
    // The row holds what the balance changed by, so the rows of a workspace add up to its balance.
    expect(hosted.ledger().at(-1)).toEqual({ kind: 'grant', amountMicros: 2 * RATE, reference: `invoice:${next.id}` });
  });

  it('leaves the allowance alone for an invoice of an earlier period that shows up late', async () => {
    const periodEndAt = hosted.clock.now() + 30 * DAY_MS;
    const { customerId } = await hosted.subscribe(hosted.user, { periodEndAt });
    await spendTwoCredits();

    hosted.payments.payInvoice(customerId, { priceId: 'price_fake_starter', periodEndAt: periodEndAt - 30 * DAY_MS });
    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({ allowanceMicros: STARTER - 2 * RATE, periodEndAt });
  });

  it('takes the tier of the newest paid invoice after a change of plan', async () => {
    const { customerId } = await hosted.subscribe(hosted.user, { tierId: 'starter' });

    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_growth',
      periodEndAt: hosted.clock.now() + 60 * DAY_MS,
    });
    await hosted.deliverEvent(customerId, 'customer.subscription.updated');

    expect(hosted.account()).toMatchObject({ tier: 'growth', allowanceMicros: 36_000_000 });
  });

  it('takes the tier that was paid last when a plan changes in the middle of a period', async () => {
    const periodEndAt = hosted.clock.now() + 30 * DAY_MS;
    const { customerId, invoice } = await hosted.subscribe(hosted.user, { tierId: 'starter', periodEndAt });
    await spendTwoCredits();

    // The invoice of the change bills the rest of the same period.
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_growth',
      periodEndAt,
      paidAt: invoice.paidAt + 10 * DAY_MS,
    });
    await hosted.deliverEvent(customerId, 'customer.subscription.updated');

    expect(hosted.account()).toMatchObject({ tier: 'growth', periodEndAt, allowanceMicros: 36_000_000 - 2 * RATE });
    // Switching down and back up cannot mint the same allowance twice.
    hosted.payments.payInvoice(customerId, { priceId: 'price_fake_starter', periodEndAt, paidAt: invoice.paidAt + 11 * DAY_MS });
    await hosted.deliverEvent(customerId);
    await spendTwoCredits();
    hosted.payments.payInvoice(customerId, { priceId: 'price_fake_growth', periodEndAt, paidAt: invoice.paidAt + 12 * DAY_MS });
    await hosted.deliverEvent(customerId);
    await hosted.deliverEvent(customerId);
    expect(hosted.account()).toMatchObject({ tier: 'growth', allowanceMicros: 36_000_000 - 4 * RATE });
  });

  it('keeps the paid upgrade when its event arrives after a same-period downgrade', async () => {
    const periodEndAt = hosted.clock.now() + 30 * DAY_MS;
    const { customerId, invoice } = await hosted.subscribe(hosted.user, { periodEndAt });
    await spendTwoCredits();
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_growth', periodEndAt, paidAt: invoice.paidAt + 10 * DAY_MS,
    });
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter', periodEndAt, paidAt: invoice.paidAt + 11 * DAY_MS,
    });

    // Both paid invoices are first read together. The downgrade changes the
    // tier, but cannot discard the allowance the customer already paid for.
    await hosted.deliverEvent(customerId);
    await hosted.deliverEvent(customerId);
    expect(hosted.account()).toMatchObject({
      tier: 'starter', allowanceMicros: 36_000_000 - 2 * RATE, periodGrantedMicros: 36_000_000,
    });
    expect(hosted.ledger().reduce((sum, row) => sum + row.amountMicros, 0)).toBe(36_000_000 - 2 * RATE);
  });

  it('grants nothing for a paid invoice whose price is no tier of the plan, and says so in the log', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const customerId = await startCheckout();
    const invoice = hosted.payments.payInvoice(customerId, {
      priceId: 'price_of_something_else',
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });

    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({ subscriptionState: 'none', allowanceMicros: 0 });
    expect(hosted.ledger()).toEqual([]);
    expect(warned.mock.calls.join()).toContain(invoice.id);
    warned.mockRestore();
  });

  it('grants nothing for a paid invoice of a subscription that no longer runs', async () => {
    const customerId = await startCheckout();
    hosted.payments.payInvoice(customerId, {
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 30 * DAY_MS,
    });
    // Cancelled and refunded before the first event got through.
    hosted.payments.endSubscription(customerId);

    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({ subscriptionState: 'none', allowanceMicros: 0 });
    expect(hosted.ledger()).toEqual([]);
  });
});

describe('a subscription that has ended', () => {
  it('stops refreshes and leaves the timelines readable', async () => {
    const scheduler = createScheduler([accountCheckTask(hosted.deps), refreshTask(hosted.deps)]);
    const { customerId } = await hosted.subscribe();
    const id = hosted.follow({ loadStoppedCreatives: false });
    hosted.fake.setPage(NORTH_PEAK, { live: rawCreatives(1, northPeak) });
    await scheduler.tick(hosted.clock.now());
    expect(hosted.runs(id).map((run) => run.state)).toEqual(['complete']);
    const requestsBefore = hosted.fake.requests.length;

    hosted.payments.endSubscription(customerId);
    const answer = await hosted.deliverEvent(customerId, 'customer.subscription.deleted');

    expect(answer.status).toBe(200);
    expect(hosted.account()).toMatchObject({ subscriptionState: 'ended' });

    // The next run comes due and is not started, on this tick or a later one.
    for (let hour = 0; hour < 30; hour += 1) {
      hosted.clock.advance(HOUR_MS);
      await scheduler.tick(hosted.clock.now());
    }

    expect(hosted.runs(id)).toHaveLength(1);
    expect(hosted.fake.requests).toHaveLength(requestsBefore);

    // What the app stored is still the account's to read.
    const timeline = await hosted.send('GET', `/api/competitors/${id}/timeline`);
    expect(timeline.status).toBe(200);
    expect(((await timeline.json()) as TimelineResponse).events).toHaveLength(1);
    expect(await hosted.workspaceState()).toMatchObject({
      readsSampleData: false,
      billing: { subscriptionState: 'ended', stopReason: 'subscription_ended' },
    });
  });

  it('runs the due refreshes again once a new subscription is paid', async () => {
    const scheduler = createScheduler([accountCheckTask(hosted.deps), refreshTask(hosted.deps)]);
    const { customerId } = await hosted.subscribe();
    const id = hosted.follow({ loadStoppedCreatives: false });
    hosted.payments.endSubscription(customerId);
    await hosted.deliverEvent(customerId, 'customer.subscription.deleted');
    await scheduler.tick(hosted.clock.now());
    expect(hosted.runs(id)).toEqual([]);

    hosted.payments.payInvoice(customerId, {
      subscriptionId: 'sub_fake_second',
      priceId: 'price_fake_starter',
      periodEndAt: hosted.clock.now() + 60 * DAY_MS,
    });
    await hosted.deliverEvent(customerId);
    await scheduler.tick(hosted.clock.now());

    expect(hosted.account()).toMatchObject({ subscriptionState: 'active', subscriptionId: 'sub_fake_second' });
    expect(hosted.runs(id).map((run) => run.state)).toEqual(['complete']);
  });

  it('counts a new subscription whose period ends before the period of the one that ended', async () => {
    // A year was paid and cancelled at once. The month that is paid next ends long before that year would have.
    const yearEnd = hosted.clock.now() + 365 * DAY_MS;
    const { customerId } = await hosted.subscribe(hosted.user, { periodEndAt: yearEnd });
    await spendTwoCredits();
    hosted.payments.endSubscription(customerId);
    await hosted.deliverEvent(customerId, 'customer.subscription.deleted');

    const monthEnd = hosted.clock.now() + 30 * DAY_MS;
    hosted.payments.payInvoice(customerId, {
      subscriptionId: 'sub_fake_monthly',
      priceId: 'price_fake_growth',
      periodEndAt: monthEnd,
    });
    await hosted.deliverEvent(customerId);

    expect(hosted.account()).toMatchObject({
      subscriptionState: 'active',
      subscriptionId: 'sub_fake_monthly',
      tier: 'growth',
      periodEndAt: monthEnd,
      allowanceMicros: 36_000_000,
    });
  });
});
