import { describe, expect, it } from 'vitest';
import { comparison } from './comparison.js';
import type { Row } from './types.js';

const row: Row = {
  id: 'one', lang: 'fr', taskType: 'draft', pass: true, reason: 'ok', ms: 10, calls: 2,
  inputTokens: 1000, outputTokens: 100, cachedTokens: 400, unknownCalls: 0,
};
const rates = { input: 1, cachedInput: .5, output: 2 };
const run = { model: 'A', rates, rows: [row] };

describe('offline model comparison', () => {
  it('compares all languages and task types and bills cache reads only once', () => {
    const md = comparison([
      { ...run, model: 'History', baseline: true },
      { ...run, rows: [
        { ...row, id: 'two', lang: 'ar', ms: 90, pass: false, reason: 'plan_refused' },
        row,
        { ...row, id: 'three', lang: 'ary', taskType: 'read', ms: 20, pass: false, reason: 'plan_refused' },
      ] },
      { ...run, model: 'B', rates: { ...rates, output: 3 } },
    ]);
    expect(md).toContain('| Metric | History (historical) | A | B |');
    expect(md).toContain('| Overall passed | 1/1 (100.0%) | 1/3 (33.3%) | 1/1 (100.0%) |');
    expect(md).toContain('| Overall p50 / p95 ms | 10 / 10 | 20 / 90 | 10 / 10 |');
    expect(md).toContain('| Overall tokens | 1000 / 100 / 400 | 3000 / 300 / 1200 |');
    expect(md).toContain('| draft passed | 1/1 (100.0%) | 1/2 (50.0%) |');
    expect(md).toContain('| read passed | — | 0/1 (0.0%) | — |');
    expect(md).toContain('| Darija (ary) passed | — | 0/1 (0.0%) |');
    expect(md).toContain('| ar p50 / p95 ms | — / — | 90 / 90 |');
    expect(md).toContain('| fr mean EUR/task | 0.001000000 | 0.001000000 | 0.001100000 |');
    expect(md).toContain('| plan_refused | 0 | 2 | 0 |');
    expect(md).toContain('new evaluation spend is EUR 0.004100000');
  });

  it('retains reported partial usage and excludes incomplete tasks from the mean', () => {
    const md = comparison([{ ...run, expectedTasks: 63, rows: [
      { ...row, costEur: .02 },
      { ...row, id: 'two', unknownCalls: 1, pass: false, reason: 'missing_usage' },
    ] }]);
    expect(md).toContain('| Tasks recorded | 2/63 |');
    expect(md).toContain('| Calls missing usage | 1 |');
    expect(md).toContain('| Overall mean EUR/task | 0.020000000 |');
    expect(md).toContain('spend is incomplete. Reported usage accounts for EUR 0.021000000');
  });

  it('keeps unconverted history unpriced, supports empty runs and suppresses arbitrary text', () => {
    const md = comparison([
      { model: 'History', baseline: true, rows: [{ ...row, pass: false, reason: 'private response', id: 'private' }] },
      { ...run, rows: [] },
    ]);
    expect(md).toContain('| Reported EUR | — | 0.000000000 |');
    expect(md).toContain('| other | 1 | 0 |');
    expect(md).not.toMatch(/private|NaN|undefined|Infinity/);
  });

  it('rejects duplicate runs, repeated tasks and invalid pricing or usage', () => {
    expect(() => comparison([run, run])).toThrow();
    expect(() => comparison([{ ...run, rows: [row, row] }])).toThrow();
    expect(() => comparison([{ ...run, rates: { ...rates, input: NaN } }])).toThrow();
    expect(() => comparison([{ ...run, rows: [{ ...row, cachedTokens: 1001 }] }])).toThrow();
  });
});
