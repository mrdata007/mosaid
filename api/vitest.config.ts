import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // PGlite boots a WASM Postgres per test file; give it room on a cold start.
    testTimeout: 30_000,
    hookTimeout: 120_000,
  },
});
