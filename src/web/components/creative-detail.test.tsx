import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreativeSummary, CreativeVersionsResponse } from '../../shared/types';
import { creativeVersionsQuery } from '../lib/queries';
import { CreativeCard } from './creative-card';
import { CreativeDetailDialog } from './creative-detail';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
    versionGroupId: null,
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
  render(<CreativeDetailDialog competitorId="rival" creative={creative(overrides)} now={NOW} onClose={() => {}} />);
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
  function card(overrides: Partial<CreativeSummary> = {}, versions?: number) {
    render(<CreativeCard creative={creative(overrides)} versions={versions} now={NOW} onOpen={() => {}} />);
    return screen.getByRole('article');
  }

  it('shows the number of versions of its group when it stands for one, whatever the ad itself reports', () => {
    expect(within(card({ versionCount: 1 }, 12)).getByText('12 versions', { selector: '[data-slot="badge"]' })).toBeTruthy();
    cleanup();
    expect(within(card({ versionCount: null }, 3)).getByText('3 versions', { selector: '[data-slot="badge"]' })).toBeTruthy();
    cleanup();
    // A group of one says nothing.
    expect(within(card({ versionCount: 5 }, 1)).queryByText(/version/)).toBeNull();
  });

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

describe('the versions in the detail of an ad', () => {
  const GROUP = '1012000000001';
  const member = (id: string, dayOfMonth: number, overrides: Partial<CreativeSummary> = {}) =>
    creative({
      id,
      libraryId: `9008007006${id.slice(-2)}`,
      title: `Title of ${id}`,
      text: `Text of ${id}`,
      startedAt: day(dayOfMonth),
      versionGroupId: GROUP,
      media: [{ kind: 'image', state: 'stored', url: `/sample/${id}.svg`, contentType: 'image/svg+xml', posterUrl: null }],
      ...overrides,
    });
  const first = member('version-11', 18, { format: 'IMAGE' });
  const second = member('version-12', 20, { format: 'VIDEO' });
  const third = member('version-13', 22, { state: 'stopped', stoppedAt: day(25), stoppedSource: 'observed' });

  /** Opens the detail of `opened` with the answer the server would give for its group already there. */
  function openGroup(opened: CreativeSummary, answer: CreativeVersionsResponse) {
    const client = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY, retry: false } } });
    client.setQueryData(creativeVersionsQuery('rival', opened.id).queryKey, answer);
    // Nothing here may ask the server: the answer is there already.
    const asked = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', asked);
    render(
      <QueryClientProvider client={client}>
        <CreativeDetailDialog competitorId="rival" creative={opened} now={NOW} onClose={() => {}} />
      </QueryClientProvider>,
    );
    return { asked, section: () => within(screen.getByRole('dialog')).queryByRole('region', { name: 'Versions' }) };
  }

  const rows = (section: HTMLElement) => within(section).getAllByRole('button');

  it('lists the stored versions in the order they started, each with its image, format, start, state and library id', () => {
    const { section } = openGroup(second, { members: [first, second, third], storedMembers: 3, versionCount: 3 });

    const listed = section();
    if (!listed) throw new Error('The detail has no Versions section');
    expect(rows(listed).map((row) => row.textContent)).toEqual([
      expect.stringContaining('900800700611'),
      expect.stringContaining('900800700612'),
      expect.stringContaining('900800700613'),
    ]);
    const [one, two, three] = rows(listed);
    expect(one?.textContent).toContain('Image');
    expect(one?.textContent).toContain('Started Nov 18, 2026');
    expect(one?.textContent).toContain('Live');
    expect(one?.querySelector('img')?.getAttribute('src')).toBe('/sample/version-11.svg');
    expect(two?.textContent).toContain('Video');
    expect(three?.textContent).toContain('Stopped');
    // The one that is open is marked, in words as well.
    expect(rows(listed).map((row) => row.getAttribute('aria-current'))).toEqual([null, 'true', null]);
    expect(two?.textContent).toContain('Shown above');
    // Three are stored and the library reports three, so there is nothing more to say.
    expect(within(listed).queryByText(/more/)).toBeNull();
  });

  it('switches to the version that is picked without closing, and marks that one', () => {
    const { section, asked } = openGroup(second, { members: [first, second, third], storedMembers: 3, versionCount: 3 });
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Title of version-12' })).toBeTruthy();

    fireEvent.click(rows(section() as HTMLElement)[2] as HTMLElement);

    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('heading', { name: 'Title of version-13' })).toBeTruthy();
    expect(within(dialog).getByText('Text of version-13')).toBeTruthy();
    expect(fact('Ad Library ID')).toContain('900800700613');
    expect(within(dialog).getByText('Stopped', { selector: '[data-slot="dialog-header"] [data-slot="badge"]' })).toBeTruthy();
    expect(rows(section() as HTMLElement).map((row) => row.getAttribute('aria-current'))).toEqual([null, null, 'true']);
    // The list of versions was read once, for the ad the detail was opened with.
    expect(asked).not.toHaveBeenCalled();
  });

  it('says how many more versions the library reports than are stored', () => {
    const { section } = openGroup(first, { members: [first, second, third], storedMembers: 3, versionCount: 12 });

    expect(section()?.textContent).toContain('The Ad Library reports 9 more versions that are not stored here.');
    cleanup();

    const one = openGroup(first, { members: [first, second], storedMembers: 2, versionCount: 3 });
    expect(one.section()?.textContent).toContain('The Ad Library reports 1 more version that is not stored here.');
  });

  it('says so when only the ad itself is stored and the library reports more versions, and lists nothing', () => {
    const { section } = openGroup(first, { members: [first], storedMembers: 1, versionCount: 12 });

    const said = section();
    expect(said?.textContent).toContain('The Ad Library reports 12 versions of this ad. Only this one is stored here.');
    expect(within(said as HTMLElement).queryAllByRole('button')).toEqual([]);
  });

  it('has no Versions section for an ad that is alone in its group and reported as one', () => {
    const { section } = openGroup(first, { members: [first], storedMembers: 1, versionCount: 1 });

    expect(section()).toBeNull();
  });

  it('asks the server nothing for an ad with no group, and says when the library counts more versions of it', () => {
    const asked = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', asked);

    open({ versionGroupId: null, versionCount: 12 });

    const said = within(screen.getByRole('dialog')).getByRole('region', { name: 'Versions' });
    expect(said.textContent).toContain('The Ad Library reports 12 versions of this ad. Only this one is stored here.');
    expect(asked).not.toHaveBeenCalled();
    cleanup();

    open({ versionGroupId: null, versionCount: 1 });
    expect(within(screen.getByRole('dialog')).queryByRole('region', { name: 'Versions' })).toBeNull();
  });

  it('says how many are shown when the group has more stored versions than one answer holds', () => {
    const { section } = openGroup(first, { members: [first, second], storedMembers: 140, versionCount: 140 });

    expect(section()?.textContent).toContain('The first 2 of 140 stored versions are shown.');
  });
});
