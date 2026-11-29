// The settings of one competitor: how often it is refreshed, the country its
// ads are read for, its store address, pausing it and removing it. A sample
// competitor shows the same controls, disabled, with the reason.

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Info } from 'lucide-react';
import { type FormEvent, type ReactNode, useId, useState } from 'react';
import type { CompetitorDetail } from '../../shared/types';
import { problemMessage } from '../lib/api';
import { useCreditRate } from '../lib/billing';
import { formatCreditCost, formatInterval } from '../lib/format';
import {
  type CompetitorChangeInput,
  changeCompetitor,
  removeCompetitor,
  usageQuery,
  watchlistChanged,
} from '../lib/queries';
import { CountrySelect } from './country-select';
import { SectionHeader } from './page-header';
import { Alert, AlertDescription } from './ui/alert';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from './ui/dialog';
import { Input } from './ui/input';
import { FieldError } from './ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

const SAMPLE_REASON = 'This is sample data, so it cannot be changed or removed.';
const INTERVAL_HOURS = [6, 12, 24, 48, 72, 168];
const HOURS_IN_30_DAYS = 720;

function SettingRow({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-sm">{label}</p>
        {hint ? <p className="mt-1 text-sm text-muted-foreground">{hint}</p> : null}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

export function CompetitorSettings({ competitor }: { competitor: CompetitorDetail }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const sample = competitor.isSample;
  const blocked = sample ? SAMPLE_REASON : null;
  const reasonId = useId();
  const describedBy = sample ? reasonId : undefined;

  const [pending, setPending] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [country, setCountry] = useState(competitor.country);
  const [store, setStore] = useState(competitor.storeDomain ?? '');
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  // What a refresh costs comes with the usage figures. A sample competitor has none.
  const usage = useQuery({ ...usageQuery, enabled: !sample });
  const cost = usage.data?.competitors.find((one) => one.id === competitor.id);
  // On a server that bills the account, a number of credits comes with its dollar amount.
  const rate = useCreditRate();

  async function change(what: string, changes: CompetitorChangeInput): Promise<boolean> {
    setPending(what);
    setProblem(null);
    try {
      await changeCompetitor(competitor.id, changes);
      await watchlistChanged(queryClient);
      return true;
    } catch (error) {
      setProblem(problemMessage(error));
      return false;
    } finally {
      setPending(null);
    }
  }

  async function remove() {
    setPending('remove');
    setProblem(null);
    try {
      await removeCompetitor(competitor.id);
      // The page of a removed competitor has nothing to show, so the watchlist opens first.
      await navigate({ to: '/' });
      await watchlistChanged(queryClient);
    } catch (error) {
      setProblem(problemMessage(error));
      setPending(null);
      setConfirmingRemove(false);
    }
  }

  const intervals = INTERVAL_HOURS.includes(competitor.refreshIntervalHours)
    ? INTERVAL_HOURS
    : [...INTERVAL_HOURS, competitor.refreshIntervalHours].sort((a, b) => a - b);
  const paused = competitor.state === 'paused';
  const storeChanged = store.trim() !== '' && store.trim() !== (competitor.storeDomain ?? '');

  return (
    <div data-slot="competitor-settings" className="max-w-3xl space-y-10">
      {sample ? (
        <Alert id={reasonId} variant="info">
          <Info aria-hidden />
          <AlertDescription className="text-foreground">{SAMPLE_REASON}</AlertDescription>
        </Alert>
      ) : null}

      {problem ? <FieldError>{problem}</FieldError> : null}

      <section className="space-y-4">
        <SectionHeader title="Tracking" />
        <SettingRow
          label="Schedule"
          hint={
            cost
              ? `About ${formatCreditCost(cost.perRun, rate)} a refresh, which is ${formatCreditCost(Math.round((cost.perRun * HOURS_IN_30_DAYS) / competitor.refreshIntervalHours), rate)} a month at this schedule.`
              : 'How often its ads and products are read again.'
          }
        >
          <Select
            value={String(competitor.refreshIntervalHours)}
            disabled={sample || pending !== null}
            onValueChange={(value) => void change('schedule', { refreshIntervalHours: Number(value) })}
          >
            <SelectTrigger aria-label="Schedule" aria-describedby={describedBy} className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {intervals.map((hours) => (
                <SelectItem key={hours} value={String(hours)}>
                  {formatInterval(hours)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          label="Country"
          hint="The country its ads are read for. A new country loads its ads again from the start, which costs a first load."
        >
          <CountrySelect
            value={country}
            onChange={setCountry}
            disabled={sample || pending !== null}
            describedBy={describedBy}
            className="w-44"
          />
          {country !== competitor.country ? (
            <Button variant="outline" pending={pending === 'country'} onClick={() => void change('country', { country })}>
              Save country
            </Button>
          ) : null}
        </SettingRow>

        <SettingRow
          label="Store address"
          hint={
            competitor.storeDomain
              ? 'The store whose products and prices are read.'
              : 'This competitor is tracked by its ads alone. Add its store address to track its products and prices too.'
          }
        >
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(event: FormEvent) => {
              event.preventDefault();
              if (storeChanged) void change('store', { store: store.trim() });
            }}
          >
            <Input
              value={store}
              onChange={(event) => setStore(event.target.value)}
              placeholder="store.com"
              aria-label="Store address"
              aria-describedby={describedBy}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              disabled={sample || pending !== null}
              className="w-44"
            />
            {storeChanged ? (
              <Button type="submit" variant="outline" pending={pending === 'store'}>
                Save store
              </Button>
            ) : null}
          </form>
        </SettingRow>

        {competitor.state === 'needs_page' ? null : (
          <SettingRow
            label={paused ? 'Paused' : 'Pause'}
            hint={
              paused
                ? 'No refresh runs and no credits are used. Its history is kept.'
                : 'Pausing keeps its history, stops its refreshes and uses no credits.'
            }
          >
            <Button
              variant="outline"
              pending={pending === 'pause'}
              blockedReason={blocked}
              onClick={() => void change('pause', { paused: !paused })}
            >
              {paused ? 'Resume' : 'Pause'}
            </Button>
          </SettingRow>
        )}
      </section>

      <section className="space-y-4">
        <SectionHeader title="Remove" />
        <SettingRow
          label="Remove this competitor"
          hint="Its timeline, its ads and its product history are deleted with it."
        >
          <Button variant="destructive" blockedReason={blocked} onClick={() => setConfirmingRemove(true)}>
            Remove
          </Button>
        </SettingRow>
      </section>

      <Dialog open={confirmingRemove} onOpenChange={(open) => pending === null && setConfirmingRemove(open)}>
        <DialogContent role="alertdialog" showCloseButton={false} className="sm:max-w-md">
          <DialogHeader className="pr-0">
            <DialogTitle className="leading-snug">Remove {competitor.name}?</DialogTitle>
            <DialogDescription>
              Its timeline, its ads and its product history are deleted, and this cannot be undone. The credits it used
              stay on the usage page.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="ghost" disabled={pending !== null} onClick={() => setConfirmingRemove(false)}>
              Keep it
            </Button>
            <Button variant="destructive" pending={pending === 'remove'} onClick={() => void remove()}>
              Remove competitor
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
