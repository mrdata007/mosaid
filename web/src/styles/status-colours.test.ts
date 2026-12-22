// Status colours (owner decision 2026-12-14, "Option A, orange braise"): no yellow; watch = warm red-orange,
// draft = brand indigo. Every value is read from the stylesheets and its WCAG 2 contrast computed here, so a
// later edit that breaks a ratio fails this file.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const css = (p: string) => readFileSync(join(web, p), 'utf8');

/** The declarations of one rule block, var() resolved against the same block then :root of tokens.css. */
function block(source: string, selector: string): Record<string, string> {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block ${selector}`);
  const body = source.slice(start, source.indexOf('\n}', start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) out[m[1]!] = m[2]!.trim();
  return out;
}
const tokens = block(css('src/styles/tokens.css'), ':root');
const brandMap = block(css('src/styles/brand-map.css'), ':root');
const customer = css('src/styles/customer.css');
const light = { ...tokens, ...brandMap, ...block(customer, 'html[data-customer]') };
const dark = { ...light, ...block(customer, "html[data-customer][data-theme='dark']") };
function value(map: Record<string, string>, name: string, depth = 0): string {
  const v = map[name];
  if (!v || depth > 8) throw new Error(`no value for ${name}`);
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(v);
  if (ref) return value(map, ref[1]!, depth + 1);
  const mix = /^color-mix\(in srgb, var\((--[a-z0-9-]+)\) (\d+)%, var\((--[a-z0-9-]+)\)\)$/.exec(v);
  if (!mix) return v.toLowerCase();
  const [a, b, part] = [value(map, mix[1]!, depth + 1), value(map, mix[3]!, depth + 1), Number(mix[2]) / 100];
  const byte = (h: string, i: number) => parseInt(h.slice(1 + 2 * i, 3 + 2 * i), 16);
  return `#${[0, 1, 2].map((i) => Math.round(byte(a, i) * part + byte(b, i) * (1 - part)).toString(16).padStart(2, '0')).join('')}`;
}

const channel = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => channel(parseInt(h.slice(i, i + 2), 16) / 255));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function ratio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** Hue in degrees and "is it yellow": 40-70 deg with some saturation. */
function hue(hex: string): { h: number; s: number } {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return { h: 0, s: 0 };
  let deg = max === r ? 60 * (((g - b) / d) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  if (deg < 0) deg += 360;
  return { h: deg, s: d };
}

describe('status colours: orange braise for watch, indigo for draft (2026-12-14)', () => {
  it('light: the values the owner approved', () => {
    expect(value(light, '--mo-warn')).toBe('#d9480f');
    expect(value(light, '--mo-warn-ink')).toBe('#8a2b06');
    expect(value(light, '--mo-warn-bg')).toBe('#ffe8dd');
    expect(value(light, '--mo-draft-ink')).toBe('#2217a3');
    expect(value(light, '--mo-draft-bg')).toBe('#e7e5fe');
    expect(value(tokens, '--mo-draft-ink')).toBe(value(tokens, '--mo-indigo-press'));
    expect(value(tokens, '--mo-draft-bg')).toBe(value(tokens, '--mo-indigo-100'));
  });

  it('dark: the values the owner approved', () => {
    expect(value(dark, '--mo-warn')).toBe('#ff8a5b');
    expect(value(dark, '--mo-warn-ink')).toBe('#ffb08a');
    expect(value(dark, '--mo-warn-bg')).toBe('#3a1a0d');
    expect(value(dark, '--mo-draft')).toBe('#2e2873');
    expect(value(dark, '--mo-draft-ink')).toBe('#a49dfb');
    expect(value(dark, '--mo-draft-bg')).toBe('#1b1846');
  });

  for (const [theme, map, surfaces] of [
    ['light', light, ['#ffffff', '#f3f3f8', '#f8f8fc']],
    ['dark', dark, ['#121119', '#1d1c29', '#27263a']],
  ] as const) {
    it(`${theme}: text on its tint >= 4.5:1, shapes >= 3:1 on every surface and on their tint`, () => {
      const v = (n: string) => value(map, n);
      expect(ratio(v('--mo-warn-ink'), v('--mo-warn-bg'))).toBeGreaterThanOrEqual(4.5);
      expect(ratio(v('--mo-draft-ink'), v('--mo-draft-bg'))).toBeGreaterThanOrEqual(4.5);
      expect(ratio(v('--mo-warn'), v('--mo-warn-bg'))).toBeGreaterThanOrEqual(3);
      // the draft document's outline carries its contrast; against its own light fill too
      expect(ratio(v('--mo-draft-ink'), v('--mo-draft'))).toBeGreaterThanOrEqual(4.5);
      for (const s of surfaces) {
        expect(ratio(v('--mo-warn'), s)).toBeGreaterThanOrEqual(3);
        expect(ratio(v('--mo-warn-ink'), s)).toBeGreaterThanOrEqual(4.5);
        expect(ratio(v('--mo-draft-ink'), s)).toBeGreaterThanOrEqual(4.5);
      }
    });
  }

  it('the computed ratios are the ones written in the comments', () => {
    const r = (a: string, b: string) => Number(ratio(a, b).toFixed(2));
    expect(r('#d9480f', '#ffffff')).toBe(4.3);
    expect(r('#d9480f', '#f3f3f8')).toBe(3.89);
    expect(r('#d9480f', '#f8f8fc')).toBe(4.06);
    expect(r('#d9480f', '#ffe8dd')).toBe(3.65);
    expect(r('#8a2b06', '#ffe8dd')).toBe(7.34);
    expect(r('#2217a3', '#e7e5fe')).toBe(9.91);
    expect(r('#2217a3', '#b8b2fc')).toBe(6.29);
    expect(r('#ff8a5b', '#1d1c29')).toBe(7.23);
    expect(r('#ffb08a', '#3a1a0d')).toBe(8.87);
    expect(r('#a49dfb', '#1b1846')).toBe(6.95);
    expect(r('#a49dfb', '#2e2873')).toBe(5.27);
  });

  it('no status token is yellow any more (hue 40-70 deg), light or dark', () => {
    for (const map of [light, dark]) {
      for (const n of ['--mo-warn', '--mo-warn-ink', '--mo-warn-bg', '--mo-draft', '--mo-draft-ink', '--mo-draft-bg']) {
        const { h, s } = hue(value(map, n));
        expect({ n, yellow: s > 0.08 && h >= 40 && h <= 70 }).toEqual({ n, yellow: false });
      }
    }
  });

  it('the dashed border still marks a draft (it is what tells it from an info pill on the same tint)', () => {
    expect(tokens['--mo-draft-border']).toBe('1px dashed var(--mo-draft-ink)');
  });

  it('chatter --o-color-following meets WCAG 2.2 AA (>= 4.5:1) in light and dark themes (BUG-042)', () => {
    const lightInk = value(light, '--o-color-following');
    for (const s of ['#ffffff', '#f3f3f8', '#f8f8fc']) {
      expect(ratio(lightInk, s)).toBeGreaterThanOrEqual(4.5);
    }
    const darkInk = value(dark, '--o-color-following');
    for (const s of ['#121119', '#1d1c29', '#27263a']) {
      expect(ratio(darkInk, s)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// 2026-12-22: words that kept a colour made for white paper could not be read in the dark (8 screens, 1.0 to 2.13:1).
// The same screens are opened and measured in the browser by e2e/dark-words.spec.ts and e2e/activity-view-fit.spec.ts.
describe('dark mode: words have a dark colour of their own', () => {
  const SHEETS = { light: ['#ffffff', '#f3f3f8', '#f8f8fc'], dark: ['#121119', '#1d1c29', '#27263a'] };

  it('good news in words (money in, done, planned): 4.5:1 in both themes, and light keeps the green it had', () => {
    for (const s of SHEETS.light) expect(ratio(value(light, '--o-color-text-success'), s)).toBeGreaterThanOrEqual(4.5);
    for (const s of SHEETS.dark) expect(ratio(value(dark, '--o-color-text-success'), s)).toBeGreaterThanOrEqual(4.5);
    expect(value(light, '--o-color-text-success')).toBe(value(light, '--o-color-badge-success'));
  });

  it('the green fill of a pill is never the colour of words: it has no dark value', () => {
    const files = (readdirSync(join(web, 'src'), { recursive: true }) as string[]).filter((f) => f.endsWith('.css'));
    expect(files.length).toBeGreaterThan(100);
    expect(files.filter((f) => /(?:^|[;{\s])color:\s*var\(--o-color-badge-success\)/.test(css(join('src', f))))).toEqual([]);
  });

  it('the column titles of a pivot', () => {
    for (const s of SHEETS.dark) expect(ratio(value(dark, '--o-color-pivot-measure'), s)).toBeGreaterThanOrEqual(4.5);
  });

  it('Capture: its pale indigo washes turn dark under light words, and its indigo words light on a dark page', () => {
    const capture = { ...dark, ...block(css('src/apps/capture/capture.css'), "html[data-customer][data-theme='dark'] [class*='mo-cap']") };
    for (const wash of ['--mo-indigo-50', '--mo-indigo-100']) {
      for (const ink of ['--mo-text', '--mo-text-2', '--mo-muted', '--mo-indigo-press']) {
        expect({ wash, ink, ok: ratio(value(capture, ink), value(capture, wash)) >= 4.5 }).toEqual({ wash, ink, ok: true });
      }
    }
    for (const s of SHEETS.dark) expect(ratio(value(capture, '--mo-indigo-press'), s)).toBeGreaterThanOrEqual(4.5);
    // a pill still shows on the chosen document's card
    expect(value(capture, '--mo-indigo-100')).not.toBe(value(capture, '--mo-indigo-50'));
  });

  it('the ratios written in the comments', () => {
    const r = (a: string, b: string) => Number(ratio(a, b).toFixed(2));
    expect(r('#075e39', '#1d1c29')).toBe(2.13);
    expect(r('#c6c5d3', '#1d1c29')).toBe(9.86);
    expect(r('#d7d3ff', '#30295e')).toBe(9.13);
    expect(r('#ffe8dd', '#ffffff')).toBe(1.18);
  });
});
