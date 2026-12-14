// Calculateur — the web side of the shared formula vectors (architecture 8.3 test 1: the same vectors run in web and API)
// and the screen helpers (typed numbers incl. Arabic-Indic digits, chunked saves, key indicator, margin figures).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { evaluateFormula, formatDec, FormulaError, parseDec, type CalcEstimate } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { bpOf, centimesOf, chunkPatch, dayText, keyUnitValue, marginFigures, marginTone, previewQuantities, qtyShow, qtyText, signedBpOf, signedPctText, sliderMax, unitText } from '../logic';

const V = JSON.parse(readFileSync(join(process.cwd(), '..', 'contract', 'test', 'calc-formula-vectors.json'), 'utf8')) as {
  env: Record<string, string>;
  ok: [string, string][];
  errors: [string, string][];
};
const lookup = (n: string) => (Object.hasOwn(V.env, n) ? parseDec(V.env[n]!)! : undefined);

describe('shared formula vectors (web preview = API)', () => {
  it('every ok vector', () => {
    for (const [src, want] of V.ok) expect([src, formatDec(evaluateFormula(src, lookup), 6)]).toEqual([src, want]);
  });
  it('every error vector', () => {
    for (const [src, code] of V.errors) {
      let got = 'ok';
      try {
        evaluateFormula(src, lookup);
      } catch (e) {
        got = e instanceof FormulaError ? e.code : 'crash';
      }
      expect([src, got]).toEqual([src, code]);
    }
  });
});

describe('typed numbers', () => {
  it('quantities: comma, dot, Arabic-Indic digits and separator; 3 decimals at most', () => {
    expect(qtyText('12,5')).toBe('12.5');
    expect(qtyText('١٢٫٥')).toBe('12.5');
    expect(qtyText('3.000')).toBe('3');
    expect(qtyText('')).toBeNull();
    expect(qtyText('1,2345')).toBe('bad');
    expect(qtyText('-1')).toBe('bad');
    expect(qtyShow('12.500')).toBe('12,5');
    expect(qtyShow('7.000')).toBe('7');
  });
  it('money and percents', () => {
    expect(centimesOf('14,5')).toBe(1450);
    expect(centimesOf('١٤٫٥٠')).toBe(1450);
    expect(centimesOf('14 DH')).toBe(1400);
    expect(centimesOf('1,234')).toBeNull();
    expect(bpOf('12,5')).toBe(1250);
    expect(bpOf('20 %')).toBe(2000);
    expect(bpOf('101', 10000)).toBeNull();
  });
});

describe('« Et si… » percent changes', () => {
  it('signed percents: sign, comma, Arabic-Indic digits, bounds -100 % .. +1000 %', () => {
    expect(signedBpOf('+10')).toBe(1000);
    expect(signedBpOf('10')).toBe(1000);
    expect(signedBpOf('-5,5 %')).toBe(-550);
    expect(signedBpOf('٥')).toBe(500);
    expect(signedBpOf('+١٠٫٢٥')).toBe(1025);
    expect(signedBpOf('-100')).toBe(-10000);
    expect(signedBpOf('1000')).toBe(100000);
    expect(signedBpOf('1000,01')).toBeNull();
    expect(signedBpOf('-100,01')).toBeNull();
    expect(signedBpOf('')).toBeNull();
    expect(signedBpOf('abc')).toBeNull();
    expect(signedBpOf('1,234')).toBeNull();
  });
  it('shown back as typed text', () => {
    expect(signedPctText(1000)).toBe('+10');
    expect(signedPctText(-550)).toBe('-5,5');
    expect(signedPctText(1025)).toBe('+10,25');
    expect(signedPctText(0)).toBe('0');
    expect(signedBpOf(signedPctText(-550))).toBe(-550);
  });
});

describe('saves and figures', () => {
  it('a big paste is cut in chunks under the request limit, every row kept in order', () => {
    const line = (i: number) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, sectionId: '00000000-0000-4000-8000-000000000000', position: i + 1,
      kind: 'material' as const, costCategory: 'material' as const, label: `Ligne ${i} `.repeat(20).trim(), unit: 'u', itemId: null, libraryRowId: null, rateId: null,
      inputs: {}, qtyTyped: '1', qtyFormula: null, wasteBp: 0, step: null, publishes: null, publishesBasis: 'net' as const, percentBase: null });
    const rows = Array.from({ length: 600 }, (_, i) => line(i));
    const parts = chunkPatch({ title: 'X', lines: { upsert: rows, remove: ['00000000-0000-4000-8000-999999999999'] } });
    expect(parts.length).toBeGreaterThan(2);
    for (const p of parts) expect(JSON.stringify(p).length).toBeLessThan(64 * 1024);
    expect(parts.flatMap((p) => p.lines?.upsert ?? []).map((l) => l.position)).toEqual(rows.map((l) => l.position));
    expect(parts[0]!.title).toBe('X');
    expect(parts.at(-1)!.lines!.remove).toEqual(['00000000-0000-4000-8000-999999999999']);
  });

  it('margin on the price and mark-up on the cost, both shown; the key indicator per published total', () => {
    expect(marginFigures(80000, 100000)).toEqual({ marginBp: 2000, markupBp: 2500 });
    expect(marginFigures(0, 0)).toEqual({ marginBp: null, markupBp: null });
    const e = { keyUnit: { unit: 'kg', from: 'poids_total' }, published: { poids_total: '960.6' }, variables: [] } as unknown as CalcEstimate;
    expect(keyUnitValue(e, 3888923)).toEqual({ unit: 'kg', centimes: 4048 });
  });

  it.each([
    ['1.12', 110026, 98238],
    ['4.4', 110011, 25003],
    ['4', 100002, 25001],
  ] as const)('rounds a half centime exactly for %s kg', (quantity, price, expected) => {
    const e = { keyUnit: { unit: 'kg', from: 'poids_total' }, published: { poids_total: quantity }, variables: [] } as unknown as CalcEstimate;
    expect(keyUnitValue(e, price)).toEqual({ unit: 'kg', centimes: expected });
  });

  it('the live preview of a change uses the same evaluator as the server', () => {
    const e = {
      revision: 1, frozen: false, variables: [], groups: [], sections: [{ id: 's', groupId: null, position: 1 }],
      lines: [{ id: 'l', sectionId: 's', position: 1, label: 'Profilé', kind: 'material', qtyTyped: null, qtyFormula: 'longueur * ref.kg_m * nombre',
        inputs: { longueur: '6', nombre: '4' }, refValues: { kg_m: '22.4' }, wasteBp: 500, step: null, publishes: null, publishesBasis: 'net', libraryRowId: 'r' }],
    } as unknown as CalcEstimate;
    expect(previewQuantities(e, {}).get('l')).toMatchObject({ qtyNet: '537.600', qty: '564.480', state: 'active' });
  });
});

describe('screen polish helpers', () => {
  it('units: Arabic words for the usual French units, French unchanged, unknown codes kept', () => {
    expect(['voyage', 'forfait', 'pers.', 'j', 'h', 'u', 'kg', 'm²', 'M2', 'Unité'].map((u) => unitText(u, 'ar'))).toEqual(['رحلة', 'جزافي', 'شخص', 'يوم', 'ساعة', 'وحدة', 'كلغ', 'م²', 'م²', 'وحدة']);
    expect(unitText('pers.', 'fr')).toBe('pers.');
    expect(unitText('BOB-12', 'ar')).toBe('BOB-12');
    expect(unitText(null, 'ar')).toBe('');
  });
  it('dates: an ISO day or timestamp shows as dd/mm/yyyy, never raw', () => {
    expect(dayText('2026-11-02')).toBe('02/11/2026');
    expect(dayText('2026-11-02T09:30:00Z')).toBe('02/11/2026');
    expect(dayText(null)).toBe('');
    expect(dayText('hier')).toBe('hier');
  });
  it('slider range: 0..60 % on price, 0..150 % on cost, widened to the current rate, capped by the server limits', () => {
    expect(sliderMax('margin', 2000)).toBe(60);
    expect(sliderMax('markup', 2000)).toBe(150);
    expect(sliderMax('margin', 7250)).toBe(73);
    expect(sliderMax('margin', 9900)).toBe(95);
    expect(sliderMax('markup', null)).toBe(150);
  });
  it('margin light: under the minimum red, within 5 points orange, else green; no margin red', () => {
    expect(marginTone(1500, 2000)).toBe('danger');
    expect(marginTone(2200, 2000)).toBe('warning');
    expect(marginTone(2600, 2000)).toBe('success');
    expect(marginTone(400, null)).toBe('warning');
    expect(marginTone(null, null)).toBe('danger');
    expect(marginTone(0, 0)).toBe('danger');
  });
  it('French unit plurals from 2 on (« 120 pièces », « 1,5 pièce »); abbreviations and Arabic unchanged', () => {
    expect(unitText('pièce', 'fr', '120')).toBe('pièces');
    expect(unitText('pièce', 'fr', '1.5')).toBe('pièce');
    expect(unitText('voyage', 'fr', '6')).toBe('voyages');
    expect(unitText('Rouleau', 'fr', '3')).toBe('Rouleaux');
    expect(unitText('kg', 'fr', '120')).toBe('kg');
    expect(unitText('pers.', 'fr', '6')).toBe('pers.');
    expect(unitText('pièce', 'ar', '120')).toBe('قطعة');
    expect(unitText('pièces', 'ar')).toBe('قطعة');
    expect(unitText('Pieces', 'ar')).toBe('قطعة');
    expect(unitText('pièce', 'fr')).toBe('pièce');
  });
});
