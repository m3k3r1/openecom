import type { ProductOption } from '../../shared/types';
import { count, type Fields, fields, flag, idText, listOfFields, listOfText, text } from './json';
import type { ProductVariant, ShopifyProduct } from './types';

// A description longer than this is read up to here. It is many times what
// the app keeps of one, and it bounds the work a description can cause.
const MAX_MARKUP_CHARACTERS = 200_000;

// The entities a store's description is likely to hold. Any other one stays as it is written.
const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  deg: '°',
  trade: '™',
  reg: '®',
  copy: '©',
};

/** Where a part of the markup ends, counted in its lower-case text from the place it starts at. -1 when it never ends. */
type PartEnd = (lower: string, from: number) => number;

const afterComment: PartEnd = (lower, from) => {
  const end = lower.indexOf('-->', from);
  return end === -1 ? -1 : end + 3;
};

function afterElement(tag: string): PartEnd {
  return (lower, from) => {
    const closing = lower.indexOf(`</${tag}`, from);
    const end = closing === -1 ? -1 : lower.indexOf('>', closing);
    return end === -1 ? -1 : end + 1;
  };
}

/**
 * The markup without every part that starts with `open`, up to where
 * `endOf` says the part ends. A part that never ends takes the rest of the
 * markup with it. It goes through the markup once, however it is written.
 */
function withoutParts(markup: string, open: string, endOf: PartEnd): string {
  const lower = markup.toLowerCase();
  let kept = '';
  let at = 0;
  for (;;) {
    const start = lower.indexOf(open, at);
    if (start === -1) return kept + markup.slice(at);
    kept += markup.slice(at, start);
    const end = endOf(lower, start + open.length);
    if (end === -1) return kept;
    at = end;
  }
}

function character(code: number, written: string): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : written;
}

/**
 * A text a store wrote as the plain text it shows: no tags, no scripts, no
 * styles and no comments, with a new line where a block or a line ends. A
 * text with no markup stays as it is. Null for no text, and for markup that
 * shows nothing.
 */
export function plainText(value: unknown): string | null {
  const written = text(value);
  if (written === null) return null;

  let plain = written.slice(0, MAX_MARKUP_CHARACTERS);
  plain = withoutParts(plain, '<!--', afterComment);
  for (const tag of ['script', 'style']) plain = withoutParts(plain, `<${tag}`, afterElement(tag));
  plain = plain
    .replace(/<br\s*\/?>|<\/(?:p|div|li|ul|ol|h[1-6]|tr|table|blockquote|section)\s*>/gi, '\n')
    .replace(/<\/?[a-z][^<>]*>/gi, '')
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (entity, decimal, hex, name) => {
      if (decimal !== undefined) return character(Number(decimal), entity);
      if (hex !== undefined) return character(Number.parseInt(hex, 16), entity);
      return ENTITIES[String(name).toLowerCase()] ?? entity;
    })
    .replace(/[ \t\f\v\r ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return plain === '' ? null : plain;
}

/** A whole number, which a quantity is. Null for anything else, so that a missing quantity is never a zero. */
function wholeNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

/** A number that is not negative. Null for anything else. */
function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * What a variant is called: the store's name for it, or the values of its
 * options when it has no name. The two shapes of the answer write those
 * values in different places.
 */
function variantTitle(variant: Fields): string | null {
  const named = text(variant.title) ?? text(variant.public_title);
  if (named !== null) return named;
  const listed = listOfText(variant.options);
  const values = listed.length > 0 ? listed : listOfText([variant.option1, variant.option2, variant.option3]);
  return values.length > 0 ? values.join(' / ') : text(variant.size);
}

function mapVariant(variant: Fields): ProductVariant | null {
  const id = idText(variant.id);
  if (id === null) return null;
  return {
    id,
    title: variantTitle(variant),
    sku: text(variant.sku),
    price: text(variant.price),
    compareAtPrice: text(variant.compare_at_price),
    // A store with a storefront of its own says it as `inStock` too.
    available: flag(variant.available) ?? flag(variant.inStock),
    inventoryQuantity: wholeNumber(variant.inventoryQuantity) ?? wholeNumber(variant.inventory_quantity),
  };
}

function mapOption(option: Fields): ProductOption | null {
  const name = text(option.name);
  return name === null ? null : { name, values: listOfText(option.values) };
}

/**
 * Maps the product of a product read to the app's shape. A field the store
 * did not publish is null: a missing price is never read as zero, missing
 * availability is never read as out of stock, and a missing quantity is never
 * read as none left.
 *
 * The answer comes in two shapes, one for an ordinary Shopify storefront and
 * one for a store with a storefront of its own. They differ in the keys of a
 * variant, and only the second carries a quantity, a rating and a number of
 * reviews.
 */
export function mapProduct(raw: unknown): ShopifyProduct {
  const product = fields(raw) ?? {};
  const store = fields(product.store) ?? {};

  return {
    url: text(product.url),
    id: idText(product.id),
    handle: text(product.handle),
    name: text(product.name),
    brand: text(product.brand),
    productType: text(product.type),
    description: plainText(product.description),
    tags: listOfText(product.tags),
    options: listOfFields(product.options).flatMap((option) => mapOption(option) ?? []),
    currency: text(product.currency),
    price: text(product.price),
    priceMin: text(product.price_min),
    priceMax: text(product.price_max),
    compareAtPrice: text(product.compare_at_price),
    available: flag(product.available),
    images: listOfText(product.images),
    variants: listOfFields(product.variants).flatMap((variant) => mapVariant(variant) ?? []),
    rating: amount(product.rating),
    reviewCount: count(product.review_count),
    store: {
      name: text(store.name),
      domain: text(store.domain),
      socialProfiles: listOfText(store.social_profiles),
    },
    observedAt: text(fields(product.source)?.observed_at),
  };
}
