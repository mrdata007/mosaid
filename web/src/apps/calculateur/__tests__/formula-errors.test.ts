// Round 12, M3: every error the formula parser can raise reads as one whole sentence of the screen's language. The
// engine's detail is French text; none of it may show through the Arabic sentence.
import { evaluateDoc, type EngineDoc } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { i18n, setLanguage } from '../../../i18n';
import '../../../i18n/ns/calc';
import { lineErrorParts } from '../logic';

const doc = (qtyFormula: string | null, over: Partial<EngineDoc['lines'][number]> = {}): EngineDoc => ({
  variables: [],
  lines: [{ id: 'a', label: 'Ligne', kind: 'material', inputs: {}, refValues: {}, qtyFormula, qtyTyped: null, publishes: null, publishesBasis: 'net', wasteBp: 0, step: null, ...over } as EngineDoc['lines'][number]],
});
const BAD = [' ', '2 +', '(2 + 3', 'min(2, 3', '2 3', '2 )', '2 ^ 3', '* 2', 'foo(1)', 'min(1)', 'abc', '1 / 0', 'arrondi(1, 0)', 'ref.kg_m * 2'];

describe.each(['fr', 'ar'] as const)('%s', (lang) => {
  it('says each broken formula in one sentence', async () => {
    await setLanguage(lang);
    const t = i18n.getFixedT(lang, 'calc');
    const docs = [...BAD.filter((f) => f.trim()).map((f) => doc(f)), doc(null, { qtyTyped: 'douze' }), doc('1', { wasteBp: 20_000 }), doc('1', { step: '-1' })];
    for (const d of docs) {
      const r = evaluateDoc(d).get('a')!;
      expect(r.error, d.lines[0]!.qtyFormula ?? '').not.toBeNull();
      const p = lineErrorParts(r.error, r.detail, {}, lang);
      const key = `lineErrors.${p.key}` as 'lineErrors.syntax';
      expect(i18n.exists(`calc:${key}`), key).toBe(true);
      const text = t(key, { detail: p.detail });
      expect(text).not.toMatch(/\{\{|fin inattendue|ref\./);
      if (lang === 'ar') expect(text.replace(/\u2068[^\u2069]*\u2069/g, ''), text).not.toMatch(/[a-zA-Zàéè]{2,}/);
    }
    // the number is named as typed, not by its scaled value
    expect(evaluateDoc(doc('2 3')).get('a')!.detail).toBe('« 3 » inattendu');
    await setLanguage('fr');
  });
});
