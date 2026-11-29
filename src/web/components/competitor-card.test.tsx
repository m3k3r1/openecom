import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppStateResponse, CompetitorSummary, CreativePreview } from '../../shared/types';
import { App } from '../app';

const NOW = Date.now();

function preview(number: number): CreativePreview {
  return {
    id: `creative-${number}`,
    title: `Title ${number}`,
    text: `Text ${number}`,
    media: {
      kind: 'image',
      state: 'stored',
      url: `/sample/creative-${number}.svg`,
      contentType: 'image/svg+xml',
      posterUrl: null,
    },
  };
}

function competitor(overrides: Partial<CompetitorSummary> = {}): CompetitorSummary {
  return {
    id: 'c1',
    name: 'North Peak',
    storeDomain: 'north-peak.example',
    page: { id: '700100200555', name: 'North Peak', profileUrl: null },
    country: 'ALL',
    state: 'active',
    refreshIntervalHours: 24,
    nextRunAt: NOW + 60 * 60 * 1000,
    lastSuccessAt: NOW - 60 * 60 * 1000,
    isStale: false,
    staleReason: null,
    firstLoadDone: true,
    createdAt: NOW - 30 * 24 * 60 * 60 * 1000,
    isSample: false,
    liveCreatives: 1240,
    lastWeek: { started: 61, stopped: 7, productChanges: 3 },
    newestCreatives: [1, 2, 3, 4, 5].map(preview),
    ...overrides,
  };
}

const APP_STATE: AppStateResponse = {
  mode: 'selfhost',
  signUpOpen: false,
  needsFirstAccount: false,
  passwordResetByMail: false,
  workspace: {
    id: 'w1',
    name: 'Trail gear watch',
    readsSampleData: false,
    hasKey: true,
    creditState: 'ok',
    creditsNeeded: null,
    buyCreditsUrl: 'https://credits.example/buy',
  },
};

let watchlist: CompetitorSummary[];
let asked: string[];

beforeEach(() => {
  // The router scrolls to the top when a page loads, and jsdom has no scrollTo.
  window.scrollTo = () => {};
  window.history.replaceState(null, '', '/');
  asked = [];
  vi.stubGlobal('fetch', async (input: string) => {
    const path = String(input);
    asked.push(path);
    if (path === '/api/app-state') return Response.json(APP_STATE);
    if (path === '/api/auth/get-session') return Response.json({ user: { id: 'u1', email: 'owner@example.test', name: 'Owner' } });
    if (path === '/api/competitors') return Response.json({ competitors: watchlist });
    return Response.json({ code: 'NOT_FOUND', message: `The test has no answer for ${path}` }, { status: 404 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = async () => (await screen.findByText('North Peak', { selector: 'h2 a' })).closest('article') as HTMLElement;

/** The four counts of a card, by their labels. */
function counts(within_: HTMLElement): Record<string, string> {
  const list = within_.querySelector<HTMLElement>('[data-slot="competitor-counts"]');
  const read: Record<string, string> = {};
  for (const term of list?.querySelectorAll('dt') ?? []) {
    read[term.textContent ?? ''] = term.nextElementSibling?.textContent ?? '';
  }
  return read;
}

describe('a competitor on the watchlist', () => {
  it('shows the counts the watchlist came with, as exact numbers', async () => {
    watchlist = [competitor()];
    render(<App />);

    const shown = await card();

    expect(counts(shown)).toEqual({
      'Live ads': (1240).toLocaleString(),
      Started: '61',
      Stopped: '7',
      'Product changes': '3',
    });
    expect(within(shown).getByText('In the last 7 days')).toBeTruthy();
    // No count is a least: the server counted the whole week.
    expect(shown.textContent).not.toContain('+');
  });

  it('shows its newest live ads from the watchlist, each named by its title', async () => {
    watchlist = [competitor()];
    render(<App />);

    const shown = await card();
    const images = [...shown.querySelectorAll('img')];

    expect(images.map((image) => image.getAttribute('src'))).toEqual(
      [1, 2, 3, 4, 5].map((number) => `/sample/creative-${number}.svg`),
    );
    expect(images[0]?.getAttribute('alt')).toBe('Ad image: Title 1');
    expect(within(shown).getByRole('link', { name: 'Live ads of North Peak' }).getAttribute('href')).toBe(
      '/competitors/c1?view=creatives',
    );
  });

  it('asks the server for nothing but the watchlist itself', async () => {
    watchlist = [competitor(), competitor({ id: 'c2', name: 'Second Store' })];
    render(<App />);

    await card();
    await screen.findByText('Second Store', { selector: 'h2 a' });
    // Time for a request that a card would send once it is on the page.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect([...new Set(asked)].sort()).toEqual(['/api/app-state', '/api/auth/get-session', '/api/competitors']);
  });

  it('says that no ad is running when it runs none, and that its ads are being loaded during the first load', async () => {
    watchlist = [competitor({ liveCreatives: 0, newestCreatives: [] })];
    const first = render(<App />);
    expect(within(await card()).getByText('No ad is running now.')).toBeTruthy();
    first.unmount();

    watchlist = [competitor({ liveCreatives: 0, newestCreatives: [], firstLoadDone: false, lastSuccessAt: null })];
    render(<App />);
    expect(within(await card()).getByText('Its ads are being loaded for the first time.')).toBeTruthy();
  });

  it('asks for the page of a competitor that has none, and shows no counts for it', async () => {
    watchlist = [competitor({ state: 'needs_page', page: null, nextRunAt: null, lastSuccessAt: null, newestCreatives: [] })];
    render(<App />);

    const shown = await card();

    expect(within(shown).getByRole('link', { name: 'Give its page' })).toBeTruthy();
    expect(shown.querySelector('[data-slot="competitor-counts"]')).toBeNull();
  });
});
