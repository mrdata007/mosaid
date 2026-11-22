// Landing-page screenshots of the real app on invented fixtures (not a test suite; not run by `npm run e2e`).
//   npx vite build && LANDING_SHOT_DIR=../landing/.ref/shots npx playwright test -c playwright.landing-shots.config.ts
//   then: node ../landing/tools/optimize-shots.mjs
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: 'landing-shots.capture.ts',
  outputDir: './test-results/landing-shots',
  reporter: [['list']],
  workers: 1,
  use: { baseURL: 'http://localhost:4176', channel: 'chrome', headless: true, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.5 },
  webServer: { command: 'npx vite preview --port 4176 --strictPort', url: 'http://localhost:4176', reuseExistingServer: false, timeout: 60_000 },
});
