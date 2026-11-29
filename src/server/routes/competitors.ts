// The routes of the watchlist, under /api/competitors, with the timeline, the
// creatives and the products of each competitor. Each one needs a session and
// works on the workspace of that session only.

import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { dataSourceName } from '../../shared/name';
import type {
  ApiError,
  ApiErrorCode,
  CompetitorAddedResponse,
  CompetitorListResponse,
  CompetitorPreviewResponse,
  CompetitorResponse,
  CreativeListResponse,
  ProductListResponse,
  TimelineResponse,
} from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import {
  addCompetitor,
  CompetitorError,
  getCompetitor,
  listCompetitors,
  previewCompetitor,
  removeCompetitor,
  updateCompetitor,
} from '../tracker/competitors';
import { listCreatives } from '../tracker/creatives';
import { listProducts } from '../tracker/products';
import { listTimeline, parseTimelineCursor } from '../tracker/timeline';
import { KeyRefusedError, OutOfCreditsError } from '../vexqo/errors';

const STATUS: Record<ApiErrorCode, ContentfulStatusCode> = {
  UNAUTHORIZED: 401,
  INVALID_REQUEST: 400,
  NOT_FOUND: 404,
  KEY_MISSING: 409,
  KEY_REFUSED: 409,
  OUT_OF_CREDITS: 402,
  PAGE_NOT_FOUND: 422,
  NOTHING_TO_MATCH: 422,
  ALREADY_TRACKED: 409,
  PAGE_ALREADY_SET: 409,
};

/** A request that is turned down before it reaches a data function. */
class RequestProblem extends Error {
  readonly problem: ApiError;

  constructor(problem: ApiError) {
    super(problem.message);
    this.name = 'RequestProblem';
    this.problem = problem;
  }
}

/** What to answer for an error a user can act on. Null for any other error. */
function problemOf(error: unknown): ApiError | null {
  if (error instanceof RequestProblem) return error.problem;
  if (error instanceof CompetitorError) return { code: error.code, message: error.message };
  if (error instanceof KeyRefusedError) {
    return { code: 'KEY_REFUSED', message: `${dataSourceName} refused the API key. Check the key in the settings.` };
  }
  if (error instanceof OutOfCreditsError) {
    return {
      code: 'OUT_OF_CREDITS',
      message: `The ${dataSourceName} account has too few credits for this request.`,
      needed: error.needed,
      balance: error.balance,
    };
  }
  return null;
}

// Each message below continues a sentence that starts with the field's name.
// A field the web app has no value for may be left out or sent as null.
const text = (max: number) => z.string({ error: 'must be text' }).trim().max(max, { error: 'is too long' });
const optionalText = (max: number) =>
  text(max)
    .nullish()
    .transform((value) => value || undefined);

const country = z
  .string({ error: 'must be a two-letter country code or ALL' })
  .trim()
  .regex(/^(?:all|[a-z]{2})$/i, { error: 'must be a two-letter country code or ALL' })
  .transform((value) => value.toUpperCase());

const pageFields = {
  pageId: z
    .string({ error: 'must be the id of the page, in digits' })
    .regex(/^\d+$/, { error: 'must be the id of the page, in digits' })
    .nullish()
    .transform((value) => value ?? undefined),
  pageName: optionalText(300),
  // Only an http or https address is kept, since the web app shows it as a link.
  pageProfileUrl: z
    .url({ protocol: /^https?$/, error: 'must be an http or https address' })
    .max(2048, { error: 'is too long' })
    .nullish()
    .transform((value) => value ?? undefined),
};

const previewBody = z.object({
  store: optionalText(2048),
  page: optionalText(2048),
  country: country.default('ALL'),
  loadStoppedCreatives: z.boolean({ error: 'must be true or false' }).default(true),
});

const addBody = z.object({
  store: optionalText(2048),
  ...pageFields,
  name: optionalText(200),
  country: country.default('ALL'),
  loadStoppedCreatives: z.boolean({ error: 'must be true or false' }).default(true),
});

const changeBody = z.object({
  name: text(200).min(1, { error: 'must not be empty' }).optional(),
  country: country.optional(),
  refreshIntervalHours: z
    .number({ error: 'must be a whole number of hours' })
    .int({ error: 'must be a whole number of hours' })
    .min(1, { error: 'must be at least 1' })
    // The estimate works in months of 30 days, so an interval ends there.
    .max(720, { error: 'must be at most 720, which is 30 days' })
    .optional(),
  paused: z.boolean({ error: 'must be true or false' }).optional(),
  store: optionalText(2048),
  ...pageFields,
});

/** Reads the JSON body of a request against a schema, or turns the request down. */
async function readBody<Schema extends z.ZodType>(c: Context<AppEnv>, schema: Schema): Promise<z.output<Schema>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.');
  throw new RequestProblem({
    code: 'INVALID_REQUEST',
    message: field ? `${field} ${issue?.message}.` : 'The request needs a JSON body.',
  });
}

function noSuchCompetitor(): RequestProblem {
  return new RequestProblem({ code: 'NOT_FOUND', message: 'No such competitor.' });
}

export function competitorRoutes({ db, env, vexqo }: Pick<AppDeps, 'db' | 'env' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.use('*', requireSession);

  routes.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    const problem = problemOf(error);
    // Anything else is a fault of the server or the data source, and the app answers it as one.
    if (!problem) throw error;
    return c.json(problem, STATUS[problem.code]);
  });

  // Looks a competitor up and saves nothing. The credits it costs are recorded under the user.
  routes.post('/preview', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, previewBody);
    const preview = await previewCompetitor(vexqo, workspaceId, input, { kind: 'user' });
    return c.json({ preview } satisfies CompetitorPreviewResponse);
  });

  routes.post('/', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, addBody);
    const added = addCompetitor(db, workspaceId, input, Date.now());
    return c.json(added satisfies CompetitorAddedResponse, added.created ? 201 : 200);
  });

  routes.get('/', (c) => {
    const competitors = listCompetitors(db, currentWorkspaceId(c));
    return c.json({ competitors } satisfies CompetitorListResponse);
  });

  routes.get('/:id', (c) => {
    const competitor = getCompetitor(db, currentWorkspaceId(c), c.req.param('id'));
    if (!competitor) throw noSuchCompetitor();
    return c.json({ competitor } satisfies CompetitorResponse);
  });

  // The timeline, the newest entries first. `cursor` is the `nextCursor` of the page before.
  routes.get('/:id/timeline', (c) => {
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : parseTimelineCursor(given);
    if (given !== undefined && cursor === null) {
      throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'cursor is not one that a timeline page gave.' });
    }
    const page = listTimeline(db, currentWorkspaceId(c), c.req.param('id'), cursor);
    if (!page) throw noSuchCompetitor();
    return c.json(page satisfies TimelineResponse);
  });

  // The creatives: all of them, or with `state` only those that are `live` or `stopped`.
  routes.get('/:id/creatives', (c) => {
    const state = c.req.query('state');
    if (state !== undefined && state !== 'live' && state !== 'stopped') {
      throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'state must be live or stopped.' });
    }
    const creatives = listCreatives(db, currentWorkspaceId(c), c.req.param('id'), state);
    if (!creatives) throw noSuchCompetitor();
    return c.json({ creatives } satisfies CreativeListResponse);
  });

  // The products the creatives lead to, with what the last check of each found.
  routes.get('/:id/products', (c) => {
    const products = listProducts(db, currentWorkspaceId(c), c.req.param('id'));
    if (!products) throw noSuchCompetitor();
    return c.json({ products } satisfies ProductListResponse);
  });

  routes.patch('/:id', async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const changes = await readBody(c, changeBody);
    const competitor = updateCompetitor(db, workspaceId, c.req.param('id'), changes, Date.now());
    if (!competitor) throw noSuchCompetitor();
    return c.json({ competitor } satisfies CompetitorResponse);
  });

  routes.delete('/:id', (c) => {
    if (!removeCompetitor(db, currentWorkspaceId(c), c.req.param('id'), env.DATA_DIR)) throw noSuchCompetitor();
    return c.body(null, 204);
  });

  return routes;
}
