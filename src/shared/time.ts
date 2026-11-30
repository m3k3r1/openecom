// Lengths of time in milliseconds, and the start of a day in UTC. The server
// and the web app count with the same values, so this file imports nothing.

export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const WEEK_MS = 7 * DAY_MS;

/** The midnight in UTC that the day of `now` began with. */
export function startOfUtcDay(now: number): number {
  return Math.floor(now / DAY_MS) * DAY_MS;
}
