// The legal-id lines read the catalogue: French as the contract says it, Arabic in Arabic (no French left).
import { legalIdError, legalIdWarning, rcCityWarning, type LegalIdKind } from '@erp/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { i18n } from './index';
import { legacyHintText, legalIdErrorText, legalIdHintText, legalIdWarningText, rcCityWarningText } from './legal-id-text';

const KINDS: LegalIdKind[] = ['ice', 'taxId', 'tradeRegister', 'professionalTax'];
const SAMPLES = ['123', 'abc', '12345678901234567890', '111111111111111', '1234567', '1234567890123456'];

afterEach(async () => {
  await i18n.changeLanguage('fr');
});

describe('legal-id lines', () => {
  it('French equals the contract sentences, case by case', () => {
    for (const k of KINDS) {
      for (const v of SAMPLES) {
        expect(legalIdErrorText(k, v)).toBe(legalIdError(k, v));
        expect(legalIdWarningText(k, v)).toBe(legalIdWarning(k, v));
      }
    }
    expect(rcCityWarningText('123', '')).toBe(rcCityWarning('123', ''));
  });

  it('Arabic: the ICE sentence, and no French in any line', async () => {
    await i18n.changeLanguage('ar');
    expect(legalIdErrorText('ice', '123')).toBe('يجب أن يتكون ICE من 15 رقماً');
    const lines: (string | null)[] = [legacyHintText(), rcCityWarningText('123', '')];
    for (const k of KINDS) for (const v of SAMPLES) lines.push(legalIdHintText(k, v));
    for (const l of lines.filter((x): x is string => x !== null)) {
      expect(l).toMatch(/[؀-ۿ]/);
      expect(l).not.toMatch(/chiffre|doit|Numéro|tribunal/i);
    }
  });
});
