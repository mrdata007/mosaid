// npm run e2e:replica — gates 1 and 2 (plan W-D4) on the replica build (stubs shown), in the installed
// Chrome with its real scrollbars (the reference was measured with a 15 px scrollbar on screen).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './e2e/replica',
  snapshotPathTemplate: '{testDir}/../__screenshots__/replica/{testFileName}/{arg}-{projectName}{ext}',
  outputDir: './test-results/replica',
  reporter: [['list']],
  workers: 1,
  use: {
    baseURL: 'http://localhost:4175',
    channel: 'chrome',
    headless: true,
    launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
  },
  projects: [{ name: 'desktop' }],
  webServer: {
    command: 'npx vite preview --outDir .diff/replica-dist --port 4175 --strictPort',
    url: 'http://localhost:4175',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
