// The Discover page: a keyword search over the ads that run now, with the
// advertisers it finds and the way to add one to the watchlist.
//
// A search costs credits, so its cost stands next to the button and it runs
// when the form is sent, with no second question. What it found is held in
// the query cache (lib/discover.ts), so it is still here after a visit to
// another page. While the state of the app blocks adding, the form stays in
// its place and is disabled, and the notice above the page says what to do.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { CircleAlert, Compass, Info, Search, TriangleAlert } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useMemo, useState } from 'react';
import { dataSourceName } from '../../shared/name';
import type { AppStateResponse } from '../../shared/types';
import { AddCompetitorDialog } from '../components/add-competitor';
import { CountrySelect } from '../components/country-select';
import { DiscoverResultsCard } from '../components/discover-results';
import { EmptyState, ErrorState } from '../components/empty-state';
import { PageFrame, PageHeader } from '../components/page-header';
import { useAddingBlocked } from '../components/state-notice';
import { Alert, AlertDescription, AlertTitle } from '../components/ui/alert';
import { Button, buttonVariants } from '../components/ui/button';
import { Input } from '../components/ui/input';
import { Skeleton } from '../components/ui/skeleton';
import { useCreditRate } from '../lib/billing';
import { ALL_COUNTRIES } from '../lib/countries';
import {
  type DiscoverState,
  discoverStateQuery,
  loadMore,
  SEARCH_CREDITS,
  SEARCH_SIZE,
  type SearchProblem,
  startSearch,
} from '../lib/discover';
import { formatCreditCost, formatCredits } from '../lib/format';
import { appStateQuery, competitorsQuery } from '../lib/queries';
import { refusalFor } from '../lib/request-refusal';

// The data source takes a search text of this many characters at most.
const MAX_KEYWORD_CHARACTERS = 100;

/** The words and the country of the search the page holds, whatever became of it. */
function searchOf(state: DiscoverState | null): { query: string; country: string } | null {
  if (state === null) return null;
  return state.status === 'done' ? state.results : state;
}

function Searching() {
  return (
    <div
      role="status"
      aria-label="Searching"
      data-slot="discover-searching"
      className="overflow-hidden rounded-xl border border-border bg-card shadow-sm"
    >
      <div className="border-b border-border px-4 py-3">
        <Skeleton className="h-4 w-56" />
      </div>
      {[0, 1, 2].map((index) => (
        <div key={index} className="space-y-3 border-b border-border p-4 last:border-b-0">
          <Skeleton className="h-5 w-48" />
          <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
            <Skeleton className="hidden h-16 xl:block" />
          </div>
        </div>
      ))}
    </div>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-words">{children}</dd>
    </div>
  );
}

/**
 * A search the server turned down: too few credits, a refused key, no
 * subscription, the data provider being unavailable, or anything else, each
 * with what to do.
 */
function SearchFailed({
  problem,
  appState,
  buyCreditsUrl,
  onRetry,
}: {
  problem: SearchProblem;
  appState: AppStateResponse | undefined;
  /** Where credits are bought, when the account is the user's own. */
  buyCreditsUrl: string | null;
  onRetry: () => void;
}) {
  const rate = useCreditRate();
  // The reasons that the hosted version words for the account, each with its one action.
  const refusal = refusalFor(problem, appState, 'search');
  if (refusal) {
    const short = refusal.kind === 'balance_used_up';
    const Icon = short ? CircleAlert : TriangleAlert;
    return (
      <Alert
        variant={short ? 'destructive' : 'warning'}
        role="alert"
        data-slot="discover-problem"
        data-problem={refusal.kind}
      >
        <Icon aria-hidden />
        <AlertTitle>{refusal.title}</AlertTitle>
        <AlertDescription className={short ? undefined : 'text-foreground'}>{refusal.message}</AlertDescription>
        {short ? (
          <dl className="col-start-2 mt-2 grid max-w-xs gap-1.5">
            <Figure label="Needed">
              {problem.needed === null ? 'Not known' : `up to ${formatCreditCost(problem.needed, rate)}`}
            </Figure>
            <Figure label="Balance">
              {problem.balance === null ? 'Not known' : formatCreditCost(problem.balance, rate)}
            </Figure>
          </dl>
        ) : null}
        {refusal.action || refusal.canRetry ? (
          <div className="col-start-2 mt-2 flex flex-wrap gap-2">
            {refusal.action ? (
              <Link to={refusal.action.to} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                {refusal.action.label}
              </Link>
            ) : null}
            {refusal.canRetry ? (
              <Button variant="outline" size="sm" onClick={onRetry}>
                Try again
              </Button>
            ) : null}
          </div>
        ) : null}
      </Alert>
    );
  }

  if (problem.code === 'OUT_OF_CREDITS') {
    return (
      <Alert variant="destructive" role="alert" data-slot="discover-problem" data-problem="out_of_credits">
        <CircleAlert aria-hidden />
        <AlertTitle>Not enough credits for this search</AlertTitle>
        <AlertDescription>
          The {dataSourceName} account has too few credits, so nothing was searched.
        </AlertDescription>
        <dl className="col-start-2 mt-2 grid max-w-xs gap-1.5">
          <Figure label="Needed">
            {problem.needed === null ? 'Not known' : `up to ${formatCredits(problem.needed)}`}
          </Figure>
          <Figure label="Balance">{problem.balance === null ? 'Not known' : formatCredits(problem.balance)}</Figure>
        </dl>
        {buyCreditsUrl ? (
          <div className="col-start-2 mt-2">
            <a
              href={buyCreditsUrl}
              target="_blank"
              rel="noreferrer"
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
            >
              Buy credits
            </a>
          </div>
        ) : null}
      </Alert>
    );
  }

  if (problem.code === 'KEY_REFUSED' || problem.code === 'KEY_MISSING') {
    return (
      <Alert variant="destructive" role="alert" data-slot="discover-problem" data-problem="key">
        <CircleAlert aria-hidden />
        <AlertTitle>
          {problem.code === 'KEY_REFUSED' ? `${dataSourceName} refused the API key` : `No ${dataSourceName} API key is set`}
        </AlertTitle>
        <AlertDescription>Nothing was searched. Save a working key in the settings and search again.</AlertDescription>
        <div className="col-start-2 mt-2">
          <Link to="/settings" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
            {problem.code === 'KEY_REFUSED' ? 'Check the key' : 'Enter a key'}
          </Link>
        </div>
      </Alert>
    );
  }

  return (
    <div data-slot="discover-problem" data-problem="other">
      <ErrorState title="The search did not finish" message={problem.message} onRetry={onRetry} />
    </div>
  );
}

export function DiscoverPage() {
  const queryClient = useQueryClient();
  const appState = useQuery(appStateQuery);
  const blocked = useAddingBlocked();
  const { data: state = null } = useQuery(discoverStateQuery);
  const held = searchOf(state);
  const [query, setQuery] = useState(held?.query ?? '');
  const [country, setCountry] = useState(held?.country ?? ALL_COUNTRIES);
  const [addingPageId, setAddingPageId] = useState<string | null>(null);
  const queryId = useId();
  const countryId = useId();
  const costId = useId();
  // On a server that bills the account, the cost of a search comes with its dollar amount.
  const rate = useCreditRate();

  // The watchlist says which advertisers are tracked now. The marks of the
  // search are from the time it ran, and a competitor can be added or removed
  // since.
  const watchlist = useQuery({ ...competitorsQuery, enabled: state?.status === 'done' });
  const trackedPages = useMemo(() => {
    if (!watchlist.data) return null;
    const pages = new Map<string, string>();
    for (const competitor of watchlist.data.competitors) {
      if (competitor.page && !competitor.isSample) pages.set(competitor.page.id, competitor.id);
    }
    return pages;
  }, [watchlist.data]);

  // Until the app state is read, nothing says whether a search is allowed. When it cannot be read at all, the
  // form is left open, and the server decides.
  const ready = appState.data !== undefined || appState.isError;
  const stopped = blocked !== null;
  const searching = state?.status === 'searching';
  const workspace = appState.data?.workspace ?? null;
  const buyCreditsUrl = appState.data?.mode === 'selfhost' && workspace ? workspace.buyCreditsUrl : null;

  function submit(event: FormEvent) {
    event.preventDefault();
    const words = query.trim();
    if (words === '' || stopped || !ready || searching) return;
    void startSearch(queryClient, { query: words, country });
  }

  let body: ReactNode;
  if (state === null) {
    body = (
      <EmptyState
        variant="card"
        size="lg"
        icon={Compass}
        title="Search the ads that run now"
        description={`Give a keyword to see who runs ads for it. A search finds up to ${SEARCH_SIZE} ads and groups them by advertiser, each with its longest-running ads first. It uses ${
          rate === null
            ? `${formatCredits(SEARCH_CREDITS)} of the ${dataSourceName} account`
            : `${formatCreditCost(SEARCH_CREDITS, rate)} of your balance`
        }.`}
      />
    );
  } else if (state.status === 'searching') {
    body = <Searching />;
  } else if (state.status === 'failed') {
    body = (
      <SearchFailed
        problem={state.problem}
        appState={appState.data}
        buyCreditsUrl={buyCreditsUrl}
        onRetry={() => void startSearch(queryClient, { query: state.query, country: state.country })}
      />
    );
  } else if (state.results.groups.length === 0) {
    body = (
      <EmptyState
        kind="filtered"
        variant="card"
        size="lg"
        title={`No ads found for "${state.results.query}"`}
        description="No ad that runs now matched it. Try another keyword, fewer words, or all countries."
      />
    );
  } else {
    body = (
      <>
        {state.results.restarted ? (
          <Alert variant="info" data-slot="discover-restarted">
            <Info aria-hidden />
            <AlertDescription className="text-foreground">
              The search could not go on from where it was, so it started again from the top. This list is the new
              one.
            </AlertDescription>
          </Alert>
        ) : null}
        <DiscoverResultsCard
          results={state.results}
          trackedPages={trackedPages}
          blocked={blocked}
          loadingMore={state.loadingMore}
          moreProblem={state.moreProblem}
          onAdd={setAddingPageId}
          onLoadMore={() => void loadMore(queryClient)}
        />
      </>
    );
  }

  return (
    <PageFrame>
      <PageHeader
        title="Discover"
        description="Search ads by keyword to find stores you do not track yet, and add one to your watchlist."
      />

      <form
        onSubmit={submit}
        data-slot="discover-search"
        className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-4 shadow-sm"
        noValidate
      >
        <div className="relative min-w-0 flex-1 basis-64">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <label htmlFor={queryId} className="sr-only">
            Keyword
          </label>
          <Input
            id={queryId}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Keyword, such as trail running"
            maxLength={MAX_KEYWORD_CHARACTERS}
            autoComplete="off"
            enterKeyHint="search"
            disabled={stopped || !ready}
            className="pl-9"
          />
        </div>
        <label htmlFor={countryId} className="sr-only">
          Country
        </label>
        <CountrySelect
          id={countryId}
          value={country}
          onChange={setCountry}
          disabled={stopped || !ready}
          className="w-full sm:w-52"
        />
        <div className="flex items-center gap-3">
          <Button
            type="submit"
            pending={searching}
            blockedReason={blocked}
            disabled={!ready || query.trim() === ''}
            aria-describedby={costId}
          >
            Search
          </Button>
          <span id={costId} data-slot="search-cost" className="text-xs whitespace-nowrap text-muted-foreground">
            {formatCreditCost(SEARCH_CREDITS, rate)} a search
          </span>
        </div>
      </form>

      {body}

      <AddCompetitorDialog
        open={addingPageId !== null}
        onOpenChange={(open) => {
          if (!open) setAddingPageId(null);
        }}
        startPageId={addingPageId ?? undefined}
      />
    </PageFrame>
  );
}
