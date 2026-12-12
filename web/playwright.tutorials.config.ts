// Tutorial recordings (screen-recorded "how to use" videos that double as a walk-through test). NOT run by CI.
// One module:   npx playwright test -c playwright.tutorials.config.ts ventes
// All modules:  npx playwright test -c playwright.tutorials.config.ts
// Host: BASE_URL (default = the local stack, see e2e/tutorials/README.md). Saved session: STORAGE_STATE=<file>.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/tutorials',
  testMatch: '**/*.tutorial.ts',
  outputDir: './test-results/tutorials',
  reporter: [['list']],
  workers: 1,
  fullyParallel: false,
  timeout: 8 * 60_000,
  use: { channel: 'chrome', headless: true, viewport: { width: 1280, height: 720 }, locale: 'fr-FR', timezoneId: 'Africa/Casablanca', colorScheme: 'light' },
});
