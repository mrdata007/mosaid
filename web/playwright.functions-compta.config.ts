// Function test of Comptabilité / Achats / Inventaire against the REAL API started by e2e/functions-compta/server.ts
// (8430) and the production web build served by `vite preview` (4430). Both are started by hand, not by Playwright.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/functions-compta',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results/functions-compta',
  reporter: [['list']],
  workers: 1,
  timeout: 240_000,
  use: { baseURL: 'http://localhost:4430', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, locale: 'fr-FR', timezoneId: 'Africa/Casablanca', acceptDownloads: true },
});
