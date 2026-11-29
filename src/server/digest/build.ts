// What a digest says. `buildDigest` reads the events that a workspace's
// competitors had after the last digest of a channel and returns them grouped
// by competitor, as lines with no wording yet. The email and the Slack message
// each turn the lines into text, so each can escape what a competitor wrote in
// the way its own format needs.
//
// A digest covers the events observed after `after` and up to `until`. The
// upper limit is the send time, so a digest that goes out a little late holds
// what the one on time would have held.

import { and, asc, eq, gt, inArray, lte } from 'drizzle-orm';
import type { Database } from '../db/client';
import { competitor, creative, product, timelineEvent } from '../db/schema';
import { listCompetitors } from '../tracker/competitors';

/** The most event lines a competitor gets. The rest are counted. */
export const MAX_LINES_PER_COMPETITOR = 10;

// How much of an ad's text names the ad, when it has no title.
const LABEL_LENGTH = 80;

const DAY_MS = 24 * 60 * 60 * 1000;

export type DigestLine =
  | { kind: 'started'; label: string; isRestart: boolean }
  | { kind: 'stopped'; label: string; ranDays: number | null }
  | { kind: 'price'; product: string; from: string; to: string; currency: string | null }
  | { kind: 'availability'; product: string; to: 'available' | 'out of stock' | 'removed' | 'unreadable' }
  | { kind: 'stale'; lastSuccessAt: number | null };

export interface DigestSection {
  competitorId: string;
  /** What the competitor is called. It came from a competitor's page, so it is untrusted text. */
  name: string;
  /** The competitor's timeline in the web app. */
  link: string;
  /** The stale line first, when there is one, then the events in the order they happened. */
  lines: DigestLine[];
  /** How many event lines the cap left out. */
  more: number;
}

export interface Digest {
  frequency: 'daily' | 'weekly';
  /** The time zone that dates in the digest are written in. */
  timeZone: string;
  after: number;
  until: number;
  sections: DigestSection[];
  /** The competitors whose stale line is in this digest. A send that succeeds marks them told about. */
  staleCompetitorIds: string[];
  /** How many events the digest covers, with the ones the cap left out. */
  eventCount: number;
}

export interface DigestInput {
  workspaceId: string;
  /** The address of the app. Every link starts with it. */
  appUrl: string;
  timeZone: string;
  frequency: 'daily' | 'weekly';
  /** The channel's watermark: events observed up to this time went out already. */
  after: number;
  /** The send time this digest is for. */
  until: number;
}

/** A piece of a line, and whether a competitor wrote it. */
export interface LinePart {
  text: string;
  untrusted: boolean;
}

/**
 * Makes text that a competitor wrote safe to put on a line: one line, no
 * control characters, no runs of space. Whether it is safe to put in a Slack
 * message is for the Slack message to say.
 */
export function plain(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this removes
  return text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function startOf(text: string): string {
  const clean = plain(text);
  if (clean.length <= LABEL_LENGTH) return clean;
  const cut = clean.slice(0, LABEL_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > LABEL_LENGTH / 2 ? cut.slice(0, lastSpace) : cut).trimEnd()}...`;
}

/** What names an ad in a digest: its title, or else the start of its text. */
function labelOf(row: { title: string | null; text: string | null; description: string | null }): string {
  for (const candidate of [row.title, row.text, row.description]) {
    const label = candidate ? startOf(candidate) : '';
    if (label !== '') return label;
  }
  return 'an ad with no text';
}

function availabilityOf(values: { available?: boolean | null; state?: string } | null | undefined) {
  if (values?.state === 'removed') return 'removed' as const;
  if (values?.state === 'unreadable') return 'unreadable' as const;
  return values?.available === false || values?.state === 'out_of_stock' ? ('out of stock' as const) : ('available' as const);
}

/** The link to a competitor's timeline. */
export function timelineLink(appUrl: string, competitorId: string): string {
  return `${appUrl.replace(/\/+$/, '')}/competitors/${encodeURIComponent(competitorId)}`;
}

/** A date such as `7 Nov 2026`, in the time zone. */
export function formatDay(time: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(time);
}

/** A date and a time such as `7 Nov 2026, 08:00`, in the time zone. */
export function formatMoment(time: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(time);
}

function ranFor(days: number | null): string {
  if (days === null) return '';
  if (days < 1) return ' after less than a day';
  return days === 1 ? ' after 1 day' : ` after ${days} days`;
}

/**
 * The words of a line, in parts, so a format can escape the parts a
 * competitor wrote and leave the rest alone.
 */
export function lineParts(line: DigestLine, timeZone: string): LinePart[] {
  const own = (text: string): LinePart => ({ text, untrusted: false });
  const theirs = (text: string): LinePart => ({ text, untrusted: true });
  switch (line.kind) {
    case 'started':
      return [own(line.isRestart ? 'Ad running again: ' : 'New ad: '), theirs(line.label)];
    case 'stopped':
      return [own(`Ad stopped${ranFor(line.ranDays)}: `), theirs(line.label)];
    case 'price':
      return [
        own('Price change: '),
        theirs(line.product),
        own(`, from ${line.from} to ${line.to}${line.currency ? ` ${line.currency}` : ''}`),
      ];
    case 'availability':
      return [own('Availability change: '), theirs(line.product), own(` is now ${line.to}`)];
    case 'stale':
      return [
        own(
          line.lastSuccessAt === null
            ? 'Not up to date. It has had no complete refresh yet.'
            : `Not up to date. The last complete refresh was on ${formatDay(line.lastSuccessAt, timeZone)}.`,
        ),
      ];
  }
}

/**
 * Builds the digest of a workspace for one channel, or returns null when
 * there is nothing to say: no event in the window and no competitor that
 * newly turned stale.
 *
 * A stale competitor gets a line when it was never told about, when it
 * refreshed completely since it was told about, or when the notice was made
 * after this channel's last digest, which is a notice that only another
 * channel has carried so far.
 */
export function buildDigest(db: Database, input: DigestInput): Digest | null {
  const { workspaceId, after, until } = input;

  const rows = db
    .select({
      event: timelineEvent,
      competitorName: competitor.name,
      // The whole row: a partial object of columns that can all be null is read as no row.
      creative,
      product,
    })
    .from(timelineEvent)
    .innerJoin(competitor, eq(competitor.id, timelineEvent.competitorId))
    .leftJoin(creative, eq(creative.id, timelineEvent.creativeId))
    .leftJoin(product, eq(product.id, timelineEvent.productId))
    .where(
      and(
        eq(timelineEvent.workspaceId, workspaceId),
        eq(timelineEvent.isBaseline, false),
        gt(timelineEvent.observedAt, after),
        lte(timelineEvent.observedAt, until),
      ),
    )
    .orderBy(asc(competitor.name), asc(timelineEvent.competitorId), asc(timelineEvent.happenedAt), asc(timelineEvent.id))
    .all();

  const sections = new Map<string, DigestSection & { events: number }>();
  const sectionOf = (competitorId: string, name: string): DigestSection & { events: number } => {
    let section = sections.get(competitorId);
    if (!section) {
      section = {
        competitorId,
        name: plain(name),
        link: timelineLink(input.appUrl, competitorId),
        lines: [],
        more: 0,
        events: 0,
      };
      sections.set(competitorId, section);
    }
    return section;
  };

  for (const row of rows) {
    const { event } = row;
    const section = sectionOf(event.competitorId, row.competitorName);
    section.events += 1;
    if (section.events > MAX_LINES_PER_COMPETITOR) {
      section.more += 1;
      continue;
    }
    const productName = plain(row.product?.title ?? row.product?.handle ?? 'a product');
    switch (event.type) {
      case 'creative_started':
        section.lines.push({
          kind: 'started',
          label: row.creative ? labelOf(row.creative) : 'an ad with no text',
          isRestart: event.isRestart,
        });
        break;
      case 'creative_stopped': {
        const startedAt = row.creative?.startedAt ?? null;
        section.lines.push({
          kind: 'stopped',
          label: row.creative ? labelOf(row.creative) : 'an ad with no text',
          ranDays: startedAt === null ? null : Math.max(0, Math.round((event.happenedAt - startedAt) / DAY_MS)),
        });
        break;
      }
      case 'price_changed': {
        const before = event.beforeValue as { lowestPrice?: string | null } | null;
        const afterValue = event.afterValue as { lowestPrice?: string | null; currency?: string | null } | null;
        section.lines.push({
          kind: 'price',
          product: productName,
          from: before?.lowestPrice ?? 'unknown',
          to: afterValue?.lowestPrice ?? 'unknown',
          currency: afterValue?.currency ?? null,
        });
        break;
      }
      case 'availability_changed':
        section.lines.push({
          kind: 'availability',
          product: productName,
          to: availabilityOf(event.afterValue as { available?: boolean | null; state?: string } | null),
        });
        break;
    }
  }

  // The stale competitors. The summary says whether the competitor is stale
  // by the same rule as the watchlist, so a digest and the watchlist agree.
  const stale = listCompetitors(db, workspaceId, until).filter((summary) => summary.isStale);
  const notified = new Map(
    stale.length === 0
      ? []
      : db
          .select({ id: competitor.id, staleNotifiedAt: competitor.staleNotifiedAt })
          .from(competitor)
          .where(
            and(
              eq(competitor.workspaceId, workspaceId),
              inArray(
                competitor.id,
                stale.map((summary) => summary.id),
              ),
            ),
          )
          .all()
          .map((row) => [row.id, row.staleNotifiedAt]),
  );
  const staleCompetitorIds: string[] = [];
  for (const summary of stale) {
    const told = notified.get(summary.id) ?? null;
    const needsNotice =
      told === null || (summary.lastSuccessAt !== null && summary.lastSuccessAt > told) || told > after;
    if (!needsNotice) continue;
    staleCompetitorIds.push(summary.id);
    const section = sectionOf(summary.id, summary.name);
    section.lines.unshift({ kind: 'stale', lastSuccessAt: summary.lastSuccessAt });
  }

  if (sections.size === 0) return null;
  const ordered = [...sections.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.competitorId.localeCompare(b.competitorId),
  );
  return {
    frequency: input.frequency,
    timeZone: input.timeZone,
    after,
    until,
    sections: ordered.map(({ events: _events, ...section }) => section),
    staleCompetitorIds,
    eventCount: rows.length,
  };
}
