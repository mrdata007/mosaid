// UI sweep A (2026-12-11): a legal number that breaks its rule is said once, by the line under the field ("Il faut exactement
// 15 chiffres"), not a second time by a generic "Nombre invalide". The save stays blocked through the "<field>!" key.
import { describe, expect, it } from 'vitest';
import '../../../i18n';
import { COMPANY_FORM } from '../company';
import { toCompanyDraft } from '../legal';

describe('company legal form errors', () => {
  it('blocks the save on a short ICE without a second generic message under the field', () => {
    const errors = COMPANY_FORM.validate({ ...toCompanyDraft(null), city: 'Casablanca', ice: '123' }, null);
    expect(Object.keys(errors)).toContain('ice!');
    expect(Object.keys(errors)).not.toContain('ice');
  });

  it('blocks nothing when every number is right', () => {
    const errors = COMPANY_FORM.validate({ ...toCompanyDraft(null), city: 'Casablanca', ice: '001234567000089' }, null);
    expect(Object.keys(errors)).toEqual([]);
  });
});
