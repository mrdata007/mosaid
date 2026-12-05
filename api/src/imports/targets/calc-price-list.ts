// Import target "Liste de prix fournisseur" (Calculateur de devis, phase 2c): a supplier's price list (Excel / CSV) into the
// company's own price library « Liste <fournisseur> <date> » (source = the file name), through the existing importer: the
// engine does the upload, the sheet / header-line choice, the column mapping, the test with a message per line, the PIN-guarded
// run, the report of refused lines and the replay keys. This file only says what a line means. It has no SQL of its own:
// the writes are calc.price_list_ensure (the list) and calc.price_list_upsert_row (one row), both calc.price, both refused on
// an AI channel (the calc wall). Nothing here is ever sent to a model; the prices are the company's, in dirhams HT.
//
// Options (the screen): supplier*, listDate* (default today), sourceFile (the file name, filled by the screen).
//   The list of a supplier and a day is found or made once per chunk (beforeLines, idempotent). Another day = another
//   list: old lists are kept. The same supplier and day again = the same list, updated by reference.
// Columns (contract meta-calc-price-list.ts): Référence, Désignation*, Unité, Prix unitaire HT*, TVA %, Fournisseur, Date du prix.
//   Reference (folded, contract priceListRefKey) is the row's identity; with none the designation is. Unit: the price is per ONE
//   unit, empty = any unit. Price: dirhams, 2 decimals at most (the money parser's rules), 0 allowed, never negative.
//   TVA: 0..100 (information only: the calculator works HT).
// Re-import by reference: a row of the list with the same reference and the same figures is "exists" (nothing written); with
//   other figures it is "updated" in place (version + 1); a new reference is "created". The same file twice is
//   "already_imported". Replay key: the list, the identity, the figures AND the row's version (or "new"), so A -> B -> A -> B
//   never meets an old key.
// File: the same identity twice -> duplicate_in_file.
import { createHash } from 'node:crypto';
import { CALC_PRICE_LIST_IMPORT_META, cellText, parseDate, parseMoney, priceListRefKey, z, type ImportCell } from '@erp/contract';
import type { ImportIssue, ImportLine, ImportTarget, LookupContext, ParsedLine } from './types.js';
import { parseRateBp } from './tender-lines.js';

export interface PriceListRowRecord {
  ref: string | null;
  refKey: string;
  designation: string;
  unit: string | null;
  unitCostCentimes: number;
  vatRateBp: number | null;
  supplier: string | null;
  priceDate: string | null;
  /** The row of the list with the same identity, and whether its figures are already these. */
  live: { id: string; version: number; same: boolean } | null;
}

interface LiveRow {
  id: string;
  ref: string | null;
  refKey: string;
  designation: string;
  unit: string | null;
  unitCostCentimes: number;
  vatRateBp: number | null;
  supplier: string | null;
  priceDate: string | null;
  version: number;
}

interface ListCard {
  id: string;
  supplier: string;
  listDate: string;
  sourceFile: string | null;
}

export interface PriceListLookups {
  /** The list of the options' supplier and day, null while it does not exist yet. */
  listId: string | null;
  listSource: string | null;
  rows: ReadonlyMap<string, LiveRow>;
}

export const PriceListImportOptions = z.strictObject({
  supplier: z.string().trim().min(1).max(120),
  listDate: z.iso.date(),
  sourceFile: z.string().trim().max(200).default(''),
});
export type PriceListImportOptions = z.infer<typeof PriceListImportOptions>;

const meta = CALC_PRICE_LIST_IMPORT_META;
const label = (key: string): string => meta.fields.find((f) => f.key === key)?.labelFr ?? key;
const text = (v: ImportCell | undefined): string | null => cellText(v ?? null);
const refused = (code: string, params?: ImportIssue['params']): ParsedLine<PriceListRowRecord> => ({ ok: false, issues: [params ? { code, params } : { code }] });
const sameText = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const figures = (r: Pick<PriceListRowRecord, 'ref' | 'designation' | 'unit' | 'unitCostCentimes' | 'vatRateBp' | 'supplier' | 'priceDate'>): string =>
  [r.ref ?? '', r.designation, r.unit ?? '', r.unitCostCentimes, r.vatRateBp ?? '', r.supplier ?? '', r.priceDate ?? ''].join('\u0000');

export const priceListTarget: ImportTarget<PriceListRowRecord, PriceListLookups, PriceListImportOptions> = {
  meta,
  entity: 'calc_price_list_row',
  options: PriceListImportOptions,

  async lookups(ctx: LookupContext, options): Promise<PriceListLookups> {
    // without calc.price nothing can be read: the first write is refused by its op (forbidden_role)
    if (!ctx.permissions.has('calc.price')) return { listId: null, listSource: null, rows: new Map() };
    const lists = await ctx.read<ListCard[]>('calc.price_lists', {});
    const list = lists.find((l) => l.listDate === options.listDate && sameText(l.supplier, options.supplier));
    if (!list) return { listId: null, listSource: null, rows: new Map() };
    const rows = await ctx.read<LiveRow[]>('calc.price_list_rows', { listId: list.id, search: '', limit: 20_000 });
    return { listId: list.id, listSource: list.sourceFile, rows: new Map(rows.map((r) => [r.refKey, r])) };
  },

  parseRow(cells, l) {
    const designation = text(cells.designation);
    if (designation === null) return refused('required_missing', { field: label('designation') });
    if (designation.length > 300) return refused('invalid_value', { field: label('designation'), value: designation.slice(0, 40), reason: 'too_long' });
    const ref = text(cells.reference);
    if (ref !== null && ref.length > 60) return refused('invalid_value', { field: label('reference'), value: ref.slice(0, 40), reason: 'too_long' });
    const unit = text(cells.unit);
    if (unit !== null && unit.length > 20) return refused('invalid_value', { field: label('unit'), value: unit.slice(0, 20), reason: 'too_long' });
    const supplier = text(cells.supplier);
    if (supplier !== null && supplier.length > 120) return refused('invalid_value', { field: label('supplier'), value: supplier.slice(0, 40), reason: 'too_long' });

    const priceText = text(cells.unitPrice);
    if (priceText === null) return refused('required_missing', { field: label('unitPrice') });
    const m = parseMoney(cells.unitPrice ?? null);
    if (!m.ok) return refused('invalid_value', { field: label('unitPrice'), value: priceText, reason: m.reason });
    if (m.centimes < 0) return refused('invalid_amount', { field: label('unitPrice'), value: priceText, reason: 'negative' });

    let vatRateBp: number | null = null;
    const vatText = text(cells.vatRate);
    if (vatText !== null) {
      vatRateBp = parseRateBp(cells.vatRate ?? null);
      if (vatRateBp === null) return refused('invalid_value', { field: label('vatRate'), value: vatText });
    }
    let priceDate: string | null = null;
    const dateText = text(cells.priceDate);
    if (dateText !== null) {
      const d = parseDate(cells.priceDate ?? null);
      if (!d.ok) return refused('invalid_value', { field: label('priceDate'), value: dateText, reason: d.reason });
      priceDate = d.date;
    }

    const refKey = priceListRefKey(ref, designation);
    const base = { ref, designation, unit, unitCostCentimes: m.centimes, vatRateBp, supplier, priceDate };
    const row = l.rows.get(refKey);
    const live = row
      ? {
          id: row.id,
          version: row.version,
          same:
            figures({ ref: row.ref, designation: row.designation, unit: row.unit, unitCostCentimes: row.unitCostCentimes, vatRateBp: row.vatRateBp, supplier: row.supplier, priceDate: row.priceDate }) === figures(base),
        }
      : null;
    const record: PriceListRowRecord = { ...base, refKey, live };
    const keyText = [l.listId ?? 'new-list', refKey, figures(base), live ? `v${live.version}` : 'new'].join('\u0001');
    // a row with no unit fits only a line with no unit (no silent conversion): said at the test
    const warnings: ImportIssue[] = unit === null ? [{ code: 'unit_missing' }] : [];
    return { ok: true, record, key: `pl:${createHash('sha256').update(keyText).digest('hex')}`, ...(warnings.length ? { warnings } : {}) };
  },

  fileChecks(lines: readonly ImportLine<PriceListRowRecord>[]) {
    const out: { line: number; issue: ImportIssue }[] = [];
    const first = new Map<string, number>();
    for (const l of lines) {
      const seen = first.get(l.record.refKey);
      if (seen === undefined) first.set(l.record.refKey, l.line);
      else out.push({ line: l.line, issue: { code: 'duplicate_in_file', params: { field: label(l.record.ref !== null ? 'reference' : 'designation'), firstLine: seen } } });
    }
    return out;
  },

  /** A row already holding these very figures: "exists", nothing written. */
  existing(r) {
    return r.live?.same ? r.live.id : null;
  },

  outcome(r) {
    return r.live ? 'updated' : 'created';
  },

  /** The list of the options' supplier and day, found or made (once per chunk; idempotent, also refreshes the file name). */
  beforeLines(lines, l, o) {
    if (lines.length === 0) return [];
    const source = o.sourceFile === '' ? null : o.sourceFile;
    if (l.listId !== null && (source === null || l.listSource === source)) return [];
    return [{ op: 'calc.price_list_ensure', input: { supplier: o.supplier, listDate: o.listDate, sourceFile: source } }];
  },

  steps(r, l) {
    return [
      {
        op: 'calc.price_list_upsert_row',
        input: {
          listId: l.listId,
          ref: r.ref,
          designation: r.designation,
          unit: r.unit,
          unitCostCentimes: r.unitCostCentimes,
          vatRateBp: r.vatRateBp,
          supplier: r.supplier,
          priceDate: r.priceDate,
        },
      },
    ];
  },

  inputFields: { ref: 'reference', unitCostCentimes: 'unitPrice', vatRateBp: 'vatRate' },

  recordId(outputs) {
    const id = (outputs[outputs.length - 1] as { id?: unknown } | undefined)?.id;
    return typeof id === 'string' ? id : null;
  },
};
