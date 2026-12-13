// Click-through demo end to end: FR + AR, phone + desktop, all 4 stories, strict CSP, no console errors.
// Usage: node landing/tools/tour-e2e.mjs <outDir> [--stub]
//   --stub  answers story-N.json with demo-tour/story-stub.json (engine test before the real stories exist)
// Needs Playwright: web/node_modules (or set PW_REQUIRE_FROM to a package.json that can resolve @playwright/test).
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';

const req = createRequire(process.env.PW_REQUIRE_FROM || new URL('../../web/package.json', import.meta.url));
const { chromium, devices } = req('@playwright/test');

const out = resolve(process.argv[2] || 'landing/.ref/tour');
const stub = process.argv.includes('--stub');
mkdirSync(out, { recursive: true });

// Same as the site block in deploy/caddy/Caddyfile, without the Google tag hosts (no network in tests).
const CSP = "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self' 'sha256-Du+OJKJSbdUgz5nrHeWWINvez6XKDDU/tyj/5c2uvwo='; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.mp4': 'video/mp4' };
const root = resolve(import.meta.dirname, '..');
const server = createServer((rq, rs) => {
  let p = decodeURIComponent(rq.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = normalize(join(root, p));
  if (!f.startsWith(root) || !existsSync(f)) { rs.writeHead(404); rs.end('nf'); return; }
  rs.writeHead(200, { 'content-type': MIME[extname(f)] || 'application/octet-stream', 'content-security-policy': CSP });
  rs.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
let fails = 0;
const log = (ok, m) => { if (!ok) fails++; console.log((ok ? 'ok   ' : 'FAIL ') + m); };

for (const lang of ['fr', 'ar']) {
  for (const vp of ['phone', 'desktop']) {
    const ctx = await browser.newContext(vp === 'phone' ? { ...devices['Pixel 5'], viewport: { width: 360, height: 740 } } : { viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(() => { window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective + ' ' + e.blockedURI)); });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    page.on('pageerror', (e) => errs.push(String(e)));
    if (stub) await page.route(/demo-tour\/story-\d\.json/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: readFileSync(join(root, 'demo-tour/story-stub.json')) }));
    await page.goto(`${base}/${lang === 'ar' ? 'ar.html' : 'index.html'}`, { waitUntil: 'load' });
    if (await page.locator('.ck .btn--ghost').count()) await page.locator('.ck .btn--ghost').click(); // cookie bar off the screenshots
    await page.locator('#demo-tour').scrollIntoViewIfNeeded();
    for (let n = 1; n <= 4; n++) {
      const tag = `${lang}-${vp}-s${n}`;
      await page.locator(`.tour-tab[data-story="${n}"]`).click();
      await page.waitForSelector('.tour-hot', { timeout: 5000 });
      await page.locator('#demo-tour').scrollIntoViewIfNeeded();
      const w = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      log(w <= 0, `${tag} no horizontal overflow (${w})`);
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(out, `${tag}-first.png`), fullPage: false });
      const total = await page.locator('.tour-dot').count();
      let steps = 0;
      // alternate: tap the hotspot, then the Suivant button, to cover both paths
      const inside = async (what) => {
        await page.waitForTimeout(500); // pan transition
        const r = await page.evaluate(() => {
          const h = document.querySelector('.tour-hot').getBoundingClientRect();
          const p = document.querySelector('.tour-phone').getBoundingClientRect();
          const nx = document.querySelector('.tour-next').getBoundingClientRect();
          return { top: h.top >= p.top - 1, bot: h.bottom <= p.bottom + 1, l: h.left >= p.left - 1, r: h.right <= p.right + 1, vis: h.height > 0, nextOn: nx.bottom <= innerHeight && nx.top >= 0 };
        });
        return r.top && r.bot && r.l && r.r && r.vis ? (what === 'first' ? r.nextOn || 'next-not-on-screen' : true) : JSON.stringify(r);
      };
      let k = 0;
      while (await page.locator('.tour-hot').count()) {
        if (vp === 'phone') { const ok = await inside(steps === 0 ? 'first' : 'x'); log(ok === true, `${tag} step ${steps + 1} hotspot inside window${ok === true ? '' : ' ' + ok}`); }
        if (steps % 2 === 0) await page.locator('.tour-hot').click(); else await page.locator('.tour-next').click();
        steps++;
        if (steps > 12) break;
      }
      log(steps === total, `${tag} ${steps}/${total} steps then end`);
      const cta = await page.locator('.tour-cta[data-cta]').count();
      log(cta === 2, `${tag} end CTAs (${cta})`);
      if (n === 4) {
        // the cloned trial button must open the same dialog as the hero one, not leave the page
        const before = await page.evaluate(() => (window.dataLayer || []).filter((x) => x.event === 'cta_click').length);
        await page.locator('.tour-cta[data-cta="trial"]').click();
        const open = await page.locator('dialog#demo[open]').count();
        const after = await page.evaluate(() => (window.dataLayer || []).filter((x) => x.event === 'cta_click').length);
        log(open === 1 && page.url().includes(lang === 'ar' ? 'ar.html' : 'index.html'), `${tag} end trial CTA opens the dialog`);
        log(after - before === 1, `${tag} end trial CTA counted once (${after - before})`);
        if (open) await page.keyboard.press('Escape');
      }
      await page.locator('.tour-again').click();
      log((await page.locator('.tour-hot').count()) === 1, `${tag} Recommencer`);
    }
    // keyboard: Enter on the focused hotspot
    await page.locator('.tour-tab[data-story="1"]').click();
    await page.waitForSelector('.tour-hot');
    await page.locator('.tour-hot').focus();
    await page.keyboard.press('Enter');
    log((await page.locator('.tour-dot.is-done').count()) === 1, `${lang}-${vp} keyboard Enter advances`);
    const v = await page.evaluate(() => window.__csp);
    log(v.length === 0, `${lang}-${vp} CSP violations: ${v.length} ${v.join('|')}`);
    log(errs.length === 0, `${lang}-${vp} console errors: ${errs.length} ${errs.join('|').slice(0, 300)}`);
    await ctx.close();
  }
}
await browser.close();
server.close();
console.log(fails ? `\n${fails} FAILED` : '\nall ok');
process.exit(fails ? 1 : 0);
