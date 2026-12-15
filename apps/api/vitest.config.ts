import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Every test file boots its own PGlite (a WASM Postgres with a large heap); one worker per
    // core runs out of memory on a 16 GB machine, so cap the parallelism.
    maxWorkers: 4,
    // Only with `npm run test:coverage` (not in CI). Text table + JSON summary, no HTML.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'json-summary'],
      reportsDirectory: 'coverage',
    },
  },
});
