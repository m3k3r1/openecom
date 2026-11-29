// Set-up for the digest tests: rows that a refresh would have written,
// without running one, and the digest settings of a workspace.

import { eq } from 'drizzle-orm';
import type { ProductValues } from '../src/shared/types';
import type { Database } from '../src/server/db/client';
import { creative, digestSettings, product, timelineEvent, workspace } from '../src/server/db/schema';

let rows = 0;

function next(): number {
  rows += 1;
  return rows;
}

export interface SeededCreativeEvent {
  workspaceId: string;
  competitorId: string;
  type: 'creative_started' | 'creative_stopped';
  observedAt: number;
  happenedAt?: number;
  /** When the creative started, for the length of a stopped one's run. */
  startedAt?: number;
  title?: string | null;
  text?: string | null;
  isBaseline?: boolean;
  isRestart?: boolean;
}

/** Writes a creative and the event that a refresh would have written for it. */
export function seedCreativeEvent(db: Database, event: SeededCreativeEvent): void {
  const number = next();
  const created = db
    .insert(creative)
    .values({
      competitorId: event.competitorId,
      workspaceId: event.workspaceId,
      libraryId: `97000000${number}`,
      state: event.type === 'creative_stopped' ? 'stopped' : 'live',
      startedAt: event.startedAt ?? event.happenedAt ?? event.observedAt,
      firstSeenAt: event.observedAt,
      lastSeenAt: event.observedAt,
      title: event.title ?? null,
      text: event.text ?? null,
    })
    .returning({ id: creative.id })
    .get();
  db.insert(timelineEvent)
    .values({
      competitorId: event.competitorId,
      workspaceId: event.workspaceId,
      type: event.type,
      happenedAt: event.happenedAt ?? event.observedAt,
      observedAt: event.observedAt,
      isBaseline: event.isBaseline ?? false,
      isRestart: event.isRestart ?? false,
      creativeId: created.id,
      dedupeKey: `seed-${number}`,
    })
    .run();
}

export interface SeededProductEvent {
  workspaceId: string;
  competitorId: string;
  type: 'price_changed' | 'availability_changed';
  observedAt: number;
  title: string;
  before: ProductValues;
  after: ProductValues;
  isBaseline?: boolean;
}

/** Writes a product and the event that a check would have written for it. */
export function seedProductEvent(db: Database, event: SeededProductEvent): void {
  const number = next();
  const created = db
    .insert(product)
    .values({
      competitorId: event.competitorId,
      workspaceId: event.workspaceId,
      url: `https://north-peak.example/products/seed-${number}`,
      storeDomain: 'north-peak.example',
      handle: `seed-${number}`,
      title: event.title,
    })
    .returning({ id: product.id })
    .get();
  db.insert(timelineEvent)
    .values({
      competitorId: event.competitorId,
      workspaceId: event.workspaceId,
      type: event.type,
      happenedAt: event.observedAt,
      observedAt: event.observedAt,
      isBaseline: event.isBaseline ?? false,
      productId: created.id,
      beforeValue: { ...event.before },
      afterValue: { ...event.after },
      dedupeKey: `seed-${number}`,
    })
    .run();
}

/** Sets the workspace's time zone. */
export function setTimeZone(db: Database, workspaceId: string, timeZone: string): void {
  db.update(workspace).set({ timeZone }).where(eq(workspace.id, workspaceId)).run();
}

/** Writes or changes the digest settings row of a workspace. A column left out keeps its value. */
export function seedDigestSettings(
  db: Database,
  workspaceId: string,
  values: Partial<typeof digestSettings.$inferInsert>,
): void {
  db.insert(digestSettings)
    .values({ workspaceId, ...values })
    .onConflictDoUpdate({ target: digestSettings.workspaceId, set: values })
    .run();
}

/** What the settings row of a workspace holds. */
export function digestSettingsOf(db: Database, workspaceId: string): typeof digestSettings.$inferSelect {
  const row = db.select().from(digestSettings).where(eq(digestSettings.workspaceId, workspaceId)).get();
  if (!row) throw new Error(`No digest settings for ${workspaceId}`);
  return row;
}
