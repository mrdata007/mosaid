// Draws the share pictures (Open Graph, 1200 x 630 PNG) from our own logo and fonts: img/og/mosaid-{fr,ar}.png.
//   node landing/tools/seo/og-image.mjs
import { mkdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const require = createRequire(new URL('../../../web/package.json', import.meta.url));
const { chromium } = require('@playwright/test');

const root = resolve(import.meta.dirname, '../..');
const data = (file, type) => `data:${type};base64,${readFileSync(join(root, file)).toString('base64')}`;

const CARDS = {
  fr: { dir: 'ltr', title: 'Logiciel de gestion pour les PME au Maroc', sub: 'Marchés publics · Facturation · Stock · Chantiers' },
  ar: { dir: 'rtl', title: 'برنامج تسيير للمقاولات المغربية', sub: 'الصفقات العمومية · الفوترة · المخزون · الأوراش' },
};

const html = (lang, c) => `<!doctype html><html lang="${lang}" dir="${c.dir}"><head><meta charset="utf-8"><style>
@font-face { font-family: A; font-weight: 100 900; font-stretch: 62% 125%; src: url(${data('fonts/archivo-latin-var.woff2', 'font/woff2')}); }
@font-face { font-family: P; font-weight: 700; src: url(${data('fonts/ibm-plex-sans-arabic-arabic-700-normal.woff2', 'font/woff2')}); }
@font-face { font-family: P; font-weight: 400; src: url(${data('fonts/ibm-plex-sans-arabic-arabic-400-normal.woff2', 'font/woff2')}); }
body { margin: 0; width: 1200px; height: 630px; box-sizing: border-box; padding: 72px; background: #EEEEF4; color: #0E0E14; font-family: A, P, sans-serif; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-start; }
img { height: 96px; margin-inline-start: -8px; }
h1 { margin: 0; font-size: 76px; line-height: 1.12; font-weight: 700; font-stretch: 112%; max-width: 1000px; }
:lang(ar) h1 { font-size: 72px; line-height: 1.4; }
.row { width: 100%; display: flex; justify-content: space-between; align-items: center; gap: 24px; border-top: 2px solid #D9DAE6; padding-top: 28px; font-size: 28px; }
b { background: #3B2BF5; color: #fff; padding: 12px 22px; border-radius: 12px; font-weight: 700; direction: ltr; }
</style></head><body><img src="${data('img/mosaid_horizontal_color.svg', 'image/svg+xml')}" alt=""><h1>${c.title}</h1><div class="row"><span>${c.sub}</span><b>mosaid.ma</b></div></body></html>`;

const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch());
try {
  mkdirSync(join(root, 'img/og'), { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
  for (const [lang, card] of Object.entries(CARDS)) {
    await page.setContent(html(lang, card), { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(root, `img/og/mosaid-${lang}.png`) });
    console.log(`wrote img/og/mosaid-${lang}.png`);
  }
} finally {
  await browser.close();
}
