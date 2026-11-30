import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { PageDetails } from '../../shared/types';
import { PageDetailsBlock } from './page-details';

afterEach(cleanup);

function details(overrides: Partial<PageDetails> = {}): PageDetails {
  return {
    likes: 3_480_000,
    instagramName: 'north_peak_example',
    instagramFollowers: 1_760_000,
    pageVerified: true,
    instagramVerified: true,
    category: 'Outdoor equipment store',
    confirmedOwner: 'North Peak Holdings Example',
    // Noon in local time, so the day is the same day in every time zone the test runs in.
    createdAt: new Date(2014, 2, 12, 12).getTime(),
    nameChanges: 1,
    managedFrom: [
      { country: 'United States', people: 12 },
      { country: 'CA', people: 3 },
    ],
    about: 'Packs for long days out.',
    relatedPages: [{ id: '700100200560', name: 'North Peak UK', country: 'GB' }],
    readAt: new Date(2026, 10, 28, 12).getTime(),
    ...overrides,
  };
}

function block(overrides: Partial<PageDetails> = {}): HTMLElement {
  render(<PageDetailsBlock details={details(overrides)} />);
  return screen.getByRole('region', { name: 'Advertiser' });
}

/** The label of the block that starts with `label`, which is the label alone unless it carries a mark. */
function term(shown: HTMLElement, label: string): HTMLElement | undefined {
  return within(shown)
    .queryAllByRole('term')
    .find((one) => one.textContent?.startsWith(label));
}

/** The value next to a label of the block, or null when the block has no such label. */
function value(shown: HTMLElement, label: string): string | null {
  return term(shown, label)?.nextElementSibling?.textContent ?? null;
}

describe('the block about the page of a competitor', () => {
  it('shows the likes and the followers in short form, the category, the owner, the day it was created and where it is managed from', () => {
    const shown = block();

    expect(within(shown).getByRole('heading', { name: 'Advertiser' })).toBeTruthy();
    expect(value(shown, 'Page likes')).toBe('3.5M');
    expect(value(shown, 'Instagram')).toContain('@north_peak_example');
    expect(value(shown, 'Instagram')).toContain('1.8M followers');
    expect(value(shown, 'Category')).toBe('Outdoor equipment store');
    expect(value(shown, 'Confirmed owner')).toBe('North Peak Holdings Example');
    expect(value(shown, 'Created')).toBe('Mar 12, 2014');
    // A country comes as a name or as a code, and a code is written as its name.
    expect(value(shown, 'Managed from')).toBe('United States (12), Canada (3)');
    expect(within(shown).getByText('Packs for long days out.')).toBeTruthy();
  });

  it('marks a verified page and a verified Instagram account, in words as well', () => {
    const shown = block();

    expect(within(shown).getByText('Verified page', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(term(shown, 'Instagram')?.textContent).toBe('InstagramVerified');
    expect(term(shown, 'Instagram')?.querySelector('svg')).not.toBeNull();
    cleanup();

    const plain = block({ pageVerified: false, instagramVerified: false });
    expect(within(plain).queryByText(/Verified/)).toBeNull();
  });

  it('links the Instagram name to its profile, in a new tab', () => {
    const link = within(block()).getByRole('link', { name: '@north_peak_example' });

    expect(link.getAttribute('href')).toBe('https://www.instagram.com/north_peak_example/');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer noopener');
  });

  it('shows an Instagram name that has any other character as plain text, and builds no other link', () => {
    const shown = block({
      instagramName: 'north-peak/../login',
      about: 'See https://phish.example and <a href="https://phish.example">click</a>',
      confirmedOwner: 'https://phish.example',
    });

    expect(within(shown).queryAllByRole('link')).toEqual([]);
    expect(value(shown, 'Instagram')).toContain('@north-peak/../login');
    expect(within(shown).getByText('See https://phish.example and <a href="https://phish.example">click</a>')).toBeTruthy();
    expect(value(shown, 'Confirmed owner')).toBe('https://phish.example');
  });

  it('leaves out what the library did not give, and says when the rest was read', () => {
    const shown = block({ instagramName: null, instagramFollowers: null, confirmedOwner: null, managedFrom: [], about: null });

    expect(within(shown).queryAllByRole('term').map((term) => term.textContent)).toEqual([
      'Page likes',
      'Category',
      'Created',
    ]);
    expect(within(shown).getByText(/Nov 28, 2026/)).toBeTruthy();
  });

  it('is not there at all for a page the library said nothing about', () => {
    render(
      <PageDetailsBlock
        details={details({
          likes: null,
          instagramName: null,
          instagramFollowers: null,
          pageVerified: null,
          instagramVerified: null,
          category: null,
          confirmedOwner: null,
          createdAt: null,
          nameChanges: null,
          managedFrom: [],
          about: null,
          relatedPages: [],
        })}
      />,
    );

    expect(screen.queryByRole('region')).toBeNull();
    expect(screen.queryByText('Advertiser')).toBeNull();
  });

  it('names the three countries with the most people a page is managed from, and counts the rest', () => {
    const shown = block({
      // The library gives them in an order of its own.
      managedFrom: ['PT', 'FR', 'DE', 'GB', 'CA', 'US'].map((country, index) => ({ country, people: 4 + index })),
    });

    expect(value(shown, 'Managed from')).toBe('United States (9), Canada (8), United Kingdom (7) and 3 more');
  });
});
