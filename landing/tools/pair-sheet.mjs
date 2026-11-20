// Side-by-side sheet: reference sections (left) vs ours (right).
// node landing/tools/pair-sheet.mjs <refPrefix> <oursPrefix> <out.jpg> <map JSON> [colWidth]
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium } = require('@playwright/test');
const [refP, oursP, out, mapJson, colW = '640'] = process.argv.slice(2);
const im = (f) => 'data:image/png;base64,' + readFileSync(f).toString('base64');
const sec = (p, i) => `${p}-sec-${String(i).padStart(2, '0')}.png`;
const rows = JSON.parse(mapJson).map(([r, os]) => `<div style="display:flex;gap:10px;align-items:flex-start;margin-bottom:14px"><img style="width:${colW}px" src="${im(sec(refP, r))}"><div style="width:${colW}px">${os.map((o) => `<img style="width:100%;display:block" src="${im(sec(oursP, o))}">`).join('')}</div></div>`).join('');
const b = await chromium.launch({ channel: 'chrome' });
const p = await b.newPage({ viewport: { width: 2 * +colW + 40, height: 900 } });
await p.setContent(`<body style="margin:0;padding:10px;background:#333">${rows}</body>`);
await p.screenshot({ path: out, type: 'jpeg', quality: 72, fullPage: true });
await b.close();
