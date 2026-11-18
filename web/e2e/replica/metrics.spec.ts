// Gate 1 (numbers) in the real browser. First a self-test of the measuring code on a synthetic page,
// then every web/replica-spec/<id>.json: our route opened in the spec's frame on the replica build,
// the API answered by the invented fixtures, the spec's clicks done, measured, compared.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { compareMetrics, measureInPage, parseSpec } from '../../tools/metrics';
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

for (const file of specs) {
  test(`gate 1: ${file}`, async ({ browser, baseURL }) => {
    const spec = parseSpec(JSON.parse(readFileSync(join(specDir, file), 'utf8')));
    const page = await openSpecScreen(browser, baseURL, spec);
    const measured = await page.evaluate(measureInPage, Object.keys(spec.elements));
    expect(compareMetrics(spec.elements, measured)).toEqual([]);
    await page.context().close();
  });
}
