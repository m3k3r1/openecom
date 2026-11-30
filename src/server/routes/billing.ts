// The billing routes of the hosted version, under /api/billing. `createApp`
// mounts them only for a server that sells subscriptions, so everywhere else
// each of these addresses answers 404.
//
// Every route but the webhook needs a session and works on the workspace of
// that session only. None of them takes an amount: a checkout names a tier or
// a top-up by its id, and the amount is the one in the server's settings. A
// balance changes when the payment provider reports a payment, never because
// a request said so.

import { eq } from 'drizzle-orm';
import { type Context, Hono } from 'hono';
import type { BillingRedirectResponse, BillingStateResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentSession, currentWorkspaceId, requireSession } from '../auth/workspace';
import { billingAccountOf, type HostedBilling, keepCustomer } from '../billing/allowance';
import type { CheckoutCustomer, StartedCheckout } from '../billing/provider';
import { readWebhookEvent, syncCustomer } from '../billing/webhooks';
import { user } from '../db/auth-schema';
import { answerProblems, RequestProblem, statusOf } from './problems';

// How many checkouts one workspace may start in the window. Each start makes
// a session at the payment provider, and a person needs only a few.
const CHECKOUT_STARTS = 5;
const CHECKOUT_WINDOW_MS = 10 * 60 * 1000;

/**
 * Reads the one field a checkout request takes: the id of what is bought. A
 * body with any other field is turned down, so a request that carries an
 * amount is refused and not quietly read without it.
 */
async function idFrom(c: Context<AppEnv>, field: 'tierId' | 'topupId'): Promise<string> {
  const body: unknown = await c.req.json().catch(() => undefined);
  const fields = typeof body === 'object' && body !== null && !Array.isArray(body) ? Object.entries(body) : [];
  const [name, value] = fields[0] ?? [];
  if (fields.length !== 1 || name !== field || typeof value !== 'string' || value === '') {
    throw new RequestProblem({
      code: 'INVALID_REQUEST',
      message: `The request takes ${field}, as text, and no other field.`,
    });
  }
  return value;
}

/** Counts the checkouts each workspace started in the last window. */
function checkoutLimit() {
  const starts = new Map<string, number[]>();
  /** Notes a start at `now` and returns null, or returns the seconds to wait when the window is full. */
  return (workspaceId: string, now: number): number | null => {
    const recent = (starts.get(workspaceId) ?? []).filter((at) => at > now - CHECKOUT_WINDOW_MS);
    starts.set(workspaceId, recent);
    const oldest = recent[0];
    if (oldest !== undefined && recent.length >= CHECKOUT_STARTS) {
      return Math.max(1, Math.ceil((oldest + CHECKOUT_WINDOW_MS - now) / 1000));
    }
    recent.push(now);
    return null;
  };
}

/** Runs the calls made under one key one after the other, in the order they were made. */
function oneAtATime() {
  const last = new Map<string, Promise<unknown>>();
  return <Result>(key: string, run: () => Promise<Result>): Promise<Result> => {
    const before = last.get(key) ?? Promise.resolve();
    // A call that failed does not hold up the next one.
    const mine = before.then(run, run);
    last.set(key, mine);
    const forget = () => {
      if (last.get(key) === mine) last.delete(key);
    };
    mine.then(forget, forget);
    return mine;
  };
}

/**
 * Waits for an answer of the payment provider. When none comes, the account
 * did nothing wrong and paid nothing, so the request is answered with that
 * and the failure goes to the server's log for the operator.
 */
async function asked<Answer>(call: Promise<Answer>): Promise<Answer> {
  try {
    return await call;
  } catch (error) {
    console.error('The payment provider did not answer a request of a billing route.', error);
    throw new RequestProblem({
      code: 'PROVIDER_UNAVAILABLE',
      message: 'The payment provider is not available right now. Nothing was charged. Try again in a few minutes.',
    });
  }
}

export function billingRoutes({ db, env }: Pick<AppDeps, 'db' | 'env'>, billing: HostedBilling) {
  const routes = new Hono<AppEnv>();
  const { provider, plan, time } = billing;
  const limited = checkoutLimit();
  // The first checkout of a workspace makes its customer at the payment
  // provider. Two that ran side by side would make two, and the payment on one
  // of them would belong to a customer the workspace does not have.
  const inTurn = oneAtATime();
  // A sync reads the provider and then writes what it read. Two syncs of one
  // customer side by side could write the older report last and undo the newer.
  const syncInTurn = oneAtATime();

  routes.onError(answerProblems());

  // The payment provider posts its events here. It has no session: the
  // signature is what lets a request in.
  routes.post('/webhook', async (c) => {
    const event = readWebhookEvent(await c.req.text(), c.req.header('stripe-signature'), billing.webhookSecret);
    if (!event) {
      return c.json({ code: 'INVALID_REQUEST', message: 'The signature of the event is not valid.' }, 400);
    }
    // A failure in here answers 500, and the provider sends the event again later.
    const { customerId } = event;
    if (customerId !== null) await syncInTurn(customerId, () => syncCustomer({ db, billing }, customerId));
    return c.json({ received: true });
  });

  routes.use('*', requireSession);

  /** Who a checkout of the session's workspace is for, with the addresses the payment page returns to. */
  function customerOf(c: Context<AppEnv>): CheckoutCustomer {
    const workspaceId = currentWorkspaceId(c);
    const userId = currentSession(c)?.userId ?? '';
    const account = db.select({ email: user.email }).from(user).where(eq(user.id, userId)).get();
    if (!account) throw new Error(`The user of a session has no account: ${userId}`);
    return {
      workspaceId,
      customerId: billingAccountOf(db, workspaceId)?.customerId ?? null,
      email: account.email,
      // Built from the server's own address, so a request cannot send the browser elsewhere.
      successUrl: new URL('/billing?checkout=success', env.APP_URL).href,
      cancelUrl: new URL('/billing?checkout=cancelled', env.APP_URL).href,
    };
  }

  /**
   * Starts a checkout of the session's workspace and answers with the address
   * of the payment page. `start` asks the payment provider, with the customer
   * as the workspace has it when its turn comes.
   */
  async function startCheckout(
    c: Context<AppEnv>,
    workspaceId: string,
    start: (customer: CheckoutCustomer) => Promise<StartedCheckout>,
  ) {
    const wait = limited(workspaceId, time.now());
    if (wait !== null) return tooMany(wait);

    const url = await inTurn(workspaceId, async () => {
      const started = await asked(start(customerOf(c)));
      keepCustomer(db, workspaceId, started.customerId);
      return started.url;
    });
    return c.json({ url } satisfies BillingRedirectResponse);
  }

  routes.get('/', (c) => {
    const account = billingAccountOf(db, currentWorkspaceId(c));
    return c.json({
      subscriptionState: account?.subscriptionState ?? 'none',
      tier: account?.tier ?? null,
      periodEndAt: account?.periodEndAt ?? null,
      allowanceMicros: account?.allowanceMicros ?? 0,
      topupMicros: account?.topupMicros ?? 0,
      rateMicrosPerCredit: billing.rateMicrosPerCredit,
      hasCustomer: (account?.customerId ?? null) !== null,
      tiers: plan.tiers.map(({ id, name, monthlyPriceCents, includedUsageMicros }) => ({
        id,
        name,
        monthlyPriceCents,
        includedUsageMicros,
      })),
      topups: plan.topups,
    } satisfies BillingStateResponse);
  });

  routes.post('/checkout/subscription', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const tierId = await idFrom(c, 'tierId');
    const tier = plan.tiers.find((one) => one.id === tierId);
    if (!tier) throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'tierId is no tier on offer.' });
    // A second subscription would bill the account twice. A plan is changed in the portal.
    if (billingAccountOf(db, workspaceId)?.subscriptionState === 'active') {
      throw new RequestProblem({
        code: 'ALREADY_SUBSCRIBED',
        message: 'This account has a subscription already. Change the plan in the customer portal.',
      });
    }
    return startCheckout(c, workspaceId, (customer) =>
      provider.startSubscriptionCheckout({ ...customer, priceId: tier.priceId }),
    );
  });

  routes.post('/checkout/topup', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const topupId = await idFrom(c, 'topupId');
    const topup = plan.topups.find((one) => one.id === topupId);
    if (!topup) throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'topupId is no top-up on offer.' });
    // Only a subscribed workspace can spend a balance, so no other is sold one.
    if (billingAccountOf(db, workspaceId)?.subscriptionState !== 'active') {
      throw new RequestProblem({ code: 'SUBSCRIPTION_REQUIRED', message: 'A top-up needs an active subscription.' });
    }
    return startCheckout(c, workspaceId, (customer) =>
      provider.startTopupCheckout({ ...customer, amountCents: topup.amountCents }),
    );
  });

  // The provider's own pages for changing the plan, cancelling it and seeing invoices.
  routes.post('/portal', async (c) => {
    const customerId = billingAccountOf(db, currentWorkspaceId(c))?.customerId ?? null;
    if (customerId === null) {
      throw new RequestProblem({
        code: 'NO_CUSTOMER_RECORD',
        message: 'This account has not started a subscription yet, so there is nothing to manage.',
      });
    }
    const portal = await asked(provider.openPortal({ customerId, returnUrl: new URL('/billing', env.APP_URL).href }));
    return c.json({ url: portal.url } satisfies BillingRedirectResponse);
  });

  return routes;
}

function tooMany(waitSeconds: number): Response {
  return Response.json(
    { code: 'RATE_LIMITED', message: 'Too many checkouts were started. Wait a few minutes and try again.' },
    { status: statusOf('RATE_LIMITED'), headers: { 'Retry-After': String(waitSeconds) } },
  );
}
