// Adding a competitor, as a dialog that goes through named states:
//
//   input -> matching -> proposal -> preview -> the competitor's page
//
// `input` takes a store address, a page, or both. `matching` is the lookup.
// `proposal` shows the half the app found by itself and waits for the user to
// confirm it, change it, or go on with the ads alone. `preview` shows what
// following the competitor costs, and its button works only while that
// estimate is on the screen. Four more states say what stands in the way:
// `unreadable` for input that names nothing, `no_live_creatives` for a page
// that runs no ads, `credit_shortfall` for an account with too few credits,
// and `refused` for a lookup the hosted version turned down: no subscription,
// the data provider being unavailable, or too many requests. On the hosted
// version the words and the one action of the last two come from
// lib/request-refusal.ts.
//
// The flow can also start from a page the user picked elsewhere, such as a
// result of a keyword search. It then opens on `matching`, with the lookup of
// that page under way.

import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { CircleAlert, Plus, SearchX, Store, TriangleAlert, UserRoundSearch } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { dataSourceName } from '../../shared/name';
import type { CompetitorPreview } from '../../shared/types';
import { ApiProblem, hasCode, problemMessage } from '../lib/api';
import { useCreditRate } from '../lib/billing';
import { ALL_COUNTRIES } from '../lib/countries';
import { countOf, formatCreditCost } from '../lib/format';
import { addCompetitor, appStateQuery, type PreviewInput, previewCompetitor, watchlistChanged } from '../lib/queries';
import { type Refusal, refusalFor } from '../lib/request-refusal';
import { CountrySelect } from './country-select';
import { EstimateFigures } from './estimate';
import { useAddingBlocked } from './state-notice';
import { Alert, AlertDescription, AlertTitle } from './ui/alert';
import { Button, buttonVariants } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { FieldHint, Label } from './ui/label';
import { Spinner } from './ui/spinner';
import { Switch } from './ui/switch';

/** The state the dialog is in. The name is on the dialog as `data-step`. */
type Step =
  | { name: 'input' }
  /** The input named nothing the app could look up. The form shows again, with the reason. */
  | { name: 'unreadable'; message: string }
  | { name: 'matching' }
  /** The app found the missing half, or found none for a page. The user decides how to go on. */
  | { name: 'proposal'; preview: CompetitorPreview }
  /** A store address for which no page was found. It can be saved to add the page later. */
  | { name: 'page_not_found'; preview: CompetitorPreview }
  | { name: 'no_live_creatives'; preview: CompetitorPreview }
  /** `refusal` has the words of the hosted version, where the balance is the account's own. Null elsewhere. */
  | { name: 'credit_shortfall'; needed: number | null; balance: number | null; refusal: Refusal | null }
  /** The hosted version turned the lookup down for a reason that is no shortage of credits. */
  | { name: 'refused'; refusal: Refusal }
  /** `withStore` is false when the user chose to track the ads alone. `estimating` is true while a new estimate loads. */
  | { name: 'preview'; preview: CompetitorPreview; withStore: boolean; estimating: boolean }
  /** The lookup failed for a reason the form cannot put right. */
  | { name: 'failed'; message: string };

const UNREADABLE_CODES = ['INVALID_REQUEST', 'PAGE_NOT_FOUND', 'NOTHING_TO_MATCH'] as const;

function pageLabel(preview: CompetitorPreview): string {
  return preview.page?.name ?? `Page ${preview.page?.id ?? ''}`;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium break-words">{children}</dd>
    </div>
  );
}

function AddCompetitorFlow({ onDone, startPageId }: { onDone: () => void; startPageId?: string }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>(startPageId ? { name: 'matching' } : { name: 'input' });
  const [store, setStore] = useState('');
  const [page, setPage] = useState(startPageId ?? '');
  const [country, setCountry] = useState(ALL_COUNTRIES);
  const [loadStopped, setLoadStopped] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  // Only the answer of the lookup asked for last is taken.
  const lookup = useRef(0);
  const storeId = useId();
  const pageId = useId();
  const countryId = useId();
  const stoppedId = useId();
  const problemId = useId();

  const appState = queryClient.getQueryData(appStateQuery.queryKey);
  // On a server that bills the account, the balance is the account's own and is topped up on the billing page.
  const billed = Boolean(appState?.workspace?.billing);
  const rate = useCreditRate();
  // Credits are bought at the data source only for a key of the user's own.
  const buyCreditsUrl = appState?.mode === 'selfhost' ? appState.workspace?.buyCreditsUrl : undefined;

  /** What a failed lookup turns the dialog into. */
  function stepForProblem(error: unknown): Step {
    const refusal = error instanceof ApiProblem ? refusalFor(error, appState, 'lookup') : null;
    if (hasCode(error, 'OUT_OF_CREDITS')) {
      return { name: 'credit_shortfall', needed: error.needed, balance: error.balance, refusal };
    }
    if (refusal) return { name: 'refused', refusal };
    if (error instanceof ApiProblem && (UNREADABLE_CODES as readonly string[]).includes(error.code)) {
      return { name: 'unreadable', message: error.message };
    }
    return { name: 'failed', message: problemMessage(error) };
  }

  async function runLookup(input: PreviewInput) {
    const mine = ++lookup.current;
    setSaveProblem(null);
    setStep({ name: 'matching' });
    try {
      const { preview } = await previewCompetitor(input);
      if (mine !== lookup.current) return;
      if (preview.page === null) setStep({ name: 'page_not_found', preview });
      else if (preview.liveCreatives === 0) setStep({ name: 'no_live_creatives', preview });
      else if (preview.proposed !== null || preview.storeDomain === null) setStep({ name: 'proposal', preview });
      else setStep({ name: 'preview', preview, withStore: true, estimating: false });
    } catch (error) {
      if (mine === lookup.current) setStep(stepForProblem(error));
    }
  }

  function submitInput(event: FormEvent) {
    event.preventDefault();
    const input: PreviewInput = { country, loadStoppedCreatives: loadStopped };
    if (store.trim() !== '') input.store = store.trim();
    if (page.trim() !== '') input.page = page.trim();
    if (input.store === undefined && input.page === undefined) {
      setStep({ name: 'unreadable', message: 'Give a store address, a page, or both.' });
      return;
    }
    void runLookup(input);
  }

  // A flow that starts from a page looks that page up once, as it opens. The
  // mark keeps a second run of the effect from asking, and paying, again.
  const startedWithPage = useRef(false);
  useEffect(() => {
    if (!startPageId || startedWithPage.current) return;
    startedWithPage.current = true;
    void runLookup({ page: startPageId, country, loadStoppedCreatives: loadStopped });
  });

  /** Asks for a new estimate after the country or the stopped ads changed, and keeps the choices made so far. */
  async function estimateAgain(current: Extract<Step, { name: 'preview' }>, next: { country: string; loadStopped: boolean }) {
    const pageIdOf = current.preview.page?.id;
    if (!pageIdOf) return;
    const mine = ++lookup.current;
    setSaveProblem(null);
    setStep({ ...current, estimating: true });
    try {
      const { preview } = await previewCompetitor({
        page: pageIdOf,
        store: current.withStore ? (current.preview.storeDomain ?? undefined) : undefined,
        country: next.country,
        loadStoppedCreatives: next.loadStopped,
      });
      if (mine !== lookup.current) return;
      if (preview.page === null || preview.liveCreatives === 0) {
        setStep({ name: 'no_live_creatives', preview });
        return;
      }
      setStep({
        name: 'preview',
        // What the first lookup knew of the page stays when this one says less.
        preview: {
          ...preview,
          page: {
            id: preview.page.id,
            name: preview.page.name ?? current.preview.page?.name ?? null,
            profileUrl: preview.page.profileUrl ?? current.preview.page?.profileUrl ?? null,
          },
        },
        withStore: current.withStore,
        estimating: false,
      });
    } catch (error) {
      if (mine === lookup.current) setStep(stepForProblem(error));
    }
  }

  async function save(input: Parameters<typeof addCompetitor>[0]) {
    setSaving(true);
    setSaveProblem(null);
    try {
      const { competitor } = await addCompetitor(input);
      await watchlistChanged(queryClient);
      onDone();
      void navigate({ to: '/competitors/$competitorId', params: { competitorId: competitor.id } });
    } catch (error) {
      setSaveProblem(problemMessage(error));
      setSaving(false);
    }
  }

  const backToInput = () => {
    lookup.current += 1;
    setSaveProblem(null);
    setStep({ name: 'input' });
  };

  const saveProblemNote = saveProblem ? (
    <Alert variant="destructive" role="alert">
      <CircleAlert aria-hidden />
      <AlertTitle>{saveProblem}</AlertTitle>
    </Alert>
  ) : null;

  if (step.name === 'input' || step.name === 'unreadable') {
    const problem = step.name === 'unreadable' ? step.message : null;
    return (
      <form data-step={step.name} onSubmit={submitInput} className="grid gap-4" noValidate>
        <DialogHeader>
          <DialogTitle>Add a competitor</DialogTitle>
          <DialogDescription>
            Give the store address, the Facebook page that runs its ads, or both. With one of the two, the other is
            looked up for you.
          </DialogDescription>
        </DialogHeader>

        {problem ? (
          <Alert id={problemId} variant="destructive" role="alert">
            <CircleAlert aria-hidden />
            <AlertTitle>That could not be read</AlertTitle>
            <AlertDescription>{problem}</AlertDescription>
          </Alert>
        ) : null}

        <div className="grid gap-1.5">
          <Label htmlFor={storeId}>Store address</Label>
          <Input
            id={storeId}
            value={store}
            onChange={(event) => setStore(event.target.value)}
            placeholder="store.com"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            inputMode="url"
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={pageId}>Facebook page</Label>
          <Input
            id={pageId}
            value={page}
            onChange={(event) => setPage(event.target.value)}
            placeholder="Page ID or address"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? problemId : undefined}
          />
          <FieldHint>The page's numeric ID, the address of its Ad Library page, or its facebook.com address.</FieldHint>
        </div>

        <DialogFooter>
          <p className="mr-auto self-center text-xs text-muted-foreground">
            The lookup uses a few {dataSourceName} credits.
          </p>
          <Button type="submit" disabled={store.trim() === '' && page.trim() === ''}>
            Look up
          </Button>
        </DialogFooter>
      </form>
    );
  }

  if (step.name === 'matching') {
    return (
      <div data-step="matching" className="grid gap-4">
        <DialogHeader>
          <DialogTitle>Looking it up</DialogTitle>
          <DialogDescription>Matching the store and the page, and counting the ads.</DialogDescription>
        </DialogHeader>
        <div role="status" className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
          <Spinner aria-hidden />
          <span>This takes a few seconds.</span>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={backToInput}>
            Cancel
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'proposal') {
    const { preview } = step;
    const toPreview = (withStore: boolean) => setStep({ name: 'preview', preview, withStore, estimating: false });
    const change = () => {
      // The proposal goes into its field, so the user corrects it and does not start over.
      if (preview.proposed === 'store') setStore(preview.storeDomain ?? '');
      if (preview.proposed === 'page') setPage(preview.page?.id ?? '');
      backToInput();
    };

    if (preview.proposed === 'page') {
      return (
        <div data-step="proposal" data-proposed="page" className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Is this the page?</DialogTitle>
            <DialogDescription>
              This page runs ads that lead to {preview.storeDomain}. Confirm it to see what tracking it costs.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-start gap-3 rounded-lg border border-border p-3">
            <UserRoundSearch className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p data-slot="proposed-match" className="font-medium break-words">
                {pageLabel(preview)}
              </p>
              <p className="text-xs text-muted-foreground">
                Page ID {preview.page?.id} · {countOf(preview.liveCreatives ?? 0, 'live ad')}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={change}>
              Change
            </Button>
            <Button onClick={() => toPreview(true)}>Confirm</Button>
          </DialogFooter>
        </div>
      );
    }

    const found = preview.storeDomain !== null;
    return (
      <div data-step="proposal" data-proposed={found ? 'store' : 'none'} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{found ? 'Is this the store?' : 'No store found'}</DialogTitle>
          <DialogDescription>
            {found
              ? `Most ads of ${pageLabel(preview)} lead to this store. Confirm it to track its products and prices too.`
              : `The ads of ${pageLabel(preview)} lead to no store the app could tell. You can track the ads alone and add the store address later.`}
          </DialogDescription>
        </DialogHeader>
        {found ? (
          <div className="flex items-start gap-3 rounded-lg border border-border p-3">
            <Store className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              <p data-slot="proposed-match" className="font-medium break-all">
                {preview.storeDomain}
              </p>
              <p className="text-xs text-muted-foreground">
                Proposed for {pageLabel(preview)} · {countOf(preview.liveCreatives ?? 0, 'live ad')}
              </p>
            </div>
          </div>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => toPreview(false)} className={found ? 'sm:mr-auto' : undefined}>
            Track ads only
          </Button>
          <Button variant="outline" onClick={change}>
            {found ? 'Change' : 'Add the store address'}
          </Button>
          {found ? <Button onClick={() => toPreview(true)}>Confirm</Button> : null}
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'page_not_found') {
    const { preview } = step;
    return (
      <div data-step="page_not_found" className="grid gap-4">
        <DialogHeader>
          <DialogTitle>No page found</DialogTitle>
          <DialogDescription>
            No Facebook page was found for {preview.storeDomain}. You can save the store now and give its page later, or
            go back and enter the page yourself.
          </DialogDescription>
        </DialogHeader>
        <Alert variant="info">
          <SearchX aria-hidden />
          <AlertDescription className="text-foreground">
            Until it has a page, the competitor is on your watchlist with nothing to read, and it uses no credits.
          </AlertDescription>
        </Alert>
        {saveProblemNote}
        <DialogFooter>
          <Button variant="outline" onClick={backToInput}>
            Enter the page
          </Button>
          <Button
            pending={saving}
            onClick={() =>
              void save({ store: preview.storeDomain ?? store.trim(), country, loadStoppedCreatives: loadStopped })
            }
          >
            Save the store
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'no_live_creatives') {
    return (
      <div data-step="no_live_creatives" className="grid gap-4">
        <DialogHeader>
          <DialogTitle>This page runs no ads now</DialogTitle>
          <DialogDescription>
            {pageLabel(step.preview)} has no live ads
            {step.preview.country === ALL_COUNTRIES ? '' : ' in the country you chose'}, so there is nothing to track
            yet.
          </DialogDescription>
        </DialogHeader>
        <Alert variant="warning">
          <TriangleAlert aria-hidden />
          <AlertDescription className="text-foreground">
            Check that it is the right page, or try again once it runs ads.
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={backToInput}>
            Back
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'credit_shortfall') {
    const { refusal } = step;
    return (
      <div data-step="credit_shortfall" className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{refusal ? refusal.title : 'Not enough credits'}</DialogTitle>
          <DialogDescription>
            {refusal
              ? refusal.message
              : `The ${dataSourceName} account has too few credits to look this competitor up.`}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-1.5 rounded-lg border border-destructive/30 bg-destructive/10 p-3">
          <Row label="Needed">{step.needed === null ? 'Not known' : `up to ${formatCreditCost(step.needed, rate)}`}</Row>
          <Row label="Balance">{step.balance === null ? 'Not known' : formatCreditCost(step.balance, rate)}</Row>
        </dl>
        <DialogFooter>
          <Button variant="outline" onClick={backToInput}>
            Back
          </Button>
          {refusal?.action ? (
            <Link to={refusal.action.to} onClick={onDone} className={buttonVariants()}>
              {refusal.action.label}
            </Link>
          ) : buyCreditsUrl ? (
            <a href={buyCreditsUrl} target="_blank" rel="noreferrer" className={buttonVariants()}>
              Buy credits
            </a>
          ) : null}
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'refused') {
    const { refusal } = step;
    return (
      <div data-step="refused" data-refusal={refusal.kind} className="grid gap-4">
        <DialogHeader>
          <DialogTitle>{refusal.title}</DialogTitle>
          <DialogDescription>Nothing was saved.</DialogDescription>
        </DialogHeader>
        <Alert variant="warning" role="alert">
          <TriangleAlert aria-hidden />
          <AlertDescription className="text-foreground">{refusal.message}</AlertDescription>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={backToInput}>
            Back
          </Button>
          {refusal.action ? (
            <Link to={refusal.action.to} onClick={onDone} className={buttonVariants()}>
              {refusal.action.label}
            </Link>
          ) : null}
        </DialogFooter>
      </div>
    );
  }

  if (step.name === 'failed') {
    return (
      <div data-step="failed" className="grid gap-4">
        <DialogHeader>
          <DialogTitle>The lookup did not finish</DialogTitle>
          <DialogDescription>Nothing was saved.</DialogDescription>
        </DialogHeader>
        <Alert variant="destructive" role="alert">
          <CircleAlert aria-hidden />
          <AlertTitle>{step.message}</AlertTitle>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={backToInput}>
            Back
          </Button>
        </DialogFooter>
      </div>
    );
  }

  const { preview, withStore, estimating } = step;
  const { page: foundPage, balanceWarning } = preview;
  const estimate = estimating ? null : preview.estimate;
  const shortfall = !estimating && balanceWarning !== null;
  const shortfallReason = shortfall
    ? `The first load needs about ${formatCreditCost(balanceWarning.firstLoad, rate)} and ${
        billed ? 'your balance covers' : 'the account has'
      } ${formatCreditCost(balanceWarning.balance, rate)}.`
    : null;

  return (
    <div data-step="preview" className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Review and add</DialogTitle>
        <DialogDescription>What will be tracked, and what it is expected to cost.</DialogDescription>
      </DialogHeader>

      <dl className="grid gap-1.5 text-sm">
        <Row label="Page">{pageLabel(preview)}</Row>
        <Row label="Store">{withStore && preview.storeDomain ? preview.storeDomain : 'None. Ads only, with no product data'}</Row>
        <Row label="Live ads">{estimating ? '…' : countOf(preview.liveCreatives ?? 0, 'ad')}</Row>
        {loadStopped ? (
          <Row label="Stopped ads">{estimating ? '…' : countOf(preview.stoppedCreatives ?? 0, 'ad')}</Row>
        ) : null}
      </dl>

      <div className="grid gap-3 border-t border-border pt-4">
        <div className="flex items-center justify-between gap-4">
          <Label htmlFor={countryId}>Country</Label>
          <CountrySelect
            id={countryId}
            value={country}
            disabled={estimating || saving}
            onChange={(next) => {
              setCountry(next);
              void estimateAgain(step, { country: next, loadStopped });
            }}
            className="max-w-[60%]"
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor={stoppedId}>Load stopped ads</Label>
            <FieldHint>The ads this page ran before, read once during the first load.</FieldHint>
          </div>
          <Switch
            id={stoppedId}
            checked={loadStopped}
            disabled={estimating || saving}
            onCheckedChange={(next) => {
              setLoadStopped(next);
              void estimateAgain(step, { country, loadStopped: next });
            }}
          />
        </div>
      </div>

      <div className="grid gap-1.5">
        <h3 className="text-xs text-muted-foreground">Estimate in {dataSourceName} credits</h3>
        <EstimateFigures estimate={estimate} />
      </div>

      {shortfall && shortfallReason ? (
        <Alert variant="destructive" role="alert" data-slot="credit-shortfall">
          <CircleAlert aria-hidden />
          <AlertTitle>
            {billed ? 'Your balance does not cover the first load' : 'Not enough credits for the first load'}
          </AlertTitle>
          <AlertDescription>
            {shortfallReason}
            {loadStopped ? ' Switching off the stopped ads lowers the first load.' : ''}{' '}
            {billed ? (
              <Link to="/billing" onClick={onDone}>
                Top up
              </Link>
            ) : buyCreditsUrl ? (
              <a href={buyCreditsUrl} target="_blank" rel="noreferrer">
                Buy credits
              </a>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {saveProblemNote}

      <DialogFooter>
        <Button variant="ghost" onClick={backToInput} disabled={saving}>
          Back
        </Button>
        <Button
          pending={saving}
          // The estimate has to be on the screen before the competitor can be added.
          disabled={estimate === null}
          blockedReason={shortfallReason}
          onClick={() =>
            foundPage &&
            void save({
              store: withStore ? (preview.storeDomain ?? undefined) : undefined,
              pageId: foundPage.id,
              pageName: foundPage.name ?? undefined,
              pageProfileUrl: foundPage.profileUrl ?? undefined,
              country: preview.country,
              loadStoppedCreatives: preview.loadStoppedCreatives,
            })
          }
        >
          Add competitor
        </Button>
      </DialogFooter>
    </div>
  );
}

/**
 * The add flow in its dialog. With `startPageId` it opens on the lookup of
 * that page, and the user goes on from what the lookup found. Every time it
 * opens, the flow starts anew.
 */
export function AddCompetitorDialog({
  open,
  onOpenChange,
  startPageId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  startPageId?: string;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent className="sm:max-w-lg" data-slot="add-competitor">
          <AddCompetitorFlow key={startPageId} onDone={() => onOpenChange(false)} startPageId={startPageId} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

/**
 * The button that opens the add flow. While the state of the app blocks
 * adding, the button stays in its place, is disabled, and gives the reason.
 */
export function AddCompetitorButton({ variant = 'default' }: { variant?: 'default' | 'outline' }) {
  const [open, setOpen] = useState(false);
  const blocked = useAddingBlocked();
  return (
    <>
      <Button variant={variant} blockedReason={blocked} onClick={() => setOpen(true)}>
        <Plus aria-hidden />
        Add competitor
      </Button>
      <AddCompetitorDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
