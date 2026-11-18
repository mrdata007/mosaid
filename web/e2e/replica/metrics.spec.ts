// Gate 1 (numbers) in the real browser. First a self-test of the measuring code on a synthetic page,
// then every web/replica-spec/<id>.json: our route opened in the spec's frame, measured, compared.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { compareMetrics, measureInPage, parseSpec } from '../tools/metrics';

const web = process.cwd();
const sample = parseSpec(JSON.parse(readFileSync(join(web, 'tools/fixtures/sample-spec.json'), 'utf8')));

// A button built to the sample spec's numbers (synthetic page, not our app).
const SAMPLE_HTML = `<!doctype html><html><body style="margin:0">
<button id="btn" style="position:absolute;left:16px;top:10px;box-sizing:border-box;width:85px;height:32px;
padding:5px 10px;gap:4px;border:1px solid #888;border-radius:4px;font:500 14px/21px sans-serif;display:flex">x</button>
</body></html>`;

test.describe('metrics self-test', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'once is enough'));

  test('the sample page passes its spec; a 2 px planted difference fails', async ({ browser }) => {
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
});

const specDir = join(web, 'replica-spec');
const specs = existsSync(specDir) ? readdirSync(specDir).filter((n) => n.endsWith('.json')) : [];

test.describe('replica specs', () => {
  test.beforeEach(({}, info) => test.skip(info.project.name !== 'desktop', 'each spec carries its own frame'));

  for (const file of specs) {
    test(file, async ({ browser, baseURL }) => {
      const spec = parseSpec(JSON.parse(readFileSync(join(specDir, file), 'utf8')));
      const ctx = await browser.newContext({ baseURL, viewport: spec.viewport_css, deviceScaleFactor: spec.dpr });
      const page = await ctx.newPage();
      for (const [path, body] of Object.entries(spec.setup?.routes ?? {})) {
        await page.route(`**${path}`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
      }
      await page.goto(spec.route);
      await page.evaluate(() => document.fonts.ready);
      const measured = await page.evaluate(measureInPage, Object.keys(spec.elements));
      expect(compareMetrics(spec.elements, measured)).toEqual([]);
      await ctx.close();
    });
  }
});
