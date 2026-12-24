// Writes dist/sw.js, the app's service worker (docs/offline.md): it opens the app with no connection.
//   - at install: the page and the files of the shell and of the screens that work offline (PARTS), one cache per build;
//   - opening an address: the server first (a new version is never missed), the kept page when it does not answer;
//   - /assets/*: the cache first (their names change with their content), then the server, then kept;
//   - never /v1/* nor any other answer of the server: the data has its own rules (src/offline/policy.ts).
// Registered by src/offline/worker.ts only where the feature is on; there is none in dev.
import { createHash } from 'node:crypto';

/** The lazy modules kept from the start (path under src/); every other file is kept once it was used. */
const PARTS = [
  /^offline\//,
  /^shell\//,
  /^onboarding\/Guide/,
  /^apps\/verification\/CheckerCounter/,
  /^auth\//,
  /^terms\//,
  /^views\//,
  /^apps\/(accueil|chantiers|pointage|inventaire)\//,
  /^i18n\/(fr|ar)\/(common|auth|shell|plan|views|accueil|chantiers|pointage|inventaire|onboarding|offline|verification)\.json$/,
  /^i18n\/ns\//,
];
/** Loaded by a tap that needs a connection anyway. */
const NOT = /zxing|chart|\/print|pdf/i;

/** The names of the files to keep: the entry and the chosen lazy chunks, with everything they import, their CSS, images and fonts. */
export function filesToKeep(bundle, srcDir) {
  const keep = new Set();
  const add = (name) => {
    const chunk = bundle[name];
    if (!chunk || keep.has(name)) return;
    keep.add(name);
    if (chunk.type !== 'chunk') return;
    for (const css of chunk.viteMetadata?.importedCss ?? []) keep.add(css);
    for (const image of chunk.viteMetadata?.importedAssets ?? []) keep.add(image);
    for (const i of chunk.imports) add(i);
  };
  for (const [name, chunk] of Object.entries(bundle)) {
    if (chunk.type === 'chunk') {
      const id = (chunk.facadeModuleId ?? '').replaceAll('\\', '/').split('?')[0];
      const under = id.startsWith(`${srcDir}/`) ? id.slice(srcDir.length + 1) : null;
      if (chunk.isEntry || (chunk.isDynamicEntry && (id.includes('i18n-labels') || (under !== null && !NOT.test(under) && PARTS.some((p) => p.test(under)))))) add(name);
    } else if (/\.woff2$/.test(name)) keep.add(name);
  }
  return [...keep].filter((n) => n.startsWith('assets/')).sort();
}

export function workerSource(files, entry, version) {
  return `// Made by web/tools/offline-worker.mjs. No server answer is ever kept here.
const CACHE = 'mosaid-app-${version}';
const FILES = ${JSON.stringify(files.map((f) => `/${f}`))};
const ENTRY = ${JSON.stringify(`/${entry}`)};
const PAGE = '/';
const WAIT_MS = 4000;
// the names change with the content: a "Vary" of the server must not hide a kept file (module scripts send an Origin)
const ANY = { ignoreVary: true };

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const page = await fetch(PAGE, { cache: 'reload', credentials: 'same-origin' });
    // a deployment in progress: the page of another version. The browser tries again later.
    if (!page.ok || !(await page.clone().text()).includes(ENTRY)) throw new Error('page');
    const cache = await caches.open(CACHE);
    for (let i = 0; i < FILES.length; i += 6) {
      await Promise.all(FILES.slice(i, i + 6).map(async (f) => {
        const had = await caches.match(f, ANY);
        const got = had ?? (await fetch(f));
        if (!got.ok) throw new Error(f);
        await cache.put(f, got);
      }));
    }
    await cache.put(PAGE, page);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // this version and the one before: a page still open on the old one finds its files
    const old = (await caches.keys()).filter((n) => n.startsWith('mosaid-app-') && n !== CACHE);
    for (const n of old.slice(0, -1)) await caches.delete(n);
    await self.clients.claim();
  })());
});

// once switched off (src/offline/worker.ts) the files are gone: a page still open must not bring them back
const mine = async () => ((await caches.has(CACHE)) ? caches.open(CACHE) : null);

async function open(request) {
  const answer = fetch(request);
  answer.catch(() => undefined);
  const slow = new Promise((done) => setTimeout(done, WAIT_MS));
  const first = await Promise.race([answer.catch(() => undefined), slow]);
  // 502 to 504: the server is restarting, the kept page opens instead
  if (first && !(first.status >= 502 && first.status <= 504)) return first;
  return (await (await mine())?.match(PAGE, ANY)) ?? first ?? answer;
}

async function file(request) {
  const had = await caches.match(request, ANY);
  if (had) return had;
  const got = await fetch(request);
  // only real files: a missing one is answered with the page
  if (got.ok && !(got.headers.get('content-type') ?? '').includes('text/html')) await (await mine())?.put(request, got.clone());
  return got;
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/assets/')) e.respondWith(file(request));
  else if (request.mode === 'navigate' && !/^\\/(v1|api|d|healthz|admin|mcp|oauth)(\\/|$)/.test(url.pathname) && !/\\.[a-z0-9]+$/i.test(url.pathname)) e.respondWith(open(request));
});
`;
}

/** @returns {import('vite').Plugin} */
export function offlineWorker(srcDir) {
  return {
    name: 'mosaid-offline-worker',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find((c) => c.type === 'chunk' && c.isEntry);
      const files = filesToKeep(bundle, srcDir.replaceAll('\\', '/').replace(/\/$/, ''));
      const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: workerSource(files, entry.fileName, version) });
    },
  };
}
