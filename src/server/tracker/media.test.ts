import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeMediaHost, htmlBytes, jpegBytes, mp4Bytes, pngBytes } from '../../../test/fake-media';
import { FAKE_API_KEY, type RawRecord, rawCreative } from '../../../test/fake-vexqo';
import { signUp } from '../../../test/helpers';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest, withImage, withVideo } from '../../../test/tracker';
import { mediaFolder } from '../db/client';
import { creativeMedia, mediaFile } from '../db/schema';
import { removeCompetitor } from './competitors';
import { downloadMedia, mediaSourceKey } from './media';

const CDN = 'https://scontent.cdn.example';
const MAX_BYTES = 1_000_000;

function sha256(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

describe('the identity of a file at its source', () => {
  it('is the same for one file under two signed addresses', () => {
    const first = `${CDN}/v/t39/pack.jpg?stp=dst-jpg_s600x600&_nc_cat=104&ccb=1-7&_nc_sid=5f2048&_nc_ohc=AbC&oh=00_AAA&oe=6750AAAA&edm=x1`;
    const renewed = `${CDN}/v/t39/pack.jpg?stp=dst-jpg_s600x600&_nc_cat=107&ccb=1-8&_nc_sid=aa11bb&_nc_ohc=XyZ&oh=00_BBB&oe=6760BBBB&edm=x2`;

    expect(mediaSourceKey(first)).toBe(mediaSourceKey(renewed));
    expect(mediaSourceKey(first)).toBe(`${CDN}/v/t39/pack.jpg?stp=dst-jpg_s600x600`);
  });

  it('differs for two files and for two sizes of one file', () => {
    expect(mediaSourceKey(`${CDN}/v/t39/pack.jpg?oh=1`)).not.toBe(mediaSourceKey(`${CDN}/v/t39/bottle.jpg?oh=1`));
    expect(mediaSourceKey(`${CDN}/v/t39/pack.jpg?stp=s600x600`)).not.toBe(
      mediaSourceKey(`${CDN}/v/t39/pack.jpg?stp=s100x100`),
    );
  });
});

describe('fetching a file', () => {
  it('takes the type from the first bytes of the file, whatever the host calls it', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/a.jpg`, { body: pngBytes('a'), headers: { 'content-type': 'text/html' } });
    host.answer(`${CDN}/b`, { body: mp4Bytes('b') });

    expect(await downloadMedia(host.access, `${CDN}/a.jpg?oh=1`, MAX_BYTES)).toEqual({
      outcome: 'downloaded',
      bytes: Buffer.from(pngBytes('a')),
      contentType: 'image/png',
      kind: 'image',
    });
    expect(await downloadMedia(host.access, `${CDN}/b`, MAX_BYTES)).toMatchObject({
      outcome: 'downloaded',
      contentType: 'video/mp4',
      kind: 'video',
    });
    expect(await downloadMedia(host.access, `${CDN}/c.jpg`, MAX_BYTES)).toMatchObject({
      outcome: 'downloaded',
      contentType: 'image/jpeg',
      kind: 'image',
    });
  });

  it('fetches no address that is not https', async () => {
    const host = createFakeMediaHost();

    const addresses = ['http://scontent.cdn.example/a.jpg', 'ftp://scontent.cdn.example/a.jpg', 'file:///etc/hosts'];

    for (const address of addresses) {
      expect(await downloadMedia(host.access, address, MAX_BYTES), address).toEqual({ outcome: 'failed' });
    }
    expect(host.requests).toEqual([]);
  });

  it('follows no redirect', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/moved.jpg`, { status: 302, headers: { location: 'https://internal.example/secret.jpg' } });

    expect(await downloadMedia(host.access, `${CDN}/moved.jpg`, MAX_BYTES)).toEqual({ outcome: 'failed' });
    expect(host.requests).toEqual([`${CDN}/moved.jpg`]);
  });

  it.each([
    ['a loopback address', '127.0.0.1'],
    ['a private address', '10.20.30.40'],
    ['a private address', '172.16.5.5'],
    ['a private address', '192.168.1.10'],
    ['a link-local address', '169.254.169.254'],
    ['the IPv6 loopback address', '::1'],
    ['a private IPv6 address', 'fd12:3456::1'],
    ['a link-local IPv6 address', 'fe80::1'],
    ['a private address wrapped in IPv6', '::ffff:10.0.0.1'],
  ])('fetches nothing from a host that resolves to %s (%s)', async (_what, address) => {
    const host = createFakeMediaHost();
    host.resolve('files.cdn.example', ['203.0.113.7', address]);

    expect(await downloadMedia(host.access, 'https://files.cdn.example/a.jpg', MAX_BYTES)).toEqual({
      outcome: 'failed',
    });
    expect(host.requests).toEqual([]);
  });

  it('fetches nothing from an address that names a private or loopback address itself', async () => {
    const host = createFakeMediaHost();

    for (const address of ['https://127.0.0.1/a.jpg', 'https://192.168.0.1/a.jpg', 'https://[::1]/a.jpg']) {
      expect(await downloadMedia(host.access, address, MAX_BYTES), address).toEqual({ outcome: 'failed' });
    }
    expect(host.requests).toEqual([]);
  });

  it('fetches nothing from a host that resolves to no address', async () => {
    const host = createFakeMediaHost();
    host.resolve('gone.cdn.example', []);

    expect(await downloadMedia(host.access, 'https://gone.cdn.example/a.jpg', MAX_BYTES)).toEqual({
      outcome: 'failed',
    });
    expect(host.requests).toEqual([]);
  });

  it('keeps no content that is HTML, whatever its address and its header say', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/a.jpg`, { body: htmlBytes(), headers: { 'content-type': 'image/jpeg' } });

    expect(await downloadMedia(host.access, `${CDN}/a.jpg`, MAX_BYTES)).toEqual({ outcome: 'failed' });
  });

  it('takes a file that is exactly as large as the size limit', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/fits.mp4`, { body: mp4Bytes('fits', 3000) });

    expect(await downloadMedia(host.access, `${CDN}/fits.mp4`, 3000)).toMatchObject({ outcome: 'downloaded' });
  });

  it('takes nothing of a file whose host says it is above the size limit', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/long.mp4`, { body: mp4Bytes('long', 50_000) });

    expect(await downloadMedia(host.access, `${CDN}/long.mp4`, 3000)).toEqual({ outcome: 'too_large' });
    expect(host.bytesTaken).toBe(0);
  });

  it('stops soon after the size limit when the host does not say how large the file is', async () => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/long.mp4`, { body: mp4Bytes('long', 50_000), sendLength: false });

    expect(await downloadMedia(host.access, `${CDN}/long.mp4`, 3000)).toEqual({ outcome: 'too_large' });
    expect(host.bytesTaken).toBeGreaterThan(3000);
    expect(host.bytesTaken).toBeLessThan(6000);
  });

  it('stops at the first bytes of content that is no image or video', async () => {
    const host = createFakeMediaHost();
    const page = new Uint8Array(50_000).fill(0x20);
    page.set(htmlBytes());
    host.answer(`${CDN}/a.jpg`, { body: page });

    expect(await downloadMedia(host.access, `${CDN}/a.jpg`, MAX_BYTES)).toEqual({ outcome: 'failed' });
    expect(host.bytesTaken).toBeLessThan(6000);
  });

  it('gives up on a host that does not answer within a minute', async () => {
    vi.useFakeTimers();
    try {
      const host = createFakeMediaHost();
      host.answer(`${CDN}/a.jpg`, 'hang');

      const download = downloadMedia(host.access, `${CDN}/a.jpg`, MAX_BYTES);
      await vi.waitFor(() => expect(host.requests).toHaveLength(1));
      let outcome: unknown = 'still waiting';
      void download.then((result) => {
        outcome = result;
      });

      await vi.advanceTimersByTimeAsync(59_000);
      expect(outcome).toBe('still waiting');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(outcome).toEqual({ outcome: 'failed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['answers that it has no such file', { status: 404 }],
    ['cannot be reached', 'unreachable'],
  ] as const)('fails when the host %s', async (_what, answer) => {
    const host = createFakeMediaHost();
    host.answer(`${CDN}/a.jpg`, answer);

    expect(await downloadMedia(host.access, `${CDN}/a.jpg`, MAX_BYTES)).toEqual({ outcome: 'failed' });
  });
});

describe('the files of the creatives a run sees', () => {
  let tracker: TrackerTest;
  let competitorId: string;

  async function start(settings: Record<string, string> = {}): Promise<void> {
    tracker = await startTracker(settings);
    competitorId = tracker.follow({ loadStoppedCreatives: false });
  }

  afterEach(() => {
    tracker.cleanup();
  });

  function setLive(records: RawRecord[]): void {
    tracker.fake.setPage(NORTH_PEAK, { live: records });
  }

  function creativeWith(id: string, imageUrl: string): RawRecord {
    return withImage(rawCreative({ ...northPeak, id }), imageUrl);
  }

  /** The names of the files in the media folder. */
  function storedFiles(): string[] {
    return readdirSync(mediaFolder(tracker.deps.env.DATA_DIR)).sort();
  }

  function fileRows() {
    return tracker.deps.db.select().from(mediaFile).all();
  }

  it('are stored under the hash of their content, with their type and size', async () => {
    await start();
    const content = pngBytes('the pack on a ridge');
    tracker.mediaHost.answer(`${CDN}/pack.png`, { body: content });
    setLive([creativeWith('880000000001', `${CDN}/pack.png?oh=00_AAA&oe=6750AAAA`)]);

    await tracker.refresh(competitorId);

    const hash = sha256(content);
    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([
      {
        position: 0,
        role: 'image',
        state: 'stored',
        mediaHash: hash,
        sourceKey: `${CDN}/pack.png`,
        sourceUrl: `${CDN}/pack.png?oh=00_AAA&oe=6750AAAA`,
      },
    ]);
    expect(fileRows()).toEqual([{ hash, contentType: 'image/png', sizeBytes: content.byteLength, kind: 'image' }]);
    expect(storedFiles()).toEqual([hash]);
    expect(new Uint8Array(readFileSync(join(mediaFolder(tracker.deps.env.DATA_DIR), hash)))).toEqual(content);
  });

  it('are one file and one fetch for two creatives that use the same image', async () => {
    await start();
    setLive([
      creativeWith('880000000001', `${CDN}/pack.jpg?oh=00_AAA&oe=6750AAAA&_nc_sid=1`),
      creativeWith('880000000002', `${CDN}/pack.jpg?oh=00_BBB&oe=6760BBBB&_nc_sid=2`),
    ]);

    await tracker.refresh(competitorId);

    const [first] = tracker.mediaOf(competitorId, '880000000001');
    const [second] = tracker.mediaOf(competitorId, '880000000002');
    expect(first).toMatchObject({ state: 'stored' });
    expect(second).toMatchObject({ state: 'stored', mediaHash: first?.mediaHash });
    expect(tracker.mediaHost.requests).toHaveLength(1);
    expect(fileRows()).toHaveLength(1);
    expect(storedFiles()).toEqual([first?.mediaHash]);
  });

  it('are one file for the same content at two addresses', async () => {
    await start();
    const content = jpegBytes('one picture');
    tracker.mediaHost.answer(`${CDN}/a.jpg`, { body: content });
    tracker.mediaHost.answer(`${CDN}/b.jpg`, { body: content });
    setLive([creativeWith('880000000001', `${CDN}/a.jpg`), creativeWith('880000000002', `${CDN}/b.jpg`)]);

    await tracker.refresh(competitorId);

    expect(storedFiles()).toEqual([sha256(content)]);
    expect(fileRows()).toHaveLength(1);
  });

  it('keep the still of a video that is above the size limit, and mark the video as not stored', async () => {
    await start({ MEDIA_MAX_BYTES: '2000' });
    tracker.mediaHost.answer(`${CDN}/film.mp4`, { body: mp4Bytes('film', 5000) });
    setLive([withVideo(rawCreative({ ...northPeak, id: '880000000001' }), `${CDN}/film.mp4`, `${CDN}/film-still.jpg`)]);

    await tracker.refresh(competitorId);

    const still = sha256(tracker.mediaHost.defaultFile(`${CDN}/film-still.jpg`));
    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([
      { position: 0, role: 'poster', state: 'stored', mediaHash: still },
      { position: 0, role: 'video', state: 'not_stored', mediaHash: null },
    ]);
    expect(storedFiles()).toEqual([still]);

    // A file that is too large stays too large, so it is not fetched again.
    const fetched = tracker.mediaHost.requests.length;
    await tracker.refreshNextDay(competitorId);
    expect(tracker.mediaHost.requests).toHaveLength(fetched);
  });

  it('store a video and its still when the video is within the size limit', async () => {
    await start();
    setLive([withVideo(rawCreative({ ...northPeak, id: '880000000001' }), `${CDN}/film.mp4`, `${CDN}/film-still.jpg`)]);

    await tracker.refresh(competitorId);

    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([
      { role: 'poster', state: 'stored' },
      { role: 'video', state: 'stored' },
    ]);
    expect(fileRows().map((row) => [row.kind, row.contentType]).sort()).toEqual([
      ['image', 'image/jpeg'],
      ['video', 'video/mp4'],
    ]);
  });

  it('stay missing on a creative that is kept when the fetch fails, and the next run stores them', async () => {
    await start();
    tracker.mediaHost.answer(`${CDN}/pack.jpg`, { status: 503 });
    setLive([creativeWith('880000000001', `${CDN}/pack.jpg?oe=6750AAAA`)]);

    const outcome = await tracker.refresh(competitorId);

    expect(outcome.state).toBe('complete');
    expect(tracker.creatives(competitorId).get('880000000001')).toMatchObject({ state: 'live' });
    expect(tracker.events(competitorId)).toHaveLength(1);
    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([{ state: 'missing', mediaHash: null }]);
    expect(storedFiles()).toEqual([]);

    // By the next run the library signs the address anew, and the old one may no longer work.
    tracker.mediaHost.answer(`${CDN}/pack.jpg`, null);
    setLive([creativeWith('880000000001', `${CDN}/pack.jpg?oe=6760BBBB`)]);
    await tracker.refreshNextDay(competitorId);

    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([
      { state: 'stored', mediaHash: sha256(tracker.mediaHost.defaultFile(`${CDN}/pack.jpg`)) },
    ]);
    expect(tracker.mediaHost.requests).toEqual([`${CDN}/pack.jpg?oe=6750AAAA`, `${CDN}/pack.jpg?oe=6760BBBB`]);
  });

  it.each([
    ['is not https', 'http://scontent.cdn.example/pack.jpg', []],
    ['redirects', `${CDN}/moved.jpg`, [`${CDN}/moved.jpg`]],
    ['resolves to a private address', 'https://intranet.example/pack.jpg', []],
  ])('store nothing from an address that %s', async (_what, address, expectedRequests) => {
    await start();
    tracker.mediaHost.answer(`${CDN}/moved.jpg`, { status: 301, headers: { location: `${CDN}/elsewhere.jpg` } });
    tracker.mediaHost.resolve('intranet.example', ['10.0.0.8']);
    setLive([creativeWith('880000000001', address)]);

    await tracker.refresh(competitorId);

    expect(tracker.mediaHost.requests).toEqual(expectedRequests);
    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([{ state: 'missing', mediaHash: null }]);
    expect(storedFiles()).toEqual([]);
    expect(fileRows()).toEqual([]);
  });

  it('store no file whose content is HTML', async () => {
    await start();
    tracker.mediaHost.answer(`${CDN}/pack.jpg`, { body: htmlBytes(), headers: { 'content-type': 'image/jpeg' } });
    setLive([creativeWith('880000000001', `${CDN}/pack.jpg`)]);

    await tracker.refresh(competitorId);

    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([{ state: 'missing', mediaHash: null }]);
    expect(storedFiles()).toEqual([]);
    expect(fileRows()).toEqual([]);
  });

  it('are not fetched while the free disk space is under the floor, and are marked as not stored', async () => {
    await start({ MEDIA_MIN_FREE_BYTES: '5000' });
    tracker.mediaHost.freeBytes = 4999;
    setLive([creativeWith('880000000001', `${CDN}/pack.jpg`), creativeWith('880000000002', `${CDN}/bottle.jpg`)]);

    const outcome = await tracker.refresh(competitorId);

    expect(outcome.state).toBe('complete');
    expect(tracker.mediaHost.requests).toEqual([]);
    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([{ state: 'not_stored', mediaHash: null }]);
    expect(tracker.mediaOf(competitorId, '880000000002')).toMatchObject([{ state: 'not_stored', mediaHash: null }]);
    expect(storedFiles()).toEqual([]);
  });

  it('are fetched when the free disk space is at the floor', async () => {
    await start({ MEDIA_MIN_FREE_BYTES: '5000' });
    tracker.mediaHost.freeBytes = 5000;
    setLive([creativeWith('880000000001', `${CDN}/pack.jpg`)]);

    await tracker.refresh(competitorId);

    expect(tracker.mediaOf(competitorId, '880000000001')).toMatchObject([{ state: 'stored' }]);
  });
});

describe('a request for a stored file', () => {
  let tracker: TrackerTest;
  let competitorId: string;
  let hash: string;
  const content = pngBytes('the pack on a ridge');

  beforeEach(async () => {
    tracker = await startTracker({ APP_MODE: 'hosted', APP_URL: 'https://app.example', VEXQO_API_KEY: FAKE_API_KEY });
    competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.mediaHost.answer(`${CDN}/pack.png`, { body: content, headers: { 'content-type': 'text/html' } });
    tracker.fake.setPage(NORTH_PEAK, {
      live: [withImage(rawCreative({ ...northPeak, id: '880000000001' }), `${CDN}/pack.png`)],
    });
    await tracker.refresh(competitorId);
    hash = sha256(content);
  });

  afterEach(() => {
    tracker.cleanup();
  });

  it('answers the file with its stored type, and keeps a browser from reading it as anything else', async () => {
    const response = await tracker.send('GET', `/api/media/${hash}`);

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(content);
  });

  it('answers 401 with no session', async () => {
    expect((await tracker.send('GET', `/api/media/${hash}`, undefined, null)).status).toBe(401);
  });

  it('answers 404 for a hash that only a creative of another workspace uses', async () => {
    const stranger = await signUp(tracker.deps);

    expect((await tracker.send('GET', `/api/media/${hash}`, undefined, stranger)).status).toBe(404);
  });

  it('answers 404 for anything that is no hash, such as a path that climbs out of the folder', async () => {
    for (const name of [
      '..%2F..%2Fapp.db',
      `..%2Fmedia%2F${hash}`,
      `%2E%2E%2F${hash}`,
      `${hash}%2F..%2F${hash}`,
      hash.toUpperCase(),
      hash.slice(0, 63),
      `${hash}0`,
      'app.db',
    ]) {
      expect((await tracker.send('GET', `/api/media/${name}`)).status, name).toBe(404);
    }
    expect((await tracker.send('GET', '/api/media/../../app.db')).status).toBe(404);
  });

  it('answers 404 for a name that climbs out of the folder, even if the database held that name', async () => {
    // No such row is ever written. The route must not lean on that: the
    // database file sits in the folder above the media folder.
    const name = '../app.db';
    const { db } = tracker.deps;
    db.insert(mediaFile).values({ hash: name, contentType: 'image/png', sizeBytes: 1, kind: 'image' }).run();
    const [image] = tracker.mediaOf(competitorId, '880000000001');
    db.update(creativeMedia).set({ mediaHash: name }).where(eq(creativeMedia.id, String(image?.id))).run();

    expect((await tracker.send('GET', `/api/media/${encodeURIComponent(name)}`)).status).toBe(404);
  });

  it('answers 404 for a hash that no creative uses', async () => {
    expect((await tracker.send('GET', `/api/media/${sha256(jpegBytes('never stored'))}`)).status).toBe(404);
  });
});

describe('removing a competitor', () => {
  let tracker: TrackerTest;

  afterEach(() => {
    tracker.cleanup();
  });

  it('deletes a stored file only when no creative of another competitor uses it', async () => {
    tracker = await startTracker();
    const OTHER_PAGE = '700100200666';
    const first = tracker.follow({ loadStoppedCreatives: false });
    const second = tracker.follow({ pageId: OTHER_PAGE, pageName: 'Gear Outlet', loadStoppedCreatives: false });
    tracker.fake.setPage(NORTH_PEAK, {
      live: [
        withImage(rawCreative({ ...northPeak, id: '880000000001' }), `${CDN}/own.jpg`),
        withImage(rawCreative({ ...northPeak, id: '880000000002' }), `${CDN}/shared.jpg`),
      ],
    });
    tracker.fake.setPage(OTHER_PAGE, {
      live: [withImage(rawCreative({ pageId: OTHER_PAGE, id: '880000000003' }), `${CDN}/shared.jpg`)],
    });
    await tracker.refresh(first);
    await tracker.refresh(second);
    const own = sha256(tracker.mediaHost.defaultFile(`${CDN}/own.jpg`));
    const shared = sha256(tracker.mediaHost.defaultFile(`${CDN}/shared.jpg`));
    const folder = mediaFolder(tracker.deps.env.DATA_DIR);
    expect(readdirSync(folder).sort()).toEqual([own, shared].sort());

    expect(removeCompetitor(tracker.deps.db, tracker.user.workspaceId, first, tracker.deps.env.DATA_DIR)).toBe(true);

    expect(readdirSync(folder)).toEqual([shared]);
    expect(
      tracker.deps.db
        .select()
        .from(mediaFile)
        .all()
        .map((row) => row.hash),
    ).toEqual([shared]);
    expect((await tracker.send('GET', `/api/media/${shared}`)).status).toBe(200);
    expect((await tracker.send('GET', `/api/media/${own}`)).status).toBe(404);

    const removed = await tracker.send('DELETE', `/api/competitors/${second}`);

    expect(removed.status).toBe(204);
    expect(readdirSync(folder)).toEqual([]);
    expect(tracker.deps.db.select().from(mediaFile).all()).toEqual([]);
  });
});
