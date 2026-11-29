// What an event from the payment provider may do. Anyone can post to the
// webhook route, so an event is taken only with a valid signature, and even
// then it is trusted for one thing: the customer it names. The app then asks
// the provider what that customer has paid, and grants from the answer. A
// payload that claims a payment the provider does not report grants nothing.

import { eq } from 'drizzle-orm';
import Stripe from 'stripe';
import { type Database, writeTransaction } from '../db/client';
import { billingAccount } from '../db/schema';
import { applyPayments, type HostedBilling } from './allowance';

/** A verified event, as far as the app reads it. */
export interface WebhookEvent {
  /** The provider's id of the customer the event is about. Null for an event about no customer. */
  customerId: string | null;
}

/** The id in a field that holds a record's id or the record itself. */
function idOf(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'object' && value !== null && 'id' in value && typeof value.id === 'string') return value.id;
  return null;
}

/**
 * Checks the signature of a webhook request against its raw body, and
 * returns the event. Null for a body that was not signed with `secret`, was
 * changed after it was signed, or was signed more than five minutes ago.
 * Pass the body exactly as it arrived: a body that was parsed and written
 * again no longer matches its signature.
 */
export function readWebhookEvent(rawBody: string, signature: string | undefined, secret: string): WebhookEvent | null {
  let subject: unknown;
  try {
    // The check runs on this machine. It asks the provider nothing.
    subject = Stripe.webhooks.constructEvent(rawBody, signature ?? '', secret).data.object;
  } catch {
    return null;
  }
  if (typeof subject !== 'object' || subject === null) return { customerId: null };
  // An event about a customer carries the customer itself. Every other one names it.
  const isCustomer = 'object' in subject && subject.object === 'customer';
  return { customerId: isCustomer ? idOf(subject) : 'customer' in subject ? idOf(subject.customer) : null };
}

/**
 * Reads what a customer has paid from the payment provider and brings the
 * billing account of its workspace in line with it. A customer that no
 * workspace has is left alone, with no request to the provider.
 *
 * It is safe to run at any time and any number of times: what it grants, it
 * grants once. It rejects when the provider cannot be read, and then changed
 * nothing.
 */
export async function syncCustomer(
  { db, billing }: { db: Database; billing: HostedBilling },
  customerId: string,
): Promise<void> {
  const account = db
    .select({ workspaceId: billingAccount.workspaceId })
    .from(billingAccount)
    .where(eq(billingAccount.customerId, customerId))
    .get();
  if (!account) return;

  const payments = await billing.provider.readPayments(customerId);
  writeTransaction(db, (tx) => applyPayments(tx, billing, account.workspaceId, payments, billing.time.now()));
}
