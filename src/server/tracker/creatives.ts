// The stored creatives of a competitor: what a refresh writes when it has
// read a list, and what the web app reads back.
//
// A creative is in one of three states. `live` was in the last list of
// running creatives that showed it. `missing` was left out by a complete read
// of that list, and waits for the look at the creative itself that decides.
// `stopped` is confirmed, by that look or by the library's own list of
// stopped creatives.
//
// The library counts some creatives as versions of one creative, and gives
// them the same group id. Each of them is stored as a creative of its own.
// The readers at the end of this file put them together again: a list with
// one entry for each group, and the members of one group. A creative with no
// group id is a group of its own.

import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type {
  CreativeGroup,
  CreativeGroupListResponse,
  CreativeLink,
  CreativeMediaItem,
  CreativeSummary,
  CreativeVersionsResponse,
} from '../../shared/types';
import { byStart, startedBefore, versionCountOf } from '../../shared/versions';
import type { Database } from '../db/client';
import { competitor, creative, creativeLink, creativeMedia, mediaFile, product } from '../db/schema';
import type { Creative, CreativeList, CreativeState } from '../vexqo/types';
import { recordCreativeEvent } from './events';
import { classifyDestination, classifyLinks, normaliseDestination } from './links';
import { mediaSourcesOf, renewMediaSources } from './media';
import { productSummary, productSummaryColumns } from './products';
import { ownsCompetitor, stillRunning } from './queries';

type CompetitorRow = typeof competitor.$inferSelect;
type CreativeRow = typeof creative.$inferSelect;

/**
 * What the library says about a creative beyond its words and files. All of
 * it can change while the creative runs, so every read of a running creative
 * takes it over as that read gave it.
 */
function libraryFactsOf(seen: Creative) {
  return {
    versionCount: seen.versionCount,
    versionGroupId: seen.versionGroupId,
    format: seen.format,
    reachedCountries: seen.reachedCountries,
  };
}

/** When a list was read, and whether its run is the first load of the competitor. */
export interface Sighting {
  now: number;
  /** True while the first load is not done. Everything such a run writes is marked baseline. */
  baseline: boolean;
}

/**
 * Stores a creative that is seen for the first time, with its destinations
 * and a row for each of its files. The files themselves are fetched later in
 * the run, so each row starts as `missing`.
 */
function addCreative(
  tx: Database,
  tracked: CompetitorRow,
  seen: Creative,
  state: CreativeState,
  at: Sighting,
): string {
  const { id } = tx
    .insert(creative)
    .values({
      competitorId: tracked.id,
      workspaceId: tracked.workspaceId,
      libraryId: seen.libraryId,
      state,
      startedAt: seen.startedAt,
      // The library gives an end time for a running creative too, so it is
      // kept only for one that the library lists as stopped.
      stoppedAt: state === 'stopped' ? seen.endedAt : null,
      stoppedSource: state === 'stopped' ? 'library' : null,
      firstSeenAt: at.now,
      lastSeenAt: at.now,
      text: seen.text,
      title: seen.title,
      description: seen.description,
      callToAction: seen.callToAction,
      platforms: seen.platforms,
      ...libraryFactsOf(seen),
      isBaseline: at.baseline,
    })
    .returning({ id: creative.id })
    .get();

  const links = classifyLinks(seen.links, tracked.storeDomain);
  if (links.length > 0) {
    tx.insert(creativeLink)
      .values(links.map((link, position) => ({ creativeId: id, position, destinationUrl: link.url, kind: link.kind })))
      .run();
  }

  const files = mediaSourcesOf(seen.media);
  if (files.length > 0) {
    tx.insert(creativeMedia)
      .values(files.map((file) => ({ creativeId: id, ...file, state: 'missing' as const })))
      .run();
  }
  return id;
}

/**
 * Gives every stored link of a competitor the kind that the rule in links.ts
 * and the competitor's store address give it now, and returns how many links
 * it changed. A link is stored with the kind it had on the day it was read,
 * under the rule and the store address of that day. Only a link whose kind
 * differs is written. One that is no product link any more loses its product.
 * One that became a product link gets its product from the next refresh.
 *
 * It asks the data source nothing.
 */
export function reclassifyLinks(tx: Database, tracked: Pick<CompetitorRow, 'id' | 'storeDomain'>): number {
  const stored = tx
    .select({ id: creativeLink.id, url: creativeLink.destinationUrl, kind: creativeLink.kind })
    .from(creativeLink)
    .innerJoin(creative, eq(creative.id, creativeLink.creativeId))
    .where(eq(creative.competitorId, tracked.id))
    .all();

  let changed = 0;
  for (const link of stored) {
    const kind = classifyDestination(link.url, tracked.storeDomain);
    if (kind === link.kind) continue;
    tx.update(creativeLink)
      .set(kind === 'product' ? { kind } : { kind, productId: null })
      .where(eq(creativeLink.id, link.id))
      .run();
    changed += 1;
  }
  return changed;
}

/**
 * Stores what a read of the running creatives returned.
 *
 * A creative that is new gets a start event, dated by the library. One that
 * was stopped and runs again gets a start event marked as a restart, dated
 * now, because the library keeps the date of its first start. When the read
 * is complete, every stored running creative that it left out becomes
 * `missing`. A read that is not complete can show what runs, and never what
 * is gone.
 *
 * It also takes over the page's name and profile address as the read gave
 * them, and what the library says about the page when the read brought it. A
 * read that brought none leaves what is stored.
 */
export function storeLiveRead(tx: Database, tracked: CompetitorRow, read: CreativeList, at: Sighting): void {
  const stored = new Map(
    tx
      .select({ id: creative.id, libraryId: creative.libraryId, state: creative.state })
      .from(creative)
      .where(eq(creative.competitorId, tracked.id))
      .all()
      .map((row) => [row.libraryId, row]),
  );
  const withUnstoredFiles = new Set(
    tx
      .selectDistinct({ creativeId: creativeMedia.creativeId })
      .from(creativeMedia)
      .innerJoin(creative, eq(creative.id, creativeMedia.creativeId))
      .where(and(eq(creative.competitorId, tracked.id), eq(creativeMedia.state, 'missing')))
      .all()
      .map((row) => row.creativeId),
  );
  const event = { competitorId: tracked.id, workspaceId: tracked.workspaceId, observedAt: at.now };

  const seen = new Set<string>();
  for (const found of read.creatives) {
    seen.add(found.libraryId);
    const known = stored.get(found.libraryId);

    if (!known) {
      const creativeId = addCreative(tx, tracked, found, 'live', at);
      recordCreativeEvent(tx, {
        ...event,
        creativeId,
        type: 'creative_started',
        happenedAt: found.startedAt ?? at.now,
        isBaseline: at.baseline,
      });
      continue;
    }

    tx.update(creative)
      .set({
        state: 'live',
        lastSeenAt: at.now,
        missingSince: null,
        stillRunningLookups: 0,
        ...libraryFactsOf(found),
        ...(known.state === 'stopped' ? { stoppedAt: null, stoppedSource: null } : {}),
      })
      .where(eq(creative.id, known.id))
      .run();
    if (known.state === 'stopped') {
      recordCreativeEvent(tx, {
        ...event,
        creativeId: known.id,
        type: 'creative_started',
        happenedAt: at.now,
        isBaseline: at.baseline,
        isRestart: true,
      });
    }
    if (withUnstoredFiles.has(known.id)) renewMediaSources(tx, known.id, found.media);
  }

  if (read.complete) {
    for (const known of stored.values()) {
      if (known.state === 'stopped' || seen.has(known.libraryId)) continue;
      tx.update(creative)
        .set({ state: 'missing', missingSince: sql`coalesce(${creative.missingSince}, ${at.now})` })
        .where(eq(creative.id, known.id))
        .run();
    }
  }

  const pageName = read.creatives.find((found) => found.pageName !== null)?.pageName;
  // The web app shows the profile address as a link, so only a web address is kept.
  const pageProfileUrl = read.creatives.find(
    (found) => found.pageProfileUrl !== null && normaliseDestination(found.pageProfileUrl) !== null,
  )?.pageProfileUrl;
  if (pageName || pageProfileUrl || read.pageDetails) {
    tx.update(competitor)
      .set({
        ...(pageName ? { pageName } : {}),
        ...(pageProfileUrl ? { pageProfileUrl } : {}),
        ...(read.pageDetails ? { pageDetails: read.pageDetails, pageDetailsReadAt: at.now } : {}),
      })
      .where(eq(competitor.id, tracked.id))
      .run();
  }
}

/**
 * Stores what a read of the stopped creatives returned: each one the
 * competitor does not have yet, as stopped at the library's own end date,
 * with a start and a stop event at the library's dates. It is part of the
 * first load, so all of it is baseline. A creative the competitor has already
 * is left as it is.
 */
export function storeStoppedRead(tx: Database, tracked: CompetitorRow, read: CreativeList, now: number): void {
  const known = new Set(
    tx
      .select({ libraryId: creative.libraryId })
      .from(creative)
      .where(eq(creative.competitorId, tracked.id))
      .all()
      .map((row) => row.libraryId),
  );
  const event = { competitorId: tracked.id, workspaceId: tracked.workspaceId, observedAt: now, isBaseline: true };

  for (const found of read.creatives) {
    if (known.has(found.libraryId)) continue;
    const creativeId = addCreative(tx, tracked, found, 'stopped', { now, baseline: true });
    recordCreativeEvent(tx, { ...event, creativeId, type: 'creative_started', happenedAt: found.startedAt ?? now });
    recordCreativeEvent(tx, { ...event, creativeId, type: 'creative_stopped', happenedAt: found.endedAt ?? now });
  }
}

/**
 * Records that a refresh found a creative stopped, dated now. The library's
 * date is not used: a creative that is gone from the library has none, and
 * the day the app noticed is the day the user is told about.
 */
export function recordObservedStop(
  tx: Database,
  stopped: Pick<CreativeRow, 'id' | 'competitorId' | 'workspaceId'>,
  at: Sighting,
): void {
  tx.update(creative)
    .set({ state: 'stopped', stoppedAt: at.now, stoppedSource: 'observed', missingSince: null })
    .where(eq(creative.id, stopped.id))
    .run();
  recordCreativeEvent(tx, {
    competitorId: stopped.competitorId,
    workspaceId: stopped.workspaceId,
    creativeId: stopped.id,
    type: 'creative_stopped',
    happenedAt: at.now,
    observedAt: at.now,
    isBaseline: at.baseline,
  });
}

// SQLite takes a limited number of values in one statement.
const IDS_PER_STATEMENT = 500;

/** The address this app serves a stored file at. */
function mediaAddress(hash: string): string {
  return `/api/media/${hash}`;
}

/**
 * Turns stored creatives into the shape the web app receives, each with its
 * files and its destinations, and each destination with the product it leads
 * to. The order of `rows` is kept.
 */
export function creativeSummaries(db: Database, rows: CreativeRow[]): CreativeSummary[] {
  const media = new Map<string, CreativeMediaItem[]>();
  const links = new Map<string, CreativeLink[]>();

  for (let start = 0; start < rows.length; start += IDS_PER_STATEMENT) {
    const ids = rows.slice(start, start + IDS_PER_STATEMENT).map((row) => row.id);

    const files = db
      .select({
        creativeId: creativeMedia.creativeId,
        position: creativeMedia.position,
        role: creativeMedia.role,
        state: creativeMedia.state,
        hash: creativeMedia.mediaHash,
        contentType: mediaFile.contentType,
      })
      .from(creativeMedia)
      .leftJoin(mediaFile, eq(mediaFile.hash, creativeMedia.mediaHash))
      .where(inArray(creativeMedia.creativeId, ids))
      .orderBy(asc(creativeMedia.creativeId), asc(creativeMedia.position))
      .all();
    // The still of a video is stored as a file of its own, at the video's place.
    const posters = new Map(
      files.filter((file) => file.role === 'poster').map((file) => [`${file.creativeId} ${file.position}`, file.hash]),
    );
    for (const file of files) {
      if (file.role === 'poster') continue;
      const poster = file.role === 'video' ? posters.get(`${file.creativeId} ${file.position}`) : null;
      const items = media.get(file.creativeId) ?? [];
      items.push({
        kind: file.role,
        state: file.state,
        url: file.hash === null ? null : mediaAddress(file.hash),
        contentType: file.contentType,
        posterUrl: poster ? mediaAddress(poster) : null,
      });
      media.set(file.creativeId, items);
    }

    const destinations = db
      .select({
        creativeId: creativeLink.creativeId,
        url: creativeLink.destinationUrl,
        kind: creativeLink.kind,
        product: productSummaryColumns,
      })
      .from(creativeLink)
      .leftJoin(product, eq(product.id, creativeLink.productId))
      .where(inArray(creativeLink.creativeId, ids))
      .orderBy(asc(creativeLink.creativeId), asc(creativeLink.position))
      .all();
    for (const { creativeId, url, kind, product: linked } of destinations) {
      const items = links.get(creativeId) ?? [];
      items.push({ url, kind, product: linked && productSummary(linked) });
      links.set(creativeId, items);
    }
  }

  return rows.map((row) => ({
    id: row.id,
    libraryId: row.libraryId,
    // A creative that waits for its lookup has no confirmed stop, so it still counts as running.
    state: row.state === 'stopped' ? 'stopped' : 'live',
    startedAt: row.startedAt,
    stoppedAt: row.stoppedAt,
    stoppedSource: row.stoppedSource,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    text: row.text,
    title: row.title,
    description: row.description,
    callToAction: row.callToAction,
    platforms: row.platforms,
    versionCount: row.versionCount,
    versionGroupId: row.versionGroupId,
    format: row.format,
    reachedCountries: row.reachedCountries,
    isBaseline: row.isBaseline,
    media: media.get(row.id) ?? [],
    links: links.get(row.id) ?? [],
  }));
}

/** The condition that picks the creatives of one state, or nothing for every state. */
function inState(state: CreativeSummary['state'] | undefined) {
  return state === undefined ? undefined : state === 'stopped' ? eq(creative.state, 'stopped') : stillRunning;
}

/**
 * The creatives of one competitor of a workspace, the ones that started last
 * first: all of them, or only those that run or only those that stopped.
 * Null when the workspace has no competitor with this id.
 */
export function listCreatives(
  db: Database,
  workspaceId: string,
  competitorId: string,
  state?: CreativeSummary['state'],
): CreativeSummary[] | null {
  if (!ownsCompetitor(db, workspaceId, competitorId)) return null;

  const rows = db
    .select()
    .from(creative)
    .where(and(eq(creative.workspaceId, workspaceId), eq(creative.competitorId, competitorId), inState(state)))
    .orderBy(sql`${creative.startedAt} DESC NULLS LAST`, asc(creative.libraryId))
    .all();
  return creativeSummaries(db, rows);
}

/** The most members one read of a group returns. */
export const VERSION_MEMBERS_CAP = 100;

/** What putting creatives into their groups needs of a creative. */
export interface VersionMember {
  id: string;
  libraryId: string;
  /** A creative that waits for its lookup counts as running, as everywhere. */
  state: 'live' | 'missing' | 'stopped';
  startedAt: number | null;
  versionGroupId: string | null;
  versionCount: number | null;
}

/**
 * Puts the creatives of one competitor into their groups. There is one entry
 * for each group that has a member in the state asked for, led by the member
 * in that state that started first, with every member of the group beside
 * it, whatever its state. The groups whose lead started last come first.
 * `creativesTotal` is how many creatives are in the state asked for.
 *
 * The sample set is grouped by this too, so both answer by one rule.
 */
export function groupByVersion<Member extends VersionMember>(
  all: Member[],
  state?: CreativeSummary['state'],
): { groups: { lead: Member; members: Member[] }[]; creativesTotal: number } {
  // A creative with no group is a group of its own, under a key no group id can be.
  const byKey = new Map<string, Member[]>();
  for (const member of all) {
    const key = member.versionGroupId === null ? `creative ${member.id}` : `group ${member.versionGroupId}`;
    const members = byKey.get(key);
    if (members) members.push(member);
    else byKey.set(key, [member]);
  }

  const listed = (member: Member) => state === undefined || (member.state === 'stopped') === (state === 'stopped');
  const groups: { lead: Member; members: Member[] }[] = [];
  let creativesTotal = 0;
  for (const members of byKey.values()) {
    const inList = members.filter(listed);
    creativesTotal += inList.length;
    const lead = inList.reduce<Member | null>(
      (first, member) => (first === null || startedBefore(member, first) ? member : first),
      null,
    );
    if (lead) groups.push({ lead, members });
  }
  // The group whose lead started last is on top, and one whose lead has no start date is at the end.
  groups.sort(({ lead: a }, { lead: b }) => {
    if (a.startedAt === b.startedAt) return byStart(a, b);
    if (a.startedAt === null) return 1;
    if (b.startedAt === null) return -1;
    return b.startedAt - a.startedAt;
  });
  return { groups, creativesTotal };
}

/**
 * The members of the group of one creative, in the order they started, with
 * the creative itself among them. A creative with no group is alone in it.
 * Null when `all` holds no creative with this id.
 */
export function versionGroupOf<Member extends VersionMember>(all: Member[], creativeId: string): Member[] | null {
  const asked = all.find((member) => member.id === creativeId);
  if (!asked) return null;
  if (asked.versionGroupId === null) return [asked];
  return all.filter((member) => member.versionGroupId === asked.versionGroupId).sort(byStart);
}

/** Every creative of a competitor, as grouping needs it. It is read for all of them, so it is little. */
function versionMembers(db: Database, workspaceId: string, competitorId: string): VersionMember[] {
  return db
    .select({
      id: creative.id,
      libraryId: creative.libraryId,
      state: creative.state,
      startedAt: creative.startedAt,
      versionGroupId: creative.versionGroupId,
      versionCount: creative.versionCount,
    })
    .from(creative)
    .where(and(eq(creative.workspaceId, workspaceId), eq(creative.competitorId, competitorId)))
    .all();
}

/** The full rows of some creatives, as summaries in the order of `ids`. */
function summariesOf(db: Database, ids: string[]): CreativeSummary[] {
  const rows = new Map<string, CreativeRow>();
  for (let start = 0; start < ids.length; start += IDS_PER_STATEMENT) {
    const found = db
      .select()
      .from(creative)
      .where(inArray(creative.id, ids.slice(start, start + IDS_PER_STATEMENT)))
      .all();
    for (const row of found) rows.set(row.id, row);
  }
  return creativeSummaries(
    db,
    ids.flatMap((id) => rows.get(id) ?? []),
  );
}

/**
 * The creatives of one competitor of a workspace with the versions of a
 * creative put together, as `groupByVersion` does it. Null when the workspace
 * has no competitor with this id.
 *
 * Only the leads are read in full, so a competitor with hundreds of versions
 * answers with as many creatives as it has groups.
 */
export function listCreativeGroups(
  db: Database,
  workspaceId: string,
  competitorId: string,
  state?: CreativeSummary['state'],
): CreativeGroupListResponse | null {
  if (!ownsCompetitor(db, workspaceId, competitorId)) return null;

  const { groups, creativesTotal } = groupByVersion(versionMembers(db, workspaceId, competitorId), state);
  const leads = summariesOf(
    db,
    groups.map((group) => group.lead.id),
  );
  return {
    groups: groups.flatMap(({ members }, index): CreativeGroup | never[] => {
      const lead = leads[index];
      return lead ? { lead, storedMembers: members.length, versionCount: versionCountOf(members) } : [];
    }),
    creativesTotal,
  };
}

/**
 * The group of one creative of one competitor of a workspace: its stored
 * members in the order they started, running and stopped, with the creative
 * itself among them. Null when the workspace has no such competitor, and when
 * the creative is none of that competitor.
 */
export function creativeVersions(
  db: Database,
  workspaceId: string,
  competitorId: string,
  creativeId: string,
): CreativeVersionsResponse | null {
  const members = versionGroupOf(versionMembers(db, workspaceId, competitorId), creativeId);
  if (!members) return null;
  return {
    members: summariesOf(
      db,
      members.slice(0, VERSION_MEMBERS_CAP).map((member) => member.id),
    ),
    storedMembers: members.length,
    versionCount: versionCountOf(members),
  };
}
