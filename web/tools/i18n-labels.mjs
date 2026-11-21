// Vite plugin: the app (and views) labels of the first load (bundle budget, W10b-8). An app's catalogue (src/i18n/fr/<ns>.json)
// loads with its screens (src/i18n/ns/<ns>.ts, imported first by the app's screens.ts), but the home grid, the
// navbar menus and the breadcrumbs need the app name, menu and action titles at once. This plugin serves
// `virtual:i18n-labels`: for every lazy namespace, only the keys written in the registry (src/apps/registry.ts,
// src/apps/*/app.ts) plus EXTRA_KEYS, picked from the catalogue at build time (no copy of the text to keep in sync).
//   'ventes:menu.devis'   -> menu.devis (and its plural forms menu.devis_one, ...)
//   `marches:menu.${id}`  -> the whole menu subtree
// src/i18n/labels.test.ts checks every registry label is in it.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const VIRTUAL_ID = 'virtual:i18n-labels';
export const VIRTUAL_AR_ID = 'virtual:i18n-labels-ar';
const RESOLVED = '\0' + VIRTUAL_ID;
const RESOLVED_AR = '\0' + VIRTUAL_AR_ID;

/** Keys of lazy namespaces read by first-load code outside the registry: the activity systray (shell/ActivityMenu.tsx). */
export const EXTRA_KEYS = ['views:chatter.systray', 'views:chatter.recordTypes'];

/** Lazy namespaces: the ones with a loader in src/i18n/ns/. */
export function lazyNamespaces(srcDir) {
  const dir = join(srcDir, 'i18n', 'ns');
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.ts') && !f.includes('.test.'))
        .map((f) => f.slice(0, -3))
        .sort()
    : [];
}

/** The registry sources: their label literals are the first-load keys. */
export function registryFiles(srcDir) {
  const apps = join(srcDir, 'apps');
  const out = [join(apps, 'registry.ts')];
  for (const d of readdirSync(apps, { withFileTypes: true })) if (d.isDirectory() && existsSync(join(apps, d.name, 'app.ts'))) out.push(join(apps, d.name, 'app.ts'));
  return out;
}

/** "ns:path" keys in a source text; a template `ns:a.b${x}` gives its fixed part "ns:a". */
export function keysIn(code, namespaces) {
  const out = new Set();
  const re = /['"`]([a-z]+):([A-Za-z0-9_.]*)(\$\{)?/g;
  for (const m of code.matchAll(re)) {
    if (!namespaces.includes(m[1])) continue;
    let path = m[2];
    if (m[3]) path = path.includes('.') ? path.slice(0, path.lastIndexOf('.')) : '';
    path = path.replace(/\.$/, '');
    if (!path) throw new Error(`i18n-labels: "${m[0]}" would put the whole ${m[1]} catalogue in the first load; write a fixed prefix`);
    out.add(`${m[1]}:${path}`);
  }
  return out;
}

/** Copies `path` (a leaf with its plural forms, or a subtree) of `src` into `dst`. Missing paths are skipped. */
export function pick(src, path, dst) {
  const parts = path.split('.');
  const last = parts.pop();
  let s = src;
  let d = dst;
  for (const p of parts) {
    if (!s || typeof s !== 'object' || !(p in s)) return;
    s = s[p];
    d = d[p] ??= {};
  }
  if (!s || typeof s !== 'object') return;
  for (const k of Object.keys(s)) if (k === last || k.startsWith(`${last}_`)) d[k] = s[k];
}

/** { ns: { picked keys } } for every lazy namespace in the given language ('fr' or 'ar'). */
export function buildLabels(srcDir, lng = 'fr') {
  const namespaces = lazyNamespaces(srcDir);
  const keys = new Set(EXTRA_KEYS);
  for (const f of registryFiles(srcDir)) for (const k of keysIn(readFileSync(f, 'utf8'), namespaces)) keys.add(k);
  const labels = Object.fromEntries(namespaces.map((ns) => [ns, {}]));
  const catalogues = new Map();
  for (const key of [...keys].sort()) {
    const i = key.indexOf(':');
    const ns = key.slice(0, i);
    if (!namespaces.includes(ns)) continue;
    if (!catalogues.has(ns)) {
      const file = join(srcDir, 'i18n', lng, `${ns}.json`);
      catalogues.set(ns, existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
    }
    pick(catalogues.get(ns), key.slice(i + 1), labels[ns]);
  }
  return labels;
}

export function i18nLabels(srcDir) {
  return {
    name: 'i18n-labels',
    resolveId(id) {
      if (id === VIRTUAL_ID) return RESOLVED;
      if (id === VIRTUAL_AR_ID) return RESOLVED_AR;
      return null;
    },
    load(id) {
      if (id !== RESOLVED && id !== RESOLVED_AR) return null;
      const lng = id === RESOLVED_AR ? 'ar' : 'fr';
      for (const f of registryFiles(srcDir)) this.addWatchFile(f);
      for (const ns of lazyNamespaces(srcDir)) {
        const file = join(srcDir, 'i18n', lng, `${ns}.json`);
        if (existsSync(file)) this.addWatchFile(file);
      }
      return `export default ${JSON.stringify(buildLabels(srcDir, lng))};`;
    },
  };
}
