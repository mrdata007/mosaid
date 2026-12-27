// Vite: static build. Asset paths are absolute ('/'): deep links like /a/ventes/devis/S1 must load
// /assets/... (relative paths broke them). Capacitor serves the app from its own origin root, so '/' works there too.
// Dev and preview use the same API paths as the application host.
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { ALL_OPS } from '../contract/src/index.js';
import { i18nLabels } from './tools/i18n-labels.mjs';
import { offlineWorker } from './tools/offline-worker.mjs';
import { zodNoJsonSchema } from './tools/zod-no-json-schema.mjs';

// The voice phrase list lives in contract/ (shared with the pack tool); Vite only serves files inside web/
// unless told otherwise. Allow that one folder, nothing else of the repo.
export const SPEECH_FS_ALLOW = [
  searchForWorkspaceRoot(process.cwd()),
  fileURLToPath(new URL('../contract/src/speech', import.meta.url)),
];

// Same headers Caddy will send in production (plan W-D3); the e2e tests run under them.
// Camera + microphone for the app itself only (barcode scanner, face login, voice chat); clipboard-write and
// web-share for the Partager buttons; everything else the app never uses is denied. Same text in deploy/caddy/Caddyfile.
export const PERMISSIONS_POLICY =
  'camera=(self), microphone=(self), clipboard-write=(self), web-share=(self), fullscreen=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=(), midi=(), display-capture=(), accelerometer=(), gyroscope=(), magnetometer=(), idle-detection=(), screen-wake-lock=(), publickey-credentials-get=(), interest-cohort=()';

export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': PERMISSIONS_POLICY,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

// The shell's smoke metadata needs only the number, not the schemas at runtime.
export const CONTRACT_DEFINES = { __MOSAID_OP_COUNT__: JSON.stringify(ALL_OPS.length) };

// The first-load app labels (tools/i18n-labels.mjs); the full app catalogues load with the app's screens.
export const I18N_LABELS = i18nLabels(fileURLToPath(new URL('./src', import.meta.url)));

// The contract's modules only declare schemas (no side effect): the build may drop the ops a chunk does not use,
// so the first load holds only the shell's ops and each app's chunk its own (bundle budget, W10b-8).
const contractSideEffects = (id: string) => !/[\\/]contract[\\/]src[\\/]/.test(id);

// Keep zod-init in its own chunk so ESM evaluates z.config({ jitless: true }) before any static schema chunk.
const ZOD_INIT_CODE_SPLITTING = { groups: [{ name: 'zod-init', test: /[\\/]src[\\/]zod-init\.ts$/ }] };

// Preload the hashed Archivo variable font emitted into dist/assets/ so FR text paints without waiting for CSS.
function preloadArchivo(): Plugin {
  return {
    name: 'mosaid-preload-archivo',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        const font = Object.keys(ctx.bundle).find((k) => /(^|\/)archivo-latin-var-[^/]+\.woff2$/.test(k));
        if (!font) return html;
        return {
          html,
          tags: [
            {
              tag: 'link',
              attrs: { rel: 'preload', href: `/${font}`, as: 'font', type: 'font/woff2', crossorigin: '' },
              injectTo: 'head',
            },
          ],
        };
      },
    },
  };
}

// MOSAID_API_TARGET (playwright.reco-api.config.ts) or MOSAID_API_PROXY: another local API address (a worktree's own real-API e2e)
const apiTarget = process.env.MOSAID_API_TARGET ?? process.env.MOSAID_API_PROXY ?? 'http://127.0.0.1:8080';
// These five endpoints sit outside /v1. Match the exact paths in deploy/caddy/Caddyfile, including uploads with query parameters.
const procurementPaths = [
  '/tenders/ingest-pv-file',
  '/api/v1/pmmp/ingest-pv',
  '/api/v1/pmmp/priors',
  '/api/v1/tenders/auto-cost-cps',
  '/api/v1/tenders/optimize-bid',
];
const API_PROXY = {
  '/v1': { target: apiTarget, changeOrigin: false },
  ...Object.fromEntries(procurementPaths.map((path) => [`^${path}(?:[?]|$)`, { target: apiTarget, changeOrigin: false }])),
};

// --mode replica: stubs shown (VITE_REPLICA=1) for the replica gates; never the pilot build.
export default defineConfig(({ mode }) => ({
  base: '/',
  define: {
    ...CONTRACT_DEFINES,
    ...(mode === 'replica' ? { 'import.meta.env.VITE_REPLICA': JSON.stringify('1') } : {}),
  },
  plugins: [react(), zodNoJsonSchema(), I18N_LABELS, preloadArchivo(), offlineWorker(fileURLToPath(new URL('./src', import.meta.url)))],
  server: { proxy: API_PROXY, fs: { allow: SPEECH_FS_ALLOW } },
  // preview proxies too: npm run e2e:api runs the real API behind it (plain e2e answers /v1 itself).
  preview: { port: 4173, strictPort: true, headers: SECURITY_HEADERS, proxy: API_PROXY },
  // assetsInlineLimit 0: fonts and images stay files, so the CSP needs no data: font source.
  build: {
    outDir: 'dist',
    sourcemap: false,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      treeshake: { moduleSideEffects: contractSideEffects },
      output: { codeSplitting: ZOD_INIT_CODE_SPLITTING },
    },
  },
}));
