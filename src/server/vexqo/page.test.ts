import { describe, expect, it } from 'vitest';
import { rawPageInfo } from '../../../test/fake-vexqo';
import { mapPageDetails } from './page';

const PAGE = '700100200301';

describe('mapPageDetails', () => {
  it('reads the summary of a page from the two parts of the answer', () => {
    const details = mapPageDetails(
      rawPageInfo({
        pageId: PAGE,
        likes: 3_480_000,
        verification: 'BLUE_VERIFIED',
        category: 'Outdoor equipment store',
        instagram: { username: 'fixture_trail_example', followers: 1_760_000, verified: true },
        owner: 'Fixture Trail Holdings Example',
        about: 'Packs, bottles and caps for long days out.',
        createdAt: 1394611200,
        nameChangedAt: [1500000000, 1600000000],
        managedFrom: [
          { country: 'United States', people: 12 },
          { country: 'Canada', people: 3 },
        ],
        relatedPages: [
          { pageId: '700100200302', pageName: 'Fixture Trail Co UK', country: 'GB', countryName: 'United Kingdom' },
        ],
      }),
    );

    expect(details).toEqual({
      likes: 3_480_000,
      instagramName: 'fixture_trail_example',
      instagramFollowers: 1_760_000,
      pageVerified: true,
      instagramVerified: true,
      category: 'Outdoor equipment store',
      confirmedOwner: 'Fixture Trail Holdings Example',
      // 2014-03-12T08:00:00Z, in milliseconds.
      createdAt: 1394611200000,
      nameChanges: 2,
      managedFrom: [
        { country: 'United States', people: 12 },
        { country: 'Canada', people: 3 },
      ],
      about: 'Packs, bottles and caps for long days out.',
      relatedPages: [{ id: '700100200302', name: 'Fixture Trail Co UK', country: 'GB' }],
    });
  });

  it('reads a page that is not verified, has no Instagram account, no owner and no about text', () => {
    const details = mapPageDetails(
      rawPageInfo({ pageId: PAGE, verification: 'NOT_VERIFIED', instagram: null, owner: null, about: null }),
    );

    expect(details).toMatchObject({
      pageVerified: false,
      instagramName: null,
      instagramFollowers: null,
      instagramVerified: false,
      confirmedOwner: null,
      about: null,
      nameChanges: 0,
      relatedPages: [],
    });
  });

  it('is none for an answer that carries no page details', () => {
    for (const raw of [null, undefined, 'page_info', [], {}, { ad_library_page_info: null, page: null }]) {
      expect(mapPageDetails(raw), JSON.stringify(raw)).toBeNull();
    }
  });

  it('reads what one part did not give as not known, and never as zero', () => {
    const { ad_library_page_info: library } = rawPageInfo({ pageId: PAGE, likes: 5200 });

    expect(mapPageDetails({ ad_library_page_info: library, page: null })).toMatchObject({
      likes: 5200,
      createdAt: null,
      nameChanges: null,
      managedFrom: [],
      confirmedOwner: null,
      about: null,
    });
    expect(mapPageDetails({ ad_library_page_info: { page_info: {} } })).toMatchObject({
      likes: null,
      instagramFollowers: null,
      pageVerified: null,
      instagramVerified: null,
      category: null,
    });
  });

  it('leaves out an entry it cannot read, and names a related page by its country code where it has one', () => {
    const raw = rawPageInfo({ pageId: PAGE });
    const page = raw.page as Record<string, Record<string, unknown>>;
    const library = (raw.ad_library_page_info as Record<string, Record<string, unknown>>).page_info;
    page.pages_transparency_info = {
      history_items: [{ item_type: 'NAME_CHANGE', event_time: 1500000000 }, 'not an item', { item_type: 'CREATION' }],
      admin_locations: {
        admin_country_counts: [
          { count: 2, country: { iso_name: 'Portugal' } },
          { count: 'many', country: { iso_name: 'Spain' } },
          { count: 1, country: null },
        ],
      },
    };
    if (library) {
      library.related_pages = [
        { page_id: '700100200302', page_name: 'Fixture Trail Co UK', country: 'GB', country_name: 'United Kingdom' },
        { page_id: 700100200303, page_name: null, country: null, country_name: 'France' },
        { page_name: 'No id' },
      ];
    }

    expect(mapPageDetails(raw)).toMatchObject({
      createdAt: null,
      nameChanges: 1,
      managedFrom: [{ country: 'Portugal', people: 2 }],
      relatedPages: [
        { id: '700100200302', name: 'Fixture Trail Co UK', country: 'GB' },
        { id: '700100200303', name: null, country: 'France' },
      ],
    });
  });

  it('keeps the summary small: a long about text is cut, and so is a long list', () => {
    const details = mapPageDetails(
      rawPageInfo({
        pageId: PAGE,
        about: 'a'.repeat(5000),
        relatedPages: Array.from({ length: 80 }, (_, index) => ({
          pageId: String(700100300000 + index),
          pageName: `Fixture Trail Co ${index}`,
          country: 'GB',
          countryName: 'United Kingdom',
        })),
      }),
    );

    expect(details?.about).toHaveLength(1000);
    expect(details?.relatedPages).toHaveLength(50);
  });
});
