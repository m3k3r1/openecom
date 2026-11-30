import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Sqlite from 'better-sqlite3';
import { eq, getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestDeps, type TestDeps } from '../../../test/helpers';
import { type Database, openDatabase, writeTransaction } from './client';
import * as schema from './schema';

const NOW = 1_800_000_000_000;

const tables = Object.values<unknown>(schema).filter((value): value is SQLiteTable => is(value, SQLiteTable));

let test: TestDeps;
let db: Database;

beforeEach(() => {
  test = createTestDeps();
  db = test.deps.db;
});

afterEach(() => {
  test.cleanup();
});

function rows<T extends SQLiteTable>(table: T): T['$inferSelect'][] {
  return db.select().from(table as SQLiteTable).all() as T['$inferSelect'][];
}

function seedWorkspace(name = 'Northwind'): string {
  return db.insert(schema.workspace).values({ name, createdAt: NOW }).returning().get().id;
}

function seedCompetitor(
  workspaceId: string,
  values: Partial<typeof schema.competitor.$inferInsert> = {},
): string {
  return db
    .insert(schema.competitor)
    .values({ workspaceId, name: 'Rival', state: 'active', createdAt: NOW, ...values })
    .returning()
    .get().id;
}

function seedEvent(workspaceId: string, competitorId: string, dedupeKey: string): void {
  db.insert(schema.timelineEvent)
    .values({ workspaceId, competitorId, type: 'creative_started', happenedAt: NOW, observedAt: NOW, dedupeKey })
    .run();
}

/** Gives a competitor one row in every table that hangs off it. */
function seedTrackedData(workspaceId: string, competitorId: string, mediaHash: string): void {
  const creativeId = db
    .insert(schema.creative)
    .values({ workspaceId, competitorId, libraryId: '9001', state: 'live', firstSeenAt: NOW, lastSeenAt: NOW })
    .returning()
    .get().id;
  db.insert(schema.creativeMedia)
    .values({
      creativeId,
      position: 0,
      role: 'image',
      sourceKey: 'https://cdn.example/a.jpg',
      sourceUrl: 'https://cdn.example/a.jpg?token=1',
      mediaHash,
      state: 'stored',
    })
    .run();

  const productId = db
    .insert(schema.product)
    .values({
      workspaceId,
      competitorId,
      url: 'https://shop.example/products/mug',
      storeDomain: 'shop.example',
      handle: 'mug',
    })
    .returning()
    .get().id;
  db.insert(schema.creativeLink)
    .values({ creativeId, position: 0, destinationUrl: 'https://shop.example/products/mug', kind: 'product', productId })
    .run();
  db.insert(schema.priceObservation)
    .values({ productId, observedAt: NOW, currency: 'USD', lowestPrice: '19.00', state: 'available' })
    .run();

  db.insert(schema.timelineEvent)
    .values([
      {
        workspaceId,
        competitorId,
        type: 'creative_started',
        happenedAt: NOW,
        observedAt: NOW,
        creativeId,
        dedupeKey: 'creative_started:9001',
      },
      {
        workspaceId,
        competitorId,
        type: 'price_changed',
        happenedAt: NOW,
        observedAt: NOW,
        productId,
        beforeValue: { price: '21.00' },
        afterValue: { price: '19.00' },
        dedupeKey: 'price_changed:mug',
      },
    ])
    .run();
  db.insert(schema.refreshRun)
    .values({ competitorId, kind: 'refresh', state: 'complete', startedAt: NOW, actorKind: 'schedule' })
    .run();
  db.insert(schema.usageEntry)
    .values({ workspaceId, competitorId, route: '/shopify', credits: 1, actorKind: 'schedule', createdAt: NOW })
    .run();
}

function seedMediaFile(hash: string): void {
  db.insert(schema.mediaFile).values({ hash, contentType: 'image/jpeg', sizeBytes: 1200, kind: 'image' }).run();
}

/** Writes a migrations folder in the layout the migrator reads. Each entry is the statements of one migration. */
function writeMigrations(folder: string, migrations: string[][]): void {
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const entries = migrations.map((statements, idx) => {
    const tag = `000${idx}_step`;
    writeFileSync(join(folder, `${tag}.sql`), statements.join('\n--> statement-breakpoint\n'));
    return { idx, version: '6', when: idx + 1, tag, breakpoints: true };
  });
  writeFileSync(join(folder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'sqlite', entries }));
}

describe('migrations', () => {
  it('create every table and column of the schema in an empty database', () => {
    expect(tables.map(getTableName).sort()).toEqual([
      'agent_token',
      'balance_entry',
      'balance_hold',
      'billing_account',
      'competitor',
      'creative',
      'creative_link',
      'creative_media',
      'digest_delivery',
      'digest_settings',
      'media_file',
      'price_observation',
      'product',
      'refresh_run',
      'timeline_event',
      'usage_entry',
      'workspace',
      'workspace_member',
    ]);

    for (const table of tables) {
      const created = db
        .all<{ name: string }>(sql`SELECT name FROM pragma_table_info(${getTableName(table)})`)
        .map((column) => column.name);
      const declared = Object.values(getTableColumns(table)).map((column) => column.name);

      expect(created.sort(), `columns of ${getTableName(table)}`).toEqual(declared.sort());
    }
  });

  it('change nothing when the same folder is opened a second time', () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'tracker-test-'));
    const snapshot = (opened: Database) => ({
      objects: opened.all(sql`SELECT type, name, sql FROM sqlite_master ORDER BY name`),
      applied: opened.all(sql`SELECT * FROM __drizzle_migrations ORDER BY id`),
      workspaces: opened.select().from(schema.workspace).all(),
    });

    try {
      const first = openDatabase(dataDir);
      first.db.insert(schema.workspace).values({ name: 'Northwind', createdAt: NOW }).run();
      const before = snapshot(first.db);
      first.close();

      const second = openDatabase(dataDir);
      const after = snapshot(second.db);
      second.close();

      expect(before.applied.length).toBeGreaterThan(0);
      expect(before.workspaces).toHaveLength(1);
      expect(after).toEqual(before);
    } finally {
      rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('a migration that rebuilds a table', () => {
  it('keeps the rows that point at the table, and foreign keys are on again after it', () => {
    const parent = mkdtempSync(join(tmpdir(), 'tracker-test-'));
    const folder = join(parent, 'migrations');
    const dataDir = join(parent, 'data');
    const createTables = [
      'CREATE TABLE shelf (id text PRIMARY KEY NOT NULL, label text)',
      'CREATE TABLE book (id text PRIMARY KEY NOT NULL, shelf_id text NOT NULL REFERENCES shelf(id) ON DELETE cascade)',
    ];
    // What the generator writes to change a column: build a new table, copy
    // the rows, drop the old table and rename the new one.
    const rebuildShelf = [
      'PRAGMA foreign_keys=OFF',
      'CREATE TABLE __new_shelf (id text PRIMARY KEY NOT NULL, label text NOT NULL)',
      'INSERT INTO __new_shelf SELECT id, label FROM shelf',
      'DROP TABLE shelf',
      'ALTER TABLE __new_shelf RENAME TO shelf',
      'PRAGMA foreign_keys=ON',
    ];

    try {
      writeMigrations(folder, [createTables]);
      const first = openDatabase(dataDir, folder);
      first.db.run(sql`INSERT INTO shelf VALUES ('s1', 'Top')`);
      first.db.run(sql`INSERT INTO book VALUES ('b1', 's1')`);
      first.close();

      writeMigrations(folder, [createTables, rebuildShelf]);
      const second = openDatabase(dataDir, folder);

      expect(second.db.all(sql`SELECT id, shelf_id FROM book`)).toEqual([{ id: 'b1', shelf_id: 's1' }]);
      expect(second.db.get(sql`PRAGMA foreign_keys`)).toEqual({ foreign_keys: 1 });
      second.close();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe('openDatabase', () => {
  it('creates the data folder with the database file and a media folder apart from it', () => {
    const parent = mkdtempSync(join(tmpdir(), 'tracker-test-'));
    const dataDir = join(parent, 'not', 'there', 'yet');

    try {
      openDatabase(dataDir).close();

      expect(existsSync(join(dataDir, 'app.db'))).toBe(true);
      expect(statSync(join(dataDir, 'media')).isDirectory()).toBe(true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it('opens the database in WAL mode', () => {
    expect(db.get(sql`PRAGMA journal_mode`)).toEqual({ journal_mode: 'wal' });
  });
});

describe('writeTransaction', () => {
  it('takes the write lock before its first statement and returns the result', () => {
    const other = new Sqlite(join(test.deps.env.DATA_DIR, 'app.db'), { timeout: 0 });

    try {
      const result = writeTransaction(db, () => {
        expect(() => other.exec('BEGIN IMMEDIATE')).toThrow(/database is locked/);
        return 'done';
      });

      expect(result).toBe('done');
      expect(() => other.exec('BEGIN IMMEDIATE; ROLLBACK')).not.toThrow();
    } finally {
      other.close();
    }
  });

  it('writes nothing when the function throws', () => {
    expect(() =>
      writeTransaction(db, (tx) => {
        tx.insert(schema.workspace).values({ name: 'Northwind', createdAt: NOW }).run();
        throw new Error('stop');
      }),
    ).toThrow('stop');

    expect(rows(schema.workspace)).toHaveLength(0);
  });
});

describe('deleting a competitor', () => {
  it('deletes its creatives, products, events and runs, and keeps a media file that another competitor still uses', () => {
    const workspaceId = seedWorkspace();
    const removed = seedCompetitor(workspaceId, { name: 'Removed', pageId: '100' });
    const kept = seedCompetitor(workspaceId, { name: 'Kept', pageId: '200' });
    seedMediaFile('shared-file-hash');
    seedTrackedData(workspaceId, removed, 'shared-file-hash');
    seedTrackedData(workspaceId, kept, 'shared-file-hash');

    db.delete(schema.competitor).where(eq(schema.competitor.id, removed)).run();

    expect(rows(schema.creative).map((row) => row.competitorId)).toEqual([kept]);
    expect(rows(schema.product).map((row) => row.competitorId)).toEqual([kept]);
    expect(rows(schema.timelineEvent).map((row) => row.competitorId)).toEqual([kept, kept]);
    expect(rows(schema.refreshRun).map((row) => row.competitorId)).toEqual([kept]);
    expect(rows(schema.creativeLink)).toHaveLength(1);
    expect(rows(schema.creativeMedia)).toHaveLength(1);
    expect(rows(schema.priceObservation)).toHaveLength(1);
    expect(rows(schema.mediaFile).map((row) => row.hash)).toEqual(['shared-file-hash']);
  });

  it('keeps its usage entries, with no competitor on them', () => {
    const workspaceId = seedWorkspace();
    const removed = seedCompetitor(workspaceId);
    seedMediaFile('file-hash');
    seedTrackedData(workspaceId, removed, 'file-hash');

    db.delete(schema.competitor).where(eq(schema.competitor.id, removed)).run();

    expect(rows(schema.usageEntry).map((row) => [row.credits, row.competitorId])).toEqual([[1, null]]);
  });
});

describe('deleting a workspace', () => {
  it('deletes every row that belongs to it, and no stored media file', () => {
    const workspaceId = seedWorkspace();
    const competitorId = seedCompetitor(workspaceId);
    seedMediaFile('file-hash');
    seedTrackedData(workspaceId, competitorId, 'file-hash');
    db.insert(schema.workspaceMember).values({ workspaceId, userId: 'user-1' }).run();
    db.insert(schema.agentToken).values({ workspaceId, name: 'Desk', tokenHash: 'hash-1', createdAt: NOW }).run();
    db.insert(schema.digestSettings).values({ workspaceId }).run();
    db.insert(schema.digestDelivery)
      .values({ workspaceId, channel: 'email', state: 'sent', watermarkAt: NOW, attemptedAt: NOW, sentAt: NOW })
      .run();
    db.insert(schema.billingAccount).values({ workspaceId }).run();
    db.insert(schema.balanceEntry)
      .values({ workspaceId, kind: 'grant', amountMicros: 5_000_000, reference: 'invoice-1', createdAt: NOW })
      .run();

    db.delete(schema.workspace).where(eq(schema.workspace.id, workspaceId)).run();

    for (const table of tables) {
      const expected = table === schema.mediaFile ? 1 : 0;
      expect(rows(table), `rows left in ${getTableName(table)}`).toHaveLength(expected);
    }
  });
});

describe('competitor', () => {
  it('cannot hold the same page id twice in one workspace', () => {
    const workspaceId = seedWorkspace();
    const otherWorkspaceId = seedWorkspace('Southwind');
    seedCompetitor(workspaceId, { pageId: '100' });

    expect(() => seedCompetitor(workspaceId, { pageId: '100' })).toThrow(
      /UNIQUE constraint failed: competitor\.workspace_id, competitor\.page_id/,
    );
    expect(() => seedCompetitor(otherWorkspaceId, { pageId: '100' })).not.toThrow();
  });

  it('cannot hold the same store domain twice among competitors with no page', () => {
    const workspaceId = seedWorkspace();
    seedCompetitor(workspaceId, { state: 'needs_page', storeDomain: 'shop.example' });

    expect(() => seedCompetitor(workspaceId, { state: 'needs_page', storeDomain: 'shop.example' })).toThrow(
      /UNIQUE constraint failed: competitor\.workspace_id, competitor\.store_domain/,
    );
    // Two pages that sell through one store are two competitors.
    seedCompetitor(workspaceId, { pageId: '100', storeDomain: 'shop.example' });
    expect(() => seedCompetitor(workspaceId, { pageId: '200', storeDomain: 'shop.example' })).not.toThrow();
  });
});

describe('timeline event', () => {
  it('is rejected when its competitor already has one with the same dedupe key', () => {
    const workspaceId = seedWorkspace();
    const competitorId = seedCompetitor(workspaceId, { pageId: '100' });
    const otherCompetitorId = seedCompetitor(workspaceId, { pageId: '200' });
    seedEvent(workspaceId, competitorId, 'creative_started:9001');

    expect(() => seedEvent(workspaceId, competitorId, 'creative_started:9001')).toThrow(
      /UNIQUE constraint failed: timeline_event\.competitor_id, timeline_event\.dedupe_key/,
    );
    expect(() => seedEvent(workspaceId, otherCompetitorId, 'creative_started:9001')).not.toThrow();
    expect(rows(schema.timelineEvent)).toHaveLength(2);
  });
});
