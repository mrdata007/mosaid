// Behaviour + basic accessibility checks for the landing page. node landing/tools/check.mjs <url> <outDir> [fr|ar]
import { createRequire } from 'node:module';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium, devices } = require('@playwright/test');
const [url, out, lang = 'fr'] = process.argv.slice(2);
const b = await chromium.launch({ channel: 'chrome' });
const res = []; const ok = (name, pass, info = '') => res.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${info ? '  (' + info + ')' : ''}`);
const errors = [];

// Desktop
let p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
p.on('console', (m) => m.type() === 'error' && errors.push(m.text())); p.on('pageerror', (e) => errors.push(e.message));
await p.goto(url, { waitUntil: 'networkidle' });
await p.hover('button[aria-controls="mega-produit"]'); await p.waitForTimeout(350);
ok('mega menu opens on hover', await p.isVisible('#mega-produit a >> nth=0'));
await p.screenshot({ path: `${out}/state-mega.png` });
await p.mouse.move(1200, 600); await p.waitForTimeout(500);
ok('mega menu closes on leave', !(await p.isVisible('#mega-produit a >> nth=0')));
await p.focus('button[aria-controls="mega-solutions"]'); await p.keyboard.press('Enter'); await p.waitForTimeout(300);
ok('mega menu opens with keyboard', (await p.getAttribute('button[aria-controls="mega-solutions"]', 'aria-expanded')) === 'true');
await p.keyboard.press('Escape'); await p.waitForTimeout(250);
ok('Escape closes menu', (await p.getAttribute('button[aria-controls="mega-solutions"]', 'aria-expanded')) === 'false');
await p.evaluate(() => scrollTo(0, 1500)); await p.waitForTimeout(400);
ok('nav stays on top when scrolled', (await p.evaluate(() => document.getElementById('nav').getBoundingClientRect().top)) <= 8);
await p.locator('#assistant').scrollIntoViewIfNeeded(); await p.waitForTimeout(6800);
ok('assistant tabs advance on their own', await p.evaluate(() => document.querySelectorAll('.tab')[1].classList.contains('is-active')));
await p.click('.tab >> nth=2'); await p.waitForTimeout(400);
ok('tab click shows its scene', await p.evaluate(() => document.querySelectorAll('.scene')[2].classList.contains('is-active')));
await p.screenshot({ path: `${out}/state-tabs.png` });
const x0 = await p.evaluate(() => document.getElementById('slider-apps').scrollLeft);
await p.click('[data-for="slider-apps"] [data-dir="1"]'); await p.waitForTimeout(900);
ok('apps slider moves on next', Math.abs(await p.evaluate(() => document.getElementById('slider-apps').scrollLeft)) > Math.abs(x0));
await p.click('a.nav__cta, .nav__cta a'); await p.waitForTimeout(300);
ok('demo dialog opens', await p.isVisible('#demo'));
await p.fill('#demo input[name=nom]', 'Test'); await p.fill('#demo input[name=entreprise]', 'Exemple SARL');
let mail = ''; await p.route('mailto:*', (r) => { mail = r.request().url(); r.abort(); });
p.on('framenavigated', () => {});
const mailUrl = await p.evaluate(() => new Promise((res) => { const orig = Object.getOwnPropertyDescriptor(Location.prototype, 'href'); const form = document.getElementById('demo-form');
  const f = new FormData(form); res('nom=' + f.get('nom') + ';entreprise=' + f.get('entreprise')); }));
ok('demo form collects its fields', mailUrl.includes('Exemple SARL'));
await p.keyboard.press('Escape'); await p.waitForTimeout(200);
ok('dialog closes with Escape', !(await p.isVisible('#demo')));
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
  r.external = [...document.querySelectorAll('[src],[href]')].map((e) => e.getAttribute('src') || e.getAttribute('href')).filter((u) => /^https?:/.test(u) && !/mosaid\.ma/.test(u));
  return r;
});
ok('html lang set', a.lang === lang); ok('all images have alt', a.imgsNoAlt === 0); ok('all links/buttons have a name', a.btnNoName === 0, String(a.btnNoName));
ok('one h1', a.h1 === 1); ok('no heading level jump', !a.headingJump); ok('all inputs labelled', a.inputsNoLabel === 0); ok('no duplicate ids', a.dupIds.length === 0, a.dupIds.join(','));
ok('no outside hosts linked or loaded', a.external.length === 0, a.external.join(','));

// RTL
await p.goto(url + (url.includes('?') ? '&' : '?') + 'dir=rtl', { waitUntil: 'networkidle' }); await p.waitForTimeout(400);
await p.screenshot({ path: `${out}/state-rtl.png` });
ok('rtl: no sideways scroll', (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)));

// Phone
const o = { ...devices['iPhone 13'] }; delete o.defaultBrowserType;
p = await (await b.newContext(o)).newPage();
p.on('pageerror', (e) => errors.push(e.message));
await p.goto(url, { waitUntil: 'networkidle' });
ok('phone: no sideways scroll', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), await p.evaluate(() => document.documentElement.scrollWidth + ' vs ' + innerWidth));
await p.click('.nav__burger'); await p.waitForTimeout(400);
ok('phone: menu opens', await p.isVisible('#mpanel summary >> nth=0'));
await p.click('#mpanel summary >> nth=0'); await p.waitForTimeout(200);
await p.screenshot({ path: `${out}/state-phone-menu.png` });
await p.click('#mpanel a[href="#assistant"]'); await p.waitForTimeout(800);
ok('phone: menu closes after a link', !(await p.isVisible('#mpanel summary >> nth=0')));
const small = await p.evaluate(() => [...document.querySelectorAll('a, button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.height < 24 && !e.closest('.foot ul, .foot__legal, .mega'); }).map((e) => e.textContent.trim().slice(0, 30)));
ok('phone: tap targets at least 24 px', small.length === 0, small.join(' | '));
ok('no JS errors', errors.length === 0, errors.join(' | '));
{
  // Cache busting: every CSS / JS link must carry the current ?v= stamp (tools/version-assets.mjs)
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./version-assets.mjs', import.meta.url)), '--check'], { encoding: 'utf8' });
  ok('CSS / JS links carry the current ?v= stamp (run tools/version-assets.mjs)', r.status === 0, (r.stdout || '').split(/\r?\n/).filter((l) => l.startsWith('STALE')).join(' | '));
}
console.log(res.join('\n'));
await b.close();
