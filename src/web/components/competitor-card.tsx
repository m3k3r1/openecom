// One competitor on the watchlist: its name, its store and page, how many ads
// it runs now, what changed in the last seven days, when it was last
// refreshed, and its state. Everything it shows comes with the watchlist
// itself, so a card asks the server for nothing.

import { Link } from '@tanstack/react-router';
import type { CompetitorSummary } from '../../shared/types';
import { formatNumber, formatRelative } from '../lib/format';
import { CompetitorBadges, isOnFirstLoad, staleSentence } from './competitor-state';
import { CreativeMedia, creativeName } from './creative-card';

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex min-w-0 flex-col justify-end">
      <dt className="text-xs leading-tight text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl leading-7 font-semibold tabular-nums">{formatNumber(value)}</dd>
    </div>
  );
}

function storeAndPage(competitor: CompetitorSummary): string {
  const store = competitor.storeDomain ?? 'No store, ads only';
  const page = competitor.page ? (competitor.page.name ?? `Page ${competitor.page.id}`) : 'No page yet';
  return `${store} · ${page}`;
}

function refreshLine(competitor: CompetitorSummary, now: number): string {
  if (competitor.state === 'needs_page') return 'Not refreshed until it has a page';
  if (competitor.lastSuccessAt === null) {
    return competitor.state === 'paused' ? 'Paused before its first refresh' : 'No refresh has finished yet';
  }
  return `Last refresh ${formatRelative(competitor.lastSuccessAt, now)}`;
}

export function CompetitorCard({ competitor, now }: { competitor: CompetitorSummary; now: number }) {
  // While the first load runs, the watchlist is read again and the card shows what is stored so far.
  const loading = isOnFirstLoad(competitor);
  const stale = staleSentence(competitor);
  const { lastWeek, newestCreatives } = competitor;

  return (
    <article
      data-slot="competitor-card"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card text-sm text-card-foreground shadow-sm"
    >
      <div className="flex flex-1 flex-col gap-4 p-5">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="min-w-0 text-base leading-snug font-semibold">
              <Link
                to="/competitors/$competitorId"
                params={{ competitorId: competitor.id }}
                className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {competitor.name}
              </Link>
            </h2>
            <CompetitorBadges competitor={competitor} />
          </div>
          <p className="truncate text-xs text-muted-foreground">{storeAndPage(competitor)}</p>
        </div>

        {competitor.state === 'needs_page' ? (
          <p className="text-muted-foreground">
            No Facebook page was found for this store.{' '}
            <Link
              to="/competitors/$competitorId"
              params={{ competitorId: competitor.id }}
              className="font-medium text-primary underline-offset-4 hover:underline"
            >
              Give its page
            </Link>{' '}
            to start tracking its ads.
          </p>
        ) : (
          <>
            <dl data-slot="competitor-counts" className="grid grid-cols-4 gap-x-4">
              <Stat label="Live ads" value={competitor.liveCreatives} />
              <Stat label="Started" value={lastWeek.started} />
              <Stat label="Stopped" value={lastWeek.stopped} />
              <Stat label="Product changes" value={lastWeek.productChanges} />
              <p className="col-span-3 col-start-2 mt-1 border-t border-border pt-1 text-xs text-muted-foreground">
                In the last 7 days
              </p>
            </dl>

            {newestCreatives.length > 0 ? (
              <Link
                to="/competitors/$competitorId"
                params={{ competitorId: competitor.id }}
                search={{ view: 'creatives' }}
                aria-label={`Live ads of ${competitor.name}`}
                className="grid grid-cols-5 gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {newestCreatives.map((creative) => (
                  <CreativeMedia
                    key={creative.id}
                    item={creative.media ?? undefined}
                    alt={`Ad image: ${creativeName(creative)}`}
                    className="aspect-square w-full rounded-md border border-border"
                  />
                ))}
              </Link>
            ) : (
              <p className="text-muted-foreground">
                {loading ? 'Its ads are being loaded for the first time.' : 'No ad is running now.'}
              </p>
            )}
          </>
        )}

        {stale ? <p className="text-xs text-warning-foreground dark:text-warning">{stale}</p> : null}
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border bg-muted/50 px-5 py-3 text-xs text-muted-foreground">
        <span>{refreshLine(competitor, now)}</span>
        <Link
          to="/competitors/$competitorId"
          params={{ competitorId: competitor.id }}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          {competitor.state === 'needs_page' ? 'Open' : 'Open timeline'}
        </Link>
      </div>
    </article>
  );
}
