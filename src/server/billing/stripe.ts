// The payment provider of the running server: Stripe, through its SDK.
//
// A subscription is a Checkout session in subscription mode on the recurring
// price of a tier. A top-up is a Checkout session in payment mode for one
// amount, which carries the workspace id and a top-up mark in its metadata.
// A plan is changed and cancelled in Stripe's Billing Portal. Nothing here is
// metered: usage is counted by the app's own ledger.
//
// The app makes the customer before the first checkout and keeps its id, so
// every later event about that customer leads back to the workspace.

import type Stripe from 'stripe';
import { productName } from '../../shared/name';
import type {
  BillingProvider,
  CheckoutCustomer,
  CompletedPayment,
  CustomerSubscription,
  PaidInvoice,
} from './provider';

// The ledger is in dollars, so every amount the app charges and reads back is.
const CURRENCY = 'usd';

// The most records one list request returns. Lists come newest first, and
// what is older than these was applied to the ledger long ago.
const LIST_LIMIT = 100;

// The statuses of a subscription that runs. `past_due` is one whose renewal
// failed and is being retried: it runs until Stripe gives up on it.
const RUNNING = new Set(['active', 'trialing', 'past_due']);

/** The id in a field that holds a record's id or, when it was expanded, the record. Null for anything else. */
export function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string') return value.id;
  return null;
}

function milliseconds(seconds: number | null | undefined): number {
  return (seconds ?? 0) * 1000;
}

function paidInvoice(invoice: Stripe.Invoice): PaidInvoice {
  // A change of plan credits the old price on one line and bills the new one
  // on another. The line that bills names the tier.
  const billed = invoice.lines.data
    .filter((line) => line.amount >= 0 && idOf(line.pricing?.price_details?.price) !== null)
    .sort((a, b) => b.period.end - a.period.end)[0];
  return {
    id: invoice.id,
    subscriptionId: idOf(invoice.parent?.subscription_details?.subscription),
    priceId: idOf(billed?.pricing?.price_details?.price),
    // The period of the invoice itself is the one before the one it bills. The line has the period it pays for.
    periodEndAt: milliseconds(billed?.period.end ?? invoice.period_end),
    paidAt: milliseconds(invoice.status_transitions.paid_at),
  };
}

function completedPayment(session: Stripe.Checkout.Session): CompletedPayment {
  return {
    id: session.id,
    // Before tax, so that a tax on the payment buys no usage.
    amountCents: session.amount_subtotal ?? 0,
    workspaceId: session.metadata?.workspaceId ?? null,
    topup: session.metadata?.kind === 'topup',
    invoiceId: idOf(session.invoice),
  };
}

/**
 * Makes the provider on a Stripe SDK client. The server builds the client
 * from its secret key. A test passes a client whose requests go nowhere.
 */
export function createStripeProvider(stripe: Stripe, options: { portalConfigurationId?: string } = {}): BillingProvider {
  /** The customer of a workspace, made on the first checkout. */
  async function customerFor(input: CheckoutCustomer): Promise<string> {
    if (input.customerId !== null) return input.customerId;
    const customer = await stripe.customers.create({
      email: input.email,
      metadata: { workspaceId: input.workspaceId },
    });
    return customer.id;
  }

  /** The address of a session's payment page. A hosted session always has one. */
  function addressOf(session: Stripe.Checkout.Session): string {
    if (!session.url) throw new Error(`The checkout session ${session.id} has no address to send the browser to`);
    return session.url;
  }

  return {
    async startSubscriptionCheckout(input) {
      const customerId = await customerFor(input);
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        adaptive_pricing: { enabled: false },
        branding_settings: { display_name: productName },
        integration_identifier: 'openecom-hosted-qmrxvntp',
        customer: customerId,
        client_reference_id: input.workspaceId,
        line_items: [{ price: input.priceId, quantity: 1 }],
        metadata: { workspaceId: input.workspaceId, kind: 'subscription' },
        subscription_data: { metadata: { workspaceId: input.workspaceId } },
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      });
      return { url: addressOf(session), customerId };
    },

    async startTopupCheckout(input) {
      const customerId = await customerFor(input);
      const mark = { workspaceId: input.workspaceId, kind: 'topup' };
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        branding_settings: { display_name: productName },
        integration_identifier: 'openecom-hosted-qmrxvntp',
        customer: customerId,
        client_reference_id: input.workspaceId,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: CURRENCY,
              unit_amount: input.amountCents,
              product_data: { name: `${productName} usage top-up` },
            },
          },
        ],
        // The amount is charged in dollars and read back in dollars.
        adaptive_pricing: { enabled: false },
        // A payment that belongs to an invoice is read as one for a subscription, so a top-up gets none.
        invoice_creation: { enabled: false },
        metadata: mark,
        payment_intent_data: { metadata: mark },
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      });
      return { url: addressOf(session), customerId };
    },

    async openPortal(input) {
      const portal = await stripe.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: input.returnUrl,
        ...(options.portalConfigurationId && { configuration: options.portalConfigurationId }),
      });
      return { url: portal.url };
    },

    async readPayments(customerId) {
      const [invoices, sessions, subscriptions] = await Promise.all([
        stripe.invoices.list({ customer: customerId, status: 'paid', limit: LIST_LIMIT }),
        stripe.checkout.sessions.list({ customer: customerId, status: 'complete', limit: LIST_LIMIT }),
        stripe.subscriptions.list({ customer: customerId, status: 'all', limit: LIST_LIMIT }),
      ]);
      return {
        subscriptions: subscriptions.data.map(
          (one): CustomerSubscription => ({ id: one.id, active: RUNNING.has(one.status) }),
        ),
        paidInvoices: invoices.data.map(paidInvoice),
        payments: sessions.data
          // A completed session can still wait for its money. One in another
          // currency has an amount that is no amount of dollars.
          .filter((session) => session.payment_status === 'paid' && session.currency === CURRENCY)
          .map(completedPayment),
      };
    },
  };
}
