import { describe, expect, it } from 'vitest';
import { textOf } from '../../src/speech/clips.js';
import { aryAmount, aryDays, aryInteger } from '../../src/speech/ary-numbers.js';

describe('Darija numbers', () => {
  it('ary amounts match the 15 checked test phrases', () => {
    expect(textOf(aryAmount(45000)!)).toBe('ربعمية وخمسين درهم');
    expect(textOf(aryAmount(125000)!)).toBe('ألف ومتين وخمسين درهم');
    expect(textOf(aryAmount(1240000)!)).toBe('تناش ألف وربعمية درهم');
    expect(textOf(aryAmount(18200000)!)).toBe('مية وتنين وتمانين ألف درهم');
    expect(textOf(aryAmount(350000000)!)).toBe('تلاتة مليون وخمسمية ألف درهم');
    expect(textOf(aryAmount(7500)!)).toBe('خمسة وسبعين درهم');
    expect(textOf(aryAmount(280000)!)).toBe('ألفين وتمنمية درهم');
    expect(textOf(aryAmount(4500000)!)).toBe('خمسة وربعين ألف درهم');
    expect(textOf(aryAmount(65000000)!)).toBe('ستمية وخمسين ألف درهم');
    expect(textOf(aryAmount(9950)!)).toBe('تسعة وتسعين درهم وخمسين سنتيم');
    expect(textOf(aryAmount(860000)!)).toBe('تمنية آلاف وستمية درهم');
    expect(textOf(aryAmount(1800000)!)).toBe('تمنطاش ألف درهم');
    expect(textOf(aryInteger(3)!)).toBe('تلاتة');
    expect(textOf(aryInteger(30)!)).toBe('تلاتين');
  });
  it('special forms and zeros in the middle', () => {
    expect(textOf(aryInteger(1000)!)).toBe('ألف');
    expect(textOf(aryInteger(2000)!)).toBe('ألفين');
    expect(textOf(aryInteger(1005)!)).toBe('ألف وخمسة');
    expect(textOf(aryInteger(1_001_000)!)).toBe('مليون وألف');
    expect(textOf(aryInteger(2_000_050)!)).toBe('جوج مليون وخمسين');
    expect(textOf(aryInteger(0)!)).toBe('صفر');
    expect(textOf(aryAmount(100)!)).toBe('درهم واحد');
    expect(textOf(aryAmount(500)!)).toBe('خمسة دراهم');
    expect(textOf(aryAmount(50)!)).toBe('خمسين سنتيم');
    expect(textOf(aryAmount(0)!)).toBe('صفر درهم');
    expect(textOf(aryDays(2)!)).toBe('يومين');
    expect(textOf(aryDays(30)!)).toBe('تلاتين يوم');
  });
  it('rejects what it cannot say', () => {
    for (const v of [-1, 12.5, NaN, Infinity, 100_000_000_000]) expect(aryAmount(v)).toBeNull();
    for (const v of [-1, 1.5, 1_000_000_000]) expect(aryInteger(v)).toBeNull();
    expect(aryAmount(99_999_999_999)).not.toBeNull();
  });
  it('textOf throws on an unknown clip', () => {
    expect(() => textOf(['ary.nope'])).toThrow();
  });
});
