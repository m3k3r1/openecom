// The creatives that the library counts as versions of one creative: how the
// list of a competitor's creatives puts them together, and what the read of
// one group returns.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type RawCreativeSpec, type RawRecord, rawCreative } from '../../../test/fake-vexqo';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest } from '../../../test/tracker';
import type {
  ApiError,
  CreativeGroup,
  CreativeGroupListResponse,
  CreativeListResponse,
  CreativeVersionsResponse,
} from '../../shared/types';
import { creative } from '../db/schema';

// The library's times are in seconds.
const DAY = 24 * 60 * 60;
const START = 1790000000;

// Three creatives of one group. The second and the third started on one day, before the first.
const [TENT_LATE, TENT_FIRST, TENT_TWIN] = ['880000000011', '880000000012', '880000000013'] as const;
const BOTTLE = '880000000021';
// Two creatives the library gives no group for.
const [ALONE_COUNTED, ALONE_BARE] = ['880000000031', '880000000032'] as const;
// A group with one creative that runs and one that the first load read as history.
const [CAP_LIVE, CAP_HISTORY] = ['880000000051', '880000000052'] as const;
// Two creatives of one group that started at the same moment. The lower id has fewer digits.
const [STOVE_SHORT, STOVE_LONG] = ['9900000001', '880000000041'] as const;

const [TENTS, BOTTLES, CAPS, STOVES] = ['1012000000001', '1012000000002', '1012000000003', '1012000000004'] as const;

let tracker: TrackerTest;
let competitorId: string;

function record(id: string, spec: Omit<RawCreativeSpec, 'id'>): RawRecord {
  return rawCreative({ ...northPeak, id, ...spec });
}

beforeEach(async () => {
  tracker = await startTracker();
  competitorId = tracker.follow();
  tracker.fake.setPage(NORTH_PEAK, {
    live: [
      // One member reports five versions, one reports none and one reports two.
      record(TENT_LATE, { groupId: TENTS, start: START + 3 * DAY, versions: 5 }),
      record(TENT_FIRST, { groupId: TENTS, start: START + DAY, versions: null, title: 'Tent, first version' }),
      record(TENT_TWIN, { groupId: TENTS, start: START + DAY, versions: 2 }),
      record(BOTTLE, { groupId: BOTTLES, start: START + 2 * DAY }),
      record(ALONE_COUNTED, { groupId: null, start: START + 4 * DAY, versions: 4 }),
      record(ALONE_BARE, { groupId: null, start: START + 3.5 * DAY, versions: null }),
      record(CAP_LIVE, { groupId: CAPS, start: START + 5 * DAY }),
      record(STOVE_SHORT, { groupId: STOVES, start: START }),
      record(STOVE_LONG, { groupId: STOVES, start: START }),
    ],
    stopped: [record(CAP_HISTORY, { groupId: CAPS, start: START - DAY, active: false, versions: 2 })],
  });
  await tracker.refresh(competitorId);
});

afterEach(() => {
  tracker.cleanup();
});

async function groups(state?: 'live' | 'stopped', of = competitorId): Promise<CreativeGroupListResponse> {
  const response = await tracker.send(
    'GET',
    `/api/competitors/${of}/creatives/groups${state === undefined ? '' : `?state=${state}`}`,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as CreativeGroupListResponse;
}

/** What a list says about each group, by the library id of its lead. */
function told(listed: CreativeGroup[]): [string, number, number][] {
  return listed.map((group) => [group.lead.libraryId, group.storedMembers, group.versionCount]);
}

/** The app's own id of a stored creative. */
function idOf(libraryId: string, of = competitorId): string {
  const found = tracker.creatives(of).get(libraryId);
  if (!found) throw new Error(`No creative ${libraryId}`);
  return found.id;
}

function versionsRoute(libraryId: string, of = competitorId): string {
  return `/api/competitors/${of}/creatives/${idOf(libraryId)}/versions`;
}

async function versions(libraryId: string): Promise<CreativeVersionsResponse> {
  const response = await tracker.send('GET', versionsRoute(libraryId));
  expect(response.status).toBe(200);
  return (await response.json()) as CreativeVersionsResponse;
}

describe('the creatives of a competitor, by group', () => {
  it('are one entry for each group, with the member that started first, how many are stored and how many versions there are', async () => {
    const listed = await groups('live');

    // The groups whose lead started last come first.
    expect(told(listed.groups)).toEqual([
      // One of its two members has stopped, and still counts as stored.
      [CAP_LIVE, 2, 2],
      // A creative with no group is a group of its own, with the count the library reports for it.
      [ALONE_COUNTED, 1, 4],
      [ALONE_BARE, 1, 1],
      [BOTTLE, 1, 1],
      // Its members report five, none and two versions, and the highest of them counts.
      [TENT_FIRST, 3, 5],
      // Two are stored and the library reports one, so there are two.
      [STOVE_SHORT, 2, 2],
    ]);
    // The count is of the creatives, and not of the groups.
    expect(listed.creativesTotal).toBe(9);
  });

  it('give the lead as the list of every creative gives that creative', async () => {
    const response = await tracker.send('GET', `/api/competitors/${competitorId}/creatives`);
    const every = ((await response.json()) as CreativeListResponse).creatives;
    const first = every.find((one) => one.libraryId === TENT_FIRST);

    const { groups: listed } = await groups('live');

    expect(first).toMatchObject({ title: 'Tent, first version', versionGroupId: TENTS });
    expect(listed.find((group) => group.lead.libraryId === TENT_FIRST)?.lead).toEqual(first);
    expect(every).toHaveLength(10);
  });

  it('take the lower library id as the lead of two members that started together, as a number and not as text', async () => {
    const { groups: listed } = await groups('live');

    const stoves = listed.find((group) => group.lead.versionGroupId === STOVES);
    expect(stoves?.lead.libraryId).toBe(STOVE_SHORT);
    const tents = listed.find((group) => group.lead.versionGroupId === TENTS);
    expect(tents?.lead.libraryId).toBe(TENT_FIRST);
  });

  it('are the groups of the running creatives, of the stopped ones, or of all of them', async () => {
    const stopped = await groups('stopped');
    const all = await groups();

    // Among the stopped ones the group of caps is led by the one that stopped.
    expect(told(stopped.groups)).toEqual([[CAP_HISTORY, 2, 2]]);
    expect(stopped.creativesTotal).toBe(1);

    expect(all.creativesTotal).toBe(10);
    expect(all.groups).toHaveLength(6);
    // Over both states the one that started first leads, which is the stopped one.
    expect(told(all.groups).at(-1)).toEqual([CAP_HISTORY, 2, 2]);
  });

  it('make every creative a group of its own while none has a group stored', async () => {
    tracker.deps.db.update(creative).set({ versionGroupId: null }).run();

    const listed = await groups('live');

    expect(listed.creativesTotal).toBe(9);
    expect(told(listed.groups)).toEqual([
      [CAP_LIVE, 1, 1],
      [ALONE_COUNTED, 1, 4],
      [ALONE_BARE, 1, 1],
      [TENT_LATE, 1, 5],
      [BOTTLE, 1, 1],
      [TENT_FIRST, 1, 1],
      [TENT_TWIN, 1, 2],
      [STOVE_SHORT, 1, 1],
      [STOVE_LONG, 1, 1],
    ]);
  });

  it('keep the groups of two competitors apart, also when the library gives both the same group', async () => {
    const other = tracker.follow({ pageId: '700100200556', pageName: 'North Peak Outlet', store: undefined });
    tracker.fake.setPage('700100200556', {
      live: [rawCreative({ pageId: '700100200556', pageName: 'North Peak Outlet', id: '880000000091', groupId: TENTS })],
    });
    await tracker.refresh(other);

    expect(told((await groups('live', other)).groups)).toEqual([['880000000091', 1, 1]]);
    expect((await groups('live')).groups.find((group) => group.lead.versionGroupId === TENTS)?.storedMembers).toBe(3);
  });

  it('turn down a state that is neither, and answer 404 with no session and for a competitor the workspace does not have', async () => {
    const address = `/api/competitors/${competitorId}/creatives/groups`;

    const wrong = await tracker.send('GET', `${address}?state=paused`);
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as ApiError).code).toBe('INVALID_REQUEST');
    // A request with no session reads the sample set, which has no competitor of a workspace.
    expect((await tracker.send('GET', address, undefined, null)).status).toBe(404);
    expect((await tracker.send('GET', `/api/competitors/${crypto.randomUUID()}/creatives/groups`)).status).toBe(404);
  });
});

describe('the versions of one creative', () => {
  it('are the stored members of its group in the order they started, whichever of them is asked for', async () => {
    const asked = await versions(TENT_LATE);

    expect(asked.members.map((member) => member.libraryId)).toEqual([TENT_FIRST, TENT_TWIN, TENT_LATE]);
    expect(asked).toMatchObject({ storedMembers: 3, versionCount: 5 });
    expect(await versions(TENT_FIRST)).toEqual(asked);
    // Each member is the creative as the lists give it.
    expect(asked.members[0]).toMatchObject({ title: 'Tent, first version', state: 'live', versionGroupId: TENTS });
    expect(asked.members[0]?.media).toMatchObject([{ kind: 'image', state: 'stored' }]);
  });

  it('hold the members that stopped beside the ones that run', async () => {
    const asked = await versions(CAP_LIVE);

    expect(asked.members.map((member) => [member.libraryId, member.state])).toEqual([
      [CAP_HISTORY, 'stopped'],
      [CAP_LIVE, 'live'],
    ]);
    expect(asked).toMatchObject({ storedMembers: 2, versionCount: 2 });
  });

  it('are the creative alone for one with no group, with the count the library reports for it', async () => {
    expect(await versions(ALONE_COUNTED)).toMatchObject({
      members: [{ libraryId: ALONE_COUNTED }],
      storedMembers: 1,
      versionCount: 4,
    });
    expect(await versions(ALONE_BARE)).toMatchObject({
      members: [{ libraryId: ALONE_BARE }],
      storedMembers: 1,
      versionCount: 1,
    });
  });

  it('answer 404 for a creative of another competitor of the workspace, for an id that is no creative, and with no session', async () => {
    const other = tracker.follow({ pageId: '700100200556', pageName: 'North Peak Outlet', store: undefined });
    tracker.fake.setPage('700100200556', {
      live: [rawCreative({ pageId: '700100200556', pageName: 'North Peak Outlet', id: '880000000091', groupId: TENTS })],
    });
    await tracker.refresh(other);
    const theirs = idOf('880000000091', other);
    const mine = idOf(TENT_FIRST);

    // Each creative is found under its own competitor, and holds no member of the other.
    const own = await tracker.send('GET', `/api/competitors/${other}/creatives/${theirs}/versions`);
    expect(own.status).toBe(200);
    expect(((await own.json()) as CreativeVersionsResponse).members.map((member) => member.libraryId)).toEqual([
      '880000000091',
    ]);

    for (const address of [
      `/api/competitors/${competitorId}/creatives/${theirs}/versions`,
      `/api/competitors/${other}/creatives/${mine}/versions`,
      `/api/competitors/${competitorId}/creatives/${crypto.randomUUID()}/versions`,
      `/api/competitors/${crypto.randomUUID()}/creatives/${mine}/versions`,
    ]) {
      const response = await tracker.send('GET', address);
      expect(response.status, address).toBe(404);
      expect(((await response.json()) as ApiError).code, address).toBe('NOT_FOUND');
    }
    expect((await tracker.send('GET', versionsRoute(TENT_FIRST), undefined, null)).status).toBe(404);
  });
});
