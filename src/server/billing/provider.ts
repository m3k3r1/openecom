// What the hosted version asks of the payment provider: four operations and
// no more. stripe.ts implements them for the running server, and the fake at
// the end of this file implements them for tests.
//
// The provider takes the money and is the record of what was paid. The app
// never takes a payload's word for a payment. It asks `readPayments` and
// grants from the answer.

/** Who a checkout is for. */
export interface CheckoutCustomer {
  workspaceId: string;
  /**
   * The provider's id for the customer of the workspace, when the workspace
   * has one. With null the provider makes a new customer, each time. So a
   * caller starts one checkout at a time for a workspace, and stores the
   * customer of the first before it starts the next.
   */
  customerId: string | null;
  /** The email address of the account. A new customer gets it. */
  email: string;
  /** Where the provider sends the browser after the payment. */
  successUrl: string;
  /** Where the provider sends the browser when the person backs out. */
  cancelUrl: string;
}

export interface SubscriptionCheckout extends CheckoutCustomer {
  /** The provider's id of the recurring price of the tier. */
  priceId: string;
}

export interface TopupCheckout extends CheckoutCustomer {
  /** What the top-up costs, and adds to the balance, in cents. */
  amountCents: number;
}

export interface StartedCheckout {
  /** The address of the provider's payment page, to send the browser to. */
  url: string;
  /** The customer the checkout is for. Store it for the workspace before the browser leaves. */
  customerId: string;
}

/** One invoice the provider reports as paid. */
export interface PaidInvoice {
  id: string;
  /** The subscription the invoice bills. Null for an invoice of no subscription. */
  subscriptionId: string | null;
  /** The recurring price the invoice bills, which names the tier. Null when it bills none. */
  priceId: string | null;
  /** The end of the period the invoice pays for, in milliseconds since 1970. */
  periodEndAt: number;
  /** When it was paid, in milliseconds since 1970. */
  paidAt: number;
}

/** One checkout payment the provider reports as completed and paid. */
export interface CompletedPayment {
  id: string;
  /** What was paid before tax, in cents. */
  amountCents: number;
  /** The workspace the checkout was started for, as the app wrote it on the checkout. */
  workspaceId: string | null;
  /** True for a checkout the app started as a top-up. */
  topup: boolean;
  /** The invoice the payment belongs to. A payment with an invoice pays for a subscription and is no top-up. */
  invoiceId: string | null;
}

export interface CustomerSubscription {
  id: string;
  /** True while the subscription runs. False once it was cancelled, or its payment was given up on. */
  active: boolean;
}

/** What the provider holds about one customer now. */
export interface CustomerPayments {
  /** Every subscription the customer has or had. */
  subscriptions: CustomerSubscription[];
  paidInvoices: PaidInvoice[];
  payments: CompletedPayment[];
}

export interface BillingProvider {
  /** Starts a checkout that subscribes the customer to one tier. */
  startSubscriptionCheckout(input: SubscriptionCheckout): Promise<StartedCheckout>;
  /**
   * Starts a checkout for one payment that tops the balance up. The checkout
   * carries the workspace id and a top-up mark, which `readPayments` gives back.
   */
  startTopupCheckout(input: TopupCheckout): Promise<StartedCheckout>;
  /** Opens the provider's portal, where the customer changes or cancels the plan, and returns its address. */
  openPortal(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** Reads a customer's subscriptions, paid invoices and completed checkout payments. */
  readPayments(customerId: string): Promise<CustomerPayments>;
}

/** One call the fake received. */
export type FakeBillingCall =
  | ({ kind: 'subscription_checkout' } & SubscriptionCheckout)
  | ({ kind: 'topup_checkout' } & TopupCheckout)
  | { kind: 'portal'; customerId: string; returnUrl: string }
  | { kind: 'read'; customerId: string };

/**
 * A payment provider that runs inside the test process. It takes no money
 * and reaches nothing. A test decides what it reports: `payInvoice`,
 * `completePayment` and `endSubscription` change what `readPayments` returns
 * for a customer, and `customer` gives the lists to change in place.
 */
export interface FakeBillingProvider extends BillingProvider {
  /** Every call received, oldest first. */
  readonly calls: FakeBillingCall[];
  /** The customer of the last checkout that was started for a workspace. */
  customerOf(workspaceId: string): string | undefined;
  /** What the fake reports for a customer. Change the lists to change the report. */
  customer(customerId: string): CustomerPayments;
  /**
   * Reports a paid invoice of a subscription, which then runs. Without an id
   * it gets one of its own.
   */
  payInvoice(
    customerId: string,
    invoice: { id?: string; subscriptionId?: string; priceId: string; periodEndAt: number; paidAt?: number },
  ): PaidInvoice;
  /** Reports a completed checkout payment. Left alone, it is a top-up of the customer's own workspace. */
  completePayment(
    customerId: string,
    payment: { id?: string; amountCents: number; workspaceId?: string | null; topup?: boolean; invoiceId?: string },
  ): CompletedPayment;
  /** Reports every subscription of the customer as no longer running. */
  endSubscription(customerId: string): void;
  /**
   * Makes every checkout that is started from now on wait for its answer,
   * and returns the function that lets them all go on. For a test that needs
   * a second request to arrive while the first is still at the provider.
   */
  holdCheckouts(): () => void;
}

export function createFakeBillingProvider(): FakeBillingProvider {
  const calls: FakeBillingCall[] = [];
  const customers = new Map<string, CustomerPayments>();
  const customerIds = new Map<string, string>();
  const workspaceOf = new Map<string, string>();
  let made = 0;

  const next = (prefix: string) => {
    made += 1;
    return `${prefix}_fake_${made}`;
  };

  /**
   * A real provider is a network away, so its answer comes after other work
   * of the server had its turn. The fake answers the same way, or two calls
   * that a test starts together would never overlap.
   */
  const afterATurn = () => new Promise<void>((resolve) => setImmediate(resolve));
  let checkoutsMayAnswer: Promise<void> = Promise.resolve();

  /** The customer a checkout names, or a new one when it names none. */
  function customerFor(input: CheckoutCustomer): string {
    const customerId = input.customerId ?? next('cus');
    customerIds.set(input.workspaceId, customerId);
    workspaceOf.set(customerId, input.workspaceId);
    return customerId;
  }

  const fake: FakeBillingProvider = {
    calls,
    customerOf: (workspaceId) => customerIds.get(workspaceId),
    customer(customerId) {
      let held = customers.get(customerId);
      if (!held) {
        held = { subscriptions: [], paidInvoices: [], payments: [] };
        customers.set(customerId, held);
      }
      return held;
    },

    async startSubscriptionCheckout(input) {
      calls.push({ kind: 'subscription_checkout', ...input });
      await checkoutsMayAnswer;
      await afterATurn();
      return { url: `https://pay.example.test/checkout/${next('cs')}`, customerId: customerFor(input) };
    },
    async startTopupCheckout(input) {
      calls.push({ kind: 'topup_checkout', ...input });
      await checkoutsMayAnswer;
      await afterATurn();
      return { url: `https://pay.example.test/checkout/${next('cs')}`, customerId: customerFor(input) };
    },
    async openPortal(input) {
      calls.push({ kind: 'portal', ...input });
      await afterATurn();
      return { url: `https://pay.example.test/portal/${input.customerId}` };
    },
    async readPayments(customerId) {
      calls.push({ kind: 'read', customerId });
      const reported = structuredClone(fake.customer(customerId));
      await afterATurn();
      return reported;
    },

    payInvoice(customerId, invoice) {
      const held = fake.customer(customerId);
      const subscriptionId = invoice.subscriptionId ?? held.subscriptions.at(-1)?.id ?? next('sub');
      const subscription = held.subscriptions.find((one) => one.id === subscriptionId);
      if (subscription) subscription.active = true;
      else held.subscriptions.push({ id: subscriptionId, active: true });

      const paid: PaidInvoice = {
        id: invoice.id ?? next('in'),
        subscriptionId,
        priceId: invoice.priceId,
        periodEndAt: invoice.periodEndAt,
        paidAt: invoice.paidAt ?? invoice.periodEndAt - 30 * 24 * 60 * 60 * 1000,
      };
      held.paidInvoices.push(paid);
      return paid;
    },
    completePayment(customerId, payment) {
      const completed: CompletedPayment = {
        id: payment.id ?? next('cs'),
        amountCents: payment.amountCents,
        workspaceId: payment.workspaceId === undefined ? (workspaceOf.get(customerId) ?? null) : payment.workspaceId,
        topup: payment.topup ?? true,
        invoiceId: payment.invoiceId ?? null,
      };
      fake.customer(customerId).payments.push(completed);
      return completed;
    },
    endSubscription(customerId) {
      for (const subscription of fake.customer(customerId).subscriptions) subscription.active = false;
    },
    holdCheckouts() {
      let release = () => {};
      checkoutsMayAnswer = new Promise<void>((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
  return fake;
}
