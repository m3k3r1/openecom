// How the state of a competitor is said: a badge for each thing that is true
// of it, and a sentence for why it is stale. A badge always has its word, so
// no state is told by colour alone.

import { CirclePause, FlaskConical, Hourglass, SearchX, TriangleAlert } from 'lucide-react';
import type { CompetitorSummary, StaleReason } from '../../shared/types';
import { Badge } from './ui/badge';

const STALE_REASONS: Record<StaleReason, string> = {
  incomplete: 'The last refreshes could not read the whole list of ads, so some may be missing here.',
  failed: 'The last refreshes failed, so what is shown may be out of date.',
};

/** Why a competitor is stale, as a sentence. Null when it is not. */
export function staleSentence(competitor: Pick<CompetitorSummary, 'isStale' | 'staleReason'>): string | null {
  if (!competitor.isStale) return null;
  return STALE_REASONS[competitor.staleReason ?? 'failed'];
}

/** Whether the competitor is active and its first load has not finished. */
export function isOnFirstLoad(competitor: Pick<CompetitorSummary, 'state' | 'firstLoadDone'>): boolean {
  return competitor.state === 'active' && !competitor.firstLoadDone;
}

export function CompetitorBadges({ competitor }: { competitor: CompetitorSummary }) {
  return (
    <>
      {competitor.isSample ? (
        <Badge variant="outline" data-mark="sample">
          <FlaskConical aria-hidden />
          Sample
        </Badge>
      ) : null}
      {competitor.state === 'paused' ? (
        <Badge variant="secondary">
          <CirclePause aria-hidden />
          Paused
        </Badge>
      ) : null}
      {competitor.state === 'needs_page' ? (
        <Badge variant="warning">
          <SearchX aria-hidden />
          Needs its page
        </Badge>
      ) : null}
      {isOnFirstLoad(competitor) ? (
        <Badge variant="info">
          <Hourglass aria-hidden />
          First load
        </Badge>
      ) : null}
      {competitor.isStale ? (
        <Badge variant="warning">
          <TriangleAlert aria-hidden />
          Stale
        </Badge>
      ) : null}
    </>
  );
}
