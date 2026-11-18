// npm run e2e:api — the built app against the REAL API (api/src, W4 cookie login) on a throw-away
// in-memory database. Same installed Chrome; one desktop project; tests run one after the other.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/real-api',
  outputDir: './test-results/real-api',
  reporter: [['list'], ['json', { outputFile: 'test-results/real-api-report.json' }]],
  workers: 1,
  use: { baseURL: 'http://localhost:4173', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 },
  projects: [{ name: 'desktop' }],
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts',
      url: 'http://127.0.0.1:8080/healthz',
      reuseExistingServer: false,
      timeout: 120_000,
      stdout: 'pipe',
    },
    {
      command: 'npx vite preview --port 4173 --strictPort',
      url: 'http://localhost:4173',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
