// Calculateur, phase 4a, Mosaid IA (ops/calc-ai.ts, calc/ai-apply.ts): the proposals are closed shapes with no money field
// (D14), at most 200 lines, and the kept lines become an ordinary calc.save patch that the save schema accepts.
import { describe, expect, it } from 'vitest';
import { bordereauPatch, CalcAiBordereauPayload, CalcAiPricesPayload, CalcAiRunBody, CalcAiSuggestPayload, CalcPatch, suggestPatch } from '../src/index.js';

const ev = '11111111-1111-4111-8111-111111111111';
let n = 0;
const U1 = '10000000-0000-4000-8000-000000000001';
const U2 = '10000000-0000-4000-8000-000000000002';
const U3 = '10000000-0000-4000-8000-000000000003';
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
  it('bordereau: sections of the linked calculation by id, label, group, a guessed quantity; no price, cost, rate, margin, unit or price number key can exist', () => {
    const b = { task: 'bordereau', tenderId: ev, estimateId: ev, from: 0, groups: [{ title: 'G' }], flags: [], lines: [{ section: ev, group: 0, label: 'Béton', qty: null, qtyGuessed: false, was: 'Titre' }] };
    expect(CalcAiBordereauPayload.safeParse(b).success).toBe(true);
    expect(CalcAiBordereauPayload.safeParse({ ...b, lines: [{ ...b.lines[0], label: null }] }).success).toBe(true);
    for (const extra of ['unitPriceCentimes', 'costCentimes', 'rateBp', 'marginBp', 'hint', 'unit', 'priceNo'])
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
  it('bordereau: the kept lines relabel / regroup the EXISTING sections (same ids, never a new one); a blank quantity takes the guess, a filled one never', () => {
    const sec = (id: string, position: number, title: string, qty: string | null, groupId: string | null = null) => ({ id, groupId, position, title, mode: 'per_unit' as const, priceNo: '1.1', unit: 'm3', qty });
    const base = { groups: [], sections: [sec(U1, 1, 'Lot · Béton', '0.000'), sec(U2, 2, 'Lot · Poteaux', '12.000'), sec(U3, 3, 'Lot · Dalle', '3.000')] };
    const lines = [
      { section: U1, group: 0, label: 'Béton', qty: '5', qtyGuessed: true, was: 'Lot · Béton' },
      { section: U2, group: 1, label: null, qty: '99', qtyGuessed: true, was: 'Lot · Poteaux' },
      { section: 'inconnue', group: 0, label: 'Fantôme', qty: null, qtyGuessed: false, was: 'x' },
    ];
    const patch = bordereauPatch(base, [{ title: 'Fondations' }, { title: 'Élévation' }], lines, id);
    expect(CalcPatch.safeParse(patch).success).toBe(true);
    const s = patch.sections!.upsert;
    expect(s.map((x) => [x.id, x.title, x.qty, x.position, x.mode, x.priceNo, x.unit])).toEqual([
      [U1, 'Béton', '5', 1, 'per_unit', '1.1', 'm3'],
      [U2, 'Lot · Poteaux', '12.000', 2, 'per_unit', '1.1', 'm3'], // a quantity already there is never replaced, the title is kept (label null)
    ]);
    expect(patch.groups!.upsert.map((g) => g.title)).toEqual(['Fondations', 'Élévation']);
    expect(patch.sections!.remove).toEqual([]);
    expect(moneyKeys(patch)).toEqual([]);
  });
  it('bordereau: a calculation that already has its lots keeps them (no new group, the group of each section stays)', () => {
    const base = { groups: [{ id: 'g1' }], sections: [{ id: 's1', groupId: 'g1', position: 1, title: 'T', mode: 'per_unit' as const, priceNo: null, unit: null, qty: '1.000' }] };
    const patch = bordereauPatch(base, [{ title: 'Autre' }], [{ section: 's1', group: 0, label: 'Nouveau', qty: null, qtyGuessed: false, was: 'T' }], id);
    expect(patch.groups).toBeUndefined();
    expect(patch.sections!.upsert[0]).toMatchObject({ id: 's1', groupId: 'g1', title: 'Nouveau' });
  });
  it('B5: a title the person changed since the proposal (title != was) is never overwritten', () => {
    const base = { groups: [], sections: [{ id: U1, groupId: null, position: 1, title: 'Mon titre', mode: 'per_unit' as const, priceNo: null, unit: null, qty: '1.000' }] };
    const p = bordereauPatch(base, [], [{ section: U1, group: null, label: 'Proposé', qty: null, qtyGuessed: false, was: 'Titre du bordereau' }], id);
    expect(p.sections!.upsert[0]!.title).toBe('Mon titre');
  });
  it('long labels are cut to what the save accepts (160), a price number to 20', () => {
    const base = { groups: [], sections: [{ id: 's1', groupId: null, position: 1, title: 'T', mode: 'per_unit' as const, priceNo: '1'.repeat(30), unit: null, qty: null }] };
    const p = bordereauPatch(base, [], [{ section: 's1', group: null, label: 'x'.repeat(300), qty: null, qtyGuessed: false, was: 'T' }], id);
    expect(p.sections!.upsert[0]!.title).toHaveLength(160);
    expect(p.sections!.upsert[0]!.priceNo).toHaveLength(20);
  });
});
