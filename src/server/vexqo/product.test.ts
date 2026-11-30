import { describe, expect, it } from 'vitest';
import { rawProduct } from '../../../test/fake-vexqo';
import { mapProduct, plainText } from './product';

const PACK = 'https://north-peak.example/products/pack';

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
      productType: null,
      description: null,
      tags: [],
      options: [],
      currency: null,
      price: null,
      priceMin: null,
      priceMax: null,
      compareAtPrice: null,
      available: null,
      images: [],
      variants: [
        {
          id: '44000000000021',
          title: 'Enamel',
          sku: null,
          price: '18.00',
          compareAtPrice: null,
          available: null,
          inventoryQuantity: null,
        },
      ],
      rating: null,
      reviewCount: null,
      store: { name: null, domain: null, socialProfiles: [] },
      observedAt: null,
    });
  });

  it('leaves out a variant that has no id, since its price could not be followed', () => {
    const product = mapProduct({
      variants: [{ title: 'No id', price: '5.00' }, 'not a variant', { id: '2', price: '7.00', available: false }],
    });

    expect(product.variants).toEqual([
      {
        id: '2',
        title: null,
        sku: null,
        price: '7.00',
        compareAtPrice: null,
        available: false,
        inventoryQuantity: null,
      },
    ]);
  });

  it('reads the details of a product in the shape of an ordinary Shopify storefront', () => {
    const product = mapProduct(
      rawProduct({
        url: PACK,
        name: 'Harbour Pack 30L',
        brand: 'North Peak Supply',
        type: 'Packs',
        description: 'A 30 litre pack for a weekend away.',
        tags: ['pack', 'weekend'],
        options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
        images: ['https://north-peak.example/cdn/pack-fern.jpg', 'https://north-peak.example/cdn/pack-ink.jpg'],
        variants: [
          { id: '44000000000901', title: 'Fern', sku: 'NP-HP30-FERN', price: '120.00', compareAtPrice: '150.00' },
          { id: '44000000000902', title: 'Ink', sku: 'NP-HP30-INK', price: '125.00', available: false },
        ],
      }),
    );

    expect(product).toMatchObject({
      name: 'Harbour Pack 30L',
      brand: 'North Peak Supply',
      productType: 'Packs',
      description: 'A 30 litre pack for a weekend away.',
      tags: ['pack', 'weekend'],
      options: [{ name: 'Colour', values: ['Fern', 'Ink'] }],
      images: ['https://north-peak.example/cdn/pack-fern.jpg', 'https://north-peak.example/cdn/pack-ink.jpg'],
      // An ordinary storefront publishes no rating.
      rating: null,
      reviewCount: null,
    });
    expect(product.variants).toEqual([
      {
        id: '44000000000901',
        title: 'Fern',
        sku: 'NP-HP30-FERN',
        price: '120.00',
        compareAtPrice: '150.00',
        available: true,
        inventoryQuantity: null,
      },
      {
        id: '44000000000902',
        title: 'Ink',
        sku: 'NP-HP30-INK',
        price: '125.00',
        compareAtPrice: null,
        available: false,
        inventoryQuantity: null,
      },
    ]);
  });

  it('reads the details of a product in the shape of a store with a storefront of its own', () => {
    const raw = rawProduct({
      url: PACK,
      shape: 'custom',
      type: 'Packs',
      rating: 4.6,
      reviewCount: 128,
      variants: [
        { id: '44000000000901', title: 'S', sku: 'NP-HP30-S', price: '120.00', inventoryQuantity: 14 },
        { id: '44000000000902', title: 'M', sku: 'NP-HP30-M', price: '120.00', available: false, inventoryQuantity: 0 },
      ],
    });
    // The variants of this shape say whether they can be bought under two names, and how many are left.
    expect(Object.keys((raw.variants as Record<string, unknown>[])[0] ?? {}).sort()).toEqual([
      'available',
      'barcode',
      'compare_at_price',
      'id',
      'inStock',
      'inventoryQuantity',
      'price',
      'size',
      'sku',
      'title',
    ]);

    const product = mapProduct(raw);

    expect(product).toMatchObject({ productType: 'Packs', tags: [], options: [], rating: 4.6, reviewCount: 128 });
    expect(product.variants).toEqual([
      {
        id: '44000000000901',
        title: 'S',
        sku: 'NP-HP30-S',
        price: '120.00',
        compareAtPrice: null,
        available: true,
        inventoryQuantity: 14,
      },
      // A quantity the store publishes as zero is a zero, and not an unknown.
      {
        id: '44000000000902',
        title: 'M',
        sku: 'NP-HP30-M',
        price: '120.00',
        compareAtPrice: null,
        available: false,
        inventoryQuantity: 0,
      },
    ]);
  });

  it('keeps an inventory quantity only when the answer has one', () => {
    const quantityOf = (variant: Record<string, unknown>) =>
      mapProduct({ variants: [{ id: '1', ...variant }] }).variants[0]?.inventoryQuantity;

    expect(quantityOf({})).toBeNull();
    expect(quantityOf({ inventoryQuantity: null })).toBeNull();
    expect(quantityOf({ inventoryQuantity: '7' })).toBeNull();
    expect(quantityOf({ inventoryQuantity: 2.5 })).toBeNull();
    // Whether a variant can be bought says nothing about how many there are.
    expect(quantityOf({ available: false, inStock: false })).toBeNull();
    expect(quantityOf({ inventoryQuantity: 7 })).toBe(7);
    expect(quantityOf({ inventory_quantity: 3 })).toBe(3);
    expect(quantityOf({ inventoryQuantity: 0 })).toBe(0);
  });

  it('never reads a missing price of a variant as zero, or its missing availability as out of stock', () => {
    const [bare] = mapProduct({ variants: [{ id: '1' }] }).variants;

    expect(bare).toEqual({
      id: '1',
      title: null,
      sku: null,
      price: null,
      compareAtPrice: null,
      available: null,
      inventoryQuantity: null,
    });
    // A store with a storefront of its own may say it under the other name alone.
    expect(mapProduct({ variants: [{ id: '1', inStock: false }] }).variants[0]?.available).toBe(false);
    expect(mapProduct({ variants: [{ id: '1', inStock: true }] }).variants[0]?.available).toBe(true);
  });

  it('names a variant by its title, and by the values of its options when it has no title', () => {
    const titleOf = (variant: Record<string, unknown>) =>
      mapProduct({ variants: [{ id: '1', ...variant }] }).variants[0]?.title;

    expect(titleOf({ title: 'Fern / Large', options: ['Fern', 'Large'] })).toBe('Fern / Large');
    expect(titleOf({ options: ['Fern', 'Large'] })).toBe('Fern / Large');
    expect(titleOf({ option1: 'Fern', option2: 'Large', option3: null })).toBe('Fern / Large');
    expect(titleOf({ size: 'M' })).toBe('M');
    expect(titleOf({})).toBeNull();
  });

  it('reads a rating and a review count only when they are numbers, and never as zero', () => {
    expect(mapProduct({})).toMatchObject({ rating: null, reviewCount: null });
    expect(mapProduct({ rating: null, review_count: null })).toMatchObject({ rating: null, reviewCount: null });
    expect(mapProduct({ rating: 'five stars', review_count: '12' })).toMatchObject({ rating: null, reviewCount: null });
    expect(mapProduct({ rating: 4.6, review_count: 128 })).toMatchObject({ rating: 4.6, reviewCount: 128 });
  });

  it('leaves out an option that has no name, and keeps the values of the others as text', () => {
    const product = mapProduct({
      options: [{ name: 'Size', position: 1, values: ['S', 'M', 7, null] }, { values: ['Fern'] }, 'Colour'],
    });

    expect(product.options).toEqual([{ name: 'Size', values: ['S', 'M'] }]);
  });

  it('gives the description as plain text', () => {
    const product = mapProduct({
      description: '<p>Room for <strong>two nights</strong>.</p><ul><li>640&nbsp;grams</li><li>Rain cover &amp; whistle</li></ul>',
    });

    expect(product.description).toBe('Room for two nights.\n640 grams\nRain cover & whistle');
  });
});

describe('plainText', () => {
  it('leaves a text with no markup as it is', () => {
    expect(plainText('A 22 litre pack for long days out.')).toBe('A 22 litre pack for long days out.');
    expect(plainText('Fits 5 < 6 and 7 > 3')).toBe('Fits 5 < 6 and 7 > 3');
  });

  it('is null for no text and for markup that shows nothing', () => {
    expect(plainText(null)).toBeNull();
    expect(plainText(42)).toBeNull();
    expect(plainText('')).toBeNull();
    expect(plainText('<p> </p><br>')).toBeNull();
  });

  it('drops scripts, styles and comments with what is in them', () => {
    expect(
      plainText('<style>.a{color:red}</style>Warm<script>alert("x")</script> and dry<!-- note --> all day'),
    ).toBe('Warm and dry all day');
    // One that never ends takes the rest of the text with it.
    expect(plainText('Warm and dry<script>alert("x")')).toBe('Warm and dry');
  });

  it('turns the ends of blocks and line breaks into new lines, and writes entities as their characters', () => {
    expect(plainText('<h2>Care</h2><p>Wash at 30&deg;C<br/>Do not tumble dry</p>')).toBe(
      'Care\nWash at 30°C\nDo not tumble dry',
    );
    expect(plainText('Caf&#233; &lt;b&gt; &#x26; &quot;co&quot; &#39;s')).toBe('Café <b> & "co" \'s');
    // An entity it does not know stays as it is written.
    expect(plainText('Size &zeta; &#0; &madeup')).toBe('Size &zeta; &#0; &madeup');
  });

  it('answers quickly for a long text made to be slow to read', () => {
    const started = Date.now();
    plainText('<script'.repeat(40_000));
    plainText('<!--'.repeat(40_000));
    plainText('<a '.repeat(40_000));

    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
