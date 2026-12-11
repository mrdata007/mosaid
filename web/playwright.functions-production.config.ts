// Function test, production group (Calculateur, Fabrication + Poste de travail, Chantiers, Projets, Marchés): the built
// app against the REAL API on a throw-away database with realistic volume (e2e/functions-production/server.ts).
// Own ports: API 8420 (control 8421), web 4420. The servers are reused when they already run (the boot takes ~2 min).
//   cd web && npx vite build && npx playwright test -c playwright.functions-production.config.ts
import { defineConfig } from '@playwright/test';

const API = process.env.MOSAID_FT_API_PORT ?? '8420';
const CONTROL = process.env.MOSAID_FT_CONTROL_PORT ?? '8421';
const WEB = process.env.MOSAID_FT_WEB_PORT ?? '4420';

export default defineConfig({
  testDir: './e2e/functions-production',
  testMatch: '**/*.spec.ts',
  outputDir: './test-results/functions-production',
  reporter: [['list']],
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 6000 },
  use: { actionTimeout: 8000, navigationTimeout: 30000, baseURL: `http://localhost:${WEB}`, channel: 'chrome', headless: true, viewport: { width: 1280, height: 631 }, deviceScaleFactor: 1 },
  webServer: [
    {
      command: 'node ../api/node_modules/tsx/dist/cli.mjs e2e/functions-production/server.ts',
      url: `http://127.0.0.1:${API}/healthz`,
      reuseExistingServer: true,
      timeout: 420_000,
      stdout: 'pipe',
      env: { MOSAID_FT_API_PORT: API, MOSAID_FT_CONTROL_PORT: CONTROL, MOSAID_FT_WEB_ORIGIN: `http://localhost:${WEB}` },
    },
    {
      command: `npx vite preview --port ${WEB} --strictPort`,
      url: `http://localhost:${WEB}`,
      reuseExistingServer: true,
      timeout: 60_000,
      env: { MOSAID_API_PROXY: `http://127.0.0.1:${API}` },
    },
  ],
});
