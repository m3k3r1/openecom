import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Sqlite, { type RunResult } from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import type { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core';
import * as schema from './schema';

// The migrations that `pnpm db:generate` writes. Like dist/web, the folder is
// found relative to the folder the server starts in.
const MIGRATIONS_FOLDER = 'drizzle';

/**
 * The database, as functions take it. It is the type of the opened database
 * and of a transaction, so a function that takes it runs inside a transaction
 * or outside one. Every query is synchronous.
 */
export type Database = BaseSQLiteDatabase<'sync', RunResult, typeof schema>;

export interface DatabaseHandle {
  db: Database;
  /** Closes the database file. The `db` is of no use afterwards. */
  close(): void;
}

/** The folder for stored media, apart from the database file. */
export function mediaFolder(dataDir: string): string {
  return join(dataDir, 'media');
}

/**
 * Opens `<dataDir>/app.db`, creating the folder, the media folder and the file
 * when they are missing, and applies the migrations that the file has not had
 * yet. Opening a database that is up to date changes nothing.
 */
export function openDatabase(dataDir: string, migrationsFolder = MIGRATIONS_FOLDER): DatabaseHandle {
  mkdirSync(mediaFolder(dataDir), { recursive: true });

  const client = new Sqlite(join(dataDir, 'app.db'));
  // WAL makes a commit cheaper, and lets another connection, such as a backup,
  // read the file while the server writes to it.
  client.pragma('journal_mode = WAL');

  const db = drizzle(client, { schema });

  // A migration that rebuilds a table drops the old one. With foreign keys on,
  // that drop would run the delete actions and empty every table that points
  // at it. The setting cannot change inside the migrator's transaction, so it
  // is off for the whole of it and on from here.
  client.pragma('foreign_keys = OFF');
  migrate(db, { migrationsFolder });
  client.pragma('foreign_keys = ON');

  return { db, close: () => client.close() };
}

/**
 * Runs `fn` in a transaction that takes the write lock at its start, and
 * returns what `fn` returns. Use it for every read-then-write. A plain
 * transaction takes the lock at its first write, and fails there when another
 * connection wrote after its first read. This one waits for the lock up front.
 * `fn` must be synchronous. When it throws, nothing it wrote is kept. Inside
 * another transaction it runs as a savepoint of that one.
 */
export function writeTransaction<T>(db: Database, fn: (tx: Database) => T): T {
  return db.transaction(fn, { behavior: 'immediate' });
}
