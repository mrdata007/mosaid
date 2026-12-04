// Release gate "E2E smoke" (launch check R1-R6): e2e-smoke/ against the THROWAWAY AWS release copy, never the
// live site. Run by ops/ci/mosaid-release-gates-aws.sh inside the official Playwright image (pinned by digest),
// on the copy's machine, right after the stack starts and before ZAP / k6:
//   LAUNCH_SMOKE_URL=https://app.mosaid.localhost LAUNCH_SMOKE_CODES=<code1>,<code2> \
//     npx playwright test -c playwright.launch.config.ts
// The gate passes only when at least one test ran and none failed (the ops script reads the JSON report).
import { defineConfig } from '@playwright/test';

const baseURL = (process.env.LAUNCH_SMOKE_URL ?? 'https://app.mosaid.localhost').replace(/\/+$/, '');
const host = new URL(baseURL).hostname.toLowerCase();
if (host === 'mosaid.ma' || host.endsWith('.mosaid.ma') || host === '2.31.160.130') {
  throw new Error(`refused: ${host} is a live Mosaid host; the launch smoke runs only against a throwaway copy`);
}
const out = process.env.LAUNCH_SMOKE_OUT ?? 'test-results/launch-smoke';

export default defineConfig({
  testDir: './e2e-smoke',
  outputDir: `${out}/artifacts`,
  workers: 1,
  fullyParallel: false,
  retries: 1,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: [
    ['list'],
    ['html', { outputFolder: `${out}/html`, open: 'never' }],
    ['json', { outputFile: `${out}/results.json` }],
  ],
  use: {
    baseURL,
    headless: true,
    // The copy's certificates come from Caddy's own local authority (*.localhost names).
    ignoreHTTPSErrors: true,
    locale: 'fr-FR',
    timezoneId: 'Africa/Casablanca',
    viewport: { width: 1280, height: 720 },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },
  projects: [{ name: 'chromium' }],
});
