import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { CONTRACT_DEFINES, I18N_LABELS, SPEECH_FS_ALLOW } from './vite.config';

export default defineConfig({
  define: CONTRACT_DEFINES,
  plugins: [react(), I18N_LABELS],
  server: { fs: { allow: SPEECH_FS_ALLOW } },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // headroom for UI tests on a loaded machine (each one takes < 1 s alone)
    testTimeout: 20_000,
    include: ['src/**/*.test.{ts,tsx}', 'tools/**/*.test.{ts,mjs}'],
  },
});
