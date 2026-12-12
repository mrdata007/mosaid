// Function tests of the RH + shell group (2026-12-11): the built app (vite preview, port 4450) against the real API (8450),
// both started by hand (see e2e/functions-rh/rh-server.ts). No webServer here: the servers stay up between runs.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/functions-rh',
  outputDir: './test-results/functions-rh',
  reporter: [['list']],
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 8000 },
  use: { actionTimeout: 10_000, navigationTimeout: 30_000, baseURL: process.env.MOSAID_FT_WEB ?? 'http://localhost:4450', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, locale: 'fr', timezoneId: 'Africa/Casablanca' },
});
