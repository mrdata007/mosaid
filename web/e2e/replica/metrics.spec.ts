// Gate 1 (numbers) in the real browser. First a self-test of the measuring code on a synthetic page,
// then every web/replica-spec/<id>.json: our route opened in the spec's frame on the replica build,
// the API answered by the invented fixtures, the spec's clicks done, measured, compared.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { compareMetrics, measureInPage, parseSpec, readSwapTokens, SWAP } from '../../tools/metrics';
import { openSpecScreen } from './open-spec';

const web = process.cwd();
const sample = parseSpec(JSON.parse(readFileSync(join(web, 'tools/fixtures/sample-spec.json'), 'utf8')));

// A button built to the sample spec's numbers (synthetic page, not our app).
const SAMPLE_HTML = `<!doctype html><html><body style="margin:0">
<button id="btn" style="position:absolute;left:16px;top:10px;box-sizing:border-box;width:85px;height:32px;
padding:5px 10px;gap:4px;border:1px solid #888;border-radius:4px;font:500 14px/21px sans-serif;display:flex">x</button>
</body></html>`;

test('metrics self-test: the sample page passes its spec; a 2 px planted difference fails', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: sample.viewport_css, deviceScaleFactor: sample.dpr });
  const page = await ctx.newPage();
  await page.setContent(SAMPLE_HTML);
  const measured = await page.evaluate(measureInPage, Object.keys(sample.elements));
  expect(compareMetrics(sample.elements, measured)).toEqual([]);
  const planted = structuredClone(sample.elements);
  planted['#btn']!.width = 87;
  expect(compareMetrics(planted, measured)).toEqual(['#btn.width: expected 87, got 85']);
  await ctx.close();
});

const specDir = join(web, 'replica-spec');
const specs = existsSync(specDir) ? readdirSync(specDir).filter((n) => n.endsWith('.json')) : [];

const COLOR_KEYS = ['color', 'backgroundColor', 'borderColor'];

for (const file of specs) {
  test(`gate 1: ${file}`, async ({ browser, baseURL }) => {
    const spec = parseSpec(JSON.parse(readFileSync(join(specDir, file), 'utf8')));
    // W-D4b §2: a screen with no colour keys is not done
    expect(Object.values(spec.elements).some((m) => Object.keys(m).some((k) => COLOR_KEYS.includes(k))), `${file} has no colour key`).toBe(true);
    const page = await openSpecScreen(browser, baseURL, spec);
    const measured = await page.evaluate(measureInPage, Object.keys(spec.elements));
    const swap = await page.evaluate(readSwapTokens, Object.values(SWAP));
    expect(compareMetrics(spec.elements, measured, swap)).toEqual([]);
    await page.context().close();
  });
}

test('gate 1 colours: a planted wrong navbar colour fails; the swapped primary passes, the raw purple does not', async ({ browser, baseURL }) => {
  const spec = parseSpec(JSON.parse(readFileSync(join(specDir, 'V-01-devis-list.json'), 'utf8')));
  const page = await openSpecScreen(browser, baseURL, spec);
  const sels = ['.o-navbar', '.o-cp__start .o-btn--primary'];
  const swap = await page.evaluate(readSwapTokens, Object.values(SWAP));
  const want = { '.o-navbar': { backgroundColor: '#ffffff' }, '.o-cp__start .o-btn--primary': { backgroundColor: '#714b67' } };
  expect(compareMetrics(want, await page.evaluate(measureInPage, sels), swap)).toEqual([]);
  // planted: the old dark Mosaid navbar
  // (CSSOM, the CSP forbids an inline style tag)
  const plant = (sel: string, value: string) =>
    page.evaluate(([s2, v]) => document.querySelector<HTMLElement>(s2!)!.style.setProperty('background-color', v!, 'important'), [sel, value]);
  await plant('.o-navbar', '#0e0e14');
  const planted = compareMetrics(want, await page.evaluate(measureInPage, sels), swap);
  expect(planted).toEqual(['.o-navbar.backgroundColor: expected #ffffff, got rgb(14, 14, 20)']);
  // the raw reference purple on our button is a defect too (the swap is the only allowed mapping)
  await plant('.o-cp__start .o-btn--primary', '#714b67');
  const raw = compareMetrics(want, await page.evaluate(measureInPage, sels), swap);
  expect(raw.some((l) => l.startsWith('.o-cp__start .o-btn--primary.backgroundColor: expected #714b67 (swapped:'))).toBe(true);
  await page.context().close();
});
