// End-to-end check of the demo request (step-by-step chat of landing/form.js) against a LOCAL API (never production).
// node landing/tools/form-e2e.mjs <site e.g. http://127.0.0.1:4321> <api e.g. http://127.0.0.1:8099> <outDir>
// The API must allow the site origin (PUBLIC_SITE_ORIGINS). With JavaScript the page is pointed at the
// local API by ?api=...; without JavaScript requests to https://api.mosaid.ma are re-sent to the
// local API by the test browser (route.fetch), so nothing ever leaves this computer.
// For the chat itself (CSP, keyboard, both widths, no API needed) see tools/chat-e2e.mjs; this one proves the real API
// accepts what the chat sends, answers "already received" for a duplicate, and keeps the no-JavaScript post working.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium, devices } = require('@playwright/test');
const [site, api, out] = process.argv.slice(2);
const res = [];
const ok = (name, pass, info = '') => res.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`);
const b = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
const stamp = Date.now();

// Plain form (no-JavaScript test only)
const fill = async (p, email, ice = '001234567000089') => {
  const f = (n) => `form[data-demo-form] [name="${n}"]`;
  await p.fill(f('prenom'), 'Salma'); await p.fill(f('nom'), 'Bennani'); await p.fill(f('email'), email);
  await p.selectOption(f('taille'), '11-50'); await p.fill(f('entreprise'), 'Exemple Travaux SARL'); await p.fill(f('ice'), ice);
  await p.fill(f('telephone'), '06 12 34 56 78'); // 1360: required
};

// The chat: answers for a company that starts from zero and installs Mosaid itself
const D = {
  fr: { ville: 'Casablanca', metier: 'BTP', taille: '11 à 50', yes: 'Oui', names: ['Salma', 'Bennani'], role: 'Gérante', tel: '06 12 34 56 78', langue: 'Français', depart: 'Je démarre de zéro', installe: 'Moi-même' },
  ar: { ville: 'الدار البيضاء', metier: 'البناء والأشغال العمومية', taille: 'من 11 إلى 50', yes: 'نعم', names: ['سلمى', 'بناني'], role: 'مسيّرة', tel: '06 12 34 56 78', langue: 'العربية', depart: 'أبدأ من الصفر', installe: 'أنا بنفسي' },
};
async function chatFill(p, lang, email, ice = '001234567000089', from = 'start') {
  const d = D[lang];
  const type = async (...v) => {
    const inputs = p.locator('.chat__step input');
    for (let i = 0; i < v.length; i++) await inputs.nth(i).fill(v[i]);
    await inputs.nth(v.length - 1).press('Enter');
    await p.waitForTimeout(100);
  };
  const pick = async (label) => { await p.waitForTimeout(320); await p.locator('.chat__chip', { hasText: label }).first().click(); await p.waitForTimeout(80); };
  if (from === 'start') { await type('Exemple Travaux SARL'); await type(ice); }
  await type(d.ville);
  await pick(d.metier); await pick(d.taille); await pick(d.yes);
  await type(...d.names); await type(d.role); await pick(d.yes);
  await type(d.tel); await type(email);
  await pick(d.langue); await pick(d.depart); await pick(d.installe);
}
const type1 = async (p, name, ice) => { await p.locator('.chat__step input').fill(name); await p.keyboard.press('Enter'); await p.waitForTimeout(100); await p.locator('.chat__step input').fill(ice); await p.keyboard.press('Enter'); await p.waitForTimeout(100); };
const send = (p) => p.locator('.chat__send').click();

const external = [];
let routed = 0; // requests to api.mosaid.ma answered by the LOCAL API through ctx.route (never sent out)
const watch = (p, intercepted = false) => p.on('request', (r) => { const u = new URL(r.url()); if (intercepted && u.host === 'api.mosaid.ma') return; if (!['127.0.0.1', 'localhost'].includes(u.hostname)) external.push(u.host); });

// 1. French page, desktop, with JavaScript (the dialog of the home page)
let ctx = await b.newContext({ viewport: { width: 1280, height: 860 } });
let p = await ctx.newPage(); watch(p);
await p.goto(`${site}/?api=${api}`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await p.waitForTimeout(300);
ok('FR: dialog opens on the chat', await p.isVisible('#demo #cf-entreprise'));
await p.click('#demo .chat__next'); await p.waitForTimeout(150);
ok('FR: empty answer refused in the page', ((await p.textContent('#chat-err-entreprise')) || '').includes('obligatoire'));
await type1(p, 'Exemple Travaux SARL', '12345');
ok('FR: 5-digit ICE refused in the page', ((await p.textContent('#chat-err-ice')) || '').includes('15 chiffres'));
await p.fill('#cf-ice', '001 234 567 000 089'); await p.keyboard.press('Enter');
await p.waitForTimeout(150);
await chatFill(p, 'fr', `salma.${stamp}@exemple.ma`, undefined, 'ville');
await p.screenshot({ path: `${out}/form-fr-summary.png` });
await send(p);
await p.waitForURL(`${site}/merci.html`, { timeout: 8000 }).catch(() => {});
ok('FR: valid file -> the API answers "received" -> merci.html', p.url() === `${site}/merci.html`, p.url());
// duplicate (same e-mail in capitals + same ICE)
await p.goto(`${site}/?api=${api}`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await p.waitForTimeout(300);
await chatFill(p, 'fr', `SALMA.${stamp}@exemple.ma`);
await send(p);
await p.waitForSelector('#demo .done', { timeout: 8000 }).catch(() => {});
ok('FR: same email + ICE again -> "déjà parvenue"', ((await p.textContent('#demo .done').catch(() => '')) || '').includes('déjà'));
await p.screenshot({ path: `${out}/form-fr-done.png` });
// API down: the answers are kept and the e-mail / WhatsApp fallback shows
await p.goto(`${site}/?api=http://127.0.0.1:9`, { waitUntil: 'networkidle' });
await p.click('.nav__cta a'); await p.waitForTimeout(300);
await chatFill(p, 'fr', `x.${stamp}@exemple.ma`);
await send(p); await p.waitForTimeout(1500);
ok('FR: API unreachable -> clear error, answers kept, e-mail + WhatsApp offered', ((await p.textContent('#demo .chat__msg')) || '').includes('pas abouti') && (await p.isVisible('#demo .chat__sum')) && (await p.locator('#demo .form__fallback a').count()) === 2);
await ctx.close();

// 2. Arabic page, phone, with JavaScript
const o = { ...devices['iPhone 13'] }; delete o.defaultBrowserType;
ctx = await b.newContext(o);
p = await ctx.newPage(); watch(p);
await p.goto(`${site}/ar-demo.html?api=${api}`, { waitUntil: 'networkidle' });
ok('AR: first question in Arabic', ((await p.textContent('#chat-q')) || '').trim() === 'ما اسم مقاولتك؟');
await p.click('.chat__next'); await p.waitForTimeout(150);
ok('AR: field error in Arabic', ((await p.textContent('#chat-err-entreprise')) || '').includes('إلزامي'));
await chatFill(p, 'ar', `ar.${stamp}@exemple.ma`);
await p.screenshot({ path: `${out}/form-ar-summary.png` });
await send(p);
await p.waitForURL(`${site}/ar-merci.html`, { timeout: 8000 }).catch(() => {});
ok('AR: valid file -> ar-merci.html', p.url() === `${site}/ar-merci.html`, p.url());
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
