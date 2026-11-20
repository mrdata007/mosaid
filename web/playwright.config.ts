// Drives the Chrome already installed on the PC (channel 'chrome'): no browser download.
// The page under test is the built app served by `vite preview` (npm run e2e builds first).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // npm run e2e:api (real API), e2e:replica (gates 1-2 on the replica build) and e2e:admin (admin dashboard) have their own configs
  testIgnore: ['**/real-api/**', '**/replica/**', '**/admin/**'],
  outputDir: './test-results',
  reporter: [['list']],
  // Gate 3 (our own drift): baselines of OUR screens with invented data, made on this PC's Chrome.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: { baseURL: 'http://localhost:4173', channel: 'chrome', headless: true },
  projects: [
    // Ali's real screen: Windows at 150 % -> Chrome CSS viewport 1280 x 631 (plan W-D5).
    { name: 'desktop', use: { viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 } },
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } },
  ],
  webServer: {
    command: 'npx vite preview --port 4173 --strictPort',
    url: 'http://localhost:4173',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
