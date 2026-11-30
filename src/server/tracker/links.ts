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

// The path of a product page: a language part such as `/en-gb` when there is
// one, anything else, then `/products/` and the handle.
const PRODUCT_ADDRESS_PATH = /^(\/[a-z]{2}(?:-[a-z]{2})?(?=\/))?(?:\/.*?)?\/products\/([^/]+)/i;

/** One destination of a creative, as it is stored. */
export interface ClassifiedLink {
  /** The normalised address. */
  url: string;
  kind: LinkKind;
}

/** The domain a host name is on, in lower case and with no `www.`. */
function domainOfHost(hostname: string): string {
  return hostname.toLowerCase().replace(/^www\./, '');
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

// Every store on Shopify also answers at an address of this form, whatever
// domain of its own it has, and some stores link their creatives to it.
const SHOPIFY_INTERNAL_SUFFIX = '.myshopify.com';

/**
 * Says what a normalised destination is: a page on another store when its
 * domain is not the competitor's, a product page, or another kind of page.
 * A competitor with no store has no other store to tell apart. A subdomain of
 * the store counts as the store.
 *
 * A product page on a store's internal Shopify address is a product of the
 * competitor whose creative leads there, whatever the competitor's own store
 * address is. No request names the internal address of a store, so the
 * creative that carries the link is what ties the two. Any other page on such
 * an address is classed by the store address like every other page.
 */
export function classifyDestination(url: string, storeDomain: string | null): LinkKind {
  const { hostname, pathname } = new URL(url);
  const domain = domainOfHost(hostname);
  const isProductPage = PRODUCT_PATH.test(pathname);
  if (isProductPage && domain.endsWith(SHOPIFY_INTERNAL_SUFFIX)) return 'product';
  if (storeDomain !== null && domain !== storeDomain && !domain.endsWith(`.${storeDomain}`)) return 'other_store';
  return isProductPage ? 'product' : 'not_product';
}

/** A product of a store, named by its address. */
export interface ProductAddress {
  /** The address every link to the product maps to. */
  url: string;
  /** The domain the page is on, in lower case and with no `www.`. */
  storeDomain: string;
  handle: string;
}

/**
 * The product a normalised destination of the kind `product` leads to. Links
 * to one product differ in more than their tracking: one picks a variant, one
 * goes through a collection. All of them give the same address here, which is
 * the store, the language part and the handle. A product is read and paid for
 * once for each such address, so two addresses for one product would cost
 * twice and tell every change twice.
 *
 * The language part stays, because a store can sell at another price there.
 * Null for a destination with no product handle in its path.
 */
export function productAddress(url: string): ProductAddress | null {
  const { protocol, host, hostname, pathname } = new URL(url);
  const [, language = '', handle] = PRODUCT_ADDRESS_PATH.exec(pathname) ?? [];
  if (handle === undefined) return null;
  return {
    url: `${protocol}//${host}${language}/products/${handle}`,
    storeDomain: domainOfHost(hostname),
    handle,
  };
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
