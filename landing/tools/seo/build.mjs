// Writes the topic pages of the public site and sitemap.xml. The HTML it writes is committed:
// the server still copies landing/ as it is (no build step in deploy/web.Dockerfile).
//   node landing/tools/seo/build.mjs          (rewrites the pages and sitemap.xml)
//   node landing/tools/seo/build.mjs --check  (exit 1 if a page or the sitemap is not what the sources give)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { renderPage, urlOf } from './template.mjs';
import fr from './pages/fr.mjs';
import ar from './pages/ar.mjs';
import en from './pages/en.mjs';
import { STATIC_PAGES } from './pages/static.mjs';
import articles from './articles/pages.mjs';
import outils from './outils/pages.mjs';
import modeles from './modeles/pages.mjs';
import guides from './guides/pages.mjs';
import secteurs from './secteurs/pages.mjs';
import comparatifs from './comparatifs/pages.mjs';
import maroc from './maroc/pages.mjs';

const root = resolve(import.meta.dirname, '../..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const read = (f) => lf(readFileSync(join(root, f), 'utf8'));
// Same stamp as tools/version-assets.mjs.
const stamp = (f) => createHash('sha256').update(read(f)).digest('hex').slice(0, 8);

export const PAGES = [...fr, ...ar, ...en, ...articles, ...outils, ...modeles, ...guides, ...secteurs, ...comparatifs, ...maroc];

function sitemap() {
  const all = [...STATIC_PAGES, ...PAGES];
  const entry = (p) => {
    const alternates = p.alternates ? Object.entries({ ...p.alternates, [p.lang]: p.file }).sort() : [];
    const links = alternates
      .concat(alternates.length ? [['x-default', p.alternates.fr ?? p.file]] : [])
      .map(([l, f]) => `\n    <xhtml:link rel="alternate" hreflang="${l}" href="${urlOf(f)}"/>`)
      .join('');
    return `  <url>\n    <loc>${urlOf(p.file)}</loc>\n    <lastmod>${p.updated}</lastmod>${links}\n  </url>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${all.map(entry).join('\n')}\n</urlset>\n`;
}

const dialogOf = (file) => {
  const found = /<dialog class="demo" id="demo"[\s\S]*?<\/dialog>/.exec(read(file));
  if (!found) throw new Error(`${file}: request dialog not found`);
  // The dialog uses the close icon, which the topic pages define too.
  return found[0];
};
const dialogs = { fr: dialogOf('index.html'), ar: dialogOf('ar.html') };
const outputs = [...PAGES.map((p) => [p.file, renderPage(p, PAGES, stamp, dialogs)]), ['sitemap.xml', sitemap()]];
const check = process.argv.includes('--check');
let stale = 0;
for (const [file, content] of outputs) {
  let current = null;
  try {
    current = read(file);
  } catch {
    /* new page */
  }
  if (current === content) continue;
  stale++;
  if (!check) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  console.log(`${check ? 'STALE' : 'wrote'} ${file}`);
}
if (check && stale) process.exit(1);
console.log(check ? 'topic pages and sitemap are up to date' : `done (${stale} file(s) changed)`);
