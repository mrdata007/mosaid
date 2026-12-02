// FW4 (shell and accessibility): the spec of this wave only, on the built app (vite preview, port 4185), at the two
// widths of the UI audit: 1280 (desk) and 375 (phone). Baselines are ours (e2e/__screenshots__/fw4-shell.spec.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['fw4-shell.spec.ts'],
  outputDir: './test-results-fw4',
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: { baseURL: 'http://localhost:4185', channel: 'chrome', headless: true, timezoneId: 'Africa/Casablanca', locale: 'fr-FR', colorScheme: 'light' },
  projects: [
    { name: 'w1280', use: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 } },
    { name: 'w375', use: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  ],
  webServer: { command: 'npx vite preview --port 4185 --strictPort', url: 'http://localhost:4185', reuseExistingServer: false, timeout: 240_000 },
});
