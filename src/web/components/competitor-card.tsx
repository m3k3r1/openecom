// One competitor on the watchlist: its name, its store and page, how many ads
// it runs now, what changed in the last seven days, when it was last
// refreshed, and its state.

import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { CompetitorSummary, TimelineEntry } from '../../shared/types';
import { problemMessage } from '../lib/api';
import { DAY_MS, formatNumber, formatRelative } from '../lib/format';
import { creativesQuery, timelineQuery } from '../lib/queries';
import { CompetitorBadges, isOnFirstLoad, staleSentence } from './competitor-state';
import { CreativeMedia, creativeName } from './creative-card';
import { Skeleton } from './ui/skeleton';

const WEEK_MS = 7 * DAY_MS;
const FIRST_LOAD_POLL_MS = 5000;

export interface WeekChanges {
  started: number;
  stopped: number;
  productChanges: number;
  /** True when the entries given may not hold the whole week, so each count is a least. */
  atLeast: boolean;
}

/**
 * Counts what a refresh found in the seven days before `now`, from the newest
 * page of a timeline. The entries of a first load are left out: they are what
 * was there before, and no change.
 */
export function weekChanges(entries: TimelineEntry[], hasOlderPage: boolean, now: number): WeekChanges {
  const since = now - WEEK_MS;
  const recent = entries.filter((entry) => entry.happenedAt >= since);
  const changes = recent.filter((entry) => !entry.isBaseline);
  return {
    started: changes.filter((entry) => entry.type === 'creative_started').length,
    stopped: changes.filter((entry) => entry.type === 'creative_stopped').length,
    productChanges: changes.filter(
      (entry) => entry.type === 'price_changed' || entry.type === 'availability_changed',
    ).length,
    // The page ends inside the week, so the page after it can hold more of the week.
    atLeast: hasOlderPage && recent.length === entries.length,
  };
}

function Stat({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex min-w-0 flex-col justify-end">
      <dt className="text-xs leading-tight text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl leading-7 font-semibold tabular-nums">
        {value === null ? <Skeleton className="my-1 h-5 w-8" /> : value}
      </dd>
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
  const hasCreatives = competitor.state !== 'needs_page';
  const loading = isOnFirstLoad(competitor);
  // While the first load runs, the card reads again what it has stored so far.
  const live = useQuery({
    ...creativesQuery(competitor.id, 'live'),
    enabled: hasCreatives,
    refetchInterval: loading ? FIRST_LOAD_POLL_MS : false,
  });
  const timeline = useInfiniteQuery({ ...timelineQuery(competitor.id), enabled: hasCreatives });

  // What the card read while the load ran is from before its end, so it reads once more when the load is over.
  const wasLoading = useRef(loading);
  const refetchLive = live.refetch;
  const refetchTimeline = timeline.refetch;
  useEffect(() => {
    if (wasLoading.current && !loading) {
      void refetchLive();
      void refetchTimeline();
    }
    wasLoading.current = loading;
  }, [loading, refetchLive, refetchTimeline]);

  const firstPage = timeline.data?.pages[0];
  const week = firstPage ? weekChanges(firstPage.events, firstPage.nextCursor !== null, now) : null;
  const count = (value: number | undefined) =>
    value === undefined ? null : `${formatNumber(value)}${week?.atLeast ? '+' : ''}`;
  const failed = live.isError || timeline.isError;
  const stale = staleSentence(competitor);
  const thumbs = (live.data?.creatives ?? []).slice(0, 5);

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
            <dl className="grid grid-cols-4 gap-x-4">
              <Stat label="Live ads" value={live.data ? formatNumber(live.data.creatives.length) : null} />
              <Stat label="Started" value={count(week?.started)} />
              <Stat label="Stopped" value={count(week?.stopped)} />
              <Stat label="Product changes" value={count(week?.productChanges)} />
              <p className="col-span-3 col-start-2 mt-1 border-t border-border pt-1 text-xs text-muted-foreground">
                In the last 7 days
              </p>
            </dl>

            {failed ? (
              <p role="alert" className="text-destructive">
                {problemMessage(live.error ?? timeline.error)}
              </p>
            ) : loading && thumbs.length === 0 ? (
              <p className="text-muted-foreground">Its ads are being loaded for the first time.</p>
            ) : thumbs.length > 0 ? (
              <Link
                to="/competitors/$competitorId"
                params={{ competitorId: competitor.id }}
                search={{ view: 'creatives' }}
                aria-label={`Live ads of ${competitor.name}`}
                className="grid grid-cols-5 gap-2 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                {thumbs.map((creative) => (
                  <CreativeMedia
                    key={creative.id}
                    item={creative.media[0]}
                    alt={`Ad image: ${creativeName(creative)}`}
                    className="aspect-square w-full rounded-md border border-border"
                  />
                ))}
              </Link>
            ) : live.data ? (
              <p className="text-muted-foreground">No ad is running now.</p>
            ) : (
              <div className="grid grid-cols-5 gap-2">
                {[0, 1, 2, 3, 4].map((index) => (
                  <Skeleton key={index} className="aspect-square w-full" />
                ))}
              </div>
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
