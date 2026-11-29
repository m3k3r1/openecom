// Guards tenant isolation. It reads the app's route table, and for every
// route whose address takes a value it asks, as one workspace, for a record
// of another. The cases are in test/sweep-cases.ts.

import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDeps, signUp, type TestDeps } from '../../../test/helpers';
import { type SweepCase, type SweepContext, sweepCases } from '../../../test/sweep-cases';
import { createApp } from '../app';
import { type AppEnv, currentWorkspaceId, resolveSession } from './workspace';

type App = ReturnType<typeof createApp>;

// better-auth routes its own addresses below this one and keeps no record
// that belongs to a workspace, so the sweep leaves it out.
const SIGN_IN_ROUTES = '/api/auth/*';

interface SweptRoute {
  method: string;
  path: string;
}

/**
 * The routes whose address takes a value: a `:name` part, or a `*` on a route
 * for one method. A `*` on a route for every method is how a middleware is
 * mounted, and the route table cannot tell the two apart any other way.
 */
function routesThatTakeAValue(app: App): SweptRoute[] {
  const found = new Map<string, SweptRoute>();
  for (const { method, path } of app.routes) {
    const parts = path.split('/');
    const hasName = parts.some((part) => part.startsWith(':'));
    const hasWildcard = parts.includes('*') && method !== 'ALL' && path !== SIGN_IN_ROUTES;
    if (hasName || hasWildcard) found.set(`${method} ${path}`, { method, path });
  }
  return [...found.values()];
}

/** Whether the request would reach the route, by the router's own matching. */
async function reaches(request: Request, route: SweptRoute): Promise<boolean> {
  const methods = route.method === 'ALL' ? ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] : [route.method];
  const probe = new Hono().on(methods, route.path, (c) => c.body(null, 204));
  return (await probe.request(new Request(request.url, { method: request.method }))).status === 204;
}

function withSession(request: Request, headers: Record<string, string>): Request {
  const merged = new Headers(request.headers);
  for (const [name, value] of Object.entries(headers)) merged.set(name, value);
  return new Request(request, { headers: merged });
}

/** Runs every case against the app and returns what is wrong, one line for each problem. */
async function sweep(app: App, cases: Record<string, SweepCase>, context: SweepContext): Promise<string[]> {
  const problems: string[] = [];
  for (const route of routesThatTakeAValue(app)) {
    const name = `${route.method} ${route.path}`;
    const makeRequest = cases[name];
    if (!makeRequest) {
      problems.push(`${name} takes a value from the address and has no case in test/sweep-cases.ts`);
      continue;
    }

    const request = await makeRequest(context);
    if (!(await reaches(request, route))) {
      const asked = `${request.method} ${new URL(request.url).pathname}`;
      problems.push(`the case for ${name} asks for ${asked}, which is another route`);
      continue;
    }

    const asStranger = await app.request(withSession(request.clone(), context.first.headers));
    if (asStranger.status !== 404) {
      problems.push(
        `${name} answered ${asStranger.status} to a workspace that does not own the record. It must answer 404`,
      );
    }
    const asOwner = await app.request(withSession(request, context.second.headers));
    if (asOwner.status === 404) {
      problems.push(`${name} answered 404 to the workspace that owns the record, so its case proves nothing`);
    }
  }
  return problems;
}

let test: TestDeps;
let context: SweepContext;

beforeAll(async () => {
  test = createTestDeps({ APP_MODE: 'hosted', APP_URL: 'https://app.example' });
  context = { deps: test.deps, first: await signUp(test.deps), second: await signUp(test.deps) };
});

afterAll(() => {
  test.cleanup();
});

describe('the app', () => {
  it('answers 404 on every route that takes a value, when asked for a record of another workspace', async () => {
    expect(await sweep(createApp(test.deps), sweepCases, context)).toEqual([]);
  });
});

// These tests run the sweep on an app of their own, which has the session and
// the routes a test adds and nothing else, to show that it passes a route that
// filters by workspace and fails on each way to get it wrong.
describe('the sweep', () => {
  const things = new Map<string, { workspaceId: string; name: string }>();

  const createTheirThing: SweepCase = ({ second }) => {
    const id = crypto.randomUUID();
    things.set(id, { workspaceId: second.workspaceId, name: 'Theirs' });
    return new Request(`http://localhost/api/things/${id}`);
  };

  function appWith(addRoutes: (app: App) => void): App {
    const app: App = new Hono<AppEnv>();
    app.use('/api/*', resolveSession(test.deps));
    addRoutes(app);
    return app;
  }

  const filtered = (app: App) =>
    app.get('/api/things/:id', (c) => {
      const thing = things.get(c.req.param('id'));
      return thing?.workspaceId === currentWorkspaceId(c) ? c.json(thing) : c.notFound();
    });

  it('passes a route that filters by workspace and has a case', async () => {
    const app = appWith(filtered);

    expect(await sweep(app, { 'GET /api/things/:id': createTheirThing }, context)).toEqual([]);
  });

  it('fails on a route that takes a value and has no case', async () => {
    const app = appWith((app) => {
      filtered(app);
      app.delete('/api/things/:id', (c) => c.notFound());
    });

    expect(await sweep(app, { 'GET /api/things/:id': createTheirThing }, context)).toEqual([
      'DELETE /api/things/:id takes a value from the address and has no case in test/sweep-cases.ts',
    ]);
  });

  it('fails on a route with a wildcard for one method and no case, and leaves a middleware mount alone', async () => {
    const app = appWith((app) => {
      app.use('/api/things/*', (_c, next) => next());
      app.get('/api/files/*', (c) => c.notFound());
    });

    expect(await sweep(app, {}, context)).toEqual([
      'GET /api/files/* takes a value from the address and has no case in test/sweep-cases.ts',
    ]);
  });

  it('fails on a handler that returns a record of another workspace', async () => {
    const app = appWith((app) =>
      app.get('/api/things/:id', (c) => {
        currentWorkspaceId(c);
        const thing = things.get(c.req.param('id'));
        return thing ? c.json(thing) : c.notFound();
      }),
    );

    expect(await sweep(app, { 'GET /api/things/:id': createTheirThing }, context)).toEqual([
      'GET /api/things/:id answered 200 to a workspace that does not own the record. It must answer 404',
    ]);
  });

  it('fails on a case whose request the owner cannot reach either', async () => {
    const app = appWith(filtered);
    const askForNothing: SweepCase = () => new Request('http://localhost/api/things/no-such-thing');

    expect(await sweep(app, { 'GET /api/things/:id': askForNothing }, context)).toEqual([
      'GET /api/things/:id answered 404 to the workspace that owns the record, so its case proves nothing',
    ]);
  });

  it('fails on a case that asks for another route', async () => {
    const app = appWith(filtered);
    const askElsewhere: SweepCase = () => new Request('http://localhost/api/other/1');

    expect(await sweep(app, { 'GET /api/things/:id': askElsewhere }, context)).toEqual([
      'the case for GET /api/things/:id asks for GET /api/other/1, which is another route',
    ]);
  });
});
