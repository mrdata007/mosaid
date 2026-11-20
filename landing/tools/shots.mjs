// Reference screenshots for layout comparison. Usage:
//   node landing/tools/shots.mjs <url> <outPrefix> [desktop|phone]
// Writes <outPrefix>-full.png and <outPrefix>-NN.png (one per viewport) into landing/.ref/ (git-ignored).
// Only takes screenshots, like a person looking at the page; nothing else is saved.
import { createRequire } from 'node:module';
const require = createRequire('C:/dev/moussaid/web/package.json');
const { chromium, devices } = require('@playwright/test');
const [url, prefix, mode = 'desktop'] = process.argv.slice(2);
const ctxOpts = mode === 'phone'
  ? { ...devices['iPhone 13'], defaultBrowserType: undefined }
  : { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 };
delete ctxOpts.defaultBrowserType;
const browser = await chromium.launch(process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : { channel: 'chrome' });
const page = await (await browser.newContext(ctxOpts)).newPage();
await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
const vh = page.viewportSize().height;
let H = await page.evaluate(() => document.documentElement.scrollHeight);
// walk down slowly so lazy content and scroll effects run, one screenshot per screen
let i = 0;
for (let y = 0; y < H; y += vh) {
  await page.evaluate((y) => window.scrollTo(0, y), y);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${prefix}-${String(i++).padStart(2, '0')}.png` });
  H = await page.evaluate(() => document.documentElement.scrollHeight);
}
await page.evaluate(() => window.scrollTo(0, 0));
// content-visibility: auto sections are drawn for the full-page capture (same layout).
await page.addStyleTag({ content: '*{content-visibility:visible !important}' });
await page.waitForTimeout(500);
await page.screenshot({ path: `${prefix}-full.png`, fullPage: true });
console.log(JSON.stringify({ shots: i, height: H }));
await browser.close();
