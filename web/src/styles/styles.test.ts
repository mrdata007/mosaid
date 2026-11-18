import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = process.cwd();
const read = (p: string) => readFileSync(join(web, p));

describe('styles', () => {
  it('tokens.css is byte-identical to design/tokens.css', () => {
    expect(read('src/styles/tokens.css').equals(read('../design/tokens.css'))).toBe(true);
  });

  it('metrics are measured: no provisional value left (W10); every variable has a value', () => {
    const css = read('src/styles/odoo-metrics.css').toString('utf8');
    expect(css).not.toMatch(/provisional/i);
    const values = css.split('\n').filter((l) => /^\s*--o-[a-z0-9-]+:/.test(l));
    expect(values.length).toBeGreaterThan(80);
    for (const line of values) expect(line).toMatch(/:\s*\S.*;/);
  });

  it('office screens use the measured system font stack (Segoe UI on Windows), no font of the reference', () => {
    const css = read('src/styles/odoo-metrics.css').toString('utf8');
    const font = /--o-font:\s*([^;]+);/.exec(css)?.[1] ?? '';
    expect(font).toMatch(/^-apple-system, BlinkMacSystemFont, "Segoe UI"/);
    expect(font.toLowerCase()).not.toContain('unicode support');
  });

  it('brand map holds no colour of its own: every role points to a Mosaid token', () => {
    const css = read('src/styles/brand-map.css').toString('utf8');
    const values = css.split('\n').filter((l) => /^\s*--o-/.test(l));
    expect(values.length).toBeGreaterThan(10);
    for (const line of values) expect(line).toMatch(/:\s*var\(--mo-[a-z0-9-]+\);/);
  });
});
