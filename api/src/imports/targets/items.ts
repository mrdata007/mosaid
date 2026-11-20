// Import target T2 "Articles" (plan 2026-11-19 §3 T2): items.save per line (catalog.edit), plus
// units.save first when the line's unit is unknown and the screen's option "Créer les unités manquantes"
// (createMissingUnits) is ticked.
//   - Code: 40 max (the op judges the length); blank -> the server's next IT-nnnn and the key is the name.
//   - Désignation*: 120 max (the op judges it).
//   - Unité*: a unit code of the company, accents / case folded (exact code first). Unknown -> "introuvable",
//     or a new unit (option).
//   - Prix de vente / TVA %: only offered with sale_prices.view (field `needs`; a forced column -> 403 for
//     the request); the price in the company's mode (HT or TTC); TVA required with a price and a price
//     with a TVA; the rate must be an ACTIVE rate of vat.rates (invalid_rate, the form's code) — read when
//     the caller holds sales.view, else the database judges it (same code). A percent cell (0,2) = 20 %.
//   - Stock minimum (3 decimals; below 0 -> invalid_quantity, the database's code), Suivi par lot (oui /
//     non; a lot-tracked article is created, but T3 refuses its opening stock), Poids (g) integer,
//     Code-barres (one, base unit; used by another article -> code_taken, the database's code).
//   - Key code:<folded code>, else name:<folded name>. In the ERP: same code (exact, else the one folded
//     match) -> "exists"; no code and exactly one article of that name -> "exists"; several -> refused
//     (ambiguous_match). In the file: the same key, or the same barcode, twice -> the second refused.
// Dry run by rollback writes nothing: the IT-nnnn code is max(code) + 1 under an advisory lock (no
// sequence), so a rolled-back line leaves no gap.
//
// Unit creation (option ticked): beforeLines() gives one units.save per missing unit code of the chunk's
// lines (folded: 'm3' and 'M3' are one unit), before any line; the engine reads the lookups again, so
// every line then finds its unit and runs a plain items.save. Idempotent: once the unit exists the line
// parses with its id and beforeLines asks nothing. In the dry run the units are rolled back with the rest.
import { fold, ITEMS_IMPORT_META, parseBool, parseMoney, z, type ImportCell } from '@erp/contract';
import { cellString, parseQty } from './stock-opening.js';
import type { ImportIssue, ImportStep, ImportTarget, LookupContext, ParsedLine } from './types.js';

export interface ItemRecord {
  code: string | null;
  name: string;
  unitId: string | null;
  /** The unit code to create first (option ticked, unit unknown). */
  newUnit: string | null;
  salePriceCentimes: number | null;
  vatRateBp: number | null;
  minQty: number | null;
  tracksBatches: boolean | null;
  weightGrams: number | null;
  barcode: string | null;
}

export interface ItemsLookups {
  units: Map<string, { id: string; code: string }[]>;
  byCode: Map<string, string>;
  byFoldCode: Map<string, string[]>;
  byName: Map<string, string[]>;
  /** rate_bp -> active; null when the caller may not read vat.rates (the database judges). */
  rates: Map<number, boolean> | null;
}

const Options = z.strictObject({ createMissingUnits: z.boolean().optional() });
type Options = z.infer<typeof Options>;

const F = { code: 'Code', name: 'Désignation', unit: 'Unité', price: 'Prix de vente', vat: 'TVA %', min: 'Stock minimum', lot: 'Suivi par lot', weight: 'Poids (g)', barcode: 'Code-barres' };

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => m.set(k, [...(m.get(k) ?? []), v]);

/** What to do about an unknown unit: the screen's option (web logic.ts TARGET_OPTIONS.items). */
export const UNIT_HINT = 'cochez « Créer les unités manquantes » à l’étape Colonnes, ou créez-la dans Mosaid';

/** "taux actifs : 0 %, 7 %, 10 %, 14 %, 20 %" (the company's active rates), or why none applies. */
export function activeRates(rates: ReadonlyMap<number, boolean>): string {
  const on = [...rates].filter(([, a]) => a).map(([bp]) => bp).sort((a, b) => a - b);
  if (on.length === 0) return 'aucun taux de TVA actif dans Mosaid';
  return `taux actifs : ${on.map((bp) => `${String(bp / 100).replace('.', ',')} %`).join(', ')}`;
}

/** A VAT cell -> basis points: 20, '20', '20 %', '20,0', or a percent cell 0.2. */
export function parseVatBp(v: ImportCell | undefined): number | null {
  if (v === undefined || v === null || typeof v === 'boolean') return null;
  let pct: number;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return null;
    pct = v > 0 && v < 1 ? v * 100 : v;
  } else {
    const s = v.replace(/[\s %]/g, '').replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(s)) return null;
    pct = Number(s);
  }
  const bp = Math.round(pct * 100);
  if (Math.abs(pct * 100 - bp) > 1e-6 || bp > 10000) return null;
  return bp;
}

function parseWeight(v: ImportCell | undefined): number | null | 'bad' {
  const s = cellString(v);
  if (s === null) return null;
  const t = s.replace(/[\s  ]/g, '');
  if (!/^-?\d+$/.test(t)) return 'bad';
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : 'bad';
}

function bad(field: string, value: string | null, reason?: string): ParsedLine<ItemRecord> {
  return { ok: false, issues: [{ code: 'invalid_value', params: { field, value, ...(reason ? { reason } : {}) } }] };
}
const missing = (field: string): ParsedLine<ItemRecord> => ({ ok: false, issues: [{ code: 'required_missing', params: { field } }] });

/** The unit of a cell: exact code first, else the one folded match. */
function findUnit(l: ItemsLookups, code: string): { id: string } | { ambiguous: number } | null {
  const k = fold(code);
  const all = l.units.get(k) ?? [];
  const exact = all.find((u) => u.code === code);
  if (exact) return { id: exact.id };
  if (all.length > 1) return { ambiguous: all.length };
  return all[0] ? { id: all[0].id } : null;
}

function existingId(l: ItemsLookups, r: Pick<ItemRecord, 'code' | 'name'>): string | null {
  if (r.code !== null) {
    const exact = l.byCode.get(r.code);
    if (exact) return exact;
    const folded = l.byFoldCode.get(fold(r.code)) ?? [];
    return folded.length === 1 ? folded[0]! : null;
  }
  const named = l.byName.get(fold(r.name)) ?? [];
  return named.length === 1 ? named[0]! : null;
}

export const itemsTarget: ImportTarget<ItemRecord, ItemsLookups, Options> = {
  meta: ITEMS_IMPORT_META,
  entity: 'product',
  options: Options,
  // items.save input keys -> the file's fields (a refusal of the op's schema names the column)
  inputFields: { salePriceCentimes: 'salePrice', saleVatRateBp: 'vatRate', minQtyBase: 'minQty', baseUnitId: 'unit', barcodes: 'barcode' },

  async lookups(ctx: LookupContext) {
    const units = new Map<string, { id: string; code: string }[]>();
    for (const u of await ctx.read<{ id: string; code: string }[]>('units.list', {})) push(units, fold(u.code), { id: u.id, code: u.code });
    const byCode = new Map<string, string>();
    const byFoldCode = new Map<string, string[]>();
    const byName = new Map<string, string[]>();
    for (const it of await ctx.read<{ id: string; code: string; name: string }[]>('items.list', {})) {
      byCode.set(it.code, it.id);
      push(byFoldCode, fold(it.code), it.id);
      push(byName, fold(it.name), it.id);
    }
    let rates: Map<number, boolean> | null = null;
    if (ctx.permissions.has('sales.view') && ctx.permissions.has('sale_prices.view')) {
      rates = new Map((await ctx.read<{ rateBp: number; active: boolean }[]>('vat.rates', {})).map((r) => [r.rateBp, r.active]));
    }
    return { units, byCode, byFoldCode, byName, rates };
  },

  parseRow(cells, lookups, options): ParsedLine<ItemRecord> {
    const name = cellString(cells.name);
    if (name === null) return missing(F.name);
    const code = cellString(cells.code);

    const unitText = cellString(cells.unit);
    if (unitText === null) return missing(F.unit);
    let unitId: string | null = null;
    let newUnit: string | null = null;
    const unit = findUnit(lookups, unitText);
    if (unit && 'ambiguous' in unit) return { ok: false, issues: [{ code: 'ambiguous_match', params: { field: F.unit, count: unit.ambiguous } }] };
    if (unit) unitId = unit.id;
    else if (options.createMissingUnits) newUnit = unitText;
    else return { ok: false, issues: [{ code: 'not_found_ref', params: { field: F.unit, value: unitText, hint: UNIT_HINT } }] };

    let salePriceCentimes: number | null = null;
    let vatRateBp: number | null = null;
    const priceText = cellString(cells.salePrice);
    const vatText = cellString(cells.vatRate);
    if (priceText !== null) {
      const m = parseMoney(cells.salePrice ?? null);
      if (!m.ok) return bad(F.price, priceText, m.reason);
      salePriceCentimes = m.centimes;
      if (vatText === null) return missing(F.vat);
    }
    if (vatText !== null) {
      if (priceText === null) return missing(F.price);
      vatRateBp = parseVatBp(cells.vatRate);
      if (vatRateBp === null) return bad(F.vat, vatText, 'un taux en %, ex. 20');
      if (lookups.rates && lookups.rates.get(vatRateBp) !== true) {
        return { ok: false, issues: [{ code: 'invalid_rate', params: { field: F.vat, value: vatText, reason: activeRates(lookups.rates) } }] };
      }
    }

    let minQty: number | null = null;
    const minText = cellString(cells.minQty);
    if (minText !== null) {
      const q = parseQty(cells.minQty);
      if (!q.ok) return bad(F.min, minText);
      minQty = q.qty;
    }
    let tracksBatches: boolean | null = null;
    const lotText = cellString(cells.tracksBatches);
    if (lotText !== null) {
      tracksBatches = parseBool(cells.tracksBatches ?? null);
      if (tracksBatches === null) return bad(F.lot, lotText, 'oui ou non');
    }
    const weight = parseWeight(cells.weightGrams);
    if (weight === 'bad') return bad(F.weight, cellString(cells.weightGrams), 'nombre entier de grammes');

    if (code === null) {
      const named = lookups.byName.get(fold(name)) ?? [];
      if (named.length > 1) return { ok: false, issues: [{ code: 'ambiguous_match', params: { count: named.length } }] };
    }
    return {
      ok: true,
      record: { code, name, unitId, newUnit, salePriceCentimes, vatRateBp, minQty, tracksBatches, weightGrams: weight, barcode: cellString(cells.barcode) },
      key: code !== null ? `code:${fold(code)}` : `name:${fold(name)}`,
    };
  },

  fileChecks(lines) {
    const out: { line: number; issue: ImportIssue }[] = [];
    const keys = new Map<string, number>();
    const barcodes = new Map<string, number>();
    for (const l of lines) {
      const seen = keys.get(l.key);
      if (seen !== undefined) {
        out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: l.record.code !== null ? F.code : F.name, firstLine: seen } } });
        continue;
      }
      keys.set(l.key, l.line);
      const b = l.record.barcode;
      if (b !== null) {
        const first = barcodes.get(b);
        if (first !== undefined) out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: F.barcode, firstLine: first } } });
        else barcodes.set(b, l.line);
      }
    }
    return out;
  },

  existing: (record, lookups) => existingId(lookups, record),

  beforeLines(lines) {
    const codes = new Map<string, string>();
    for (const l of lines) if (l.record.newUnit !== null && !codes.has(fold(l.record.newUnit))) codes.set(fold(l.record.newUnit), l.record.newUnit);
    return [...codes.values()].map((code) => ({ op: 'units.save', input: { code } }));
  },

  steps(record): readonly ImportStep[] {
    const base: Record<string, unknown> = { name: record.name };
    if (record.code !== null) base.code = record.code;
    if (record.minQty !== null) base.minQtyBase = record.minQty;
    if (record.tracksBatches !== null) base.tracksBatches = record.tracksBatches;
    if (record.weightGrams !== null) base.weightGrams = record.weightGrams;
    if (record.salePriceCentimes !== null) {
      base.salePriceCentimes = record.salePriceCentimes;
      base.saleVatRateBp = record.vatRateBp;
    }
    if (record.barcode !== null) base.barcodes = [{ code: record.barcode }];
    if (record.unitId !== null || record.newUnit === null) return [{ op: 'items.save', input: { ...base, baseUnitId: record.unitId } }];
    // not reached after beforeLines (the unit exists, lookups read again); kept as a chained fallback
    return [
      { op: 'units.save', input: { code: record.newUnit } },
      { op: 'items.save', input: (prev: readonly unknown[]) => ({ ...base, baseUnitId: (prev[0] as { id?: unknown } | undefined)?.id }) },
    ];
  },

  recordId(outputs) {
    const id = (outputs[outputs.length - 1] as { id?: unknown } | undefined)?.id;
    return typeof id === 'string' ? id : null;
  },
};
