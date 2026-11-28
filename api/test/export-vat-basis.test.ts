// 0727 (GA-01 phase 1, review S2): the tax report export and the accountant workbook label the purchase side of a
// company on the 'ttc' cost basis "TVA non récupérable (incluse dans les coûts)", as the screen does; 'ht' keeps
// "TVA déductible". Pure: the rows and the side column as written to the file.
import type { OpOutput, vatSummary } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { choice } from '../src/export/lists/labels.js';
import { vatRows } from '../src/export/reports.js';

const VAT: OpOutput<typeof vatSummary> = {
  lines: [
    { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 500000, vatCentimes: 100000 },
    { side: 'deductible', source: 'supplier_invoice', vatRateBp: 2000, baseHtCentimes: 20000, vatCentimes: 4000 },
  ],
  settled: [
    { side: 'collected', vatCentimes: 80000 },
    { side: 'deductible', vatCentimes: 4000 },
  ],
};
const side = choice('side', 'Sens', 'الاتجاه', 'side');
const sides = (ttc: boolean, lang: 'fr' | 'ar') => vatRows(VAT, lang, ttc).map((r) => side.get(r, lang));

describe('VAT export rows by cost basis (0727)', () => {
  it("'ht' (and the default): the purchase side stays TVA déductible", () => {
    expect(sides(false, 'fr')).toEqual(['TVA collectée', 'TVA déductible', 'TVA collectée', 'TVA déductible']);
    expect(vatRows(VAT, 'fr').map((r) => r.side)).toEqual(['collected', 'deductible', 'collected', 'deductible']);
  });

  it("'ttc': the purchase side reads non récupérable, in both languages; amounts untouched", () => {
    expect(sides(true, 'fr')).toEqual([
      'TVA collectée',
      'TVA non récupérable (incluse dans les coûts)',
      'TVA collectée',
      'TVA non récupérable (incluse dans les coûts)',
    ]);
    expect(sides(true, 'ar')[1]).toBe('ضريبة غير قابلة للاسترجاع (مدرجة في التكاليف)');
    expect(vatRows(VAT, 'fr', true).map((r) => r.vatCentimes)).toEqual([100000, 4000, 80000, 4000]);
  });
});
