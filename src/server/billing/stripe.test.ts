// The Stripe adapter, checked by what it would send. The SDK client gets a
// request function of the test's own, which records each request and answers
// from a table. Nothing here reaches Stripe: a request the table does not
// know fails the test.

import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { createStripeProvider } from './stripe';

interface SentRequest {
  method: string;
  path: string;
  /** The form fields of a POST, or the query of a GET. */
  fields: Record<string, string>;
}

type Answers = Record<string, unknown>;

/** The adapter on an SDK client that sends nothing, with the requests it would have sent. */
function adapterWith(answers: Answers, options: { portalConfigurationId?: string } = {}) {
  const sent: SentRequest[] = [];
  const request: typeof fetch = async (input, init) => {
    const address = new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    if (address.origin !== 'https://api.stripe.com') throw new Error(`A request left for ${address.origin}`);
    const body = typeof init?.body === 'string' ? init.body : '';
    sent.push({
      method,
      path: address.pathname,
      fields: Object.fromEntries(method === 'GET' ? address.searchParams : new URLSearchParams(body)),
    });
    const answer = answers[`${method} ${address.pathname}`];
    if (answer === undefined) throw new Error(`The test has no answer for ${method} ${address.pathname}`);
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  // Not a real key. The client is built with it and never sends it anywhere.
  const client = new Stripe('sk_test_not_a_real_key', {
    httpClient: Stripe.createFetchHttpClient(request),
    maxNetworkRetries: 0,
    telemetry: false,
  });
  return { provider: createStripeProvider(client, options), sent };
}

function list(data: unknown[]) {
  return { object: 'list', data, has_more: false };
}

const checkout = {
  workspaceId: 'workspace-1',
  customerId: null,
  email: 'mara@example.test',
  successUrl: 'https://app.example/billing?checkout=success',
  cancelUrl: 'https://app.example/billing?checkout=cancelled',
};

const session = { id: 'cs_test_1', object: 'checkout.session', url: 'https://checkout.stripe.test/c/cs_test_1' };

describe('a subscription checkout', () => {
  it('makes a customer for the workspace, then a Checkout session in subscription mode with the workspace id in its metadata', async () => {
    const { provider, sent } = adapterWith({
      'POST /v1/customers': { id: 'cus_new', object: 'customer' },
      'POST /v1/checkout/sessions': session,
    });

    const started = await provider.startSubscriptionCheckout({ ...checkout, priceId: 'price_starter' });

    expect(started).toEqual({ url: 'https://checkout.stripe.test/c/cs_test_1', customerId: 'cus_new' });
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/v1/customers',
        fields: { email: 'mara@example.test', 'metadata[workspaceId]': 'workspace-1' },
      },
      {
        method: 'POST',
        path: '/v1/checkout/sessions',
        fields: {
          mode: 'subscription',
          'adaptive_pricing[enabled]': 'false',
          'branding_settings[display_name]': 'OpenEcom',
          integration_identifier: 'openecom-hosted-qmrxvntp',
          customer: 'cus_new',
          client_reference_id: 'workspace-1',
          'line_items[0][price]': 'price_starter',
          'line_items[0][quantity]': '1',
          'metadata[workspaceId]': 'workspace-1',
          'metadata[kind]': 'subscription',
          'subscription_data[metadata][workspaceId]': 'workspace-1',
          success_url: 'https://app.example/billing?checkout=success',
          cancel_url: 'https://app.example/billing?checkout=cancelled',
        },
      },
    ]);
  });

  it('uses the customer the workspace has, and makes no second one', async () => {
    const { provider, sent } = adapterWith({ 'POST /v1/checkout/sessions': session });

    const started = await provider.startSubscriptionCheckout({
      ...checkout,
      customerId: 'cus_known',
      priceId: 'price_starter',
    });

    expect(started.customerId).toBe('cus_known');
    expect(sent.map((request) => request.path)).toEqual(['/v1/checkout/sessions']);
    expect(sent[0]?.fields.customer).toBe('cus_known');
  });

  it('fails when the provider gives the session no address', async () => {
    const { provider } = adapterWith({ 'POST /v1/checkout/sessions': { ...session, url: null } });

    await expect(
      provider.startSubscriptionCheckout({ ...checkout, customerId: 'cus_known', priceId: 'price_starter' }),
    ).rejects.toThrow(/no address/);
  });
});

describe('a top-up checkout', () => {
  it('makes a Checkout session in payment mode for the amount, with the workspace id and the top-up mark in its metadata', async () => {
    const { provider, sent } = adapterWith({ 'POST /v1/checkout/sessions': session });

    const started = await provider.startTopupCheckout({ ...checkout, customerId: 'cus_known', amountCents: 2500 });

    expect(started).toEqual({ url: 'https://checkout.stripe.test/c/cs_test_1', customerId: 'cus_known' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ method: 'POST', path: '/v1/checkout/sessions' });
    expect(sent[0]?.fields).toEqual({
      mode: 'payment',
      'branding_settings[display_name]': 'OpenEcom',
      integration_identifier: 'openecom-hosted-qmrxvntp',
      customer: 'cus_known',
      client_reference_id: 'workspace-1',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': '2500',
      'line_items[0][price_data][product_data][name]': 'OpenEcom usage top-up',
      // The amount is charged and read back in dollars, whatever the buyer's country.
      'adaptive_pricing[enabled]': 'false',
      // A payment with an invoice never counts as a top-up, so a top-up is given none.
      'invoice_creation[enabled]': 'false',
      'metadata[workspaceId]': 'workspace-1',
      'metadata[kind]': 'topup',
      'payment_intent_data[metadata][workspaceId]': 'workspace-1',
      'payment_intent_data[metadata][kind]': 'topup',
      success_url: 'https://app.example/billing?checkout=success',
      cancel_url: 'https://app.example/billing?checkout=cancelled',
    });
  });
});

describe('the customer portal', () => {
  it('uses the configured portal instead of the account default', async () => {
    const { provider, sent } = adapterWith({
      'POST /v1/billing_portal/sessions': { url: 'https://billing.stripe.test/p/session/bps_1' },
    }, { portalConfigurationId: 'bpc_openecom' });
    await provider.openPortal({ customerId: 'cus_known', returnUrl: 'https://app.example/billing' });
    expect(sent[0]?.fields.configuration).toBe('bpc_openecom');
  });

  it('opens a Billing Portal session for the customer and returns its address', async () => {
    const { provider, sent } = adapterWith({
      'POST /v1/billing_portal/sessions': {
        id: 'bps_1',
        object: 'billing_portal.session',
        url: 'https://billing.stripe.test/p/session/bps_1',
      },
    });

    const portal = await provider.openPortal({ customerId: 'cus_known', returnUrl: 'https://app.example/billing' });

    expect(portal).toEqual({ url: 'https://billing.stripe.test/p/session/bps_1' });
    expect(sent).toEqual([
      {
        method: 'POST',
        path: '/v1/billing_portal/sessions',
        fields: { customer: 'cus_known', return_url: 'https://app.example/billing' },
      },
    ]);
  });
});

describe("a read of a customer's payments", () => {
  const subscriptionLine = (price: string, end: number, amount = 1000) => ({
    object: 'line_item',
    amount,
    period: { start: end - 2_592_000, end },
    pricing: { type: 'price_details', price_details: { price, product: 'prod_1' } },
  });

  const answers: Answers = {
    'GET /v1/invoices': list([
      {
        id: 'in_cycle',
        object: 'invoice',
        status: 'paid',
        // An invoice's own period is the one before the one it bills. The line has the paid period.
        period_end: 1_795_000_000,
        status_transitions: { paid_at: 1_795_000_100 },
        parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_1' } },
        lines: list([subscriptionLine('price_starter', 1_797_592_000)]),
      },
      {
        id: 'in_upgrade',
        object: 'invoice',
        status: 'paid',
        period_end: 1_796_000_000,
        status_transitions: { paid_at: 1_796_000_100 },
        parent: { type: 'subscription_details', subscription_details: { subscription: { id: 'sub_1' } } },
        // A change of plan credits the old price and bills the new one.
        lines: list([
          subscriptionLine('price_starter', 1_797_592_000, -600),
          subscriptionLine('price_growth', 1_797_592_000, 1800),
        ]),
      },
      {
        id: 'in_one_off',
        object: 'invoice',
        status: 'paid',
        period_end: 1_796_500_000,
        status_transitions: { paid_at: null },
        parent: null,
        lines: list([{ object: 'line_item', amount: 500, period: { start: 1, end: 2 }, pricing: null }]),
      },
    ]),
    'GET /v1/checkout/sessions': list([
      {
        id: 'cs_topup',
        object: 'checkout.session',
        mode: 'payment',
        status: 'complete',
        payment_status: 'paid',
        currency: 'usd',
        amount_subtotal: 2500,
        amount_total: 2875,
        invoice: null,
        metadata: { workspaceId: 'workspace-1', kind: 'topup' },
      },
      {
        id: 'cs_subscription',
        object: 'checkout.session',
        mode: 'subscription',
        status: 'complete',
        payment_status: 'paid',
        currency: 'usd',
        amount_subtotal: 1000,
        amount_total: 1000,
        invoice: 'in_cycle',
        metadata: { workspaceId: 'workspace-1', kind: 'subscription' },
      },
      {
        // Completed, with a payment that has not arrived yet.
        id: 'cs_waiting',
        object: 'checkout.session',
        mode: 'payment',
        status: 'complete',
        payment_status: 'unpaid',
        currency: 'usd',
        amount_subtotal: 1000,
        amount_total: 1000,
        invoice: null,
        metadata: { workspaceId: 'workspace-1', kind: 'topup' },
      },
      {
        // Paid in another currency, so its amount is no amount of dollars.
        id: 'cs_other_currency',
        object: 'checkout.session',
        mode: 'payment',
        status: 'complete',
        payment_status: 'paid',
        currency: 'eur',
        amount_subtotal: 1000,
        amount_total: 1000,
        invoice: null,
        metadata: { workspaceId: 'workspace-1', kind: 'topup' },
      },
    ]),
    'GET /v1/subscriptions': list([
      { id: 'sub_old', object: 'subscription', status: 'canceled' },
      { id: 'sub_1', object: 'subscription', status: 'active' },
      { id: 'sub_late', object: 'subscription', status: 'past_due' },
      { id: 'sub_unpaid', object: 'subscription', status: 'unpaid' },
      { id: 'sub_started', object: 'subscription', status: 'incomplete' },
    ]),
  };

  it('asks for the paid invoices, the completed checkouts and every subscription of the customer', async () => {
    const { provider, sent } = adapterWith(answers);

    await provider.readPayments('cus_known');

    expect(sent.map((request) => [request.method, request.path, request.fields])).toEqual([
      ['GET', '/v1/invoices', { customer: 'cus_known', status: 'paid', limit: '100' }],
      ['GET', '/v1/checkout/sessions', { customer: 'cus_known', status: 'complete', limit: '100' }],
      ['GET', '/v1/subscriptions', { customer: 'cus_known', status: 'all', limit: '100' }],
    ]);
  });

  it('reads the subscription, the billed price and the paid period of each invoice', async () => {
    const { provider } = adapterWith(answers);

    const { paidInvoices } = await provider.readPayments('cus_known');

    expect(paidInvoices).toEqual([
      {
        id: 'in_cycle',
        subscriptionId: 'sub_1',
        priceId: 'price_starter',
        periodEndAt: 1_797_592_000_000,
        paidAt: 1_795_000_100_000,
      },
      // The price that is billed names the tier, not the one that is credited.
      {
        id: 'in_upgrade',
        subscriptionId: 'sub_1',
        priceId: 'price_growth',
        periodEndAt: 1_797_592_000_000,
        paidAt: 1_796_000_100_000,
      },
      { id: 'in_one_off', subscriptionId: null, priceId: null, periodEndAt: 1_796_500_000_000, paidAt: 0 },
    ]);
  });

  it('reads the paid checkouts with their top-up mark, their workspace and their invoice, in dollars before tax', async () => {
    const { provider } = adapterWith(answers);

    const { payments } = await provider.readPayments('cus_known');

    expect(payments).toEqual([
      { id: 'cs_topup', amountCents: 2500, workspaceId: 'workspace-1', topup: true, invoiceId: null },
      { id: 'cs_subscription', amountCents: 1000, workspaceId: 'workspace-1', topup: false, invoiceId: 'in_cycle' },
    ]);
  });

  it('counts a subscription as running while it is active or its payment is being retried', async () => {
    const { provider } = adapterWith(answers);

    const { subscriptions } = await provider.readPayments('cus_known');

    expect(subscriptions).toEqual([
      { id: 'sub_old', active: false },
      { id: 'sub_1', active: true },
      { id: 'sub_late', active: true },
      { id: 'sub_unpaid', active: false },
      { id: 'sub_started', active: false },
    ]);
  });
});
