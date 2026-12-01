// G3 (empty and dead-end screens): the specs of this group only, on the built app (vite preview, port 4178), at the two
// widths of the UI review: 894 (tablet) and 375 (phone). Baselines are ours (e2e/__screenshots__/g3-empty.spec.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['g3-empty.spec.ts'],
  outputDir: './test-results-g3',
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: { baseURL: 'http://localhost:4178', channel: 'chrome', headless: true, timezoneId: 'Africa/Casablanca', locale: 'fr-FR', colorScheme: 'light' },
  projects: [
    { name: 'w894', use: { viewport: { width: 894, height: 700 }, deviceScaleFactor: 1 } },
    { name: 'w375', use: { viewport: { width: 375, height: 760 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  ],
  webServer: { command: 'npx vite preview --port 4178 --strictPort', url: 'http://localhost:4178', reuseExistingServer: false, timeout: 240_000 },
});
