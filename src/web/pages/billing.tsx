// The billing page of the hosted version, at /billing: the plan, what is
// left of the usage it includes, and top-ups. It has three regions. The first
// is the plan picker for an account with no subscription, and the plan with
// the way to manage it for a subscribed one. The second is the usage: the
// allowance, the top-up balance and the period end, in dollars. The third
// sells top-ups to an account whose subscription is active.
//
// Paying happens on the payment provider's pages. Each of the three actions
// asks the server for an address and sends the browser there. A checkout
// comes back with `?checkout=success` or `?checkout=cancelled`. The server
// hears of a payment a moment after the browser is back, so a return with
// `success` reads the billing state until the payment shows in it.
//
// A server that sells no subscriptions has no such page: the address shows
// what any unknown address shows.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { centsToMicros } from '../../shared/money';
import type { BillingStateResponse, BillingTierOffer, TopupOffer } from '../../shared/types';
import { QueryErrorState } from '../components/empty-state';
import { NotFoundPage } from '../components/not-found';
import { PageFrame, PageHeader, SectionHeader } from '../components/page-header';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { Spinner } from '../components/ui/spinner';
import { hasCode } from '../lib/api';
import {
  billingProblemMessage,
  billingQuery,
  checkoutConfirmed,
  forgetCheckout,
  openCustomerPortal,
  type PendingCheckout,
  pendingCheckout,
  rememberCheckout,
  startSubscriptionCheckout,
  startTopupCheckout,
} from '../lib/billing';
import { countOf, creditsFor, formatDate, formatDollarRate, formatDollars } from '../lib/format';
import { accountChanged, appStateQuery } from '../lib/queries';

/** How a checkout ended, as the address says it when the payment provider sends the browser back. */
export type CheckoutReturn = 'success' | 'cancelled';

const route = getRouteApi('/app/billing');

// While a payment is being confirmed, the billing state is read this often.
const CONFIRM_POLL_MS = 2000;
// After this long the page stops asking by itself and says that the payment is still on its way.
const CONFIRM_LIMIT_MS = 2 * 60 * 1000;

/** What is on its way to the payment provider: the pages for the plan, or the checkout of one tier or one top-up. */
type Leaving = { kind: 'portal' } | { kind: PendingCheckout['kind']; id: string };

function addressFor(leaving: Leaving): Promise<string> {
  if (leaving.kind === 'portal') return openCustomerPortal();
  return leaving.kind === 'subscription' ? startSubscriptionCheckout(leaving.id) : startTopupCheckout(leaving.id);
}

/** "about 3,188 credits" for an amount at the rate. Null for no amount, and when a credit costs nothing. */
function inCredits(micros: number, rate: number): string | null {
  const credits = creditsFor(micros, rate);
  return credits === null || micros <= 0 ? null : `about ${countOf(credits, 'credit')}`;
}

function StatCard({ label, value, hint, slot }: { label: string; value: ReactNode; hint: ReactNode; slot: string }) {
  return (
    <div data-slot={slot} className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card p-4 shadow-sm">
      <dt className="text-xs tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}

/** What the page says about a checkout the browser just came back from. */
type ReturnNotice =
  | { kind: 'confirming' }
  /** The payment did not show within the limit. The page asks again when told to. */
  | { kind: 'slow' }
  | { kind: 'confirmed'; what: PendingCheckout['kind'] }
  | { kind: 'cancelled' };

function CheckoutNotice({ notice, onCheckAgain }: { notice: ReturnNotice; onCheckAgain: () => void }) {
  if (notice.kind === 'confirming') {
    return (
      <Alert variant="info" data-slot="checkout-return" data-return="confirming">
        <Spinner aria-hidden />
        <AlertTitle>Confirming payment</AlertTitle>
        <AlertDescription>
          This takes a few seconds. The page shows the new balance as soon as the payment is confirmed.
        </AlertDescription>
      </Alert>
    );
  }
  if (notice.kind === 'slow') {
    return (
      <Alert variant="warning" data-slot="checkout-return" data-return="slow">
        <TriangleAlert aria-hidden />
        <AlertTitle>The payment is not confirmed yet</AlertTitle>
        <AlertDescription>
          It can take a few minutes to arrive. You are not charged again while you wait.
        </AlertDescription>
        <div className="col-start-2 mt-2">
          <Button variant="outline" size="sm" onClick={onCheckAgain}>
            Check again
          </Button>
        </div>
      </Alert>
    );
  }
  if (notice.kind === 'confirmed') {
    return (
      <Alert variant="success" data-slot="checkout-return" data-return="confirmed">
        <CircleCheck aria-hidden />
        <AlertTitle>Payment confirmed</AlertTitle>
        <AlertDescription>
          {notice.what === 'topup' ? (
            'The top-up is in your balance.'
          ) : (
            <>
              Your plan is active. <Link to="/">Add a competitor on the watchlist</Link> to start tracking.
            </>
          )}
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert data-slot="checkout-return" data-return="cancelled">
      <Info aria-hidden />
      <AlertTitle>The checkout was cancelled</AlertTitle>
      <AlertDescription>Nothing was charged.</AlertDescription>
    </Alert>
  );
}

function TierCard({
  tier,
  rate,
  busy,
  disabled,
  onSubscribe,
}: {
  tier: BillingTierOffer;
  rate: number;
  busy: boolean;
  disabled: boolean;
  onSubscribe: () => void;
}) {
  const credits = inCredits(tier.includedUsageMicros, rate);
  return (
    <article
      data-slot="billing-tier"
      data-tier={tier.id}
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-sm shadow-sm"
    >
      <div className="flex flex-1 flex-col gap-3 p-5">
        <h3 className="text-base leading-snug font-semibold">{tier.name}</h3>
        <p className="flex items-baseline gap-1.5">
          <span data-slot="tier-price" className="text-2xl font-semibold tabular-nums">
            {formatDollars(centsToMicros(tier.monthlyPriceCents))}
          </span>
          <span className="text-muted-foreground">a month</span>
        </p>
        <p data-slot="tier-usage" className="text-muted-foreground">
          Includes {formatDollars(tier.includedUsageMicros)} of usage each month
          {credits ? `, ${credits}` : ''}.
        </p>
      </div>
      <div className="border-t border-border bg-muted/50 px-5 py-3">
        <Button
          className="w-full"
          pending={busy}
          disabled={disabled}
          aria-label={`Subscribe to ${tier.name}`}
          onClick={onSubscribe}
        >
          Subscribe
        </Button>
      </div>
    </article>
  );
}

function TopupRow({
  topup,
  rate,
  busy,
  disabled,
  blockedReason,
  onBuy,
}: {
  topup: TopupOffer;
  rate: number;
  busy: boolean;
  disabled: boolean;
  blockedReason: string | null;
  onBuy: () => void;
}) {
  const amount = formatDollars(centsToMicros(topup.amountCents));
  const credits = inCredits(centsToMicros(topup.amountCents), rate);
  return (
    <li data-slot="billing-topup" data-topup={topup.id} className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <p className="font-medium tabular-nums">{amount}</p>
        {credits ? <p className="text-xs text-muted-foreground">{credits}</p> : null}
      </div>
      <Button
        variant="outline"
        size="sm"
        pending={busy}
        disabled={disabled}
        blockedReason={blockedReason}
        aria-label={`Buy a ${amount} top-up`}
        onClick={onBuy}
      >
        Buy
      </Button>
    </li>
  );
}

function LoadingBilling() {
  return (
    <div className="space-y-10" aria-hidden>
      <Skeleton className="h-24 rounded-xl" />
      <div className="grid gap-4 sm:grid-cols-3">
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
        <Skeleton className="h-24 rounded-xl" />
      </div>
      <Skeleton className="h-28 rounded-xl" />
    </div>
  );
}

function Regions({
  billing,
  busy,
  onLeave,
}: {
  billing: BillingStateResponse;
  /** The action that is on its way to the payment provider, or null. */
  busy: Leaving | null;
  onLeave: (leaving: Leaving) => void;
}) {
  const { subscriptionState, tiers, topups, rateMicrosPerCredit: rate } = billing;
  const active = subscriptionState === 'active';
  const tier = tiers.find((one) => one.id === billing.tier);
  const balance = billing.allowanceMicros + billing.topupMicros;
  const balanceCredits = inCredits(balance, rate);
  const allowanceCredits = inCredits(billing.allowanceMicros, rate);
  const topupCredits = inCredits(billing.topupMicros, rate);
  const now = Date.now();

  return (
    <>
      {active ? (
        <section className="space-y-3" data-slot="billing-plan">
          <SectionHeader title="Plan" />
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl border border-border bg-card p-5 text-sm shadow-sm">
            <div className="min-w-0 space-y-1">
              <p className="flex flex-wrap items-center gap-2">
                <span data-slot="plan-name" className="text-base leading-snug font-semibold">
                  {tier?.name ?? billing.tier ?? 'Subscription'}
                </span>
                <Badge variant="success">Active</Badge>
              </p>
              {tier ? (
                <p className="text-muted-foreground">
                  {formatDollars(centsToMicros(tier.monthlyPriceCents))} a month, with{' '}
                  {formatDollars(tier.includedUsageMicros)} of usage included.
                </p>
              ) : null}
              <p className="text-xs text-muted-foreground">
                Change or cancel the plan, and see your invoices, on the pages of the payment provider.
              </p>
            </div>
            <Button
              variant="outline"
              pending={busy?.kind === 'portal'}
              disabled={busy !== null}
              onClick={() => onLeave({ kind: 'portal' })}
            >
              Manage subscription
            </Button>
          </div>
        </section>
      ) : (
        <section className="space-y-3" data-slot="billing-plans">
          {subscriptionState === 'none' ? (
            <div className="mb-6 space-y-2 text-sm text-muted-foreground">
              <p>No server or API key needed. Every plan includes scheduled refreshes, creative history, product tracking and digests.</p>
              <Link to="/" className="text-foreground underline underline-offset-4">Explore sample data first</Link>
            </div>
          ) : null}
          <SectionHeader
            title="Plans"
            hint="A plan is billed each month and includes an amount of usage. Usage is what the refreshes, the lookups and the searches of your account cost."
          />
          {subscriptionState === 'ended' ? (
            <Alert variant="warning" data-slot="subscription-ended">
              <TriangleAlert aria-hidden />
              <AlertTitle>Your subscription has ended</AlertTitle>
              <AlertDescription>
                Refreshes are stopped and your history stays readable. Pick a plan to start them again.
              </AlertDescription>
            </Alert>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {tiers.map((offer) => (
              <TierCard
                key={offer.id}
                tier={offer}
                rate={rate}
                busy={busy?.kind === 'subscription' && busy.id === offer.id}
                disabled={busy !== null}
                onSubscribe={() => onLeave({ kind: 'subscription', id: offer.id })}
              />
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3" data-slot="billing-usage">
        <SectionHeader title="Usage" hint="The allowance is spent first, and the top-up balance after it." />
        <dl className="grid gap-4 sm:grid-cols-3">
          <StatCard
            slot="allowance"
            label="Allowance left"
            value={formatDollars(billing.allowanceMicros)}
            hint={
              !active
                ? 'An allowance comes with an active subscription'
                : [tier ? `of ${formatDollars(tier.includedUsageMicros)} this period` : null, allowanceCredits]
                    .filter(Boolean)
                    .join(', ') || 'of this period'
            }
          />
          <StatCard
            slot="topup-balance"
            label="Top-up balance"
            value={formatDollars(billing.topupMicros)}
            hint={topupCredits ? `${topupCredits}, kept when a new period starts` : 'Kept when a new period starts'}
          />
          <StatCard
            slot="period-end"
            label={billing.periodEndAt !== null && billing.periodEndAt < now ? 'Period ended' : 'Period ends'}
            value={billing.periodEndAt === null ? '-' : formatDate(billing.periodEndAt)}
            hint={
              billing.periodEndAt === null
                ? 'No period has been paid yet'
                : active
                  ? 'The allowance is set again when the next period is paid'
                  : 'No new period starts without a subscription'
            }
          />
        </dl>
        <p data-slot="billing-rate" className="text-sm text-muted-foreground">
          One credit costs {formatDollarRate(rate)}.{' '}
          {balanceCredits ? `Your balance of ${formatDollars(balance)} comes to ${balanceCredits}.` : null}
        </p>
      </section>

      {topups.length > 0 ? (
        <section className="space-y-3" data-slot="billing-topups">
          <SectionHeader
            title="Top up"
            hint="A top-up adds its amount to your balance. It is spent after the allowance, and it stays when a new period starts."
          />
          <ul className="max-w-xl divide-y divide-border overflow-hidden rounded-xl border border-border bg-card text-sm shadow-sm">
            {topups.map((offer) => (
              <TopupRow
                key={offer.id}
                topup={offer}
                rate={rate}
                busy={busy?.kind === 'topup' && busy.id === offer.id}
                disabled={busy !== null}
                blockedReason={active ? null : 'A top-up needs an active subscription.'}
                onBuy={() => onLeave({ kind: 'topup', id: offer.id })}
              />
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function Billing() {
  const { checkout } = route.useSearch();
  const navigate = route.useNavigate();
  const queryClient = useQueryClient();

  // What the page noted as the browser left for the payment page. It is read once, as the page opens.
  const [pending] = useState(() => (checkout === 'success' ? pendingCheckout() : null));
  const [notice, setNotice] = useState<ReturnNotice | null>(
    checkout === 'success' ? { kind: 'confirming' } : checkout === 'cancelled' ? { kind: 'cancelled' } : null,
  );
  const [busy, setBusy] = useState<Leaving | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const confirming = notice?.kind === 'confirming';
  const billing = useQuery({ ...billingQuery, refetchInterval: confirming ? CONFIRM_POLL_MS : false });

  // A checkout that was cancelled leaves nothing to wait for.
  useEffect(() => {
    if (checkout === 'cancelled') forgetCheckout();
  }, [checkout]);

  // The payment shows in the billing state: the page says so, drops the mark
  // of the return from its address, and has everything read again, since a
  // new subscription changes what the whole app shows.
  const arrived = confirming && billing.data !== undefined && checkoutConfirmed(pending, billing.data);
  useEffect(() => {
    if (!arrived) return;
    forgetCheckout();
    setNotice({ kind: 'confirmed', what: pending?.kind ?? 'subscription' });
    void accountChanged(queryClient);
    void navigate({ search: {}, replace: true });
  }, [arrived, pending, queryClient, navigate]);

  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setNotice({ kind: 'slow' }), CONFIRM_LIMIT_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  // A browser that comes back from the payment page by its back button shows
  // the page as it was left, with a button still busy.
  useEffect(() => {
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) setBusy(null);
    };
    window.addEventListener('pageshow', restored);
    return () => window.removeEventListener('pageshow', restored);
  }, []);

  /** Asks the server for an address at the payment provider and sends the browser there. */
  async function leave(leaving: Leaving) {
    setBusy(leaving);
    setProblem(null);
    try {
      const address = await addressFor(leaving);
      // Only a checkout comes back to this page with a payment to wait for.
      if (leaving.kind !== 'portal' && billing.data) rememberCheckout(leaving.kind, billing.data);
      // The button stays busy: the browser is on its way out.
      window.location.assign(address);
    } catch (error) {
      setProblem(billingProblemMessage(error));
      setBusy(null);
      // The server knows a subscription state that the page did not show, so the page reads it again.
      if (hasCode(error, 'ALREADY_SUBSCRIBED') || hasCode(error, 'SUBSCRIPTION_REQUIRED')) {
        void accountChanged(queryClient);
      }
    }
  }

  let body: ReactNode;
  if (billing.isPending) {
    body = <LoadingBilling />;
  } else if (!billing.data) {
    body = <QueryErrorState title="The billing page could not be loaded" query={billing} />;
  } else {
    body = <Regions billing={billing.data} busy={busy} onLeave={(leaving) => void leave(leaving)} />;
  }

  return (
    <PageFrame>
      <PageHeader title="Billing" description="Your plan, what is left of the usage it includes, and top-ups." />

      {notice ? <CheckoutNotice notice={notice} onCheckAgain={() => setNotice({ kind: 'confirming' })} /> : null}
      {problem ? (
        <Alert variant="destructive" role="alert" data-slot="billing-problem">
          <CircleAlert aria-hidden />
          <AlertTitle>{problem}</AlertTitle>
        </Alert>
      ) : null}

      <div className="space-y-10 pt-3">{body}</div>
    </PageFrame>
  );
}

export function BillingPage() {
  const appState = useQuery(appStateQuery);

  if (appState.isPending) {
    return (
      <PageFrame>
        <Skeleton className="h-8 w-40" />
        <LoadingBilling />
      </PageFrame>
    );
  }
  // Only a workspace on a server that sells subscriptions has a billing page.
  if (!appState.data?.workspace?.billing) return <NotFoundPage />;
  return <Billing />;
}
