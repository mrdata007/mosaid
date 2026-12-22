// BUG-006 (retest 2026-11-26): an Arabic importer screen never shows a French target name or column help.
import { describe, expect, it } from 'vitest';
import { IMPORT_TARGET_METAS } from '../../src/imports/fields.js';
import { CUSTOMERS_IMPORT_META } from '../../src/imports/meta-partners.js';

const ARABIC = /[؀-ۿ]/;
/** A French word of 3+ Latin letters that is not one of the few technical tokens the Arabic help keeps on purpose. */
const KEPT = new Set(['permanent', 'journalier', 'tâcheron', 'mois', 'jour', 'heure', 'tâche', 'JJ', 'MM', 'AAAA', 'IT', 'nnnn']);
const frenchWords = (s: string) => (s.match(/[A-Za-zÀ-ÿ]{3,}/g) ?? []).filter((w) => !KEPT.has(w));

describe('importer Arabic texts', () => {
  const metas = Object.values(IMPORT_TARGET_METAS);

  it('every target has an Arabic title with no French in it', () => {
    for (const m of metas) {
      expect(m.labelAr, m.key).toBeTruthy();
      expect(m.labelAr, m.key).toMatch(ARABIC);
      expect(frenchWords(m.labelAr!), m.key).toEqual([]);
    }
  });

  it('every column has an Arabic label, and an Arabic help when it has a help (no French sentence left)', () => {
    for (const m of metas) {
      for (const f of m.fields) {
        expect(f.labelAr, `${m.key}.${f.key} label`).toMatch(ARABIC);
        if (f.help) {
          expect(f.helpAr, `${m.key}.${f.key} help`).toMatch(ARABIC);
          expect(f.helpAr, `${m.key}.${f.key} help`).not.toBe(f.help);
          expect(frenchWords(f.helpAr!), `${m.key}.${f.key} help`).toEqual([]);
        }
      }
    }
  });

  it("2026-12-22: the customers' e-mail help says both that importing switches nothing on and that e-mails already on will reach them", () => {
    const email = CUSTOMERS_IMPORT_META.fields.find((f) => f.key === 'email')!;
    expect(email.help).toMatch(/L'import n'active aucun envoi automatique\. Si les e-mails automatiques sont déjà activés, ces clients les recevront\.$/);
    expect(email.helpAr).toMatch(/لا يفعّل أي إرسال تلقائي\. وإذا كانت الرسائل الإلكترونية التلقائية مفعّلة من قبل، فستصل إلى هؤلاء الزبناء\.$/);
  });
});
