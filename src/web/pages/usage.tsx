// What the workspace spent on the data source and what its competitors are
// expected to cost: the balance, the credits by competitor and day, and each
// competitor's estimate for one refresh and for a month. On a server that
// bills the account for its usage, each number of credits has its dollar
// amount beside it.

import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { dataSourceName } from '../../shared/name';
import type { UsageResponse } from '../../shared/types';
import { CreditDollars } from '../components/credit-dollars';
import { EmptyState, ErrorState } from '../components/empty-state';
import { PageFrame, PageHeader, SectionHeader } from '../components/page-header';
import { buttonVariants } from '../components/ui/button';
import { Skeleton } from '../components/ui/skeleton';
import { Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table';
import { problemMessage } from '../lib/api';
import { useCreditRate } from '../lib/billing';
import { formatInterval, formatNumber, formatUtcDay } from '../lib/format';
import { appStateQuery, usageQuery } from '../lib/queries';

/** One figure in credits. `credits` is null when the number is not known. */
function StatCard({ label, credits, hint }: { label: string; credits: number | null; hint?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-border bg-card p-4 shadow-sm">
      <dt className="text-xs tracking-wide text-muted-foreground uppercase">{label}</dt>
      <dd className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-2xl font-semibold tabular-nums">{credits === null ? '-' : formatNumber(credits)}</span>
        <CreditDollars credits={credits} className="text-sm font-medium" />
      </dd>
      {hint ? <dd className="text-xs text-muted-foreground">{hint}</dd> : null}
    </div>
  );
}

/** A number of credits in a table cell, with its dollar amount beside it where the account is billed. */
function CreditCell({ credits }: { credits: number }) {
  return (
    <TableCell className="text-right font-mono whitespace-nowrap tabular-nums">
      {formatNumber(credits)}
      <CreditDollars credits={credits} className="ml-2 font-sans text-xs" />
    </TableCell>
  );
}

function Figures({ usage }: { usage: UsageResponse }) {
  const names = new Map(usage.competitors.map((competitor) => [competitor.id, competitor.name]));
  const spent = usage.lines.reduce((sum, line) => sum + line.credits, 0);
  const perMonth = usage.competitors.reduce((sum, competitor) => sum + competitor.perMonth, 0);
  // On a server that bills the account, the balance is the account's own and not one at the data source.
  const billed = useCreditRate() !== null;

  return (
    <>
      <dl className="grid gap-4 sm:grid-cols-3" data-slot="usage-figures">
        <StatCard
          label="Balance"
          credits={usage.balance}
          hint={
            usage.balance === null
              ? 'The account could not be read'
              : billed
                ? 'credits your allowance and top-ups pay for'
                : `${dataSourceName} credits left`
          }
        />
        <StatCard label={`Used in ${usage.days} days`} credits={spent} hint="credits, today included" />
        <StatCard label="Expected per month" credits={perMonth} hint="credits, for the whole watchlist" />
      </dl>

      <section className="space-y-3">
        <SectionHeader
          title="Estimate by competitor"
          hint="Worked out from the ads each one runs now and the products they lead to. An ad that stops adds one lookup, which is left out."
        />
        {usage.competitors.length === 0 ? (
          <EmptyState size="sm" title="No competitors yet" description="An estimate shows here for each competitor on the watchlist." />
        ) : (
          <TableCard data-slot="usage-estimates">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Competitor</TableHead>
                  <TableHead className="text-right">Live ads</TableHead>
                  <TableHead className="text-right">Products</TableHead>
                  <TableHead>Schedule</TableHead>
                  <TableHead className="text-right">Per refresh</TableHead>
                  <TableHead className="text-right">Per month</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {usage.competitors.map((competitor) => (
                  <TableRow key={competitor.id}>
                    <TableCell className="min-w-40 font-medium">
                      <Link
                        to="/competitors/$competitorId"
                        params={{ competitorId: competitor.id }}
                        className="underline-offset-4 hover:underline"
                      >
                        {competitor.name}
                      </Link>
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatNumber(competitor.liveCreatives)}</TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatNumber(competitor.products)}</TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {formatInterval(competitor.refreshIntervalHours)}
                    </TableCell>
                    <CreditCell credits={competitor.perRun} />
                    <CreditCell credits={competitor.perMonth} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </section>

      <section className="space-y-3">
        <SectionHeader title="Credits by competitor and day" hint="Days are counted in UTC, the newest first." />
        {usage.lines.length === 0 ? (
          <EmptyState size="sm" title="Nothing used yet" description={`No credits were used in the last ${usage.days} days.`} />
        ) : (
          <TableCard data-slot="usage-lines">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Day</TableHead>
                  <TableHead>Competitor</TableHead>
                  <TableHead className="text-right">Requests</TableHead>
                  <TableHead className="text-right">Credits</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {usage.lines.map((line) => (
                  <TableRow key={`${line.day}-${line.competitorId ?? 'none'}`}>
                    <TableCell className="whitespace-nowrap">{formatUtcDay(line.day)}</TableCell>
                    <TableCell className="min-w-40">
                      {line.competitorId === null ? (
                        <span className="text-muted-foreground">Lookups, and competitors removed since</span>
                      ) : (
                        (names.get(line.competitorId) ?? <span className="text-muted-foreground">Removed competitor</span>)
                      )}
                    </TableCell>
                    <TableCell className="text-right font-mono tabular-nums">{formatNumber(line.requests)}</TableCell>
                    <CreditCell credits={line.credits} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
        )}
      </section>
    </>
  );
}

export function UsagePage() {
  const appState = useQuery(appStateQuery);
  const workspace = appState.data?.workspace ?? null;
  // The sample set uses no credits, so there is nothing to read for it.
  const hasOwnData = workspace !== null && !workspace.readsSampleData;
  const usage = useQuery({ ...usageQuery, enabled: hasOwnData });

  let body: ReactNode;
  if (appState.isPending || (hasOwnData && usage.isPending)) {
    body = (
      <>
        <div className="grid gap-4 sm:grid-cols-3" aria-hidden>
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
        <Skeleton className="h-52 rounded-xl" />
      </>
    );
  } else if (!hasOwnData) {
    body = (
      <EmptyState
        variant="card"
        size="lg"
        title="No usage yet"
        description={
          workspace === null
            ? 'Sample data uses no credits. Sign in to see what your own competitors use.'
            : `Sample data uses no credits. Once you track your own competitors, the ${dataSourceName} credits they use show here.`
        }
        action={
          workspace === null ? (
            <Link to="/sign-in" className={buttonVariants({ variant: 'outline' })}>
              Sign in
            </Link>
          ) : null
        }
      />
    );
  } else if (!usage.data) {
    body = (
      <ErrorState
        title="The usage could not be loaded"
        message={problemMessage(usage.error)}
        onRetry={() => void usage.refetch()}
        isRetrying={usage.isFetching}
      />
    );
  } else {
    body = <Figures usage={usage.data} />;
  }

  return (
    <PageFrame>
      <PageHeader
        title="Usage"
        description={`The ${dataSourceName} credits your watchlist uses, and what it is expected to use.`}
      />
      {body}
    </PageFrame>
  );
}
