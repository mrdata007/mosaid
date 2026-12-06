import { describe, expect, it } from 'vitest';
import { stockChip } from '../stock';

describe('stockChip', () => {
  it('Rupture when usable is 0 or less', () => {
    expect(stockChip({ usableQtyBase: '0.000', belowMin: false })?.labelKey).toBe('inventaire:stock.chip.out');
    expect(stockChip({ usableQtyBase: '-2.000', belowMin: true })?.tone).toBe('danger');
  });
  it('Bas when under the minimum', () => {
    expect(stockChip({ usableQtyBase: '3.000', belowMin: true })).toMatchObject({ tone: 'warning', labelKey: 'inventaire:stock.chip.low' });
  });
  it('no chip otherwise', () => {
    expect(stockChip({ usableQtyBase: '3.000', belowMin: false })).toBeNull();
  });
});
