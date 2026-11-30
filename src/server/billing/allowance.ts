// The money of a hosted workspace, kept by the app itself in whole millionths
// of a dollar. A workspace has two balances: what is left of the allowance of
// its paid period, and what is left of the top-ups it bought. A request to
// the data source is paid from the allowance first and from the top-ups after.
//
// Before a request is sent, the most it can cost is held from the balance in
// one write transaction, and the request is refused when the balance does not
// cover that. When the answer is in, the hold is settled to what the request
// did cost, and a request that failed gets its hold back.
//
// Every change of a balance is one row of `balance_entry` with a reference of
// its own, and a row holds what the balance changed by. So the rows of a
// workspace add up to its balance, and nothing is applied twice.
//
// No route and no agent tool writes one.

import { eq } from 'drizzle-orm';
import { dataSourceName } from '../../shared/name';
import { type Database, writeTransaction } from '../db/client';
import { balanceEntry, balanceHold, billingAccount, workspace } from '../db/schema';
import type { Env } from '../env';
import type { SendMail } from '../mail';
import {
  accountAnswered,
  createServerAccountWatch,
  type ServerAccountFailure,
  type ServerAccountWatch,
} from '../scheduler/credit-state';
import { OutOfCreditsError } from '../vexqo/errors';
import type { HostedKeyRules, SpendGuardFactory } from '../vexqo/provider';
import { type QueueTime, systemTime } from '../vexqo/queue';
import type { BillingProvider, CustomerPayments } from './provider';
import { type BillingPlan, parseBillingPlan, topupMicros } from './tiers';

type AccountRow = typeof billingAccount.$inferSelect;

/**
 * What a hosted server that sells subscriptions works with. It is in
 * `AppDeps` as `billing`, and undefined on every other server: a self-hosted
 * install, and a hosted one with no billing settings.
 */
export interface HostedBilling {
  provider: BillingProvider;
  /** The tiers and top-ups on offer. */
  plan: BillingPlan;
  /** What one credit of the data source costs a workspace, in millionths of a dollar. */
  rateMicrosPerCredit: number;
  /** The secret the payment provider signs its events with. */
  webhookSecret: string;
  /** Whether the server's own account at the data source can pay. */
  serverAccount: ServerAccountWatch;
  /** The clock of the ledger rows and of the checkout limit. */
  time: QueueTime;
}

export interface HostedBillingOptions {
  env: Env;
  /** Sends the message to the operator. Without it the message goes to the server's log. */
  sendMail: SendMail | undefined;
  /** Makes the payment provider. It is called only for a server that sells subscriptions. */
  provider: (settings: NonNullable<Env['billing']>) => BillingProvider;
  time?: QueueTime;
}

/** Tells the operator that the server's own account failed. It is called once for an incident. */
function tellOperator(env: Env, sendMail: SendMail | undefined, to: string, failure: ServerAccountFailure): void {
  const refused = failure.kind === 'key_refused';
  const subject = refused
    ? `${dataSourceName} refused the server's API key`
    : `The server's ${dataSourceName} account is out of credits`;
  const needed =
    failure.creditsNeeded === null ? '' : ` The request that was refused could cost ${failure.creditsNeeded} credits.`;
  const text = [
    `${subject}. This is about the key in VEXQO_API_KEY of the server at ${env.APP_URL}.${refused ? '' : needed}`,
    'No scheduled refresh starts for any workspace while this lasts, and every workspace is shown that the data ' +
      'provider is unavailable. What the app has stored stays readable.',
    `The server looks at the account once an hour. Refreshes start again by themselves once ` +
      (refused ? 'the key is accepted.' : 'the balance covers the request that was refused.'),
    'This is the only message about this incident.',
  ].join('\n\n');

  if (!sendMail) {
    console.error(`${subject}. No mail server is set, so the operator at ${to} was not told by mail.`);
    return;
  }
  sendMail({ to, subject, text }).catch((error: unknown) => {
    console.error(`${subject}. The message to the operator at ${to} could not be sent.`, error);
  });
}

/**
 * Builds what a hosted server that sells subscriptions works with, or
 * returns undefined for a server that sells none: one that is not in hosted
 * mode, or has no billing settings. Throws a `BillingPlanError` when the
 * BILLING_TIERS setting is no plan.
 */
export function createHostedBilling(options: HostedBillingOptions): HostedBilling | undefined {
  const { env, sendMail } = options;
  const settings = env.billing;
  if (env.APP_MODE !== 'hosted' || !settings) return undefined;

  return {
    provider: options.provider(settings),
    plan: parseBillingPlan(settings.BILLING_TIERS),
    rateMicrosPerCredit: env.USAGE_RATE_MICROS_PER_CREDIT,
    webhookSecret: settings.STRIPE_WEBHOOK_SECRET,
    serverAccount: createServerAccountWatch((failure) =>
      tellOperator(env, sendMail, settings.OPERATOR_EMAIL, failure),
    ),
    time: options.time ?? systemTime,
  };
}

export function billingAccountOf(db: Database, workspaceId: string): AccountRow | undefined {
  return db.select().from(billingAccount).where(eq(billingAccount.workspaceId, workspaceId)).get();
}

/** The workspace's row, made with nothing in it when the workspace has none yet. */
function accountRow(tx: Database, workspaceId: string): AccountRow {
  tx.insert(billingAccount).values({ workspaceId }).onConflictDoNothing().run();
  const row = billingAccountOf(tx, workspaceId);
  if (!row) throw new Error(`The billing account of workspace ${workspaceId} could not be made`);
  return row;
}

/**
 * Stores the payment provider's customer of a workspace. A checkout calls it
 * before the browser leaves for the payment page, because an event names
 * only the customer, and the workspace is found by it.
 */
export function keepCustomer(db: Database, workspaceId: string, customerId: string): void {
  writeTransaction(db, (tx) => {
    if (accountRow(tx, workspaceId).customerId === customerId) return;
    tx.update(billingAccount).set({ customerId }).where(eq(billingAccount.workspaceId, workspaceId)).run();
  });
}

/** How many whole credits an amount pays for. Null when a credit costs nothing, so no amount says anything. */
function creditsFor(amountMicros: number, rate: number): number | null {
  return rate > 0 ? Math.floor(amountMicros / rate) : null;
}

/**
 * Ends the stopped state of a workspace whose balance just grew, when the
 * balance now covers what the refused request needed.
 */
function balanceGrew(tx: Database, workspaceId: string, balanceMicros: number, rate: number, now: number): void {
  accountAnswered(tx, workspaceId, { balance: creditsFor(balanceMicros, rate) }, now);
}

/** What a hosted account is told when its allowance and its top-ups do not cover a request. */
export const BALANCE_SHORT = 'The allowance and the top-up balance of this account do not cover this request.';

/**
 * The balance of a hosted workspace does not cover the most a request can
 * cost, so the request was not sent and cost nothing. It is the hosted form
 * of an account that is out of credits: `needed` and `balance` are in
 * credits at the server's rate, and the two fields below are the same in
 * millionths of a dollar.
 */
export class BalanceUsedUpError extends OutOfCreditsError {
  readonly neededMicros: number;
  /** The allowance and the top-up balance together. */
  readonly balanceMicros: number;

  constructor(refused: { neededCredits: number; neededMicros: number; balanceMicros: number; rate: number }) {
    const balanceCredits = creditsFor(refused.balanceMicros, refused.rate) ?? 0;
    super({
      detail:
        'The allowance and the top-up balance of the workspace do not cover this request: it ' +
        `can cost up to ${refused.neededCredits} and the balance is ${balanceCredits} credits`,
    });
    this.message = 'The allowance and the top-up balance of the workspace do not cover this request';
    this.neededMicros = refused.neededMicros;
    this.balanceMicros = refused.balanceMicros;
  }
}

/** An amount that is held for a request on its way. */
interface Held {
  workspaceId: string;
  /** Names the hold in the references of its rows. */
  id: string;
  fromAllowance: number;
  fromTopup: number;
  /** The period the allowance part was taken from. */
  periodEndAt: number | null;
}

/**
 * Takes the most a request can cost from the balance of a workspace, the
 * allowance first. Throws a `BalanceUsedUpError`, and takes nothing, when the
 * two balances together do not cover it.
 */
function hold(db: Database, workspaceId: string, maxCredits: number, rate: number, now: number): Held {
  const cost = maxCredits * rate;
  const taken = writeTransaction(db, (tx): Held | { balanceMicros: number } => {
    const account = billingAccountOf(tx, workspaceId);
    const allowance = account?.allowanceMicros ?? 0;
    const topup = account?.topupMicros ?? 0;
    if (!account || allowance + topup < cost) return { balanceMicros: allowance + topup };

    const held: Held = {
      workspaceId,
      id: crypto.randomUUID(),
      fromAllowance: Math.min(allowance, cost),
      fromTopup: cost - Math.min(allowance, cost),
      periodEndAt: account.periodEndAt,
    };
    tx.insert(balanceHold).values(held).run();
    tx.update(billingAccount)
      .set({ allowanceMicros: allowance - held.fromAllowance, topupMicros: topup - held.fromTopup })
      .where(eq(billingAccount.workspaceId, workspaceId))
      .run();
    tx.insert(balanceEntry)
      .values({ workspaceId, kind: 'hold', amountMicros: -cost, reference: `hold:${held.id}`, createdAt: now })
      .run();
    return held;
  });

  if ('balanceMicros' in taken) {
    throw new BalanceUsedUpError({
      neededCredits: maxCredits,
      neededMicros: cost,
      balanceMicros: taken.balanceMicros,
      rate,
    });
  }
  return taken;
}

/**
 * Settles a hold to what the request did cost. What was held and not spent
 * goes back where it came from: to the top-up balance first, since the
 * allowance is the one that is spent first. A request that cost nothing gets
 * all of it back, as a `release`.
 */
function settle(db: Database, held: Held, costMicros: number, now: number): void {
  writeTransaction(db, (tx) => {
    if (!tx.select().from(balanceHold).where(eq(balanceHold.id, held.id)).get()) return;
    const account = billingAccountOf(tx, held.workspaceId);
    if (!account) return;
    const unspent = held.fromAllowance + held.fromTopup - costMicros;

    let toAllowance = 0;
    let toTopup = 0;
    if (unspent >= 0) {
      toTopup = Math.min(unspent, held.fromTopup);
      // An allowance that a new period replaced in the meantime is gone, and
      // what was held from it is not added to the new one.
      toAllowance = account.periodEndAt === held.periodEndAt ? unspent - toTopup : 0;
    } else {
      // The request cost more than was held, which the data source rules out.
      // The rest is taken as far as the balance goes.
      toAllowance = -Math.min(account.allowanceMicros, -unspent);
      toTopup = -Math.min(account.topupMicros, -unspent + toAllowance);
    }

    tx.update(billingAccount)
      .set({ allowanceMicros: account.allowanceMicros + toAllowance, topupMicros: account.topupMicros + toTopup })
      .where(eq(billingAccount.workspaceId, held.workspaceId))
      .run();
    const released = costMicros === 0;
    tx.insert(balanceEntry)
      .values({
        workspaceId: held.workspaceId,
        kind: released ? 'release' : 'settle',
        amountMicros: toAllowance + toTopup,
        reference: `${released ? 'release' : 'settle'}:${held.id}`,
        createdAt: now,
      })
      .run();
    tx.delete(balanceHold).where(eq(balanceHold.id, held.id)).run();
  });
}

/** Run once at startup, before accepting requests or starting the scheduler. */
export function recoverBalanceHolds(db: Database, now: number): number {
  return writeTransaction(db, (tx) => {
    const pending = tx.select().from(balanceHold).all();
    // A lost response cannot establish a customer charge. The operator pays
    // any provider cost; the customer's unused top-ups retain their source.
    for (const held of pending) settle(tx, held, 0, now);
    return pending.length;
  });
}

/**
 * The guard that makes every request of a hosted workspace pay from the
 * workspace's balance, whoever caused it: a user, the schedule or an agent
 * token. Pass it to `createVexqoProvider` as one of its `guards`. With no
 * `billing`, which is every server that sells no subscriptions, it does nothing.
 */
export function balanceGuard({
  db,
  billing,
}: {
  db: Database;
  billing: HostedBilling | undefined;
}): SpendGuardFactory {
  return ({ workspaceId }) => {
    if (!billing) return undefined;
    const { rateMicrosPerCredit: rate, time } = billing;

    return (_request, maxCredits) => {
      // A request that can cost nothing, such as an account read, changes no balance.
      if (maxCredits * rate === 0) return { settle() {} };
      const held = hold(db, workspaceId, maxCredits, rate, time.now());
      let settled = false;
      return {
        settle(creditsUsed) {
          if (settled) return;
          settled = true;
          settle(db, held, creditsUsed * rate, time.now());
        },
      };
    };
  };
}

/**
 * What stands between a hosted workspace and the server's key. Pass it to
 * `createVexqoProvider` as `hosted`. Undefined with no `billing`.
 */
export function hostedKeyRules({
  db,
  billing,
}: {
  db: Database;
  billing: HostedBilling | undefined;
}): HostedKeyRules | undefined {
  if (!billing) return undefined;
  return {
    subscribed: (workspaceId) => billingAccountOf(db, workspaceId)?.subscriptionState === 'active',
    balanceCredits(workspaceId) {
      const account = billingAccountOf(db, workspaceId);
      return creditsFor((account?.allowanceMicros ?? 0) + (account?.topupMicros ?? 0), billing.rateMicrosPerCredit);
    },
    serverAccount: billing.serverAccount,
  };
}

/** Whether the ledger has a row with this reference, which is whether its change was made already. */
function applied(tx: Database, reference: string): boolean {
  const row = tx.select({ id: balanceEntry.id }).from(balanceEntry).where(eq(balanceEntry.reference, reference)).get();
  return row !== undefined;
}

/**
 * Brings the billing account of a workspace in line with what the payment
 * provider reports for its customer. Call it in a write transaction, with a
 * report that was just read.
 *
 * - The invoice that counts is the paid invoice of a running subscription
 *   whose period ends last. It sets the tier and the period end, and the
 *   first invoice of a new period replaces the old allowance. Within a
 *   period, an upgrade grants only the increase above its highest allowance
 *   so far. Spent usage and the top-up balance stay. An invoice of an earlier
 *   period changes nothing.
 * - A completed payment adds its amount to the top-up balance when it is a
 *   top-up of this workspace: it carries the top-up mark and the id of the
 *   workspace, and it belongs to no invoice.
 * - The subscription is active while there is such an invoice, and ended
 *   once the subscription it bills no longer runs.
 *
 * Each invoice and each payment is applied once, by its reference, so a
 * report that is read twice, or late, changes nothing the second time.
 */
export function applyPayments(
  tx: Database,
  billing: Pick<HostedBilling, 'plan' | 'rateMicrosPerCredit'>,
  workspaceId: string,
  payments: CustomerPayments,
  now: number,
): void {
  const account = accountRow(tx, workspaceId);
  let { allowanceMicros, topupMicros: topup, periodEndAt, tier, subscriptionId } = account;
  // Older installations did not store this total. Their last tier is the
  // conservative baseline when the first invoice arrives after migration.
  let periodGrantedMicros = account.periodGrantedMicros ??
    billing.plan.tiers.find((one) => one.id === tier)?.includedUsageMicros ?? allowanceMicros;
  let grew = false;

  const record = (kind: 'grant' | 'topup', amountMicros: number, reference: string) =>
    tx.insert(balanceEntry).values({ workspaceId, kind, amountMicros, reference, createdAt: now }).run();

  const running = new Set(payments.subscriptions.filter((one) => one.active).map((one) => one.id));
  const invoices = payments.paidInvoices
    .flatMap((invoice) => {
      if (invoice.subscriptionId === null || !running.has(invoice.subscriptionId)) return [];
      const billed = billing.plan.tiers.find((one) => one.priceId === invoice.priceId);
      if (!billed) {
        // A tier that left the plan while a subscription is still on its price. The operator has to see this.
        console.warn(
          `The paid invoice ${invoice.id} bills the price ${invoice.priceId}, which is no tier in BILLING_TIERS. ` +
            'It grants no allowance.',
        );
        return [];
      }
      return [{ invoice, billed, subscriptionId: invoice.subscriptionId }];
    })
    // A change of plan in the middle of a period bills the same period again, later.
    .sort((a, b) => b.invoice.periodEndAt - a.invoice.periodEndAt || b.invoice.paidAt - a.invoice.paidAt);
  const current = invoices[0];

  if (current) {
    const reference = `invoice:${current.invoice.id}`;
    if (!applied(tx, reference)) {
      const samePeriod = subscriptionId === current.subscriptionId && periodEndAt === current.invoice.periodEndAt;
      const entitlement = Math.max(...invoices
        .filter((one) => one.subscriptionId === current.subscriptionId && one.invoice.periodEndAt === current.invoice.periodEndAt)
        .map((one) => one.billed.includedUsageMicros));
      const change = samePeriod ? Math.max(0, entitlement - periodGrantedMicros) : entitlement - allowanceMicros;
      record('grant', change, reference);
      allowanceMicros += change;
      periodGrantedMicros = samePeriod ? Math.max(periodGrantedMicros, entitlement) : entitlement;
      grew = change > 0;
    }
    tier = current.billed.id;
    periodEndAt = current.invoice.periodEndAt;
    subscriptionId = current.subscriptionId;
  }

  for (const payment of payments.payments) {
    const isTopup = payment.topup && payment.invoiceId === null && payment.workspaceId === workspaceId;
    if (!isTopup || !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0) continue;
    const reference = `topup:${payment.id}`;
    if (applied(tx, reference)) continue;

    const amount = topupMicros(payment.amountCents);
    record('topup', amount, reference);
    topup += amount;
    grew = true;
  }

  tx.update(billingAccount)
    .set({
      allowanceMicros,
      periodGrantedMicros,
      topupMicros: topup,
      periodEndAt,
      tier,
      subscriptionId,
      // A workspace that never had a paid invoice of a tier never had a subscription.
      subscriptionState: current ? 'active' : tier === null ? 'none' : 'ended',
    })
    .where(eq(billingAccount.workspaceId, workspaceId))
    .run();

  if (grew) balanceGrew(tx, workspaceId, allowanceMicros + topup, billing.rateMicrosPerCredit, now);
}

/** How an adjustment ended. The balances are the ones after it. */
export type Adjustment =
  | { outcome: 'applied' | 'already_applied'; allowanceMicros: number; topupMicros: number }
  | { outcome: 'no_workspace' }
  | { outcome: 'below_zero'; balanceMicros: number };

/**
 * Posts one adjustment to the balance of a workspace: a refund that takes
 * balance away, or a credit that adds some. scripts/adjust-balance.ts is the
 * only caller, and no route reaches this.
 *
 * A positive amount goes to the top-up balance, which a new period keeps. A
 * negative amount is taken from the top-up balance first and from the
 * allowance after it, and is refused when the two together do not cover it.
 * An adjustment whose reference was posted before changes nothing.
 */
export function adjustBalance(
  db: Database,
  workspaceId: string,
  amountMicros: number,
  reference: string,
  rateMicrosPerCredit: number,
  now: number,
): Adjustment {
  return writeTransaction(db, (tx): Adjustment => {
    if (!tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, workspaceId)).get()) {
      return { outcome: 'no_workspace' };
    }
    const account = accountRow(tx, workspaceId);
    const { allowanceMicros, topupMicros: topup } = account;
    const key = `adjustment:${reference}`;
    if (applied(tx, key)) return { outcome: 'already_applied', allowanceMicros, topupMicros: topup };
    if (allowanceMicros + topup + amountMicros < 0) {
      return { outcome: 'below_zero', balanceMicros: allowanceMicros + topup };
    }

    const fromAllowance = Math.max(0, -amountMicros - topup);
    const after = { allowanceMicros: allowanceMicros - fromAllowance, topupMicros: topup + amountMicros + fromAllowance };
    tx.update(billingAccount).set(after).where(eq(billingAccount.workspaceId, workspaceId)).run();
    tx.insert(balanceEntry)
      .values({ workspaceId, kind: 'adjustment', amountMicros, reference: key, createdAt: now })
      .run();
    if (amountMicros > 0) {
      balanceGrew(tx, workspaceId, after.allowanceMicros + after.topupMicros, rateMicrosPerCredit, now);
    }
    return { outcome: 'applied', ...after };
  });
}
