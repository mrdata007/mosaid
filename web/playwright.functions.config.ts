// Function tests of the RH + shell group (2026-12-11): the built app (vite preview, port 4440) against the real API (8440),
// both started by hand (see e2e/functions/rh-server.ts). No webServer here: the servers stay up between runs.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/functions',
  outputDir: './test-results/functions',
  reporter: [['list']],
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 8000 },
  use: { actionTimeout: 10_000, navigationTimeout: 30_000, baseURL: 'http://localhost:4440', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, locale: 'fr', timezoneId: 'Africa/Casablanca' },
});
