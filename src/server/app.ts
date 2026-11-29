import { Hono } from 'hono';
import type { Database } from './db/client';
import type { Env } from './env';

/**
 * What the routes and the services behind them work with. `createApp` gets
 * one of these and hands it on, so nothing reads the settings or opens the
 * database by itself. A part of the server that needs more adds a member here.
 */
export interface AppDeps {
  env: Env;
  db: Database;
}

/**
 * Builds the app with its routes and starts nothing, so a test can call
 * `createApp(deps).request(path)` with no network.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono();

  app.get('/api/health', (c) => c.json({ ok: true }));

  return app;
}
