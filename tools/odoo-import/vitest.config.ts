import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // Load tests boot PGlite (WASM Postgres) from ../../db; give it room on a cold start.
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
