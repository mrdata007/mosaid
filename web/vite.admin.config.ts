// Vite: the admin dashboard (plan D4), a second small entry of web/ built to its own folder (dist-admin ->
// /srv/admin, served on ADMIN_DOMAIN only). `npm run build:admin` / `npm run dev:admin`.
// - entry admin.html, written out as dist-admin/index.html (the admin site's only page);
// - no public/ folder (the voice pack is the app's), only the favicon;
// - same security headers as the app (vite.config.ts) plus no-store and noindex (plan D2);
// - dev: /admin/v1 goes to the local admin program (MOSAID_ADMIN_API_TARGET, default 127.0.0.1:8081); every
//   other page path answers admin.html (the dashboard's own routes: /entreprises, /journal, ...).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { SECURITY_HEADERS } from './vite.config';

export const ADMIN_HEADERS = { ...SECURITY_HEADERS, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };

const ADMIN_PROXY = { '/admin/v1': { target: process.env.MOSAID_ADMIN_API_TARGET ?? 'http://127.0.0.1:8081', changeOrigin: false } };

const contractSideEffects = (id: string) => !/[\\/]contract[\\/]src[\\/]/.test(id);

/** admin.html is the only page: served for every page path in dev, written out as index.html, favicon copied. */
function adminPage(): Plugin {
  return {
    name: 'mosaid-admin-page',
    // after Vite's own HTML plugin has put admin.html in the bundle
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? '/';
        const accept = String(req.headers.accept ?? '');
        if (req.method === 'GET' && accept.includes('text/html') && !url.startsWith('/admin/v1') && !/\.[a-z0-9]+(\?|$)/i.test(url)) req.url = '/admin.html';
        next();
      });
    },
    generateBundle(_opts, bundle) {
      const page = bundle['admin.html'];
      if (page) page.fileName = 'index.html';
      for (const name of ['favicon.svg', 'favicon.ico', 'favicon-16.png', 'favicon-32.png', 'apple-touch-icon.png']) {
        this.emitFile({ type: 'asset', fileName: name, source: readFileSync(fileURLToPath(new URL(`./public/${name}`, import.meta.url))) });
      }
    },
  };
}

export default defineConfig({
  base: '/',
  publicDir: false,
  plugins: [react(), adminPage()],
  // dev: no CSP (the React refresh preamble is an inline script), as the app's dev server
  server: { port: 5174, strictPort: true, proxy: ADMIN_PROXY },
  preview: { port: 4174, strictPort: true, headers: ADMIN_HEADERS, proxy: ADMIN_PROXY },
  build: {
    outDir: 'dist-admin',
    sourcemap: false,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: fileURLToPath(new URL('./admin.html', import.meta.url)),
      treeshake: { moduleSideEffects: contractSideEffects },
      output: { codeSplitting: { groups: [{ name: 'zod-init', test: /[\\/]src[\\/]zod-init\.ts$/ }] } },
    },
  },
});
