// Marchés recommandations (R1–R4) against the REAL API on this worktree's own ports, so it can run beside another
// worktree's `npm run e2e:api` (8080 / 8081 / 4173): API 8191, harness control 8192, built app 4192, own state file.
//   npm run build && npx playwright test -c playwright.reco-api.config.ts
import { defineConfig } from '@playwright/test';

process.env.MOSAID_E2E_API_PORT = '8191';
process.env.MOSAID_E2E_CONTROL_PORT = '8192';
process.env.MOSAID_E2E_WEB_ORIGIN = 'http://127.0.0.1:4192';
process.env.MOSAID_E2E_STATE = 'mosaid-reco-api-e2e.json';
process.env.MOSAID_API_TARGET = 'http://127.0.0.1:8191';

export default defineConfig({
  testDir: './e2e/real-api',
  testMatch: ['**/reco.spec.ts'],
  outputDir: './test-results/reco-api',
  reporter: [['list']],
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4192', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 },
  projects: [{ name: 'desktop' }],
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts',
      url: 'http://127.0.0.1:8191/healthz',
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
    },
    {
      command: 'npx vite preview --host 127.0.0.1 --port 4192 --strictPort',
      url: 'http://127.0.0.1:4192',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
