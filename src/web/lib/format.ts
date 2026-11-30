// How the web app writes dates, lengths of time, prices, counts and amounts
// of money. Dates and numbers follow the browser's language and time zone.

import { MICROS_PER_CENT, MICROS_PER_DOLLAR } from '../../shared/money';
import { DAY_MS, HOUR_MS, MINUTE_MS } from '../../shared/time';
import type { PageSummary } from '../../shared/types';

const dayFormat = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
const shortDateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});
const numberFormat = new Intl.NumberFormat();
const compactFormat = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

/** The day a moment falls on in the browser's time zone, as `YYYY-MM-DD`. Two moments of one day give the same key. */
export function dayKey(at: number): string {
  const date = new Date(at);
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function formatDay(at: number): string {
  return dayFormat.format(at);
}

export function formatDate(at: number): string {
  return shortDateFormat.format(at);
}

export function formatTime(at: number): string {
  return timeFormat.format(at);
}

export function formatDateTime(at: number): string {
  return dateTimeFormat.format(at);
}

/** A day given as `YYYY-MM-DD` in UTC, written as a date. */
export function formatUtcDay(day: string): string {
  const at = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(at)) return day;
  return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(
    at,
  );
}

/** How long ago or how far ahead a moment is, such as "2 hours ago" or "in 3 days". */
export function formatRelative(at: number, now: number): string {
  const difference = at - now;
  const size = Math.abs(difference);
  if (size < MINUTE_MS) return 'just now';
  if (size < HOUR_MS) return relativeFormat.format(Math.round(difference / MINUTE_MS), 'minute');
  if (size < DAY_MS) return relativeFormat.format(Math.round(difference / HOUR_MS), 'hour');
  return relativeFormat.format(Math.round(difference / DAY_MS), 'day');
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${numberFormat.format(count)} ${count === 1 ? one : many}`;
}

/** A count with its noun, such as "1 ad" or "12 ads". */
export function countOf(count: number, one: string, many?: string): string {
  return plural(count, one, many);
}

/** The time between two moments in whole days, such as "17 days". Under a day it is "less than a day". */
export function formatSpan(from: number, to: number): string {
  const days = Math.floor(Math.max(0, to - from) / DAY_MS);
  return days < 1 ? 'less than a day' : plural(days, 'day');
}

export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/** A large number in short form, such as "3.5M" or "18.4K". A number below a thousand is written out. */
export function formatCompact(value: number): string {
  return compactFormat.format(value);
}

/** A number of credits, such as "1,240 credits". */
export function formatCredits(credits: number): string {
  return plural(credits, 'credit');
}

// The hosted version charges in US dollars, so an amount is written the US way in every browser.
const dollarFormat = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

/**
 * An amount in millionths of a dollar, in dollars and cents, such as
 * "$10.00". An amount above nothing and under a cent is "less than $0.01":
 * most requests cost that little, and "$0.00" would call them free.
 */
export function formatDollars(micros: number): string {
  if (micros > 0 && micros < MICROS_PER_CENT) return 'less than $0.01';
  // Whole cents first, so half a cent rounds up whatever its binary fraction is.
  return dollarFormat.format(Math.round(micros / MICROS_PER_CENT) / 100);
}

/**
 * The price of one credit, in millionths of a dollar, with every digit it
 * has and two at least, such as "$0.003136". A price under a cent would say
 * nothing in dollars and cents.
 */
export function formatDollarRate(microsPerCredit: number): string {
  const [whole = '0', fraction = ''] = (microsPerCredit / MICROS_PER_DOLLAR).toFixed(6).split('.');
  return ['$', whole, '.', fraction.replace(/0+$/, '').padEnd(2, '0')].join('');
}

/** What a number of credits costs at a rate in millionths of a dollar a credit, in dollars. */
export function creditsInDollars(credits: number, rateMicrosPerCredit: number): string {
  return formatDollars(credits * rateMicrosPerCredit);
}

/**
 * A number of credits with its dollar amount beside it, such as
 * "360 credits ($1.13)". The rate is null on a server that bills nobody, and
 * the answer is then the credits alone.
 */
export function formatCreditCost(credits: number, rateMicrosPerCredit: number | null): string {
  const counted = formatCredits(credits);
  return rateMicrosPerCredit === null ? counted : `${counted} (${creditsInDollars(credits, rateMicrosPerCredit)})`;
}

/** How many whole credits an amount in millionths of a dollar pays for. Null when a credit costs nothing. */
export function creditsFor(micros: number, rateMicrosPerCredit: number): number | null {
  return rateMicrosPerCredit > 0 ? Math.floor(micros / rateMicrosPerCredit) : null;
}

/** How often a competitor is refreshed, in words. */
export function formatInterval(hours: number): string {
  if (hours === 24) return 'Every day';
  if (hours === 168) return 'Every week';
  if (hours % 24 === 0) return `Every ${hours / 24} days`;
  return hours === 1 ? 'Every hour' : `Every ${hours} hours`;
}

/**
 * A price as the store gives it, with its currency code, such as "USD 239.00".
 * A price is a decimal number in text. One that is no number is shown as it came.
 */
export function formatPrice(amount: string | null | undefined, currency: string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return 'No price';
  const value = Number(amount);
  if (!Number.isFinite(value)) return currency ? `${amount} ${currency}` : amount;
  if (currency) {
    try {
      // The code and not the symbol, because one symbol stands for several currencies.
      return new Intl.NumberFormat(undefined, { style: 'currency', currency, currencyDisplay: 'code' }).format(value);
    } catch {
      // Not a currency code the browser knows. It is shown as text below.
    }
  }
  const plain = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  return currency ? `${plain} ${currency}` : plain;
}

/** The address when it is an http or https one, and undefined otherwise, so nothing else ever becomes a link. */
export function safeHref(address: string | null | undefined): string | undefined {
  if (!address) return undefined;
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The host of an address with no `www.`, for a short label. The address itself when it has none. */
export function hostOf(address: string): string {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch {
    return address;
  }
}

/** The text with its first letter as a capital. */
export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The formats of Meta's library that have a plain name. `DCO` is an ad the
// library puts together from several texts and files, and `DPA` is one filled
// from a product catalog.
const FORMAT_NAMES: Record<string, string> = {
  IMAGE: 'Image',
  VIDEO: 'Video',
  CAROUSEL: 'Carousel',
  DCO: 'Dynamic',
  DPA: 'Catalog',
};

/** The format of an ad in plain words. A format with no plain name is the library's own name in sentence case. */
export function creativeFormatName(format: string): string {
  return FORMAT_NAMES[format.toUpperCase()] ?? sentenceCase(format.toLowerCase().replace(/_/g, ' '));
}

/** The address of an ad in Meta's Ad Library, from the id the library gives it. */
export function libraryAddress(libraryId: string): string {
  return `https://www.facebook.com/ads/library/?id=${encodeURIComponent(libraryId)}`;
}

// What Instagram takes for the name of an account.
const INSTAGRAM_NAME = /^[A-Za-z0-9._]{1,30}$/;

/**
 * The address of an Instagram profile, from the name of its account. The
 * name was written by a third party, so the address is built only from a
 * name Instagram could have given, and is null for any other text.
 */
export function instagramProfileAddress(name: string): string | null {
  return INSTAGRAM_NAME.test(name) ? `https://www.instagram.com/${name}/` : null;
}

/** What a page is called: its name, or "Page" with its ID when the name is not known. */
export function pageName(page: Pick<PageSummary, 'id' | 'name'>): string {
  return page.name ?? `Page ${page.id}`;
}

/** The last part of a product address, in words, for a product whose name is not known. */
export function productLabel(product: { name: string | null; url: string }): string {
  if (product.name) return product.name;
  try {
    const handle = new URL(product.url).pathname.split('/').filter(Boolean).at(-1);
    return handle ? handle.replace(/-/g, ' ') : product.url;
  } catch {
    return product.url;
  }
}
