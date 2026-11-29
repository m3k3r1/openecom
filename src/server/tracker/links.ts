// What the addresses a creative leads to say about it. A destination is text
// that the party behind the creative wrote, so it is checked before it is
// kept: only an http or https address is ever stored or shown as a link.
// Nothing here makes a request.

import type { LinkKind } from '../../shared/types';

// Parameters that say where a click came from and nothing about the page it
// leads to. Two links that differ only in these lead to the same page.
const TRACKING_PREFIX = 'utm_';
const TRACKING_PARAMETERS = new Set([
  'fbclid',
  'gclid',
  'gclsrc',
  'gbraid',
  'wbraid',
  'dclid',
  'msclkid',
  'ttclid',
  'twclid',
  'yclid',
  'igshid',
  'mc_cid',
  'mc_eid',
  'srsltid',
  '_ga',
  '_gl',
  // The ids Meta fills into a link when the buyer asks for them.
  'campaign_id',
  'adset_id',
  'ad_id',
]);

// A product page of a store has `/products/` and a handle in its path. It can
// sit below a collection or a language, as in `/en-gb/products/pack`.
const PRODUCT_PATH = /(?:^|\/)products\/[^/]+/;

/** One destination of a creative, as it is stored. */
export interface ClassifiedLink {
  /** The normalised address. */
  url: string;
  kind: LinkKind;
}

function isTracking(parameter: string): boolean {
  const name = parameter.toLowerCase();
  return name.startsWith(TRACKING_PREFIX) || TRACKING_PARAMETERS.has(name);
}

/**
 * The address of a destination without its tracking parameters and its
 * fragment, so every link to one page gives the same text. Null for anything
 * but an http or https address.
 */
export function normaliseDestination(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  for (const name of [...url.searchParams.keys()]) {
    if (isTracking(name)) url.searchParams.delete(name);
  }
  url.hash = '';
  return url.toString();
}

/**
 * Says what a normalised destination is: a page on another store when its
 * domain is not the competitor's, a product page, or another kind of page.
 * A competitor with no store has no other store to tell apart. A subdomain of
 * the store counts as the store.
 */
export function classifyDestination(url: string, storeDomain: string | null): LinkKind {
  const { hostname, pathname } = new URL(url);
  const domain = hostname.toLowerCase().replace(/^www\./, '');
  if (storeDomain !== null && domain !== storeDomain && !domain.endsWith(`.${storeDomain}`)) return 'other_store';
  return PRODUCT_PATH.test(pathname) ? 'product' : 'not_product';
}

/**
 * The destinations of one creative, each once and with its kind, in the order
 * the creative gives them. A destination that is no http or https address is
 * left out.
 */
export function classifyLinks(addresses: string[], storeDomain: string | null): ClassifiedLink[] {
  const links = new Map<string, ClassifiedLink>();
  for (const address of addresses) {
    const url = normaliseDestination(address);
    if (url === null || links.has(url)) continue;
    links.set(url, { url, kind: classifyDestination(url, storeDomain) });
  }
  return [...links.values()];
}
