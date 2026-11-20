// Structure score per section, Rillet vs ours (web/tools/diff.mjs edges: colours do not count).
// node landing/tools/section-score.mjs <refPrefix> <oursPrefix> <map JSON> -> one line per section
// map: [[refIndex, [oursIndex, ...]], ...]; several ours sections are stacked to match one reference block.
import { readFileSync } from 'node:fs';
import { compareEdges, readImage, resize, crop } from 'file:///C:/dev/moussaid/web/tools/diff.mjs' // the main checkout has web/node_modules;
const [refP, oursP, mapJson] = process.argv.slice(2);
const map = JSON.parse(mapJson);
const sec = (p, i) => `${p}-sec-${String(i).padStart(2, '0')}.png`;
const stack = (imgs) => {
  const w = imgs[0].width, h = imgs.reduce((s, x) => s + x.height, 0);
  const out = { width: w, height: h, data: Buffer.alloc(w * h * 4) }; let y = 0;
  for (const x of imgs) { const src = Buffer.from(x.data.buffer, x.data.byteOffset, x.data.byteLength); src.copy(out.data, y * w * 4); y += x.height; }
  return out;
};
const rows = [];
for (const [r, os] of map) {
  const ref = readImage(sec(refP, r));
  let ours = stack(os.map((o) => { const im = readImage(sec(oursP, o)); return im.width === ref.width ? im : resize(im, ref.width); }));
  const h = Math.min(ref.height, ours.height);
  // structure score at a common scale (half size keeps it quick and forgiving to 1-2 px shifts)
  const W = Math.round(ref.width / 2), H = Math.round(h / 2);
  const a = resize(crop(ref, ref.width, h), W, H), b = resize(crop(ours, ref.width, h), W, H);
  const { ratio } = compareEdges(a, b, { tolerance: 3 });
  rows.push({ ref: r, ours: os, score: Math.round(100 * (1 - ratio)), refH: ref.height, oursH: ours.height, heightGap: Math.round(100 * (ours.height - ref.height) / ref.height) });
}
console.log(JSON.stringify(rows));
