// Money on a server that bills its accounts is kept in whole millionths of a
// dollar, because most requests cost less than a cent.

export const MICROS_PER_DOLLAR = 1_000_000;
export const MICROS_PER_CENT = 10_000;

/** An amount in cents, in millionths of a dollar. */
export function centsToMicros(cents: number): number {
  return cents * MICROS_PER_CENT;
}
