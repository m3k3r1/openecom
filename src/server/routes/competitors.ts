// The routes of the watchlist, under /api/competitors, with the timeline, the
// creatives and the products of each competitor.
//
// A route that writes needs a session and works on the workspace of that
// session only. The eight routes that read answer a session with its
// workspace's own data, and answer from the sample set in ../sample/data when
// there is no session, or when the workspace cannot have data of its own yet.
// So a visitor with no session reads the sample set and nothing else.

import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { COUNTRY_PATTERN, MAX_REFRESH_INTERVAL_HOURS } from '../../shared/limits';
import type {
  CompetitorAddedResponse,
  CompetitorListResponse,
  CompetitorPreviewResponse,
  CompetitorResponse,
  CreativeGroupListResponse,
  CreativeListResponse,
  CreativeSummary,
  CreativeVersionsResponse,
  ProductDetailResponse,
  ProductListResponse,
  TimelineResponse,
} from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentSession, currentWorkspaceId, requireSession } from '../auth/workspace';
import { isSampleCompetitorId, readsSampleData, type SampleData, sampleData } from '../sample/data';
import {
  addCompetitor,
  CompetitorError,
  getCompetitor,
  listCompetitors,
  removeCompetitor,
  updateCompetitor,
} from '../tracker/competitors';
import { creativeVersions, listCreativeGroups, listCreatives } from '../tracker/creatives';
import { previewCompetitor } from '../tracker/preview';
import { getProduct } from '../tracker/product-detail';
import { listProducts } from '../tracker/products';
import { listTimeline, parseTimelineCursor, parseTimelineKind, TIMELINE_KINDS } from '../tracker/timeline';
import { answerProblems, RequestProblem, readBody, userProblem } from './problems';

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
  .regex(COUNTRY_PATTERN, { error: 'must be a two-letter country code or ALL' })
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
    .max(MAX_REFRESH_INTERVAL_HOURS, { error: `must be at most ${MAX_REFRESH_INTERVAL_HOURS}, which is 30 days` })
    .optional(),
  paused: z.boolean({ error: 'must be true or false' }).optional(),
  store: optionalText(2048),
  ...pageFields,
});

function noSuchCompetitor(): RequestProblem {
  return new RequestProblem({ code: 'NOT_FOUND', message: 'No such competitor.' });
}

export function competitorRoutes({ db, env, vexqo }: Pick<AppDeps, 'db' | 'env' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems((error) => userProblem(error, env.APP_MODE, CompetitorError)));

  /**
   * The sample set, for a request that reads it. That is a request with no
   * session, or one of a workspace that cannot have data of its own yet. Null
   * for a request that reads its workspace's own data, which always has a
   * session.
   */
  function sampleFor(c: Context<AppEnv>): SampleData | null {
    const session = currentSession(c);
    if (session && !readsSampleData({ db, vexqo }, session.workspaceId)) return null;
    return sampleData(Date.now());
  }

  /**
   * Turns down a change or a removal of a sample competitor. A workspace that
   * reads its own data has no such competitor, so its request goes on and
   * finds none.
   */
  function refuseSampleChange(workspaceId: string, id: string): void {
    if (isSampleCompetitorId(id) && readsSampleData({ db, vexqo }, workspaceId)) {
      throw new RequestProblem({
        code: 'SAMPLE_READ_ONLY',
        message: 'This competitor is sample data, which cannot be changed or removed.',
      });
    }
  }

  routes.post('/preview', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, previewBody);
    const preview = await previewCompetitor(vexqo, workspaceId, input, { kind: 'user' });
    return c.json({ preview } satisfies CompetitorPreviewResponse);
  });

  routes.post('/', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, addBody);
    // A hosted workspace follows nobody until it has subscribed. A workspace
    // with no key at all may add: its competitor waits for the key.
    const access = vexqo.clientFor({ workspaceId, actor: { kind: 'user' } });
    if (!access.ok && access.reason === 'not_subscribed') {
      throw new RequestProblem({
        code: 'SUBSCRIPTION_REQUIRED',
        message: 'Adding a competitor needs an active subscription.',
      });
    }
    const added = addCompetitor(db, workspaceId, input, Date.now());
    return c.json(added satisfies CompetitorAddedResponse, added.created ? 201 : 200);
  });

  routes.get('/', (c) => {
    const sample = sampleFor(c);
    const competitors = sample ? sample.listCompetitors() : listCompetitors(db, currentWorkspaceId(c), Date.now());
    return c.json({ competitors } satisfies CompetitorListResponse);
  });

  routes.get('/:id', (c) => {
    const id = c.req.param('id');
    const sample = sampleFor(c);
    const competitor = sample ? sample.getCompetitor(id) : getCompetitor(db, currentWorkspaceId(c), id, Date.now());
    if (!competitor) throw noSuchCompetitor();
    return c.json({ competitor } satisfies CompetitorResponse);
  });

  routes.get('/:id/timeline', (c) => {
    const given = c.req.query('cursor');
    const cursor = given === undefined ? null : parseTimelineCursor(given);
    if (given !== undefined && cursor === null) {
      throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'cursor is not one that a timeline page gave.' });
    }
    const asked = c.req.query('kind');
    const kind = asked === undefined ? undefined : (parseTimelineKind(asked) ?? undefined);
    if (asked !== undefined && kind === undefined) {
      const kinds = `${TIMELINE_KINDS.slice(0, -1).join(', ')} or ${TIMELINE_KINDS.at(-1)}`;
      throw new RequestProblem({ code: 'INVALID_REQUEST', message: `kind must be ${kinds}.` });
    }
    const id = c.req.param('id');
    const sample = sampleFor(c);
    // A sample timeline is one page, so it gives no cursor and has no page after one.
    const page = sample ? sample.listTimeline(id, kind) : listTimeline(db, currentWorkspaceId(c), id, cursor, kind);
    if (!page) throw noSuchCompetitor();
    return c.json(page satisfies TimelineResponse);
  });

  /** The `state` a list of creatives is asked for: one of the two, or none for both. */
  function creativeState(c: Context<AppEnv>): CreativeSummary['state'] | undefined {
    const state = c.req.query('state');
    if (state !== undefined && state !== 'live' && state !== 'stopped') {
      throw new RequestProblem({ code: 'INVALID_REQUEST', message: 'state must be live or stopped.' });
    }
    return state;
  }

  routes.get('/:id/creatives', (c) => {
    const state = creativeState(c);
    const id = c.req.param('id');
    const sample = sampleFor(c);
    const creatives = sample ? sample.listCreatives(id, state) : listCreatives(db, currentWorkspaceId(c), id, state);
    if (!creatives) throw noSuchCompetitor();
    return c.json({ creatives } satisfies CreativeListResponse);
  });

  routes.get('/:id/creatives/groups', (c) => {
    const state = creativeState(c);
    const id = c.req.param('id');
    const sample = sampleFor(c);
    const listed = sample
      ? sample.listCreativeGroups(id, state)
      : listCreativeGroups(db, currentWorkspaceId(c), id, state);
    if (!listed) throw noSuchCompetitor();
    return c.json(listed satisfies CreativeGroupListResponse);
  });

  routes.get('/:id/creatives/:creativeId/versions', (c) => {
    const id = c.req.param('id');
    const creativeId = c.req.param('creativeId');
    const sample = sampleFor(c);
    const versions = sample
      ? sample.creativeVersions(id, creativeId)
      : creativeVersions(db, currentWorkspaceId(c), id, creativeId);
    // One answer for a creative that is not there and for one of another competitor or workspace.
    if (!versions) throw new RequestProblem({ code: 'NOT_FOUND', message: 'No such ad.' });
    return c.json(versions satisfies CreativeVersionsResponse);
  });

  routes.get('/:id/products', (c) => {
    const id = c.req.param('id');
    const sample = sampleFor(c);
    const products = sample ? sample.listProducts(id) : listProducts(db, currentWorkspaceId(c), id);
    if (!products) throw noSuchCompetitor();
    return c.json({ products } satisfies ProductListResponse);
  });

  routes.get('/:id/products/:productId', (c) => {
    const id = c.req.param('id');
    const productId = c.req.param('productId');
    const sample = sampleFor(c);
    const product = sample
      ? sample.getProduct(id, productId)
      : getProduct(db, currentWorkspaceId(c), id, productId);
    // One answer for a product that is not there and for one of another competitor or workspace.
    if (!product) throw new RequestProblem({ code: 'NOT_FOUND', message: 'No such product.' });
    return c.json({ product } satisfies ProductDetailResponse);
  });

  routes.patch('/:id', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const id = c.req.param('id');
    refuseSampleChange(workspaceId, id);
    const changes = await readBody(c, changeBody);
    const competitor = updateCompetitor(db, workspaceId, id, changes, Date.now());
    if (!competitor) throw noSuchCompetitor();
    return c.json({ competitor } satisfies CompetitorResponse);
  });

  routes.delete('/:id', requireSession, (c) => {
    const workspaceId = currentWorkspaceId(c);
    const id = c.req.param('id');
    refuseSampleChange(workspaceId, id);
    if (!removeCompetitor(db, workspaceId, id, env.DATA_DIR)) throw noSuchCompetitor();
    return c.body(null, 204);
  });

  return routes;
}
