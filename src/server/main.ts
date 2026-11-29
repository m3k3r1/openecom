import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createAdaptorServer, type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { createApp } from './app';
import { loadEnv } from './env';

const env = loadEnv();
const app = createApp();
// With no `createServer` option the adaptor makes a plain HTTP server.
const server = createAdaptorServer({ fetch: app.fetch }) as Server;

// A path under /api never falls through to the web app, so an unknown one
// answers 404 and not a page.
const isWebPath = (path: string) => !path.startsWith('/api/');

if (process.env.NODE_ENV === 'production') {
  // Serve the built web app from dist/web, relative to the folder the server
  // starts in. The router runs in the browser, so every page address that is
  // not a file gets index.html.
  const webDir = 'dist/web';
  const indexHtml = await readFile(`${webDir}/index.html`, 'utf8');
  app.use('*', serveStatic({ root: webDir }));
  app.get('*', (c, next) => (isWebPath(c.req.path) ? c.html(indexHtml) : next()));
} else {
  // In development Vite serves the web app from source on the same port as
  // the API, and its hot reload socket is attached to the same server.
  const { createServer } = await import('vite');
  const vite = await createServer({
    server: { middlewareMode: true, hmr: { server } },
    appType: 'spa',
  });
  app.use('*', (c, next) => {
    if (!isWebPath(c.req.path)) return next();
    const { incoming, outgoing } = c.env as HttpBindings;
    return new Promise<Response>((done) => {
      outgoing.once('close', () => done(RESPONSE_ALREADY_SENT));
      vite.middlewares(incoming, outgoing, () => done(c.notFound()));
    });
  });
}

server.listen(env.PORT, () => {
  console.log(`Listening on port ${env.PORT}. The app's address is ${env.APP_URL}`);
});
