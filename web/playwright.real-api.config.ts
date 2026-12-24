// npm run e2e:api — the built app against the REAL API (api/src, W4 cookie login) on a throw-away
// in-memory database. The release projects each run one full workflow chain on a fresh company.
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/real-api',
  outputDir: './test-results/real-api',
  reporter: [['list'], ['json', { outputFile: 'test-results/real-api-report.json' }]],
  workers: 1,
  use: { baseURL: 'http://localhost:4173', channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1.5 },
  projects: [
    { name: 'desktop', testIgnore: ['**/release-top12.spec.ts', '**/offline.spec.ts'] },
    ...['fr', 'ar'].flatMap((locale) =>
      [{ width: 1280, height: 631 }, { width: 375, height: 812 }].map((viewport) => ({
        name: `release-${locale}-${viewport.width}`,
        testMatch: '**/release-top12.spec.ts',
        use: { locale, viewport, channel: '' },
      })),
    ),
  ],
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/real-api/server.ts',
      url: 'http://127.0.0.1:8080/healthz',
      reuseExistingServer: false,
      // The default in-memory database replays every product migration before it serves healthz.
      timeout: 360_000,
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
