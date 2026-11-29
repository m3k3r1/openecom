import { Hono } from 'hono';

/**
 * Builds the app with its routes and starts nothing, so a test can call
 * `createApp().request(path)` with no network.
 */
export function createApp() {
  const app = new Hono();

  app.get('/api/health', (c) => c.json({ ok: true }));

  return app;
}
