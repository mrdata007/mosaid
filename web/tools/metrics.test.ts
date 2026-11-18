import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareMetrics, expectedColor, parseColor, parseSpec, sameColor, SWAP, type Metrics } from './metrics';

const spec = parseSpec(JSON.parse(readFileSync(join(process.cwd(), 'tools/fixtures/sample-spec.json'), 'utf8')));
const exact = (): Record<string, Metrics> => structuredClone(spec.elements);

describe('metrics gate', () => {
  it('reads the sample spec (frame and elements)', () => {
    expect(spec.viewport_css).toEqual({ width: 1280, height: 631 });
    expect(spec.dpr).toBe(1.5);
    expect(Object.keys(spec.elements)).toEqual(['#btn']);
  });

  it('same numbers -> pass', () => {
    expect(compareMetrics(spec.elements, exact())).toEqual([]);
  });

  it('1 px off on a box value -> pass', () => {
    const a = exact();
    a['#btn']!.height = 33;
    a['#btn']!.x = 15.2;
    expect(compareMetrics(spec.elements, a)).toEqual([]);
  });

  it('2 px planted difference -> fail', () => {
    const a = exact();
    a['#btn']!.height = 34;
    expect(compareMetrics(spec.elements, a)).toEqual(['#btn.height: expected 32, got 34']);
  });

  it('font size, weight, line height must be exact', () => {
    const a = exact();
    a['#btn']!.fontSize = 13;
    a['#btn']!.fontWeight = 400;
    a['#btn']!.lineHeight = 21.5;
    expect(compareMetrics(spec.elements, a)).toHaveLength(3);
  });

  it('border 0.667 (1 device px at 150 %) counts as 1 px CSS; 0 does not', () => {
    const a = exact();
    a['#btn']!.borderWidth = 0.667;
    expect(compareMetrics(spec.elements, a)).toEqual([]);
    a['#btn']!.borderWidth = 0;
    expect(compareMetrics(spec.elements, a)).toHaveLength(1);
  });

  it('missing element -> fail', () => {
    expect(compareMetrics(spec.elements, { '#btn': null })).toEqual(['#btn: element not found']);
  });

  it('refuses a spec with an unknown metric', () => {
    expect(() => parseSpec({ ...spec, elements: { a: { colour: 3 } } })).toThrow(/unknown metric/);
  });

  it('refuses a colour key that is not a colour, and a number key that is a string', () => {
    expect(() => parseSpec({ ...spec, elements: { a: { color: 'teal-ish' } } })).toThrow(/not a colour/);
    expect(() => parseSpec({ ...spec, elements: { a: { width: '3' } } })).toThrow(/not a number/);
    expect(parseSpec({ ...spec, elements: { a: { color: '#374151', backgroundColor: 'transparent', borderColor: 'rgba(0, 0, 0, 0.25)' } } }).elements.a).toBeDefined();
  });
});

describe('metrics gate: colours (W-D4b §2)', () => {
  const SWAPPED = { '--mo-indigo': 'rgb(59, 43, 245)', '--mo-indigo-hover': 'rgb(45, 31, 208)', '--mo-indigo-100': 'rgb(231, 229, 254)' };

  it('parses the catalogue forms and the computed forms', () => {
    expect(parseColor('#374151')).toEqual([55, 65, 81, 1]);
    expect(parseColor('#fff')).toEqual([255, 255, 255, 1]);
    expect(parseColor('rgb(55, 65, 81)')).toEqual([55, 65, 81, 1]);
    expect(parseColor('rgba(0, 0, 0, 0.25)')).toEqual([0, 0, 0, 0.25]);
    expect(parseColor('rgb(0 0 0 / 25%)')).toEqual([0, 0, 0, 0.25]);
    expect(parseColor('transparent')).toEqual([0, 0, 0, 0]);
    expect(parseColor('purple')).toBeNull();
  });

  it('colours are exact: the catalogued hex = the computed rgb; one step off fails', () => {
    expect(compareMetrics({ a: { color: '#374151', backgroundColor: '#ffffff' } }, { a: { color: 'rgb(55, 65, 81)', backgroundColor: 'rgb(255, 255, 255)' } })).toEqual([]);
    expect(compareMetrics({ a: { color: '#374151' } }, { a: { color: 'rgb(55, 65, 84)' } })).toEqual(['a.color: expected #374151, got rgb(55, 65, 84)']);
    expect(sameColor('transparent', 'rgba(0, 0, 0, 0)')).toBe(true);
    expect(sameColor('#ffffff', 'rgba(255, 255, 255, 0)')).toBe(false);
  });

  it('the swap table is the only mapping: purple -> indigo passes, purple shown raw fails, any other colour is never swapped', () => {
    expect(Object.keys(SWAP).sort()).toEqual(['#52374b', '#714b67', '#f1edf0']);
    const want = { btn: { backgroundColor: '#714b67', color: '#ffffff' } };
    expect(compareMetrics(want, { btn: { backgroundColor: 'rgb(59, 43, 245)', color: 'rgb(255, 255, 255)' } }, SWAPPED)).toEqual([]);
    expect(compareMetrics(want, { btn: { backgroundColor: 'rgb(113, 75, 103)', color: 'rgb(255, 255, 255)' } }, SWAPPED)).toEqual([
      'btn.backgroundColor: expected #714b67 (swapped: rgb(59, 43, 245)), got rgb(113, 75, 103)',
    ]);
    expect(expectedColor('#017e84', SWAPPED)).toBe('#017e84');
    expect(() => expectedColor('#714b67', {})).toThrow(/no value/);
  });
});
