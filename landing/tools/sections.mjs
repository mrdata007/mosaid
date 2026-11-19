// One screenshot per page section, for side-by-side layout checks.
// node landing/tools/sections.mjs <url> <outPrefix> [desktop|phone]
// A section = the full-width block around each h1/h2 (plus the footer), in page order.
import { createRequire } from 'node:module';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium, devices } = require('@playwright/test');
const [url, prefix, mode = 'desktop', algo = 'single'] = process.argv.slice(2);
// algo 'single': largest block holding only this heading (our page). 'wide': first full-width block taller than 250 px (pages with many nested headings).
const opts = mode === 'phone' ? { ...devices['iPhone 13'], deviceScaleFactor: 2 } : { viewport: { width: 1280, height: 800 } };
delete opts.defaultBrowserType;
const b = await chromium.launch({ channel: 'chrome' });
const ctx = await b.newContext({ ...opts, reducedMotion: 'reduce' });
const p = await ctx.newPage();
await p.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
// Pages using content-visibility: auto skip drawing off-screen sections; draw everything for the capture
// (same layout, the optimisation only skips painting).
await p.addStyleTag({ content: '*{content-visibility:visible !important}' });
const H0 = await p.evaluate(() => document.documentElement.scrollHeight);
for (let y = 0; y < H0; y += 400) { await p.evaluate((y) => scrollTo(0, y), y); await p.waitForTimeout(150); }
await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(800);
const rects = await p.evaluate((algo) => {
  const vw = document.documentElement.clientWidth, out = [];
  const heads = [...document.querySelectorAll('h1, h2')].filter((h) => h.getBoundingClientRect().width > 0 || h.closest('footer'));
  const blocks = [];
  for (const h of heads) {
    let e = h;
    if (algo === 'wide') {
      while (e.parentElement && e.parentElement !== document.body) { const r = e.getBoundingClientRect(); if (r.width >= vw * 0.95 && r.height > 250) break; e = e.parentElement; }
    } else {
      while (e.parentElement && e.parentElement !== document.body && e.parentElement.querySelectorAll('h1, h2').length === 1) e = e.parentElement;
    }
    if (!blocks.includes(e)) blocks.push(e);
  }
  const f = document.querySelector('footer'); if (f && !blocks.includes(f)) blocks.push(f);
  for (const e of blocks) { const r = e.getBoundingClientRect(); out.push({ y: Math.round(r.top + scrollY), h: Math.round(r.height), tag: e.tagName }); }
  return out.sort((a, b) => a.y - b.y);
}, algo);
const W = await p.evaluate(() => document.documentElement.clientWidth);
let i = 0;
for (const r of rects) {
  if (r.h < 200) continue;
  await p.screenshot({ path: `${prefix}-sec-${String(i++).padStart(2, '0')}.png`, fullPage: true, clip: { x: 0, y: r.y, width: W, height: Math.min(r.h, mode === 'phone' ? 2400 : 1500) } });
}
console.log(JSON.stringify(rects));
await b.close();
