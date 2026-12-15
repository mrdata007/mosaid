// Bundle budget (plan W-D4b §5, W10b-8): the JavaScript of the FIRST LOAD (the entry script of
// dist/index.html and every chunk it imports statically, transitively) must stay <= 252 kB gzip.
// Apps and heavy views are lazy chunks (dynamic import), so they do not count. Runs after `vite build`
// (npm run build) and fails the build over budget. chunkSizeWarningLimit is never raised to hide it.
//
//   node tools/bundle-budget.mjs [distDir]     prints the chunk table, exit 1 over budget
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// raised 2026-12-15 by the lead for the shell navigation fixes
export const BUDGET_GZIP = 252 * 1024;

/** Static imports of an ES module chunk (import x from "./a.js", import "./a.js", export * from "./a.js"); not import("./a.js"). */
export function staticImports(code) {
  const out = new Set();
  const re = /(?:^|[;\s}])(?:import|export)\s*(?:[\w*{}\s,$]+?\s*from\s*)?["']([^"']+\.js)["']/g;
  for (const m of code.matchAll(re)) out.add(m[1]);
  return [...out];
}

/** Entry scripts of index.html (type=module src) and its modulepreload links. */
export function entryScripts(html) {
  const out = new Set();
  for (const m of html.matchAll(/<script[^>]*type="module"[^>]*src="([^"]+)"/g)) out.add(m[1]);
  for (const m of html.matchAll(/<link[^>]*rel="modulepreload"[^>]*href="([^"]+)"/g)) out.add(m[1]);
  return [...out];
}

const gz = (buf) => gzipSync(buf, { level: 9 }).length;

/** { first: [{file, raw, gzip}], lazy: [...], firstGzip } for a built dist directory. */
export function analyse(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const rel = (p) => p.replace(/^\.?\//, '');
  const seen = new Set();
  const queue = entryScripts(html).map(rel);
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    seen.add(f);
    const code = readFileSync(join(dist, f), 'utf8');
    for (const imp of staticImports(code)) queue.push(posix.normalize(posix.join(posix.dirname(f), imp)));
  }
  const all = existsSync(join(dist, 'assets'))
    ? readdirSync(join(dist, 'assets'))
        .filter((n) => n.endsWith('.js'))
        .map((n) => `assets/${n}`)
    : [];
  const row = (f) => {
    const b = readFileSync(join(dist, f));
    return { file: f, raw: b.length, gzip: gz(b) };
  };
  const first = [...seen].map(row);
  const lazy = all.filter((f) => !seen.has(f)).map(row);
  return { first, lazy, firstGzip: first.reduce((n, r) => n + r.gzip, 0) };
}

const kb = (n) => `${(n / 1024).toFixed(1)} kB`;

export function table({ first, lazy, firstGzip }) {
  const lines = ['| chunk | load | raw | gzip |', '|---|---|---|---|'];
  for (const r of first) lines.push(`| ${r.file} | first | ${kb(r.raw)} | ${kb(r.gzip)} |`);
  for (const r of [...lazy].sort((a, b) => b.gzip - a.gzip)) lines.push(`| ${r.file} | lazy | ${kb(r.raw)} | ${kb(r.gzip)} |`);
  lines.push(`| first load total | | | ${kb(firstGzip)} (budget ${kb(BUDGET_GZIP)}) |`);
  return lines.join('\n');
}

export function main(argv) {
  const here = dirname(fileURLToPath(import.meta.url));
  const dist = resolve(argv[0] ?? join(here, '..', 'dist'));
  const res = analyse(dist);
  console.log(table(res));
  if (res.firstGzip > BUDGET_GZIP) {
    console.error(`bundle budget: first load ${kb(res.firstGzip)} gzip is over ${kb(BUDGET_GZIP)}: make an app or a view lazy`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
