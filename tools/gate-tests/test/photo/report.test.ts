import { describe, expect, it } from 'vitest';
import { renderReport } from '../../src/photo/report.js';
import type { PhotoScore, Summary } from '../../src/photo/types.js';

function summary(over: Partial<Summary>): Summary {
  return {
    photos: 10,
    itemRate: 0.95,
    qtyExactRate: 0.85,
    qtyWithin10Rate: 0.9,
    unitMismatch: 0,
    extraLines: 0,
    ...over,
  };
}

const score: PhotoScore = {
  truthLines: 2,
  itemsFound: 2,
  qtyExact: 2,
  qtyWithin10pct: 2,
  unitMismatch: 0,
  extraLines: 0,
};

const base = {
  model: 'claude-opus-5-5',
  perPhoto: [{ photo: 'p1.jpg', score }],
  dataProblems: [] as string[],
  costUSD: 0.5,
};

describe('renderReport', () => {
  it('says PASS when items >= 90% and exact quantities >= 80%', () => {
    const md = renderReport({ ...base, summary: summary({}) });
    expect(md).toContain('PASS');
    expect(md).not.toContain('FAIL');
    expect(md).toContain('claude-opus-5-5');
    expect(md).toContain('$0.50');
  });

  it('says FAIL with the fallback when exact quantities are below 80%', () => {
    const md = renderReport({ ...base, summary: summary({ qtyExactRate: 0.7 }) });
    expect(md).toContain('FAIL — use tap-and-count fallback');
  });

  it('says FAIL when items are below 90%', () => {
    const md = renderReport({ ...base, summary: summary({ itemRate: 0.89 }) });
    expect(md).toContain('FAIL — use tap-and-count fallback');
  });

  it('counts errored photos', () => {
    const md = renderReport({
      ...base,
      summary: summary({}),
      perPhoto: [
        { photo: 'p1.jpg', score },
        { photo: 'p2.jpg', error: 'api_error: rate limited' },
        { photo: 'p3.jpg', error: 'refusal: model refused to answer' },
      ],
    });
    expect(md).toContain('Errors: 2');
    expect(md).toContain('rate limited');
  });

  it('lists data problems under their own heading', () => {
    const md = renderReport({
      ...base,
      summary: summary({}),
      dataProblems: ['photo without truth: x.jpg', 'truth without photo: y.jpg'],
    });
    const section = md.split('## Data problems')[1] ?? '';
    expect(section).toContain('photo without truth: x.jpg');
    expect(section).toContain('truth without photo: y.jpg');
  });

  it('says None when there are no data problems', () => {
    const md = renderReport({ ...base, summary: summary({}) });
    expect(md.split('## Data problems')[1]).toContain('None');
  });

  it('shows unit mismatches separately', () => {
    const md = renderReport({ ...base, summary: summary({ unitMismatch: 3 }) });
    expect(md).toMatch(/Unit mismatch[^\n]*3/);
  });
});
