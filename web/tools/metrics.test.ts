import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareMetrics, parseSpec, type Metrics } from './metrics';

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
});
