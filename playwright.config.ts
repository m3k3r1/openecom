import { defineConfig } from '@playwright/test';
import { BASE_URL, E2E_PORT } from './test/e2e/shared';

// The browser tests run against one server on a fake data source, which a
// test resets before it starts. So they run one at a time, in the Google
// Chrome that is installed. No browser is downloaded.
export default defineConfig({
  testDir: 'test/e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: [['list']],
  timeout: 30_000,
  expect: { timeout: 7_000 },
  use: {
    baseURL: BASE_URL,
    channel: 'chrome',
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  webServer: {
    // The web app is built first, so the tests never run on an old build.
    command: 'pnpm exec vite build && pnpm exec tsx test/e2e/server.ts',
    url: `${BASE_URL}/api/health`,
    env: { E2E_PORT: String(E2E_PORT) },
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
