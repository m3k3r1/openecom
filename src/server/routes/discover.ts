// The route of discovery by keyword, under /api/discover. A search needs a
// session, spends credits on the workspace's key and is recorded under the
// user. Adding a result to the watchlist goes through the routes of the
// competitors, with the page id of the result.

import { Hono } from 'hono';
import { z } from 'zod';
import { dataSourceName } from '../../shared/name';
import type { ApiError, DiscoverSearchResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { DiscoverError, searchByKeyword } from '../discover/search';
import { KeyRefusedError, OutOfCreditsError } from '../vexqo/errors';
import { answerProblems, readBody } from './problems';

/** What to answer for an error of the search or the data source that a user can act on. Null for any other error. */
function problemOf(error: unknown): ApiError | null {
  if (error instanceof DiscoverError) return { code: error.code, message: error.message };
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

// The shape only. The search itself checks what the values may be.
const searchBody = z.object({
  query: z.string({ error: 'must be text' }),
  country: z.string({ error: 'must be a two-letter country code or ALL' }).nullish(),
  cursor: z.string({ error: 'must be text' }).nullish(),
});

export function discoverRoutes({ db, vexqo }: Pick<AppDeps, 'db' | 'vexqo'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems(problemOf));

  routes.post('/search', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const input = await readBody(c, searchBody);
    const answer = await searchByKeyword({ db, vexqo }, workspaceId, input, { kind: 'user' });
    return c.json(answer satisfies DiscoverSearchResponse);
  });

  return routes;
}
