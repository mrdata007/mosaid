// Vite: W5-7 standalone Customer Portal entry (dist-portal -> /srv/portal, served on portail.mosaid.ma ONLY).
// Completely separated from the internal Mosaid web app: ZERO internal routes, ops, or namespaces ship here.
// `npm run build:portal` / `npm run dev:portal`.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { SECURITY_HEADERS } from './vite.config';

export const PORTAL_HEADERS = {
  ...SECURITY_HEADERS,
  'Cache-Control': 'no-store',
  'X-Robots-Tag': 'noindex, nofollow',
  'Referrer-Policy': 'no-referrer',
};

const PORTAL_PROXY = {
  '/v1/portal': {
    target: process.env.MOSAID_PORTAL_API_TARGET ?? 'http://127.0.0.1:8080',
    changeOrigin: false,
  },
};

function portalPage(): Plugin {
  return {
    name: 'mosaid-portal-page',
    enforce: 'post',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const url = req.url ?? '/';
        const accept = String(req.headers.accept ?? '');
        if (
          req.method === 'GET' &&
          accept.includes('text/html') &&
          !url.startsWith('/v1/portal') &&
          !/\.[a-z0-9]+(\?|$)/i.test(url)
        ) {
          req.url = '/portal.html';
        }
        next();
      });
    },
    generateBundle(_opts, bundle) {
      const page = bundle['portal.html'];
      if (page) page.fileName = 'index.html';
      // publicDir is off (the app's voice pack must not ship): copy only the icon files by name.
      const publicFile = (name: string) => readFileSync(fileURLToPath(new URL(`./public/${name}`, import.meta.url)));
      for (const name of ['favicon.svg', 'favicon.ico', 'favicon-16.png', 'favicon-32.png', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png']) {
        this.emitFile({ type: 'asset', fileName: name, source: publicFile(name) });
      }
      this.emitFile({ type: 'asset', fileName: 'manifest.webmanifest', source: readFileSync(fileURLToPath(new URL('./portal-public/manifest.webmanifest', import.meta.url))) });
    },
  };
}

export default defineConfig({
  base: '/',
  publicDir: false,
  plugins: [react(), portalPage()],
  server: { port: 5175, strictPort: true, proxy: PORTAL_PROXY },
  preview: { port: 4175, strictPort: true, headers: PORTAL_HEADERS, proxy: PORTAL_PROXY },
  build: {
    outDir: 'dist-portal',
    sourcemap: false,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    rolldownOptions: {
      input: fileURLToPath(new URL('./portal.html', import.meta.url)),
    },
  },
});
