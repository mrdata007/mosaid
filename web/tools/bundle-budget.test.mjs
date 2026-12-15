import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { analyse, BUDGET_GZIP, entryScripts, main, staticImports } from './bundle-budget.mjs';

function dist(files) {
  const d = mkdtempSync(join(tmpdir(), 'budget-'));
  mkdirSync(join(d, 'assets'));
  for (const [name, body] of Object.entries(files)) writeFileSync(join(d, name), body);
  return d;
}

const HTML = '<script type="module" crossorigin src="/assets/index.js"></script>';

describe('bundle budget (W10b-8)', () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});

  it('reads static imports, not dynamic ones', () => {
    const code = 'import{a as b}from"./shared.js";import"./side.js";export*from"./re.js";const x=()=>import("./lazy.js");';
    expect(staticImports(code).sort()).toEqual(['./re.js', './shared.js', './side.js']);
    expect(entryScripts(`${HTML}<link rel="modulepreload" crossorigin href="/assets/pre.js">`)).toEqual(['/assets/index.js', '/assets/pre.js']);
  });

  it('first load = entry + its static imports (transitively); dynamic imports are lazy', () => {
    const d = dist({
      'index.html': HTML,
      'assets/index.js': 'import"./shared.js";const v=()=>import("./ListView.js");',
      'assets/shared.js': 'import"./deep.js";export const s=1;',
      'assets/deep.js': 'export const d=1;',
      'assets/ListView.js': 'import"./shared.js";export const L=1;',
    });
    const r = analyse(d);
    expect(r.first.map((x) => x.file).sort()).toEqual(['assets/deep.js', 'assets/index.js', 'assets/shared.js']);
    expect(r.lazy.map((x) => x.file)).toEqual(['assets/ListView.js']);
    expect(main([d])).toBe(0);
  });

  it('fails over the budget (252 kB gzip) of first-load JS; the same bytes behind a dynamic import do not count', () => {
    const big = `export const b="${randomBytes(Math.ceil(BUDGET_GZIP * 1.2)).toString('base64')}";`;
    const d = dist({ 'index.html': HTML, 'assets/index.js': 'import"./big.js";', 'assets/big.js': big });
    expect(analyse(d).firstGzip).toBeGreaterThan(BUDGET_GZIP);
    expect(main([d])).toBe(1);
    const lazy = dist({ 'index.html': HTML, 'assets/index.js': 'const b=()=>import("./big.js");', 'assets/big.js': big });
    expect(main([lazy])).toBe(0);
  });
});
