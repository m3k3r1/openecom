import { describe, expect, it } from 'vitest';
import { classifyDestination, classifyLinks, normaliseDestination, productAddress } from './links';

const STORE = 'north-peak.example';

describe('normalising a destination', () => {
  it('drops the tracking parameters and the fragment, and keeps the other parameters', () => {
    const normalised = normaliseDestination(
      'https://north-peak.example/products/pack?utm_source=facebook&variant=441&fbclid=AbC&utm_campaign=autumn&gclid=x1#reviews',
    );

    expect(normalised).toBe('https://north-peak.example/products/pack?variant=441');
  });

  it('leaves no question mark behind when every parameter was a tracking one', () => {
    expect(normaliseDestination('https://north-peak.example/products/pack?utm_medium=paid&msclkid=9')).toBe(
      'https://north-peak.example/products/pack',
    );
  });

  it('gives ten links to one product with different tracking parameters the same address', () => {
    const links = Array.from(
      { length: 10 },
      (_, index) =>
        `https://north-peak.example/products/pack?utm_source=facebook&utm_content=creative-${index}&fbclid=click${index}&campaign_id=${index}`,
    );

    expect(new Set(links.map(normaliseDestination))).toEqual(new Set(['https://north-peak.example/products/pack']));
  });

  it('drops a destination with a scheme other than http or https', () => {
    for (const address of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'mailto:shop@north-peak.example',
      'ftp://north-peak.example/products/pack',
      'intent://north-peak.example/#Intent;scheme=https;end',
      'north-peak.example/products/pack',
      '',
    ]) {
      expect(normaliseDestination(address), address).toBeNull();
    }
  });

  it('keeps an http destination', () => {
    expect(normaliseDestination('http://north-peak.example/collections/new')).toBe(
      'http://north-peak.example/collections/new',
    );
  });
});

describe('classifying a destination', () => {
  it('names a page with a product handle a product page, also below a collection or a language', () => {
    for (const address of [
      'https://north-peak.example/products/pack',
      'https://www.north-peak.example/products/pack?variant=441',
      'https://north-peak.example/collections/autumn/products/pack',
      'https://north-peak.example/en-gb/products/pack/',
    ]) {
      expect(classifyDestination(address, STORE), address).toBe('product');
    }
  });

  it('names a collection page, the home page and the product index pages that are no product', () => {
    for (const address of [
      'https://north-peak.example/collections/autumn',
      'https://north-peak.example/',
      'https://north-peak.example/products',
      'https://north-peak.example/products/',
      'https://north-peak.example/pages/products-we-love',
    ]) {
      expect(classifyDestination(address, STORE), address).toBe('not_product');
    }
  });

  it('names a page on another domain another store, even when it is a product page there', () => {
    expect(classifyDestination('https://gear-outlet.example/products/pack', STORE)).toBe('other_store');
    expect(classifyDestination('https://linktree.example/north-peak', STORE)).toBe('other_store');
  });

  it('takes a subdomain of the store as the store itself', () => {
    expect(classifyDestination('https://shop.north-peak.example/products/pack', STORE)).toBe('product');
  });

  it('names no destination another store for a competitor that has no store', () => {
    expect(classifyDestination('https://gear-outlet.example/products/pack', null)).toBe('product');
    expect(classifyDestination('https://gear-outlet.example/collections/all', null)).toBe('not_product');
  });
});

describe('the links of a creative', () => {
  it('are one entry for each distinct destination, in the order the creative gives them', () => {
    const links = classifyLinks(
      [
        'https://north-peak.example/collections/autumn?utm_source=facebook',
        'https://north-peak.example/products/pack?fbclid=one',
        'https://north-peak.example/products/pack?fbclid=two#top',
        'javascript:alert(1)',
        'https://gear-outlet.example/products/pack',
      ],
      STORE,
    );

    expect(links).toEqual([
      { url: 'https://north-peak.example/collections/autumn', kind: 'not_product' },
      { url: 'https://north-peak.example/products/pack', kind: 'product' },
      { url: 'https://gear-outlet.example/products/pack', kind: 'other_store' },
    ]);
  });
});

describe('the product a destination leads to', () => {
  it('is the same address for a link that picks a variant, goes through a collection or ends in a slash', () => {
    for (const link of [
      'https://north-peak.example/products/pack',
      'https://north-peak.example/products/pack?variant=441',
      'https://north-peak.example/collections/autumn/products/pack',
      'https://north-peak.example/products/pack/',
    ]) {
      expect(productAddress(link), link).toEqual({
        url: 'https://north-peak.example/products/pack',
        storeDomain: 'north-peak.example',
        handle: 'pack',
      });
    }
  });

  it('keeps the language part of the path, because a store can sell at another price there', () => {
    expect(productAddress('https://north-peak.example/en-gb/collections/autumn/products/pack?variant=441')?.url).toBe(
      'https://north-peak.example/en-gb/products/pack',
    );
  });

  it('keeps the host as the link has it, and names the store without `www.`', () => {
    expect(productAddress('https://www.north-peak.example/products/pack')).toMatchObject({
      url: 'https://www.north-peak.example/products/pack',
      storeDomain: 'north-peak.example',
    });
  });

  it('is none for a destination with no product handle', () => {
    expect(productAddress('https://north-peak.example/collections/autumn')).toBeNull();
    expect(productAddress('https://north-peak.example/products/')).toBeNull();
  });
});
