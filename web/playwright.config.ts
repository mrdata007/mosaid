// Drives the Chrome already installed on the PC (channel 'chrome'): no browser download.
// The page under test is the built app served by `vite preview` (npm run e2e builds first).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  // npm run e2e:api (real API), e2e:replica (gates 1-2 on the replica build) and e2e:admin (admin dashboard) have their own configs
  testIgnore: ['**/real-api/**', '**/replica/**', '**/admin/**', '**/functions/**', '**/functions-compta/**', '**/functions-production/**'],
  outputDir: './test-results',
  reporter: [['list']],
  // Gate 3 (our own drift): baselines of OUR screens with invented data, made on this PC's Chrome.
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  // 15 s, not 5 s: a shared GitHub runner running 3 workers is slow to paint a cold page. The assertions
  // themselves are unchanged; they still pass the moment the element is there.
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  // The environment is pinned so a result never depends on the machine: Morocco time, French browser,
  // light theme. A test that needs another locale or zone sets it itself (form.spec en-US).
  use: {
    baseURL: 'http://localhost:4173',
    channel: 'chrome',
    headless: true,
    timezoneId: 'Africa/Casablanca',
    locale: 'fr-FR',
    colorScheme: 'light',
  },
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
