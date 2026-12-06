// Calculateur, phase 4a, Mosaid IA (ops/calc-ai.ts, calc/ai-apply.ts): the proposals are closed shapes with no money field
// (D14), at most 200 lines, and the kept lines become an ordinary calc.save patch that the save schema accepts.
import { describe, expect, it } from 'vitest';
import { bordereauPatch, CalcAiBordereauPayload, CalcAiPricesPayload, CalcAiRunBody, CalcAiSuggestPayload, CalcPatch, suggestPatch } from '../src/index.js';

const ev = '11111111-1111-4111-8111-111111111111';
let n = 0;
const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
const moneyKeys = (x: unknown, out: string[] = []): string[] => {
  if (Array.isArray(x)) x.forEach((v) => moneyKeys(v, out));
  else if (x && typeof x === 'object')
    for (const [k, v] of Object.entries(x)) {
      if (/cost|centime|margin|rate|amount|hint|vat|^price(?!No)/i.test(k)) out.push(k);
      moneyKeys(v, out);
    }
  return out;
};

describe('proposals are closed shapes', () => {
  const line = { key: 'longueur', label: 'Longueur', unit: 'm', qty: '40' };
  const base = { task: 'suggest', templateKey: 'libre', title: null, flags: [], lines: [line] };
  it('suggest: only key, label, unit, quantity per line; a money key, or a 201st line, is refused', () => {
    expect(CalcAiSuggestPayload.safeParse(base).success).toBe(true);
    expect(CalcAiSuggestPayload.safeParse({ ...base, lines: [{ ...line, unitCostCentimes: 5 }] }).success).toBe(false);
    expect(CalcAiSuggestPayload.safeParse({ ...base, price: 5 }).success).toBe(false);
    expect(CalcAiSuggestPayload.safeParse({ ...base, lines: [] }).success).toBe(true); // template-only suggestion
    expect(CalcAiSuggestPayload.safeParse({ ...base, lines: Array.from({ length: 201 }, () => line) }).success).toBe(false);
    expect(CalcAiSuggestPayload.safeParse({ ...base, lines: Array.from({ length: 200 }, () => line) }).success).toBe(true);
    expect(CalcAiSuggestPayload.safeParse({ ...base, lines: [{ ...line, qty: '-1' }] }).success).toBe(false);
  });
  it('bordereau: label, unit, quantity, group, price NUMBER; no price, cost, rate or margin key can exist', () => {
    const b = { task: 'bordereau', tenderId: ev, from: 0, title: null, groups: [{ title: 'G' }], flags: [], lines: [{ group: 0, priceNo: '1.1', label: 'Béton', unit: 'm3', qty: '10', qtyGuessed: false }] };
    expect(CalcAiBordereauPayload.safeParse(b).success).toBe(true);
    for (const extra of ['unitPriceCentimes', 'costCentimes', 'rateBp', 'marginBp', 'hint'])
      expect([extra, CalcAiBordereauPayload.safeParse({ ...b, lines: [{ ...b.lines[0], [extra]: 1 }] }).success]).toEqual([extra, false]);
  });
  it('prices: the supplier\'s PRINTED price is the one money field, with its page and box', () => {
    const p = { task: 'prices', documentId: ev, supplier: 'S', listDate: '2026-12-05', flags: [], rows: [{ ref: null, designation: 'Ciment', unit: 'sac', unitCostCentimes: 6850, vatRateBp: 2000, page: 1, box: [0, 0, 1000, 100] }] };
    expect(CalcAiPricesPayload.safeParse(p).success).toBe(true);
    expect(CalcAiPricesPayload.safeParse({ ...p, rows: [{ ...p.rows[0], box: [0, 0, 1001, 5] }] }).success).toBe(false);
    expect(CalcAiPricesPayload.safeParse({ ...p, rows: [{ ...p.rows[0], marginBp: 5 }] }).success).toBe(false);
  });
  it('the run body is one of three helps with its own input', () => {
    expect(CalcAiRunBody.safeParse({ clientEventId: ev, task: 'suggest', description: 'Un hangar' }).success).toBe(true);
    expect(CalcAiRunBody.parse({ clientEventId: ev, task: 'bordereau', tenderId: ev })).toMatchObject({ from: 0 });
    expect(CalcAiRunBody.safeParse({ clientEventId: ev, task: 'prices', documentId: ev }).success).toBe(true);
    expect(CalcAiRunBody.safeParse({ clientEventId: ev, task: 'suggest', description: 'Un hangar', price: 1 }).success).toBe(false);
    expect(CalcAiRunBody.safeParse({ clientEventId: ev, task: 'suggest', description: 'x' }).success).toBe(false);
  });
});

describe('the kept lines as a calc.save patch', () => {
  it('suggest: the kept answers and the title; the save schema accepts it; no money key', () => {
    const patch = suggestPatch([{ key: 'longueur', qty: '40' }], 'Hangar');
    expect(CalcPatch.safeParse(patch).success).toBe(true);
    expect(patch).toEqual({ title: 'Hangar', variables: [{ key: 'longueur', value: '40' }] });
    expect(moneyKeys(patch)).toEqual([]);
  });
  it('bordereau: one per-unit section per kept line, only the groups that keep a line, replacing the blank sections', () => {
    const groups = [{ title: 'Fondations' }, { title: 'Élévation' }, { title: 'Vide' }];
    const kept = [
      { group: 1, priceNo: '2.1', label: 'Poteaux', unit: 'm3', qty: '5', qtyGuessed: false },
      { group: null, priceNo: null, label: 'Divers', unit: null, qty: null, qtyGuessed: false },
      { group: 0, priceNo: '1.1', label: 'Béton', unit: 'm3', qty: '10.5', qtyGuessed: false },
    ];
    const patch = bordereauPatch(groups, kept, ['old1', 'old2'], id);
    expect(CalcPatch.safeParse({ ...patch, sections: { ...patch.sections!, remove: [] } }).success).toBe(true);
    expect(patch.groups!.upsert.map((g) => [g.position, g.title])).toEqual([[1, 'Fondations'], [2, 'Élévation']]);
    const s = patch.sections!.upsert;
    expect(s.map((x) => [x.position, x.title, x.mode, x.priceNo, x.unit, x.qty])).toEqual([
      [1, 'Poteaux', 'per_unit', '2.1', 'm3', '5'],
      [2, 'Divers', 'per_unit', null, null, null],
      [3, 'Béton', 'per_unit', '1.1', 'm3', '10.5'],
    ]);
    const gid = Object.fromEntries(patch.groups!.upsert.map((g) => [g.title, g.id]));
    expect([s[0]!.groupId, s[1]!.groupId, s[2]!.groupId]).toEqual([gid['Élévation'], null, gid['Fondations']]);
    expect(patch.sections!.remove).toEqual(['old1', 'old2']);
    expect(moneyKeys(patch)).toEqual([]);
  });
  it('long labels are cut to what the save accepts (160)', () => {
    const p = bordereauPatch([], [{ group: null, priceNo: null, label: 'x'.repeat(300), unit: null, qty: null, qtyGuessed: false }], [], id);
    expect(p.sections!.upsert[0]!.title).toHaveLength(160);
  });
});

describe('R3: the save accepts a price number of 20 characters at most', () => {
  it('a longer price number (the tender allows 30) is cut to 20', () => {
    const p = bordereauPatch([], [{ group: null, priceNo: '1'.repeat(30), label: 'x', unit: null, qty: null, qtyGuessed: false }], [], () => '00000000-0000-4000-8000-000000000001');
    expect(p.sections!.upsert[0]!.priceNo).toHaveLength(20);
  });
});
