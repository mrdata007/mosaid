import { describe, expect, it } from 'vitest';
import { report } from './report.js';
import type { Row } from './types.js';

const base: Row = {
  id: 'fr-1', lang: 'fr', taskType: 'draft', pass: true, reason: '', ms: 10, calls: 2,
  inputTokens: 1000, outputTokens: 100, cachedTokens: 400, unknownCalls: 0,
};

describe('Hydrogen evaluation report', () => {
  it('prices cache hits once, compares identical uncached tokens and groups errors and pass rates', () => {
    const md = report([
      base,
      { ...base, id: 'ar-1', lang: 'ar', pass: false, reason: 'blocked', ms: 30 },
      { ...base, id: 'ary-1', lang: 'ary', taskType: 'read', pass: false, reason: 'blocked', ms: 80 },
    ]);
    expect(md).toContain('| Overall | 1/3 | 33.3% |');
    expect(md).toContain('| Darija (ary) | 0/1 | 0.0% |');
    expect(md).toContain('| draft | 1/2 | 50.0% |');
    expect(md).toContain('| Overall | 3 | 3 | 40 / 30 / 80 |');
    expect(md).toContain('| draft | 2 | 2 | 20 / 10 / 30 |');
    expect(md).toContain('- blocked (2) — ar-1, ary-1');
    expect(md).toContain('| fr-1 | fr | draft | Pass | 2 | 0 | 10 | 1000 | 100 | 400 | 0.001680000 | 0.002250000 |');
    expect(md).toContain('USD 0.005040000');
    expect(md).toContain('USD 0.006750000');
  });

  it('excludes partial usage from cost and token statistics while retaining its spend and latency', () => {
    const md = report([
      base, { ...base, id: 'partial', ms: 20, unknownCalls: 1, inputTokens: 100, cachedTokens: 0, outputTokens: 0 },
      { ...base, id: 'missing', ms: 60, unknownCalls: 2, inputTokens: 0, cachedTokens: 0, outputTokens: 0 },
    ]);
    expect(md).toContain('Total spend is unknown');
    expect(md).toContain('incomplete for 3 calls');
    expect(md).toContain('USD 0.001830000');
    expect(md).toContain('| Overall | 3 | 1 | 30 / 20 / 60 | 1000 / 1000 / 1000 |');
    expect(md).toContain('| missing | fr | draft | Pass | 2 | 2 | 60 | — | — | — | — | — |');
  });

  it('shows coverage and avoids invalid statistics if the run stops before its first case', () => {
    const md = report([]);
    expect(md).toContain('0 of 63 cases recorded');
    expect(md).toContain('| Overall | 0/0 | — |');
    expect(md).not.toMatch(/NaN|Infinity|undefined/);
  });
});
