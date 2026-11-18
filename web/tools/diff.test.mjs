// Gate 2 tool, checked on synthetic images (plan W8).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareEdges, DEFAULT_TOLERANCE, insetRects, masksMinusChrome, resize, subtractRect, WARN_RATIO } from './diff.mjs';

const W = 200;
const H = 120;

/** A small "screen": a navbar band, two buttons, a table of three rows, drawn at offset dx. */
function scene({ dx = 0, dy = 0, fg = [20, 20, 30], bg = [255, 255, 255], extra = null } = {}) {
  const data = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W * H; i++) data.set([...bg, 255], i * 4);
  const rect = (x, y, w, h, c) => {
    for (let yy = y + dy; yy < y + dy + h; yy++)
      for (let xx = x + dx; xx < x + dx + w; xx++) if (xx >= 0 && xx < W && yy >= 0 && yy < H) data.set([...c, 255], (yy * W + xx) * 4);
  };
  rect(0, 0, W, 14, fg); // navbar
  rect(10, 22, 40, 12, fg); // primary button
  rect(56, 22, 30, 12, fg); // secondary button
  for (let r = 0; r < 3; r++) rect(10, 46 + r * 20, 170, 2, fg); // row lines
  rect(150, 50, 12, 8, fg); // a badge
  for (let g = 0; g < 12; g++) rect(14 + g * 6, 52, 2, 8, fg); // text-like glyph strokes
  if (extra) rect(extra.x - dx, extra.y - dy, extra.w, extra.h, fg);
  return { width: W, height: H, data };
}

describe('compareEdges', () => {
  it('identical -> 0 %', () => {
    expect(compareEdges(scene(), scene()).ratio).toBe(0);
  });

  it('shifted 1 px (across and down) -> under the warning level', () => {
    const r = compareEdges(scene(), scene({ dx: 1, dy: 1 }));
    expect(r.ratio).toBeLessThan(WARN_RATIO);
  });

  it(`shifted 4 px (tolerance ${DEFAULT_TOLERANCE}) (across and down) -> over the warning level`, () => {
    const r = compareEdges(scene(), scene({ dx: 4, dy: 4 }));
    expect(r.ratio).toBeGreaterThan(WARN_RATIO);
  });

  it('recoloured (same shapes, other hues) -> 0 %', () => {
    const r = compareEdges(scene(), scene({ fg: [59, 43, 245], bg: [255, 244, 191] }));
    expect(r.ratio).toBe(0);
  });

  it('a difference inside a masked region is ignored', () => {
    const a = scene();
    const b = scene({ extra: { x: 100, y: 100, w: 30, h: 10 } });
    expect(compareEdges(a, b).ratio).toBeGreaterThan(0);
    expect(compareEdges(a, b, { masks: [{ x: 95, y: 95, width: 45, height: 22 }] }).ratio).toBe(0);
  });

  it('chrome number: only the pixels inside the chrome regions count', () => {
    const a = scene();
    const b = scene({ extra: { x: 100, y: 100, w: 30, h: 10 } }); // a difference in the data area only
    const navbar = [{ x: 0, y: 18, width: W, height: 20 }]; // the button row
    expect(compareEdges(a, b).ratio).toBeGreaterThan(0);
    expect(compareEdges(a, b, { regions: navbar }).ratio).toBe(0);
    const c = scene({ extra: { x: 120, y: 24, w: 20, h: 6 } }); // a difference in the button row
    expect(compareEdges(a, c, { regions: navbar }).ratio).toBeGreaterThan(compareEdges(a, c).ratio);
  });

  it('a data mask never hides a chrome box (menu over the rows)', () => {
    const rows = { x: 0, y: 40, width: 200, height: 80 };
    const menu = { x: 50, y: 30, width: 60, height: 40 };
    const parts = subtractRect(rows, menu);
    const area = (r) => r.width * r.height;
    expect(parts.reduce((n, r) => n + area(r), 0)).toBe(area(rows) - 60 * 30);
    expect(subtractRect(rows, { x: 0, y: 0, width: 10, height: 10 })).toEqual([rows]);
    // a difference inside the menu box is still counted, one in the rows around it is not
    const a = scene();
    const inMenu = scene({ extra: { x: 60, y: 100, w: 20, h: 6 } });
    const masks = masksMinusChrome([{ x: 0, y: 44, width: W, height: 76 }], [{ x: 55, y: 95, width: 40, height: 20 }]);
    expect(compareEdges(a, inMenu, { masks }).ratio).toBeGreaterThan(0);
    const aroundMenu = scene({ extra: { x: 120, y: 100, w: 20, h: 6 } });
    expect(compareEdges(a, aroundMenu, { masks }).ratio).toBe(0);
  });

  it('art masks (W10c): the inside of our own artwork is ignored, its outline still counts', () => {
    const a = scene();
    const box = { x: 55, y: 95, width: 40, height: 20 };
    const art = insetRects([box], 3);
    expect(art).toEqual([{ x: 58, y: 98, width: 34, height: 14 }]);
    expect(insetRects([{ x: 0, y: 0, width: 4, height: 4 }], 2)).toEqual([]);
    const inside = scene({ extra: { x: 65, y: 101, w: 10, h: 6 } });
    expect(compareEdges(a, inside).ratio).toBeGreaterThan(0);
    expect(compareEdges(a, inside, { masks: art }).ratio).toBe(0);
    const onOutline = scene({ extra: { x: 55, y: 95, w: 2, h: 20 } });
    expect(compareEdges(a, onOutline, { masks: art }).ratio).toBeGreaterThan(0);
  });

  it('refuses images of different sizes', () => {
    expect(() => compareEdges(scene(), resize(scene(), 100))).toThrow(/size differs/);
  });
});

describe('npm run diff', () => {
  it('missing reference -> prints "no reference" and exits 0', () => {
    const r = spawnSync(process.execPath, [join(process.cwd(), 'tools/diff.mjs'), 'ZZ-99-not-a-screen'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('no reference');
  });
});
