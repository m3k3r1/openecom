import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { CompetitorSummary } from '../../shared/types';
import { CompetitorBadges, isOnFirstLoad, staleSentence } from './competitor-state';

afterEach(cleanup);

function competitor(overrides: Partial<CompetitorSummary> = {}): CompetitorSummary {
  return {
    id: 'c1',
    name: 'North Peak',
    storeDomain: 'north-peak.example',
    page: { id: '700100200555', name: 'North Peak', profileUrl: null },
    country: 'ALL',
    state: 'active',
    refreshIntervalHours: 24,
    nextRunAt: 2,
    lastSuccessAt: 1,
    isStale: false,
    staleReason: null,
    firstLoadDone: true,
    createdAt: 0,
    isSample: false,
    liveCreatives: 0,
    lastWeek: { started: 0, stopped: 0, productChanges: 0 },
    newestCreatives: [],
    ...overrides,
  };
}

const badges = () => screen.queryAllByText(/./, { selector: '[data-slot="badge"]' }).map((badge) => badge.textContent);

describe('the state of a competitor', () => {
  it('has no badge when it is active, loaded, up to date and the workspace\'s own', () => {
    render(<CompetitorBadges competitor={competitor()} />);
    expect(badges()).toEqual([]);
  });

  it('is marked as sample data', () => {
    render(<CompetitorBadges competitor={competitor({ isSample: true })} />);
    expect(badges()).toEqual(['Sample']);
  });

  it('is marked as paused', () => {
    render(<CompetitorBadges competitor={competitor({ state: 'paused', nextRunAt: null })} />);
    expect(badges()).toEqual(['Paused']);
  });

  it('is marked as needing its page, and never as on its first load', () => {
    const waiting = competitor({ state: 'needs_page', page: null, firstLoadDone: false, nextRunAt: null });
    render(<CompetitorBadges competitor={waiting} />);
    expect(badges()).toEqual(['Needs its page']);
    expect(isOnFirstLoad(waiting)).toBe(false);
  });

  it('is marked as on its first load until that load is done', () => {
    render(<CompetitorBadges competitor={competitor({ firstLoadDone: false, lastSuccessAt: null })} />);
    expect(badges()).toEqual(['First load']);
  });

  it('is marked as stale, with the reason in words', () => {
    const incomplete = competitor({ isStale: true, staleReason: 'incomplete' });
    render(<CompetitorBadges competitor={incomplete} />);
    expect(badges()).toEqual(['Stale']);
    expect(staleSentence(incomplete)).toContain('could not read the whole list');
    expect(staleSentence(competitor({ isStale: true, staleReason: 'failed' }))).toContain('failed');
    expect(staleSentence(competitor())).toBeNull();
  });
});
