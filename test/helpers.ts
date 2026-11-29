// Shared set-up for server tests. It has no test-runner imports, so a script
// can use it as well.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AppDeps } from '../src/server/app';
import { openDatabase } from '../src/server/db/client';
import { parseEnv } from '../src/server/env';

// Long enough to pass the settings check, and not a real secret.
const TEST_APP_SECRET = 'f3a9c1d27b6e4805a1c93d5e7f20b4c68d1e';

export interface TestDeps {
  /** What `createApp` and the services take. */
  deps: AppDeps;
  /** Closes the database and deletes its folder. Call it when the test ends. */
  cleanup(): void;
}

/**
 * Returns dependencies on a new, empty database with every migration applied.
 * The database is a real file in a temporary folder of its own, so tests do
 * not share data. `settings` adds to or replaces the environment the settings
 * are parsed from, for example `{ APP_MODE: 'hosted', APP_URL: 'https://app.example' }`.
 * The data folder is always the temporary one.
 */
export function createTestDeps(settings: Record<string, string> = {}): TestDeps {
  const dataDir = mkdtempSync(join(tmpdir(), 'tracker-test-'));
  const env = parseEnv({ APP_SECRET: TEST_APP_SECRET, ...settings, DATA_DIR: dataDir });
  const database = openDatabase(env.DATA_DIR);

  return {
    deps: { env, db: database.db },
    cleanup() {
      database.close();
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
