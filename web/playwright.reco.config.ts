// Marchés recommandations (R2) e2e on its own port (127.0.0.1:4191), so it can run while other worktrees hold 4173.
// Same projects, baselines folder and screenshot rules as playwright.config.ts; only the specs of this slice.
//   npm run build && npx playwright test -c playwright.reco.config.ts
import { defineConfig } from '@playwright/test';
import base from './playwright.config';

const URL = 'http://127.0.0.1:4191';

export default defineConfig({
  ...base,
  testMatch: ['**/marches-reco.spec.ts', '**/marches-analyse.spec.ts', '**/accueil.spec.ts', '**/marches.spec.ts', '**/marches-contrats.spec.ts'],
  use: { ...base.use, baseURL: URL },
  webServer: {
    command: 'npx vite preview --host 127.0.0.1 --port 4191 --strictPort',
    url: URL,
    // a preview already started on 4191 (busy PC: vite can take over a minute to start) is used as is
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
