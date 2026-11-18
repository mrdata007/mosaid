// Vite: static build. Asset paths are absolute ('/'): deep links like /a/ventes/devis/S1 must load
// /assets/... (relative paths broke them). Capacitor serves the app from its own origin root, so '/' works there too.
// Dev: /v1 goes to the local API, so the browser talks to one origin (plan W-D3).
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Same headers Caddy will send in production (plan W-D3); the e2e tests run under them.
export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

const API_PROXY = { '/v1': { target: 'http://127.0.0.1:8080', changeOrigin: false } };

// --mode replica: stubs shown (VITE_REPLICA=1) for the replica gates; never the pilot build.
export default defineConfig(({ mode }) => ({
  base: '/',
  define: mode === 'replica' ? { 'import.meta.env.VITE_REPLICA': JSON.stringify('1') } : {},
  plugins: [react()],
  server: { proxy: API_PROXY },
  // preview proxies too: npm run e2e:api runs the real API behind it (plain e2e answers /v1 itself).
  preview: { port: 4173, strictPort: true, headers: SECURITY_HEADERS, proxy: API_PROXY },
  // assetsInlineLimit 0: fonts and images stay files, so the CSP needs no data: font source.
  build: { outDir: 'dist', sourcemap: false, emptyOutDir: true, assetsInlineLimit: 0 },
}));
