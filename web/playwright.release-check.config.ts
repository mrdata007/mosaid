import { defineConfig } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkR4Target, LOCAL_R4_ORIGIN } from '../tools/r4-target';

await checkR4Target(process.env);
// Workers inherit the same private fixture directory as the local API process.
process.env.R4_RUN_DIR ??= mkdtempSync(join(tmpdir(), 'mosaid-release-'));
const external = process.env.R4_APP_ORIGIN;
const baseURL = external ?? LOCAL_R4_ORIGIN;
if (external) {
  for (const key of ['R4_SITE_ORIGIN', 'R4_ADMIN_ORIGIN', 'R4_ADMIN_COOKIE', 'R4_DATABASE_URL']) {
    if (!process.env[key]) throw new Error('Missing ' + key + ' for the deployed hunt');
  }
}
if (external && !/^[0-9a-f]{40}$/i.test(process.env.R4_SHA ?? '')) throw new Error('Set R4_SHA to the full commit deployed on the target');
process.env.R4_SHA ??= execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

export default defineConfig({
  testDir: './e2e-release',
  testMatch: external ? 'hunt.spec.ts' : '*.spec.ts',
  globalTeardown: './e2e-release/hunt-handoff.ts',
  outputDir: 'test-results/release-check',
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: 'list',
  use: { baseURL, viewport: { width: 1280, height: 800 }, actionTimeout: 15_000, trace: 'off' },
  webServer: external ? undefined : [
    { command: 'node ../api/node_modules/tsx/dist/cli.mjs ../api/test/release-kit/server.ts',
      url: 'http://127.0.0.1:4396/healthz', timeout: 240_000, reuseExistingServer: false },
    { command: 'node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4395 --strictPort',
      url: baseURL, env: { MOSAID_API_TARGET: 'http://127.0.0.1:4396' }, reuseExistingServer: false },
  ],
});
