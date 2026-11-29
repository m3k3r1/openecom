// The billing routes of the hosted version, under /api/billing: the state a
// billing page shows, the two checkouts, and the customer portal. The payment
// provider is the fake one.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type HostedTest, hostedBilling, RATE, startHosted } from '../../../test/billing';
import { FAKE_API_KEY } from '../../../test/fake-vexqo';
import { createTestDeps, signUp } from '../../../test/helpers';
import { DAY_MS } from '../../../test/tracker';
import type { ApiError, BillingRedirectResponse } from '../../shared/types';
import { createApp } from '../app';

const MINUTE_MS = 60 * 1000;
const STARTER = 10_000_000;

let hosted: HostedTest;

beforeEach(async () => {
  hosted = await startHosted();
});

afterEach(() => {
  hosted.cleanup();
});

async function problemOf(response: Response): Promise<ApiError & { status: number }> {
  return { status: response.status, ...((await response.json()) as ApiError) };
}

function checkoutsStarted(): string[] {
  return hosted.payments.calls
    .filter((call) => call.kind === 'subscription_checkout' || call.kind === 'topup_checkout')
    .map((call) => call.kind);
}

const ROUTES: [method: string, path: string][] = [
  ['GET', '/api/billing'],
  ['POST', '/api/billing/checkout/subscription'],
  ['POST', '/api/billing/checkout/topup'],
  ['POST', '/api/billing/portal'],
  ['POST', '/api/billing/webhook'],
];

describe('the billing routes on a server that sells no subscriptions', () => {
  async function statuses(settings: Record<string, string>): Promise<number[]> {
    const test = createTestDeps(settings);
    try {
      const user = await signUp(test.deps);
      const app = createApp(test.deps);
      const answers: number[] = [];
      for (const [method, path] of ROUTES) {
        const response = await app.request(path, {
          method,
          headers: { ...user.headers, 'content-type': 'application/json' },
          body: method === 'GET' ? undefined : JSON.stringify({ tierId: 'starter', topupId: 'topup-10' }),
        });
        answers.push(response.status);
      }
      expect(test.payments.calls).toEqual([]);
      return answers;
    } finally {
      test.cleanup();
    }
  }

  it('answers 404 on every one of them in self-hosted mode', async () => {
    expect(await statuses({})).toEqual([404, 404, 404, 404, 404]);
  });

  it('answers 404 in self-hosted mode even when the billing settings are set', async () => {
    expect(await statuses({ ...hostedBilling(), APP_MODE: 'selfhost' })).toEqual([404, 404, 404, 404, 404]);
  });

  it('answers 404 on a hosted server with no billing settings', async () => {
    const settings = { APP_MODE: 'hosted', APP_URL: 'https://app.example', VEXQO_API_KEY: FAKE_API_KEY };

    expect(await statuses(settings)).toEqual([404, 404, 404, 404, 404]);
  });
});

describe('GET /api/billing', () => {
  it('needs a session', async () => {
    expect((await hosted.send('GET', '/api/billing', undefined, null)).status).toBe(401);
  });

  it('describes an account that never subscribed, with what is on offer', async () => {
    expect(await hosted.billingState()).toEqual({
      subscriptionState: 'none',
      tier: null,
      periodEndAt: null,
      allowanceMicros: 0,
      topupMicros: 0,
      rateMicrosPerCredit: RATE,
      hasCustomer: false,
      // An offer carries what a person chooses by. The provider's price id is not part of it.
      tiers: [
        { id: 'starter', name: 'Starter', monthlyPriceCents: 1000, includedUsageMicros: 10_000_000 },
        { id: 'growth', name: 'Growth', monthlyPriceCents: 3000, includedUsageMicros: 36_000_000 },
      ],
      topups: [
        { id: 'topup-10', amountCents: 1000 },
        { id: 'topup-25', amountCents: 2500 },
      ],
    });
  });

  it('gives the tier, the period end and both balances of a subscribed account, and of no other', async () => {
    const periodEndAt = hosted.clock.now() + 30 * DAY_MS;
    await hosted.subscribe(hosted.user, { tierId: 'growth', periodEndAt });
    await hosted.topUp(2500);
    const other = await signUp(hosted.deps);

    expect(await hosted.billingState()).toMatchObject({
      subscriptionState: 'active',
      tier: 'growth',
      periodEndAt,
      allowanceMicros: 36_000_000,
      topupMicros: 25_000_000,
      hasCustomer: true,
    });
    expect(await hosted.billingState(other)).toMatchObject({
      subscriptionState: 'none',
      tier: null,
      allowanceMicros: 0,
      topupMicros: 0,
      hasCustomer: false,
    });
  });
});

describe('POST /api/billing/checkout/subscription', () => {
  it("starts a checkout for the tier's price and answers with the address of the payment page", async () => {
    const response = await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'growth' });

    expect(response.status).toBe(200);
    const { url } = (await response.json()) as BillingRedirectResponse;
    expect(url).toMatch(/^https:\/\/pay\.example\.test\/checkout\//);
    expect(hosted.payments.calls).toEqual([
      {
        kind: 'subscription_checkout',
        workspaceId: hosted.user.workspaceId,
        customerId: null,
        email: hosted.user.email,
        priceId: 'price_fake_growth',
        // The return addresses are built from the server's own address, never from the request.
        successUrl: 'https://app.example/billing?checkout=success',
        cancelUrl: 'https://app.example/billing?checkout=cancelled',
      },
    ]);
    // The customer is kept at once, so that an event which names it finds the workspace.
    expect(hosted.account()).toMatchObject({
      customerId: hosted.payments.customerOf(hosted.user.workspaceId),
      subscriptionState: 'none',
    });
  });

  it('uses the customer the workspace has for a second checkout', async () => {
    await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'starter' });
    const customerId = hosted.payments.customerOf(hosted.user.workspaceId);

    await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'growth' });

    expect(hosted.payments.calls.at(-1)).toMatchObject({ kind: 'subscription_checkout', customerId });
  });

  it('makes one customer for two first checkouts that arrive together', async () => {
    const start = () => hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'starter' });
    // The provider keeps the first checkout waiting until the second request is well inside the server.
    const answerCheckouts = hosted.payments.holdCheckouts();

    const both = Promise.all([start(), start()]);
    await expect.poll(() => hosted.payments.calls.length).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    answerCheckouts();
    const answers = await both;

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    // The second checkout is for the customer the first one made.
    const [first, second] = hosted.payments.calls;
    const customerId = hosted.payments.customerOf(hosted.user.workspaceId);
    expect(first).toMatchObject({ kind: 'subscription_checkout', customerId: null });
    expect(second).toMatchObject({ kind: 'subscription_checkout', customerId });
    expect(hosted.account()).toMatchObject({ customerId });
  });

  it('needs a session, and a tier that is on offer', async () => {
    const body = { tierId: 'starter' };

    expect((await hosted.send('POST', '/api/billing/checkout/subscription', body, null)).status).toBe(401);
    expect(
      await problemOf(await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'platinum' })),
    ).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect(await problemOf(await hosted.send('POST', '/api/billing/checkout/subscription', {}))).toMatchObject({
      status: 400,
      code: 'INVALID_REQUEST',
    });
    expect(checkoutsStarted()).toEqual([]);
  });

  it('starts no second subscription for an account that has an active one', async () => {
    await hosted.subscribe();

    const response = await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'growth' });

    expect(await problemOf(response)).toMatchObject({ status: 409, code: 'ALREADY_SUBSCRIBED' });
    expect(checkoutsStarted()).toEqual(['subscription_checkout']);
  });

  it('starts one again for an account whose subscription has ended', async () => {
    const { customerId } = await hosted.subscribe();
    hosted.payments.endSubscription(customerId);
    await hosted.deliverEvent(customerId, 'customer.subscription.deleted');

    const response = await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'growth' });

    expect(response.status).toBe(200);
  });
});

describe('POST /api/billing/checkout/topup', () => {
  it('starts a checkout for the amount of the top-up the request names', async () => {
    const { customerId } = await hosted.subscribe();

    const response = await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-25' });

    expect(response.status).toBe(200);
    expect(((await response.json()) as BillingRedirectResponse).url).toMatch(/^https:\/\/pay\.example\.test\//);
    expect(hosted.payments.calls.at(-1)).toEqual({
      kind: 'topup_checkout',
      workspaceId: hosted.user.workspaceId,
      customerId,
      email: hosted.user.email,
      amountCents: 2500,
      successUrl: 'https://app.example/billing?checkout=success',
      cancelUrl: 'https://app.example/billing?checkout=cancelled',
    });
    // Starting a checkout pays nothing. The balance changes when the provider reports the payment.
    expect(hosted.account()).toMatchObject({ topupMicros: 0 });
  });

  it('is refused for an account with no active subscription, which could not spend the balance', async () => {
    const response = await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10' });

    expect(await problemOf(response)).toMatchObject({ status: 402, code: 'SUBSCRIPTION_REQUIRED' });
    expect(checkoutsStarted()).toEqual([]);
  });

  it('needs a session, and a top-up that is on offer', async () => {
    await hosted.subscribe();

    expect((await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10' }, null)).status).toBe(401);
    expect(
      await problemOf(await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-1000' })),
    ).toMatchObject({ status: 400, code: 'INVALID_REQUEST' });
    expect(checkoutsStarted()).toEqual(['subscription_checkout']);
  });
});

describe('starting a checkout', () => {
  it('is limited to five starts in ten minutes for one account, and not for another', async () => {
    const other = await signUp(hosted.deps);
    const start = (as = hosted.user) =>
      hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'starter' }, as);

    for (let count = 0; count < 5; count += 1) expect((await start()).status).toBe(200);
    const sixth = await start();

    expect(await problemOf(sixth)).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(checkoutsStarted()).toHaveLength(5);
    // The limit is one account's. Another account starts its own.
    expect((await start(other)).status).toBe(200);

    // Ten minutes after the first start there is room for one more.
    hosted.clock.advance(10 * MINUTE_MS);
    expect((await start()).status).toBe(200);
  });

  it('counts both kinds of checkout against the one limit', async () => {
    await hosted.subscribe();
    const topUp = () => hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10' });

    // Subscribing was the first start.
    for (let count = 0; count < 4; count += 1) expect((await topUp()).status).toBe(200);

    expect((await topUp()).status).toBe(429);
  });
});

describe('POST /api/billing/portal', () => {
  it('returns the address of the portal for a subscribed account', async () => {
    const { customerId } = await hosted.subscribe();

    const response = await hosted.send('POST', '/api/billing/portal');

    expect(response.status).toBe(200);
    expect((await response.json()) as BillingRedirectResponse).toEqual({
      url: `https://pay.example.test/portal/${customerId}`,
    });
    expect(hosted.payments.calls.at(-1)).toEqual({
      kind: 'portal',
      customerId,
      returnUrl: 'https://app.example/billing',
    });
  });

  it('is refused for an account with no customer record', async () => {
    const response = await hosted.send('POST', '/api/billing/portal');

    expect(await problemOf(response)).toMatchObject({ status: 409, code: 'NO_CUSTOMER_RECORD' });
    expect(hosted.payments.calls).toEqual([]);
  });

  it('opens the portal of the account that asks, and of no other', async () => {
    await hosted.subscribe();
    const other = await signUp(hosted.deps);

    expect((await hosted.send('POST', '/api/billing/portal', undefined, other)).status).toBe(409);
    expect((await hosted.send('POST', '/api/billing/portal', undefined, null)).status).toBe(401);
  });
});

describe('a billing route whose payment provider does not answer', () => {
  it('says that the payment provider is unavailable, keeps no customer and answers the next request again', async () => {
    const down = async (): Promise<never> => {
      throw new Error('connect ECONNREFUSED');
    };
    const working = { ...hosted.payments };
    Object.assign(hosted.payments, { startSubscriptionCheckout: down, startTopupCheckout: down, openPortal: down });

    const subscription = await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'starter' });

    expect(await problemOf(subscription)).toEqual({
      status: 503,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'The payment provider is not available right now. Nothing was charged. Try again in a few minutes.',
    });
    expect(hosted.account()?.customerId ?? null).toBeNull();

    // The same holds for a top-up and for the portal of a subscribed account.
    Object.assign(hosted.payments, working);
    await hosted.subscribe();
    Object.assign(hosted.payments, { startTopupCheckout: down, openPortal: down });
    const topup = await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10' });
    const portal = await hosted.send('POST', '/api/billing/portal');
    expect((await problemOf(topup)).code).toBe('PROVIDER_UNAVAILABLE');
    expect(await problemOf(portal)).toMatchObject({ status: 503, code: 'PROVIDER_UNAVAILABLE' });

    Object.assign(hosted.payments, working);
    expect((await hosted.send('POST', '/api/billing/portal')).status).toBe(200);
  });
});

describe('no billing route', () => {
  it('accepts a balance amount from the request', async () => {
    await hosted.subscribe();
    const before = { account: hosted.account(), ledger: hosted.ledger(), calls: hosted.payments.calls.length };
    // What a request would send to set a balance by itself.
    const amounts = { amountMicros: 5_000_000_000, allowanceMicros: 5_000_000_000, topupMicros: 5_000_000_000 };

    const answers = [
      // A checkout takes the id of an offer and nothing else, so an amount is turned down.
      await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10', amountCents: 1 }),
      await hosted.send('POST', '/api/billing/checkout/topup', { amountCents: 1_000_000 }),
      await hosted.send('POST', '/api/billing/checkout/topup', { topupId: 'topup-10', ...amounts }),
      await hosted.send('POST', '/api/billing/checkout/subscription', { tierId: 'growth', ...amounts }),
      // There is no route that writes the state.
      await hosted.send('POST', '/api/billing', amounts),
      await hosted.send('PUT', '/api/billing', amounts),
      await hosted.send('PATCH', '/api/billing', amounts),
      await hosted.send('POST', '/api/billing/grant', amounts),
      await hosted.send('POST', '/api/billing/adjustment', { ...amounts, reference: 'gift' }),
    ];

    expect(answers.map((answer) => answer.status)).toEqual([400, 400, 400, 400, 404, 404, 404, 404, 404]);
    expect(hosted.payments.calls).toHaveLength(before.calls);

    // The routes that read or redirect ignore whatever a body carries.
    expect((await hosted.send('POST', '/api/billing/portal', amounts)).status).toBe(200);
    expect(await hosted.billingState()).toMatchObject({ allowanceMicros: STARTER, topupMicros: 0 });
    expect(hosted.account()).toEqual(before.account);
    expect(hosted.ledger()).toEqual(before.ledger);
  });
});
