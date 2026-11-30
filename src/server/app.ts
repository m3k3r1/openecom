import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { type Auth, handleAuth } from './auth/auth';
import { type AppEnv, resolveSession } from './auth/workspace';
import type { HostedBilling } from './billing/allowance';
import type { Database } from './db/client';
import type { Env } from './env';
import type { SendMail } from './mail';
import { mcpRoutes } from './mcp/server';
import { appStateRoutes } from './routes/app-state';
import { billingRoutes } from './routes/billing';
import { competitorRoutes } from './routes/competitors';
import { digestSettingsRoutes } from './routes/digest-settings';
import { discoverRoutes } from './routes/discover';
import { mediaRoutes } from './routes/media';
import { providerUnavailable, statusOf } from './routes/problems';
import { settingsRoutes } from './routes/settings';
import { agentTokenRoutes } from './routes/tokens';
import { usageRoutes } from './routes/usage';
import type { MediaAccess } from './tracker/media';
import { ProviderUnavailableError, type VexqoProvider } from './vexqo/provider';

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
  /**
   * The subscriptions, balances and payment provider of the hosted version.
   * Make it with `createHostedBilling`. It is undefined on a server that
   * sells no subscriptions: a self-hosted install, and a hosted one with no
   * billing settings.
   */
  billing: HostedBilling | undefined;
}

/**
 * Builds the app with its routes and starts nothing, so a test can call
 * `createApp(deps).request(path)` with no network.
 */
export function createApp(deps: AppDeps) {
  const app = new Hono<AppEnv>();

  // A group of routes answers the problems it knows and throws the rest on,
  // and they arrive here. The server's own key failing is such a rest for a
  // group that was written for a workspace's own key. Anything else is
  // answered the way the framework does by itself.
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    if (error instanceof ProviderUnavailableError) {
      return c.json(providerUnavailable(), statusOf('PROVIDER_UNAVAILABLE'));
    }
    console.error(error);
    return c.text('Internal Server Error', 500);
  });

  app.get('/api/health', (c) => c.json({ ok: true }));

  // Public offers only. The separate marketing site reads these without a
  // session, so its displayed prices come from the checkout configuration.
  app.get('/api/plans', (c) => {
    c.header('Access-Control-Allow-Origin', '*');
    return c.json({
      available: deps.billing !== undefined,
      tiers: deps.billing?.plan.tiers.map(({ id, name, monthlyPriceCents, includedUsageMicros }) =>
        ({ id, name, monthlyPriceCents, includedUsageMicros })) ?? [],
      rateMicrosPerCredit: deps.billing?.rateMicrosPerCredit ?? null,
    });
  });

  // Sign-up, sign-in, sign-out and password reset. better-auth routes the
  // addresses below this one by itself.
  app.on(['GET', 'POST'], '/api/auth/*', handleAuth(deps));

  // Every route registered after this line can read the session. The routes
  // above never get here, because they answer without calling the next handler.
  app.use('/api/*', resolveSession(deps));

  app.route('/api/agent-tokens', agentTokenRoutes(deps));
  app.route('/api/app-state', appStateRoutes(deps));
  // Only a server that sells subscriptions has billing routes. On any other, their addresses answer 404.
  if (deps.billing) app.route('/api/billing', billingRoutes(deps, deps.billing));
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
