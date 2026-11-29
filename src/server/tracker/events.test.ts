import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDeps, type TestDeps } from '../../../test/helpers';
import { competitor, creative, timelineEvent, workspace } from '../db/schema';
import { type CreativeEvent, recordCreativeEvent } from './events';

const NOON = Date.UTC(2026, 10, 12, 12);
const HOUR = 60 * 60 * 1000;

let test: TestDeps;
let started: CreativeEvent;

beforeEach(() => {
  test = createTestDeps();
  const { db } = test.deps;
  const workspaceId = db.insert(workspace).values({ name: 'Northwind', createdAt: NOON }).returning().get().id;
  const competitorId = db
    .insert(competitor)
    .values({ workspaceId, name: 'North Peak', state: 'active', createdAt: NOON })
    .returning()
    .get().id;
  const creativeId = db
    .insert(creative)
    .values({
      competitorId,
      workspaceId,
      libraryId: '880000000001',
      state: 'live',
      firstSeenAt: NOON,
      lastSeenAt: NOON,
    })
    .returning()
    .get().id;
  started = {
    competitorId,
    workspaceId,
    creativeId,
    type: 'creative_started',
    happenedAt: NOON,
    observedAt: NOON,
    isBaseline: false,
  };
});

afterEach(() => {
  test.cleanup();
});

function events() {
  return test.deps.db.select().from(timelineEvent).all();
}

describe('recording an event of a creative', () => {
  it('writes the event once, however often the same change is recorded on one day', () => {
    expect(recordCreativeEvent(test.deps.db, started)).toBe(true);
    expect(recordCreativeEvent(test.deps.db, { ...started, happenedAt: NOON + HOUR, observedAt: NOON + HOUR })).toBe(
      false,
    );

    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      type: 'creative_started',
      happenedAt: NOON,
      isBaseline: false,
      isRestart: false,
    });
  });

  it('writes a start and a stop of one creative on one day as two events', () => {
    recordCreativeEvent(test.deps.db, started);
    recordCreativeEvent(test.deps.db, { ...started, type: 'creative_stopped' });

    expect(events().map((event) => event.type).sort()).toEqual(['creative_started', 'creative_stopped']);
  });

  it('writes the same change on another day as a new event', () => {
    recordCreativeEvent(test.deps.db, started);
    recordCreativeEvent(test.deps.db, { ...started, happenedAt: NOON + 24 * HOUR, isRestart: true });

    expect(events().map((event) => event.isRestart).sort()).toEqual([false, true]);
  });
});
