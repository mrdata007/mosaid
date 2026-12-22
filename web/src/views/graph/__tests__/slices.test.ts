// F14 (screen test 2026-12-22): every slice of a pie had the same colour, and so had the legend. The colours are read
// from the stylesheets of both themes here, so a later change of the tiles' hues that makes slices alike fails this file.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sliceColours } from '../slices';

const css = (name: string) => readFileSync(join(process.cwd(), 'src/styles', name), 'utf8');
/** The custom properties of every block of a selector (the dark theme has more than one), the later one winning. */
function block(source: string, selector: string): Record<string, string> {
  const blocks = `\n${source.replace(/\r\n/g, '\n')}`.split(`\n${selector} {`).slice(1).map((b) => b.slice(0, b.indexOf('\n}')));
  if (blocks.length === 0) throw new Error(`no block ${selector}`);
  return Object.fromEntries(blocks.flatMap((b) => Array.from(b.matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g), (m) => [m[1]!, m[2]!.trim()])));
}
const light = { ...block(css('tokens.css'), ':root'), ...block(css('brand-map.css'), ':root'), ...block(css('customer.css'), 'html[data-customer]') };
const dark = { ...light, ...block(css('customer.css'), "html[data-customer][data-theme='dark']") };
/** The value a browser gives for a custom property of the theme (var() followed). */
const reader = (theme: Record<string, string>) => (name: string): string => {
  const ref = /^var\((--[a-z0-9-]+)\)$/.exec(theme[name] ?? '');
  return ref ? reader(theme)(ref[1]!) : (theme[name] ?? '');
};

const rgb = (hex: string) => [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }) as [number, number, number];
const luminance = (hex: string) => { const [r, g, b] = rgb(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
/** Seen distance of two colours (OKLab x 100): about 2 is the smallest one notices side by side. */
function distance(a: string, b: string): number {
  const lab = (hex: string) => {
    const [r, g, bl] = rgb(hex);
    const [l, m, s] = [0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl, 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl, 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl].map(Math.cbrt) as [number, number, number];
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  };
  const [x, y] = [lab(a), lab(b)];
  return Math.hypot(...x.map((v, i) => v - y[i]!)) * 100;
}

describe.each([['light', light, '#ffffff'], ['dark', dark, '#1d1c29']] as const)('the slices of a pie, %s theme', (_name, theme, page) => {
  const read = reader(theme);
  const colours = sliceColours(30, read);

  it('30 different colours, the first being the brand indigo', () => {
    expect(new Set(colours).size).toBe(30);
    expect(colours[0]).toBe(read('--mo-app-indigo').toLowerCase());
  });

  it('each at least 3:1 on the page behind the pie', () => {
    const paper = read('--o-color-surface');
    expect(paper === '#fff' ? '#ffffff' : paper).toBe(page);
    for (const c of colours) expect(ratio(c, page), c).toBeGreaterThanOrEqual(3);
  });

  it('any two of the first twelve are told apart, so the legend can be read', () => {
    for (let i = 0; i < 12; i++) for (let j = i + 1; j < 12; j++) expect(distance(colours[i]!, colours[j]!), `slices ${i} and ${j}`).toBeGreaterThan(5.5);
  });

  it('two slices that touch never look alike, the last and the first included, in a pie of any size', () => {
    for (let n = 2; n <= 70; n++) {
      const pie = sliceColours(n, read);
      for (const [i, c] of pie.entries()) expect(distance(c, pie[(i + 1) % n]!), `slices ${i} and ${(i + 1) % n} of ${n}`).toBeGreaterThan(3.5);
    }
  });
});

it('a theme value that is not a plain hex colour is used as it is', () => {
  expect(sliceColours(8, (name) => (name === '--mo-app-indigo' ? 'rebeccapurple' : ''))).toEqual(['rebeccapurple', '', '', '', '', '', 'rebeccapurple', '']);
});
