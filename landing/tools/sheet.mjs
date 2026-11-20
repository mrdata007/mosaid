// Contact sheet / side-by-side: node landing/tools/sheet.mjs <out.png> <cols> <width> img1 img2 ...
// Each image may be "label=path". Renders a grid in Chrome and saves one PNG (git-ignored .ref/).
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium } = require('@playwright/test');
const [out, cols, width, ...imgs] = process.argv.slice(2);
const cells = imgs.map((s) => { const [l, p] = s.includes('=') ? s.split('=') : ['', s];
  return `<figure><figcaption>${l}</figcaption><img src="data:image/png;base64,${readFileSync(resolve(p)).toString('base64')}"></figure>`; }).join('');
const html = `<html><body style="margin:0;background:#888;font:14px sans-serif"><div style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:8px;padding:8px;width:${width}px">${cells}</div>
<style>figure{margin:0;background:#fff}figcaption{padding:4px 6px;font-weight:600}img{width:100%;display:block}</style></body></html>`;
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: +width + 16, height: 600 } });
await p.setContent(html, { waitUntil: 'load' });
await p.screenshot({ path: out, fullPage: true });
await b.close();
