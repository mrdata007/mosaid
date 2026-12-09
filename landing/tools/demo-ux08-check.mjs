// Focused Playwright verification for UX-08: condensed 3-step demo form on landing/demo.html & landing/ar-demo.html.
// Usage:
//   node landing/tools/demo-ux08-check.mjs [--shots <dir>]
// Serves landing/ with the production CSP from deploy/caddy/Caddyfile and mocks POST /v1/public/demo-request
// using the exact DemoRequestSchema rules from api/src/public/demo-request.ts.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const root = resolve(import.meta.dirname, '..');
const shotsIdx = process.argv.indexOf('--shots');
const shotsDir = shotsIdx !== -1 && process.argv[shotsIdx + 1] ? resolve(process.argv[shotsIdx + 1]) : '';
if (shotsDir) mkdirSync(shotsDir, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.json': 'application/json; charset=utf-8',
};

const results = [];
let failed = 0;
const ok = (name, pass, info = '') => {
  if (!pass) failed++;
  results.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? `  (${info})` : ''}`);
};

// ---- Mock API matching api/src/public/demo-request.ts (DemoRequestSchema)
const ALLOWED = [
  'prenom', 'nom', 'email', 'taille', 'entreprise', 'ice', 'role', 'source',
  'telephone', 'ville', 'metier', 'tva', 'langue', 'depart', 'import_depuis',
  'gerant', 'installe_seul', 'installateur_nom', 'installateur_tel', 'site_web', 'js',
];
const EMAIL_RE = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

function validatePayload(d) {
  const bad = new Set();
  for (const k of Object.keys(d)) if (!ALLOWED.includes(k)) bad.add(`unknown:${k}`);
  const len = (k, min, max) => {
    const v = (d[k] ?? '').trim();
    if (v.length < min || v.length > max) bad.add(k);
  };
  len('prenom', 1, 80);
  len('nom', 1, 80);
  len('entreprise', 2, 160);
  const emailNorm = (d.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(emailNorm) || emailNorm.endsWith('.invalid')) bad.add('email');
  if (!['1-10', '11-50', '51-200', '200+'].includes(d.taille ?? '')) bad.add('taille');
  if (!/^[0-9]{15}$/.test(d.ice ?? '') || d.ice === '000000000000000') bad.add('ice');
  if (d.telephone && !/^\+[1-9][0-9]{7,14}$/.test(d.telephone)) bad.add('telephone');
  if (d.ville && (d.ville.length > 80 || /[\u0000-\u001f\u007f]/.test(d.ville))) bad.add('ville');
  if (d.source && d.source.length > 200) bad.add('source');
  if (d.metier && !['negoce', 'btp', 'atelier', 'services', 'autre'].includes(d.metier)) bad.add('metier');
  if (d.langue && !['fr', 'ar'].includes(d.langue)) bad.add('langue');
  return [...bad].sort();
}

let siteOrigin = '';
let mockMode = 'ok'; // 'ok' | 'dup' | '500'
const posts = [];

const apiServer = createServer((req, rsp) => {
  const cors = {
    'access-control-allow-origin': siteOrigin,
    vary: 'Origin',
    'cache-control': 'no-store',
    'content-type': 'application/json',
  };
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    const d = Object.fromEntries(new URLSearchParams(raw));
    posts.push({ path: req.url, body: d });
    if (mockMode === '500') {
      rsp.writeHead(500, cors);
      rsp.end(JSON.stringify({ code: 'internal' }));
      return;
    }
    const bad = validatePayload(d);
    if (bad.length) {
      rsp.writeHead(400, cors);
      rsp.end(JSON.stringify({ code: 'invalid_input', fields: bad }));
      return;
    }
    rsp.writeHead(200, cors);
    rsp.end(JSON.stringify({ ok: true, status: mockMode === 'dup' ? 'already_received' : 'received' }));
  });
});
await new Promise((r) => apiServer.listen(0, '127.0.0.1', r));
const apiOrigin = `http://127.0.0.1:${apiServer.address().port}`;

// ---- Static site server with production CSP from deploy/caddy/Caddyfile
const caddy = readFileSync(resolve(root, '../deploy/caddy/Caddyfile'), 'utf8');
const cspMatch = /Content-Security-Policy "(default-src 'self'; img-src 'self' data: https:\/\/www\.googletagmanager[^"]+)"/.exec(caddy);
if (!cspMatch) throw new Error('Public site CSP not found in deploy/caddy/Caddyfile');
const CSP = cspMatch[1].replaceAll('https://{$API_DOMAIN}', apiOrigin);

const siteServer = createServer((req, rsp) => {
  const p = (req.url || '/').split('?')[0];
  const full = normalize(join(root, p === '/' ? 'index.html' : p.replace(/^\/+/, '')));
  if (!full.startsWith(root)) { rsp.writeHead(403); rsp.end(); return; }
  try {
    const st = statSync(full);
    const file = st.isDirectory() ? join(full, 'index.html') : full;
    rsp.writeHead(200, {
      'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'content-security-policy': CSP,
    });
    rsp.end(readFileSync(file));
  } catch {
    rsp.writeHead(404);
    rsp.end('Not found');
  }
});
await new Promise((r) => siteServer.listen(0, '127.0.0.1', r));
siteOrigin = `http://127.0.0.1:${siteServer.address().port}`;

// ---- Static checks on HTML & JS files
const arHtml = readFileSync(join(root, 'ar-demo.html'), 'utf8');
const frHtml = readFileSync(join(root, 'demo.html'), 'utf8');
const demoJs = readFileSync(join(root, 'demo-form.js'), 'utf8');
ok('static AR: 0 occurrences of "وICE" (missing space)', !arHtml.includes('وICE'));
ok('static AR: "و ICE" properly spaced with <bdi dir="ltr">', arHtml.includes('و <bdi dir="ltr">ICE</bdi>'));
ok('static AR: Mosaid wrapped in <bdi> in privacy note', /<p class="note">[\s\S]*?<bdi[^>]*>Mosaid<\/bdi>/.test(arHtml));
ok('static AR: email wrapped in <bdi dir="ltr">', arHtml.includes('<bdi dir="ltr">contact@mosaid.ma</bdi>'));
ok('static FR & AR: no stale form.js references', !frHtml.includes('form.js') || frHtml.includes('demo-form.js') && !/(?<![a-z-])form\.js/.test(frHtml) && !/(?<![a-z-])form\.js/.test(arHtml));
ok('static demo-form.js: zero synthetic no-email.invalid or fake ICE fallback', !demoJs.includes('no-email.invalid') && !/\|\|\s*['"]000000000000000['"]/.test(demoJs));
ok('static FR & AR: no CNDP / certification claims', !/\b(CNDP|certifi[ée]|certification|homologu[ée]|agr[ée]{2}\s+DGI)\b/i.test(frHtml + arHtml));

let browser;
try {
  browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
} catch {
  browser = await chromium.launch();
}

async function openContext(viewport) {
  const ctx = await browser.newContext({ viewport });
  const problems = [];
  await ctx.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => problems.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !r.url().startsWith('data:')) {
      problems.push(`outside host: ${u.host}`);
    }
  });
  return { ctx, page, problems };
}

async function checkVisibleButtons44(page, label) {
  const small = await page.evaluate(() => {
    const sel = 'button, .btn, .demo-lang, .chat__chip, .chat__back, .ck .btn';
    return [...document.querySelectorAll(sel)]
      .filter((el) => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.height < 43.5;
      })
      .map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${el.textContent.trim().slice(0, 28)}" (${Math.round(el.getBoundingClientRect().height)}px)`);
  });
  ok(`${label}: all visible buttons >= 44px tall`, small.length === 0, small.join(' | '));
}

async function checkOverflow(page, label) {
  const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  ok(`${label}: 0 horizontal overflow`, sw <= iw + 1, `${sw} vs ${iw}`);
}

const PAGES = [
  {
    lang: 'fr',
    file: 'demo.html',
    thanks: '/merci.html',
    dir: 'ltr',
    entreprise: 'Atlas Travaux SARL',
    tradeLabel: 'BTP',
    ville: 'Casablanca',
    ice: '001 234 567 000 089',
    prenom: 'Salma',
    nom: 'Bennani',
    tel: '06 12 34 56 78',
    email: 'salma@atlas-travaux.ma',
  },
  {
    lang: 'ar',
    file: 'ar-demo.html',
    thanks: '/ar-merci.html',
    dir: 'rtl',
    entreprise: 'شركة الأطلس للأشغال',
    tradeLabel: 'البناء والأشغال العمومية',
    ville: 'الدار البيضاء',
    ice: '001 234 567 000 089',
    prenom: 'سلمى',
    nom: 'بناني',
    tel: '06 12 34 56 78',
    email: 'salma@atlas-travaux.ma',
  },
];

const VIEWPORTS = [
  { name: '360x800', width: 360, height: 800, size: '11-50', withTrade: false },
  { name: '1440x900', width: 1440, height: 900, size: '51-200', withTrade: true },
];

try {
  for (const cfg of PAGES) {
    for (const vp of VIEWPORTS) {
      const tag = `${cfg.lang.toUpperCase()} ${vp.name}`;
      const { ctx, page, problems } = await openContext({ width: vp.width, height: vp.height });
      posts.length = 0;
      mockMode = 'ok';

      await page.goto(`${siteOrigin}/${cfg.file}?api=${apiOrigin}`, { waitUntil: 'networkidle' });
      await page.waitForSelector('.chat__prog');

      // Step count <= 4 and never 1 / 14
      const progInfo = await page.evaluate(() => ({
        max: Number(document.querySelector('progress.chat__prog')?.getAttribute('max') || 0),
        count: (document.querySelector('.chat__count')?.textContent || '').trim(),
      }));
      ok(`${tag}: <= 4 steps (1 / 3, never 1 / 14)`, progInfo.max >= 1 && progInfo.max <= 4 && progInfo.count === '1 / 3', JSON.stringify(progInfo));

      // Instant WhatsApp shortcut visible
      const waVisible = await page.locator('a[data-cta="whatsapp"][href*="wa.me/212660904166"]').first().isVisible();
      ok(`${tag}: instant WhatsApp shortcut visible`, waVisible);

      // Step 1 checks (including visible cookie banner at 360px!)
      await checkOverflow(page, `${tag} step 1`);
      if (vp.width === 360) await checkVisibleButtons44(page, `${tag} step 1 (with cookie bar)`);
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `ux08-${cfg.lang}-${vp.name}-step1.png`), fullPage: true });

      // Dismiss cookie bar so step navigation screenshots are unobstructed
      const refuseBtn = page.locator('.ck .btn--ghost');
      if (await refuseBtn.count()) await refuseBtn.first().click();

      // AR bidi & spacing checks
      if (cfg.lang === 'ar') {
        const arCheck = await page.evaluate(() => {
          const text = document.body.innerText || '';
          const noteBdi = [...document.querySelectorAll('p.note bdi')].map((b) => ({ text: b.textContent, dir: b.dir }));
          const ghostBdi = [...document.querySelectorAll('.actions a.btn--ghost bdi')].map((b) => ({ text: b.textContent, dir: b.dir }));
          return {
            hasTypo: text.includes('وICE'),
            dir: document.documentElement.dir,
            noteHasMosaidBdi: noteBdi.some((b) => b.text === 'Mosaid'),
            noteHasEmailLtr: noteBdi.some((b) => b.text === 'contact@mosaid.ma' && b.dir === 'ltr'),
            ghostHasEmailLtr: ghostBdi.some((b) => b.text === 'contact@mosaid.ma' && b.dir === 'ltr'),
          };
        });
        ok(`${tag}: 0 occurrences of "وICE" in rendered text`, !arCheck.hasTypo);
        ok(`${tag}: RTL dir + <bdi> around Mosaid & dir="ltr" around email`,
          arCheck.dir === 'rtl' && arCheck.noteHasMosaidBdi && arCheck.noteHasEmailLtr && arCheck.ghostHasEmailLtr,
          JSON.stringify(arCheck));
      }

      // Step 1 validation: missing company & missing taille both refused
      await page.click('.chat__next');
      ok(`${tag}: empty company & missing size flagged (aria-invalid)`,
        (await page.locator('#cf-entreprise[aria-invalid="true"]').count()) === 1
        && (await page.locator('#cf-taille[aria-invalid="true"]').count()) === 1);

      // Fill Step 1: Company + required Size chip + optional Activity
      await page.fill('#cf-entreprise', cfg.entreprise);
      await page.locator(`.chat__chip[data-size="${vp.size}"]`).click();
      if (vp.withTrade) {
        await page.locator('.chat__chip', { hasText: cfg.tradeLabel }).click();
      }
      await page.click('.chat__next');
      await page.waitForSelector('#cf-ville');

      const count2 = (await page.textContent('.chat__count') || '').trim();
      ok(`${tag}: step 2 shows 2 / 3`, count2 === '2 / 3', count2);
      await checkOverflow(page, `${tag} step 2`);
      if (vp.width === 360) await checkVisibleButtons44(page, `${tag} step 2`);

      // Step 2 validation: missing ICE refused
      await page.fill('#cf-ville', cfg.ville);
      await page.click('.chat__next');
      ok(`${tag}: missing 15-digit ICE refused (aria-invalid)`, (await page.locator('#cf-ice[aria-invalid="true"]').count()) === 1);

      // Fill required 15-digit ICE & continue
      await page.fill('#cf-ice', cfg.ice);
      if (shotsDir && vp.width === 360) await page.screenshot({ path: join(shotsDir, `ux08-${cfg.lang}-${vp.name}-step2.png`), fullPage: true });
      await page.click('.chat__next');
      await page.waitForSelector('#cf-prenom');

      const count3 = (await page.textContent('.chat__count') || '').trim();
      ok(`${tag}: step 3 shows 3 / 3`, count3 === '3 / 3', count3);
      await checkOverflow(page, `${tag} step 3`);
      if (vp.width === 360) await checkVisibleButtons44(page, `${tag} step 3`);

      // Check dir="ltr" on phone and email inputs in AR
      if (cfg.lang === 'ar') {
        const dirs = await page.evaluate(() => ({
          tel: document.getElementById('cf-telephone')?.dir,
          email: document.getElementById('cf-email')?.dir,
        }));
        ok(`${tag}: phone & email inputs have dir="ltr"`, dirs.tel === 'ltr' && dirs.email === 'ltr', JSON.stringify(dirs));
      }

      // Step 3 validation: missing email refused
      await page.fill('#cf-prenom', cfg.prenom);
      await page.fill('#cf-nom', cfg.nom);
      await page.fill('#cf-telephone', cfg.tel);
      await page.click('.chat__send');
      ok(`${tag}: missing required email refused (aria-invalid)`, (await page.locator('#cf-email[aria-invalid="true"]').count()) === 1);

      // Fill required email & submit
      await page.fill('#cf-email', cfg.email);
      if (shotsDir) await page.screenshot({ path: join(shotsDir, `ux08-${cfg.lang}-${vp.name}-step3.png`), fullPage: true });
      await page.click('.chat__send');
      await page.waitForURL(`**${cfg.thanks}`, { timeout: 8000 }).catch(() => {});

      ok(`${tag}: submitted -> ${cfg.thanks}`, new URL(page.url()).pathname === cfg.thanks, page.url());
      ok(`${tag}: exactly 1 POST to /v1/public/demo-request`, posts.length === 1 && posts[0].path === '/v1/public/demo-request', JSON.stringify(posts.map((p) => p.path)));
      const sent = posts[0]?.body || {};
      const badFields = validatePayload(sent);
      ok(`${tag}: payload passes API DemoRequestSchema`, badFields.length === 0, badFields.join(','));
      ok(`${tag}: real required email, ICE, selected taille, no fake defaults`,
        sent.entreprise === cfg.entreprise
        && sent.taille === vp.size
        && sent.ville === cfg.ville
        && sent.ice === '001234567000089'
        && sent.ice !== '000000000000000'
        && sent.prenom === cfg.prenom
        && sent.nom === cfg.nom
        && sent.telephone === '+212612345678'
        && sent.email === cfg.email
        && !sent.email.includes('no-email.invalid')
        && sent.langue === cfg.lang
        && sent.site_web === ''
        && sent.js === '1'
        && (vp.withTrade ? sent.metier === 'btp' : sent.metier === undefined),
        JSON.stringify(sent));
      ok(`${tag}: sessionStorage cleared after submit`, (await page.evaluate(() => sessionStorage.getItem('mosaid-demo-short-v1'))) === null);

      const cspViolations = await page.evaluate(() => window.__csp || []);
      ok(`${tag}: 0 CSP violations`, cspViolations.length === 0, cspViolations.join(' | '));
      ok(`${tag}: 0 console/page/network errors`, problems.length === 0, problems.join(' | '));
      await ctx.close();
    }
  }

  // ---- Duplicate & API-down fallback checks (FR 360px)
  for (const mode of ['dup', '500']) {
    const { ctx, page, problems } = await openContext({ width: 360, height: 800 });
    posts.length = 0;
    mockMode = mode;
    await page.goto(`${siteOrigin}/demo.html?api=${apiOrigin}`, { waitUntil: 'networkidle' });
    const refuse = page.locator('.ck .btn--ghost');
    if (await refuse.count()) await refuse.first().click();
    await page.fill('#cf-entreprise', 'Atlas Travaux SARL');
    await page.locator('.chat__chip[data-size="11-50"]').click();
    await page.click('.chat__next');
    await page.fill('#cf-ville', 'Casablanca');
    await page.fill('#cf-ice', '001234567000089');
    await page.click('.chat__next');
    await page.fill('#cf-prenom', 'Salma');
    await page.fill('#cf-nom', 'Bennani');
    await page.fill('#cf-telephone', '06 12 34 56 78');
    await page.fill('#cf-email', 'salma@atlas-travaux.ma');
    await page.click('.chat__send');
    if (mode === 'dup') {
      await page.waitForSelector('.done', { timeout: 5000 });
      ok('FR 360px duplicate: shows already_received without redirect', (await page.textContent('.done') || '').includes('déjà parvenue'));
    } else {
      await page.waitForSelector('.form__fallback a', { timeout: 5000 });
      await checkVisibleButtons44(page, 'FR 360px error fallback');
      ok('FR 360px 500 fallback: offers email + WhatsApp & keeps answers', (await page.locator('.form__fallback a').count()) === 2 && (await page.inputValue('#cf-telephone')) === '06 12 34 56 78');
    }
    ok(`FR 360px ${mode}: 0 unexpected errors`, problems.filter((p) => !p.includes('status of 500')).length === 0, problems.join(' | '));
    await ctx.close();
  }

  // ---- No-JS fallback check
  {
    const ctx = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 360, height: 800 } });
    const page = await ctx.newPage();
    await page.goto(`${siteOrigin}/demo.html`, { waitUntil: 'load' });
    ok('no JS: plain form, honeypot, and WhatsApp shortcut visible',
      (await page.isVisible('#f-prenom-d'))
      && (await page.isVisible('#f-telephone-d'))
      && (await page.locator('input[name="site_web"]').count()) === 1
      && (await page.locator('a[data-cta="whatsapp"]').first().isVisible()));
    await ctx.close();
  }

  // ---- Asset version stamps
  {
    const r = spawnSync(process.execPath, [resolve(root, 'tools/version-assets.mjs'), '--check'], { encoding: 'utf8' });
    ok('version-assets --check passes', r.status === 0, (r.stdout || '').trim());
  }
} finally {
  await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  apiServer.closeAllConnections?.();
  siteServer.closeAllConnections?.();
  apiServer.close();
  siteServer.close();
}

console.log(`=== demo-ux08-check: ${results.length - failed}/${results.length} passed ===`);
console.log(results.join('\n'));
process.exit(failed ? 1 : 0);
