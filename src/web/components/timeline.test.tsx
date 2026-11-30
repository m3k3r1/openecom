import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CreativeSummary, ProductSummary, TimelineEntry } from '../../shared/types';
import { groupTimeline, Timeline } from './timeline';

afterEach(cleanup);

// Noon in local time, so a day is the same day in every time zone the test runs in.
const day = (dayOfMonth: number, hour = 12) => new Date(2026, 10, dayOfMonth, hour).getTime();
const NOW = day(28);

function creative(id: string, overrides: Partial<CreativeSummary> = {}): CreativeSummary {
  return {
    id,
    libraryId: `9000${id}`,
    state: 'live',
    startedAt: day(20),
    stoppedAt: null,
    stoppedSource: null,
    firstSeenAt: day(20),
    lastSeenAt: day(27),
    text: `Text of ${id}`,
    title: `Title of ${id}`,
    description: null,
    callToAction: 'Shop now',
    platforms: ['FACEBOOK'],
    versionCount: 1,
    versionGroupId: null,
    format: 'IMAGE',
    reachedCountries: [],
    isBaseline: false,
    media: [{ kind: 'image', state: 'stored', url: `/sample/${id}.svg`, contentType: 'image/svg+xml', posterUrl: null }],
    links: [],
    ...overrides,
  };
}

const tent: ProductSummary = {
  id: 'product-tent',
  url: 'https://store.example/products/drift-tent',
  name: 'Drift Tent',
  currency: 'USD',
  lowestPrice: '48.00',
  highestPrice: '48.00',
  compareAtPrice: null,
  available: true,
  state: 'available',
  lastObservedAt: day(26),
};

function creativeEntry(
  id: string,
  type: 'creative_started' | 'creative_stopped',
  happenedAt: number,
  overrides: Partial<TimelineEntry> = {},
): TimelineEntry {
  return {
    id,
    type,
    happenedAt,
    observedAt: happenedAt,
    isBaseline: false,
    isRestart: false,
    creative: creative(id),
    product: null,
    change: null,
    linkedCreatives: [],
    ...overrides,
  };
}

function priceEntry(id: string, happenedAt: number): TimelineEntry {
  return {
    id,
    type: 'price_changed',
    happenedAt,
    observedAt: happenedAt,
    isBaseline: false,
    isRestart: false,
    creative: null,
    product: tent,
    change: { before: { currency: 'USD', lowestPrice: '60.00' }, after: { currency: 'USD', lowestPrice: '48.00' } },
    linkedCreatives: [creative('tent-launch'), creative('tent-sale')],
  };
}

const dayGroups = () => [...document.querySelectorAll<HTMLElement>('[data-slot="timeline-day"]')];
const entriesIn = (group: HTMLElement) => [...group.querySelectorAll<HTMLElement>('[data-slot="timeline-entry"]')];

describe('the timeline', () => {
  it('groups the entries by the day they happened on, the newest day first', () => {
    render(
      <Timeline competitorId="rival"
        now={NOW}
        entries={[
          // Given out of order, as two pages can arrive.
          creativeEntry('older', 'creative_started', day(24, 9)),
          creativeEntry('newest', 'creative_started', day(26, 15)),
          creativeEntry('same-day', 'creative_stopped', day(26, 9)),
        ]}
      />,
    );

    const groups = dayGroups();
    expect(groups.map((group) => group.dataset.day)).toEqual(['2026-11-26', '2026-11-24']);

    const [newestDay, olderDay] = groups;
    expect(entriesIn(newestDay!).map((entry) => entry.dataset.entryType)).toEqual([
      'creative_started',
      'creative_stopped',
    ]);
    expect(within(newestDay!).getByText('Title of newest')).toBeTruthy();
    expect(within(newestDay!).getByText('Title of same-day')).toBeTruthy();
    expect(entriesIn(olderDay!)).toHaveLength(1);
    expect(within(olderDay!).getByText('Title of older')).toBeTruthy();
    // Each group is named by its date.
    expect(within(newestDay!).getByRole('heading').textContent).toContain('26');
    expect(within(olderDay!).getByRole('heading').textContent).toContain('24');
  });

  it('keeps the entries of the first load out of the days and under one collapsed group', () => {
    render(
      <Timeline competitorId="rival"
        now={NOW}
        entries={[
          creativeEntry('found-by-refresh', 'creative_started', day(26)),
          creativeEntry('there-before-1', 'creative_started', day(3), { isBaseline: true }),
          creativeEntry('there-before-2', 'creative_stopped', day(5), { isBaseline: true }),
        ]}
      />,
    );

    // Only the change a refresh found shows at first.
    expect(dayGroups()).toHaveLength(1);
    expect(screen.getByText('Title of found-by-refresh')).toBeTruthy();
    expect(screen.queryByText('Title of there-before-1')).toBeNull();
    expect(screen.queryByText('Title of there-before-2')).toBeNull();

    const toggle = screen.getByRole('button', { name: /Loaded when added/ });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent).toContain('2 entries');

    fireEvent.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const baseline = document.querySelector<HTMLElement>('[data-slot="timeline-baseline"]')!;
    expect(within(baseline).getByText('Title of there-before-1')).toBeTruthy();
    expect(within(baseline).getByText('Title of there-before-2')).toBeTruthy();
    // The first load's entries are by day too, the newest first, and still apart from the changes.
    const baselineDays = [...baseline.querySelectorAll<HTMLElement>('[data-slot="timeline-day"]')];
    expect(baselineDays.map((group) => group.dataset.day)).toEqual(['2026-11-05', '2026-11-03']);
    expect(within(baseline).queryByText('Title of found-by-refresh')).toBeNull();
  });

  it('shows a price change with the value before, the value after, and the ads that link to the product', () => {
    render(<Timeline competitorId="rival" now={NOW} entries={[priceEntry('price-drop', day(26))]} />);

    const [entry] = entriesIn(dayGroups()[0]!);
    expect(entry!.dataset.entryType).toBe('price_changed');
    expect(within(entry!).getByText('Price changed')).toBeTruthy();
    expect(within(entry!).getByRole('link', { name: 'Drift Tent' }).getAttribute('href')).toBe(
      'https://store.example/products/drift-tent',
    );

    const before = entry!.querySelector('[data-slot="value-before"]')!;
    const after = entry!.querySelector('[data-slot="value-after"]')!;
    expect(before.textContent).toContain('60.00');
    expect(before.textContent).toContain('USD');
    expect(after.textContent).toContain('48.00');
    expect(after.textContent).toContain('USD');
    // The direction is said in words as well as by the arrow and the tint.
    expect(after.textContent).toContain('lower');

    const linked = entry!.querySelector<HTMLElement>('[data-slot="linked-creatives"]')!;
    expect(within(linked).getByRole('button', { name: 'View ad: Title of tent-launch' })).toBeTruthy();
    expect(within(linked).getByRole('button', { name: 'View ad: Title of tent-sale' })).toBeTruthy();
    expect(linked.querySelectorAll('img')).toHaveLength(2);
  });

  it('shows an availability change in words', () => {
    const entry: TimelineEntry = {
      ...priceEntry('sold-out', day(26)),
      type: 'availability_changed',
      change: {
        before: { available: true, state: 'available' },
        after: { available: false, state: 'out_of_stock' },
      },
    };
    render(<Timeline competitorId="rival" now={NOW} entries={[entry]} />);

    const row = entriesIn(dayGroups()[0]!)[0]!;
    expect(row.querySelector('[data-slot="value-before"]')!.textContent).toContain('In stock');
    expect(row.querySelector('[data-slot="value-after"]')!.textContent).toContain('Out of stock');
  });

  it('opens the image and the text of a stopped ad', () => {
    const stopped = creative('gone', {
      state: 'stopped',
      stoppedAt: day(25),
      stoppedSource: 'observed',
      text: 'The whole text of an ad that is no longer in the library.',
    });
    render(
      <Timeline competitorId="rival" now={NOW} entries={[creativeEntry('gone', 'creative_stopped', day(25), { creative: stopped })]} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'View ad: Title of gone' }));

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('The whole text of an ad that is no longer in the library.')).toBeTruthy();
    expect(within(dialog).getByText('Stopped', { selector: '[data-slot="badge"]' })).toBeTruthy();
    expect(dialog.querySelector('img')?.getAttribute('src')).toBe('/sample/gone.svg');
  });

  it('shows a plain placeholder for a file that is missing or was not stored', () => {
    const noFile = { url: null, contentType: null, posterUrl: null };
    render(
      <Timeline competitorId="rival"
        now={NOW}
        entries={[
          creativeEntry('not-fetched', 'creative_started', day(26), {
            creative: creative('not-fetched', { media: [{ kind: 'image', state: 'missing', ...noFile }] }),
          }),
          creativeEntry('too-large', 'creative_started', day(25), {
            creative: creative('too-large', { media: [{ kind: 'video', state: 'not_stored', ...noFile }] }),
          }),
        ]}
      />,
    );

    expect(document.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByRole('img', { name: 'Image not stored yet' }).dataset.mediaState).toBe('missing');
    expect(screen.getByRole('img', { name: 'Video not stored' }).dataset.mediaState).toBe('not_stored');
  });

  it('shows the kind it is narrowed to and reports the choice of another, without filtering by itself', () => {
    const picked: string[] = [];
    render(
      <Timeline competitorId="rival"
        now={NOW}
        kind="price_changed"
        onKindChange={(kind) => picked.push(kind)}
        // The one who renders it reads the entries of the kind, so every entry given is shown.
        entries={[priceEntry('price-drop', day(26)), creativeEntry('still-here', 'creative_started', day(25))]}
      />,
    );

    expect(screen.getByRole('combobox', { name: 'Show' }).textContent).toContain('Price changes');
    expect(document.querySelectorAll('[data-slot="timeline-entry"]')).toHaveLength(2);
    expect(document.querySelector('[data-slot="timeline-count"]')?.textContent).toBe('2 entries');
    expect(picked).toEqual([]);
  });

  it('says that the timeline has no entry of the kind when it is narrowed and empty, and offers all changes', () => {
    const picked: string[] = [];
    render(<Timeline competitorId="rival" now={NOW} kind="availability_changed" onKindChange={(kind) => picked.push(kind)} entries={[]} />);

    expect(screen.getByText('No entries of this kind')).toBeTruthy();
    expect(screen.getByText(/The filter is set to "Availability changes", and the timeline has no such entry\./)).toBeTruthy();
    // The words are about the whole timeline, so nothing speaks of the entries loaded so far.
    expect(document.body.textContent).not.toContain('loaded so far');

    fireEvent.click(screen.getByRole('button', { name: 'Show all changes' }));
    expect(picked).toEqual(['all']);
  });

  it('marks its entries as on their way out while those of a newly picked kind load', () => {
    render(
      <Timeline competitorId="rival" now={NOW} kind="price_changed" onKindChange={() => {}} changingKind entries={[priceEntry('p', day(26))]} />,
    );

    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  /** An entry about one version of the ad whose versions share the group `tent-sale`. */
  function versionEntry(
    id: string,
    type: 'creative_started' | 'creative_stopped',
    happenedAt: number,
    overrides: Partial<TimelineEntry> = {},
  ): TimelineEntry {
    return creativeEntry(id, type, happenedAt, {
      creative: creative(id, { versionGroupId: 'tent-sale', startedAt: happenedAt }),
      ...overrides,
    });
  }

  it('shows the entries of one day about versions of one ad as one entry, with the count and the version that started first', () => {
    render(
      <Timeline
        competitorId="rival"
        now={NOW}
        entries={[
          versionEntry('late', 'creative_started', day(26, 15)),
          versionEntry('first', 'creative_started', day(26, 9)),
          versionEntry('second', 'creative_started', day(26, 9) + 60_000),
          // An ad with no group, the stop of a version and a version of another day stay entries of their own.
          creativeEntry('alone', 'creative_started', day(26, 10)),
          versionEntry('stopped', 'creative_stopped', day(26, 11)),
          versionEntry('next-day', 'creative_started', day(27, 9)),
        ]}
      />,
    );

    const [newerDay, saleDay] = dayGroups();
    expect(entriesIn(newerDay!)).toHaveLength(1);
    expect(within(newerDay!).getByText('Ad started')).toBeTruthy();
    const rows = entriesIn(saleDay!);
    expect(rows).toHaveLength(3);
    const [merged, stop, alone] = rows;
    // The three starts are one entry, at the place of the newest of them.
    expect(within(merged!).getByText('Ad started, 3 versions')).toBeTruthy();
    expect(within(merged!).getByText('Title of first')).toBeTruthy();
    expect(within(merged!).queryByText('Title of late')).toBeNull();
    expect(within(merged!).getAllByRole('button', { name: /^View ad/ })).toHaveLength(1);
    expect(within(stop!).getByText('Ad stopped')).toBeTruthy();
    expect(within(alone!).getByText('Ad started')).toBeTruthy();
    // The count above the entries is of what is shown.
    expect(document.querySelector('[data-slot="timeline-count"]')?.textContent).toBe('4 entries');
  });

  it('keeps a restart apart from a start, and the entries of the first load apart from the others', () => {
    const grouped = groupTimeline([
      versionEntry('start-1', 'creative_started', day(26, 9)),
      versionEntry('start-2', 'creative_started', day(26, 9)),
      versionEntry('restart-1', 'creative_started', day(26, 10), { isRestart: true }),
      versionEntry('restart-2', 'creative_started', day(26, 10), { isRestart: true }),
      versionEntry('before-1', 'creative_started', day(26, 8), { isBaseline: true }),
    ]);

    expect(grouped.days.map((group) => group.entries.map((entry) => [entry.id, entry.versions]))).toEqual([
      [
        ['restart-1', 2],
        ['start-1', 2],
      ],
    ]);
    expect(grouped.baseline.map((group) => group.entries.map((entry) => [entry.id, entry.versions]))).toEqual([
      [['before-1', 1]],
    ]);
    expect(grouped.baselineCount).toBe(1);
  });

  it('takes the lower library id as the lead of two versions that started together', () => {
    const grouped = groupTimeline([
      versionEntry('b', 'creative_started', day(26, 9), {
        creative: creative('b', { versionGroupId: 'tent-sale', startedAt: day(26, 9), libraryId: '900000000100' }),
      }),
      versionEntry('a', 'creative_started', day(26, 9), {
        creative: creative('a', { versionGroupId: 'tent-sale', startedAt: day(26, 9), libraryId: '99000000001' }),
      }),
    ]);

    expect(grouped.days[0]?.entries.map((entry) => [entry.id, entry.versions])).toEqual([['a', 2]]);
  });

  it('says that a count can still grow for the oldest day it has loaded, while older entries are left to load', () => {
    const entries = [
      versionEntry('newer-1', 'creative_started', day(27, 9)),
      versionEntry('newer-2', 'creative_started', day(27, 9)),
      versionEntry('older-1', 'creative_started', day(26, 9)),
      versionEntry('older-2', 'creative_started', day(26, 9)),
    ];
    const view = render(<Timeline competitorId="rival" now={NOW} entries={entries} hasMore onLoadMore={() => {}} />);

    const [newerDay, olderDay] = dayGroups();
    expect(within(newerDay!).getByText('Ad started, 2 versions')).toBeTruthy();
    // The next page can hold more versions of that day.
    expect(within(olderDay!).getByText('Ad started, 2 versions so far')).toBeTruthy();

    view.rerender(<Timeline competitorId="rival" now={NOW} entries={entries} />);
    expect(within(dayGroups()[1]!).getByText('Ad started, 2 versions')).toBeTruthy();
  });

  it('sorts the entries newest first and counts those of the first load apart', () => {
    const grouped = groupTimeline([
      priceEntry('b', day(26, 9)),
      creativeEntry('c', 'creative_started', day(4), { isBaseline: true }),
      creativeEntry('a', 'creative_started', day(26)),
      creativeEntry('d', 'creative_stopped', day(22)),
    ]);
    expect(grouped.days.map((group) => group.entries.map((entry) => entry.id))).toEqual([['a', 'b'], ['d']]);
    expect(grouped.baseline.map((group) => group.entries.map((entry) => entry.id))).toEqual([['c']]);
    expect(grouped.baselineCount).toBe(1);
  });
});
