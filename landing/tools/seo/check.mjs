// Search-engine checks on the public site, on the files themselves (no browser: what a crawler reads without
// running JavaScript). Exit 1 on any failure.
//   node landing/tools/seo/check.mjs             (all checks)
//   node landing/tools/seo/check.mjs --report    (also writes docs/seo/keyword-coverage.csv)
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { count, tokens } from './match.mjs';
import { SKIP as SIGNUP_SKIP, optedIn } from './signup.mjs';
import { productOf } from './product-links.mjs';

const root = resolve(import.meta.dirname, '../..');
const docs = resolve(root, '../docs/seo');
const SITE = 'https://mosaid.ma';
const read = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const urlOf = (file) => `${SITE}/${file.replace(/(^|\/)index\.html$/, '$1')}`;
/** The file a local address leads to, seen from the page `from`. */
const fileOf = (ref, from) => {
  const path = posix.join(posix.dirname(from), ref);
  return path === '.' || path === './' ? 'index.html' : path.endsWith('/') ? `${path}index.html` : path;
};

const failures = [];
const fail = (page, msg) => failures.push(`${page}: ${msg}`);

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&nbsp;': ' ', '&#39;': "'" };
const decode = (s) => s.replace(/&(amp|lt|gt|quot|nbsp|#39);/g, (m) => ENTITIES[m]);
const textOf = (html) => decode(html.replace(/<(script|style|svg)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
const attrs = (tag) => Object.fromEntries([...tag.matchAll(/([a-z:-]+)="([^"]*)"/gi)].map((m) => [m[1].toLowerCase(), decode(m[2])]));
const tags = (html, name) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gi'))].map((m) => attrs(m[0]));

const folder = (dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)).filter((f) => f.endsWith('.html')).map((f) => `${dir}/${f}`) : []);
const files = readdirSync(root).filter((f) => f.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(f)).concat('bot/index.html', folder('articles'), folder('outils'), folder('modeles'), folder('guides'), folder('secteurs'), folder('comparatifs'), folder('maroc'), folder('actualites'));
const pages = new Map();
for (const file of files) {
  const html = read(join(root, file));
  const metas = tags(html, 'meta');
  const meta = (key) => metas.find((m) => m.name === key || m.property === key)?.content;
  const links = tags(html, 'link');
  const body = html.slice(html.indexOf('<body'));
  pages.set(file, {
    file, html, body, meta,
    noindex: /noindex/.test(meta('robots') ?? ''),
    lang: tags(html, 'html')[0]?.lang,
    title: decode(/<title>([\s\S]*?)<\/title>/.exec(html)?.[1] ?? ''),
    description: meta('description') ?? '',
    canonical: links.find((l) => l.rel === 'canonical')?.href,
    alternates: links.filter((l) => l.rel === 'alternate' && l.hreflang).map((l) => [l.hreflang, l.href]),
    ids: new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])),
    h1: [...body.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/g)].map((m) => textOf(m[1])),
    headings: [...body.matchAll(/<h[1-6]\b[^>]*>([\s\S]*?)<\/h[1-6]>/g)].map((m) => textOf(m[1])),
    alts: tags(body, 'img').map((i) => i.alt ?? ''),
    text: textOf(body),
  });
}

// bot/ is a short notice for the portal's operators: it is listed, but not a search landing page.
const SHORT = new Set(['bot/index.html']);
// actualites/: the texts come from the API (1459), so the files are short shells; article.html needs ?slug= and is neither in the
// sitemap nor linked from a static page.
const DYNAMIC = new Set(['actualites/article.html']);
const SHELL = (file) => file.startsWith('actualites/');
const indexable = [...pages.values()].filter((p) => !p.noindex);

const sitemap = read(join(root, 'sitemap.xml'));
const sitemapBlocks = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => {
  const loc = /<loc>([^<]+)<\/loc>/.exec(m[1])?.[1];
  const links = [...m[1].matchAll(/<xhtml:link\b[^>]*>/g)].map((t) => attrs(t[0])).filter((a) => a.rel === 'alternate' && a.hreflang && a.href).map((a) => [a.hreflang, a.href]);
  return { loc, links };
});
const listed = sitemapBlocks.map((b) => b.loc).filter(Boolean);
const listedSet = new Set(listed);
const sitemapByLoc = new Map(sitemapBlocks.map((b) => [b.loc, b.links]));

const seen = { title: new Map(), description: new Map() };
for (const p of indexable) {
  if (SHORT.has(p.file)) continue;
  for (const key of ['title', 'description']) {
    if (!p[key]) fail(p.file, `no ${key}`);
    else if (seen[key].has(p[key])) fail(p.file, `same ${key} as ${seen[key].get(p[key])}`);
    else seen[key].set(p[key], p.file);
  }
  if (p.title.length > 65) fail(p.file, `title ${p.title.length} characters (max 65)`);
  if (p.description.length < 70 || p.description.length > 165) fail(p.file, `description ${p.description.length} characters (70-165)`);
  if (!p.lang) fail(p.file, 'no html lang');
  if (p.h1.length !== 1) fail(p.file, `${p.h1.length} h1`);
  if (p.canonical !== urlOf(p.file)) fail(p.file, `canonical ${p.canonical} should be ${urlOf(p.file)}`);
  for (const key of ['og:title', 'og:description', 'og:url', 'og:image', 'og:image:alt', 'og:type', 'og:locale', 'twitter:card']) if (!p.meta(key)) fail(p.file, `no ${key}`);
  if (p.meta('og:url') !== p.canonical) fail(p.file, 'og:url differs from canonical');
  const image = p.meta('og:image');
  if (image && !(image.startsWith(`${SITE}/`) && existsSync(join(root, image.slice(SITE.length + 1))))) fail(p.file, `og:image not found: ${image}`);
  const words = p.text.split(' ').length;
  if (words < 300 && p.file !== 'demo.html' && p.file !== 'ar-demo.html' && !SHELL(p.file)) fail(p.file, `only ${words} words`);

  // Language alternates must be in the sitemap and returned reciprocally by every page they point to.
  if (p.alternates.length && !p.alternates.some(([l, h]) => l === p.lang && h === p.canonical)) {
    fail(p.file, `hreflang list is missing self-reference for ${p.lang}`);
  }
  for (const [lang, href] of p.alternates) {
    if (!listedSet.has(href)) fail(p.file, `hreflang ${lang} points to URL missing from sitemap: ${href}`);
    const target = [...pages.values()].find((q) => urlOf(q.file) === href);
    if (!target || target.noindex) fail(p.file, `hreflang ${lang} points to unknown or noindex page ${href}`);
    else if (lang !== 'x-default') {
      if (target.lang !== lang) fail(p.file, `hreflang ${lang} points to a page in ${target.lang}`);
      if (!target.alternates.some(([l, h]) => l === p.lang && h === p.canonical)) fail(p.file, `hreflang to ${target.file} is not returned`);
      for (const [otherLang, otherHref] of p.alternates) {
        if (!target.alternates.some(([l, h]) => l === otherLang && h === otherHref)) {
          fail(p.file, `hreflang group not reciprocal with ${target.file}: missing ${otherLang} -> ${otherHref}`);
        }
      }
    }
  }

  // Structured data: valid JSON, required fields, no forbidden types, and what it says is on the page.
  const squash = (s) => s.replace(/[\s\u00a0\u202f]+/g, '');
  const visible = squash(p.text);
  const graphTypes = new Set();
  for (const m of p.html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch (e) {
      fail(p.file, `structured data is not valid JSON: ${e.message}`);
      continue;
    }
    for (const node of data['@graph'] ?? [data]) {
      if (node['@type']) graphTypes.add(node['@type']);
      if (node['@type'] === 'AggregateRating' || node['@type'] === 'Review' || node.aggregateRating || node.review) {
        fail(p.file, 'structured data must not contain AggregateRating or Review');
      }
      if (node['@type'] === 'Organization') {
        if (!node.name || !node.url || !node.logo) fail(p.file, 'Organization missing name, url or logo');
        const logoUrl = typeof node.logo === 'string' ? node.logo : node.logo?.url;
        if (logoUrl && !(logoUrl.startsWith(`${SITE}/`) && existsSync(join(root, logoUrl.slice(SITE.length + 1))))) {
          fail(p.file, `Organization logo not found: ${logoUrl}`);
        }
      }
      if (node['@type'] === 'SoftwareApplication') {
        if (node.applicationCategory !== 'BusinessApplication' || node.operatingSystem !== 'Web') {
          fail(p.file, 'SoftwareApplication must have applicationCategory BusinessApplication and operatingSystem Web');
        }
      }
      for (const q of node['@type'] === 'FAQPage' ? node.mainEntity : []) {
        if (!visible.includes(squash(q.name))) fail(p.file, `FAQ question not on the page: ${q.name}`);
        if (!visible.includes(squash(q.acceptedAnswer.text))) fail(p.file, `FAQ answer differs from the page: ${q.name}`);
      }
      for (const t of node['@type'] === 'DefinedTermSet' ? node.hasDefinedTerm : []) {
        if (!visible.includes(squash(t.name))) fail(p.file, `defined term not on the page: ${t.name}`);
      }
    }
  }
  if (p.file.startsWith('articles/') && p.file !== 'articles/index.html' && p.file !== 'articles/ar.html') {
    if (!graphTypes.has('Article')) fail(p.file, 'article structured data missing Article');
    if (!graphTypes.has('BreadcrumbList')) fail(p.file, 'article structured data missing BreadcrumbList');
  }
  if (p.file === 'mosaid-finance.html' || p.file === 'ar-mosaid-finance.html') {
    if (!graphTypes.has('FAQPage')) fail(p.file, 'Mosaid Finance structured data missing FAQPage');
    for (const [lang, file] of [['fr', 'mosaid-finance.html'], ['ar', 'ar-mosaid-finance.html']]) {
      if (!p.alternates.some(([l, href]) => l === lang && href === urlOf(file))) fail(p.file, `missing Mosaid Finance hreflang ${lang}`);
    }
  }
}

// Sign-up blocks of the articles, guides and the template / tool pages listed in tools/seo/signup.mjs: one compact block
// right after the first section, one at the end, and every sign-up link of the page's content says which page it came
// from (?source=<file name>).
for (const p of pages.values()) {
  const m = /^(?:articles|guides|modeles|outils)\/([a-z0-9-]+)\.html$/.exec(p.file);
  if (!m || m[1] === 'index' || m[1] === 'ar' || SIGNUP_SKIP.has(p.file)) continue;
  if (/^(?:modeles|outils)\//.test(p.file) && !optedIn(p.file)) continue;
  const main = p.body.slice(p.body.indexOf('<main'), p.body.indexOf('</main>'));
  const blocks = main.split('<aside class="sgn"').length - 1;
  if (blocks !== 1) fail(p.file, `${blocks} sign-up blocks (want 1 after the first section)`);
  const firstEnd = main.indexOf('</section>');
  const block = main.indexOf('<aside class="sgn"');
  if (blocks === 1 && main.slice(firstEnd, block).includes('<section')) fail(p.file, 'sign-up block is not right after the first section');
  const want = `${p.lang === 'ar' ? '../inscription/ar.html' : '../inscription/'}?source=${m[1]}`;
  const hrefs = [...main.matchAll(/href="([^"]*inscription\/[^"]*)"/g)].map((x) => decode(x[1]));
  if (hrefs.length < 3 || hrefs.some((h) => h !== want)) fail(p.file, `sign-up links should all be ${want}: ${hrefs.join(', ')}`);
  if (!/<aside class="doc__end">/.test(main)) fail(p.file, 'no sign-up block at the end');
}

// Every guide and article links to its matching "logiciel" page from its "À lire aussi" cards (tools/seo/product-links.mjs).
for (const p of pages.values()) {
  const product = productOf({ file: p.file, article: true, lang: p.lang });
  if (!product) continue;
  const cards = /<ul class="related">([\s\S]*?)<\/ul>/.exec(p.body)?.[1] ?? '';
  if (!cards.includes(`href="../${product}"`)) fail(p.file, `no related link to its product page ${product}`);
}

// Every local link and picture leads somewhere.
for (const p of pages.values()) {
  for (const m of p.body.matchAll(/<(?:a|img|source|use)\b[^>]*?\s(?:href|src|srcset)="([^"]*)"/g)) {
    const ref = decode(m[1]);
    if (/^(https?:|mailto:|tel:|data:)/.test(ref)) continue;
    const [path, hash] = ref.split('#');
    const clean = path.split('?')[0];
    const target = clean === '' ? p.file : fileOf(clean, p.file);
    if (!existsSync(join(root, target))) fail(p.file, `broken link ${ref}`);
    else if (hash && pages.has(target) && !pages.get(target).ids.has(hash) && hash !== 'demo') fail(p.file, `missing anchor ${ref}`);
  }
}

// Icons are drawn from the page's own sprite (a <use> pointing at another page shows nothing).
for (const p of pages.values()) {
  for (const m of p.body.matchAll(/<use\b[^>]*?\shref="([^"]*)"/g)) if (!m[1].startsWith('#') || !p.ids.has(m[1].slice(1))) fail(p.file, `icon not in the page: ${m[1]}`);
}

// Each indexable page is reachable by following links from the home page.
const reached = new Set(['index.html']);
for (const queue = ['index.html']; queue.length; ) {
  const p = pages.get(queue.shift());
  for (const m of p.body.matchAll(/<a\b[^>]*?\shref="([^"#?]+)[^"]*"/g)) {
    const target = /^(https?:|mailto:)/.test(m[1]) ? null : fileOf(m[1], p.file);
    if (target && pages.has(target) && !reached.has(target)) {
      reached.add(target);
      queue.push(target);
    }
  }
}
for (const p of indexable) if (!reached.has(p.file) && !SHORT.has(p.file) && !DYNAMIC.has(p.file)) fail(p.file, 'no link leads here from the home page');

for (const p of indexable) if (!listedSet.has(urlOf(p.file)) && !DYNAMIC.has(p.file)) fail('sitemap.xml', `missing ${p.file}`);
for (const url of listed) if (!indexable.some((p) => urlOf(p.file) === url)) fail('sitemap.xml', `lists a page that does not exist or is noindex: ${url}`);
for (const { loc, links } of sitemapBlocks) {
  for (const [lang, href] of links) {
    if (!listedSet.has(href)) fail('sitemap.xml', `${loc}: hreflang ${lang} points to URL missing from sitemap: ${href}`);
    else if (lang !== 'x-default') {
      const targetLinks = sitemapByLoc.get(href) ?? [];
      if (!targetLinks.some(([, h]) => h === loc)) fail('sitemap.xml', `${loc}: hreflang ${lang} to ${href} is not returned`);
    }
  }
}
if (!read(join(root, 'robots.txt')).includes(`Sitemap: ${SITE}/sitemap.xml`)) fail('robots.txt', 'no sitemap line');

// ---------- Keywords (docs/seo/keywords.csv) ----------
// How a keyword counts as placed: tools/seo/match.mjs.
const parseCsv = (s) => {
  const [head, ...lines] = s.replace(/^﻿/, '').trim().split('\n');
  const keys = head.split(';');
  return lines.map((line, i) => {
    const cells = line.split(';');
    if (cells.length !== keys.length) fail('keywords.csv', `line ${i + 2} has ${cells.length} cells instead of ${keys.length}`);
    return Object.fromEntries(keys.map((k, j) => [k, cells[j]]));
  });
};

const keywords = parseCsv(read(join(docs, 'keywords.csv')));
const suggestions = new Set(
  readdirSync(join(docs, 'sources')).filter((f) => /^suggest.*\.json$/.test(f))
    .flatMap((f) => Object.values(JSON.parse(read(join(docs, 'sources', f)))).flatMap((seeds) => Object.values(seeds).flat())),
);
if (keywords.length < 100) fail('keywords.csv', `only ${keywords.length} keywords`);
const unique = new Set();
const coverage = [];
const used = new Map();
for (const k of keywords) {
  if (unique.has(k.keyword)) fail('keywords.csv', `listed twice: ${k.keyword}`);
  unique.add(k.keyword);
  if (k.source === 'autocomplete' && !suggestions.has(k.keyword)) fail('keywords.csv', `not in the saved suggestions: ${k.keyword}`);
  const p = pages.get(k.page);
  if (!p || p.noindex) {
    fail('keywords.csv', `${k.keyword}: unknown or hidden page ${k.page}`);
    continue;
  }
  const needle = tokens(k.keyword);
  const places = [
    ['titre', p.title], ['description', p.description], ['h1', p.h1.join(' | ')], ['intertitre', p.headings.slice(1).join(' | ')], ['texte', p.text], ['alt', p.alts.join(' | ')],
  ].filter(([name, s]) => (name === 'intertitre' || name === 'alt' ? s.split(' | ').some((part) => count(tokens(part), needle)) : count(tokens(s), needle))).map(([name]) => name);
  if (!places.length) fail(k.page, `keyword not on the page: ${k.keyword}`);
  const total = tokens(p.text).length;
  const density = (count(tokens(p.text), needle) * needle.length * 100) / total;
  if (needle.length && density > 4) fail(k.page, `"${k.keyword}" is ${density.toFixed(1)} % of the text (stuffing)`);
  used.set(k.page, (used.get(k.page) ?? 0) + 1);
  coverage.push([k.keyword, k.page, places.join(' + '), density.toFixed(2)]);
}

if (process.argv.includes('--report')) {
  writeFileSync(join(docs, 'keyword-coverage.csv'), `﻿${[['keyword', 'page', 'found_in', 'share_of_text_pct'], ...coverage].map((r) => r.join(';')).join('\n')}\n`);
}

console.log(`${indexable.length} indexable pages, ${keywords.length} keywords`);
for (const p of indexable) console.log(`  ${p.file.padEnd(42)} ${String(p.text.split(' ').length).padStart(5)} words  title ${String(p.title.length).padStart(2)}  desc ${String(p.description.length).padStart(3)}  keywords ${used.get(p.file) ?? 0}`);
if (failures.length) {
  console.log(`\n${failures.length} problem(s):\n${[...new Set(failures)].join('\n')}`);
  process.exit(1);
}
console.log('all search checks passed');
