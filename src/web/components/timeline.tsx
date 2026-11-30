// The timeline of one competitor: what its ads and its products did, by day,
// the newest day first. The entries of the first load are what was there
// before the app started to watch, so they sit under one group at the end and
// do not crowd out the changes a refresh found.
//
// Meta's library counts some ads as versions of one ad. Each version has its
// own entry on the server. The entries of one day about versions of one ad
// show as one entry here, with the count and the version that started first.
// The day is the day in the browser's time zone, so this is done here, over
// every entry loaded so far: when an older page loads, its entries join the
// ones of the same day, and the count is right from then on.
//
// The timeline can be narrowed to one kind of entry. The page that shows it
// holds the choice and asks the server for the entries of that kind, so the
// choice covers the whole history and not only the pages read so far.

import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ListFilter,
  type LucideIcon,
  PackageCheck,
  PackageX,
  Play,
  RotateCcw,
  Square,
  Tag,
} from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import type {
  CreativeSummary,
  ProductChange,
  ProductState,
  TimelineEntry,
  TimelineEventType,
} from '../../shared/types';
import { startedBefore } from '../../shared/versions';
import { cn } from '../lib/cn';
import { countOf, dayKey, formatDay, formatPrice, formatTime, productLabel, safeHref } from '../lib/format';
import { CreativeLinks, CreativeMedia, CreativeThumbButton, creativeName, runSummary } from './creative-card';
import { CreativeDetailDialog } from './creative-detail';
import { EmptyState } from './empty-state';
import { Button } from './ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';

/**
 * An entry as the timeline shows it: an entry of the server, or the entries
 * of one day about versions of one ad as one. Such an entry is the entry of
 * the version that started first.
 */
export interface ShownEntry extends TimelineEntry {
  /** How many entries this one stands for. One for an entry that stands for itself. */
  versions: number;
}

/** The entries of one day, the newest first. */
interface DayGroup {
  /** The day as `YYYY-MM-DD`, in the browser's time zone. */
  key: string;
  /** A moment of the day, to write its date from. */
  at: number;
  entries: ShownEntry[];
}

interface GroupedTimeline {
  /** The changes a refresh found, by day, the newest day first. */
  days: DayGroup[];
  /** The entries of the first load, by day, the newest day first. */
  baseline: DayGroup[];
  /** How many entries the first load shows, with the versions of one ad on one day as one. */
  baselineCount: number;
}

/**
 * Puts the entries of one day about versions of one ad together, each kind
 * of entry by itself. The one entry stands where the newest of them stood.
 * An entry about an ad with no group stays as it is, and so does one about a
 * product.
 */
function mergeVersions(entries: TimelineEntry[]): ShownEntry[] {
  const shown: ShownEntry[] = [];
  const places = new Map<string, number>();
  for (const entry of entries) {
    const group = entry.creative?.versionGroupId ?? null;
    const key = `${entry.type} ${entry.isRestart ? 'restart' : 'first'} ${group}`;
    const place = group === null ? undefined : places.get(key);
    const held = place === undefined ? undefined : shown[place];
    if (place === undefined || !held?.creative || !entry.creative) {
      if (group !== null) places.set(key, shown.length);
      shown.push({ ...entry, versions: 1 });
      continue;
    }
    const lead = startedBefore(entry.creative, held.creative) ? entry : held;
    shown[place] = { ...lead, versions: held.versions + 1 };
  }
  return shown;
}

function byDay(entries: TimelineEntry[]): DayGroup[] {
  const days: { key: string; at: number; entries: TimelineEntry[] }[] = [];
  for (const entry of entries) {
    const key = dayKey(entry.happenedAt);
    const last = days.at(-1);
    if (last && last.key === key) last.entries.push(entry);
    else days.push({ key, at: entry.happenedAt, entries: [entry] });
  }
  return days.map((day) => ({ ...day, entries: mergeVersions(day.entries) }));
}

function shownCount(groups: DayGroup[]): number {
  return groups.reduce((sum, group) => sum + group.entries.length, 0);
}

/**
 * Sorts the entries newest first and splits them in two: the changes a
 * refresh found, and the entries of the first load. Each part is grouped by
 * the day an entry happened on.
 */
export function groupTimeline(entries: TimelineEntry[]): GroupedTimeline {
  const sorted = [...entries].sort((a, b) => b.happenedAt - a.happenedAt);
  const baseline = byDay(sorted.filter((entry) => entry.isBaseline));
  return {
    days: byDay(sorted.filter((entry) => !entry.isBaseline)),
    baseline,
    baselineCount: shownCount(baseline),
  };
}

/** What a timeline is narrowed to: every entry, or the entries of one kind. */
export type KindFilter = 'all' | TimelineEventType;

const KIND_LABELS: Record<KindFilter, string> = {
  all: 'All changes',
  creative_started: 'Ad starts',
  creative_stopped: 'Ad stops',
  price_changed: 'Price changes',
  availability_changed: 'Availability changes',
};

const STATE_WORDS: Record<ProductState, string> = {
  available: 'In stock',
  out_of_stock: 'Out of stock',
  removed: 'Removed from store',
  unreadable: 'Could not be read',
  not_shopify: 'Not a Shopify product',
  unknown: 'Not checked yet',
};

interface EntryLook {
  label: string;
  icon: LucideIcon;
  /** The tint of the icon. The label says the same in words. */
  tint: string;
}

function lookOf(entry: TimelineEntry): EntryLook {
  if (entry.type === 'creative_started') {
    return entry.isRestart
      ? { label: 'Ad restarted', icon: RotateCcw, tint: 'bg-success/15 text-success' }
      : { label: 'Ad started', icon: Play, tint: 'bg-success/15 text-success' };
  }
  if (entry.type === 'creative_stopped') {
    return { label: 'Ad stopped', icon: Square, tint: 'bg-foreground/10 text-muted-foreground' };
  }
  if (entry.type === 'price_changed') {
    return { label: 'Price changed', icon: Tag, tint: 'bg-info/15 text-info' };
  }
  const back = entry.change?.after.state === 'available';
  return {
    label: 'Availability changed',
    icon: back ? PackageCheck : PackageX,
    tint: back ? 'bg-success/15 text-success' : 'bg-warning/20 text-warning-foreground dark:text-warning',
  };
}

const VALUE_CLASS = 'rounded px-1.5 py-0.5 font-mono text-xs font-semibold tabular-nums';

/** What a product was and what it is now, as "before → after". The new value says in words and by an arrow which way it went. */
function ChangeValues({ entry, change }: { entry: TimelineEntry; change: ProductChange }) {
  let before: string;
  let after: string;
  let direction: 'up' | 'down' | 'same' = 'same';
  let afterTint = 'bg-muted text-foreground';

  if (entry.type === 'price_changed') {
    before = formatPrice(change.before.lowestPrice, change.before.currency);
    after = formatPrice(change.after.lowestPrice, change.after.currency);
    const was = Number(change.before.lowestPrice);
    const is = Number(change.after.lowestPrice);
    if (Number.isFinite(was) && Number.isFinite(is) && was !== is) direction = is < was ? 'down' : 'up';
    if (direction === 'down') afterTint = 'bg-success/20 text-success';
    if (direction === 'up') afterTint = 'bg-warning/20 text-warning-foreground dark:text-warning';
  } else {
    before = STATE_WORDS[change.before.state ?? 'unknown'];
    after = STATE_WORDS[change.after.state ?? 'unknown'];
    if (change.after.state === 'available') afterTint = 'bg-success/20 text-success';
    else if (change.after.state === 'removed') afterTint = 'bg-destructive/15 text-destructive';
    else afterTint = 'bg-warning/20 text-warning-foreground dark:text-warning';
  }

  const Direction = direction === 'down' ? ArrowDown : direction === 'up' ? ArrowUp : null;
  return (
    <div data-slot="change-values" className="flex flex-wrap items-center gap-1.5">
      <span data-slot="value-before" className="font-mono text-xs text-muted-foreground tabular-nums">
        <span className="sr-only">Before: </span>
        {before}
      </span>
      <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
      <span data-slot="value-after" className={cn(VALUE_CLASS, 'inline-flex items-center gap-1', afterTint)}>
        <span className="sr-only">After: </span>
        {Direction ? <Direction className="size-3" aria-hidden /> : null}
        {after}
        {direction === 'same' ? null : <span className="sr-only">{direction === 'down' ? ', lower' : ', higher'}</span>}
      </span>
    </div>
  );
}

function CreativeEntry({
  creative,
  now,
  onOpen,
}: {
  creative: CreativeSummary;
  now: number;
  onOpen: (creative: CreativeSummary) => void;
}) {
  const name = creativeName(creative);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <button
        type="button"
        onClick={() => onOpen(creative)}
        aria-label={`View ad: ${name}`}
        className="group/open flex min-w-0 cursor-pointer items-start gap-3 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <CreativeMedia
          item={creative.media[0]}
          alt={`Ad image: ${name}`}
          className="size-16 shrink-0 rounded-md border border-border sm:size-20"
        />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium group-hover/open:underline">{creative.title ?? 'Ad with no title'}</span>
          {creative.text ? <span className="line-clamp-2 text-muted-foreground">{creative.text}</span> : null}
          <span className="text-xs text-muted-foreground">{runSummary(creative, now)}</span>
        </span>
      </button>
      <CreativeLinks creative={creative} />
    </div>
  );
}

function ProductEntry({ entry, onOpen }: { entry: TimelineEntry; onOpen: (creative: CreativeSummary) => void }) {
  const { product, change, linkedCreatives } = entry;
  if (!product) return null;
  const href = safeHref(product.url);
  const name = productLabel(product);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {href ? (
          <a href={href} target="_blank" rel="noreferrer" className="font-medium underline-offset-4 hover:underline">
            {name}
          </a>
        ) : (
          <span className="font-medium">{name}</span>
        )}
        {change ? <ChangeValues entry={entry} change={change} /> : null}
      </div>
      {linkedCreatives.length > 0 ? (
        <div data-slot="linked-creatives" className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {linkedCreatives.length === 1 ? 'The ad that links to it' : `The ${linkedCreatives.length} ads that link to it`}
          </span>
          {linkedCreatives.map((creative) => (
            <CreativeThumbButton key={creative.id} creative={creative} onOpen={onOpen} className="size-10" />
          ))}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">No ad links to it now.</p>
      )}
    </div>
  );
}

function Entry({
  entry,
  now,
  mayGrow,
  onOpen,
}: {
  entry: ShownEntry;
  now: number;
  /** True when an older page can still hold entries that belong to this one. */
  mayGrow: boolean;
  onOpen: (creative: CreativeSummary) => void;
}) {
  const look = lookOf(entry);
  const Icon = look.icon;
  const label =
    entry.versions > 1
      ? `${look.label}, ${countOf(entry.versions, 'version')}${mayGrow ? ' so far' : ''}`
      : look.label;
  return (
    <li data-slot="timeline-entry" data-entry-type={entry.type} className="flex gap-3 px-4 py-3 text-sm">
      <span className={cn('mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full', look.tint)}>
        <Icon className="size-3.5" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{label}</span>
          {/* The library dates a start or an end by its day. Only a change a refresh found has a time of day. */}
          {entry.happenedAt === entry.observedAt ? (
            <time dateTime={new Date(entry.happenedAt).toISOString()} className="text-xs text-muted-foreground">
              {formatTime(entry.happenedAt)}
            </time>
          ) : null}
        </div>
        {entry.creative ? (
          <CreativeEntry creative={entry.creative} now={now} onOpen={onOpen} />
        ) : (
          <ProductEntry entry={entry} onOpen={onOpen} />
        )}
      </div>
    </li>
  );
}

function Day({
  group,
  now,
  mayGrow,
  onOpen,
}: {
  group: DayGroup;
  now: number;
  /** True for the oldest day that is loaded while older entries are left to load. */
  mayGrow: boolean;
  onOpen: (creative: CreativeSummary) => void;
}) {
  const headingId = useId();
  return (
    <section data-slot="timeline-day" data-day={group.key} aria-labelledby={headingId}>
      <h3
        id={headingId}
        className="border-b border-border bg-foreground/[0.03] px-4 py-2 text-xs font-medium tracking-wide text-muted-foreground uppercase"
      >
        {formatDay(group.at)}
      </h3>
      <ol className="divide-y divide-border border-b border-border">
        {group.entries.map((entry) => (
          <Entry key={entry.id} entry={entry} now={now} mayGrow={mayGrow} onOpen={onOpen} />
        ))}
      </ol>
    </section>
  );
}

interface TimelineProps {
  /** The competitor the entries are of. The detail of an ad reads the versions of that ad by it. */
  competitorId: string;
  /** The entries loaded so far, in any order. With a `kind` other than `all`, they are of that kind already. */
  entries: TimelineEntry[];
  /** The time the run of a live ad is counted to, in milliseconds since 1970. */
  now: number;
  /** What the entries are narrowed to. The one who renders the timeline reads the entries of that kind. */
  kind?: KindFilter;
  /** Called with the kind the user picks. Without it the choice is not shown. */
  onKindChange?: (kind: KindFilter) => void;
  /** True while the entries of a newly picked kind are on their way, and the ones shown are of the kind before. */
  changingKind?: boolean;
  /** Whether the server has a page after the ones loaded. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onLoadMore?: () => void;
}

export function Timeline({
  competitorId,
  entries,
  now,
  kind = 'all',
  onKindChange,
  changingKind = false,
  hasMore = false,
  loadingMore = false,
  onLoadMore,
}: TimelineProps) {
  const [baselineOpen, setBaselineOpen] = useState(false);
  const [opened, setOpened] = useState<CreativeSummary | null>(null);
  const baselineId = useId();

  const grouped = useMemo(() => groupTimeline(entries), [entries]);
  const empty = entries.length === 0;
  const shown = shownCount(grouped.days) + grouped.baselineCount;
  // An older page can hold more entries of the oldest day that is loaded, and of no other day.
  const openDay = useMemo(
    () => (hasMore && entries.length > 0 ? dayKey(Math.min(...entries.map((entry) => entry.happenedAt))) : null),
    [hasMore, entries],
  );

  const loadMore =
    hasMore && onLoadMore ? (
      <Button variant="outline" size="sm" pending={loadingMore} onClick={onLoadMore}>
        Load older entries
      </Button>
    ) : null;

  return (
    <div
      data-slot="timeline"
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          {onKindChange ? (
            <Select value={kind} onValueChange={(value) => onKindChange(value as KindFilter)}>
              <SelectTrigger size="sm" aria-label="Show">
                <ListFilter className="text-muted-foreground" aria-hidden />
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                {(Object.keys(KIND_LABELS) as KindFilter[]).map((value) => (
                  <SelectItem key={value} value={value}>
                    {KIND_LABELS[value]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <span data-slot="timeline-count" className="text-sm text-muted-foreground">
            {countOf(shown, 'entry', 'entries')}
            {hasMore ? ' loaded' : ''}
          </span>
        </div>
      </div>

      {/* Every row ends on a line. The last one would double the card's own border, so it is pulled under it. */}
      <div
        aria-busy={changingKind || undefined}
        className={cn('-mb-px flex flex-col transition-opacity', changingKind && 'opacity-60')}
      >
        {empty ? (
          kind === 'all' ? (
            <EmptyState
              variant="plain"
              title="No changes yet"
              description="New ads, stopped ads and product changes show here after the next refresh."
              action={loadMore}
            />
          ) : (
            <EmptyState
              kind="filtered"
              variant="plain"
              title="No entries of this kind"
              description={`The filter is set to "${KIND_LABELS[kind]}", and the timeline has no such entry.`}
              action={
                onKindChange ? (
                  <Button variant="outline" size="sm" onClick={() => onKindChange('all')}>
                    Show all changes
                  </Button>
                ) : null
              }
            />
          )
        ) : null}

        {grouped.days.map((group) => (
          <Day key={group.key} group={group} now={now} mayGrow={group.key === openDay} onOpen={setOpened} />
        ))}

        {!empty && grouped.days.length === 0 && grouped.baselineCount > 0 && kind === 'all' ? (
          <p className="border-b border-border px-4 py-3 text-sm text-muted-foreground">
            No refresh has found a change yet. What was there when this competitor was added is below.
          </p>
        ) : null}

        {grouped.baselineCount > 0 ? (
          <section data-slot="timeline-baseline">
            <button
              type="button"
              aria-expanded={baselineOpen}
              aria-controls={baselineOpen ? baselineId : undefined}
              onClick={() => setBaselineOpen((open) => !open)}
              className="flex w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-0.5 border-b border-border px-4 py-3 text-left text-sm outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.03]"
            >
              {baselineOpen ? (
                <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              ) : (
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              )}
              <span className="font-medium">Loaded when added</span>
              <span className="text-muted-foreground">{countOf(grouped.baselineCount, 'entry', 'entries')}</span>
              <span className="w-full pl-6 text-xs text-muted-foreground">
                What was already there before the first refresh, by the Ad Library's own dates.
              </span>
            </button>
            {baselineOpen ? (
              <div id={baselineId}>
                {grouped.baseline.map((group) => (
                  <Day key={group.key} group={group} now={now} mayGrow={group.key === openDay} onOpen={setOpened} />
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {!empty && loadMore ? <div className="flex justify-center border-b border-border p-3">{loadMore}</div> : null}
      </div>

      <CreativeDetailDialog
        competitorId={competitorId}
        creative={opened}
        now={now}
        onClose={() => setOpened(null)}
      />
    </div>
  );
}
