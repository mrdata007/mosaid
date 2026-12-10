import { describe, expect, it } from 'vitest';
import { formatMoney, formatNumber0, formatNumber2 } from './format';

const NN = ' ';

describe('money format: thousands are always grouped, whatever the size', () => {
  it.each([
    [0, '0,00'],
    [12_345, '123,45'],
    [480_000_000, `4${NN}800${NN}000,00`],
    [2_366_231_245, `23${NN}662${NN}312,45`],
    [2_366_351_245, `23${NN}663${NN}512,45`],
    [-2_366_231_245, `-23${NN}662${NN}312,45`],
    [100_000_000_000, `1${NN}000${NN}000${NN}000,00`],
  ])('%i centimes', (centimes, text) => {
    expect(formatNumber2(centimes / 100)).toBe(text);
    expect(formatMoney(centimes)).toBe(`${text} DH`);
    expect(formatMoney(centimes)).toMatch(/^-?\d{1,3}( \d{3})*,\d{2} DH$/);
  });

  it('whole numbers use the same separator', () => {
    expect(formatNumber0(23_662_312)).toBe(`23${NN}662${NN}312`);
    expect(formatNumber0(999)).toBe('999');
  });
});
