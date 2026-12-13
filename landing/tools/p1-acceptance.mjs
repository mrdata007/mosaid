// P1 Acceptance & Regression Test Suite for mosaid.ma (landing/).
// Verifies all P1 requirements:
//  1. 7 FR + 7 AR module pages exist, connected in nav, homepage, footer, sitemap.xml
//  2. Pricing page (FR + AR): Atelier/Pro/Marchés accurate to plan.ts, 0060, 0420-0424, 0972; 30d trial + 30d read-only
//  3. Demo form (FR + AR + dialog): the step-by-step chat of form.js (posts to the API only on the final "send"; the full flow is
//     covered by tools/chat-e2e.mjs), works at 375px
//  4. Arabic RTL on every key page: dir="rtl", lang="ar", reciprocal hreflang/canonical, bidirectional switcher, 375px no overflow
//  5. Strict content & compliance rules: no CNDP/certification/compliance claims, no unshipped features, no testimonials, fictitious data labelled
//  6. Broken local link & anchor check
//
// Usage:
//   node landing/tools/p1-acceptance.mjs [--shots <dir>]
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, posix, resolve } from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const root = resolve(import.meta.dirname, '..');
const SITE = 'https://mosaid.ma';
const read = (f) => readFileSync(join(root, f), 'utf8').replace(/\r\n/g, '\n');

const MODULE_PAIRS = [
  { name: 'Ventes', fr: 'logiciel-gestion-commerciale-negoce.html', ar: 'ar-mabiate-tijara.html' },
  { name: 'Achats & Stock', fr: 'logiciel-gestion-stock-achats.html', ar: 'ar-moushtarayat-makhzoun.html' },
  { name: 'Paie', fr: 'logiciel-paie-maroc.html', ar: 'ar-oujour-paie.html' },
  { name: 'Marchés publics', fr: 'logiciel-marches-publics-maroc.html', ar: 'ar-safaqat-oumoumia.html' },
  { name: 'Chèques & LCN', fr: 'logiciel-cheques-lcn-maroc.html', ar: 'ar-cheques-lcn.html' },
  { name: 'Chantiers', fr: 'logiciel-btp-suivi-chantier.html', ar: 'ar-awrach-btp.html' },
  { name: 'Fabrication', fr: 'logiciel-gestion-production-atelier.html', ar: 'ar-tasnii-warcha.html' },
];

const CORE_PAIRS = [
  { name: 'Homepage', fr: 'index.html', ar: 'ar.html' },
  { name: 'Tarifs', fr: 'tarifs.html', ar: 'ar-tarifs.html' },
  { name: 'Démo', fr: 'demo.html', ar: 'ar-demo.html' },
  ...MODULE_PAIRS,
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, info = '') {
  if (cond) {
    passed++;
  } else {
    failed++;
    failures.push(`FAIL  ${name}${info ? ` (${info})` : ''}`);
  }
}

const urlOf = (file) => `${SITE}/${file.replace(/(^|\/)index\.html$/, '$1')}`;
const fileOf = (ref, from) => {
  const path = posix.join(posix.dirname(from), ref);
  return path === '.' || path === './' ? 'index.html' : path.endsWith('/') ? `${path}index.html` : path;
};

// =========================================================================
// 1. STATIC CHECKS: 7 FR + 7 AR modules, homepage/nav/footer/sitemap links
// =========================================================================
const indexFr = read('index.html');
const indexAr = read('ar.html');
const sitemap = read('sitemap.xml');

for (const m of MODULE_PAIRS) {
  check(`module exists FR: ${m.name}`, existsSync(join(root, m.fr)), m.fr);
  check(`module exists AR: ${m.name}`, existsSync(join(root, m.ar)), m.ar);
  check(`FR homepage links to ${m.name}`, indexFr.includes(`href="${m.fr}"`), m.fr);
  check(`AR homepage links to ${m.name}`, indexAr.includes(`href="${m.ar}"`), m.ar);
  check(`sitemap includes FR ${m.name}`, sitemap.includes(`<loc>${urlOf(m.fr)}</loc>`), m.fr);
  check(`sitemap includes AR ${m.name}`, sitemap.includes(`<loc>${urlOf(m.ar)}</loc>`), m.ar);
}

// =========================================================================
// 2. STATIC CHECKS: Bidirectional FR <-> AR, RTL, hreflang, canonical
// =========================================================================
for (const pair of CORE_PAIRS) {
  const frHtml = read(pair.fr);
  const arHtml = read(pair.ar);
  const frUrl = urlOf(pair.fr);
  const arUrl = urlOf(pair.ar);

  check(`${pair.name} FR lang=fr dir=ltr`, /<html\b[^>]*lang="fr"[^>]*dir="ltr"/.test(frHtml), pair.fr);
  check(`${pair.name} AR lang=ar dir=rtl`, /<html\b[^>]*lang="ar"[^>]*dir="rtl"/.test(arHtml), pair.ar);
  check(`${pair.name} FR canonical`, frHtml.includes(`<link rel="canonical" href="${frUrl}">`), frUrl);
  check(`${pair.name} AR canonical`, arHtml.includes(`<link rel="canonical" href="${arUrl}">`), arUrl);
  check(`${pair.name} FR hreflang->AR`, frHtml.includes(`<link rel="alternate" hreflang="ar" href="${arUrl}">`), arUrl);
  check(`${pair.name} AR hreflang->FR`, arHtml.includes(`<link rel="alternate" hreflang="fr" href="${frUrl}">`), frUrl);
  check(`${pair.name} FR switches to AR`, frHtml.includes(`href="${pair.ar}"`), `${pair.fr} -> ${pair.ar}`);
  const frLinkTarget = pair.fr === 'index.html' ? './' : pair.fr;
  check(`${pair.name} AR switches to FR`, arHtml.includes(`href="${frLinkTarget}"`), `${pair.ar} -> ${frLinkTarget}`);
}

// =========================================================================
// 3. PRICING ACCURACY CHECKS (against plan.ts, 0060, 0420-0424, 0972)
// =========================================================================
const tarifsFr = read('tarifs.html');
const tarifsAr = read('ar-tarifs.html');

for (const [label, html, checks] of [
  ['tarifs.html', tarifsFr, [
    ['Atelier plan', /Atelier/],
    ['Pro plan', /Pro/],
    ['Marchés plan', /Marchés/],
    ['Official prices 299/799/1 499', /299[\s\S]*799[\s\S]*1[\s\u202f]499/],
    ['Annual prices 2 990 / 7 990 / 14 990', /2[\s\u202f]990[\s\S]*7[\s\u202f]990[\s\S]*14[\s\u202f]990/],
    ['30-day free trial', /30\s*jours/i],
    ['30-day read-only grace', /lecture seule/i],
    ['Paie included on Pro & Marchés', /Paie/],
    ['No Bientôt unshipped promise', null, /Bientôt/i],
  ]],
  ['ar-tarifs.html', tarifsAr, [
    ['Atelier plan', /Atelier/],
    ['Pro plan', /Pro/],
    ['Marchés plan', /Marchés/],
    ['Official prices 299/799/1 499', /299[\s\S]*799[\s\S]*1[\s\u202f]499/],
    ['30-day free trial', /30/],
    ['30-day read-only grace', /قراءة فقط/],
    ['Paie included on Pro & Marchés', /الأجور/],
    ['No قريباً unshipped promise', null, /قريباً/],
  ]],
]) {
  for (const [desc, mustMatch, mustNotMatch] of checks) {
    if (mustMatch) check(`${label}: ${desc}`, mustMatch.test(html));
    if (mustNotMatch) check(`${label}: ${desc}`, !mustNotMatch.test(html));
  }
}

// Verify Paie row in tarifs.html has Atelier=Non inclus, Pro=Inclus, Marchés=Inclus (0972)
const paieRowFr = tarifsFr.match(/<tr class="cmp__row"[^>]*><th[^>]*>[\s\S]*?Paie[\s\S]*?<\/tr>/)?.[0] || '';
check('tarifs.html Paie row matches 0972 (Atelier off, Pro/Marchés on)',
  /Non inclus[\s\S]*Inclus[\s\S]*Inclus/.test(paieRowFr), paieRowFr.slice(0, 120));

const paieRowAr = tarifsAr.match(/<tr class="cmp__row"[^>]*><th[^>]*>[\s\S]*?الأجور[\s\S]*?<\/tr>/)?.[0] || '';
check('ar-tarifs.html Paie row matches 0972 (Atelier off, Pro/Marchés on)',
  /غير مشمول[\s\S]*مشمول[\s\S]*مشمول/.test(paieRowAr), paieRowAr.slice(0, 120));

// =========================================================================
// 4. DEMO FORM (CHAT INTAKE) STATIC CHECKS
// =========================================================================
const formJs = read('form.js');
check('form.js posts with fetch() to the form action only (credentials omitted)', /\bfetch\s*\(\s*endpoint\(form\)/.test(formJs) && /credentials:\s*'omit'/.test(formJs));
check('form.js has NO XMLHttpRequest', !/XMLHttpRequest/.test(formJs));
check('form.js uses no localStorage / document.cookie (sessionStorage only, for the chat answers)', !/(localStorage|document\.cookie)/.test(formJs) && /sessionStorage/.test(formJs));
check('form.js keeps the e-mail + WhatsApp fallback', formJs.includes('contact@mosaid.ma') && formJs.includes('mailto:') && formJs.includes('wa.me/212660904166'));

// =========================================================================
// 5. COMPLIANCE & BROKEN-LINK AUDIT ACROSS ALL LANDING HTML FILES
// =========================================================================
const htmlFiles = readdirSync(root)
  .filter((f) => f.endsWith('.html') && !/^google[0-9a-f]+\.html$/.test(f))
  .concat(readdirSync(join(root, 'articles')).filter((f) => f.endsWith('.html')).map((f) => `articles/${f}`));

const FORBIDDEN_TOP_LEVEL = [
  ['CNDP mention/claim', /\bCNDP\b/i],
  ['certification claim', /\b(certifi[ée]|certification|homologu[ée]|agr[ée]{2}\s+DGI)\b/i],
  ['Arabic certification claim', /(معتمد من|شهادة مطابقة|مرخّص من)/],
  ['Wave 5 card payment promise', /(paiement en ligne par carte|liens? de paiement par carte|الدفع الإلكتروني بالبطاقة)/i],
  ['Wave 5 customer portal promise', /(portail client|بوابة الزبناء)/i],
  ['Wave 5 cash forecast promise', /(pr[ée]vision de tr[ée]sorerie|توقعات السيولة)/i],
  ['Testimonials / ratings schema', /(AggregateRating|"Review"|blockquote)/],
];

// Educational articles under articles/ may cite cndp.ma or public-procurement "certification de la facture",
// but must NEVER claim Mosaid holds CNDP status, certification, or unshipped features.
const FORBIDDEN_ARTICLES = [
  ['Mosaid CNDP/certification claim', /(Mosaid\s+(est\s+)?(certifi|conforme|agr[ée]|homologu)|conforme\s+(à\s+la\s+)?CNDP|certifi[ée]\s+(CNDP|DGI|ISO))/i],
  ['Arabic certification claim', /(معتمد من|شهادة مطابقة|مرخّص من)/],
  ['Wave 5 card payment promise', /(paiement en ligne par carte|liens? de paiement par carte|الدفع الإلكتروني بالبطاقة)/i],
  ['Wave 5 customer portal promise', /(portail client|بوابة الزبناء)/i],
  ['Wave 5 cash forecast promise', /(pr[ée]vision de tr[ée]sorerie|توقعات السيولة)/i],
  ['Testimonials / ratings schema', /(AggregateRating|"Review"|blockquote)/],
];

const allIds = new Map();
const allHtml = new Map();
for (const file of htmlFiles) {
  const html = read(file);
  allHtml.set(file, html);
  allIds.set(file, new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])));
}

for (const file of htmlFiles) {
  const html = allHtml.get(file);
  const body = html.slice(html.indexOf('<body'));
  const patterns = file.startsWith('articles/') ? FORBIDDEN_ARTICLES : FORBIDDEN_TOP_LEVEL;
  for (const [label, rx] of patterns) {
    check(`compliance [${file}]: no ${label}`, !rx.test(html), label);
  }
  if (html.includes('data-demo-form')) {
    check(`demo form [${file}]: posts to the API`, /<form[^>]*data-demo-form[^>]*action="https:\/\/api\.mosaid\.ma\/v1\/public\/demo-request"[^>]*method="post"/i.test(html), file);
    check(`demo form [${file}]: has the ICE field and the honeypot`, html.includes('name="ice"') && html.includes('name="site_web"'), file);
    check(`demo form [${file}]: has the required phone field (1360)`, /<input[^>]*name="telephone"[^>]*required/.test(html), file);
  }
  // Broken local link check
  for (const m of body.matchAll(/<(?:a|img|source|use)\b[^>]*?\s(?:href|src|srcset)="([^"]*)"/g)) {
    const ref = m[1].replace(/&amp;/g, '&');
    if (/^(https?:|mailto:|tel:|data:)/.test(ref)) continue;
    const [path, hash] = ref.split('#');
    const clean = path.split('?')[0];
    const target = clean === '' ? file : fileOf(clean, file);
    const exists = existsSync(join(root, target));
    if (!exists) check(`broken link in ${file}`, false, ref);
    else if (hash && allIds.has(target) && !allIds.get(target).has(hash) && hash !== 'demo') {
      check(`broken anchor in ${file}`, false, ref);
    }
  }
}

// Explicit fictitious-data labels on pages with screenshots/mockups
for (const f of ['index.html', 'logiciel-erp-maroc.html', 'logiciel-marches-publics-maroc.html', 'comptabilite-facturation-maroc.html', 'logiciel-gestion-stock-achats.html', 'logiciel-btp-suivi-chantier.html']) {
  check(`fictitious-data label FR on ${f}`, /Données fictives/i.test(allHtml.get(f)), f);
}
for (const f of ['ar.html', 'ar-erp.html', 'ar-safaqat-oumoumia.html', 'ar-mouhasaba-fawtara.html', 'ar-moushtarayat-makhzoun.html', 'ar-mabiate-tijara.html', 'ar-awrach-btp.html']) {
  check(`fictitious-data label AR on ${f}`, /(بيانات افتراضية|أرقام افتراضية)/.test(allHtml.get(f)), f);
}

// =========================================================================
// 6. BROWSER PLAYWRIGHT CHECKS (375px mobile-first, demo chat, no request before the final send, RTL)
// =========================================================================
function startServer() {
  return new Promise((resolvePromise) => {
    const server = createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const rel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '');
      const full = normalize(join(root, rel));
      if (!full.startsWith(root)) { res.writeHead(403); res.end(); return; }
      try {
        const st = statSync(full);
        const file = st.isDirectory() ? join(full, 'index.html') : full;
        res.writeHead(200, { 'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream' });
        res.end(readFileSync(file));
      } catch {
        res.writeHead(404); res.end('Not found');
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
  try { return await chromium.launch({ channel: 'chrome' }); }
  catch { return await chromium.launch(); }
}

const shotsIdx = process.argv.indexOf('--shots');
const shotsDir = shotsIdx !== -1 ? process.argv[shotsIdx + 1] : null;
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const srv = await startServer();
const browser = await launchBrowser();

try {
  // 6a. Test 375px mobile viewport on EVERY core + module page (FR + AR)
  const mobileCtx = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true });
  const page = await mobileCtx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') pageErrors.push(m.text()); });

  for (const pair of CORE_PAIRS) {
    for (const [lang, file] of [['fr', pair.fr], ['ar', pair.ar]]) {
      await page.goto(`${srv.baseUrl}/${file}`, { waitUntil: 'networkidle' });
      const info = await page.evaluate(() => ({
        lang: document.documentElement.lang,
        dir: document.documentElement.dir,
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
        h1: document.querySelectorAll('h1').length,
      }));
      check(`375px [${file}]: lang=${lang} dir=${lang === 'ar' ? 'rtl' : 'ltr'}`,
        info.lang === lang && info.dir === (lang === 'ar' ? 'rtl' : 'ltr'), JSON.stringify(info));
      check(`375px [${file}]: no horizontal overflow`, info.sw <= info.iw + 1, `${info.sw} vs ${info.iw}`);
      check(`375px [${file}]: single h1`, info.h1 === 1, String(info.h1));
    }
  }

  // 6b. FR + AR demo pages at 375px: the chat is there, one question, refuses an empty answer, moves on, and nothing is sent before the final "send"
  const demoRequests = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' || !req.url().startsWith(srv.baseUrl)) {
      demoRequests.push(`${req.method()} ${req.url()}`);
    }
  });
  const chatFlow = async (file, firstQ, rtl) => {
    await page.goto(`${srv.baseUrl}/${file}`, { waitUntil: 'networkidle' });
    await page.evaluate(() => sessionStorage.clear()); // the chat resumes from this tab's earlier answers
    await page.reload({ waitUntil: 'networkidle' });
    check(`${file}: chat shows the first question and one field`, ((await page.textContent('#chat-q')) || '') === firstQ && (await page.locator('.chat__step input').count()) === 1);
    check(`${file}: plain fields hidden behind the chat`, !(await page.locator('#f-prenom-d').isVisible()));
    await page.click('.chat__next');
    check(`${file}: empty answer flagged (aria-invalid)`, (await page.locator('.chat__step [aria-invalid="true"]').count()) === 1);
    await page.fill('#cf-entreprise', rtl ? 'مقاولة النور' : 'Atelier Atlas');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    check(`${file}: Enter moves to the ICE question`, ((await page.textContent('#chat-q')) || '').includes('ICE'));
    check(`${file}: chat keeps its answers in sessionStorage only (no cookie, no localStorage)`, await page.evaluate(() => sessionStorage.length === 1 && localStorage.length === 0 && document.cookie.length === 0));
    if (shotsDir) await page.screenshot({ path: join(shotsDir, `p1-${rtl ? 'demo-ar' : 'demo-fr'}-375px.png`), fullPage: true });
  };
  await chatFlow('demo.html', 'Comment s’appelle votre entreprise ?', false);
  await chatFlow('ar-demo.html', 'ما اسم مقاولتك؟', true);

  // Verify ZERO POST / outside requests until the visitor sends
  check('demo chats make ZERO POST / outside requests before the final send', demoRequests.length === 0, demoRequests.join(', '));
  check('zero JS page/console errors across all 20 mobile pages + forms', pageErrors.length === 0, pageErrors.join(' | '));

  // Optional desktop + mobile key screenshots for visual QA
  if (shotsDir) {
    const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const dp = await deskCtx.newPage();
    await dp.goto(`${srv.baseUrl}/logiciel-paie-maroc.html`, { waitUntil: 'networkidle' });
    await dp.screenshot({ path: join(shotsDir, 'p1-paie-fr-desktop.png') });
    await dp.goto(`${srv.baseUrl}/ar-oujour-paie.html`, { waitUntil: 'networkidle' });
    await dp.screenshot({ path: join(shotsDir, 'p1-paie-ar-desktop.png') });
    await dp.goto(`${srv.baseUrl}/logiciel-cheques-lcn-maroc.html`, { waitUntil: 'networkidle' });
    await dp.screenshot({ path: join(shotsDir, 'p1-cheques-fr-desktop.png') });
    await dp.goto(`${srv.baseUrl}/ar-tarifs.html`, { waitUntil: 'networkidle' });
    await dp.screenshot({ path: join(shotsDir, 'p1-tarifs-ar-desktop.png') });
    await deskCtx.close();
  }

  await mobileCtx.close();
} finally {
  await browser.close();
  srv.server.close();
}

console.log(`P1 Acceptance Suite: ${passed}/${passed + failed} passed (${failed} failed)`);
if (failures.length) {
  console.log(failures.join('\n'));
  process.exit(1);
}
console.log('ALL P1 ACCEPTANCE CHECKS PASSED');
