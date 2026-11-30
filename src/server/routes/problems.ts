// How the routes turn a request down: one status for each error code, the
// error a handler throws for a request it will not serve, and the reading of
// a JSON body against a schema.

import type { Context, ErrorHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import { dataSourceName } from '../../shared/name';
import type { ApiError, ApiErrorCode } from '../../shared/types';
import type { AppEnv } from '../auth/workspace';
import { BALANCE_SHORT, BalanceUsedUpError } from '../billing/allowance';
import type { Env } from '../env';
import { KeyRefusedError, OutOfCreditsError, RateLimitedError } from '../vexqo/errors';
import { ProviderUnavailableError } from '../vexqo/provider';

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
  SAMPLE_READ_ONLY: 403,
  SELF_HOSTED_ONLY: 403,
  SUBSCRIPTION_REQUIRED: 402,
  ALREADY_SUBSCRIBED: 409,
  NO_CUSTOMER_RECORD: 409,
  RATE_LIMITED: 429,
  PROVIDER_UNAVAILABLE: 503,
};

export function statusOf(code: ApiErrorCode): ContentfulStatusCode {
  return STATUS[code];
}

/**
 * What a hosted workspace is told when the data source turns the server's own
 * key down. The key and its account are the operator's, so the answer names
 * neither and asks nothing of the user.
 */
export function providerUnavailable(): ApiError {
  return {
    code: 'PROVIDER_UNAVAILABLE',
    message: 'The data provider is not available right now. Nothing is wrong on your side. Try again later.',
  };
}

/**
 * What to answer for a failure of the data source that the one who asked can
 * act on, or should be told about in words of their own. Null for any other
 * error. The routes that reach the data source for a user share it, so a
 * search and a lookup say the same.
 *
 * On the hosted version the key and its account are the operator's. So a
 * hosted account is never told about a key or about the credits of that
 * account: it hears that the data provider is unavailable. The one shortage
 * that is its own is its balance, on a server that sells subscriptions.
 */
export function sourceProblem(error: unknown, mode: Env['APP_MODE']): ApiError | null {
  const hosted = mode === 'hosted';
  if (error instanceof ProviderUnavailableError) return providerUnavailable();
  if (error instanceof BalanceUsedUpError) {
    // The numbers are the workspace's own: what the request can cost, and what its balance pays for.
    return {
      code: 'OUT_OF_CREDITS',
      message: BALANCE_SHORT,
      needed: error.needed,
      balance: error.balance,
    };
  }
  if (error instanceof KeyRefusedError) {
    if (hosted) return providerUnavailable();
    return { code: 'KEY_REFUSED', message: `${dataSourceName} refused the API key. Check the key in the settings.` };
  }
  if (error instanceof OutOfCreditsError) {
    if (hosted) return providerUnavailable();
    return {
      code: 'OUT_OF_CREDITS',
      message: `The ${dataSourceName} account has too few credits for this request.`,
      needed: error.needed,
      balance: error.balance,
    };
  }
  if (error instanceof RateLimitedError) {
    return {
      code: 'RATE_LIMITED',
      message: 'The data provider takes no more requests right now. Try again in a few minutes.',
    };
  }
  return null;
}

/**
 * What to answer in place of "no API key is set" on the hosted version,
 * where the key that is missing is the operator's and no account can set one.
 */
export function withoutKeyProblem(problem: ApiError, mode: Env['APP_MODE']): ApiError {
  return mode === 'hosted' && problem.code === 'KEY_MISSING' ? providerUnavailable() : problem;
}

/**
 * What to answer for an error that a user can act on: one of the class
 * `ownError`, which a group of routes throws with a code and a message for
 * the user, or a failure of the data source. Null for any other error.
 */
export function userProblem<Own extends Error & { code: ApiErrorCode }>(
  error: unknown,
  mode: Env['APP_MODE'],
  ownError: abstract new (...args: never[]) => Own,
): ApiError | null {
  if (error instanceof ownError) return withoutKeyProblem({ code: error.code, message: error.message }, mode);
  return sourceProblem(error, mode);
}

/** A request that is turned down before it reaches a data function. */
export class RequestProblem extends Error {
  readonly problem: ApiError;

  constructor(problem: ApiError) {
    super(problem.message);
    this.name = 'RequestProblem';
    this.problem = problem;
  }
}

/**
 * The error handler of a group of routes. It answers a `RequestProblem`, and
 * any other error that `problemOf` knows what to say for, with the problem
 * and the status of its code. Anything else is a fault of the server or the
 * data source, and the app answers it as one.
 */
export function answerProblems(problemOf: (error: unknown) => ApiError | null = () => null): ErrorHandler<AppEnv> {
  return (error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    const problem = error instanceof RequestProblem ? error.problem : problemOf(error);
    if (!problem) throw error;
    // The data provider said how long to wait, and the one who asked is told.
    const wait = error instanceof RateLimitedError ? error.retryAfterSeconds : null;
    return c.json(problem, STATUS[problem.code], wait === null ? undefined : { 'Retry-After': String(wait) });
  };
}

/** Reads the JSON body of a request against a schema, or turns the request down. */
export async function readBody<Schema extends z.ZodType>(
  c: Context<AppEnv>,
  schema: Schema,
): Promise<z.output<Schema>> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue?.path.join('.');
  throw new RequestProblem({
    code: 'INVALID_REQUEST',
    message: field ? `${field} ${issue?.message}.` : 'The request needs a JSON body.',
  });
}
