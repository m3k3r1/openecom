// How the web app talks to its own server: one function that sends a request
// and returns the parsed answer, and one error for a request the server turned
// down. The error carries the server's stable code, so a caller decides by the
// code and never by the message.

import type { ApiError, ApiErrorCode } from '../../shared/types';

/**
 * A code of this app's API, or one of the sign-in service, which has codes of
 * its own. `UNKNOWN` stands for an answer that carried none, and `NETWORK` for
 * a request that got no answer.
 */
export type ProblemCode = ApiErrorCode | 'UNKNOWN' | 'NETWORK' | (string & {});

/** A request the server turned down, or one that got no answer. */
export class ApiProblem extends Error {
  readonly code: ProblemCode;
  /** The HTTP status. Zero when no answer came. */
  readonly status: number;
  /** With `OUT_OF_CREDITS`: the most credits the refused request could cost. */
  readonly needed: number | null;
  /** With `OUT_OF_CREDITS`: the credits the account has left. */
  readonly balance: number | null;

  constructor(problem: {
    code: ProblemCode;
    message: string;
    status: number;
    needed?: number | null;
    balance?: number | null;
  }) {
    super(problem.message);
    this.name = 'ApiProblem';
    this.code = problem.code;
    this.status = problem.status;
    this.needed = problem.needed ?? null;
    this.balance = problem.balance ?? null;
  }
}

const NO_ANSWER = 'The server did not answer. Check your connection and try again.';

function fallbackMessage(status: number): string {
  if (status === 429) return 'Too many tries in a short time. Wait a minute and try again.';
  if (status >= 500) return 'The server could not finish this. Try again in a moment.';
  return 'The request was turned down.';
}

/**
 * Sends a request to the app's own server and returns the parsed JSON answer,
 * or undefined for an answer with no content. A body is sent as JSON. Throws
 * an `ApiProblem` for any answer that is not a success.
 */
export async function api<Answer = undefined>(
  path: string,
  options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<Answer> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: options.body === undefined ? undefined : { 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      // The session is a cookie of this origin.
      credentials: 'same-origin',
      signal: options.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiProblem({ code: 'NETWORK', message: NO_ANSWER, status: 0 });
  }

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text === '' ? undefined : JSON.parse(text);
  } catch {
    parsed = undefined;
  }

  if (response.ok) return parsed as Answer;

  const problem = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Partial<ApiError>;
  throw new ApiProblem({
    code: typeof problem.code === 'string' ? problem.code : 'UNKNOWN',
    message: typeof problem.message === 'string' && problem.message !== '' ? problem.message : fallbackMessage(response.status),
    status: response.status,
    needed: typeof problem.needed === 'number' ? problem.needed : null,
    balance: typeof problem.balance === 'number' ? problem.balance : null,
  });
}

/** The sentence to show for a failure of a request. */
export function problemMessage(error: unknown): string {
  if (error instanceof ApiProblem) return error.message;
  return 'Something went wrong. Try again in a moment.';
}

/** Whether the failure has this code. */
export function hasCode(error: unknown, code: ProblemCode): error is ApiProblem {
  return error instanceof ApiProblem && error.code === code;
}

/**
 * The sentence for a refused request, with the field it is about named the
 * way the form names it. The server starts the sentence for a wrong field
 * with the field's name in the request, as in "sendHour must be between 0 and
 * 23.", and a form knows that field by a label. `labels` gives the words that
 * stand in for each name. `field` is the name, so the form can mark its
 * control, or null when the sentence names none of them.
 */
export function problemInWords(
  error: unknown,
  labels: Record<string, string>,
): { field: string | null; message: string } {
  const message = problemMessage(error);
  if (!hasCode(error, 'INVALID_REQUEST')) return { field: null, message };
  const name = message.split(' ', 1)[0] ?? '';
  const label = Object.hasOwn(labels, name) ? labels[name] : undefined;
  if (label === undefined) return { field: null, message };
  return { field: name, message: `${label}${message.slice(name.length)}` };
}
