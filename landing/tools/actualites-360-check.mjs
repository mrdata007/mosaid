// Verifies landing/actualites/ (list + one article) at 360 px width against a MOCK API (no network, no real data):
// - empty blog -> « Bientôt nos premiers articles »; API error -> message + retry
// - list with posts: cards, dates with Western digits, picture of the feature, no horizontal scroll
// - one article: title, bullets, sources, picture, canonical / title set from the post, CTA to the demo form, JSON-LD
// - hostile text (HTML in a title or text) is shown as text, never as markup
// - unknown slug -> « Article introuvable » + noindex
//   node landing/tools/actualites-360-check.mjs        (uses the installed Chrome; PW_CHROME=<path> to choose another)
import http from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const landingDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
let chromium;
try {
  ({ chromium } = createRequire(new URL('../../web/package.json', import.meta.url))('@playwright/test'));
} catch {
  ({ chromium } = createRequire('C:/dev/moussaid/web/package.json')('@playwright/test'));
}

const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png' };
const site = http.createServer((req, res) => {
  const rel = (req.url || '/').split('?')[0].replace(/^\/+/, '') || 'index.html';
  try {
    const p = join(landingDir, rel.endsWith('/') ? `${rel}index.html` : rel);
    const buf = readFileSync(p);
    res.writeHead(200, { 'content-type': MIME[extname(p)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
});

let mode = 'posts';
const POSTS = [
  { slug: 'nouveaute-tva', title: 'Nouveauté TVA : la déclaration en un clic', text: 'La déclaration de TVA se prépare maintenant en un clic.\n\n• Montants calculés par le serveur\n• Export pour votre comptable\n• Rien à ressaisir\n\nEssayez-la dès cette semaine.', feature: 'tva', source_names: 'DGI, Code général des impôts', published_at: '2026-12-01T08:00:00.000Z' },
  { slug: 'pointage-mobile', title: 'Pointage depuis le téléphone, même sans réseau au fond du chantier avec un titre très très long pour tester les retours à la ligne', text: 'Le pointage se fait au doigt.', feature: 'mobile', source_names: null, published_at: '2026-11-24T08:00:00.000Z' },
  { slug: 'sans-image', title: '<img src=x onerror=window.__hacked=1>Titre piégé', text: '<script>window.__hacked=1</script>Texte piégé affiché tel quel.', feature: null, source_names: null, published_at: '2026-11-17T08:00:00.000Z' },
];
const api = http.createServer((req, res) => {
  const h = { 'content-type': 'application/json', 'access-control-allow-origin': '*' };
  if (mode === 'error') {
    res.writeHead(500, h);
    return res.end('{"code":"internal"}');
  }
  res.writeHead(200, h);
  res.end(JSON.stringify({ posts: mode === 'empty' ? [] : POSTS }));
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${site.address().port}`;
const apiUrl = `http://127.0.0.1:${api.address().port}`;

const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
const results = [];
let failed = false;
const check = (name, ok, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  if (!ok) failed = true;
};

async function open(path, m) {
  mode = m;
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`${base}${path}${path.includes('?') ? '&' : '?'}api=${encodeURIComponent(apiUrl)}`, { waitUntil: 'networkidle' });
  return { page, ctx, errors };
}
const noScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= 360);

try {
  {
    const { page, ctx, errors } = await open('/actualites/index.html', 'empty');
    check('empty list: « Bientôt nos premiers articles »', (await page.locator('#posts').innerText()).includes('Bientôt nos premiers articles'));
    check('empty list: no horizontal scroll at 360 px', await noScroll(page));
    check('empty list: footer has the Actualités link', (await page.locator('footer a[href$="actualites/index.html"]:not([aria-current])').count()) === 1);
    check('empty list: no script error', errors.length === 0, errors.join('|'));
    await ctx.close();
  }
  {
    const { page, ctx } = await open('/actualites/index.html', 'error');
    check('API error: message and retry button', (await page.locator('#posts button').count()) === 1 && (await page.locator('#posts').innerText()).includes('ne se chargent pas'));
    await ctx.close();
  }
  {
    const { page, ctx, errors } = await open('/actualites/index.html', 'posts');
    check('list: 3 cards', (await page.locator('.posts__card').count()) === 3);
    check('list: no horizontal scroll at 360 px', await noScroll(page));
    check('list: Western digits in dates', /1 décembre 2026/.test(await page.locator('.posts__date').first().innerText()), await page.locator('.posts__date').first().innerText());
    const broken = await page.evaluate(() => [...document.querySelectorAll('.posts__img')].filter((i) => !(i.complete && i.naturalWidth > 0)).length);
    check('list: every card picture loads', broken === 0, `${broken} broken`);
    check('list: hostile title shown as text, not injected', (await page.locator('.posts__title').nth(2).innerText()).includes('<img src=x') && (await page.locator('.posts__item img[src="x"]').count()) === 0);
    check('list: nothing executed', (await page.evaluate(() => window.__hacked)) === undefined);
    check('list: tap target of a card is at least 44 px', (await page.locator('.posts__card').first().boundingBox()).height >= 44);
    check('list: no script error', errors.length === 0, errors.join('|'));
    await page.screenshot({ path: process.env.SHOTS ? join(process.env.SHOTS, 'actualites-list-360.png') : undefined, fullPage: true }).catch(() => {});
    await ctx.close();
  }
  {
    const { page, ctx, errors } = await open('/actualites/article.html?slug=nouveaute-tva', 'posts');
    check('article: h1 is the title', (await page.locator('main h1').innerText()).startsWith('Nouveauté TVA'));
    check('article: bullets rendered as a list', (await page.locator('.post__text li').count()) === 3);
    check('article: sources line', (await page.locator('.post__sources').innerText()).includes('DGI'));
    check('article: matching picture (feat-tva) loads', await page.evaluate(() => { const i = document.querySelector('.post__img'); return !!i && i.src.endsWith('feat-tva-fr.webp') && i.complete && i.naturalWidth > 0; }));
    check('article: canonical and title set from the post', (await page.locator('link[rel="canonical"]').getAttribute('href')) === 'https://mosaid.ma/actualites/article.html?slug=nouveaute-tva' && (await page.title()).startsWith('Nouveauté TVA'));
    check('article: JSON-LD BlogPosting', (await page.locator('script[type="application/ld+json"]').allTextContents()).some((t) => t.includes('"BlogPosting"')));
    check('article: CTA to the demo form at the end', (await page.locator('.doc__end a[data-demo]').count()) >= 1 && (await page.locator('.doc__end a[href$="demo.html"]').count()) >= 1);
    check('article: no horizontal scroll at 360 px', await noScroll(page));
    check('article: no script error', errors.length === 0, errors.join('|'));
    await page.screenshot({ path: process.env.SHOTS ? join(process.env.SHOTS, 'actualites-article-360.png') : undefined, fullPage: true }).catch(() => {});
    await ctx.close();
  }
  {
    const { page, ctx } = await open('/actualites/article.html?slug=sans-image', 'posts');
    check('article without feature: hero picture, hostile text shown as text', (await page.locator('.post__img').getAttribute('src')).endsWith('hero-fr.webp') && (await page.locator('.post__text').innerText()).includes('<script>') && (await page.evaluate(() => window.__hacked)) === undefined);
    await ctx.close();
  }
  {
    const { page, ctx } = await open('/actualites/article.html?slug=inconnu', 'posts');
    check('unknown slug: « Article introuvable » and noindex', (await page.locator('main h1').innerText()) === 'Article introuvable' && (await page.locator('meta[name="robots"][content="noindex"]').count()) === 1);
    await ctx.close();
  }
  {
    const { page, ctx } = await open('/actualites/article.html?slug=%3Cb%3E', 'posts');
    check('bad slug: not found, nothing requested as HTML', (await page.locator('main h1').innerText()) === 'Article introuvable');
    await ctx.close();
  }
} finally {
  await browser.close();
  site.close();
  api.close();
}
console.log(results.join('\n'));
if (failed) {
  console.log('\nFAILED');
  process.exit(1);
}
console.log('\nall actualites checks passed');
