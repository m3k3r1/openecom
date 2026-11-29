// The agent tokens of a workspace, under /api/agent-tokens: the list, making
// one and revoking one. Every route needs a session and works on the
// workspace of that session only.
//
// The secret of a token is in the answer of the route that makes it and in no
// other answer. No route changes a token: a user who wants another limit
// revokes the token and makes a new one.

import { Hono } from 'hono';
import { z } from 'zod';
import type { AgentTokenCreatedResponse, AgentTokenListResponse } from '../../shared/types';
import type { AppDeps } from '../app';
import { createAgentToken, listAgentTokens, revokeAgentToken } from '../auth/tokens';
import { type AppEnv, currentWorkspaceId, requireSession } from '../auth/workspace';
import { answerProblems, RequestProblem, readBody } from './problems';

// A limit above this is a mistake in the form more likely than a wish.
const MAX_DAILY_CREDIT_LIMIT = 1_000_000;

// Each message below continues a sentence that starts with the field's name.
const createBody = z
  .object({
    name: z
      .string({ error: 'must be text' })
      .trim()
      .min(1, { error: 'must not be empty' })
      .max(100, { error: 'is too long' }),
    maySpend: z.boolean({ error: 'must be true or false' }).default(false),
    dailyCreditLimit: z
      .number({ error: 'must be a whole number of credits' })
      .int({ error: 'must be a whole number of credits' })
      .min(1, { error: 'must be at least 1' })
      .max(MAX_DAILY_CREDIT_LIMIT, { error: `must be at most ${MAX_DAILY_CREDIT_LIMIT}` })
      .nullish(),
  })
  .refine((body) => !body.maySpend || typeof body.dailyCreditLimit === 'number', {
    path: ['dailyCreditLimit'],
    error: 'is required for a token that may spend',
  });

export function agentTokenRoutes({ db }: Pick<AppDeps, 'db'>) {
  const routes = new Hono<AppEnv>();

  routes.onError(answerProblems());

  routes.get('/', requireSession, (c) => {
    const tokens = listAgentTokens(db, currentWorkspaceId(c));
    return c.json({ tokens } satisfies AgentTokenListResponse);
  });

  // Makes a token. It is read-only unless `maySpend` is true, and then it
  // needs the credits it may spend in a day.
  routes.post('/', requireSession, async (c) => {
    const workspaceId = currentWorkspaceId(c);
    const body = await readBody(c, createBody);
    const created = createAgentToken(
      db,
      workspaceId,
      // A limit sent for a read-only token is not kept: such a token spends nothing.
      { name: body.name, dailyCreditLimit: body.maySpend ? (body.dailyCreditLimit ?? null) : null },
      Date.now(),
    );
    return c.json(created satisfies AgentTokenCreatedResponse, 201);
  });

  routes.delete('/:id', requireSession, (c) => {
    if (!revokeAgentToken(db, currentWorkspaceId(c), c.req.param('id'), Date.now())) {
      throw new RequestProblem({ code: 'NOT_FOUND', message: 'No such token.' });
    }
    return c.body(null, 204);
  });

  return routes;
}
