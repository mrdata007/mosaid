// Calculateur de devis — pure helpers of the screens (no React): typed numbers -> save texts, read lines -> save rows,
// the live preview of quantities with the contract's evaluator (the same code the API runs on save), chunked saves
// under the 64 KB request limit. Never an amount: money is read from the server only.
import { applyPatch, quantitiesOf, type CalcEstimate, type CalcLinePatch, type CalcPatch, type FormulaDoc } from '@erp/contract';
import { normalizeNumberText } from '../../views/form/parse';

export type CalcLine = CalcEstimate['lines'][number];
export type CalcSection = CalcEstimate['sections'][number];

/** What a person typed -> the save text ("12,5" / "١٢٫٥" -> "12.5"); null when empty; 'bad' when not a quantity. */
export function qtyText(typed: string): string | null | 'bad' {
  const s = normalizeNumberText(typed).replace(',', '.');
  if (s === '') return null;
  if (!/^[0-9]{1,11}(\.[0-9]{1,3})?$/.test(s)) return 'bad';
  return s.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
}

/** "12.500" -> "12,5" (display / edit; numbers stay left-to-right in Arabic through <bdi>). */
export function qtyShow(decimal: string | null): string {
  if (decimal === null) return '';
  const [i, f = ''] = decimal.split('.');
  const frac = f.replace(/0+$/, '');
  return frac ? `${i},${frac}` : (i ?? '0');
}

/** A typed amount in DH -> centimes ("14,5" -> 1450); null when not an amount. */
export function centimesOf(typed: string): number | null {
  const s = normalizeNumberText(typed, ',').replace(/(?:dhs|dh|mad)$/i, '');
  const m = /^(\d+)(?:[,.](\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(`${m[1]}${(m[2] ?? '').padEnd(2, '0')}`);
  return Number.isSafeInteger(n) ? n : null;
}

/** A typed percent -> basis points ("12,5" -> 1250); null when not a percent (0 .. max). */
export function bpOf(typed: string, max = 100000): number | null {
  const s = normalizeNumberText(typed).replace(',', '.').replace(/%$/, '');
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0'));
  return n <= max ? n : null;
}

/**
 * A typed signed percent change for « Et si… » -> basis points ("+10" -> 1000, "-5,5 %" -> -550, "٥" -> 500).
 * null when empty or not a percent, or outside -100 % .. +1000 % (what the server accepts).
 */
export function signedBpOf(typed: string): number | null {
  const s = normalizeNumberText(typed).replace(',', '.').replace(/%$/, '').replace(/^\+/, '');
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const n = Number(m[2]) * 100 + Number((m[3] ?? '').padEnd(2, '0'));
  const bp = m[1] === '-' ? -n : n;
  return bp >= -10000 && bp <= 100000 ? bp : null;
}

/** A basis-point change shown as text: 1000 -> "+10", -550 -> "-5,5", 0 -> "0" (no percent sign: the caller adds it). */
export function signedPctText(bp: number): string {
  const v = (Math.abs(bp) / 100).toFixed(2).replace(/0+$/, '').replace(/\.$/, '').replace('.', ',');
  return bp > 0 ? `+${v}` : bp < 0 ? `-${v}` : '0';
}

const trimDec = (s: string) => (s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s);

/** A read line as the save row that keeps it unchanged. */
export function lineToPatch(l: CalcLine): CalcLinePatch {
  return {
    id: l.id,
    sectionId: l.sectionId,
    position: l.position,
    kind: l.kind,
    costCategory: l.costCategory,
    label: l.label,
    unit: l.unit,
    itemId: l.itemId,
    libraryRowId: l.libraryRowId,
    rateId: l.rateId,
    inputs: Object.fromEntries(Object.entries(l.inputs).map(([k, v]) => [k, v === null ? null : trimDec(v)])),
    qtyTyped: l.qtyTyped === null ? null : trimDec(l.qtyTyped),
    qtyFormula: l.qtyFormula,
    wasteBp: l.wasteBp,
    step: l.step === null ? null : trimDec(l.step),
    publishes: l.publishes,
    publishesBasis: l.publishesBasis,
    percentBase: l.percentBase,
  };
}

/** The quantity document of a read calculation (what app.calc_formula_doc gives the API). */
export function formulaDocOf(e: CalcEstimate): FormulaDoc {
  return {
    revision: e.revision,
    frozen: e.frozen,
    variables: e.variables.map((v) => ({ key: v.key, value: v.value })),
    groups: e.groups.map((g) => ({ id: g.id, position: g.position })),
    sections: e.sections.map((s) => ({ id: s.id, groupId: s.groupId, position: s.position })),
    lines: e.lines.map((l) => ({
      id: l.id,
      sectionId: l.sectionId,
      position: l.position,
      label: l.label,
      kind: l.kind,
      qtyTyped: l.qtyTyped,
      qtyFormula: l.qtyFormula,
      inputs: l.inputs,
      refValues: l.refValues,
      wasteBp: l.wasteBp,
      step: l.step,
      publishes: l.publishes,
      publishesBasis: l.publishesBasis,
      libraryRowId: l.libraryRowId,
    })),
  };
}

/** Live preview of every line's quantity after a pending change (same evaluator as the server). */
export function previewQuantities(e: CalcEstimate, patch: CalcPatch, refs: Record<string, Record<string, string>> = {}) {
  const after = applyPatch(formulaDocOf(e), patch, (id) => refs[id] ?? {});
  return new Map(quantitiesOf(after).map((q) => [q.id, q]));
}

/** Rough JSON size of a patch; the API takes at most 64 KB per request. */
const LIMIT = 56 * 1024;

/** Splits a big line upsert (a paste of a bordereau) into saves under the request limit, in order. */
export function chunkPatch(patch: CalcPatch): CalcPatch[] {
  if (JSON.stringify(patch).length <= LIMIT) return [patch];
  const { lines, ...rest } = patch;
  const out: CalcPatch[] = [rest];
  let cur: CalcLinePatch[] = [];
  let size = 0;
  for (const l of lines?.upsert ?? []) {
    const n = JSON.stringify(l).length + 1;
    if (size + n > LIMIT && cur.length) {
      out.push({ lines: { upsert: cur, remove: [] } });
      cur = [];
      size = 0;
    }
    cur.push(l);
    size += n;
  }
  out.push({ lines: { upsert: cur, remove: lines?.remove ?? [] } });
  return out;
}

/** The key indicator (DH/kg, DH/pièce): price / the published total or variable it names. */
export function keyUnitValue(e: CalcEstimate, priceCentimes: number | null): { unit: string; centimes: number } | null {
  if (!e.keyUnit || priceCentimes === null) return null;
  const from = e.published[e.keyUnit.from] ?? e.variables.find((v) => v.key === e.keyUnit!.from)?.value ?? null;
  const q = from === null ? 0 : Number(from);
  if (!(q > 0)) return null;
  return { unit: e.keyUnit.unit, centimes: Math.round(priceCentimes / q) };
}

/** Margin on the selling price and mark-up on the cost, in bp (both always shown, D7). */
export function marginFigures(cost: number, price: number): { marginBp: number | null; markupBp: number | null } {
  return {
    marginBp: price > 0 ? Math.round(((price - cost) * 10000) / price) : null,
    markupBp: cost > 0 ? Math.round(((price - cost) * 10000) / cost) : null,
  };
}

/** Lines of a section, in order. */
export const linesOf = (e: CalcEstimate, sectionId: string): CalcLine[] => e.lines.filter((l) => l.sectionId === sectionId).sort((a, b) => a.position - b.position);

/** A new free line at the end of a section (no money: the cost is set by the owner, or by the item / rate picked). */
export function newLine(e: CalcEstimate, sectionId: string, kind: CalcLinePatch['kind'], label: string, id: string): CalcLinePatch {
  const last = linesOf(e, sectionId).at(-1);
  const cat = kind === 'machine' ? 'equipment' : kind === 'percent' ? 'overhead' : kind;
  return {
    id,
    sectionId,
    position: (last?.position ?? 0) + 1,
    kind,
    costCategory: cat,
    label,
    unit: kind === 'labour' ? 'h' : kind === 'percent' ? null : 'u',
    itemId: null,
    libraryRowId: null,
    rateId: null,
    inputs: {},
    qtyTyped: kind === 'percent' ? null : '1',
    qtyFormula: null,
    wasteBp: 0,
    step: null,
    publishes: null,
    publishesBasis: 'net',
    percentBase: kind === 'percent' ? { scope: 'before', categories: [] } : null,
  };
}

/** The badge of a line's quantity and of its cost (research 2026-12-05 (b)). */
export function badges(l: CalcLine): { qty: string; cost: string | null } {
  return { qty: l.qtyOrigin, cost: l.costSource };
}
