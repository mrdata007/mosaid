// WCAG AA contrast on the REAL pixels (gradients included), which rule-based checkers cannot judge.
// Usage:
//   node landing/tools/contrast.mjs                  (starts local server, checks the home and price pages and a sample of the topic pages)
//   node landing/tools/contrast.mjs <url> [desktop|phone]
// 1. Every visible text element: its text colour (with opacity), font size and weight.
// 2. A full-page capture with all text made transparent = the background behind each text.
// 3. Behind each element, a grid of background pixels; the text colour is checked against the WORST
//    one (4.5:1, or 3:1 for large text: >= 24 px, or >= 18.66 px bold).
// The hero animation is checked at 3 moments (its keyframes).
import { readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join, normalize, resolve } from 'node:path';

const require = createRequire(new URL('../../web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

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

const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
const ratio = (a, c) => { const [x, y] = [lum(a), lum(c)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const FRAMES = ['translate3d(-3%, -2%, 0) rotate(-4deg) scale(1.04)', 'translate3d(2%, 1%, 0) rotate(2deg) scale(1.10)', 'translate3d(4%, 3%, 0) rotate(5deg) scale(1.06)'];

async function checkContrast(b, url, mode) {
  const vp = mode === 'phone' ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
  const ctx = await b.newContext(vp);
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.addStyleTag({ content: '*{content-visibility:visible !important;transition:none !important} .reveal{opacity:1 !important;transform:none !important} .marquee{animation:none !important}' });
  await page.evaluate(() => document.querySelector('.tab__btn')?.click());
  // Measure and capture in ONE layout: a window as tall as the page (a full-page screenshot would resize
  // the viewport between measuring and capturing, which moves things on phones).
  {
    const H = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: vp.viewport.width, height: H });
    await page.waitForTimeout(400);
  }

  const fails = new Map();
  let checked = 0;
  for (const frame of FRAMES) {
    const freeze = await page.addStyleTag({ content: `.hero::before{animation:none !important;transform:${frame} !important}` });
    await page.waitForTimeout(300);
    const items = await page.evaluate(() => {
      const out = [];
      const all = document.querySelectorAll('body *');
      for (const el of all) {
        if (!el.checkVisibility || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        // Decorative pictures (aria-hidden: the drawn dashboards, calendar, pills) are "incidental" text
        // in WCAG 1.4.3 terms and are left out; everything a person reads is checked.
        if (el.closest('svg, .sr-only, .hp, dialog:not([open]), [aria-hidden="true"]')) continue;
        const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
        if (!own) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 4 || r.height < 4 || r.top + scrollY < 0) continue; // off-screen (skip link)
        // Text clipped away by an ancestor (collapsed accordion, overflow hidden) is not seen.
        let clipped = false;
        for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
          const o = getComputedStyle(e);
          if (o.overflow !== 'visible' || o.overflowY !== 'visible') {
            const c = e.getBoundingClientRect();
            const ix = Math.max(0, Math.min(r.right, c.right) - Math.max(r.left, c.left));
            const iy = Math.max(0, Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top));
            if (ix * iy < 0.5 * r.width * r.height) { clipped = true; break; }
          }
        }
        if (clipped) continue;
        const cs = getComputedStyle(el);
        let op = 1; for (let e = el; e; e = e.parentElement) op *= +getComputedStyle(e).opacity;
        const m = cs.color.match(/[\d.]+/g).map(Number);
        const size = parseFloat(cs.fontSize), bold = +cs.fontWeight >= 700;
        out.push({ text: el.textContent.trim().replace(/\s+/g, ' ').slice(0, 50), x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height, rgb: m.slice(0, 3), a: (m[3] ?? 1) * op, large: size >= 24 || (size >= 18.66 && bold) });
      }
      return out;
    });
    const hide = await page.addStyleTag({ content: '*{color:transparent !important;-webkit-text-fill-color:transparent !important;text-shadow:none !important;caret-color:transparent !important} *::placeholder{color:transparent !important} svg,img{visibility:hidden !important}' });
    await page.waitForTimeout(200);
    const png = await page.screenshot();
    await hide.evaluate((n) => n.remove());
    // Read the pixels in a canvas.
    const readerCtx = await b.newContext();
    const reader = await readerCtx.newPage();
    await reader.setContent('<canvas id=c></canvas>');
    const samples = await reader.evaluate(async ({ data, items }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode();
      const c = document.getElementById('c'); c.width = img.width; c.height = img.height;
      const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0);
      return items.map((it) => {
        const px = [];
        for (let i = 0; i < 7; i++) for (let j = 0; j < 5; j++) {
          // the middle 60 % of the box: borders, rounded corners and rings around small pills are not the text's background
          const x = Math.min(img.width - 1, Math.max(0, Math.round(it.x + (0.2 + (0.6 * (i + 0.5)) / 7) * it.w)));
          const y = Math.min(img.height - 1, Math.max(0, Math.round(it.y + (0.2 + (0.6 * (j + 0.5)) / 5) * it.h)));
          const d = ctx.getImageData(x, y, 1, 1).data; px.push([d[0], d[1], d[2]]);
        }
        return px;
      });
    }, { data: png.toString('base64'), items });
    await readerCtx.close();
    items.forEach((it, k) => {
      checked++;
      let worst = Infinity;
      for (const bg of samples[k]) {
        const fg = it.rgb.map((c, i) => Math.round(c * it.a + bg[i] * (1 - it.a)));
        worst = Math.min(worst, ratio(fg, bg));
      }
      const need = it.large ? 3 : 4.5;
      if (worst < need) {
        const key = it.text;
        const prev = fails.get(key);
        if (!prev || worst < prev.worst) fails.set(key, { worst: +worst.toFixed(2), need, y: Math.round(it.y) });
      }
    });
    await freeze.evaluate((n) => n.remove());
  }
  await ctx.close();
  console.log(JSON.stringify({ url, mode, checked, failures: fails.size }));
  for (const [t, f] of fails) console.log(`FAIL ${f.worst} < ${f.need}  y=${f.y}  "${t}"`);
  return fails.size;
}

const [urlArg, modeArg = 'desktop'] = process.argv.slice(2);
const b = await launchBrowser();
let srv = null;
let totalFails = 0;
try {
  if (urlArg) {
    totalFails += await checkContrast(b, urlArg, modeArg);
  } else {
    srv = await startLandingServer();
    for (const path of ['/index.html', '/ar.html', '/tarifs.html', '/ar-tarifs.html',
      '/logiciel-erp-maroc.html', '/logiciel-marches-publics-maroc.html', '/guide-marches-publics-maroc.html', '/ar-safaqat-oumoumia.html', '/erp-software-morocco.html',
      '/articles/index.html', '/articles/mentions-facture-maroc.html', '/articles/ar-mentions-facture-maroc.html']) {
      totalFails += await checkContrast(b, `${srv.baseUrl}${path}`, modeArg);
    }
  }
} finally {
  await b.close();
  if (srv) srv.server.close();
}
if (totalFails > 0) process.exit(1);
