// No text under 12 px (DESIGN.md 4.3). Sizes are read from every stylesheet: px as written, rem and em against the 14 px
// office root. odoo-metrics.css keeps the reference's measured values for the replica; base.css raises them for customers.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const sheets = (readdirSync(src, { recursive: true }) as string[]).filter((f) => f.endsWith('.css')).map((f) => f.replaceAll('\\', '/'));
const ROOT = 14;

function tooSmall(css: string): string[] {
  const out: string[] = [];
  for (const [declaration, value = ''] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(?<![-\w])font(?:-size)?\s*:\s*([^;{}]+)/g)) {
    const size = value.split('/')[0] ?? '';
    const under = [...size.matchAll(/(?<![\w.-])(\d*\.?\d+)(px|rem|em|%)/g)].some(([, n, unit]) =>
      (unit === 'px' ? Number(n) : unit === '%' ? (Number(n) * ROOT) / 100 : Number(n) * ROOT) < 12);
    if (under || /\b(smaller|x-small|xx-small)\b/.test(size)) out.push(declaration.trim());
  }
  return out;
}

describe('font sizes', () => {
  it('no stylesheet writes a text size under 12 px', () => {
    const found = sheets.filter((f) => f !== 'styles/odoo-metrics.css')
      .flatMap((f) => tooSmall(readFileSync(join(src, f), 'utf8')).map((d) => `${f}: ${d}`));
    expect(found).toEqual([]);
  });

  it('every small size of the reference metrics is raised to 12 px on customer screens', () => {
    const metrics = readFileSync(join(src, 'styles/odoo-metrics.css'), 'utf8');
    const small = [...metrics.matchAll(/(--o-[a-z0-9-]*font[a-z0-9-]*):\s*(\d*\.?\d+)px/g)].filter(([, , n]) => Number(n) < 12).map(([, name]) => name);
    const base = readFileSync(join(src, 'styles/base.css'), 'utf8');
    for (const name of small) expect(base, name).toMatch(new RegExp(`html\\[data-customer\\][^}]*${name}:\\s*var\\(--mo-text-xs\\)`));
  });
});
