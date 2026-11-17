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
 * @param {Rgba} a @param {Rgba} b
 * @param {{ tolerance?: number, masks?: Rect[] }} [opts]
 */
export function compareEdges(a, b, opts = {}) {
  if (a.width !== b.width || a.height !== b.height) throw new Error(`size differs: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const tol = opts.tolerance ?? DEFAULT_TOLERANCE;
  const masks = opts.masks ?? [];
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

function findReference(id) {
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

// Vite is started with this same Node (no shell), so killing it really stops the server on Windows too.
function vite(args, env) {
  return spawn(process.execPath, [join(web, 'node_modules', 'vite', 'bin', 'vite.js'), ...args], { cwd: web, env: { ...process.env, ...env }, stdio: 'inherit' });
}

async function waitFor(url, ms = 30_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`server did not start: ${url}`);
}

export async function main(argv) {
  const id = argv[0];
  if (!id) {
    console.log('usage: npm run diff -- <screen-id>');
    return 0;
  }
  const refPath = findReference(id);
  if (!refPath) {
    console.log(`no reference: ${id} (replica/screens/**/${id}.jpg|png not found) - nothing compared`);
    return 0;
  }
  const specPath = join(web, 'replica-spec', `${id}.json`);
  if (!existsSync(specPath)) {
    console.log(`no spec: replica-spec/${id}.json - nothing compared`);
    return 0;
  }
  const spec = JSON.parse(readFileSync(specPath, 'utf8'));
  const frame = spec.viewport_css ?? { width: 1280, height: 631 };
  const dpr = spec.dpr ?? 1.5;
  const outBuild = join(web, '.diff', 'build');
  const port = 4174;
  await new Promise((ok, ko) => vite(['build', '--outDir', outBuild], { VITE_REPLICA: '1' }).on('exit', (c) => (c === 0 ? ok() : ko(new Error('build failed')))));
  const server = vite(['preview', '--outDir', outBuild, '--port', String(port), '--strictPort']);
  try {
    await waitFor(`http://localhost:${port}/`);
    const { chromium } = await import('@playwright/test');
    const browser = await chromium.launch({ channel: 'chrome' });
    const page = await browser.newPage({ viewport: frame, deviceScaleFactor: dpr });
    if (spec.setup?.routes) {
      for (const [path, body] of Object.entries(spec.setup.routes)) {
        await page.route(`**${path}`, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
      }
    }
    await page.goto(`http://localhost:${port}${spec.route ?? '/'}`);
    await page.evaluate(() => document.fonts.ready);
    const shot = PNG.sync.read(await page.screenshot());
    await browser.close();
    const ref = readImage(refPath);
    let ours = resize(shot, ref.width);
    const h = Math.min(ours.height, ref.height);
    ours = crop(ours, ref.width, h);
    const refC = crop({ width: ref.width, height: ref.height, data: Buffer.from(ref.data) }, ref.width, h);
    const scale = ref.width / frame.width;
    const masks = (spec.masks ?? []).map((m) => ({ x: m.x * scale, y: m.y * scale, width: m.width * scale, height: m.height * scale }));
    const result = compareEdges(ours, refC, { masks });
    const dir = join(web, '.diff', id);
    writeReport(dir, ours, refC, result);
    const pct = (result.ratio * 100).toFixed(1);
    console.log(`${id}: ${pct} % edge pixels unmatched (warn over ${WARN_RATIO * 100} %) -> ${dir}`);
    if (result.ratio > WARN_RATIO) console.log('WARNING: over the warning level - open overlay.png and explain or fix.');
    return 0;
  } finally {
    server.kill();
  }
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
