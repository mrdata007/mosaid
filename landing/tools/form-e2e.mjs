// End-to-end check of the "Parlez à notre équipe" form against a LOCAL API (never production).
// node landing/tools/form-e2e.mjs <site e.g. http://127.0.0.1:4321> <api e.g. http://127.0.0.1:8099> <outDir>
// The API must allow the site origin (PUBLIC_SITE_ORIGINS). With JavaScript the page is pointed at the
// local API by ?api=...; without JavaScript requests to https://api.mosaid.ma are re-sent to the
// local API by the test browser (route.fetch), so nothing ever leaves this computer.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium, devices } = require('@playwright/test');
const [site, api, out] = process.argv.slice(2);
const res = [];
const ok = (name, pass, info = '') => res.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`);
const b = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
const stamp = Date.now();
const fill = async (p, email, ice = '001234567000089') => {
  const f = (n) => `form[data-demo-form] [name="${n}"]`;
  await p.fill(f('prenom'), 'Salma'); await p.fill(f('nom'), 'Bennani'); await p.fill(f('email'), email);
  await p.selectOption(f('taille'), '11-50'); await p.fill(f('entreprise'), 'Exemple Travaux SARL'); await p.fill(f('ice'), ice);
  await p.fill(f('telephone'), '06 12 34 56 78'); // 1360: required
};
const external = [];
let routed = 0; // requests to api.mosaid.ma answered by the LOCAL API through ctx.route (never sent out)
const watch = (p, intercepted = false) => p.on('request', (r) => { const u = new URL(r.url()); if (intercepted && u.host === 'api.mosaid.ma') return; if (!['127.0.0.1', 'localhost'].includes(u.hostname)) external.push(u.host); });

// 1. French page, desktop, with JavaScript
let ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
let p = await ctx.newPage(); watch(p);
await p.goto(`${site}/?api=${api}`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await p.waitForTimeout(300);
ok('FR: dialog opens with the form', await p.isVisible('#demo #f-prenom'));
ok('FR: title', (await p.textContent('#demo-title')).trim() === 'Demandez vos 30 jours d’essai');
await p.click('#demo button[type=submit]'); await p.waitForTimeout(200);
const invalid = await p.$$eval('#demo [aria-invalid="true"]', (e) => e.map((x) => x.name));
ok('FR: empty submit marks the 6 required fields', invalid.length === 6, invalid.join(','));
await fill(p, `salma.${stamp}@exemple.ma`, '12345');
await p.click('#demo button[type=submit]'); await p.waitForTimeout(200);
ok('FR: 5-digit ICE refused in the page', (await p.textContent('#err-ice')).includes('15 chiffres'));
await p.screenshot({ path: `${out}/form-fr-errors.png` });
await p.fill('#f-ice', '001 234 567 000 089');
await p.click('#demo button[type=submit]');
await p.waitForSelector('#demo .done', { timeout: 8000 }).catch(() => {});
ok('FR: valid form -> "Merci, c’est bien reçu."', ((await p.textContent('#demo .done').catch(() => '')) || '').includes('bien reçu'));
await p.screenshot({ path: `${out}/form-fr-done.png` });
// duplicate
await p.goto(`${site}/?api=${api}`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await fill(p, `SALMA.${stamp}@exemple.ma`);
await p.click('#demo button[type=submit]');
await p.waitForSelector('#demo .done', { timeout: 8000 }).catch(() => {});
ok('FR: same email + ICE again -> "déjà parvenue"', ((await p.textContent('#demo .done').catch(() => '')) || '').includes('déjà'));
// server-side field error shown in the page (email the browser regex lets through but the API refuses is hard; use the API down case instead)
await p.goto(`${site}/?api=http://127.0.0.1:9`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await fill(p, `x.${stamp}@exemple.ma`);
await p.click('#demo button[type=submit]'); await p.waitForTimeout(1500);
ok('FR: API unreachable -> clear error, form kept', ((await p.textContent('#demo .form__msg')) || '').includes("n'a pas abouti") && (await p.isVisible('#f-prenom')));
await ctx.close();

// 2. Arabic page, phone, with JavaScript
const o = { ...devices['iPhone 13'] }; delete o.defaultBrowserType;
ctx = await b.newContext(o);
p = await ctx.newPage(); watch(p);
await p.goto(`${site}/ar.html?api=${api}`, { waitUntil: 'networkidle' });
await p.click('.hero__cta'); await p.waitForTimeout(300);
ok('AR: dialog title in Arabic', (await p.textContent('#demo-title')).trim() === 'اطلب تجربتك المجانية لمدة 30 يوماً');
await p.click('#demo button[type=submit]'); await p.waitForTimeout(200);
ok('AR: field error in Arabic', ((await p.textContent('#err-prenom')) || '').includes('إلزامي'));
await fill(p, `ar.${stamp}@exemple.ma`);
ok('AR: fixed fields lose their red mark at once', (await p.$$eval('#demo [aria-invalid="true"]', (e) => e.length)) === 0);
await p.screenshot({ path: `${out}/form-ar-filled.png` });
await p.click('#demo button[type=submit]');
await p.waitForSelector('#demo .done', { timeout: 8000 }).catch(() => {});
ok('AR: success text in Arabic', ((await p.textContent('#demo .done').catch(() => '')) || '').includes('توصّلنا'));
await p.screenshot({ path: `${out}/form-ar-done.png` });
ok('AR phone: no sideways scroll', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
await ctx.close();

// 3. demo.html WITHOUT JavaScript: a plain form post, the API redirects back
ctx = await b.newContext({ javaScriptEnabled: false, viewport: { width: 1000, height: 900 } });
await ctx.route('https://api.mosaid.ma/**', async (route) => {
  const r = route.request();
  routed++;
  const resp = await route.fetch({ url: api + new URL(r.url()).pathname, maxRedirects: 0 });
  await route.fulfill({ response: resp });
});
p = await ctx.newPage(); watch(p, true);
await p.goto(`${site}/demo.html`, { waitUntil: 'load' });
await fill(p, `nojs.${stamp}@exemple.ma`);
await Promise.all([p.waitForNavigation({ timeout: 10000 }).catch(() => {}), p.click('button[type=submit]')]);
ok('no JS: success -> demande-recue.html', p.url() === `${site}/demande-recue.html`, p.url());
ok('no JS: thank-you text', ((await p.textContent('main')) || '').includes('bien reçu'));
await p.goto(`${site}/demo.html`, { waitUntil: 'load' });
await fill(p, `nojs.${stamp}@exemple.ma`);
await Promise.all([p.waitForNavigation({ timeout: 10000 }).catch(() => {}), p.click('button[type=submit]')]);
ok('no JS: duplicate -> "déjà parvenue" shown', p.url().endsWith('#deja') && (await p.isVisible('#deja')) && !(await p.isVisible('.first')), p.url());
await p.goto(`${site}/demo.html`, { waitUntil: 'load' });
await fill(p, 'nojs@local'); // passes the browser's email check, refused by the API (no dot in the domain)
await Promise.all([p.waitForNavigation({ timeout: 10000 }).catch(() => {}), p.click('button[type=submit]')]);
ok('no JS: refused value -> back to the form with the error message', p.url().includes('#erreur-invalid_input') && (await p.isVisible('#erreur-invalid_input')), p.url());
await p.screenshot({ path: `${out}/form-nojs-error.png` });
await ctx.close();

ok('nothing sent to any outside host', external.length === 0, [...new Set(external)].join(','));
ok('no-JS posts were answered by the local API', routed === 3, String(routed));
console.log(res.join('\n'));
await b.close();
