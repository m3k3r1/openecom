import { useQuery } from '@tanstack/react-query';
import { AddCompetitorButton } from '../components/add-competitor';
import { CompetitorCard } from '../components/competitor-card';
import { isOnFirstLoad } from '../components/competitor-state';
import { EmptyState, ErrorState } from '../components/empty-state';
import { PageFrame, PageHeader } from '../components/page-header';
import { Skeleton } from '../components/ui/skeleton';
import { problemMessage } from '../lib/api';
import { competitorsQuery } from '../lib/queries';

const FIRST_LOAD_POLL_MS = 5000;

function LoadingCards() {
  return (
    <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3" aria-hidden>
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}

export function WatchlistPage() {
  const competitors = useQuery({
    ...competitorsQuery,
    // A first load ends on the server, so the list is read again while one runs.
    refetchInterval: (query) => (query.state.data?.competitors.some(isOnFirstLoad) ? FIRST_LOAD_POLL_MS : false),
  });
  const now = Date.now();
  const list = competitors.data?.competitors;

  return (
    <PageFrame>
      <PageHeader
        title="Watchlist"
        description="The competitors you track, with what their ads and products did in the last 7 days."
        actions={<AddCompetitorButton />}
      />

      {competitors.isPending ? <LoadingCards /> : null}

      {competitors.isError ? (
        <ErrorState
          title="The watchlist could not be loaded"
          message={problemMessage(competitors.error)}
          onRetry={() => void competitors.refetch()}
          isRetrying={competitors.isFetching}
        />
      ) : null}

      {list && list.length === 0 ? (
        <EmptyState
          variant="card"
          size="lg"
          title="No competitors yet"
          description="Add a store or the Facebook page that runs its ads. Its live ads, its products and their prices show here."
          action={<AddCompetitorButton />}
        />
      ) : null}

      {list && list.length > 0 ? (
        <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {list.map((competitor) => (
            <CompetitorCard key={competitor.id} competitor={competitor} now={now} />
          ))}
        </div>
      ) : null}
    </PageFrame>
  );
}
