// #350: ICE, phone and other digit fields typed with Arabic-Indic digits validate and are sent as 0-9.
import { describe, expect, it } from 'vitest';
import { legalInput, legalProblem, toLegalDraft } from '../legal';
import { normalizePhone } from '../logic';
import { normalizeDigits } from '../../../views/form/parse';

const base = toLegalDraft(null);
// 001234567000089 in Arabic-Indic digits
const ICE_AR = '٠٠١٢٣٤٥٦٧٠٠٠٠٨٩';

describe('digit fields with Arabic-Indic digits (#350)', () => {
  it('normalizeDigits changes digits only', () => {
    expect(normalizeDigits('١٢ ۳۴ ab-+')).toBe('12 34 ab-+');
  });

  it('an ICE with Arabic digits validates like the Western one and is sent as 0-9', () => {
    expect(legalProblem({ ...base, ice: ICE_AR }, 'ice')).toBeNull();
    expect(legalProblem({ ...base, ice: '١٢٣٤٥' }, 'ice')).toEqual({ key: 'digits', min: 15, max: 15 });
    expect(legalInput({ ...base, ice: ICE_AR }, base)).toEqual({ ice: '001234567000089' });
  });

  it('phone: valid and sent as 0-9', () => {
    const phone = '٠٦١٢٣٤٥٦٧٨';
    expect(legalProblem({ ...base, phone }, 'phone')).toBeNull();
    expect(legalInput({ ...base, phone }, base)).toEqual({ phone: '0612345678' });
    expect(normalizePhone('٠٦ ١٢ ٣٤ ٥٦ ٧٨')).toBe('+212612345678');
  });
});
