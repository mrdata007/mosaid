// Vite: static build. Asset paths are absolute ('/'): deep links like /a/ventes/devis/S1 must load
// /assets/... (relative paths broke them). Capacitor serves the app from its own origin root, so '/' works there too.
// Dev: /v1 goes to the local API, so the browser talks to one origin (plan W-D3).
import { fileURLToPath } from 'node:url';
import { defineConfig, parseAst, searchForWorkspaceRoot } from 'vite';
import react from '@vitejs/plugin-react';
import { ALL_OPS } from '../contract/src/index.js';
import { i18nLabels } from './tools/i18n-labels.mjs';

// The voice phrase list lives in contract/ (shared with the pack tool); Vite only serves files inside web/
// unless told otherwise. Allow that one folder, nothing else of the repo.
export const SPEECH_FS_ALLOW = [
  searchForWorkspaceRoot(process.cwd()),
  fileURLToPath(new URL('../contract/src/speech', import.meta.url)),
];

// Same headers Caddy will send in production (plan W-D3); the e2e tests run under them.
export const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

// The shell's smoke metadata needs only the number, not the schemas at runtime.
export const CONTRACT_DEFINES = { __MOSAID_OP_COUNT__: JSON.stringify(ALL_OPS.length) };

// The first-load app labels (tools/i18n-labels.mjs); the full app catalogues load with the app's screens.
export const I18N_LABELS = i18nLabels(fileURLToPath(new URL('./src', import.meta.url)));

// The contract's modules only declare schemas (no side effect): the build may drop the ops a chunk does not use,
// so the first load holds only the shell's ops and each app's chunk its own (bundle budget, W10b-8).
const contractSideEffects = (id: string) => !/[\\/]contract[\\/]src[\\/]/.test(id);
const pureContractOps = {
  name: 'pure-contract-ops',
  apply: 'build' as const,
  transform(code: string, id: string) {
    if (!/[\\/]contract[\\/]src[\\/]/.test(id)) return null;
    let next = code;
    if (/[\\/]contract[\\/]src[\\/]index\.ts$/.test(id)) {
      next = next.replace(/export const ALL_OPS[\s\S]*?\);/, 'export const ALL_OPS = [];');
    }
    const ast = parseAst(next);
    const spans: Array<{ start: number; end: number }> = [];
    for (const stmt of ast.body) {
      const vd = stmt.type === 'VariableDeclaration' ? stmt : stmt.type === 'ExportNamedDeclaration' && stmt.declaration?.type === 'VariableDeclaration' ? stmt.declaration : null;
      if (!vd) continue;
      for (const decl of vd.declarations) {
        if (decl.init && (decl.init.type === 'CallExpression' || decl.init.type === 'ArrayExpression')) {
          spans.push({ start: decl.init.start, end: decl.init.end });
        }
      }
    }
    if (spans.length === 0) return next === code ? null : { code: next, map: null };
    spans.sort((a, b) => b.start - a.start);
    for (const { start, end } of spans) {
      next = `${next.slice(0, start)}/*#__PURE__*/ (() => (${next.slice(start, end)}))()${next.slice(end)}`;
    }
    return { code: next, map: null };
  },
};

// MOSAID_API_TARGET (playwright.reco-api.config.ts) or MOSAID_API_PROXY: another local API address (a worktree's own real-API e2e)
const API_PROXY = { '/v1': { target: process.env.MOSAID_API_TARGET ?? process.env.MOSAID_API_PROXY ?? 'http://127.0.0.1:8080', changeOrigin: false } };

const ENTRY_RE =
  /[\\/]web[\\/]src[\\/](main\.tsx|auth[\\/](SessionGateCore|pages|AuthCard|PinField|session|session-boot|web-api|messages)\.(ts|tsx)|api[\\/](client|client-context|errors|transport)\.ts|i18n[\\/](index|direction)\.ts|i18n[\\/]fr[\\/](auth|common)\.json|views[\\/](states[\\/].+|icons-shell\.tsx|replica\.ts)|styles[\\/](tokens|brand-map|base)\.css|styles[\\/]appearance\.ts|mosaid[\\/].+|lib[\\/]prefs\.ts)$/;
const SIGNED_IN_RE =
  /[\\/]node_modules[\\/](react-router|@tanstack[\\/]react-query|zod)|[\\/]web[\\/]src[\\/](App|router|preload-route|auth[\\/]warm-signed-in|i18n[\\/]shell|api[\\/](query|app-query))\.(ts|tsx)$|[\\/]web[\\/]src[\\/](shell|plan)[\\/](?!(GlobalSearch\.tsx|global-search\.ts|ActivityRecords\.tsx)$).+|[\\/]web[\\/]src[\\/](views[\\/](ControlPanel|Dropdown|Pager|ViewSwitcher|Dialog|icons)\.(ts|tsx)|views[\\/](list|search)[\\/](?!ExportDialog\.tsx$).+|views[\\/]import[\\/]access\.ts|apps[\\/](registry|permissions|links|record-links)\.(ts|tsx)|i18n[\\/](Money|format)\.(ts|tsx)|i18n[\\/]fr[\\/](shell|plan)\.json|styles[\\/]fonts\.css)$/;

function manualChunks(id: string): string | undefined {
  const norm = id.replace(/\?.*$/, '');
  if (/[\\/]node_modules[\\/](react|react-dom|scheduler|i18next|react-i18next)[\\/]/.test(norm)) {
    return 'entry';
  }
  if (ENTRY_RE.test(norm)) {
    return 'entry';
  }
  if (SIGNED_IN_RE.test(norm)) {
    return 'signed-in';
  }
  return undefined;
}

// --mode replica: stubs shown (VITE_REPLICA=1) for the replica gates; never the pilot build.
export default defineConfig(({ mode }) => ({
  base: '/',
  define: {
    ...CONTRACT_DEFINES,
    ...(mode === 'replica' ? { 'import.meta.env.VITE_REPLICA': JSON.stringify('1') } : {}),
  },
  plugins: [react(), I18N_LABELS, pureContractOps],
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
      output: { manualChunks },
    },
  },
}));
