// Cache busting for the public site. HTML is served "no-cache" but CSS and JS are cached for a day
// (deploy/caddy/Caddyfile), so after a deploy a browser could pair new HTML with yesterday's CSS
// (seen on 2026-11-21: the Ask Said card showed as a bare list).
// This stamps every local .css / .js link in landing/*.html with ?v=<first 8 hex of its SHA-256>.
// Run after any change to styles.css, tarifs.css, main.js or form.js:
//   node landing/tools/version-assets.mjs          (rewrites the HTML files)
//   node landing/tools/version-assets.mjs --check  (exit 1 if a stamp is missing or stale)
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const check = process.argv.includes('--check');
const hash = (f) => createHash('sha256').update(readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n')).digest('hex').slice(0, 8);
const folder = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith('.html')).map((f) => `${dir}/${f}`) : []);
const pages = readdirSync(root).filter((f) => f.endsWith('.html')).concat(folder('bot'), folder('articles'), folder('outils'), folder('modeles'), folder('guides'), folder('secteurs'), folder('comparatifs'), folder('maroc'), folder('actualites'), folder('inscription'), folder('guide-2027'), folder('guide-2027/merci'), folder('pack-btp'), folder('pack-btp/merci'));
let stale = 0;
for (const page of pages) {
  const path = join(root, page);
  const prefix = page.includes('/') ? '../' : '';
  const html = readFileSync(path, 'utf8');
  const out = html.replace(/(href|src)="((?:\.\.\/)*)([a-z-]+\.(?:css|js))(?:\?v=[0-9a-f]+)?"/g, (m, attr, up, file) => {
    // guide-2027/ and pack-btp/ (and their merci/ folders): every local file is stamped from where the link points.
    if (page.startsWith('guide-2027/') || page.startsWith('pack-btp/')) {
      const rel = posix.normalize(posix.join(posix.dirname(page), up + file));
      if (rel.startsWith('..')) return m;
      let g;
      try { g = hash(rel); } catch { return m; }
      return `${attr}="${up}${file}?v=${g}"`;
    }
    // A file next to the page (inscription/signup.css, signup.js) is stamped from its own folder.
    const local = up === '' && page.startsWith('inscription/');
    if (up !== prefix && !local) return m;
    let v;
    try { v = hash(local ? `${page.split('/')[0]}/${file}` : file); } catch { return m; }
    return `${attr}="${up}${file}?v=${v}"`;
  });
  if (out !== html) {
    stale++;
    if (!check) writeFileSync(path, out);
    console.log(`${check ? 'STALE' : 'stamped'} ${page}`);
  }
}
if (check && stale) process.exit(1);
console.log(check ? (stale ? '' : 'all asset links up to date') : `done (${stale} page(s) changed)`);
