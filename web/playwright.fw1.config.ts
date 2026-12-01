// FW1 (invoice form): the spec of this wave only, on the built app (vite preview, port 4180), at the two
// widths of the UI review: 894 (tablet) and 375 (phone). Baselines are ours (e2e/__screenshots__/fw1-invoice.spec.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['fw1-invoice.spec.ts'],
  outputDir: './test-results-fw1',
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: { baseURL: 'http://localhost:4180', channel: 'chrome', headless: true, timezoneId: 'Africa/Casablanca', locale: 'fr-FR', colorScheme: 'light' },
  projects: [
    { name: 'w894', use: { viewport: { width: 894, height: 700 }, deviceScaleFactor: 1 } },
    { name: 'w375', use: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  ],
  webServer: { command: 'npx vite preview --port 4180 --strictPort', url: 'http://localhost:4180', reuseExistingServer: false, timeout: 240_000 },
});
