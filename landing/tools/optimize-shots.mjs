// Turns the app captures (web/e2e/landing-shots.spec.ts -> landing/.ref/shots/*.png, CSS px x 1.5)
// into the site's WebP files in landing/img/shots/, cropped and resized in Chrome (no new dependency).
//   node landing/tools/optimize-shots.mjs
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium } = require('@playwright/test');

const root = resolve(import.meta.dirname, '..');
const SRC = join(root, '.ref/shots');
const OUT = join(root, 'img/shots');
const DPR = 1.5;
const DESK_W = 1440;
// [output name, source, crop in CSS px {x, y, w, h} (desktop crops are mirrored for Arabic), output width, quality]
const JOBS = [
  ['hero', 'accueil-%-desktop', { x: 0, y: 0, w: 1440, h: 900 }, 1600, 0.82],
  ['hero-phone', 'accueil-%-phone', { x: 0, y: 0, w: 390, h: 640 }, 585, 0.82],
  ['feat-tva', 'invoice-%-desktop', { x: 320, y: 150, w: 600, h: 450 }, 720, 0.8],
  ['feat-marches', 'reco-%-desktop', { x: 300, y: 215, w: 560, h: 420 }, 720, 0.8],
  ['feat-stock', 'stock-%-desktop', { x: 300, y: 70, w: 700, h: 525 }, 720, 0.8],
  ['feat-pointage', 'pointage-%-phone', { x: 0, y: 140, w: 390, h: 292 }, 585, 0.8],
];

mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage();
await p.setContent('<canvas id=c></canvas>');
let total = 0;
for (const lang of ['fr', 'ar']) {
  for (const [name, src, crop, outW, q] of JOBS) {
    const file = join(SRC, src.replace('%', lang) + '.png');
    const desktop = src.includes('desktop');
    const c = { ...crop };
    if (lang === 'ar' && desktop) c.x = DESK_W - crop.x - crop.w;
    const data = readFileSync(file).toString('base64');
    const webp = await p.evaluate(async ({ data, c, dpr, outW, q }) => {
      const img = new Image(); img.src = 'data:image/png;base64,' + data; await img.decode();
      const outH = Math.round((outW * c.h) / c.w);
      const cv = document.getElementById('c'); cv.width = outW; cv.height = outH;
      const ctx = cv.getContext('2d'); ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img, c.x * dpr, c.y * dpr, c.w * dpr, c.h * dpr, 0, 0, outW, outH);
      return { url: cv.toDataURL('image/webp', q), w: outW, h: outH };
    }, { data, c, dpr: DPR, outW, q });
    const path = join(OUT, `${name}-${lang}.webp`);
    writeFileSync(path, Buffer.from(webp.url.split(',')[1], 'base64'));
    const kb = statSync(path).size / 1024;
    total += kb;
    console.log(`${name}-${lang}.webp  ${webp.w}x${webp.h}  ${kb.toFixed(1)} KB`);
  }
}
console.log(`total ${total.toFixed(1)} KB`);
await b.close();
