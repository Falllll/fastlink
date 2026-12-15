// End-to-end test: starts its own api (port 4300, scratch PGlite dir) and dashboard (port 3300).
// Run from the repo root: npm run test:e2e   (once: npx playwright install chromium)
// Not part of CI. Do not run it next to `npm run dev`: both use the dashboard's .next folder.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const API_PORT = 4300;
const WEB_PORT = 3300;
const ROOT = resolve(import.meta.dirname, '..');

// One scratch database per run. The config is loaded again in each test worker: the env var
// makes them all agree on the directory created by the main process.
const PGLITE_DIR = (process.env.FASTLINK_E2E_PGLITE_DIR ??= mkdtempSync(join(tmpdir(), 'fastlink-e2e-')));

export const API_URL = `http://127.0.0.1:${API_PORT}`;

export default defineConfig({
  testDir: '.',
  timeout: 90_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  globalTeardown: './global-teardown.ts',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  outputDir: join(tmpdir(), 'fastlink-e2e-results'),
  webServer: [
    {
      name: 'api',
      command: 'npx tsx apps/api/src/server.ts',
      cwd: ROOT,
      url: `${API_URL}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NODE_ENV: 'development',
        HOST: '127.0.0.1',
        PORT: String(API_PORT),
        PUBLIC_BASE_URL: `http://localhost:${API_PORT}`,
        PGLITE_DIR,
        LOG_LEVEL: 'warn',
      },
    },
    {
      name: 'web',
      command: `npx next dev --port ${WEB_PORT}`,
      cwd: join(ROOT, 'apps/web'),
      url: `http://localhost:${WEB_PORT}/login`,
      reuseExistingServer: false,
      timeout: 180_000,
      env: { API_URL: `http://127.0.0.1:${API_PORT}`, NEXT_TELEMETRY_DISABLED: '1' },
    },
  ],
});
