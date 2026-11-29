import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { createAdaptorServer, type HttpBindings } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';
import { type AppDeps, createApp } from './app';
import { createAuth } from './auth/auth';
import { tokenSpendGuard } from './auth/tokens';
import { openDatabase } from './db/client';
import { loadEnv } from './env';
import { createMailer } from './mail';
import { digestTask } from './digest/deliver';
import { accountCheckTask, createScheduler, refreshTask } from './scheduler/scheduler';
import { systemMediaAccess } from './tracker/media';
import { createVexqoProvider } from './vexqo/provider';

const env = loadEnv();
const database = openDatabase(env.DATA_DIR);
const sendMail = env.mail && createMailer(env.mail);
const auth = createAuth({ env, db: database.db, sendMail });
// A request that an agent token causes has to fit into the token's daily credit limit.
const vexqo = createVexqoProvider({ env, db: database.db, guards: [tokenSpendGuard({ db: database.db })] });
const deps: AppDeps = { env, db: database.db, auth, sendMail, vexqo, media: systemMediaAccess() };
const app = createApp(deps);
// What the server does on a schedule. A part that has more such work adds its task here.
const scheduler = createScheduler([accountCheckTask(deps), refreshTask(deps), digestTask(deps)]);
// With no `createServer` option the adaptor makes a plain HTTP server.
const server = createAdaptorServer({ fetch: app.fetch }) as Server;

// A path under /api never falls through to the web app, so an unknown one
// answers 404 and not a page. Neither does the agent endpoint.
const isWebPath = (path: string) => !path.startsWith('/api/') && path !== '/mcp';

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
  scheduler.start();
  console.log('The scheduler looks for refreshes that are due once a minute.');
});

// Closing the database folds its write-ahead log back into the database file.
// A signal ends the process without the 'exit' event, so each one exits by hand.
// A refresh that is cut off here is taken up again after the next start.
process.once('exit', () => {
  scheduler.stop();
  database.close();
});
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => process.exit(0));
}
