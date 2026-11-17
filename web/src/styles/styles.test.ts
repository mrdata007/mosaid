import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const read = (p: string) => readFileSync(join(web, p));

describe('styles', () => {
  it('tokens.css is byte-identical to design/tokens.css', () => {
    expect(read('src/styles/tokens.css').equals(read('../design/tokens.css'))).toBe(true);
  });

  it('metrics are still provisional (W10 replaces them with measured numbers)', () => {
    const css = read('src/styles/odoo-metrics.css').toString('utf8');
    const values = css.split('\n').filter((l) => /^\s*--o-[a-z-]+:/.test(l));
    expect(values.length).toBeGreaterThan(10);
    for (const line of values) expect(line).toContain('/* provisional */');
  });

  it('brand map holds no colour of its own: every role points to a Mosaid token', () => {
    const css = read('src/styles/brand-map.css').toString('utf8');
    const values = css.split('\n').filter((l) => /^\s*--o-/.test(l));
    expect(values.length).toBeGreaterThan(10);
    for (const line of values) expect(line).toMatch(/:\s*var\(--mo-[a-z0-9-]+\);/);
  });
});
