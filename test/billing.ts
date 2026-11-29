// Set-up for tests of the hosted version with billing: a hosted server on the
// fake Vexqo and the fake payment provider, with short ways to subscribe an
// account, to top it up and to read what the ledger holds. No test here
// reaches a payment provider: every payment is one the fake reports.

import { eq, sql } from 'drizzle-orm';
import Stripe from 'stripe';
import type { CompletedPayment, FakeBillingProvider, PaidInvoice } from '../src/server/billing/provider';
import { balanceEntry, billingAccount } from '../src/server/db/schema';
import type { AppStateResponse, BillingStateResponse, WorkspaceAppState } from '../src/shared/types';
import { FAKE_API_KEY, type FakeVexqo } from './fake-vexqo';
import type { SignedInUser } from './helpers';
import { DAY_MS, startTracker, type TrackerTest } from './tracker';

/** The price of one credit in the tests, in millionths of a dollar. It is the default of the setting. */
export const RATE = 3136;

export const WEBHOOK_SECRET = 'whsec_not_a_real_secret';
export const OPERATOR_EMAIL = 'operator@example.test';

export const MAIL = {
  SMTP_HOST: 'smtp.example.test',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'not a real password',
  MAIL_FROM: 'tracker@example.test',
};

export interface TestPlan {
  tiers: { id: string; name: string; priceId: string; monthlyPriceCents: number; includedUsageMicros: number }[];
  topups: { id: string; amountCents: number }[];
}

/** Two tiers and two top-ups. A test that needs an exact allowance passes a plan of its own. */
export const TEST_PLAN: TestPlan = {
  tiers: [
    {
      id: 'starter',
      name: 'Starter',
      priceId: 'price_fake_starter',
      monthlyPriceCents: 1000,
      includedUsageMicros: 10_000_000,
    },
    {
      id: 'growth',
      name: 'Growth',
      priceId: 'price_fake_growth',
      monthlyPriceCents: 3000,
      includedUsageMicros: 36_000_000,
    },
  ],
  topups: [
    { id: 'topup-10', amountCents: 1000 },
    { id: 'topup-25', amountCents: 2500 },
  ],
};

/** The test plan with a starter tier that includes exactly this much usage. */
export function planWithAllowance(includedUsageMicros: number): TestPlan {
  const [starter, ...rest] = TEST_PLAN.tiers;
  if (!starter) throw new Error('The test plan has no tier');
  return { ...TEST_PLAN, tiers: [{ ...starter, includedUsageMicros }, ...rest] };
}

/** The settings of a hosted server that sells the plan. None of the keys is real. */
export function hostedBilling(plan: TestPlan = TEST_PLAN): Record<string, string> {
  return {
    APP_MODE: 'hosted',
    APP_URL: 'https://app.example',
    VEXQO_API_KEY: FAKE_API_KEY,
    STRIPE_SECRET_KEY: 'sk_test_not_a_real_key',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    BILLING_TIERS: JSON.stringify(plan),
    OPERATOR_EMAIL,
    ...MAIL,
  };
}

/** The `stripe-signature` header the provider would send with this body. */
export function signatureOf(body: string, secret = WEBHOOK_SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({ payload: body, secret });
}

export interface HostedTest extends TrackerTest {
  plan: TestPlan;
  /** The fake payment provider. */
  payments: FakeBillingProvider;
  fake: FakeVexqo;
  /**
   * Posts an event to the webhook route with a valid signature, as the
   * provider would. The record of the event names the customer and carries
   * `object` as the rest of its payload. An event about the customer itself,
   * such as `customer.updated`, carries the customer as its record.
   */
  deliverEvent(customerId: string, type?: string, object?: Record<string, unknown>): Promise<Response>;
  /** Posts a body to the webhook route with the signature given. */
  postWebhook(body: string, signature: string | null): Promise<Response>;
  /**
   * Starts a subscription checkout through the app, lets the fake report its
   * first invoice as paid, and delivers the event. The period ends 30 days
   * from the clock's time unless `periodEndAt` says otherwise.
   */
  subscribe(as?: SignedInUser, options?: { tierId?: string; periodEndAt?: number }): Promise<Subscribed>;
  /** Lets the fake report a completed top-up payment of the user's customer, and delivers the event. */
  topUp(amountCents: number, as?: SignedInUser): Promise<CompletedPayment>;
  /** The billing account of a workspace, or undefined when it has none. */
  account(workspaceId?: string): typeof billingAccount.$inferSelect | undefined;
  /** What a workspace has left: its allowance and its top-up balance together. */
  balance(workspaceId?: string): number;
  /** The ledger rows of a workspace, in the order they were written. */
  ledger(workspaceId?: string): { kind: string; amountMicros: number; reference: string }[];
  billingState(as?: SignedInUser): Promise<BillingStateResponse>;
  workspaceState(as?: SignedInUser): Promise<WorkspaceAppState>;
}

export interface Subscribed {
  customerId: string;
  invoice: PaidInvoice;
}

/**
 * Starts a hosted server that sells `plan`, with one signed-in user who has
 * not subscribed. `wrap` stands between the server and the fake Vexqo, for a
 * test that needs to act while a request is on its way.
 */
export async function startHosted(
  plan: TestPlan = TEST_PLAN,
  wrap?: (fake: FakeVexqo) => typeof fetch,
): Promise<HostedTest> {
  const tracker = await startTracker(hostedBilling(plan), wrap);
  const { db } = tracker.deps;
  const { payments } = tracker.test;
  let events = 0;

  function customerOf(user: SignedInUser): string {
    const customerId = payments.customerOf(user.workspaceId);
    if (!customerId) throw new Error(`The workspace of ${user.email} has started no checkout`);
    return customerId;
  }

  const hosted: HostedTest = Object.assign(tracker, {
    plan,
    payments,

    async postWebhook(body: string, signature: string | null) {
      return tracker.app.request('/api/billing/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(signature === null ? {} : { 'stripe-signature': signature }) },
        body,
      });
    },
    deliverEvent(customerId: string, type = 'invoice.paid', object: Record<string, unknown> = {}) {
      events += 1;
      // `invoice.paid` is about an invoice, and `customer.subscription.deleted` about a subscription.
      const record = type.replace(/^customer\.(?=.+\.)/, '').split('.').slice(0, -1).join('.');
      const body = JSON.stringify({
        id: `evt_test_${events}`,
        object: 'event',
        type,
        data: {
          object:
            record === 'customer'
              ? { object: 'customer', id: customerId, ...object }
              : { object: record, customer: customerId, ...object },
        },
      });
      return hosted.postWebhook(body, signatureOf(body));
    },

    async subscribe(as: SignedInUser = tracker.user, options: { tierId?: string; periodEndAt?: number } = {}) {
      const tier = plan.tiers.find((one) => one.id === (options.tierId ?? plan.tiers[0]?.id));
      if (!tier) throw new Error(`The test plan has no tier ${options.tierId}`);
      const started = await tracker.send('POST', '/api/billing/checkout/subscription', { tierId: tier.id }, as);
      if (started.status !== 200) {
        throw new Error(`Starting the checkout answered ${started.status}: ${await started.text()}`);
      }
      const customerId = customerOf(as);
      const invoice = payments.payInvoice(customerId, {
        priceId: tier.priceId,
        periodEndAt: options.periodEndAt ?? tracker.clock.now() + 30 * DAY_MS,
      });
      const delivered = await hosted.deliverEvent(customerId);
      if (delivered.status !== 200) {
        throw new Error(`The webhook answered ${delivered.status}: ${await delivered.text()}`);
      }
      return { customerId, invoice };
    },
    async topUp(amountCents: number, as: SignedInUser = tracker.user) {
      const customerId = customerOf(as);
      const payment = payments.completePayment(customerId, { amountCents });
      const delivered = await hosted.deliverEvent(customerId, 'checkout.session.completed');
      if (delivered.status !== 200) {
        throw new Error(`The webhook answered ${delivered.status}: ${await delivered.text()}`);
      }
      return payment;
    },

    account(workspaceId = tracker.user.workspaceId) {
      return db.select().from(billingAccount).where(eq(billingAccount.workspaceId, workspaceId)).get();
    },
    balance(workspaceId = tracker.user.workspaceId) {
      const account = hosted.account(workspaceId);
      return (account?.allowanceMicros ?? 0) + (account?.topupMicros ?? 0);
    },
    ledger(workspaceId = tracker.user.workspaceId) {
      return db
        .select({
          kind: balanceEntry.kind,
          amountMicros: balanceEntry.amountMicros,
          reference: balanceEntry.reference,
        })
        .from(balanceEntry)
        .where(eq(balanceEntry.workspaceId, workspaceId))
        .orderBy(sql`rowid`)
        .all();
    },

    async billingState(as: SignedInUser = tracker.user) {
      const response = await tracker.send('GET', '/api/billing', undefined, as);
      if (response.status !== 200) throw new Error(`The billing state answered ${response.status}`);
      return (await response.json()) as BillingStateResponse;
    },
    async workspaceState(as: SignedInUser = tracker.user) {
      const response = await tracker.send('GET', '/api/app-state', undefined, as);
      const { workspace } = (await response.json()) as AppStateResponse;
      if (!workspace) throw new Error('The app state has no workspace for the session');
      return workspace;
    },
  });
  return hosted;
}
