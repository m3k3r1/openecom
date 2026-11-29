import { fields, flag, idText, listOfFields, listOfText, text } from './json';
import type { ShopifyProduct } from './types';

/**
 * Maps the product of a product read to the app's shape. A field the store
 * did not publish is null: a missing price is never read as zero, and missing
 * availability is never read as out of stock.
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
    currency: text(product.currency),
    price: text(product.price),
    priceMin: text(product.price_min),
    priceMax: text(product.price_max),
    compareAtPrice: text(product.compare_at_price),
    available: flag(product.available),
    images: listOfText(product.images),
    variants: listOfFields(product.variants).flatMap((variant) => {
      const id = idText(variant.id);
      if (id === null) return [];
      return {
        id,
        title: text(variant.title),
        price: text(variant.price),
        compareAtPrice: text(variant.compare_at_price),
        available: flag(variant.available),
      };
    }),
    store: {
      name: text(store.name),
      domain: text(store.domain),
      socialProfiles: listOfText(store.social_profiles),
    },
    observedAt: text(fields(product.source)?.observed_at),
  };
}
