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

    return c.body(content, 200, {
      // The type the app found in the file's own first bytes when it stored
      // it, never what the host of the file called it.
      'Content-Type': file.contentType,
      'Content-Length': String(content.byteLength),
      // The file was made by a third party. These two keep a browser from
      // reading it as anything but that type, and from running anything in it.
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
    });
  });

  return routes;
}
