// Visual audit 2026-12-18 (A3): no French left on an Arabic screen for the company legal ids. The ICE refusal under the
// contact form's field is Arabic (common:legalId.iceDigits, legal-id-text.test.ts; the fw4 w375 / w1280 pictures that
// still show "L'ICE doit avoir 15 chiffres." predate #330). The field labels that still read the bare French
// abbreviation in Arabic now carry Ali's official wording (2026-12-06): التعريف الموحد للمقاولة (ICE), السجل التجاري (RC).
import { describe, expect, it } from 'vitest';
import arCommon from './ar/common.json';
import arInbox from './ar/inbox.json';
import arParametres from './ar/parametres.json';
import arViews from './ar/views.json';
import frCommon from './fr/common.json';
import frInbox from './fr/inbox.json';
import frParametres from './fr/parametres.json';
import frViews from './fr/views.json';

const ICE = 'التعريف الموحد للمقاولة (ICE)';
const RC = 'السجل التجاري (RC)';
const ARABIC = /[؀-ۿ]/;

describe('Arabic legal-id labels (A3)', () => {
  it('the ICE refusal is Arabic, with the same {{n}} placeholder as the French one', () => {
    expect(frCommon.legalId.iceDigits).toContain('{{n}}');
    expect(arCommon.legalId.iceDigits).toContain('{{n}}');
    expect(arCommon.legalId.iceDigits).toMatch(ARABIC);
    expect(arCommon.legalId.iceDigits).not.toMatch(/chiffre|doit/i);
  });

  it('ICE and RC field labels say the official Arabic wording, not the French abbreviation alone', () => {
    const pairs: [string, string, string][] = [
      [frParametres.company.fields.ice, arParametres.company.fields.ice, ICE],
      [frParametres.company.fields.tradeRegister, arParametres.company.fields.tradeRegister, RC],
      [frInbox.item.fields.ice, arInbox.item.fields.ice, ICE],
      [frViews.chatter.fields.ice, arViews.chatter.fields.ice, ICE],
    ];
    for (const [fr, ar, official] of pairs) {
      expect(ar).not.toBe(fr);
      expect(ar).toBe(official);
    }
  });
});
