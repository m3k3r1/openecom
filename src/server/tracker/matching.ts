// Ties a store to the page that runs its creatives, from what the creatives
// themselves say. No request names the store of a page or the page of a
// store, so both are read off the addresses the creatives lead to. Nothing
// here makes a request: the caller reads or searches, and these functions
// work on what came back.

import type { PageSummary } from '../../shared/types';
import type { Creative } from '../vexqo/types';

// A domain: labels of letters, digits and hyphens, the last one starting with
// a letter. An IP address and a single word such as `localhost` are none.
const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

// Labels that stand between a brand and a country code, as in `brand.co.uk`.
const SECOND_LEVEL_LABELS = new Set(['co', 'com', 'net', 'org']);

// A profile address with this path names its page by a number in the query,
// so the path says nothing about the page.
const NUMBERED_PROFILE_PATH = 'profile.php';

// The data source takes a search text of 100 characters at most.
const MAX_SEARCH_TEXT = 100;

/** Parses an address a person typed, with or without `https://` in front. */
function parseAddress(text: string): URL | null {
  const given = text.trim();
  if (given === '' || /\s/.test(given)) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `https://${given}`);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/** The domain an address is on, in lower case and with no `www.`. Null when it is on none. */
function domainOf(address: string): string | null {
  const url = parseAddress(address);
  if (!url) return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
  return DOMAIN.test(host) ? host : null;
}

/**
 * The identity of a store: its domain, however the address was written. An
 * address with `www.`, a bare domain and the address of a page of the store
 * all give the same one. Any other subdomain stays, because it can be a
 * store of its own. Returns null for a text that names no domain.
 */
export function normaliseStoreAddress(address: string): string | null {
  return domainOf(address);
}

/**
 * The word to search for when looking for the page of a store: the label of
 * its domain that names the brand, such as `north-peak` in
 * `shop.north-peak.co.uk`.
 */
export function brandWord(storeDomain: string): string {
  const labels = storeDomain.split('.').slice(0, -1);
  const last = labels.at(-1);
  if (labels.length > 1 && last !== undefined && SECOND_LEVEL_LABELS.has(last)) labels.pop();
  return labels.at(-1) ?? storeDomain;
}

/** How a person named a page: by its id, or by the address of its profile. */
export type PageReference =
  | { kind: 'id'; pageId: string }
  | {
      kind: 'profile';
      /** The address as it was given. */
      address: string;
      /** The name in the address, to search for. Null when the address has none. */
      pathName: string | null;
    };

function facebookPath(address: string): { segments: string[]; url: URL } | null {
  const url = parseAddress(address);
  if (!url) return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return null;
  return { segments: url.pathname.split('/').filter((segment) => segment !== ''), url };
}

function decoded(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Reads a page given as its numeric id, as the address of its Ad Library
 * page, which carries the id, or as its facebook.com address. Returns null
 * for anything else, and for a library address that names no page.
 */
export function parsePageReference(text: string): PageReference | null {
  const given = text.trim();
  if (/^\d+$/.test(given)) return { kind: 'id', pageId: given };

  const path = facebookPath(given);
  if (!path) return null;
  const [first, second] = path.segments;

  if (first === 'ads' && second === 'library') {
    const pageId = path.url.searchParams.get('view_all_page_id');
    return pageId !== null && /^\d+$/.test(pageId) ? { kind: 'id', pageId } : null;
  }

  const name = first === undefined || first === NUMBERED_PROFILE_PATH ? null : decoded(first);
  return { kind: 'profile', address: given, pathName: name !== null && name.length <= MAX_SEARCH_TEXT ? name : null };
}

/** A profile address reduced to what names the page, so that two ways to write it compare equal. */
function profileKey(address: string): string | null {
  const path = facebookPath(address);
  if (!path || path.segments.length === 0) return null;
  return path.segments.join('/').toLowerCase();
}

function pageOf(creative: Creative): PageSummary | null {
  if (creative.pageId === null) return null;
  return { id: creative.pageId, name: creative.pageName, profileUrl: creative.pageProfileUrl };
}

/**
 * The page among `creatives` whose profile address is `profileAddress`. A
 * search by a page's name also finds other pages, and only an equal profile
 * address shows which one was meant.
 */
export function pageWithProfile(creatives: Creative[], profileAddress: string): PageSummary | null {
  const wanted = profileKey(profileAddress);
  if (wanted === null) return null;
  for (const creative of creatives) {
    const page = pageOf(creative);
    if (page?.profileUrl && profileKey(page.profileUrl) === wanted) return page;
  }
  return null;
}

/** The domains a creative leads to, each once. */
function linkedDomains(creative: Creative): Set<string> {
  return new Set(creative.links.flatMap((link) => domainOf(link) ?? []));
}

/**
 * The store to propose for a page: the domain that most of its creatives lead
 * to. Each creative counts once for a domain. Null when none leads anywhere.
 */
export function mostLinkedDomain(creatives: Creative[]): string | null {
  const counts = new Map<string, number>();
  for (const creative of creatives) {
    for (const domain of linkedDomains(creative)) counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  let best: string | null = null;
  let most = 0;
  for (const [domain, count] of counts) {
    if (count > most) {
      best = domain;
      most = count;
    }
  }
  return best;
}

/**
 * The page to propose for a store: the one whose creatives lead to the store's
 * domain or to a subdomain of it. When several pages do, as a reseller's may,
 * it is the page with the most such creatives. Null when none does.
 */
export function pageLinkingTo(creatives: Creative[], storeDomain: string): PageSummary | null {
  const found = new Map<string, { page: PageSummary; count: number }>();
  for (const creative of creatives) {
    const page = pageOf(creative);
    if (!page) continue;
    const leadsThere = [...linkedDomains(creative)].some(
      (domain) => domain === storeDomain || domain.endsWith(`.${storeDomain}`),
    );
    if (!leadsThere) continue;
    const entry = found.get(page.id);
    if (entry) entry.count += 1;
    else found.set(page.id, { page, count: 1 });
  }
  let best: { page: PageSummary; count: number } | null = null;
  for (const entry of found.values()) {
    if (best === null || entry.count > best.count) best = entry;
  }
  return best?.page ?? null;
}

/** Names the product a link leads to, by its store and handle. Null for a link that is no product page. */
function productKey(link: string): string | null {
  const domain = domainOf(link);
  const url = parseAddress(link);
  if (domain === null || url === null) return null;
  const handle = /(?:^|\/)products\/([^/]+)/.exec(url.pathname)?.[1];
  return handle === undefined ? null : `${domain}/products/${handle.toLowerCase()}`;
}

/**
 * How many distinct products the creatives lead to. A link counts as a
 * product when its path has `/products/` and a handle. It is a count for the
 * cost estimate, made before any product is read.
 */
export function countProductLinks(creatives: Creative[]): number {
  const products = new Set<string>();
  for (const creative of creatives) {
    for (const link of creative.links) {
      const key = productKey(link);
      if (key !== null) products.add(key);
    }
  }
  return products.size;
}
