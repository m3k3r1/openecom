// What the server and the web app both do with the result of a keyword search.

import type { DiscoverCreative } from './types';

/** The oldest start first. A creative with no start date goes last. */
export function byStart(a: DiscoverCreative, b: DiscoverCreative): number {
  return (a.startedAt ?? Number.POSITIVE_INFINITY) - (b.startedAt ?? Number.POSITIVE_INFINITY);
}
