// Behaviour + basic accessibility checks for the landing page.
// Usage:
//   node landing/tools/check.mjs                     (starts local server, checks the home, price and topic pages)
//   node landing/tools/check.mjs <url> [outDir] [fr|ar]
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium, devices } = require('@playwright/test');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

function startLandingServer() {
  const root = resolve(import.meta.dirname, '..');
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const full = normalize(join(root, rel));
      if (!full.startsWith(root)) {
        res.writeHead(403);
        res.end();
        return;
      }
      try {
        const st = statSync(full);
        const file = st.isDirectory() ? join(full, 'index.html') : full;
        const body = readFileSync(file);
        res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
        res.end(body);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolvePromise({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

async function launchBrowser() {
  if (process.env.PW_CHROME) return chromium.launch({ executablePath: process.env.PW_CHROME });
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    return await chromium.launch();
  }
}

async function checkPage(b, url, out, lang) {
  if (out) mkdirSync(out, { recursive: true });
  const shot = async (p, name) => {
    if (out) await p.screenshot({ path: `${out}/${name}` });
  };
  const res = [];
  let failed = 0;
  const ok = (name, pass, info = '') => {
    if (!pass) failed++;
    res.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`);
  };
  const errors = [];

  // Desktop
  const desktopCtx = await b.newContext({ viewport: { width: 1280, height: 800 } });
  let p = await desktopCtx.newPage();
  p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url, { waitUntil: 'networkidle' });
  await p.hover('button[aria-controls="mega-produit"]'); await p.waitForTimeout(350);
  ok('mega menu opens on hover', await p.isVisible('#mega-produit a >> nth=0'));
  await shot(p, 'state-mega.png');
  await p.mouse.move(1200, 600); await p.waitForTimeout(500);
  ok('mega menu closes on leave', !(await p.isVisible('#mega-produit a >> nth=0')));
  await p.focus('button[aria-controls="mega-solutions"]'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
  ok('mega menu opens with keyboard', (await p.getAttribute('button[aria-controls="mega-solutions"]', 'aria-expanded')) === 'true');
  await p.keyboard.press('Escape'); await p.waitForTimeout(250);
  ok('Escape closes menu', (await p.getAttribute('button[aria-controls="mega-solutions"]', 'aria-expanded')) === 'false');
  await p.evaluate(() => scrollTo(0, 1500)); await p.waitForTimeout(400);
  ok('nav stays on top when scrolled', (await p.evaluate(() => document.getElementById('nav').getBoundingClientRect().top)) <= 8);

  const hasAssistant = (await p.locator('#assistant').count()) > 0;
  if (hasAssistant) {
    const buttons = p.locator('.tab__btn');
    await buttons.nth(2).focus();
    await p.keyboard.press('Enter');
    ok('keyboard selection expands its panel', await buttons.nth(2).getAttribute('aria-expanded') === 'true');
    ok('tab click shows its scene', await p.evaluate(() => document.querySelectorAll('.scene')[2].classList.contains('is-active')));
    await shot(p, 'state-tabs.png');
  }
  if ((await p.locator('#slider-apps').count()) > 0) {
    const x0 = await p.evaluate(() => document.getElementById('slider-apps').scrollLeft);
    await p.click('[data-for="slider-apps"] [data-dir="1"]'); await p.waitForTimeout(900);
    ok('apps slider moves on next', Math.abs(await p.evaluate(() => document.getElementById('slider-apps').scrollLeft)) > Math.abs(x0));
  }
  if ((await p.locator('#bill-y').count()) > 0) {
    await p.evaluate(() => scrollTo(0, 0));
    await p.click('label:has(#bill-y)'); await p.waitForTimeout(200);
    ok('billing toggle switches to annual', await p.evaluate(() => document.getElementById('bill-y').checked));
  }

  // Signup is the primary navigation action. Some older pages also expose a demo trigger.
  const signup = p.locator('.nav__cta a[data-cta="signup"]');
  const destination = lang === 'ar' ? '/inscription/ar.html' : '/inscription/';
  ok('signup links to the localized registration page', await signup.isVisible()
    && await signup.evaluate((a, suffix) => a.origin === location.origin && a.pathname.endsWith(suffix), destination));
  const demo = p.locator('[data-demo]:visible').first();
  if (await demo.count()) {
    await demo.click();
    ok('demo dialog focuses company name', await p.isVisible('#demo .chat')
      && await p.evaluate(() => document.activeElement?.id === 'cf-entreprise'));
    await p.fill('#cf-entreprise', 'Exemple SARL');
    await p.keyboard.press('Enter');
    await p.locator('#cf-ice').waitFor({ state: 'visible' });
    ok('demo chat moves to the next question (ICE)', ((await p.textContent('#chat-q')) || '').includes('ICE'));
    await p.keyboard.press('Escape');
    await p.locator('#demo').waitFor({ state: 'hidden' });
    ok('dialog closes with Escape', !(await p.isVisible('#demo')));
  }

  // a11y basics
  const a = await p.evaluate(() => {
    const r = {};
    r.lang = document.documentElement.lang;
    r.imgsNoAlt = [...document.images].filter((i) => !i.hasAttribute('alt')).length;
    r.btnNoName = [...document.querySelectorAll('button, a')].filter((e) => !(e.textContent.trim() || e.getAttribute('aria-label'))).length;
    r.h1 = document.querySelectorAll('h1').length;
    const lv = [...document.querySelectorAll('h1,h2,h3')].map((h) => +h.tagName[1]); r.headingJump = lv.some((l, i) => i && l - lv[i - 1] > 1);
    r.inputsNoLabel = [...document.querySelectorAll('input,select,textarea')].filter((i) => !i.closest('label') && !i.getAttribute('aria-label')).length;
    r.dupIds = (() => { const ids = [...document.querySelectorAll('[id]')].map((e) => e.id); return ids.filter((x, i) => ids.indexOf(x) !== i); })();
    // Allowed outside hosts: wa.me = the WhatsApp demo button (opened by the visitor, loads nothing);
    // the Google hosts = Google Tag Manager and Google Ads conversion, plus OpenAI's pixel SDK (bzrcdn.openai.com), which consent.js injects only after the
    // visitor accepts the cookie notice (the CSP in deploy/caddy/Caddyfile lists the same hosts). Anything else fails.
    const allowed = /^https:\/\/(wa\.me\/|www\.googletagmanager\.com\/|www\.googleadservices\.com\/|googleads\.g\.doubleclick\.net\/|www\.google-analytics\.com\/|bzrcdn\.openai\.com\/sdk\/|connect\.facebook\.net\/|www\.facebook\.com\/)/;
    r.external = [...document.querySelectorAll('[src],[href]')].map((e) => e.getAttribute('src') || e.getAttribute('href')).filter((u) => /^https?:/.test(u) && !/mosaid\.ma/.test(u) && !allowed.test(u));
    return r;
  });
  ok('html lang set', a.lang === lang);
  ok('all images have alt', a.imgsNoAlt === 0);
  ok('all links/buttons have a name', a.btnNoName === 0, String(a.btnNoName));
  ok('one h1', a.h1 === 1);
  ok('no heading level jump', !a.headingJump);
  ok('all inputs labelled', a.inputsNoLabel === 0);
  ok('no duplicate ids', a.dupIds.length === 0, a.dupIds.join(','));
  ok('no outside hosts linked or loaded', a.external.length === 0, a.external.join(','));

  // RTL
  await p.goto(url + (url.includes('?') ? '&' : '?') + 'dir=rtl', { waitUntil: 'networkidle' }); await p.waitForTimeout(400);
  await shot(p, 'state-rtl.png');
  ok('rtl: no sideways scroll', (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)));

  // Phone
  await desktopCtx.close();
  const o = { ...devices['iPhone 13'] }; delete o.defaultBrowserType;
  const phoneCtx = await b.newContext(o);
  p = await phoneCtx.newPage();
  p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(url, { waitUntil: 'networkidle' });
  ok('phone: no sideways scroll', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), await p.evaluate(() => document.documentElement.scrollWidth + ' vs ' + innerWidth));
  await p.click('.nav__burger'); await p.waitForTimeout(400);
  ok('phone: menu opens', await p.isVisible('#mpanel summary >> nth=0'));
  await p.click('#mpanel summary >> nth=0'); await p.waitForTimeout(200);
  await shot(p, 'state-phone-menu.png');
  if (hasAssistant) {
    await p.click('#mpanel a[href="#assistant"]'); await p.waitForTimeout(800);
    ok('phone: menu closes after a link', !(await p.isVisible('#mpanel summary >> nth=0')));
  } else {
    // French-only pages (tools, templates) show the Arabic entry as a plain "français uniquement" note instead of a link.
    const other = lang === 'ar' ? 'fr' : 'ar';
    ok('phone: language switch link present', (await p.locator(`#mpanel a[lang="${other}"]`).count()) === 1 || (lang === 'fr' && (await p.locator('#mpanel .lang-na').count()) === 1));
    await p.click('.nav__burger'); await p.waitForTimeout(400);
    ok('phone: menu closes on toggle', !(await p.isVisible('#mpanel summary >> nth=0')));
  }
  const small = await p.evaluate(() => [...document.querySelectorAll('a, button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 24 && !e.closest('.foot ul, .foot__legal, .mega'); }).map((e) => e.textContent.trim().slice(0, 30)));
  ok('phone: tap targets at least 24 px', small.length === 0, small.join(' | '));
  ok('no JS errors', errors.length === 0, errors.join(' | '));
  {
    // Cache busting: every CSS / JS link must carry the current ?v= stamp (tools/version-assets.mjs)
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./version-assets.mjs', import.meta.url)), '--check'], { encoding: 'utf8' });
    ok('CSS / JS links carry the current ?v= stamp (run tools/version-assets.mjs)', r.status === 0, (r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('STALE')).join(' | '));
  }
  await phoneCtx.close();
  console.log(`=== ${url} (${lang}): ${res.length - failed}/${res.length} passed ===`);
  console.log(res.join('\n'));
  return failed;
}

const [urlArg, outArg, langArg = 'fr'] = process.argv.slice(2);
const b = await launchBrowser();
let srv = null;
let totalFailed = 0;
try {
  if (urlArg) {
    totalFailed += await checkPage(b, urlArg, outArg, langArg);
  } else {
    srv = await startLandingServer();
    const targets = [
      { path: '/index.html', lang: 'fr' },
      { path: '/ar.html', lang: 'ar' },
      { path: '/tarifs.html', lang: 'fr' },
      { path: '/ar-tarifs.html', lang: 'ar' },
      ...['logiciel-erp-maroc', 'logiciel-marches-publics-maroc', 'guide-marches-publics-maroc', 'comptabilite-facturation-maroc', 'logiciel-gestion-stock-achats',
        'logiciel-gestion-commerciale-negoce', 'logiciel-paie-maroc', 'logiciel-cheques-lcn-maroc', 'logiciel-btp-suivi-chantier', 'logiciel-gestion-production-atelier', 'ia-pour-les-entreprises',
        'securite-donnees', 'connecteurs'].map((n) => ({ path: `/${n}.html`, lang: 'fr' })),
      ...['ar-erp', 'ar-mouhasaba-fawtara', 'ar-safaqat-oumoumia', 'ar-mabiate-tijara', 'ar-moushtarayat-makhzoun', 'ar-oujour-paie', 'ar-cheques-lcn', 'ar-awrach-btp', 'ar-tasnii-warcha', 'ar-amn-al-bayanat', 'ar-rabt'].map((n) => ({ path: `/${n}.html`, lang: 'ar' })),
      { path: '/erp-software-morocco.html', lang: 'en' },
      { path: '/articles/index.html', lang: 'fr' },
      { path: '/articles/ar.html', lang: 'ar' },
      ...['repondre-appel-offres-maroc', 'mentions-facture-maroc'].flatMap((n) => [{ path: `/articles/${n}.html`, lang: 'fr' }, { path: `/articles/ar-${n}.html`, lang: 'ar' }]),
    ];
    for (const t of targets) {
      totalFailed += await checkPage(b, `${srv.baseUrl}${t.path}`, null, t.lang);
    }
  }
} finally {
  await b.close();
  if (srv) srv.server.close();
}
if (totalFailed > 0) process.exit(1);
