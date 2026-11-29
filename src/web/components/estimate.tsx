import type { PreviewEstimate } from '../../shared/types';
import { formatInterval, formatNumber } from '../lib/format';
import { Skeleton } from './ui/skeleton';

function Figure({ label, hint, credits }: { label: string; hint: string; credits: number | null }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd data-slot="estimate-figure" className="text-xl leading-7 font-semibold tabular-nums">
        {credits === null ? <Skeleton className="my-1 h-5 w-16" /> : formatNumber(credits)}
      </dd>
      <dd className="text-xs text-muted-foreground">{hint}</dd>
    </div>
  );
}

/**
 * What following a competitor is expected to cost, in credits: one refresh,
 * the first load, and a month of refreshes. With no estimate it shows the
 * three figures as loading.
 */
export function EstimateFigures({ estimate }: { estimate: PreviewEstimate | null }) {
  return (
    <dl
      data-slot="estimate"
      aria-busy={estimate === null}
      className="grid grid-cols-3 divide-x divide-border rounded-lg border border-border"
    >
      <Figure label="Per refresh" hint="credits" credits={estimate?.perRun ?? null} />
      <Figure label="First load" hint="credits, once" credits={estimate?.firstLoad ?? null} />
      <Figure
        label="Per month"
        hint={estimate ? `credits, ${formatInterval(estimate.refreshIntervalHours).toLowerCase()}` : 'credits'}
        credits={estimate?.perMonth ?? null}
      />
    </dl>
  );
}
