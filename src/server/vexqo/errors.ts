// The ways a request to the data source fails, each as a class of its own, so
// a caller can tell them apart with `instanceof` or by `kind`.

export type VexqoErrorKind =
  | 'key_refused'
  | 'out_of_credits'
  | 'rate_limited'
  | 'cursor_expired'
  | 'source_failure'
  | 'timed_out'
  | 'unexpected';

export interface VexqoErrorDetails {
  /** The HTTP status of the answer. Null when no answer came. */
  status?: number | null;
  /** What the data source said went wrong. */
  detail?: string | null;
  /** The request id of the answer, for a question to the data source's support. */
  requestId?: string | null;
}

/**
 * A request to the data source failed. Thrown as it is, with the kind
 * `unexpected`, for an answer the client has no better name for: a status it
 * does not know, or a body it cannot read.
 */
export class VexqoError extends Error {
  readonly kind: VexqoErrorKind;
  readonly status: number | null;
  readonly detail: string | null;
  readonly requestId: string | null;

  constructor(message: string, details: VexqoErrorDetails = {}, kind: VexqoErrorKind = 'unexpected') {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
    this.status = details.status ?? null;
    this.detail = details.detail ?? null;
    this.requestId = details.requestId ?? null;
  }
}

/** The key is missing, unknown or revoked (401), or its account is suspended (403). */
export class KeyRefusedError extends VexqoError {
  declare readonly kind: 'key_refused';

  constructor(details: VexqoErrorDetails = {}) {
    super('The data source refused the API key', details, 'key_refused');
  }
}

/**
 * The balance does not cover the most the request could cost (402). The data
 * source compares the balance with that largest cost, not with the final charge.
 */
export class OutOfCreditsError extends VexqoError {
  declare readonly kind: 'out_of_credits';
  /** The credits the request could cost at most. Null when the answer did not say. */
  readonly needed: number | null;
  /** The credits the account has left. Null when the answer did not say. */
  readonly balance: number | null;

  constructor(details: VexqoErrorDetails = {}) {
    super('The account has too few credits for this request', details, 'out_of_credits');
    const numbers = /can cost up to (\d+) and the balance is (\d+)/.exec(details.detail ?? '');
    this.needed = numbers ? Number(numbers[1]) : null;
    this.balance = numbers ? Number(numbers[2]) : null;
  }
}

/** The account sent too many requests, runs too many at once, or reached its daily cap (429). */
export class RateLimitedError extends VexqoError {
  /** The seconds the data source asked the client to wait. Null when it named none. */
  readonly retryAfterSeconds: number | null;

  constructor(details: VexqoErrorDetails & { retryAfterSeconds?: number | null } = {}) {
    super('The data source limited the rate of requests', details, 'rate_limited');
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
  }
}

/** The cursor of a long read is no longer kept (410). The read has to start again. */
export class CursorExpiredError extends VexqoError {
  constructor(details: VexqoErrorDetails = {}) {
    super('The cursor of the read has expired', details, 'cursor_expired');
  }
}

/** The data source could not get the data: it failed, was busy or ran out of time (500, 502, 503, 504). */
export class SourceFailureError extends VexqoError {
  readonly retryAfterSeconds: number | null;

  constructor(details: VexqoErrorDetails & { retryAfterSeconds?: number | null } = {}) {
    super('The data source could not answer the request', details, 'source_failure');
    this.retryAfterSeconds = details.retryAfterSeconds ?? null;
  }
}

/**
 * No answer came within the client's own time limit. The data source may
 * still have finished the request and charged for it, so the credits it cost
 * are not known and no usage row is written.
 */
export class TimedOutError extends VexqoError {
  readonly mayHaveCharged = true;

  constructor(timeoutMs: number) {
    const seconds = Math.round(timeoutMs / 1000);
    super(
      `No answer came within ${seconds} seconds. The data source may still have charged for the request`,
      {},
      'timed_out',
    );
  }
}
