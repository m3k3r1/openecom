import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDeps, type TestDeps } from '../../../test/helpers';
import { competitor, creative, product, timelineEvent, workspace } from '../db/schema';
import { type CreativeEvent, type ProductEvent, recordCreativeEvent, recordProductEvent } from './events';

const NOON = Date.UTC(2026, 10, 12, 12);
const HOUR = 60 * 60 * 1000;

let test: TestDeps;
let started: CreativeEvent;
let priceChanged: ProductEvent;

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
  const productId = db
    .insert(product)
    .values({
      competitorId,
      workspaceId,
      url: 'https://north-peak.example/products/pack',
      storeDomain: 'north-peak.example',
      handle: 'pack',
    })
    .returning()
    .get().id;
  priceChanged = {
    competitorId,
    workspaceId,
    productId,
    type: 'price_changed',
    observedAt: NOON,
    isBaseline: false,
    before: { currency: 'USD', lowestPrice: '60.00' },
    after: { currency: 'USD', lowestPrice: '48.00' },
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

describe('recording an event of a product', () => {
  it('writes the event once for one check, with both values, dated by the check', () => {
    expect(recordProductEvent(test.deps.db, priceChanged)).toBe(true);
    expect(recordProductEvent(test.deps.db, priceChanged)).toBe(false);

    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({
      type: 'price_changed',
      productId: priceChanged.productId,
      creativeId: null,
      happenedAt: NOON,
      observedAt: NOON,
      beforeValue: { currency: 'USD', lowestPrice: '60.00' },
      afterValue: { currency: 'USD', lowestPrice: '48.00' },
    });
  });

  it('writes a second change that a later check of the same day found as a new event', () => {
    recordProductEvent(test.deps.db, priceChanged);
    recordProductEvent(test.deps.db, {
      ...priceChanged,
      observedAt: NOON + HOUR,
      before: priceChanged.after,
      after: priceChanged.before,
    });

    expect(events().map((event) => event.happenedAt)).toEqual([NOON, NOON + HOUR]);
  });
});
