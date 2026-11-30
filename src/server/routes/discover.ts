// The route of discovery by keyword, under /api/discover. A search needs a
// session, spends credits on the workspace's key and is recorded under the
// user. Adding a result to the watchlist goes through the routes of the
// competitors, with the page id of the result.

import { Hono } from 'hono';
import { z } from 'zod';
import type { DiscoverSearchResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { DiscoverError, searchByKeyword } from '../discover/search';
import { answerProblems, readBody, userProblem } from './problems';

// The shape only. The search itself checks what the values may be.
const searchBody = z.object({
  query: z.string({ error: 'must be text' }),
  country: z.string({ error: 'must be a two-letter country code or ALL' }).nullish(),
  cursor: z.string({ error: 'must be text' }).nullish(),
});

export function discoverRoutes({ db, env, vexqo }: Pick<AppDeps, 'db' | 'env' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems((error) => userProblem(error, env.APP_MODE, DiscoverError)));

  routes.post('/search', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, searchBody);
    const answer = await searchByKeyword({ db, vexqo }, workspaceId, input, { kind: 'user' });
    return c.json(answer satisfies DiscoverSearchResponse);
  });

  return routes;
}
