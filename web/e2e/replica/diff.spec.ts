// Gate 2 (edges) — a help for the eye, never a failure (plan W-D4). For each spec whose reference
// screenshot exists locally (replica/screens is not in git), our screen is rendered in the spec's frame,
// scaled to the reference, compared edge to edge, and side / overlay / diff PNGs go to web/.diff/<id>/.
// DIFF_ID=<id> limits the run to one screen (npm run diff -- <id>).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { PNG } from 'pngjs';
import { compareEdges, crop, insetRects, findReference, masksMinusChrome, readImage, resize, WARN_RATIO, writeReport } from '../../tools/diff.mjs';
import { parseSpec } from '../../tools/metrics';
import { openSpecScreen } from './open-spec';

const web = process.cwd();
const specDir = join(web, 'replica-spec');
const only = process.env.DIFF_ID;
const files = readdirSync(specDir).filter((n) => n.endsWith('.json'));

for (const file of files) {
  const spec = parseSpec(JSON.parse(readFileSync(join(specDir, file), 'utf8')));
  if (only && spec.id !== only) continue;
  test(`gate 2: ${spec.id}`, async ({ browser, baseURL }) => {
    const refPath = findReference(spec.id);
    test.skip(!refPath, `no reference: ${spec.id}`);
    const page = await openSpecScreen(browser, baseURL, spec);
    // chrome regions (W-D4b §3): every box matching the spec's chrome selectors, CSS px of the frame
    const chromeCss = await page.evaluate(
      (sels) =>
        sels.flatMap((sel) =>
          Array.from(document.querySelectorAll(sel)).map((el) => {
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, width: r.width, height: r.height };
          }),
        ),
      spec.chrome ?? [],
    );
    // our own artwork (W10c, reason (d)): the inside of each matching box, applied even inside chrome
    const artCss = await page.evaluate(
      (arts) =>
        arts.flatMap(({ selector, inset }) =>
          Array.from(document.querySelectorAll(selector)).map((el) => {
            const r = el.getBoundingClientRect();
            return { box: { x: r.x, y: r.y, width: r.width, height: r.height }, inset };
          }),
        ),
      spec.artMasks ?? [],
    );
    const shot = PNG.sync.read(await page.screenshot());
    await page.context().close();
    const ref = readImage(refPath!);
    const scaled = resize(shot, ref.width);
    const h = Math.min(scaled.height, ref.height);
    const ours = crop(scaled, ref.width, h);
    const theirs = crop({ width: ref.width, height: ref.height, data: Buffer.from(ref.data) }, ref.width, h);
    const k = ref.width / spec.viewport_css.width;
    const scale = (m: { x: number; y: number; width: number; height: number }) => ({ x: m.x * k, y: m.y * k, width: m.width * k, height: m.height * k });
    const chrome = chromeCss.map(scale);
    const masks = [...masksMinusChrome((spec.masks ?? []).map(scale), chrome), ...artCss.flatMap((a) => insetRects([a.box], a.inset)).map(scale)];
    const result = compareEdges(ours, theirs, { masks });
    const chromeResult = chrome.length ? compareEdges(ours, theirs, { masks, regions: chrome }) : null;
    const dir = join(web, '.diff', spec.id);
    writeReport(dir, ours, theirs, result);
    const pct = (r: number) => Math.round(r * 1000) / 10;
    const over = chromeResult ? chromeResult.ratio > WARN_RATIO : result.ratio > WARN_RATIO;
    const line =
      `${spec.id}: chrome ${chromeResult ? `${pct(chromeResult.ratio)} %` : 'n/a'}, whole screen ${pct(result.ratio)} % edge pixels unmatched` +
      (over ? ' — CHROME OVER 8 %: open overlay.png and explain or fix' : '');
    console.log(line);
    mkdirSync(join(web, '.diff'), { recursive: true });
    writeFileSync(join(dir, 'result.txt'), `${line}\n`);
    test.info().annotations.push({ type: 'edge-diff', description: line });
  });
}
