import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreativeSummary } from '../../shared/types';
import { CreativeCard } from './creative-card';
import { CreativeDetailDialog } from './creative-detail';

afterEach(cleanup);

// Noon in local time, so a day is the same day in every time zone the test runs in.
const day = (dayOfMonth: number) => new Date(2026, 10, dayOfMonth, 12).getTime();
const NOW = day(28);

function creative(overrides: Partial<CreativeSummary> = {}): CreativeSummary {
  return {
    id: 'creative-1',
    libraryId: '900800700603',
    state: 'live',
    startedAt: day(20),
    stoppedAt: null,
    stoppedSource: null,
    firstSeenAt: day(20),
    lastSeenAt: day(27),
    text: 'Everything for a long day out.',
    title: 'Autumn kit',
    description: null,
    callToAction: 'Shop now',
    platforms: ['FACEBOOK'],
    versionCount: 3,
    format: 'CAROUSEL',
    reachedCountries: ['DE', 'FR'],
    isBaseline: false,
    media: [],
    links: [],
    ...overrides,
  };
}

/** The value next to a label in the list of facts, or null when the list has no such label. */
function fact(label: string): string | null {
  const term = within(screen.getByRole('dialog'))
    .queryAllByRole('term')
    .find((one) => one.textContent === label);
  return term?.nextElementSibling?.textContent ?? null;
}

function open(overrides: Partial<CreativeSummary> = {}) {
  render(<CreativeDetailDialog creative={creative(overrides)} now={NOW} onClose={() => {}} />);
}

describe('the detail of an ad', () => {
  it('says how many versions the ad has, its format in plain words and the countries it was shown in', () => {
    open();

    expect(fact('Versions')).toBe('3');
    expect(fact('Format')).toBe('Carousel');
    expect(fact('Shown in')).toBe('Germany, France');
  });

  it('links to the ad in the Ad Library by its library id, in a new tab', () => {
    open();

    const link = within(screen.getByRole('dialog')).getByRole('link', { name: 'View in the Ad Library' });
    expect(link.getAttribute('href')).toBe('https://www.facebook.com/ads/library/?id=900800700603');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noreferrer noopener');
  });

  it('leaves out the versions of an ad that has one or an unknown number', () => {
    open({ versionCount: 1 });
    expect(fact('Versions')).toBeNull();
    cleanup();

    open({ versionCount: null });
    expect(fact('Versions')).toBeNull();
    // What is known still shows.
    expect(fact('Format')).toBe('Carousel');
  });

  it('leaves out a format and countries the library did not give', () => {
    open({ format: null, reachedCountries: [] });

    expect(fact('Format')).toBeNull();
    expect(fact('Shown in')).toBeNull();
    expect(fact('Ad Library ID')).toContain('900800700603');
  });

  it('names a dynamic and a catalog ad in plain words, and shows any other format as the library names it', () => {
    open({ format: 'DCO' });
    expect(fact('Format')).toBe('Dynamic');
    cleanup();

    open({ format: 'DPA' });
    expect(fact('Format')).toBe('Catalog');
    cleanup();

    open({ format: 'MULTI_IMAGES' });
    expect(fact('Format')).toBe('Multi images');
  });
});

describe('the card of an ad', () => {
  function card(overrides: Partial<CreativeSummary> = {}) {
    render(<CreativeCard creative={creative(overrides)} now={NOW} onOpen={() => {}} />);
    return screen.getByRole('article');
  }

  it('shows the number of versions as a badge when the ad has more than one', () => {
    const shown = card({ versionCount: 3 });

    expect(within(shown).getByText('3 versions', { selector: '[data-slot="badge"]' })).toBeTruthy();
  });

  it('shows no such badge for an ad with one version or an unknown number', () => {
    expect(within(card({ versionCount: 1 })).queryByText(/version/)).toBeNull();
    cleanup();
    expect(within(card({ versionCount: null })).queryByText(/version/)).toBeNull();
  });
});
