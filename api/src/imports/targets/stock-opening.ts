// Import target T3 "Stock d'ouverture" (plan 2026-11-19 §3 T3): one stock.post type 'opening' per line
// (stock.post), into a depot or a vehicle of the caller's company.
//   - Code article*: an article of the company (exact code, else the one code equal once accents / case
//     are folded); another company's code -> "introuvable". An article followed by lot -> batch_required
//     (no op creates a lot today: refused in v1, Ali 2026-11-19 Q5).
//   - Dépôt: by name (folded); blank -> the screen's option defaultLocationId, else the company's default
//     depot. The option naming a location the caller's company has not -> 404 not_found (whole request).
//     A site store is refused here (its own target, site_opening_stock: suivi mode only); so is the
//     damaged location.
//   - Quantité*: base unit, 3 decimals at most; Coût unitaire OR Valeur totale: unit cost × quantity is
//     computed here (exact, BigInt, half away from zero), on the company's cost basis. Both given: the
//     total must match unit × quantity within rounding.
//   - Key item:<id>|loc:<id>: ONE opening per article and depot. A second file for the same pair is
//     already_imported; an opening already in the ledger for the pair (typed by hand) is "exists" (linked,
//     nothing posted). A different quantity than that opening -> warning opening_qty_differs ("corrigez par
//     un comptage"), when the caller may read the ledger (stock.view_movements).
// Semantic refusals (quantity 0 or below, a negative value) are left to stock.post: the same code as the
// form (invalid_movement). Dry run by rollback writes nothing: stock_movements.seq is an identity (a
// rolled-back line leaves a gap in that internal sequence, no business number), levels and costs are rows.
import { cellText, fold, parseMoney, QTY_MAX, STOCK_OPENING_IMPORT_META, z, type ImportCell } from '@erp/contract';
import { ApiError } from '../../errors.js';
import type { ImportIssue, ImportTarget, LookupContext, ParsedLine } from './types.js';

// ---- shared cell helpers (items.ts and site-opening-stock.ts use them too) ------------------------

/** Trimmed text of a cell (numbers as their plain digits); blank -> null. */
export function cellString(v: ImportCell | undefined): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v === 'number' && Number.isSafeInteger(v)) return String(v);
  return cellText(v);
}

const THOUSAND = BigInt(1000);
const QTY_MAX_MILLI = BigInt(QTY_MAX) * THOUSAND;

/**
 * A quantity, 3 decimals at most: number cells, or text with ',' or '.' as the decimal mark (one mark
 * used once = decimal; both = the last one is decimal, the other groups of 3; one mark used several
 * times = thousands). Answers thousandths (exact) and the number. Sign kept (the op judges it).
 */
export function parseQty(v: ImportCell | undefined): { ok: true; milli: bigint; qty: number } | { ok: false } {
  if (v === undefined || v === null || typeof v === 'boolean') return { ok: false };
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return { ok: false };
    const m = Math.round(v * 1000);
    if (Math.abs(v * 1000 - m) > 1e-6 || !Number.isSafeInteger(m) || Math.abs(m) > Number(QTY_MAX_MILLI)) return { ok: false };
    return { ok: true, milli: BigInt(m), qty: m / 1000 };
  }
  let s = v.replace(/[\s  ]/g, '');
  let neg = false;
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  }
  if (!/^[0-9][0-9.,]*$/.test(s)) return { ok: false };
  const commas = s.split(',').length - 1;
  const dots = s.split('.').length - 1;
  let int = s;
  let frac = '';
  if (commas > 0 && dots > 0) {
    const dec = s.lastIndexOf(',') > s.lastIndexOf('.') ? ',' : '.';
    const thou = dec === ',' ? '.' : ',';
    const at = s.lastIndexOf(dec);
    int = s.slice(0, at);
    frac = s.slice(at + 1);
    if (int.includes(dec) || !new RegExp(`^\\d{1,3}(\\${thou}\\d{3})+$`).test(int)) return { ok: false };
    int = int.split(thou).join('');
  } else if (commas + dots === 1) {
    [int, frac] = s.split(commas ? ',' : '.') as [string, string];
  } else if (commas + dots > 1) {
    const sep = commas ? ',' : '.';
    if (!new RegExp(`^\\d{1,3}(\\${sep}\\d{3})+$`).test(s)) return { ok: false };
    int = s.split(sep).join('');
  }
  if (!/^\d+$/.test(int) || !/^\d{0,3}$/.test(frac)) return { ok: false };
  const milli = BigInt(int) * THOUSAND + BigInt((frac + '000').slice(0, 3));
  if (milli > QTY_MAX_MILLI) return { ok: false };
  const signed = neg ? -milli : milli;
  return { ok: true, milli: signed, qty: Number(signed) / 1000 };
}

/** unit centimes × thousandths / 1000, rounded half away from zero; null past a safe integer. */
export function lineTotal(unitCentimes: number, milli: bigint): number | null {
  const n = BigInt(unitCentimes) * milli;
  let q = n / THOUSAND;
  const r = n % THOUSAND;
  const absR = r < BigInt(0) ? -r : r;
  if (absR * BigInt(2) >= THOUSAND) q += n < BigInt(0) ? BigInt(-1) : BigInt(1);
  const out = Number(q);
  return Number.isSafeInteger(out) ? out : null;
}

// ---- articles (both opening targets) ----------------------------------------------------------------

export interface StockItem {
  id: string;
  code: string;
  tracksBatches: boolean;
}
export interface ItemIndex {
  byCode: Map<string, StockItem>;
  byFold: Map<string, StockItem[]>;
}
type ItemsListRow = { id: string; code: string; tracksBatches: boolean };

export async function readItems(ctx: LookupContext): Promise<ItemIndex> {
  const rows = await ctx.read<ItemsListRow[]>('items.list', {});
  const byCode = new Map<string, StockItem>();
  const byFold = new Map<string, StockItem[]>();
  for (const r of rows) {
    const it = { id: r.id, code: r.code, tracksBatches: r.tracksBatches };
    byCode.set(r.code, it);
    const k = fold(r.code);
    byFold.set(k, [...(byFold.get(k) ?? []), it]);
  }
  return { byCode, byFold };
}

/** The article of a "Code article" cell, or why not. A lot-tracked article -> batch_required (v1). */
export function findItem(index: ItemIndex, cell: ImportCell | undefined, field: string): { ok: true; item: StockItem } | { ok: false; issue: ImportIssue } {
  const code = cellString(cell);
  if (code === null) return { ok: false, issue: { code: 'required_missing', params: { field } } };
  let item = index.byCode.get(code);
  if (!item) {
    const folded = index.byFold.get(fold(code)) ?? [];
    if (folded.length > 1) return { ok: false, issue: { code: 'ambiguous_match', params: { field, count: folded.length } } };
    item = folded[0];
  }
  if (!item) return { ok: false, issue: { code: 'not_found_ref', params: { field, value: code } } };
  if (item.tracksBatches) return { ok: false, issue: { code: 'batch_required' } };
  return { ok: true, item };
}

/** '7 440,00 MAD' (centimes, French grouping; plain spaces). */
export function formatMad(centimes: number): string {
  const neg = centimes < 0;
  const abs = Math.abs(centimes);
  const int = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${neg ? '-' : ''}${int},${String(abs % 100).padStart(2, '0')} MAD`;
}
/** A quantity as typed in French ('1,5'). */
const formatQty = (qty: number): string => String(qty).replace('.', ',');

/** The info note of an ok line: the value the server computed (with its formula from a unit cost). */
export function stockValueInfo(qv: { qty: number; totalCentimes: number; unitCentimes: number | null }): ImportIssue {
  const params: Record<string, string> = { total: formatMad(qv.totalCentimes) };
  if (qv.unitCentimes !== null) params.formula = `${formatQty(qv.qty)} × ${formatMad(qv.unitCentimes).replace(' MAD', '')}`;
  return { code: 'stock_value', params };
}

/** Quantity + value of a line: the quantity's thousandths and the total value in centimes, or why not. */
export function readQtyValue(cells: Readonly<Record<string, ImportCell>>): { ok: true; qty: number; milli: bigint; totalCentimes: number; unitCentimes: number | null } | { ok: false; issue: ImportIssue } {
  const fQty = 'Quantité';
  if (cellString(cells.qty) === null) return { ok: false, issue: { code: 'required_missing', params: { field: fQty } } };
  const q = parseQty(cells.qty);
  if (!q.ok) return { ok: false, issue: { code: 'invalid_value', params: { field: fQty, value: cellString(cells.qty) } } };
  const hasUnit = cellString(cells.unitCost) !== null;
  const hasTotal = cellString(cells.totalValue) !== null;
  if (!hasUnit && !hasTotal) return { ok: false, issue: { code: 'required_missing', params: { field: 'Coût unitaire ou Valeur totale' } } };
  let unit: number | null = null;
  if (hasUnit) {
    const m = parseMoney(cells.unitCost ?? null);
    if (!m.ok) return { ok: false, issue: { code: 'invalid_value', params: { field: 'Coût unitaire', value: cellString(cells.unitCost), reason: m.reason } } };
    unit = m.centimes;
  }
  let total: number | null = null;
  if (hasTotal) {
    const m = parseMoney(cells.totalValue ?? null);
    if (!m.ok) return { ok: false, issue: { code: 'invalid_value', params: { field: 'Valeur totale', value: cellString(cells.totalValue), reason: m.reason } } };
    total = m.centimes;
  }
  if (unit !== null) {
    const computed = lineTotal(unit, q.milli);
    if (computed === null) return { ok: false, issue: { code: 'invalid_value', params: { field: 'Coût unitaire', reason: 'montant trop grand' } } };
    if (total === null) total = computed;
    else {
      // a unit cost rounded to the centime: up to half a centime per unit of difference
      const tolerance = Math.ceil(Math.abs(q.qty) / 2) + 1;
      if (Math.abs(computed - total) > tolerance) {
        return { ok: false, issue: { code: 'invalid_value', params: { field: 'Valeur totale', reason: 'ne correspond pas à Coût unitaire × Quantité' } } };
      }
    }
  }
  return { ok: true, qty: q.qty, milli: q.milli, totalCentimes: total!, unitCentimes: unit };
}

// ---- openings already in the ledger --------------------------------------------------------------

export interface Opening {
  id: string;
  milli: bigint;
}
type MovesPage = { rows: { id: string; type: string; itemId: string; locationId: string | null; qtyBase: string }[]; total: number };
const MOVES_PAGE = 80;
const MOVES_MAX_PAGES = 250;

/** Opening rows per item:<id>|loc:<id> (first id, summed quantity); empty without stock.view_movements. */
export async function readOpenings(ctx: LookupContext): Promise<Map<string, Opening>> {
  const out = new Map<string, Opening>();
  if (!ctx.permissions.has('stock.view_movements')) return out;
  for (let page = 0; page < MOVES_MAX_PAGES; page++) {
    const r = await ctx.read<MovesPage>('stock.moves', { filters: ['receipts', 'incoming'], offset: page * MOVES_PAGE, limit: MOVES_PAGE });
    for (const m of r.rows) {
      if (m.type !== 'opening' || m.locationId === null) continue;
      const q = parseQty(m.qtyBase);
      if (!q.ok) continue;
      const k = pairKey(m.itemId, m.locationId);
      const seen = out.get(k);
      out.set(k, seen ? { id: seen.id, milli: seen.milli + q.milli } : { id: m.id, milli: q.milli });
    }
    if ((page + 1) * MOVES_PAGE >= r.total || r.rows.length < MOVES_PAGE) break;
  }
  return out;
}

export const pairKey = (itemId: string, locationId: string): string => `item:${itemId}|loc:${locationId}`;

/** "corrigez par un comptage": the opening already there for the pair holds another quantity. */
export function qtyWarning(openings: ReadonlyMap<string, Opening>, key: string, milli: bigint): ImportIssue[] {
  const o = openings.get(key);
  if (!o || o.milli === milli) return [];
  return [{ code: 'opening_qty_differs', params: { qty: Number(o.milli) / 1000 } }];
}

/** Same article and depot twice in the file -> the second one refused. */
export function duplicatePairs<R>(lines: readonly { line: number; record: R; key: string }[]): { line: number; issue: ImportIssue }[] {
  const first = new Map<string, number>();
  const out: { line: number; issue: ImportIssue }[] = [];
  for (const l of lines) {
    const seen = first.get(l.key);
    if (seen === undefined) first.set(l.key, l.line);
    else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: 'Code article', firstLine: seen } } });
  }
  return out;
}

export interface OpeningRecord {
  itemId: string;
  locationId: string;
  qty: number;
  milli: bigint;
  totalCentimes: number;
}

// ---- T3 --------------------------------------------------------------------------------------------

type LocationRow = { id: string; kind: 'warehouse' | 'vehicle' | 'damaged' | 'site'; name: string; isDefault: boolean; active: boolean };

export interface StockOpeningLookups {
  items: ItemIndex;
  byName: Map<string, LocationRow[]>;
  fallback: LocationRow | null;
  openings: Map<string, Opening>;
}

const Options = z.strictObject({ defaultLocationId: z.uuid().nullable().optional() });
type Options = z.infer<typeof Options>;

const SITE_REASON = "magasin de chantier : importez-le avec « Stock d'ouverture chantier »";
const DAMAGED_REASON = "emplacement des produits abîmés : pas de stock d'ouverture";

function locationIssue(loc: LocationRow): ImportIssue | null {
  if (loc.kind === 'site') return { code: 'invalid_value', params: { field: 'Dépôt', value: loc.name, reason: SITE_REASON } };
  if (loc.kind === 'damaged') return { code: 'invalid_value', params: { field: 'Dépôt', value: loc.name, reason: DAMAGED_REASON } };
  return null;
}

export const stockOpeningTarget: ImportTarget<OpeningRecord, StockOpeningLookups, Options> = {
  meta: STOCK_OPENING_IMPORT_META,
  entity: 'stock_opening',
  options: Options,

  async lookups(ctx, options) {
    const locations = (await ctx.read<LocationRow[]>('locations.list', {})).filter((l) => l.active);
    const byName = new Map<string, LocationRow[]>();
    for (const l of locations) byName.set(fold(l.name), [...(byName.get(fold(l.name)) ?? []), l]);
    let fallback: LocationRow | null = null;
    if (options.defaultLocationId) {
      // the option is checked inside the caller's company: another company's (or an unknown) depot -> 404
      fallback = locations.find((l) => l.id === options.defaultLocationId) ?? null;
      if (!fallback) throw new ApiError(404, 'not_found');
      if (locationIssue(fallback)) throw new ApiError(400, 'invalid_input');
    } else {
      fallback = locations.find((l) => l.isDefault && !locationIssue(l)) ?? null;
    }
    return { items: await readItems(ctx), byName, fallback, openings: await readOpenings(ctx) };
  },

  parseRow(cells, lookups): ParsedLine<OpeningRecord> {
    const item = findItem(lookups.items, cells.item, 'Code article');
    if (!item.ok) return { ok: false, issues: [item.issue] };
    const name = cellString(cells.location);
    let loc: LocationRow | null;
    if (name === null) {
      loc = lookups.fallback;
      if (!loc) return { ok: false, issues: [{ code: 'required_missing', params: { field: 'Dépôt' } }] };
    } else {
      const found = lookups.byName.get(fold(name)) ?? [];
      if (found.length > 1) return { ok: false, issues: [{ code: 'ambiguous_match', params: { field: 'Dépôt', count: found.length } }] };
      loc = found[0] ?? null;
      if (!loc) return { ok: false, issues: [{ code: 'not_found_ref', params: { field: 'Dépôt', value: name } }] };
    }
    const bad = locationIssue(loc);
    if (bad) return { ok: false, issues: [bad] };
    const qv = readQtyValue(cells);
    if (!qv.ok) return { ok: false, issues: [qv.issue] };
    const key = pairKey(item.item.id, loc.id);
    const warnings = qtyWarning(lookups.openings, key, qv.milli);
    return {
      ok: true,
      record: { itemId: item.item.id, locationId: loc.id, qty: qv.qty, milli: qv.milli, totalCentimes: qv.totalCentimes },
      key,
      info: stockValueInfo(qv),
      ...(warnings.length ? { warnings } : {}),
    };
  },

  fileChecks: (lines) => duplicatePairs(lines),

  existing(record, lookups) {
    return lookups.openings.get(pairKey(record.itemId, record.locationId))?.id ?? null;
  },

  steps(record) {
    return [
      {
        op: 'stock.post',
        input: { itemId: record.itemId, locationId: record.locationId, type: 'opening', qtyBase: record.qty, totalValueCentimes: record.totalCentimes },
      },
    ];
  },
};
