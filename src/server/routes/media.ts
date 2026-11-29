// Serves the stored images and videos of creatives, under /api/media. A file
// is known by the hash of its content alone, and is answered only to a
// signed-in user whose workspace has a creative that shows it.

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Hono } from 'hono';
import type { ApiError } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { mediaFolder } from '../db/client';
import { findWorkspaceMedia } from '../tracker/media';

// A SHA-256 hash in lower-case hex. Nothing else is ever joined to the path
// of the media folder, so no address can name a file outside it.
const MEDIA_HASH = /^[0-9a-f]{64}$/;

// One part of a file: `bytes=0-99`, `bytes=100-` or, for its last bytes, `bytes=-100`.
const ONE_RANGE = /^bytes=(\d*)-(\d*)$/;

/** The first and the last byte of a part of a file, counted from zero. */
interface ByteRange {
  start: number;
  end: number;
}

/**
 * Reads the `Range` header of a request for a file of `size` bytes. A browser
 * plays a video by asking for parts of it, and Safari plays none from a
 * server that answers a part with the whole file.
 *
 * Returns the part asked for, `'outside'` for a part that starts past the
 * end of the file, and null for no header and for one this does not read,
 * such as a list of parts. A header that is not read is ignored, and the
 * request gets the whole file.
 */
function requestedRange(header: string | undefined, size: number): ByteRange | 'outside' | null {
  const parts = header === undefined ? null : ONE_RANGE.exec(header.trim());
  if (!parts) return null;
  const [, first = '', last = ''] = parts;
  if (first === '' && last === '') return null;

  if (first === '') {
    // The last so many bytes of the file.
    const length = Number(last);
    if (length === 0 || size === 0) return 'outside';
    return { start: Math.max(0, size - length), end: size - 1 };
  }

  const start = Number(first);
  if (start >= size) return 'outside';
  const end = last === '' ? size - 1 : Math.min(Number(last), size - 1);
  return end < start ? null : { start, end };
}

export function mediaRoutes({ db, env }: Pick<AppDeps, 'db' | 'env'>) {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireSession);

  routes.get('/:hash', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const hash = c.req.param('hash');
    const file = MEDIA_HASH.test(hash) ? findWorkspaceMedia(db, workspaceId, hash) : null;
    const content = file && (await readFile(join(mediaFolder(env.DATA_DIR), hash)).catch(() => null));
    if (!file || !content) {
      return c.json({ code: 'NOT_FOUND', message: 'No such file.' } satisfies ApiError, 404);
    }

    const headers = {
      // The type the app found in the file's own first bytes when it stored
      // it, never what the host of the file called it.
      'Content-Type': file.contentType,
      // The file was made by a third party. These two keep a browser from
      // reading it as anything but that type, and from running anything in it.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      // Tells a browser that it may ask for a part of the file.
      'Accept-Ranges': 'bytes',
    };

    const size = content.byteLength;
    const range = requestedRange(c.req.header('range'), size);
    if (range === 'outside') {
      return c.body(null, 416, { ...headers, 'Content-Range': `bytes */${size}` });
    }
    if (range) {
      const part = content.subarray(range.start, range.end + 1);
      return c.body(part, 206, {
        ...headers,
        'Content-Length': String(part.byteLength),
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      });
    }
    return c.body(content, 200, { ...headers, 'Content-Length': String(size) });
  });

  return routes;
}
