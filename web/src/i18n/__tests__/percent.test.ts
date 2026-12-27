import { describe, expect, it } from 'vitest';
import { isolatePercents } from '../format';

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
