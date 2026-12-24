// Work without internet (docs/offline.md) against the REAL API, on its own ports: API 8291, harness control 8292, built
// app 4292. The only run with PWA_MODE=on: the service worker and the saved copies stay out of every other spec.
//   npm run e2e:offline
import { defineConfig, devices } from '@playwright/test';

process.env.MOSAID_E2E_API_PORT = '8291';
process.env.MOSAID_E2E_CONTROL_PORT = '8292';
process.env.MOSAID_E2E_WEB_ORIGIN = 'http://localhost:4292';
process.env.MOSAID_E2E_STATE = 'mosaid-offline-api-e2e.json';
process.env.MOSAID_API_TARGET = 'http://127.0.0.1:8291';
process.env.MOSAID_E2E_PWA = 'on';

export default defineConfig({
  testDir: './e2e/real-api',
  testMatch: ['**/offline.spec.ts'],
  outputDir: './test-results/offline-api',
  reporter: [['list']],
  workers: 1,
  timeout: 120_000,
  use: { ...devices['Pixel 7'], baseURL: 'http://localhost:4292', channel: 'chrome', headless: true, locale: 'fr-FR' },
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts',
      url: 'http://127.0.0.1:8291/healthz',
      reuseExistingServer: false,
      timeout: 360_000,
      stdout: 'pipe',
    },
    {
      command: 'npx vite preview --port 4292 --strictPort',
      url: 'http://localhost:4292',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
