import { describe, expect, it } from 'vitest';
import { isolatePercents, isolateSigned } from '../format';

const L = '\u2066';
const P = '\u2069';

describe('a percent in Arabic', () => {
  it('is isolated so that it is drawn "20 %", in every sentence', () => {
    expect(isolatePercents('ضريبة 20 % و10 %')).toBe(`ضريبة ${L}20 %${P} و${L}10 %${P}`);
    expect(isolatePercents('من 7,5% إلى −20 %')).toBe(`من ${L}7,5%${P} إلى ${L}−20 %${P}`);
  });

  it('leaves a run already isolated, and a % with no number', () => {
    for (const s of [`عند ${L}100 %${P}`, `${L}−20 %${P}`, 'التخفيض (%)', '%']) expect(isolatePercents(s)).toBe(s);
  });
});

describe('signed numbers in Arabic', () => {
  const L = '\u2066';
  const P = '\u2069';
  it('isolates a sign with its number', () => {
    expect(isolateSigned('مستلم زيادة +5')).toBe(`مستلم زيادة ${L}+5${P}`);
    expect(isolateSigned('بين -100 و +1 000.')).toBe(`بين ${L}-100${P} و ${L}+1 000${P}.`);
    expect(isolateSigned('(-1 500,00 DH)')).toBe(`(${L}-1 500,00 DH${P})`);
  });
  it('leaves dates, codes, operators and what is already isolated', () => {
    for (const s of ['القانون 09-08', 'المرسوم 2-16-344', '+ 3 مسودة', `${L}+10 %${P}`, '2026-11-26', 'من -2026-11']) expect(isolateSigned(s)).toBe(s);
  });
});
