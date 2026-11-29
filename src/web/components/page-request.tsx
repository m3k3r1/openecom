// Shown in place of the timeline of a competitor that was saved by its store
// address alone: it asks for the Facebook page that runs the store's ads,
// looks the page up, and adds it once the user has seen what tracking it costs.

import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, SearchX } from 'lucide-react';
import { type FormEvent, useId, useState } from 'react';
import type { CompetitorDetail, CompetitorPreview } from '../../shared/types';
import { hasCode, problemMessage } from '../lib/api';
import { useCreditRate } from '../lib/billing';
import { countOf, formatCreditCost } from '../lib/format';
import { changeCompetitor, previewCompetitor, watchlistChanged } from '../lib/queries';
import { EstimateFigures } from './estimate';
import { useAddingBlocked } from './state-notice';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { FieldHint, Label } from './ui/label';

export function PageRequest({ competitor }: { competitor: CompetitorDetail }) {
  const queryClient = useQueryClient();
  const blocked = useAddingBlocked();
  const [page, setPage] = useState('');
  const [looking, setLooking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [found, setFound] = useState<CompetitorPreview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = useId();
  const problemId = useId();
  // On a server that bills the account, a number of credits comes with its dollar amount.
  const rate = useCreditRate();

  async function lookUp(event: FormEvent) {
    event.preventDefault();
    setLooking(true);
    setProblem(null);
    setFound(null);
    try {
      const { preview } = await previewCompetitor({
        page: page.trim(),
        store: competitor.storeDomain ?? undefined,
        country: competitor.country,
        loadStoppedCreatives: competitor.loadStoppedCreatives,
      });
      if (preview.page === null) setProblem('No page was found for that. Check it and try again.');
      else setFound(preview);
    } catch (error) {
      setProblem(
        hasCode(error, 'OUT_OF_CREDITS')
          ? `The account has too few credits for the lookup. It can need up to ${error.needed === null ? 'a few credits' : formatCreditCost(error.needed, rate)}, and the balance is ${error.balance === null ? 'not known' : formatCreditCost(error.balance, rate)}.`
          : problemMessage(error),
      );
    } finally {
      setLooking(false);
    }
  }

  async function usePage(preview: CompetitorPreview) {
    if (!preview.page) return;
    setSaving(true);
    setProblem(null);
    try {
      await changeCompetitor(competitor.id, {
        pageId: preview.page.id,
        pageName: preview.page.name ?? undefined,
        pageProfileUrl: preview.page.profileUrl ?? undefined,
      });
      await watchlistChanged(queryClient);
    } catch (error) {
      setProblem(problemMessage(error));
      setSaving(false);
    }
  }

  return (
    <section
      data-slot="page-request"
      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 text-sm shadow-sm"
    >
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-warning/20 text-warning-foreground dark:text-warning">
          <SearchX className="size-5" aria-hidden />
        </span>
        <div className="space-y-1">
          <h2 className="text-base leading-snug font-semibold">This competitor needs its Facebook page</h2>
          <p className="text-muted-foreground">
            No page was found for {competitor.storeDomain ?? 'this store'}, so there are no ads to read yet. Give the
            page that runs its ads and tracking starts.
          </p>
        </div>
      </div>

      <form onSubmit={lookUp} className="grid max-w-xl gap-1.5" noValidate>
        <Label htmlFor={inputId}>Facebook page</Label>
        <div className="flex flex-wrap gap-2">
          <Input
            id={inputId}
            value={page}
            onChange={(event) => setPage(event.target.value)}
            placeholder="Page ID or address"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={blocked !== null || saving}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
            className="min-w-48 flex-1"
          />
          <Button
            type="submit"
            variant="outline"
            pending={looking}
            disabled={page.trim() === '' || saving}
            blockedReason={blocked}
          >
            Find the page
          </Button>
        </div>
        <FieldHint>
          The page's numeric ID, the address of its Ad Library page, or its facebook.com address. The lookup uses a few
          credits.
        </FieldHint>
      </form>

      {problem ? (
        <Alert id={problemId} variant="destructive" role="alert" className="max-w-xl">
          <CircleAlert aria-hidden />
          <AlertTitle>{problem}</AlertTitle>
        </Alert>
      ) : null}

      {found?.page ? (
        <div data-slot="found-page" className="grid max-w-xl gap-3 rounded-lg border border-border p-4">
          <div>
            <p className="font-medium">{found.page.name ?? `Page ${found.page.id}`}</p>
            <p className="text-xs text-muted-foreground">
              Page ID {found.page.id} · {countOf(found.liveCreatives ?? 0, 'live ad')}
            </p>
          </div>
          <EstimateFigures estimate={found.estimate} />
          {found.balanceWarning ? (
            <Alert variant="warning">
              <CircleAlert aria-hidden />
              <AlertDescription className="text-foreground">
                The first load needs about {formatCreditCost(found.balanceWarning.firstLoad, rate)} and the account
                has {formatCreditCost(found.balanceWarning.balance, rate)}.
              </AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button pending={saving} disabled={found.estimate === null} onClick={() => void usePage(found)}>
              Track this page
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
