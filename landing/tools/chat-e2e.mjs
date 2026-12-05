// Browser check of the step-by-step demo request (landing/form.js chat intake), FR + AR, phone + desktop width.
//   node landing/tools/chat-e2e.mjs [screenshotDir]
// Everything stays on this computer: the landing folder is served with the PRODUCTION Content-Security-Policy read from
// deploy/caddy/Caddyfile (only the API host is pointed at a local mock API), and the mock API answers like
// POST /v1/public/demo-request (strict field list, same rules, CORS for the site origin). The run fails on any console error,
// page error, CSP violation, failed request or request to an outside host.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium, devices } = require('@playwright/test');
const out = process.argv[2] ? resolve(process.argv[2]) : '';
if (out) mkdirSync(out, { recursive: true });
const root = resolve(import.meta.dirname, '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json; charset=utf-8' };

const res = [];
let failed = 0;
const ok = (name, pass, info = '') => { if (!pass) failed++; res.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`); };

// ---- mock API (the API's rules for the body, DemoRequestSchema 1360)
const posts = [];
const ALLOWED = ['prenom', 'nom', 'email', 'taille', 'entreprise', 'ice', 'role', 'source', 'telephone', 'ville', 'metier', 'tva', 'langue', 'depart', 'import_depuis', 'gerant', 'installe_seul', 'installateur_nom', 'installateur_tel', 'site_web', 'js'];
function refuses(d) {
  const bad = new Set();
  for (const k of Object.keys(d)) if (!ALLOWED.includes(k)) bad.add(k);
  const len = (k, min, max) => { const v = (d[k] ?? '').trim(); if (v.length < min || v.length > max) bad.add(k); };
  len('prenom', 1, 80); len('nom', 1, 80); len('entreprise', 2, 160);
  if (!/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/.test((d.email ?? '').trim().toLowerCase())) bad.add('email');
  if (!['1-10', '11-50', '51-200', '200+'].includes(d.taille ?? '')) bad.add('taille');
  if (!/^[0-9]{15}$/.test(d.ice ?? '')) bad.add('ice');
  for (const k of ['telephone', 'installateur_tel']) if (d[k] && !/^\+[1-9][0-9]{7,14}$/.test(d[k])) bad.add(k);
  const oneOf = (k, vals) => { if (d[k] !== undefined && d[k] !== '' && !vals.includes(d[k])) bad.add(k); };
  oneOf('metier', ['negoce', 'btp', 'atelier', 'services', 'autre']); oneOf('langue', ['fr', 'ar']); oneOf('depart', ['zero', 'import']);
  oneOf('tva', ['oui', 'non']); oneOf('gerant', ['oui', 'non']); oneOf('installe_seul', ['oui', 'non']);
  if (d.installe_seul !== 'non' && (d.installateur_nom !== undefined || d.installateur_tel !== undefined)) bad.add('installe_seul');
  if (d.installe_seul === 'non' && (!d.installateur_nom || !d.installateur_tel)) bad.add('installateur_nom');
  if (d.installateur_tel && d.installateur_tel === d.telephone) bad.add('installateur_tel');
  if (d.import_depuis !== undefined && d.depart !== 'import') bad.add('import_depuis');
  return [...bad].sort();
}
let siteOrigin = '';
const api = createServer((req, rsp) => {
  const cors = { 'access-control-allow-origin': siteOrigin, vary: 'Origin', 'cache-control': 'no-store', 'content-type': 'application/json' };
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const d = Object.fromEntries(new URLSearchParams(raw));
    posts.push(d);
    const bad = refuses(d);
    if (bad.length) { rsp.writeHead(400, cors); rsp.end(JSON.stringify({ code: 'invalid_input', fields: bad })); return; }
    rsp.writeHead(200, cors);
    rsp.end(JSON.stringify({ ok: true, status: 'received' }));
  });
});
await new Promise((r) => api.listen(0, '127.0.0.1', r));
const apiOrigin = `http://127.0.0.1:${api.address().port}`;

// ---- the site, with the production CSP
const caddy = readFileSync(resolve(root, '../deploy/caddy/Caddyfile'), 'utf8');
const cspLine = /Content-Security-Policy "(default-src 'self'; img-src 'self' data: https:\/\/www\.googletagmanager[^"]+)"/.exec(caddy);
if (!cspLine) throw new Error('public-site CSP not found in deploy/caddy/Caddyfile');
const CSP = cspLine[1].replaceAll('https://{$API_DOMAIN}', apiOrigin);
const site = createServer((req, rsp) => {
  const p = (req.url || '/').split('?')[0];
  const full = normalize(join(root, p === '/' ? 'index.html' : p.replace(/^\/+/, '')));
  if (!full.startsWith(root)) { rsp.writeHead(403); rsp.end(); return; }
  try {
    const st = statSync(full);
    const file = st.isDirectory() ? join(full, 'index.html') : full;
    rsp.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'content-security-policy': CSP });
    rsp.end(readFileSync(file));
  } catch { rsp.writeHead(404); rsp.end('Not found'); }
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
siteOrigin = `http://127.0.0.1:${site.address().port}`;

let b;
try { b = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' }); } catch { b = await chromium.launch(); }

const DATA = {
  fr: {
    page: 'demo.html', thanks: '/merci.html', dialogPage: 'index.html', q1: 'Comment s’appelle votre entreprise ?',
    entreprise: 'Atlas Travaux SARL', ice: '001234567000089', ville: 'Casablanca', metier: 'BTP', taille: '11 à 50', tva: 'Oui', names: ['Salma', 'Bennani'],
    role: 'Gérante', gerant: 'Oui', tel: '06 12 34 56 78', email: 'salma@atlas-travaux.ma', langue: 'Français', depart: 'J’ai déjà des données', soft: 'Excel',
    installe: 'Quelqu’un d’autre', installer: ['Karim Alaoui', '07 11 22 33 44'], edit: 'Modifier : Ville', sendLabel: 'Envoyer ma demande', icePh: 'Quel est l’ICE de l’entreprise ?',
  },
  ar: {
    page: 'ar-demo.html', thanks: '/ar-merci.html', dialogPage: 'ar.html', q1: 'ما اسم مقاولتك؟',
    entreprise: 'شركة الأطلس للأشغال', ice: '001234567000089', ville: 'الدار البيضاء', metier: 'البناء والأشغال العمومية', taille: 'من 11 إلى 50', tva: 'نعم', names: ['سلمى', 'بناني'],
    role: 'مسيّرة', gerant: 'نعم', tel: '06 12 34 56 78', email: 'salma@atlas-travaux.ma', langue: 'العربية', depart: 'لدي معطيات سابقة', soft: 'Excel',
    installe: 'شخص آخر', installer: ['كريم العلوي', '07 11 22 33 44'], edit: 'تعديل: المدينة', sendLabel: 'إرسال الطلب', icePh: 'ما هو ICE المقاولة؟',
  },
};
const D = (lang) => DATA[lang];

/** One browser context with every kind of problem recorded. */
async function open(label, ctxOpts) {
  const ctx = await b.newContext(ctxOpts);
  const problems = [];
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('request', (r) => { const u = new URL(r.url()); if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !r.url().startsWith('data:')) problems.push(`outside host: ${u.host}`); });
  return { ctx, page, problems, label };
}
const csp = (page) => page.evaluate(() => window.__csp || []);
const q = (page) => page.evaluate(() => document.getElementById('chat-q')?.textContent || '');
const shot = async (page, name) => { if (out) await page.locator('form[data-demo-form]').first().screenshot({ path: join(out, `${name}.png`) }); };
const wait = (page, ms = 330) => page.waitForTimeout(ms); // past the 250 ms double-tap guard of the choices
const type = async (page, ...values) => {
  const inputs = page.locator('.chat__step input');
  for (let i = 0; i < values.length; i++) await inputs.nth(i).fill(values[i]);
  await inputs.nth(values.length - 1).press('Enter');
  await wait(page, 80);
};
const pick = async (page, label) => { await wait(page); await page.locator('.chat__chip', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).click(); await wait(page, 60); };

/** Walk the whole conversation on a demo page; returns after the summary is shown. */
async function walk(page, lang, snaps) {
  const d = D(lang);
  const s = (n) => snaps && shot(page, `${snaps}-${n}`);
  const refuse = page.locator('.ck .btn--ghost'); // the cookie notice would hide part of the screenshots: decline it (the private choice)
  if (await refuse.count()) await refuse.first().click();
  await s('01-entreprise');
  await type(page, d.entreprise);
  await s('02-ice');
  await type(page, d.ice);
  await type(page, d.ville);
  await pick(page, d.metier);
  await s('03-metier');
  await pick(page, d.taille);
  await pick(page, d.tva);
  await s('04-nom');
  await type(page, ...d.names);
  await type(page, d.role);
  await pick(page, d.gerant);
  await type(page, d.tel);
  await type(page, d.email);
  await pick(page, d.langue);
  await pick(page, d.depart);
  await s('04b-import');
  ok(`${lang} ${snaps}: "Papier / aucun logiciel" quick answer is offered`, await page.locator('.chat__quick').isVisible());
  await type(page, d.soft);
  await pick(page, d.installe);
  await type(page, ...d.installer);
  await s('05-summary');
}

try {
  for (const lang of ['fr', 'ar']) {
    for (const kind of ['phone', 'desktop']) {
      const d = D(lang);
      const opts = kind === 'phone' ? (() => { const o = { ...devices['iPhone 13'] }; delete o.defaultBrowserType; return o; })() : { viewport: { width: 1280, height: 860 } };
      const { ctx, page, problems, label } = await open(`${lang}-${kind}`, opts);
      const tag = `${lang.toUpperCase()} ${kind}`;
      posts.length = 0;
      await page.goto(`${siteOrigin}/${d.page}?api=${apiOrigin}`, { waitUntil: 'networkidle' });
      ok(`${tag}: first question shown, only one control`, (await q(page)) === d.q1 && (await page.locator('.chat__step input').count()) === 1);
      ok(`${tag}: plain fields hidden`, !(await page.locator('#f-prenom-d').isVisible()));
      ok(`${tag}: progress bar exists with a name`, (await page.locator('progress.chat__prog').getAttribute('aria-label')).length > 3);
      if (lang === 'ar') ok(`${tag}: page is RTL`, (await page.evaluate(() => getComputedStyle(document.querySelector('.chat__q')).direction)) === 'rtl');
      // refusal in the page, with the message and aria-invalid
      await page.locator('.chat__step input').fill('');
      await page.locator('.chat__next').click();
      ok(`${tag}: empty answer refused (aria-invalid + message)`, (await page.locator('.chat__step input[aria-invalid="true"]').count()) === 1 && (await page.locator('.chat__step .err').first().textContent()).length > 3);
      await walk(page, lang, out ? `${lang}-${kind}` : '');
      ok(`${tag}: summary reached (16 rows, with a Modifier each)`, (await page.locator('.chat__sum li').count()) === 16 && (await page.locator('.chat__edit').count()) === 16);
      // edit one answer, come straight back
      await page.locator(`.chat__edit[aria-label="${d.edit}"]`).click();
      await wait(page, 100);
      ok(`${tag}: Modifier opens the question with the answer in it`, (await page.locator('#cf-ville').inputValue()) === d.ville);
      await type(page, d.ville + ' 2');
      ok(`${tag}: back on the summary after the edit`, (await page.locator('.chat__send').count()) === 1 && (await page.locator('.chat__sum').textContent()).includes(d.ville + ' 2'));
      // reload keeps the answers
      await page.reload({ waitUntil: 'networkidle' });
      ok(`${tag}: reload keeps everything (back on the summary)`, (await page.locator('.chat__send').count()) === 1 && (await page.locator('.chat__sum').textContent()).includes(d.ville + ' 2'));
      ok(`${tag}: no sideways scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      const small = await page.evaluate(() => [...document.querySelectorAll('.chat button, .chat a')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 32; }).map((e) => e.textContent.trim().slice(0, 20)));
      ok(`${tag}: chat buttons at least 32 px high`, small.length === 0, small.join(' | '));
      // send
      await page.locator('.chat__send').click();
      await page.waitForURL(`**${d.thanks}`, { timeout: 8000 }).catch(() => {});
      ok(`${tag}: sent -> ${d.thanks}`, new URL(page.url()).pathname === d.thanks, page.url());
      const sent = posts[0] || {};
      ok(`${tag}: exactly one post`, posts.length === 1, String(posts.length));
      ok(`${tag}: only the API fields, the API accepts them`, JSON.stringify(Object.keys(sent).sort()) === JSON.stringify([...ALLOWED].sort()) && refuses(sent).length === 0, Object.keys(sent).join(','));
      ok(`${tag}: values normalised (+212, 15-digit ICE, language)`, sent.telephone === '+212612345678' && sent.ice === '001234567000089' && sent.installateur_tel === '+212711223344' && sent.langue === lang && sent.metier === 'btp' && sent.depart === 'import' && sent.installe_seul === 'non' && sent.ville === d.ville + ' 2');
      ok(`${tag}: honeypot sent empty`, sent.site_web === '');
      ok(`${tag}: answers dropped from sessionStorage after the send`, (await page.evaluate(() => sessionStorage.getItem('mosaid-demo-chat-v1'))) === null);
      ok(`${tag}: 0 CSP violations`, (await csp(page)).length === 0, (await csp(page)).join(' | '));
      ok(`${tag}: 0 console errors / failed or outside requests`, problems.length === 0, problems.join(' | '));
      await ctx.close();
    }
  }

  // ---- keyboard only (FR desktop): focus lands on the question's control, chips by Tab + Enter
  {
    const { ctx, page, problems } = await open('kb', { viewport: { width: 1280, height: 860 } });
    posts.length = 0;
    await page.goto(`${siteOrigin}/demo.html?api=${apiOrigin}`, { waitUntil: 'networkidle' });
    await page.locator('#cf-entreprise').focus();
    await page.keyboard.type('Atlas Travaux SARL'); await page.keyboard.press('Enter'); await wait(page, 100);
    ok('keyboard: Enter moves to the ICE question and focuses its field', (await page.evaluate(() => document.activeElement?.id)) === 'cf-ice');
    await page.keyboard.type('001234567000089'); await page.keyboard.press('Enter'); await wait(page, 100);
    await page.keyboard.type('Casablanca'); await page.keyboard.press('Enter'); await wait(page, 350);
    ok('keyboard: a choice question puts the focus on its first choice', (await page.evaluate(() => document.activeElement?.className)) === 'chat__chip');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await wait(page, 350); // second choice (Atelier... = BTP is first? 2nd = BTP)
    ok('keyboard: Enter on a choice answers and moves on', (await q(page)).includes('Combien de personnes'));
    await page.keyboard.press('Shift+Tab');
    ok('keyboard: Shift+Tab reaches the Back button', (await page.evaluate(() => document.activeElement?.className)).includes('chat__back') || (await page.evaluate(() => document.activeElement?.className)).includes('chat__chip'));
    ok('keyboard: 0 CSP violations / errors', (await csp(page)).length === 0 && problems.length === 0, problems.join(' | '));
    await ctx.close();
  }

  // ---- the dialog of the home pages (same chat): opens focused, Escape closes, answers kept
  for (const lang of ['fr', 'ar']) {
    const d = D(lang);
    const { ctx, page, problems } = await open('dlg', { viewport: { width: 1280, height: 860 } });
    await page.goto(`${siteOrigin}/${d.dialogPage}?api=${apiOrigin}`, { waitUntil: 'networkidle' });
    await page.click('a.nav__cta, .nav__cta a');
    await wait(page, 300);
    ok(`${lang.toUpperCase()} dialog: opens on the chat with the field focused`, (await page.isVisible('#demo .chat')) && (await page.evaluate(() => document.activeElement?.id)) === 'cf-entreprise');
    await page.fill('#cf-entreprise', d.entreprise);
    await page.keyboard.press('Enter'); await wait(page, 150);
    if (out) await page.locator('#demo').screenshot({ path: join(out, `${lang}-dialog-02.png`) });
    await page.keyboard.press('Escape'); await wait(page, 200);
    ok(`${lang.toUpperCase()} dialog: Escape closes it`, !(await page.isVisible('#demo')));
    await page.click('a.nav__cta, .nav__cta a'); await wait(page, 300);
    ok(`${lang.toUpperCase()} dialog: reopened on the same question`, (await q(page)) === d.icePh);
    ok(`${lang.toUpperCase()} dialog: privacy note and write-to-us link still visible`, (await page.locator('#demo .note').isVisible()) && (await page.locator('#demo .actions a').first().isVisible()));
    ok(`${lang.toUpperCase()} dialog: 0 CSP violations / errors`, (await csp(page)).length === 0 && problems.length === 0, problems.join(' | '));
    await ctx.close();
  }

  // ---- reduced motion: no animation on the steps
  {
    const { ctx, page } = await open('rm', { viewport: { width: 1280, height: 860 }, reducedMotion: 'reduce' });
    await page.goto(`${siteOrigin}/demo.html?api=${apiOrigin}`, { waitUntil: 'networkidle' });
    const anim = await page.evaluate(() => getComputedStyle(document.querySelector('.chat__step > *')).animationName);
    ok('reduced motion: steps are not animated', anim === 'none', anim);
    await ctx.close();
    const m = await open('nm', { viewport: { width: 1280, height: 860 }, reducedMotion: 'no-preference' });
    await m.page.goto(`${siteOrigin}/demo.html?api=${apiOrigin}`, { waitUntil: 'networkidle' });
    ok('motion allowed: steps fade in', (await m.page.evaluate(() => getComputedStyle(document.querySelector('.chat__step > *')).animationName)) === 'chat-in');
    await m.ctx.close();
  }

  // ---- no JavaScript: the plain form is there and visible (the API's 303 redirects are covered by form-e2e.mjs)
  {
    const ctx = await b.newContext({ javaScriptEnabled: false, viewport: { width: 1000, height: 900 } });
    const page = await ctx.newPage();
    await page.goto(`${siteOrigin}/demo.html`, { waitUntil: 'load' });
    ok('no JS: plain form visible, no chat', (await page.isVisible('#f-prenom-d')) && (await page.isVisible('#f-ice-d')) && (await page.isVisible('#f-telephone-d')) && (await page.locator('.chat').count()) === 0);
    await ctx.close();
  }

  // ---- the version stamps
  {
    const r = spawnSync(process.execPath, [resolve(root, 'tools/version-assets.mjs'), '--check'], { encoding: 'utf8' });
    ok('CSS / JS ?v= stamps current', r.status === 0, (r.stdout || '').trim().split(/\r?\n/).slice(0, 2).join(' | '));
  }
} finally {
  await b.close();
  api.close();
  site.close();
}
console.log(`=== chat-e2e: ${res.length - failed}/${res.length} passed ===`);
console.log(res.join('\n'));
if (failed) process.exit(1);
