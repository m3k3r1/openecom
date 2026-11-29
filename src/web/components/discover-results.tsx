// What a keyword search found, as one card: a line that says how much it
// holds, then one block for each advertiser with its ads, the longest-running
// first, and the way to load more.
//
// The words and the images of an ad come from a third party. The words are
// shown as plain text. An image is the data source's own address, which stops
// working after some days, so one that does not load is left out, and it is
// asked for with no referrer.

import { Link } from '@tanstack/react-router';
import { Check, ImageOff, Plus } from 'lucide-react';
import { useState } from 'react';
import type { DiscoverCreative, DiscoverGroup } from '../../shared/types';
import { cn } from '../lib/cn';
import { useCreditRate } from '../lib/billing';
import { countryName } from '../lib/countries';
import { type DiscoverResults, SEARCH_CREDITS, type SearchProblem } from '../lib/discover';
import { countOf, formatCreditCost, formatCredits, formatDate, formatNumber, formatSpan, safeHref } from '../lib/format';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button, buttonVariants } from './ui/button';
import { TableCard } from './ui/table';

/** The image of an ad from a search. Nothing but a plain block shows when it has none or it does not load. */
export function DiscoverImage({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  const address = safeHref(src);
  if (!address || failed) {
    return (
      <div
        role="img"
        aria-label={failed ? 'Image could not be shown' : 'No image'}
        className={cn('flex items-center justify-center bg-foreground/5 text-muted-foreground', className)}
      >
        <ImageOff className="size-5" aria-hidden />
      </div>
    );
  }
  return (
    <img
      src={address}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={cn('bg-foreground/5 object-cover', className)}
    />
  );
}

/** How long an ad has run, such as "Running 124 days". */
export function runLength(creative: Pick<DiscoverCreative, 'startedAt'>, now: number): string {
  return creative.startedAt === null ? 'Start date not known' : `Running ${formatSpan(creative.startedAt, now)}`;
}

function CreativeLine({ creative, brandName, now }: { creative: DiscoverCreative; brandName: string; now: number }) {
  const title = creative.title?.trim() || null;
  const text = creative.text?.trim() || null;
  const first = title ?? text ?? 'Ad with no text';
  return (
    <li data-slot="discover-creative" data-library-id={creative.libraryId} className="flex min-w-0 gap-3">
      <DiscoverImage
        src={creative.imageUrl}
        alt={`Ad image of ${brandName}`}
        className="size-16 shrink-0 rounded-md border border-border"
      />
      <div className="min-w-0 space-y-0.5">
        <p data-slot="creative-title" className={cn('text-sm font-medium', title ? 'truncate' : 'line-clamp-2')}>
          {first}
        </p>
        {title && text ? <p className="line-clamp-1 text-xs text-muted-foreground">{text}</p> : null}
        <p className="text-xs text-muted-foreground">
          <span data-slot="creative-run" className="font-medium text-foreground/80 tabular-nums">
            {runLength(creative, now)}
          </span>
          {creative.startedAt === null ? null : <> · since {formatDate(creative.startedAt)}</>}
        </p>
      </div>
    </li>
  );
}

function BrandGroup({
  group,
  total,
  competitorId,
  blocked,
  now,
  onAdd,
}: {
  group: DiscoverGroup;
  /** How many ads the whole list holds, which the group's own count is read against. */
  total: number;
  /** The competitor that follows this page already, or null. */
  competitorId: string | null;
  blocked: string | null;
  now: number;
  onAdd: (pageId: string) => void;
}) {
  const name = group.page.name ?? `Page ${group.page.id}`;
  return (
    <article
      data-slot="brand-group"
      data-page-id={group.page.id}
      aria-label={name}
      className="space-y-3 border-b border-border p-4 last:border-b-0"
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-56 space-y-0.5">
          <h2 className="text-base leading-snug font-semibold break-words">{name}</h2>
          <p className="text-xs text-muted-foreground">
            <span data-slot="brand-share">
              {formatNumber(group.creatives.length)} of {countOf(total, 'ad')} found
            </span>
            {' · '}
            <span data-slot="brand-domain">
              {group.domain ? `Its ads lead to ${group.domain}` : 'Its ads lead to no store address'}
            </span>
          </p>
        </div>
        {competitorId ? (
          <Link
            to="/competitors/$competitorId"
            params={{ competitorId }}
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <Check aria-hidden />
            Tracked
          </Link>
        ) : (
          <Button
            variant="outline"
            size="sm"
            blockedReason={blocked}
            onClick={() => onAdd(group.page.id)}
          >
            <Plus aria-hidden />
            Add to watchlist
          </Button>
        )}
      </div>
      <ul className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
        {group.creatives.map((creative) => (
          <CreativeLine key={creative.libraryId} creative={creative} brandName={name} now={now} />
        ))}
      </ul>
    </article>
  );
}

/** A failed "Load more", with what the account lacks when that is the reason. */
function MoreProblem({ problem }: { problem: SearchProblem }) {
  return (
    <Alert variant="destructive" role="alert" className="mx-4 mb-4 w-auto">
      <AlertTitle>The next ads could not be loaded</AlertTitle>
      <AlertDescription>
        {problem.message}
        {problem.code === 'OUT_OF_CREDITS' && problem.balance !== null
          ? ` The account has ${formatCredits(problem.balance)}.`
          : ''}
      </AlertDescription>
    </Alert>
  );
}

export function DiscoverResultsCard({
  results,
  trackedPages,
  blocked,
  loadingMore,
  moreProblem,
  onAdd,
  onLoadMore,
}: {
  results: DiscoverResults;
  /**
   * The competitor of each page the watchlist follows, by page id. Null while
   * the watchlist is not read yet, and the marks of the search stand in.
   */
  trackedPages: Map<string, string> | null;
  /** Why nothing can be added or loaded now, or null. */
  blocked: string | null;
  loadingMore: boolean;
  moreProblem: SearchProblem | null;
  onAdd: (pageId: string) => void;
  onLoadMore: () => void;
}) {
  const now = Date.now();
  // On a server that bills the account, the cost of the next ads comes with its dollar amount.
  const rate = useCreditRate();
  const total = results.groups.reduce((sum, group) => sum + group.creatives.length, 0);
  const competitorOf = (group: DiscoverGroup) =>
    trackedPages ? (trackedPages.get(group.page.id) ?? null) : group.tracked ? group.competitorId : null;

  return (
    <TableCard data-slot="discover-results" className="shadow-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-2.5">
        <p data-slot="results-count" className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{countOf(results.groups.length, 'advertiser')}</span>
          {' · '}
          {countOf(total, 'ad')} for "{results.query}" in {countryName(results.country)}
        </p>
        <p className="text-xs text-muted-foreground">Adding an advertiser looks it up first, for a few credits.</p>
      </div>

      {results.groups.map((group) => (
        <BrandGroup
          key={group.page.id}
          group={group}
          total={total}
          competitorId={competitorOf(group)}
          blocked={blocked}
          now={now}
          onAdd={onAdd}
        />
      ))}

      {moreProblem ? <MoreProblem problem={moreProblem} /> : null}

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-muted/50 px-4 py-3">
        {results.nextCursor === null ? (
          <p className="text-xs text-muted-foreground">These are all the ads the search found.</p>
        ) : (
          <>
            <Button variant="outline" size="sm" pending={loadingMore} blockedReason={blocked} onClick={onLoadMore}>
              Load more
            </Button>
            <span className="text-xs text-muted-foreground">{formatCreditCost(SEARCH_CREDITS, rate)} for the next ads</span>
          </>
        )}
      </div>
    </TableCard>
  );
}
