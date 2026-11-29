import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mp4Bytes } from '../../../test/fake-media';
import { type RawRecord, rawCreative, rawCreatives, rawProduct } from '../../../test/fake-vexqo';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest, withVideo } from '../../../test/tracker';
import type {
  ApiError,
  CreativeListResponse,
  CreativeSummary,
  TimelineEntry,
  TimelineEventType,
  TimelineResponse,
} from '../../shared/types';

let tracker: TrackerTest;
let competitorId: string;

beforeEach(async () => {
  tracker = await startTracker();
  competitorId = tracker.follow({ loadStoppedCreatives: false });
});

afterEach(() => {
  tracker.cleanup();
});

function setLive(records: RawRecord[]): void {
  tracker.fake.setPage(NORTH_PEAK, { live: records });
}

async function timelinePage(cursor?: string, kind?: TimelineEventType): Promise<TimelineResponse> {
  const query = new URLSearchParams();
  if (cursor !== undefined) query.set('cursor', cursor);
  if (kind !== undefined) query.set('kind', kind);
  const response = await tracker.send('GET', `/api/competitors/${competitorId}/timeline?${query}`);
  expect(response.status).toBe(200);
  return (await response.json()) as TimelineResponse;
}

/** Every page of the timeline, or of its entries of one kind, read one after the other. */
async function timelinePages(kind?: TimelineEventType): Promise<TimelineEntry[][]> {
  const pages: TimelineEntry[][] = [];
  let cursor: string | undefined;
  do {
    const page = await timelinePage(cursor, kind);
    pages.push(page.events);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pages;
}

/** Every entry of the timeline, read page by page. */
async function timeline(kind?: TimelineEventType): Promise<TimelineEntry[]> {
  return (await timelinePages(kind)).flat();
}

async function creatives(state?: string): Promise<CreativeSummary[]> {
  const response = await tracker.send(
    'GET',
    `/api/competitors/${competitorId}/creatives${state === undefined ? '' : `?state=${state}`}`,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as CreativeListResponse).creatives;
}

/** The library's times are in seconds, and the app keeps milliseconds. */
const ms = (seconds: number) => seconds * 1000;

describe('the timeline of a competitor', () => {
  // The same page on three days. On the second day one creative is new and one
  // is gone. On the third day the one that was gone runs again.
  const pack = rawCreative({ ...northPeak, id: '880000000001', start: 1790000000, text: 'Built for the ridge' });
  const bottle = rawCreative({ ...northPeak, id: '880000000002', start: 1791000000, title: 'Summit bottle' });
  // It started between the first run and the second.
  const cap = rawCreative({ ...northPeak, id: '880000000003', start: 1794350000 });

  it('shows what three runs found, the newest first, and every stored file is served', async () => {
    setLive([pack, bottle]);
    await tracker.refresh(competitorId);
    setLive([pack, cap]);
    await tracker.refreshNextDay(competitorId);
    const secondRun = tracker.ranAt;
    setLive([pack, cap, bottle]);
    await tracker.refreshNextDay(competitorId);
    const thirdRun = tracker.ranAt;

    const entries = await timeline();

    expect(
      entries.map((entry) => [
        entry.type,
        entry.creative?.libraryId,
        entry.happenedAt,
        entry.isBaseline,
        entry.isRestart,
      ]),
    ).toEqual([
      ['creative_started', '880000000002', thirdRun, false, true],
      ['creative_stopped', '880000000002', secondRun, false, false],
      ['creative_started', '880000000003', ms(1794350000), false, false],
      ['creative_started', '880000000002', ms(1791000000), true, false],
      ['creative_started', '880000000001', ms(1790000000), true, false],
    ]);
    expect(entries.at(-1)?.creative).toMatchObject({
      libraryId: '880000000001',
      state: 'live',
      text: 'Built for the ridge',
      startedAt: ms(1790000000),
      stoppedAt: null,
      isBaseline: true,
    });
    expect(entries[1]?.creative).toMatchObject({ title: 'Summit bottle', state: 'live', stoppedAt: null });

    const files = entries.flatMap((entry) => entry.creative?.media ?? []);
    expect(files).toHaveLength(5);
    for (const file of files) {
      expect(file).toMatchObject({ kind: 'image', state: 'stored', contentType: 'image/jpeg', posterUrl: null });
      expect(file.url).toMatch(/^\/api\/media\/[0-9a-f]{64}$/);
      const served = await tracker.send('GET', String(file.url));
      expect(served.status).toBe(200);
      expect(served.headers.get('content-type')).toBe('image/jpeg');
    }
  });

  it('gives each entry the destinations of its creative, without their tracking', async () => {
    setLive([
      rawCreative({
        ...northPeak,
        id: '880000000001',
        linkUrl: 'https://north-peak.example/products/pack?utm_source=facebook&fbclid=abc',
      }),
    ]);
    await tracker.refresh(competitorId);

    const [entry] = await timeline();

    expect(entry?.creative?.links).toMatchObject([
      { url: 'https://north-peak.example/products/pack', kind: 'product' },
    ]);
  });

  it('is read in pages of fifty that leave no entry out and show none twice', async () => {
    // All sixty started at the same moment, so the pages can only be told apart by the entries' ids.
    setLive(rawCreatives(60, { ...northPeak, start: 1790000000 }));
    await tracker.refresh(competitorId);

    const first = await timelinePage();
    const second = await timelinePage(String(first.nextCursor));

    expect(first.events).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();
    expect(second.events).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.events, ...second.events].map((entry) => entry.creative?.libraryId);
    expect(new Set(ids).size).toBe(60);
  });

  it('is empty for a competitor that no run has read yet', async () => {
    expect(await timelinePage()).toEqual({ events: [], nextCursor: null });
  });

  it('turns down a cursor that no page gave', async () => {
    const response = await tracker.send('GET', `/api/competitors/${competitorId}/timeline?cursor=yesterday`);

    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
  });

  it('answers 404 with no session, and for a competitor the workspace does not have', async () => {
    // A request with no session reads the sample set, which has no competitor of a workspace.
    expect((await tracker.send('GET', `/api/competitors/${competitorId}/timeline`, undefined, null)).status).toBe(404);
    expect((await tracker.send('GET', `/api/competitors/${crypto.randomUUID()}/timeline`)).status).toBe(404);
  });
});

describe('the timeline narrowed to one kind of entry', () => {
  const PACK = 'https://north-peak.example/products/pack';

  function sell(price: string, available = true): void {
    tracker.fake.setProduct(rawProduct({ url: PACK, variants: [{ id: '44000000000901', price, available }] }));
  }

  it('returns only the entries of the kind asked for, across pages, and leaves none of them out', async () => {
    // Sixty creatives run on the first day. Fifty-five of them are gone on the second.
    const all = rawCreatives(60, { ...northPeak, start: 1790000000 });
    setLive(all);
    await tracker.refresh(competitorId);
    setLive(all.slice(0, 5));
    await tracker.refreshNextDay(competitorId);

    const whole = await timeline();
    const stops = await timelinePages('creative_stopped');
    const starts = await timelinePages('creative_started');

    expect(whole).toHaveLength(115);
    // A page of the whole timeline holds both kinds, so a filter over one loaded page would miss most stops.
    expect(stops.map((page) => page.length)).toEqual([50, 5]);
    expect(starts.map((page) => page.length)).toEqual([50, 10]);
    expect(stops.flat().every((entry) => entry.type === 'creative_stopped')).toBe(true);
    expect(starts.flat().every((entry) => entry.type === 'creative_started')).toBe(true);
    const ids = (entries: TimelineEntry[]) => entries.map((entry) => entry.id).sort();
    expect(ids(stops.flat())).toEqual(ids(whole.filter((entry) => entry.type === 'creative_stopped')));
    expect(ids(starts.flat())).toEqual(ids(whole.filter((entry) => entry.type === 'creative_started')));
    expect(new Set(ids([...stops.flat(), ...starts.flat()])).size).toBe(115);
  });

  it('finds the price changes and the availability changes each by their own kind', async () => {
    tracker.cleanup();
    tracker = await startTracker();
    competitorId = tracker.follow({ loadStoppedCreatives: false });
    setLive([rawCreative({ ...northPeak, id: '880000000001', linkUrl: PACK })]);
    sell('60.00');
    await tracker.refresh(competitorId);
    sell('48.00');
    await tracker.refreshNextDay(competitorId);
    sell('48.00', false);
    await tracker.refreshNextDay(competitorId);

    const prices = await timeline('price_changed');
    const availability = await timeline('availability_changed');

    expect(prices.map((entry) => [entry.type, entry.change?.after.lowestPrice])).toEqual([['price_changed', '48.00']]);
    expect(availability.map((entry) => [entry.type, entry.change?.after.state])).toEqual([
      ['availability_changed', 'out_of_stock'],
    ]);
    expect(await timeline('creative_stopped')).toEqual([]);
  });

  it('turns down a kind that no entry has', async () => {
    const response = await tracker.send('GET', `/api/competitors/${competitorId}/timeline?kind=everything`);

    expect(response.status).toBe(400);
    expect((await response.json()) as ApiError).toMatchObject({
      code: 'INVALID_REQUEST',
      message: 'kind must be creative_started, creative_stopped, price_changed or availability_changed.',
    });
  });
});

describe('the creatives of a competitor', () => {
  const [first, second, third] = rawCreatives(3, northPeak) as [RawRecord, RawRecord, RawRecord];

  beforeEach(async () => {
    setLive([first, second, third]);
    await tracker.refresh(competitorId);
    setLive([first, third]);
    await tracker.refreshNextDay(competitorId);
  });

  it('are all listed without a state, and only the running or only the stopped ones with one', async () => {
    expect((await creatives()).map((creative) => [creative.libraryId, creative.state]).sort()).toEqual([
      ['880000000001', 'live'],
      ['880000000002', 'stopped'],
      ['880000000003', 'live'],
    ]);
    expect((await creatives('live')).map((creative) => creative.libraryId).sort()).toEqual([
      '880000000001',
      '880000000003',
    ]);

    const stopped = await creatives('stopped');

    expect(stopped).toHaveLength(1);
    expect(stopped[0]).toMatchObject({
      libraryId: '880000000002',
      state: 'stopped',
      stoppedAt: tracker.ranAt,
      stoppedSource: 'observed',
      text: 'Creative 880000000002',
      title: 'Title 880000000002',
      callToAction: 'Shop now',
      platforms: ['FACEBOOK', 'INSTAGRAM'],
    });
    expect(stopped[0]?.media).toMatchObject([{ kind: 'image', state: 'stored' }]);
    expect((await tracker.send('GET', String(stopped[0]?.media[0]?.url))).status).toBe(200);
  });

  it('turn down a state that is neither', async () => {
    const response = await tracker.send('GET', `/api/competitors/${competitorId}/creatives?state=paused`);

    expect(response.status).toBe(400);
    expect(((await response.json()) as ApiError).code).toBe('INVALID_REQUEST');
  });

  it('answer 404 with no session, and for a competitor the workspace does not have', async () => {
    // A request with no session reads the sample set, which has no competitor of a workspace.
    expect((await tracker.send('GET', `/api/competitors/${competitorId}/creatives`, undefined, null)).status).toBe(404);
    expect((await tracker.send('GET', `/api/competitors/${crypto.randomUUID()}/creatives`)).status).toBe(404);
  });
});

describe('a video in the creatives of a competitor', () => {
  it('comes with the address of its stored still, and with no address when it was too large to store', async () => {
    tracker.cleanup();
    tracker = await startTracker({ MEDIA_MAX_BYTES: '2000' });
    competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.mediaHost.answer('https://cdn.example/long.mp4', { body: mp4Bytes('long', 5000) });
    const video = (id: string, name: string) =>
      withVideo(
        rawCreative({ ...northPeak, id }),
        `https://cdn.example/${name}.mp4`,
        `https://cdn.example/${name}.jpg`,
      );
    setLive([video('880000000001', 'short'), video('880000000002', 'long')]);
    await tracker.refresh(competitorId);

    const listed = new Map((await creatives()).map((creative) => [creative.libraryId, creative.media]));

    expect(listed.get('880000000001')).toEqual([
      {
        kind: 'video',
        state: 'stored',
        url: expect.stringMatching(/^\/api\/media\/[0-9a-f]{64}$/),
        contentType: 'video/mp4',
        posterUrl: expect.stringMatching(/^\/api\/media\/[0-9a-f]{64}$/),
      },
    ]);
    expect(listed.get('880000000002')).toEqual([
      {
        kind: 'video',
        state: 'not_stored',
        url: null,
        contentType: null,
        posterUrl: expect.stringMatching(/^\/api\/media\/[0-9a-f]{64}$/),
      },
    ]);
  });
});
