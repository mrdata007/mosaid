// Import target T2 "Articles" (plan 2026-11-19 §3 T2): items.save per line (catalog.edit), plus
// units.save first when the line's unit is unknown and the screen's option "Créer les unités manquantes"
// (createMissingUnits) is ticked.
//   - Code: 40 max (the op judges the length); blank -> the server's next IT-nnnn and the key is the name.
//   - Désignation*: 120 max, checked before the replay lookup.
//   - Unité*: a unit code of the company, accents / case folded (exact code first). Unknown -> "introuvable",
//     or a new unit (option).
//   - Prix de vente / TVA %: only offered with sale_prices.view (field `needs`; a forced column -> 403 for
//     the request); the price in the company's mode (HT or TTC); TVA required with a price and a price
//     with a TVA; the rate must be an ACTIVE rate of vat.rates (invalid_rate, the form's code) — read when
//     the caller holds sale_prices.view, else the database judges it (same code). A percent cell (0,2) = 20 %.
//   - Stock minimum (3 decimals; below 0 -> invalid_quantity, the database's code), Suivi par lot (oui /
//     non, or Odoo's none / lot / serial and « Aucun suivi » / « Par lots » / « Par numéro de série »;
//     serial is kept as lot tracking with a warning; a lot-tracked article is created, but T3 refuses its
//     opening stock), Poids (g) integer or Poids (kg) decimal (Odoo's own weight is in kg: a plain
//     « Poids » / « Weight » column is kg, converted to integer grams), Code-barres (one, base unit; used
//     by another article -> code_taken, the database's code).
//   - Type (Odoo 18): « Biens » / Goods / consu is stockable only with « Suivi de l'inventaire » (is_storable)
//     ticked, else consumable. Without that column (or with it blank) the type is NOT guessed: the screen's
//     option « Type des biens » decides, else the line is refused (goods_type_unknown).
//   - TVA: an Odoo l10n_ma tax label (« 20% 80 », « 14% 88 », « 10% 89 », « 7% … ») gives the rate before the %.
//   - Key code:<folded code>, else name:<folded name>. In the ERP: same code (exact, else the one folded
//     match) -> "exists"; no code and exactly one article of that name -> "exists"; several -> refused
//     (ambiguous_match). In the file: the same key or barcode twice -> the second refused.
// Dry run by rollback writes nothing: the IT-nnnn code is max(code) + 1 under an advisory lock (no
// sequence), so a rolled-back line leaves no gap.
//
// Create a missing unit in the first accepted product's savepoint. Later rows in the same chunk
// reuse its id, including folded spellings. Refusing a product rolls back its new unit with it.
import { createHash } from 'node:crypto';
import { fold, ITEMS_IMPORT_META, normalizeNumberText, parseBool, parseMoney, z, type ImportCell } from '@erp/contract';
import { cellString, parseQty } from './stock-opening.js';
import type { ImportIssue, ImportStep, ImportTarget, LookupContext, ParsedLine } from './types.js';

export interface ItemRecord {
  code: string | null;
  name: string;
  unitId: string | null;
  /** The unit code to create first (option ticked, unit unknown). */
  newUnit: string | null;
  costCentimes: number | null;
  category: string | null;
  itemType: ItemType | null;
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

type ItemType = 'stockable' | 'service' | 'consumable';
const ODOO_TYPES = new Map<string, ItemType>([
  ...['stockable', 'produit stockable', 'product', 'storable product', 'قابل للتخزين'].map((v) => [v, 'stockable'] as const),
  ...['service', 'services', 'خدمة'].map((v) => [v, 'service'] as const),
  ...['consommable', 'consumable', 'مستهلك'].map((v) => [v, 'consumable'] as const),
]);
/** Odoo 18 type 'consu' (« Biens » / Goods): stockable or consumable depending on is_storable. */
const ODOO_GOODS = new Set(['biens', 'bien', 'goods', 'consu', 'سلع']);
const Options = z.strictObject({
  createMissingUnits: z.boolean().optional(),
  defaultVatRateBp: z.number().int().min(0).max(10000).optional(),
  /** The type of « Biens » rows when the file has no usable « Suivi de l'inventaire » (is_storable). */
  goodsType: z.enum(['stockable', 'consumable']).optional(),
});
type Options = z.infer<typeof Options>;

const F = { code: 'Code', name: 'Désignation', unit: 'Unité', price: 'Prix de vente', vat: 'TVA %', min: 'Stock minimum', lot: 'Suivi par lot', weight: 'Poids (g)', weightKg: 'Poids (kg)', storable: "Suivi de l'inventaire", barcode: 'Code-barres' };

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
    const s = normalizeNumberText(v).replace(/[\s %]/g, '').replace(',', '.');
    // text after the % (« 20% 80 ») makes it a label: the digits after it are an Odoo tax code, not decimals
    if (!/%\s*\S/.test(v) && /^\d+(\.\d+)?$/.test(s)) pct = Number(s);
    else {
      // an Odoo l10n_ma tax label: 20% 80, 14% 88, 10% 89, 7% ...: the rate before the %. Two different rates in
      // one cell (several taxes) are no single rate -> null.
      const rates = [...new Set([...normalizeNumberText(v).matchAll(/(\d+(?:[.,]\d+)?)\s*%/g)].map((m) => Number(m[1]!.replace(',', '.'))))];
      if (rates.length !== 1) return null;
      pct = rates[0]!;
    }
  }
  const bp = Math.round(pct * 100);
  if (Math.abs(pct * 100 - bp) > 1e-6 || bp > 10000) return null;
  return bp;
}

function parseWeight(v: ImportCell | undefined): number | null | 'bad' {
  const s = cellString(v);
  if (s === null) return null;
  const t = normalizeNumberText(s).replace(/[\s  ]/g, '');
  if (!/^-?\d+$/.test(t)) return 'bad';
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : 'bad';
}

/** Odoo's weight column (kg, decimal, 3 decimals at most) -> integer grams; 'bad' when unreadable or negative. */
function parseWeightKg(v: ImportCell | undefined): number | null | 'bad' {
  if (cellString(v) === null) return null;
  const q = parseQty(v);
  if (!q.ok || q.milli < 0n) return 'bad';
  const g = Number(q.milli);
  return Number.isSafeInteger(g) ? g : 'bad';
}

const TRACK_NONE = new Set(['none', 'aucun suivi', 'aucun', 'sans suivi', 'pas de suivi', 'no tracking', 'by quantity', 'par quantite']);
const TRACK_LOT = new Set(['lot', 'lots', 'par lot', 'par lots', 'by lot', 'by lots']);
const TRACK_SERIAL = new Set(['serial', 'par numero de serie', 'par numero de serie unique', 'par numero unique', 'by unique serial number', 'by serial number']);

/** Suivi par lot: oui / non, or Odoo's tracking (none / lot / serial and their labels). */
function parseTracking(v: ImportCell | undefined): { batches: boolean; serial: boolean } | null | 'bad' {
  const text = cellString(v);
  if (text === null) return null;
  const b = parseBool(v ?? null);
  if (b !== null) return { batches: b, serial: false };
  const f = fold(text);
  if (TRACK_NONE.has(f)) return { batches: false, serial: false };
  if (TRACK_LOT.has(f)) return { batches: true, serial: false };
  if (TRACK_SERIAL.has(f)) return { batches: true, serial: true };
  return 'bad';
}

function bad(field: string, value: string | null, reason?: string): ParsedLine<ItemRecord> {
  return { ok: false, issues: [{ code: 'invalid_value', params: { field, value, ...(reason ? { reason } : {}) } }] };
}
const missing = (field: string): ParsedLine<ItemRecord> => ({ ok: false, issues: [{ code: 'required_missing', params: { field } }] });

/** The unit of a cell: exact code first, then single case-insensitive match, then the one folded match. */
function findUnit(l: ItemsLookups, code: string): { id: string } | { ambiguous: number } | null {
  const k = fold(code);
  const all = l.units.get(k) ?? [];
  const exact = all.find((u) => u.code === code);
  if (exact) return { id: exact.id };
  const lower = code.trim().toLowerCase();
  const ci = all.filter((u) => u.code.trim().toLowerCase() === lower);
  if (ci.length === 1) return { id: ci[0]!.id };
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
  inputFields: { costCentimes: 'cost', salePriceCentimes: 'salePrice', saleVatRateBp: 'vatRate', minQtyBase: 'minQty', baseUnitId: 'unit', barcodes: 'barcode' },

  async lookups(ctx: LookupContext, _options, rows) {
    const units = new Map<string, { id: string; code: string }[]>();
    for (const u of await ctx.read<{ id: string; code: string }[]>('units.list', {})) push(units, fold(u.code), { id: u.id, code: u.code });
    const byCode = new Map<string, string>();
    const byFoldCode = new Map<string, string[]>();
    const byName = new Map<string, string[]>();
    const codes = new Set<string>();
    const names = new Set<string>();
    for (const row of rows ?? []) {
      const code = cellString(row.code);
      const name = cellString(row.name);
      if (code && code.length <= 40) codes.add(code);
      else if (!code && name && name.length <= 120) names.add(name);
    }
    const matched = await ctx.read<{ id: string; code: string; name: string }[]>('imports.item_matches', { codes: [...codes], names: [...names] });
    for (const it of matched) {
      byCode.set(it.code, it.id);
      push(byFoldCode, fold(it.code), it.id);
      push(byName, fold(it.name), it.id);
    }
    let rates: Map<number, boolean> | null = null;
    if (ctx.permissions.has('sale_prices.view')) {
      rates = new Map((await ctx.read<{ rateBp: number; active: boolean }[]>('vat.rates', {})).map((r) => [r.rateBp, r.active]));
    }
    return { units, byCode, byFoldCode, byName, rates };
  },

  parseRow(cells, lookups, options): ParsedLine<ItemRecord> {
    const name = cellString(cells.name);
    if (name === null) return missing(F.name);
    const code = cellString(cells.code);
    // Reject the source field before its folded value is used by imports.refs_find (200-character keys).
    for (const [field, value, max] of [[F.name, name, 120], [F.code, code, 40], [F.unit, cellString(cells.unit), 40]] as const) {
      if (value && value.length > max) return { ok: false, issues: [{ code: 'invalid_input', params: { field, length: value.length, max } }] };
    }

    const unitText = cellString(cells.unit);
    if (unitText === null) return missing(F.unit);
    let unitId: string | null = null;
    let newUnit: string | null = null;
    const unit = findUnit(lookups, unitText);
    if (unit && 'ambiguous' in unit) return { ok: false, issues: [{ code: 'ambiguous_match', params: { field: F.unit, count: unit.ambiguous } }] };
    if (unit) unitId = unit.id;
    else if (options.createMissingUnits === true) newUnit = unitText;
    else return { ok: false, issues: [{ code: 'not_found_ref', params: { field: F.unit, value: unitText, hint: UNIT_HINT } }] };

    let salePriceCentimes: number | null = null;
    let vatRateBp: number | null = null;
    const priceText = cellString(cells.salePrice);
    const vatText = cellString(cells.vatRate);
    if (priceText !== null) {
      const m = parseMoney(cells.salePrice ?? null);
      if (!m.ok) return bad(F.price, priceText, m.reason);
      salePriceCentimes = m.centimes;
      if (vatText === null && options.defaultVatRateBp === undefined) return missing(F.vat);
    }
    if (vatText !== null) {
      if (priceText === null) return missing(F.price);
      vatRateBp = parseVatBp(cells.vatRate);
      if (vatRateBp === null) return bad(F.vat, vatText, 'un taux en %, ex. 20');
    } else {
      vatRateBp = options.defaultVatRateBp ?? null;
    }
    if (vatRateBp !== null && lookups.rates && lookups.rates.get(vatRateBp) !== true) {
      return { ok: false, issues: [{ code: 'invalid_rate', params: { field: F.vat, value: vatText ?? String(vatRateBp / 100), reason: activeRates(lookups.rates) } }] };
    }

    const costText = cellString(cells.cost);
    let costCentimes: number | null = null;
    if (costText !== null) {
      const cost = parseMoney(cells.cost ?? null);
      if (!cost.ok) return bad('Coût', costText, cost.reason);
      costCentimes = cost.centimes;
    }
    const warnings: ImportIssue[] = [];
    const typeText = cellString(cells.itemType);
    const storableText = cellString(cells.isStorable);
    const storable = storableText === null ? null : parseBool(cells.isStorable ?? null);
    if (storableText !== null && storable === null) return bad(F.storable, storableText, 'oui ou non');
    let itemType: ItemType | null | undefined;
    if (typeText === null) itemType = storable === true ? 'stockable' : null;
    else if (ODOO_GOODS.has(fold(typeText))) {
      // Odoo 18: 'consu' + is_storable = stockable, 'consu' without it = consumable. Never guessed.
      itemType = storable === true ? 'stockable' : storable === false ? 'consumable' : (options.goodsType ?? undefined);
      if (itemType === undefined) return { ok: false, issues: [{ code: 'goods_type_unknown', params: { value: typeText, field: F.storable } }] };
    } else itemType = ODOO_TYPES.get(fold(typeText));
    if (itemType === undefined) return { ok: false, issues: [{ code: 'unknown_product_type', params: { value: typeText } }] };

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
      const tracking = parseTracking(cells.tracksBatches);
      if (tracking === 'bad') return bad(F.lot, lotText, 'oui, non, Aucun suivi, Par lots ou Par numéro de série');
      tracksBatches = tracking?.batches ?? null;
      // a serial number is a lot of one unit: Mosaid tracks batches, not single units, so say it
      if (tracking?.serial) warnings.push({ code: 'serial_tracking_as_lot', params: { field: F.lot, value: lotText } });
    }
    // grams in « Poids (g) » (wins when both are filled), kilograms (Odoo's own column) in « Poids (kg) »
    let weight = parseWeight(cells.weightGrams);
    if (weight === 'bad') return bad(F.weight, cellString(cells.weightGrams), 'nombre entier de grammes');
    if (weight === null) {
      weight = parseWeightKg(cells.weightKg);
      if (weight === 'bad') return bad(F.weightKg, cellString(cells.weightKg), 'poids en kg, 3 décimales au plus');
    }

    if (code === null) {
      const named = lookups.byName.get(fold(name)) ?? [];
      if (named.length > 1) return { ok: false, issues: [{ code: 'ambiguous_match', params: { count: named.length } }] };
    }
    const identity = code !== null ? `code:${fold(code)}` : `name:${fold(name)}`;
    // Some scripts expand under Unicode decomposition even for a valid 120-character name.
    const key = identity.length <= 200 ? identity : `sha256:${createHash('sha256').update(identity).digest('hex')}`;
    return {
      ok: true,
      record: { code, name, unitId, newUnit, costCentimes, category: cellString(cells.category), itemType, salePriceCentimes, vatRateBp, minQty, tracksBatches, weightGrams: weight, barcode: cellString(cells.barcode) },
      key,
      ...(warnings.length ? { warnings } : {}),
    };
  },

  fileChecks(lines) {
    const out: { line: number; issue: ImportIssue }[] = [];
    const keys = new Map<string, number>();
    const firstByName = new Map<string, number>();
    const uncodedByName = new Map<string, number>();
    const barcodes = new Map<string, number>();
    for (const l of lines) {
      const seen = keys.get(l.key);
      if (seen !== undefined) {
        out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: l.record.code !== null ? F.code : F.name, firstLine: seen } } });
        continue;
      }
      const name = fold(l.record.name);
      const nameMatch = (l.record.code === null ? firstByName : uncodedByName).get(name);
      if (nameMatch !== undefined) {
        out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: F.name, firstLine: nameMatch } } });
        continue;
      }
      const b = l.record.barcode;
      if (b !== null) {
        const first = barcodes.get(b);
        if (first !== undefined) {
          out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: F.barcode, firstLine: first } } });
          continue;
        }
        barcodes.set(b, l.line);
      }
      keys.set(l.key, l.line);
      if (!firstByName.has(name)) firstByName.set(name, l.line);
      if (l.record.code === null) uncodedByName.set(name, l.line);
    }
    return out;
  },

  existing: (record, lookups) => existingId(lookups, record),

  steps(record, lookups): readonly ImportStep[] {
    const base: Record<string, unknown> = { name: record.name };
    if (record.costCentimes !== null) base.costCentimes = record.costCentimes;
    if (record.category !== null) base.category = record.category;
    if (record.itemType !== null) base.itemType = record.itemType;
    if (record.code !== null) base.code = record.code;
    if (record.minQty !== null) base.minQtyBase = record.minQty;
    if (record.tracksBatches !== null) base.tracksBatches = record.tracksBatches;
    if (record.weightGrams !== null) base.weightGrams = record.weightGrams;
    if (record.salePriceCentimes !== null) {
      base.salePriceCentimes = record.salePriceCentimes;
      base.saleVatRateBp = record.vatRateBp;
    } else if (record.vatRateBp !== null) base.defaultSaleVatRateBp = record.vatRateBp;
    if (record.barcode !== null) base.barcodes = [{ code: record.barcode }];
    const unitId = record.unitId ?? (record.newUnit && lookups.units.get(fold(record.newUnit))?.[0]?.id);
    if (unitId || record.newUnit === null) return [{ op: 'items.save', input: { ...base, baseUnitId: unitId } }];
    return [
      { op: 'units.save', input: { code: record.newUnit } },
      { op: 'items.save', knownInput: base, input: (prev: readonly unknown[]) => ({ ...base, baseUnitId: (prev[0] as { id?: unknown } | undefined)?.id }) },
    ];
  },

  rememberWrites(record, lookups, outputs) {
    if (record.newUnit === null || outputs.length !== 2) return;
    const unit = outputs[0] as { id: string };
    lookups.units.set(fold(record.newUnit), [{ code: record.newUnit, id: unit.id }]);
  },

  recordId(outputs) {
    const id = (outputs[outputs.length - 1] as { id?: unknown } | undefined)?.id;
    return typeof id === 'string' ? id : null;
  },
};
