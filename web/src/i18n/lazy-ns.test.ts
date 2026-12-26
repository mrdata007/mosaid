// Lazy catalogues (bundle budget, W10b-8; i18n/index.ts): a screen must never show a raw key because its
// catalogue was not loaded. Reads the sources (static and dynamic imports, namespace uses) and checks:
//  - every lazy chunk the first load opens (a view engine of App.tsx, an app's screens.ts, the Checker counter,
//    ...) adds, by its FIRST imports, each lazy catalogue it reads (its own and the ones of the modules it imports);
//  - the first load uses a lazy catalogue only through the registry labels (virtual:i18n-labels) or EXTRA_KEYS;
//  - the shared view engines (App.tsx) read no app catalogue but the guarded ones listed here;
//  - every registry label (app names, menus, action titles) is in the first-load labels.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLabels, EXTRA_KEYS, lazyNamespaces } from '../../tools/i18n-labels.mjs';
import { allLabelKeys, APPS } from '../apps/registry';
import { SCREEN_NAMESPACES } from './ar-files';

const SRC = resolve(import.meta.dirname, '..');
const LAZY = lazyNamespaces(SRC);
// what virtual:i18n-labels serves (the module's own object is merged into by the full catalogues test-setup loads)
const LABELS = buildLabels(SRC);
const ALL_NS = [...LAZY, 'common', 'auth', 'shell', 'views', 'plan'];
const rel = (f: string) => relative(SRC, f).replace(/\\/g, '/');

/**
 * First-load files allowed to read a lazy catalogue: the keys they read are in EXTRA_KEYS, or behind i18n.exists (states.tsx: a refusal keeps
 * the general sentence until the catalogue of the screens is loaded).
 */
const EAGER_USERS: Record<string, string[]> = { 'shell/ActivityMenu.tsx': ['views'], 'views/states/states.tsx': ['views'] };
/** Shared lazy views reading a lazy catalogue behind i18n.exists (a fallback when not loaded). */
// apps/documents/RecordDocuments.tsx (the chatter paperclip) loads documents and compta (money.tsx, via events.ts) with its first imports.
// STK-08.3: the chatter reads a purchase order's status words (achats) behind i18n.exists, as the quote's (ventes)
const VIEW_USERS: Record<string, string[]> = { 'views/chatter/Thread.tsx': ['ventes', 'achats'], 'apps/documents/RecordDocuments.tsx': ['documents'], 'apps/comptabilite/money.tsx': ['compta'] };

const code = new Map<string, string>();
function read(f: string): string {
  let s = code.get(f);
  if (s === undefined) {
    // comments out (they quote keys and namespaces); a "//" inside a string literal is rare enough here
    s = readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
    code.set(f, s);
  }
  return s;
}

function resolveImport(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) if (/\.tsx?$/.test(c) && existsSync(c)) return c;
  return null;
}

interface Imports {
  static: string[];
  dynamic: string[];
}
function importsOf(f: string): Imports {
  const s = read(f);
  const st: string[] = [];
  for (const m of s.matchAll(/^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/gm)) {
    const r = resolveImport(f, m[1]!);
    if (r) st.push(r);
  }
  const dyn: string[] = [];
  for (const m of s.matchAll(/(?<!typeof\s)\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    const r = resolveImport(f, m[1]!);
    if (r) dyn.push(r);
  }
  return { static: st, dynamic: dyn };
}

function closure(entries: string[], withDynamic: boolean, stop = new Set<string>()): Set<string> {
  const seen = new Set<string>();
  const queue = [...entries];
  while (queue.length) {
    const f = queue.shift()!;
    if (seen.has(f) || stop.has(f)) continue;
    seen.add(f);
    const imp = importsOf(f);
    queue.push(...imp.static, ...(withDynamic ? imp.dynamic : []));
  }
  return seen;
}

/** Namespaces a file reads: "ns:key" literals, { ns: 'x' }, useTranslation('x' | ['x', ...]), ns="x". */
function namespacesOf(f: string): Set<string> {
  const s = read(f);
  const names = ALL_NS.join('|');
  const out = new Set<string>();
  const add = (re: RegExp) => {
    for (const m of s.matchAll(re)) out.add(m[1]!);
  };
  add(new RegExp(`['"\`](${names}):`, 'g'));
  add(new RegExp(`\\bns:\\s*['"](${names})['"]`, 'g'));
  add(new RegExp(`\\bns=\\{?['"](${names})['"]`, 'g'));
  add(new RegExp(`(?:useTranslation|getFixedT)\\([^)]*?['"](${names})['"]`, 'g'));
  for (const m of s.matchAll(/useTranslation\(\s*\[([^\]]*)\]/g)) for (const n of m[1]!.matchAll(/['"]([a-z]+)['"]/g)) if (ALL_NS.includes(n[1]!)) out.add(n[1]!);
  return out;
}
const lazyUsed = (files: Iterable<string>) => {
  const used = new Map<string, string[]>();
  for (const f of files) for (const ns of namespacesOf(f)) if (LAZY.includes(ns)) used.set(ns, [...(used.get(ns) ?? []), rel(f)]);
  return used;
};

const MAIN = join(SRC, 'main.tsx');
const EAGER = closure([MAIN], false);
const isLabelSource = (f: string) => /^apps\/(registry|[^/]+\/app)\.ts$/.test(rel(f));
// These are independently lazy, including when linked from another lazy screen. Each registers its own catalogue.
const ISOLATED = ['onboarding/GuideHint.tsx', 'views/import/ImportRoute.tsx', 'apps/calculateur/connections.tsx'].map((f) => join(SRC, f));

const APP_TSX = join(SRC, 'App.tsx');
/** The screens entry of each app: the import() of its loadScreens. */
function screensEntries(): string[] {
  const out = new Set<string>();
  for (const f of EAGER) if (isLabelSource(f)) for (const d of importsOf(f).dynamic) out.add(d);
  return [...out].sort();
}
/** Every lazy chunk entry of the first load. */
function lazyEntries(): string[] {
  const out = new Set<string>();
  for (const f of EAGER) for (const d of importsOf(f).dynamic) if (!EAGER.has(d)) out.add(d);
  return [...out].sort();
}

describe('lazy app catalogues', () => {
  it('finds the lazy namespaces and every app screens entry', () => {
    expect(LAZY).toContain('ventes');
    const entryCount = APPS.reduce((n, app) => n + Number(Boolean(app.loadScreens)) + Object.keys(app.screenLoaders ?? {}).length, 0);
    expect(screensEntries()).toHaveLength(entryCount);
  });

  it.each([...new Set([...lazyEntries(), ...ISOLATED])].map((f) => [rel(f), f]))('%s adds, first, every lazy catalogue it reads', (_name, entry) => {
    const files = closure([entry], true, new Set([...EAGER, ...ISOLATED.filter((f) => f !== entry)]));
    const used = lazyUsed(files);
    for (const [ns, by] of used) if (by.every((f) => VIEW_USERS[f]?.includes(ns))) used.delete(ns);
    const imp = importsOf(entry).static;
    const nsDir = join(SRC, 'i18n', 'ns');
    const firstOthers = imp.findIndex((f) => dirname(f) !== nsDir);
    const added = imp.slice(0, firstOthers < 0 ? imp.length : firstOthers).filter((f) => dirname(f) === nsDir);
    const addedNs = added.map((f) => rel(f).replace(/^i18n\/ns\/|\.ts$/g, ''));
    const missing = [...used].filter(([ns]) => !addedNs.includes(ns)).map(([ns, by]) => `${ns} (read by ${by.slice(0, 3).join(', ')})`);
    expect(missing, `add import '../../i18n/ns/<ns>' at the top of ${rel(entry)}`).toEqual([]);
    // a loader after another import would run after modules that may read it at load time
    expect(imp.filter((f) => dirname(f) === nsDir).length, `${rel(entry)}: the i18n/ns imports come first`).toBe(added.length);
  });

  it('the first load reads lazy catalogues only through the registry labels', () => {
    const used = lazyUsed([...EAGER].filter((f) => !isLabelSource(f)));
    const bad: string[] = [];
    for (const [ns, by] of used) for (const f of by) if (!EAGER_USERS[f]?.includes(ns)) bad.push(`${f} reads ${ns}`);
    expect(bad).toEqual([]);
    for (const nss of Object.values(EAGER_USERS)) for (const ns of nss) expect(EXTRA_KEYS.some((k) => k.startsWith(`${ns}:`)), `EXTRA_KEYS for ${ns}`).toBe(true);
  });

  it('the shared view engines read no app catalogue (but the guarded ones)', () => {
    const files = closure(importsOf(APP_TSX).dynamic, true, new Set([...EAGER, ...ISOLATED]));
    const bad: string[] = [];
    for (const [ns, by] of lazyUsed(files)) if (ns !== 'views') for (const f of by) if (!VIEW_USERS[f]?.includes(ns)) bad.push(`${f} reads ${ns}`);
    expect(bad).toEqual([]);
  });

  it('every registry label (and EXTRA_KEYS) is in the first-load labels', () => {
    const missing = allLabelKeys(APPS).filter((k) => LAZY.includes(k.split(':')[0]!) && typeof labelAt(k) !== 'string');
    expect(missing).toEqual([]);
    for (const k of EXTRA_KEYS) expect(labelAt(k), k).toBeTruthy();
  });

  it('the first-load labels are a small part of the catalogues', () => {
    // e.g. the quote form's texts load with Ventes, not before
    expect(labelAt('ventes:devisForm')).toBeUndefined();
    expect(labelAt('views:list')).toBeUndefined();
    expect(typeof labelAt('ventes:app')).toBe('string');
  });
});

// Arabic first (index.ts withArabic): a chunk's catalogue asks for its Arabic words as it is evaluated, and only an
// import() wrapped in withArabic waits for them. A screen's entry is wrapped by screensOf (shell/app-screens.ts).
const addedBy = (entry: string) =>
  [...closure([entry], false, EAGER)]
    .filter((f) => dirname(f) === join(SRC, 'i18n', 'ns'))
    .map((f) => rel(f).replace(/^i18n\/ns\/|\.ts$/g, ''))
    .sort();

describe('Arabic words before the screen', () => {
  it('every import() of a chunk with a catalogue waits for its Arabic', () => {
    const bad: string[] = [];
    for (const f of closure([MAIN], true)) {
      if (isLabelSource(f)) continue;
      for (const m of read(f).matchAll(/(withArabic\()?(?<!typeof\s)\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const target = resolveImport(f, m[2]!);
        if (!m[1] && target && !EAGER.has(target) && addedBy(target).length) bad.push(`${rel(f)}: ${m[2]}`);
      }
    }
    expect(bad, 'write withArabic(import(...))').toEqual([]);
  });

  it('ar-files.ts lists what each app loads, to ask for it beside the chunk', () => {
    const expected: Record<string, string[]> = {};
    const add = (key: string, loader: () => unknown) => {
      const path = /["']\/src\/([^"']+)["']/.exec(String(loader))![1]!;
      expected[key] = addedBy(join(SRC, path));
    };
    for (const app of APPS) {
      if (app.loadScreens) add(app.id, app.loadScreens);
      for (const [action, loader] of Object.entries(app.screenLoaders ?? {})) add(`${app.id}/${action}`, loader!);
    }
    expect(SCREEN_NAMESPACES).toEqual(expected);
  });
});

/** A node of the first-load labels ("ns:a.b"). */
function labelAt(key: string): unknown {
  const [ns, path] = key.split(':') as [string, string];
  return path.split('.').reduce<unknown>((n, p) => (n && typeof n === 'object' ? (n as Record<string, unknown>)[p] : undefined), LABELS[ns]);
}
