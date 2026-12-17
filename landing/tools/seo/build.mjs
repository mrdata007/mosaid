// Writes the topic pages, home Finance sections, sitemap and feed. The HTML it writes is committed:
// the server still copies landing/ as it is (no build step in deploy/web.Dockerfile).
//   node landing/tools/seo/build.mjs          (rewrite changed files)
//   node landing/tools/seo/build.mjs --check  (exit 1 if any generated output is stale)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { plain, renderPage, urlOf } from './template.mjs';
import fr from './pages/fr.mjs';
import ar from './pages/ar.mjs';
import en from './pages/en.mjs';
import financeFr from './pages/finance-fr.mjs';
import financeAr from './pages/finance-ar.mjs';
import { renderFinance } from './finance.mjs';
import { STATIC_PAGES } from './pages/static.mjs';
import articles from './articles/pages.mjs';
import outils from './outils/pages.mjs';
import modeles from './modeles/pages.mjs';
import guides from './guides/pages.mjs';
import secteurs from './secteurs/pages.mjs';
import comparatifs from './comparatifs/pages.mjs';
import maroc from './maroc/pages.mjs';
import actualites from './actualites/pages.mjs';
import { withProductLinks } from './product-links.mjs';

const root = resolve(import.meta.dirname, '../..');
const lf = (s) => s.replace(/\r\n/g, '\n');
const read = (f) => lf(readFileSync(join(root, f), 'utf8'));
// Same stamp as tools/version-assets.mjs.
const stamp = (f) => createHash('sha256').update(read(f)).digest('hex').slice(0, 8);

const finance = [financeFr, financeAr].map((page) => ({
  ...page,
  hero: renderFinance(page.lang, true),
  extraCss: ['finance.css'],
  extraJs: ['finance.js'],
}));
// Every article and guide also links to its matching "logiciel" page (tools/seo/product-links.mjs).
export const PAGES = withProductLinks([...fr, ...ar, ...en, ...finance, ...articles, ...outils, ...modeles, ...guides, ...secteurs, ...comparatifs, ...maroc, ...actualites]);

// Only this section of the two hand-written home pages belongs to the generator.
function homeWithFinance(file, lang) {
  const html = read(file);
  const start = '<!-- finance:start -->';
  const end = '<!-- finance:end -->';
  const first = html.indexOf(start);
  const last = html.indexOf(end);
  if (first < 0 || last < first || first !== html.lastIndexOf(start) || last !== html.lastIndexOf(end)) {
    throw new Error(`${file}: expected one ordered pair of finance:start / finance:end markers`);
  }
  return [file, `${html.slice(0, first + start.length)}\n${renderFinance(lang, false)}\n${html.slice(last)}`];
}

function sitemap() {
  // noSitemap: a page whose address has no content of its own (actualites/article.html needs ?slug=).
  const all = [...STATIC_PAGES, ...PAGES.filter((p) => !p.noSitemap)];
  const entry = (p) => {
    const alternates = p.alternates ? Object.entries({ ...p.alternates, [p.lang]: p.file }).sort() : [];
    const links = alternates
      .concat(alternates.length ? [['x-default', p.alternates.fr ?? p.file]] : [])
      .map(([l, f]) => `\n    <xhtml:link rel="alternate" hreflang="${l}" href="${urlOf(f)}"/>`)
      .join('');
    return `  <url>\n    <loc>${urlOf(p.file)}</loc>\n    <lastmod>${p.modified ?? p.updated}</lastmod>${links}\n  </url>`;
  };
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${all.map(entry).join('\n')}\n</urlset>\n`;
}

const FEED_HASHTAGS = {
  outils: '#OutilsGratuits #PMEMaroc #Maroc #Mosaid',
  modeles: '#ModelesExcel #PMEMaroc #GestionPME #Mosaid',
  guides: '#GuidesMaroc #FiscaliteMaroc #PMEMaroc #Mosaid',
  secteurs: '#ERPMaroc #PMEMaroc #GestionEntreprise #Mosaid',
  comparatifs: '#ERPMaroc #TransformationDigitale #PMEMaroc #Mosaid',
  maroc: '#Maroc #PMEMaroc #ERPMaroc #Mosaid',
  articles: '#GestionPME #Maroc #ERPMaroc #Mosaid',
};

function feedJson() {
  const items = PAGES
    .filter((p) => p.lang === 'fr' && p.file.includes('/') && !p.file.endsWith('/index.html') && !p.noSitemap)
    .map((p) => {
      const section = p.file.split('/')[0];
      const url = urlOf(p.file);
      const title = plain(p.h1);
      const summary = plain(p.description);
      const lead = plain(p.lead);
      const tags = FEED_HASHTAGS[section] ?? '#PMEMaroc #Maroc #Mosaid';
      return {
        id: url,
        url,
        title,
        summary,
        date_published: p.updated,
        tags: [section],
        _mosaid: {
          section,
          linkedin_text: `${title}\n\n${lead}\n\nÀ découvrir sur mosaid.ma :\n${url}\n\n${tags}`,
        },
      };
    })
    .sort((a, b) => b.date_published.localeCompare(a.date_published) || a.url.localeCompare(b.url));
  return JSON.stringify(
    {
      version: 'https://jsonfeed.org/version/1.1',
      title: 'Mosaid — Ressources, outils et guides PME au Maroc',
      home_page_url: 'https://mosaid.ma/',
      feed_url: 'https://mosaid.ma/feed.json',
      language: 'fr',
      items,
    },
    null,
    2,
  ) + '\n';
}

const dialogOf = (file) => {
  const found = /<dialog class="demo" id="demo"[\s\S]*?<\/dialog>/.exec(read(file));
  if (!found) throw new Error(`${file}: request dialog not found`);
  // The dialog uses the close icon, which the topic pages define too.
  return found[0];
};
const dialogs = { fr: dialogOf('index.html'), ar: dialogOf('ar.html') };
const outputs = [
  homeWithFinance('index.html', 'fr'),
  homeWithFinance('ar.html', 'ar'),
  ...PAGES.map((p) => [p.file, renderPage(p, PAGES, stamp, dialogs)]),
  ['sitemap.xml', sitemap()],
  ['feed.json', feedJson()],
];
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
console.log(check ? 'generated pages, home sections, sitemap and feed are up to date' : `done (${stale} file(s) changed)`);
