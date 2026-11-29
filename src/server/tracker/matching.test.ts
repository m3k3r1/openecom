import { describe, expect, it } from 'vitest';
import { type RawCreativeSpec, type RawRecord, rawCreative } from '../../../test/fake-vexqo';
import { mapCreative } from '../vexqo/snapshot';
import type { Creative } from '../vexqo/types';
import {
  brandWord,
  countProductLinks,
  mostLinkedDomain,
  normaliseStoreAddress,
  pageLinkingTo,
  pageWithProfile,
  parsePageReference,
} from './matching';

let nextId = 880000000001;

/** A creative as the client returns it. `links` replaces its one link, and `profile` its page's profile address. */
function creative(spec: Omit<RawCreativeSpec, 'id'> & { links?: string[]; profile?: string } = {}): Creative {
  const { links, profile, ...rest } = spec;
  const record = rawCreative({ ...rest, id: String(nextId++) });
  const snapshot = record.snapshot as RawRecord;
  if (links) {
    snapshot.link_url = links[0] ?? null;
    snapshot.cards = links.slice(1).map((link_url) => ({ link_url }));
  }
  if (profile) snapshot.page_profile_uri = profile;
  return mapCreative(record);
}

describe('normalising a store address', () => {
  it('gives one identity to an address with www., a bare domain and an address with a path', () => {
    const written = [
      'www.north-peak.example',
      'north-peak.example',
      'https://north-peak.example/collections/all?sort=new',
      'http://WWW.North-Peak.example/',
      '  north-peak.example/products/ridge-daypack  ',
    ];

    expect(written.map(normaliseStoreAddress)).toEqual(written.map(() => 'north-peak.example'));
  });

  it('keeps a subdomain that is not www., since it can be a store of its own', () => {
    expect(normaliseStoreAddress('https://shop.north-peak.example/')).toBe('shop.north-peak.example');
  });

  it('returns null for a text that names no domain', () => {
    const texts = ['', '   ', 'north peak', 'localhost', 'north-peak', '192.168.1.20', 'ftp://north-peak.example'];

    for (const text of texts) expect(normaliseStoreAddress(text), text).toBeNull();
  });
});

describe('the brand word of a store', () => {
  it('is the label that names the brand', () => {
    expect(brandWord('north-peak.example')).toBe('north-peak');
    expect(brandWord('shop.north-peak.example')).toBe('north-peak');
  });

  it('skips a second-level label in front of a country code', () => {
    expect(brandWord('north-peak.co.uk')).toBe('north-peak');
    expect(brandWord('shop.north-peak.com.au')).toBe('north-peak');
  });
});

describe('reading how a page was given', () => {
  it('takes a numeric id as it is', () => {
    expect(parsePageReference(' 700100200301 ')).toEqual({ kind: 'id', pageId: '700100200301' });
  });

  it('reads the id out of an Ad Library address', () => {
    const address =
      'https://www.facebook.com/ads/library/?active_status=active&country=ALL&view_all_page_id=700100200301&search_type=page';

    expect(parsePageReference(address)).toEqual({ kind: 'id', pageId: '700100200301' });
  });

  it('reads a facebook.com address as a profile with its path name', () => {
    for (const address of [
      'https://www.facebook.com/north-peak-example/',
      'facebook.com/north-peak-example',
      'https://m.facebook.com/north-peak-example?ref=page',
    ]) {
      expect(parsePageReference(address), address).toEqual({
        kind: 'profile',
        address,
        pathName: 'north-peak-example',
      });
    }
  });

  it('gives a profile address without a name of its own no path name', () => {
    expect(parsePageReference('https://www.facebook.com/')).toMatchObject({ kind: 'profile', pathName: null });
    expect(parsePageReference('https://www.facebook.com/profile.php?id=61500000000001')).toMatchObject({
      kind: 'profile',
      pathName: null,
    });
  });

  it('returns null for anything else', () => {
    for (const text of [
      '',
      'north peak',
      'https://north-peak.example/',
      // The address of one creative in the library names no page.
      'https://www.facebook.com/ads/library/?id=900800700601',
    ]) {
      expect(parsePageReference(text), text).toBeNull();
    }
  });
});

describe('finding the page with a profile address', () => {
  it('takes the page whose profile address is the same, whatever the www., the case and the last slash', () => {
    const creatives = [
      creative({ pageId: '700100200777', pageName: 'Other', profile: 'https://www.facebook.com/other-example/' }),
      creative({
        pageId: '700100200555',
        pageName: 'North Peak',
        profile: 'https://www.facebook.com/North-Peak-Example/',
      }),
    ];

    expect(pageWithProfile(creatives, 'facebook.com/north-peak-example')).toEqual({
      id: '700100200555',
      name: 'North Peak',
      profileUrl: 'https://www.facebook.com/North-Peak-Example/',
    });
  });

  it('returns null when no page has that profile address', () => {
    const creatives = [creative({ profile: 'https://www.facebook.com/north-peak-example-outlet/' })];

    expect(pageWithProfile(creatives, 'https://www.facebook.com/north-peak-example/')).toBeNull();
  });
});

describe('proposing the store of a page', () => {
  it('takes the domain most of the creatives link to', () => {
    const creatives = [
      creative({ links: ['https://linktree.example/north-peak'] }),
      creative({ links: ['https://www.north-peak.example/products/ridge-daypack'] }),
      creative({ links: ['https://north-peak.example/collections/packs'] }),
      creative({ links: ['https://north-peak.example/'] }),
    ];

    expect(mostLinkedDomain(creatives)).toBe('north-peak.example');
  });

  it('counts a creative once, however many of its links go to one domain', () => {
    const creatives = [
      creative({
        links: [
          'https://bundle.example/products/a',
          'https://bundle.example/products/b',
          'https://bundle.example/products/c',
        ],
      }),
      creative({ links: ['https://north-peak.example/products/a'] }),
      creative({ links: ['https://north-peak.example/products/b'] }),
    ];

    expect(mostLinkedDomain(creatives)).toBe('north-peak.example');
  });

  it('returns null when no creative links anywhere', () => {
    expect(mostLinkedDomain([creative({ links: [] }), creative({ links: [] })])).toBeNull();
    expect(mostLinkedDomain([])).toBeNull();
  });
});

describe('proposing the page of a store', () => {
  const northPeak = { pageId: '700100200555', pageName: 'North Peak' };
  const reseller = { pageId: '700100200777', pageName: 'Gear Outlet' };

  it('takes the page whose creatives link to the store', () => {
    const creatives = [
      creative({ ...reseller, links: ['https://gear-outlet.example/products/north-peak-pack'] }),
      creative({ ...northPeak, links: ['https://www.north-peak.example/products/ridge-daypack'] }),
    ];

    expect(pageLinkingTo(creatives, 'north-peak.example')).toMatchObject({ id: '700100200555', name: 'North Peak' });
  });

  it('counts a link to a subdomain of the store', () => {
    const creatives = [creative({ ...northPeak, links: ['https://uk.north-peak.example/products/ridge-daypack'] })];

    expect(pageLinkingTo(creatives, 'north-peak.example')).toMatchObject({ id: '700100200555' });
  });

  it('takes the page with the most creatives that link to the store when several do', () => {
    const creatives = [
      creative({ ...reseller, links: ['https://north-peak.example/products/a'] }),
      creative({ ...northPeak, links: ['https://north-peak.example/products/a'] }),
      creative({ ...northPeak, links: ['https://north-peak.example/products/b'] }),
    ];

    expect(pageLinkingTo(creatives, 'north-peak.example')).toMatchObject({ id: '700100200555' });
  });

  it('returns null when no creative links to the store', () => {
    const creatives = [
      creative({ ...reseller, links: ['https://gear-outlet.example/'] }),
      // A domain that only ends in the same letters is another store.
      creative({ ...reseller, links: ['https://not-north-peak.example/'] }),
    ];

    expect(pageLinkingTo(creatives, 'north-peak.example')).toBeNull();
  });
});

describe('counting the products that creatives link to', () => {
  it('counts each product once, whatever the variant, the collection in front of it or the creative it is on', () => {
    const creatives = [
      creative({ links: ['https://north-peak.example/products/ridge-daypack'] }),
      creative({
        links: [
          'https://www.north-peak.example/products/ridge-daypack?variant=44000000000011',
          'https://north-peak.example/collections/packs/products/summit-bottle',
        ],
      }),
      creative({ links: ['https://north-peak.example/products/summit-bottle/'] }),
    ];

    expect(countProductLinks(creatives)).toBe(2);
  });

  it('leaves out a link that is no product page', () => {
    const creatives = [
      creative({ links: ['https://north-peak.example/', 'https://north-peak.example/collections/packs'] }),
      creative({ links: ['https://north-peak.example/pages/repair-programme'] }),
    ];

    expect(countProductLinks(creatives)).toBe(0);
  });
});
