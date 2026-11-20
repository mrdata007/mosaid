// Excel imports (Clients, 300 lines) against the REAL API on this worktree's own ports: API 8197, harness control
// 8198, built app 4197, own state file.
//   npm run build && npx playwright test -c playwright.imports-api.config.ts
import { defineConfig } from '@playwright/test';

process.env.MOSAID_E2E_API_PORT = '8197';
process.env.MOSAID_E2E_CONTROL_PORT = '8198';
process.env.MOSAID_E2E_WEB_ORIGIN = 'http://127.0.0.1:4197';
process.env.MOSAID_E2E_STATE = 'mosaid-imports-api-e2e.json';
process.env.MOSAID_API_TARGET = 'http://127.0.0.1:8197';

export default defineConfig({
  testDir: './e2e/real-api',
  testMatch: ['**/imports.spec.ts'],
  outputDir: './test-results/imports-api',
  reporter: [['list']],
  workers: 1,
  use: { baseURL: 'http://127.0.0.1:4197', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 },
  projects: [{ name: 'desktop' }],
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts',
      url: 'http://127.0.0.1:8197/healthz',
      reuseExistingServer: false,
      timeout: 240_000,
      stdout: 'pipe',
    },
    {
      command: 'npx vite preview --host 127.0.0.1 --port 4197 --strictPort',
      url: 'http://127.0.0.1:4197',
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
