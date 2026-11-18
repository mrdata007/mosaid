// Gate 2 of the replica loop (plan W-D4): "edges", a help for the eye, not a pass mark.
// Our screen and the reference screenshot become edge maps (so colours do not count), data regions
// are masked, and an edge counts as matched when the other image has an edge within `tolerance` px.
//
//   npm run diff -- <screen-id>          renders our screen and writes web/.diff/<id>/{side,overlay,diff}.png
//
// The pure functions below are what the tests check (tools/diff.test.mjs).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import jpeg from 'jpeg-js';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

export const DEFAULT_TOLERANCE = 3; // px, JPEG blur (plan W-D4)
export const WARN_RATIO = 0.08; // over 8 % the QA agent must open the overlay and explain or fix
const EDGE_THRESHOLD = 24; // Sobel magnitude on 0..255 luminance

/** @typedef {{ width: number, height: number, data: Uint8Array | Buffer }} Rgba */
/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */

/** Luminance 0..255 per pixel. */
export function luminance(img) {
  const out = new Float32Array(img.width * img.height);
  for (let i = 0; i < out.length; i++) {
    const p = i * 4;
    out[i] = 0.299 * img.data[p] + 0.587 * img.data[p + 1] + 0.114 * img.data[p + 2];
  }
  return out;
}

/**
 * Binary edge map (1 = edge). Sobel on luminance, then the magnitude is normalised by the local
 * contrast so that a recoloured but same-shaped screen gives the same edges.
 */
export function edgeMap(img, threshold = EDGE_THRESHOLD) {
  const { width: w, height: h } = img;
  const lum = luminance(img);
  const edges = new Uint8Array(w * h);
  let max = 0;
  const mag = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = lum[i - w + 1] + 2 * lum[i + 1] + lum[i + w + 1] - lum[i - w - 1] - 2 * lum[i - 1] - lum[i + w - 1];
      const gy = lum[i + w - 1] + 2 * lum[i + w] + lum[i + w + 1] - lum[i - w - 1] - 2 * lum[i - w] - lum[i - w + 1];
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      if (m > max) max = m;
    }
  }
  if (max === 0) return edges;
  // Relative threshold: a faint-but-real outline still counts after a recolour.
  const t = Math.min(threshold, max * 0.2);
  for (let i = 0; i < mag.length; i++) if (mag[i] >= t) edges[i] = 1;
  return edges;
}

function inMasks(x, y, masks) {
  for (const m of masks) if (x >= m.x && x < m.x + m.width && y >= m.y && y < m.y + m.height) return true;
  return false;
}

/** A rectangle minus a hole: up to 4 rectangles (above, below, left, right of the hole). */
export function subtractRect(r, h) {
  const x1 = Math.max(r.x, h.x);
  const y1 = Math.max(r.y, h.y);
  const x2 = Math.min(r.x + r.width, h.x + h.width);
  const y2 = Math.min(r.y + r.height, h.y + h.height);
  if (x1 >= x2 || y1 >= y2) return [r];
  const out = [];
  if (y1 > r.y) out.push({ x: r.x, y: r.y, width: r.width, height: y1 - r.y });
  if (y2 < r.y + r.height) out.push({ x: r.x, y: y2, width: r.width, height: r.y + r.height - y2 });
  if (x1 > r.x) out.push({ x: r.x, y: y1, width: x1 - r.x, height: y2 - y1 });
  if (x2 < r.x + r.width) out.push({ x: x2, y: y1, width: r.x + r.width - x2, height: y2 - y1 });
  return out;
}

/** Data masks never hide chrome (W-D4b §3): every chrome box is cut out of every mask. */
export function masksMinusChrome(masks, chrome) {
  let out = [...masks];
  for (const h of chrome) out = out.flatMap((m) => subtractRect(m, h));
  return out;
}

/** A box shrunk by `inset` on every side (empty boxes dropped): the inside of our own artwork. */
export function insetRects(rects, inset) {
  return rects
    .map((r) => ({ x: r.x + inset, y: r.y + inset, width: r.width - 2 * inset, height: r.height - 2 * inset }))
    .filter((r) => r.width > 0 && r.height > 0);
}

/** Distance map: for each pixel, is there an edge within `tol` px (square window)? */
function dilate(edges, w, h, tol) {
  const near = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!edges[y * w + x]) continue;
      for (let dy = -tol; dy <= tol; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -tol; dx <= tol; dx++) {
          const xx = x + dx;
          if (xx >= 0 && xx < w) near[yy * w + xx] = 1;
        }
      }
    }
  }
  return near;
}

/**
 * Compare two same-size images. Returns the share of edge pixels (of both images, outside the masks)
 * that have no edge within `tolerance` px in the other image. 0 = same outlines.
 * `regions` (optional): count only the pixels inside these boxes (the chrome number, W-D4b §3).
 * @param {Rgba} a @param {Rgba} b
 * @param {{ tolerance?: number, masks?: Rect[], regions?: Rect[] }} [opts]
 */
export function compareEdges(a, b, opts = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size differs: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE;
  const masks = opts.masks ?? [];
  const regions = opts.regions ?? null;
  const { width: w, height: h } = a;
  const ea = edgeMap(a);
  const eb = edgeMap(b);
  const na = dilate(ea, w, h, tol);
  const nb = dilate(eb, w, h, tol);
  let total = 0;
  let missed = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (masks.length && inMasks(x, y, masks)) continue;
      if (regions && !inMasks(x, y, regions)) continue;
      const i = y * w + x;
      if (ea[i]) {
        total++;
        if (!nb[i]) missed++;
      }
      if (eb[i]) {
        total++;
        if (!na[i]) missed++;
      }
    }
  }
  return { ratio: total === 0 ? 0 : missed / total, edgePixels: total, missed, edgesA: ea, edgesB: eb };
}

/** Bilinear resize to `width` (height keeps the ratio unless given). */
export function resize(img, width, height = Math.round((img.height * width) / img.width)) {
  const out = { width, height, data: Buffer.alloc(width * height * 4) };
  const sx = img.width / width;
  const sy = img.height / height;
  for (let y = 0; y < height; y++) {
    const fy = Math.min(img.height - 1, (y + 0.5) * sy - 0.5);
    const y0 = Math.max(0, Math.floor(fy));
    const y1 = Math.min(img.height - 1, y0 + 1);
    const wy = Math.max(0, fy - y0);
    for (let x = 0; x < width; x++) {
      const fx = Math.min(img.width - 1, (x + 0.5) * sx - 0.5);
      const x0 = Math.max(0, Math.floor(fx));
      const x1 = Math.min(img.width - 1, x0 + 1);
      const wx = Math.max(0, fx - x0);
      for (let c = 0; c < 4; c++) {
        const p = (yy, xx) => img.data[(yy * img.width + xx) * 4 + c];
        const top = p(y0, x0) * (1 - wx) + p(y0, x1) * wx;
        const bottom = p(y1, x0) * (1 - wx) + p(y1, x1) * wx;
        out.data[(y * width + x) * 4 + c] = Math.round(top * (1 - wy) + bottom * wy);
      }
    }
  }
  return out;
}

/** Crop to the top-left `width` x `height` (the reference may be a little shorter than our frame). */
export function crop(img, width, height) {
  const out = { width, height, data: Buffer.alloc(width * height * 4) };
  const src = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength);
  for (let y = 0; y < height; y++) src.copy(out.data, y * width * 4, y * img.width * 4, y * img.width * 4 + width * 4);
  return out;
}

function edgesToRgba(edges, w, h, rgb) {
  const data = Buffer.alloc(w * h * 4, 255);
  for (let i = 0; i < edges.length; i++) {
    if (!edges[i]) continue;
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
  }
  return { width: w, height: h, data };
}

function writePng(path, img) {
  const png = new PNG({ width: img.width, height: img.height });
  Buffer.from(img.data.buffer, img.data.byteOffset, img.data.byteLength).copy(png.data);
  writeFileSync(path, PNG.sync.write(png));
}

/** side-by-side (ours | reference), overlay (ours red, reference blue), diff (pixelmatch on edge maps). */
export function writeReport(dir, ours, ref, result) {
  mkdirSync(dir, { recursive: true });
  const { width: w, height: h } = ours;
  const side = { width: w * 2, height: h, data: Buffer.alloc(w * 2 * h * 4) };
  for (let y = 0; y < h; y++) {
    Buffer.from(ours.data).copy(side.data, y * w * 8, y * w * 4, (y + 1) * w * 4);
    Buffer.from(ref.data).copy(side.data, y * w * 8 + w * 4, y * w * 4, (y + 1) * w * 4);
  }
  writePng(join(dir, 'side.png'), side);
  const overlay = { width: w, height: h, data: Buffer.alloc(w * h * 4, 255) };
  // ours = red, reference = blue, both = black
  for (let i = 0; i < w * h; i++) {
    const a = result.edgesA[i];
    const b = result.edgesB[i];
    if (!a && !b) continue;
    overlay.data[i * 4] = a && !b ? 255 : 0;
    overlay.data[i * 4 + 1] = 0;
    overlay.data[i * 4 + 2] = b && !a ? 255 : 0;
  }
  writePng(join(dir, 'overlay.png'), overlay);
  const ea = edgesToRgba(result.edgesA, w, h, [0, 0, 0]);
  const eb = edgesToRgba(result.edgesB, w, h, [0, 0, 0]);
  const diff = { width: w, height: h, data: Buffer.alloc(w * h * 4) };
  pixelmatch(ea.data, eb.data, diff.data, w, h, { threshold: 0.1 });
  writePng(join(dir, 'diff.png'), diff);
}

// ---- CLI --------------------------------------------------------------------------------------

const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');

export function findReference(id) {
  const root = resolve(web, '..', 'replica', 'screens');
  if (!existsSync(root)) return null;
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) {
        const hit = walk(p);
        if (hit) return hit;
      } else if (n === `${id}.png` || n === `${id}.jpg` || n === `${id}.jpeg`) return p;
    }
    return null;
  };
  return walk(root);
}

export function readImage(path) {
  const buf = readFileSync(path);
  if (/\.png$/i.test(path)) return PNG.sync.read(buf);
  return jpeg.decode(buf, { useTArray: true, formatAsRGBA: true });
}

function run(args, env) {
  return new Promise((ok) => {
    const p = spawn(process.execPath, args, { cwd: web, env: { ...process.env, ...env }, stdio: 'inherit' });
    p.on('exit', (c) => ok(c ?? 1));
  });
}

/** The replica-spec file whose id is `id` (file names may differ from ids). */
export function findSpec(id) {
  const dir = join(web, 'replica-spec');
  if (!existsSync(dir)) return null;
  for (const n of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const spec = JSON.parse(readFileSync(join(dir, n), 'utf8'));
    if (spec.id === id) return join(dir, n);
  }
  return null;
}

/** npm run diff -- <id>: builds the replica build and runs e2e/replica/diff.spec.ts for that screen. */
export async function main(argv) {
  const id = argv[0];
  if (!id) {
    console.log('usage: npm run diff -- <screen-id>');
    return 0;
  }
  if (!findReference(id)) {
    console.log(`no reference: ${id} (replica/screens/**/${id}.jpg|png not found) - nothing compared`);
    return 0;
  }
  if (!findSpec(id)) {
    console.log(`no spec: no replica-spec/*.json with id ${id} - nothing compared`);
    return 0;
  }
  const vite = join(web, 'node_modules', 'vite', 'bin', 'vite.js');
  const pw = join(web, 'node_modules', '@playwright', 'test', 'cli.js');
  if ((await run([vite, 'build', '--mode', 'replica', '--outDir', '.diff/replica-dist'])) !== 0) return 1;
  await run([pw, 'test', '-c', 'playwright.replica.config.ts', 'e2e/replica/diff.spec.ts'], { DIFF_ID: id });
  return 0; // a help for the eye, never a failure
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
