import { Hono } from 'hono';
import { type Auth, handleAuth } from './auth/auth';
import { type AppEnv, resolveSession } from './auth/workspace';
import type { Database } from './db/client';
import type { Env } from './env';
import type { SendMail } from './mail';
import { mcpRoutes } from './mcp/server';
import { appStateRoutes } from './routes/app-state';
import { competitorRoutes } from './routes/competitors';
import { digestSettingsRoutes } from './routes/digest-settings';
import { discoverRoutes } from './routes/discover';
import { mediaRoutes } from './routes/media';
import { settingsRoutes } from './routes/settings';
import { agentTokenRoutes } from './routes/tokens';
import { usageRoutes } from './routes/usage';
import type { MediaAccess } from './tracker/media';
import type { VexqoProvider } from './vexqo/provider';

/**
 * What the routes and the services behind them work with. `createApp` gets
 * one of these and hands it on, so nothing reads the settings or opens the
 * database by itself. A part of the server that needs more adds a member here.
 */
export interface AppDeps {
  env: Env;
  db: Database;
  /** Sign-in. Make it with `createAuth` from the same settings and database. */
  auth: Auth;
  /** Sends one email. Undefined when the settings have no mail server. */
  sendMail: SendMail | undefined;
  /**
   * The one way to a Vexqo client. Make it with `createVexqoProvider`, once
   * for the server, so every client of a key shares that key's queue.
   */
  vexqo: VexqoProvider;
  /**
   * How the server fetches the images and videos of creatives and reads the
   * free disk space. A running server passes `systemMediaAccess()`.
   */
  media: MediaAccess;
}

/**
 * Builds the app with its routes and starts nothing, so a test can call
 * `createApp(deps).request(path)` with no network.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  app.get('/api/health', (c) => c.json({ ok: true }));

  // Sign-up, sign-in, sign-out and password reset. better-auth routes the
  // addresses below this one by itself.
  app.on(['GET', 'POST'], '/api/auth/*', handleAuth(deps));

  // Every route registered after this line can read the session. The routes
  // above never get here, because they answer without calling the next handler.
  app.use('/api/*', resolveSession(deps));

  app.route('/api/agent-tokens', agentTokenRoutes(deps));
  app.route('/api/app-state', appStateRoutes(deps));
  app.route('/api/competitors', competitorRoutes(deps));
  app.route('/api/discover', discoverRoutes(deps));
  app.route('/api/media', mediaRoutes(deps));
  app.route('/api/settings', settingsRoutes(deps));
  app.route('/api/settings/digest', digestSettingsRoutes(deps));
  app.route('/api/usage', usageRoutes(deps));

  // The agent endpoint. It is outside /api/ on purpose: it reads no session,
  // only the agent token a request carries.
  app.route('/mcp', mcpRoutes(deps));

  return app;
}
