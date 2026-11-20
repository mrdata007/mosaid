// npm run e2e:admin — the admin dashboard (plan 2026-11-20-admin-dashboard §9) against the REAL admin program and the
// REAL customer API on one throw-away in-memory database (e2e/admin/server.ts). Two `vite preview`: the customer app
// (app host) and the admin build (dist-admin, admin host; /admin/v1 proxied with the Host kept, as Caddy does).
// Own ports (8190-8192, 4193, 4194): other sessions run the other e2e suites on this PC. Installed Chrome; one
// desktop project; tests one after the other (one shared database, one live session per staff member).
import { defineConfig } from '@playwright/test';

export const ADMIN_E2E = {
  api: 8190,
  admin: 8191,
  control: 8192,
  appUrl: 'http://localhost:4193',
  adminUrl: 'http://localhost:4194',
} as const;

export default defineConfig({
  testDir: './e2e/admin',
  outputDir: './test-results/admin',
  reporter: [['list'], ['json', { outputFile: 'test-results/admin-report.json' }]],
  workers: 1,
  fullyParallel: false,
  use: {
    baseURL: ADMIN_E2E.adminUrl,
    channel: 'chrome',
    headless: true,
    viewport: { width: 1280, height: 631 },
    deviceScaleFactor: 1.5,
    timezoneId: 'Africa/Casablanca',
    acceptDownloads: true,
  },
  projects: [{ name: 'desktop' }],
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/admin/server.ts',
      url: `http://127.0.0.1:${ADMIN_E2E.admin}/admin/v1/healthz`,
      reuseExistingServer: false,
      timeout: 180_000,
      stdout: 'pipe',
    },
    {
      command: 'npx vite preview -c e2e/admin/vite.app-host.config.ts',
      url: ADMIN_E2E.appUrl,
      env: { MOSAID_API_TARGET: `http://127.0.0.1:${ADMIN_E2E.api}`, MOSAID_ADMIN_E2E_APP_PORT: '4193' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'npx vite preview -c vite.admin.config.ts --port 4194 --strictPort',
      url: ADMIN_E2E.adminUrl,
      env: { MOSAID_ADMIN_API_TARGET: `http://127.0.0.1:${ADMIN_E2E.admin}` },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
