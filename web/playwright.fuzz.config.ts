// Chaos test (gremlins.js): npm run e2e:fuzz. Its own config, so a random run never blocks the normal tests.
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const PORT = 4197;

export default defineConfig({
  ...base,
  testDir: './e2e/fuzz',
  testIgnore: [],
  outputDir: './test-results/fuzz',
  globalSetup: './e2e/fuzz/list-screens.ts',
  fullyParallel: true,
  workers: Number(process.env.FUZZ_WORKERS ?? 6),
  retries: 0,
  use: { ...base.use, baseURL: `http://localhost:${PORT}` },
  webServer: { command: `npx vite preview --port ${PORT} --strictPort`, url: `http://localhost:${PORT}`, reuseExistingServer: false, timeout: 180_000 },
});
