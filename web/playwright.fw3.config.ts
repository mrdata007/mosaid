// FW3 (phone and field screens): this group's spec only, on the built app (vite preview, port 4181), at 375 (phone) and
// 894 (tablet, to check the desktop layout did not move). Baselines are ours (e2e/__screenshots__/fw3-phone.spec.ts).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  testMatch: ['fw3-phone.spec.ts'],
  outputDir: './test-results-fw3',
  reporter: [['list']],
  snapshotPathTemplate: '{testDir}/__screenshots__/{testFileName}/{arg}-{projectName}{ext}',
  expect: { timeout: 15_000, toHaveScreenshot: { maxDiffPixelRatio: 0.002, animations: 'disabled', caret: 'hide' } },
  use: { baseURL: 'http://localhost:4181', channel: 'chrome', headless: true, timezoneId: 'Africa/Casablanca', locale: 'fr-FR', colorScheme: 'light' },
  projects: [
    { name: 'w894', use: { viewport: { width: 894, height: 700 }, deviceScaleFactor: 1 } },
    { name: 'w375', use: { viewport: { width: 375, height: 812 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } },
  ],
  webServer: { command: 'npx vite preview --port 4181 --strictPort', url: 'http://localhost:4181', reuseExistingServer: Boolean(process.env.FW3_REUSE), timeout: 240_000 },
});
