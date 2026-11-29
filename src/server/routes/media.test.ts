import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mp4Bytes } from '../../../test/fake-media';
import { rawCreative } from '../../../test/fake-vexqo';
import { NORTH_PEAK, northPeak, startTracker, type TrackerTest, withVideo } from '../../../test/tracker';

const CDN = 'https://scontent.cdn.example';

// A browser plays a video by asking for parts of the file. Safari asks for
// the first two bytes before anything else, and plays nothing when the answer
// is the whole file.
describe('a request for a part of a stored video', () => {
  let tracker: TrackerTest;
  let path: string;
  const content = mp4Bytes('a tent going up in four minutes', 1000);

  /** Asks for the file as the signed-in user, with a `Range` header when one is given. */
  function ask(range?: string): Promise<Response> {
    return Promise.resolve(
      tracker.app.request(path, { headers: { ...tracker.user.headers, ...(range === undefined ? {} : { range }) } }),
    );
  }

  async function bytesOf(response: Response): Promise<Uint8Array> {
    return new Uint8Array(await response.arrayBuffer());
  }

  beforeEach(async () => {
    tracker = await startTracker();
    const competitorId = tracker.follow({ loadStoppedCreatives: false });
    tracker.mediaHost.answer(`${CDN}/film.mp4`, { body: content });
    tracker.fake.setPage(NORTH_PEAK, {
      live: [withVideo(rawCreative({ ...northPeak, id: '880000000001' }), `${CDN}/film.mp4`, `${CDN}/still.jpg`)],
    });
    await tracker.refresh(competitorId);
    path = `/api/media/${createHash('sha256').update(content).digest('hex')}`;
  });

  afterEach(() => {
    tracker.cleanup();
  });

  it('answers the whole file when no part is asked for, and says that parts can be asked for', async () => {
    const response = await ask();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(response.headers.get('accept-ranges')).toBe('bytes');
    expect(response.headers.get('content-length')).toBe('1000');
    expect(await bytesOf(response)).toEqual(content);
  });

  it('answers the first two bytes with 206 and where they are in the file', async () => {
    const response = await ask('bytes=0-1');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 0-1/1000');
    expect(response.headers.get('content-length')).toBe('2');
    expect(response.headers.get('content-type')).toBe('video/mp4');
    expect(await bytesOf(response)).toEqual(content.subarray(0, 2));
  });

  it('answers a part from the middle, both ends included', async () => {
    const response = await ask('bytes=100-299');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 100-299/1000');
    expect(await bytesOf(response)).toEqual(content.subarray(100, 300));
  });

  it('answers from a byte to the end of the file when the part has no end', async () => {
    const response = await ask('bytes=900-');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 900-999/1000');
    expect(await bytesOf(response)).toEqual(content.subarray(900));
  });

  it('ends a part at the end of the file when it asks for more', async () => {
    const response = await ask('bytes=990-5000');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 990-999/1000');
    expect(response.headers.get('content-length')).toBe('10');
  });

  it('answers the last bytes of the file for a part with no start', async () => {
    const response = await ask('bytes=-100');

    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 900-999/1000');
    expect(await bytesOf(response)).toEqual(content.subarray(900));
  });

  it('answers 416 with the size of the file for a part that starts past its end', async () => {
    const response = await ask('bytes=1000-1001');

    expect(response.status).toBe(416);
    expect(response.headers.get('content-range')).toBe('bytes */1000');
    expect((await bytesOf(response)).byteLength).toBe(0);
  });

  it('answers the whole file for a header it does not read, such as a list of parts', async () => {
    for (const range of ['bytes=0-1,5-9', 'rows=0-1', 'bytes=9-3', 'bytes=-']) {
      const response = await ask(range);
      expect(response.status, range).toBe(200);
      expect((await bytesOf(response)).byteLength, range).toBe(1000);
    }
  });

  it('keeps a part of the file from a browser that reads it as anything but its type', async () => {
    const response = await ask('bytes=0-1');

    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('answers 401 for a part asked for with no session', async () => {
    const response = await tracker.app.request(path, { headers: { range: 'bytes=0-1' } });
    expect(response.status).toBe(401);
  });
});
