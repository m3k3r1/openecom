import { describe, expect, it } from 'vitest';
import { mapProduct } from './product';

describe('mapProduct', () => {
  it('reads what the store did not publish as unknown, never as zero or as out of stock', () => {
    const product = mapProduct({
      url: 'https://fixture-trail.example/products/camp-mug',
      name: 'Camp Mug',
      price: null,
      currency: null,
      variants: [{ id: 44000000000021, title: 'Enamel', price: '18.00' }],
    });

    expect(product).toEqual({
      url: 'https://fixture-trail.example/products/camp-mug',
      id: null,
      handle: null,
      name: 'Camp Mug',
      brand: null,
      currency: null,
      price: null,
      priceMin: null,
      priceMax: null,
      compareAtPrice: null,
      available: null,
      images: [],
      variants: [{ id: '44000000000021', title: 'Enamel', price: '18.00', compareAtPrice: null, available: null }],
      store: { name: null, domain: null, socialProfiles: [] },
      observedAt: null,
    });
  });

  it('leaves out a variant that has no id, since its price could not be followed', () => {
    const product = mapProduct({
      variants: [{ title: 'No id', price: '5.00' }, 'not a variant', { id: '2', price: '7.00', available: false }],
    });

    expect(product.variants).toEqual([{ id: '2', title: null, price: '7.00', compareAtPrice: null, available: false }]);
  });
});
