// Function tests (2026-12-11): the built app against the REAL API seeded by e2e/functions/seed.ts. Servers are started by hand
// (e2e/functions/server.ts + vite preview); nothing here starts them.
import { defineConfig } from '@playwright/test';

const WEB = process.env.E2E_WEB ?? 'http://localhost:4410';
export default defineConfig({
  testDir: './e2e/functions',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results/functions',
  reporter: [['list']],
  workers: 1,
  timeout: 3_600_000,
  expect: { timeout: 6000 },
  use: { actionTimeout: 8000, navigationTimeout: 20000, baseURL: WEB, channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1, timezoneId: 'Africa/Casablanca', locale: 'fr-MA' },
});
