import { describe, expect, it } from 'vitest';
import type { TimelineEntry, TimelineEventType } from '../../shared/types';
import { weekChanges } from './competitor-card';

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 28, 12);

function entry(type: TimelineEventType, daysAgo: number, isBaseline = false): TimelineEntry {
  return {
    id: `${type}-${daysAgo}-${isBaseline}`,
    type,
    happenedAt: NOW - daysAgo * DAY_MS,
    observedAt: NOW - daysAgo * DAY_MS,
    isBaseline,
    isRestart: false,
    creative: null,
    product: null,
    change: null,
    linkedCreatives: [],
  };
}

describe('what changed this week', () => {
  it('counts the starts, the stops and the product changes of the last seven days', () => {
    const week = weekChanges(
      [
        entry('creative_started', 1),
        entry('creative_started', 6),
        entry('creative_stopped', 2),
        entry('price_changed', 3),
        entry('availability_changed', 4),
        // Older than a week.
        entry('creative_started', 8),
        entry('price_changed', 20),
      ],
      false,
      NOW,
    );
    expect(week).toEqual({ started: 2, stopped: 1, productChanges: 2, atLeast: false });
  });

  it('leaves out what the first load recorded, which was there before', () => {
    const week = weekChanges([entry('creative_started', 1, true), entry('creative_stopped', 2, true)], false, NOW);
    expect(week).toMatchObject({ started: 0, stopped: 0 });
  });

  it('marks the counts as a least when the page ends inside the week and an older page follows', () => {
    const insideTheWeek = [entry('creative_started', 1), entry('creative_started', 2)];
    expect(weekChanges(insideTheWeek, true, NOW).atLeast).toBe(true);
    // The page reaches past the week, so it holds the whole week.
    expect(weekChanges([...insideTheWeek, entry('creative_started', 9)], true, NOW).atLeast).toBe(false);
    expect(weekChanges(insideTheWeek, false, NOW).atLeast).toBe(false);
  });
});
