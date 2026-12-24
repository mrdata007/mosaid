import { describe, expect, it } from 'vitest';
import { filesToKeep, workerSource } from './offline-worker.mjs';

const chunk = (id, more = {}) => ({ type: 'chunk', facadeModuleId: id, isEntry: false, isDynamicEntry: true, imports: [], ...more });

describe('the files kept on the phone', () => {
  const bundle = {
    'assets/index.js': chunk('/w/src/main.tsx', { isEntry: true, isDynamicEntry: false, imports: ['assets/shared.js'], viteMetadata: { importedCss: ['assets/index.css'], importedAssets: ['assets/logo.svg'] } }),
    'assets/shared.js': chunk(null, { isDynamicEntry: false }),
    'assets/site.js': chunk('/w/src/apps/chantiers/screens.ts', { viteMetadata: { importedCss: ['assets/site.css'] } }),
    'assets/sales.js': chunk('/w/src/apps/ventes/screens.ts'),
    'assets/font.woff2': { type: 'asset' },
    'assets/photo.png': { type: 'asset' },
  };
  it('takes the shell and the screens that work offline, with what they import; not the rest', () => {
    expect(filesToKeep(bundle, '/w/src')).toEqual(['assets/font.woff2', 'assets/index.css', 'assets/index.js', 'assets/logo.svg', 'assets/shared.js', 'assets/site.css', 'assets/site.js']);
  });
});

/** The worker run with stand-ins for the browser. */
function run({ online }) {
  const on = {};
  const kept = new Map([['/assets/a.js', 'kept a'], ['/', 'kept page']]);
  const key = (r) => (typeof r === 'string' ? r : new URL(r.url).pathname);
  let open = true;
  const cache = { match: async (r) => kept.get(key(r)), put: async (r, v) => void kept.set(key(r), v) };
  const caches = { match: async (r) => (open ? kept.get(key(r)) : undefined), has: async () => open, open: async () => ((open = true), cache), keys: async () => [], delete: async () => true };
  const fetch = async (r) => {
    if (!online()) throw new TypeError('offline');
    return { ok: true, status: 200, headers: new Map([['content-type', 'text/javascript']]), clone: () => `new ${key(r)}` };
  };
  const self = { addEventListener: (n, f) => (on[n] = f), location: { origin: 'https://m.test' }, clients: {}, skipWaiting: () => undefined };
  new Function('self', 'caches', 'fetch', workerSource(['assets/a.js'], 'assets/a.js', 'v1'))(self, caches, fetch);
  const ask = (path, o = {}) => {
    let answer;
    on.fetch({ request: { url: `https://m.test${path}`, method: 'GET', mode: 'cors', ...o }, respondWith: (p) => (answer = p) });
    return answer;
  };
  return { ask, kept, off: () => ((open = false), kept.clear()), opened: () => open };
}

describe('the worker', () => {
  it('opens the kept page when nothing answers, and never touches the server answers or another site', async () => {
    const w = run({ online: () => false });
    expect(await w.ask('/a/chantiers/terrain', { mode: 'navigate' })).toBe('kept page');
    expect(await w.ask('/assets/a.js')).toBe('kept a');
    for (const path of ['/v1/op/me.company', '/v1/web/session']) expect(w.ask(path)).toBeUndefined();
    for (const path of ['/admin/', '/v1/file', '/d/abc', '/oauth/x']) expect(w.ask(path, { mode: 'navigate' })).toBeUndefined();
    expect(w.ask('/a/x', { method: 'POST', mode: 'navigate' })).toBeUndefined();
  });
  it('keeps a file it fetched, but brings nothing back once it was switched off', async () => {
    const w = run({ online: () => true });
    await w.ask('/assets/b.js');
    expect(w.kept.get('/assets/b.js')).toBe('new /assets/b.js');
    w.off();
    await w.ask('/assets/b.js');
    expect(w.opened()).toBe(false);
    expect(w.kept.size).toBe(0);
  });
});
