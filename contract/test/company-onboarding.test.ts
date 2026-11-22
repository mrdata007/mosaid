import { describe, expect, it } from 'vitest';
import { companyOnboardingGet, companySetOnboarding } from '../src/ops/company-onboarding.js';

describe('company onboarding metadata contract', () => {
  const input = companySetOnboarding.input;

  it('keeps omitted fields separate from explicit clears', () => {
    expect(input.parse({ logoFileId: null })).toEqual({ logoFileId: null });
    expect(input.parse({ vatLabel: '  نظام الضريبة  ' })).toEqual({ vatLabel: 'نظام الضريبة' });
    expect(input.parse({ vatLabel: null })).toEqual({ vatLabel: null });
    expect(companyOnboardingGet.output.parse({ logoFileId: null, vatLabel: null })).toEqual({ logoFileId: null, vatLabel: null });
  });

  it('rejects ambiguous or invalid values and caller identities', () => {
    for (const payload of [
      {}, { companyId: 'other', vatLabel: null }, { logoFileId: 'https://example.test/logo.png' },
      { vatLabel: ' \u00a0 ' }, { vatLabel: 'abc\nxyz' }, { vatLabel: 'x'.repeat(121) }, { vatLabel: 12 },
    ]) {
      expect(input.safeParse(payload).success, JSON.stringify(payload)).toBe(false);
    }
  });
});
