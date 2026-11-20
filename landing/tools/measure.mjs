// Measures a page section by section, the way a designer inspects it in the browser:
// screenshots + computed styles (layout, spacing, type, colour, radius, shadow, sticky, motion).
// Reads the live page only; saves no CSS / JS / image file of the site.
//   node landing/tools/measure.mjs <url> <outPrefix> desktop|phone [wide|single]
// -> <outPrefix>-sec-NN.png per section + <outPrefix>.json
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium } = require('@playwright/test');
const [url, prefix, mode = 'desktop', algo = 'single'] = process.argv.slice(2);
const VP = mode === 'phone'
  ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 }
  : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 };
const b = await chromium.launch({ channel: 'chrome' });
const p = await (await b.newContext(VP)).newPage();
await p.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
await p.waitForTimeout(1500);
// Human pace: scroll down the page once, slowly, so lazy parts load and scroll effects run.
const H0 = await p.evaluate(() => document.documentElement.scrollHeight);
for (let y = 0; y < H0; y += 350) { await p.evaluate((y) => scrollTo(0, y), y); await p.waitForTimeout(250); }
await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(1200);

// Sticky / fixed elements and what moves, read at the top and after a scroll.
const motion = await p.evaluate(() => {
  const out = { sticky: [], animated: [], transitions: {} };
  for (const e of document.querySelectorAll('body *')) {
    const c = getComputedStyle(e);
    const r = e.getBoundingClientRect();
    if ((c.position === 'sticky' || c.position === 'fixed') && r.width > 40 && r.height > 10)
      out.sticky.push({ tag: e.tagName.toLowerCase(), cls: String(e.className).slice(0, 40), pos: c.position, top: c.top, bottom: c.bottom, w: Math.round(r.width), h: Math.round(r.height), z: c.zIndex });
    if (c.animationName && c.animationName !== 'none' && r.width > 20)
      out.animated.push({ tag: e.tagName.toLowerCase(), cls: String(e.className).slice(0, 40), name: c.animationName.slice(0, 30), dur: c.animationDuration, ease: c.animationTimingFunction, iter: c.animationIterationCount, y: Math.round(r.top + scrollY) });
    if (c.transitionDuration && c.transitionDuration !== '0s') {
      const k = `${c.transitionProperty.slice(0, 40)} | ${c.transitionDuration} | ${c.transitionTimingFunction}`;
      out.transitions[k] = (out.transitions[k] || 0) + 1;
    }
  }
  out.animated = out.animated.slice(0, 40);
  return out;
});
// Nav after scrolling: does it change (shadow, background, height)?
const navAt = async (y) => { await p.evaluate((y) => scrollTo(0, y), y); await p.waitForTimeout(700); return p.evaluate(() => { const n = document.querySelector('header nav, nav, header'); if (!n) return null; const c = getComputedStyle(n), r = n.getBoundingClientRect(); return { top: Math.round(r.top), h: Math.round(r.height), bg: c.backgroundColor, shadow: c.boxShadow.slice(0, 60) }; }); };
const nav = { atTop: await navAt(0), scrolled: await navAt(1200) };
await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(800);

const data = await p.evaluate((algo) => {
  const vw = document.documentElement.clientWidth;
  const heads = [...document.querySelectorAll('h1, h2')].filter((h) => h.getBoundingClientRect().width > 0 || h.closest('footer'));
  const blocks = [];
  for (const h of heads) {
    let e = h;
    if (algo === 'wide') { while (e.parentElement && e.parentElement !== document.body) { const r = e.getBoundingClientRect(); if (r.width >= vw * 0.95 && r.height > 250) break; e = e.parentElement; } }
    else { while (e.parentElement && e.parentElement !== document.body && e.parentElement.querySelectorAll('h1, h2').length === 1) e = e.parentElement; }
    if (!blocks.includes(e)) blocks.push(e);
  }
  const f = document.querySelector('footer'); if (f && !blocks.includes(f) && !blocks.some((x) => x.contains(f))) blocks.push(f);
  const px = (v) => Math.round(parseFloat(v) || 0);
  const bgOf = (e) => { for (let x = e; x; x = x.parentElement) { const c = getComputedStyle(x); if (c.backgroundImage !== 'none') return c.backgroundImage.slice(0, 120); if (c.backgroundColor !== 'rgba(0, 0, 0, 0)') return c.backgroundColor; } return 'none'; };
  const font = (e) => { const c = getComputedStyle(e); return { size: px(c.fontSize), weight: c.fontWeight, lh: c.lineHeight === 'normal' ? 'normal' : +(parseFloat(c.lineHeight) / parseFloat(c.fontSize)).toFixed(2), ls: c.letterSpacing, family: c.fontFamily.split(',')[0].replace(/"/g, '').slice(0, 24), color: c.color, transform: c.textTransform }; };
  return blocks.map((e) => {
    const r = e.getBoundingClientRect(), c = getComputedStyle(e);
    const y0 = r.top + scrollY;
    const rel = (el) => { const q = el.getBoundingClientRect(); return { x: Math.round(q.left), y: Math.round(q.top + scrollY - y0), w: Math.round(q.width), h: Math.round(q.height) }; };
    const vis = (el) => { const q = el.getBoundingClientRect(); return q.width > 0 && q.height > 0; };
    const h = e.querySelector('h1, h2');
    // Type: one entry per distinct look (headings, paragraphs, labels, links).
    const type = {};
    for (const t of e.querySelectorAll('h1, h2, h3, h4, p, li, a, button, span, small, b, strong')) {
      if (!vis(t) || ![...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
      const fo = font(t); const k = `${t.tagName.toLowerCase()} ${fo.size}/${fo.weight}`;
      if (!type[k]) type[k] = { ...fo, n: 0, first: rel(t) };
      type[k].n++;
    }
    // Containers: the widest inner wrapper, grids and flex rows with their gaps.
    const layout = [];
    for (const x of e.querySelectorAll('*')) {
      if (!vis(x)) continue; const s = getComputedStyle(x); const q = x.getBoundingClientRect();
      if ((s.display === 'grid' || s.display === 'flex' || s.display === 'inline-flex') && x.children.length >= 2 && q.width > 120 && q.height > 30)
        layout.push({ tag: x.tagName.toLowerCase(), d: s.display, cols: s.gridTemplateColumns !== 'none' ? s.gridTemplateColumns.slice(0, 80) : '', dir: s.flexDirection, gap: s.gap, kids: x.children.length, ...rel(x), pad: s.padding });
    }
    // Boxes: cards, pills, buttons (radius, shadow, border, background).
    const boxes = {};
    for (const x of e.querySelectorAll('*')) {
      if (!vis(x)) continue; const s = getComputedStyle(x); const q = x.getBoundingClientRect();
      if (px(s.borderTopLeftRadius) === 0 && s.boxShadow === 'none') continue;
      if (q.width < 24 || q.height < 16) continue;
      const k = `${s.borderTopLeftRadius} | ${s.boxShadow === 'none' ? '-' : s.boxShadow.slice(0, 70)} | ${s.borderTopWidth} ${s.borderTopColor}`;
      if (!boxes[k]) boxes[k] = { n: 0, bg: s.backgroundColor, sample: { tag: x.tagName.toLowerCase(), w: Math.round(q.width), h: Math.round(q.height) } };
      boxes[k].n++;
    }
    const buttons = [...e.querySelectorAll('a, button')].filter(vis).map((x) => { const s = getComputedStyle(x), q = x.getBoundingClientRect(); return { w: Math.round(q.width), h: Math.round(q.height), pad: s.padding, radius: s.borderTopLeftRadius, bg: s.backgroundColor, color: s.color, size: px(s.fontSize), weight: s.fontWeight }; }).filter((x) => x.bg !== 'rgba(0, 0, 0, 0)' && x.h >= 28).slice(0, 6);
    const media = [...e.querySelectorAll('img, svg, video, canvas, picture')].filter(vis).map((x) => rel(x)).filter((q) => q.w >= 60 && q.h >= 40).slice(0, 12);
    return {
      title: h ? h.textContent.trim().replace(/\s+/g, ' ').slice(0, 40) : e.tagName.toLowerCase(),
      y: Math.round(y0), h: Math.round(r.height), w: Math.round(r.width), pad: c.padding, margin: c.margin, bg: bgOf(e),
      heading: h ? { ...font(h), ...rel(h) } : null,
      type: Object.fromEntries(Object.entries(type).sort((a, b) => b[1].size - a[1].size).slice(0, 14)),
      layout: layout.sort((a, b) => b.w * b.h - a.w * a.h).slice(0, 10), boxes, buttons, media,
    };
  }).filter((s) => s.h >= 150).sort((a, b) => a.y - b.y);
}, algo);

const W = await p.evaluate(() => document.documentElement.clientWidth);
await p.addStyleTag({ content: '*{content-visibility:visible !important} .reveal{opacity:1 !important;transform:none !important}' });
await p.waitForTimeout(500);
for (let i = 0; i < data.length; i++) {
  const s = data[i];
  data[i].shot = `${prefix}-sec-${String(i).padStart(2, '0')}.png`;
  await p.screenshot({ path: data[i].shot, fullPage: true, clip: { x: 0, y: s.y, width: W, height: Math.min(s.h, 4000) } });
}
const docH = await p.evaluate(() => document.documentElement.scrollHeight);
writeFileSync(`${prefix}.json`, JSON.stringify({ url, mode, width: W, pageHeight: docH, nav, motion, sections: data }, null, 1));
console.log(`${mode} ${url}: ${data.length} sections, page ${docH}px`);
await b.close();
