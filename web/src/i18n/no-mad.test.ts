// Plan W10c-1: the screen says "DH". The ISO code is allowed only where amounts are read from what a
// person typed (the parser and its tests); anywhere else in web/src it is a mistake.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(process.cwd(), 'src');
const allowed = new Set(['views/form/parse.ts', 'views/form/__tests__/parse.test.ts', 'i18n/no-mad.test.ts']);
const code = ['M', 'A', 'D'].join('');
const pattern = new RegExp(`(?<![A-Za-z])${code}(?![A-Za-z])`);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const offenders = (skip: Set<string>) =>
  files(src)
    .map((p) => relative(src, p).split(sep).join('/'))
    .filter((rel) => !skip.has(rel) && /\.(tsx?|json|css)$/.test(rel))
    .filter((rel) => pattern.test(readFileSync(join(src, rel), 'utf8')));

describe('currency label', () => {
  it('no literal ISO currency code in web/src outside the amount parser', () => {
    expect(offenders(allowed)).toEqual([]);
  });

  it('the meta-test sees the parser once it is not allowed any more', () => {
    expect(pattern.test(`90 720,00 ${code}`)).toBe(true);
    expect(pattern.test('MADE')).toBe(false);
    expect(offenders(new Set())).toContain('views/form/parse.ts');
  });
});
