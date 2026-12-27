// Calculateur de devis — pure helpers of the screens (no React): typed numbers -> save texts, read lines -> save rows,
// the live preview of quantities with the contract's evaluator (the same code the API runs on save), chunked saves
// under the 64 KB request limit. Never an amount: money is read from the server only.
import { applyPatch, parseDec, quantitiesOf, roundDiv, SCALE, type CalcEstimate, type CalcLinePatch, type CalcPatch, type FormulaDoc } from '@erp/contract';
import { pluralUnit } from '../../i18n/seed-label';
import { dateText, normalizeNumberText } from '../../views/form/parse';

export type CalcLine = CalcEstimate['lines'][number];
export type CalcSection = CalcEstimate['sections'][number];
type CalcVariable = CalcEstimate['variables'][number];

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
  const q = from === null ? null : parseDec(String(from));
  if (q === null || q <= 0n || !Number.isSafeInteger(priceCentimes)) return null;
  const centimes = roundDiv(BigInt(priceCentimes) * SCALE, q);
  return { unit: e.keyUnit.unit, centimes: Number(centimes) };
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

/**
 * Units are data (template and stock codes, written in French). In Arabic the usual ones are said in Arabic; anything else
 * (a stock code the company typed) is shown as it is. Matching ignores case, spaces and a final dot.
 */
const UNITS_AR: Record<string, string> = {
  voyage: 'رحلة', voyages: 'رحلة', forfait: 'جزافي', ff: 'جزافي', pers: 'شخص', personne: 'شخص', personnes: 'شخص',
  j: 'يوم', jour: 'يوم', jours: 'يوم', h: 'ساعة', heure: 'ساعة', heures: 'ساعة', sem: 'أسبوع', semaine: 'أسبوع', mois: 'شهر',
  u: 'وحدة', 'unité': 'وحدة', unite: 'وحدة', 'pièce': 'قطعة', piece: 'قطعة', 'pièces': 'قطعة', pieces: 'قطعة', pc: 'قطعة', pcs: 'قطعة',
  kg: 'كلغ', g: 'غ', t: 'طن', tonne: 'طن', m: 'م', ml: 'م.ط', 'm²': 'م²', m2: 'م²', 'm³': 'م³', m3: 'م³', l: 'لتر', litre: 'لتر',
  km: 'كلم', sac: 'كيس', sacs: 'كيس', barre: 'قضيب', barres: 'قضيب', rouleau: 'لفة', palette: 'منصة', lot: 'دفعة', ens: 'مجموعة',
};

/** French unit words that take an « s » (or « x ») from 2 on; abbreviations (kg, m², h, j, pers.) never change. */
const UNITS_FR_PLURAL: Record<string, string> = {
  'pièce': 'pièces', piece: 'pièces', voyage: 'voyages', barre: 'barres', sac: 'sacs', jour: 'jours', heure: 'heures', semaine: 'semaines',
  'unité': 'unités', unite: 'unités', personne: 'personnes', rouleau: 'rouleaux', palette: 'palettes', tonne: 'tonnes', litre: 'litres',
  plaque: 'plaques', panneau: 'panneaux', poteau: 'poteaux', camion: 'camions', bidon: 'bidons', boite: 'boites', 'boîte': 'boîtes',
};

/**
 * A unit as the screen shows it in the active language ('pers.' -> 'شخص' in Arabic). With a quantity, a French word unit
 * takes its plural from 2 on (« 120 pièces », « 1,5 pièce »). Arabic keeps the singular after a number written in digits.
 */
export function unitText(unit: string | null | undefined, lang: 'fr' | 'ar', qty?: string | null): string {
  const u = (unit ?? '').trim();
  if (u === '') return u;
  if (lang === 'ar') return UNITS_AR[u.toLowerCase().replace(/\.$/, '').replace(/\s+/g, '')] ?? u;
  return pluralUnit(u, qty, UNITS_FR_PLURAL);
}

/** An ISO day or timestamp from the server -> "16/12/2026" (never the raw ISO on screen); anything else unchanged. */
export function dayText(iso: string | null | undefined): string {
  if (!iso) return '';
  const day = /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? null;
  return day ? dateText(day) : iso;
}

/** The margin slider's range in % (margin on price: 0..60; mark-up on cost: 0..150), widened to hold the current rate. */
export function sliderMax(mode: 'margin' | 'markup', rateBp: number | null): number {
  const base = mode === 'margin' ? 60 : 150;
  const cur = rateBp === null ? 0 : Math.ceil(rateBp / 100);
  return Math.min(mode === 'margin' ? 95 : 1000, Math.max(base, cur));
}

/** Margin tone for the traffic light: under the company minimum = danger, within 5 points above it = warning, else good. */
export function marginTone(marginBp: number | null, minBp: number | null): 'danger' | 'warning' | 'success' {
  if (marginBp === null || marginBp <= 0) return 'danger';
  const min = minBp !== null && minBp > 0 ? minBp : 0;
  if (marginBp < min) return 'danger';
  if (marginBp < min + 500) return 'warning';
  return 'success';
}

/** A calculation with no cost and no price yet (nothing typed): the margin is not « too low », it is not there yet. */
export function isEmptyCalc(costCentimes: number, priceCentimes: number): boolean {
  return costCentimes <= 0 && priceCentimes <= 0;
}

/** The engine's detail of a « syntax » error is French text (contract calc/formula.ts, and stored on lines already
 * saved): each becomes one whole sentence of the reader's language. Anything else there is the quantity typed. */
const SYNTAX_DETAILS: Record<string, 'empty' | 'end' | 'bracket' | 'waste'> = {
  vide: 'empty', 'fin inattendue': 'end', 'parenthèse non fermée': 'bracket', perte: 'waste',
};

/** The sentence a line in error shows: its key under « lineErrors » and what it names. */
export function lineErrorParts(
  code: string | null,
  detail: string | null,
  labels: CalcLine['inputLabels'] | undefined,
  lang: 'fr' | 'ar',
  calc?: { variables: CalcVariable[]; lines: CalcLine[] },
): { key: string; detail: string } {
  if (code === null || code === 'syntax') {
    if (!detail) return { key: 'syntax', detail: '' };
    const known = SYNTAX_DETAILS[detail];
    if (known) return { key: `syntax_${known}`, detail: '' };
    const char = /^caractère « (.*) »$/s.exec(detail);
    if (char) return { key: 'syntax_char', detail: char[1]! };
    const word = /^« (.*) » inattendu$/s.exec(detail);
    if (word) return { key: 'syntax_word', detail: word[1]! };
    return { key: 'syntax_qty', detail };
  }
  // a name the person wrote in the formula is said as written
  if (code === 'unknown_name' || code === 'unknown_function' || code === 'bad_arity') return { key: code, detail: detail ?? '' };
  // « ref.kg_m » is a column of the reference table: no program name on screen
  if (code === 'missing_input' && detail?.startsWith('ref.')) return { key: 'missing_ref', detail: '' };
  return { key: code, detail: errorDetailText(detail, labels, lang, calc) };
}

/** What a line error names, in the reader's words. The engine stores a program key (« quantite », « par_piece »): the
 * line's own input, else a question of the calculation, else the line that publishes the total, carries the label. A
 * question is quoted, so that its « ? » stays inside the sentence. Never a key with underscores on screen. */
export function errorDetailText(
  detail: string | null,
  labels: CalcLine['inputLabels'] | undefined,
  lang: 'fr' | 'ar',
  calc?: { variables: CalcVariable[]; lines: CalcLine[] },
): string {
  if (!detail) return '';
  const variable = calc?.variables.find((v) => v.key === detail);
  const own =
    labels?.[detail]?.[lang] ??
    (variable && (lang === 'ar' ? variable.labelAr : variable.labelFr)) ??
    calc?.lines.find((l) => l.publishes === detail)?.label;
  if (own) return /[?؟]\s*$/.test(own) ? `« ${own} »` : own;
  return /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(detail) ? detail.replace(/_/g, ' ') : detail;
}
