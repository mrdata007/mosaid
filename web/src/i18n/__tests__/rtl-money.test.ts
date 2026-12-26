import { afterEach, describe, expect, it } from 'vitest';
import { formatMoney } from '../format';

afterEach(() => { document.documentElement.dir = 'ltr'; });

describe('money inside Arabic text', () => {
  it('keeps the amount before DH in a right-to-left page, and adds nothing in French', () => {
    const french = formatMoney(10725);
    expect(french).not.toContain('\u2066');
    document.documentElement.dir = 'rtl';
    expect(formatMoney(10725)).toBe(`\u2066${french}\u2069`);
  });
});
