// Import targets as the web and the API both see them (plan 2026-11-19 D4): key, labels, limits, the
// permission codes shown on the button, and the file columns (fields) with their aliases. The rules of
// a row (parse, checks, which ops) live in the API (api/src/imports/targets/<key>.ts); this file is
// only what a screen needs to offer the import and map the columns.
//
// A later slice adds a target in three places: its meta here (one entry in IMPORT_TARGET_METAS), its
// file api/src/imports/targets/<key>.ts, and one line in api/src/imports/targets/index.ts.
import { z } from 'zod';
import type { ImportCell } from './cells.js';
import { normHeader, type HeaderSpec } from './headers.js';
import { CALC_PRICE_LIST_IMPORT_META } from './meta-calc-price-list.js';
import { EMPLOYEES_IMPORT_META } from './meta-employees.js';
import { CUSTOMERS_IMPORT_META, SUPPLIERS_IMPORT_META } from './meta-partners.js';
import { CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META } from './meta-openings.js';
import { PRICE_RULES_IMPORT_META } from './meta-price-rules.js';
import { ITEMS_IMPORT_META, SITE_OPENING_STOCK_IMPORT_META, STOCK_OPENING_IMPORT_META } from './meta-stock.js';
import { TENDER_LINES_IMPORT_META } from './meta-tender-lines.js';

/** Every target the plan names (section 3). The database accepts any `^[a-z][a-z_]{1,39}$`; the API only its registered ones. */
export const IMPORT_TARGET_KEYS = [
  'customers',
  'suppliers',
  'items',
  'stock_opening',
  'site_opening_stock',
  'customer_open_items',
  'supplier_open_items',
  'employees',
  'price_rules',
  'tender_lines',
  'calc_price_list',
] as const;
export type ImportTargetKey = (typeof IMPORT_TARGET_KEYS)[number];

/** How a column's cells are read (the API's parser per kind; the template's column format). */
export type ImportFieldKind = 'text' | 'integer' | 'decimal' | 'money' | 'date' | 'boolean' | 'ice' | 'phone' | 'code' | 'choice';

export interface ImportFieldDef extends HeaderSpec {
  key: string;
  labelFr: string;
  labelAr?: string;
  /** Header spellings recognised (folded by normHeader: accents, case, Arabic variants). The French label is always one. */
  aliases: readonly string[];
  required?: boolean;
  /** Other field keys whose mapping satisfies this required field (e.g. amountSigned for amount). */
  satisfiedBy?: readonly string[];
  kind: ImportFieldKind;
  /** Personal data (CIN…): masked in every preview, message and report, never logged. */
  pii?: boolean;
  /** Example value for the template's example row. */
  example: string;
  help?: string;
  helpAr?: string;
  /** Offered only to a caller holding all these codes (wage columns: wages.edit). */
  needs?: readonly string[];
}

export interface ImportTargetMeta {
  key: string;
  labelFr: string;
  /** The title in Arabic (ar-texts.ts, added by withArabic). */
  labelAr?: string;
  /** A construction-pack target (contract/src/ops/pack.ts CONSTRUCTION_PACK_IMPORT_TARGETS). */
  pack: boolean;
  /** Data lines per file (5 000; 1 000 opening invoices; 500 tender lines). */
  maxRows: number;
  /** true: valid lines are imported, refused ones reported. false: all or nothing, one transaction. */
  partial: boolean;
  /** Codes shown as needed (each line's own op enforces its own permission in the database). */
  needs: readonly string[];
  fields: readonly ImportFieldDef[];
}

/** Hard caps whatever the target says. */
export const IMPORT_MAX_ROWS = 20_000;
export const IMPORT_MAX_COLUMNS = 60;
/** Lines per check / run request (plan D5). */
export const IMPORT_CHUNK_ROWS = 100;

/**
 * The targets of this build. S1 ships none (the engine is proved with a test-only target); S2+ add
 * one entry each.
 */
export const IMPORT_TARGET_METAS: Readonly<Record<string, ImportTargetMeta>> = Object.freeze({
  customers: CUSTOMERS_IMPORT_META,
  suppliers: SUPPLIERS_IMPORT_META,
  employees: EMPLOYEES_IMPORT_META,
  items: ITEMS_IMPORT_META,
  stock_opening: STOCK_OPENING_IMPORT_META,
  site_opening_stock: SITE_OPENING_STOCK_IMPORT_META,
  customer_open_items: CUSTOMER_OPEN_ITEMS_IMPORT_META,
  supplier_open_items: SUPPLIER_OPEN_ITEMS_IMPORT_META,
  price_rules: PRICE_RULES_IMPORT_META,
  tender_lines: TENDER_LINES_IMPORT_META,
  calc_price_list: CALC_PRICE_LIST_IMPORT_META,
});

/** Targets a caller may use: data.import is already checked; every `needs` code held; pack ones only while the pack is on. */
export function visibleTargets(metas: readonly ImportTargetMeta[], permissions: ReadonlySet<string>, packOn: boolean): ImportTargetMeta[] {
  return metas
    .filter((m) => (packOn || !m.pack) && m.needs.every((c) => permissions.has(c)))
    .map((m) => ({ ...m, fields: m.fields.filter((f) => (f.needs ?? []).every((c) => permissions.has(c))) }));
}

/** A personal value as shown anywhere: at most its last 2 characters ('••••••56'); 4 characters or fewer fully hidden. */
export function maskValue(v: ImportCell): string | null {
  if (v === null) return null;
  const s = String(v);
  if (s.length <= 4) return '•'.repeat(Math.max(s.length, 1));
  return `${'•'.repeat(s.length - 2)}${s.slice(-2)}`;
}

/** True for a value written by maskValue (a masked value sent back is refused by validation). */
export function isMasked(v: ImportCell): boolean {
  return typeof v === 'string' && v.includes('•');
}

/** A personal value's normal form for comparisons: upper case, no spaces / dashes / dots. */
export function normPersonal(v: string): string {
  return v.toUpperCase().replace(/[\s.\-–—_/]/g, '');
}

/** Shaped like a Moroccan CIN (1-2 letters + 5-8 digits, spaces / dashes ignored). */
export function isCinShaped(v: ImportCell): boolean {
  if (typeof v !== 'string') return false;
  return /^[A-Za-z]{1,2}\d{5,8}$/.test(v.replace(/[\s\-–—.]/g, ''));
}

/** Header words of personal columns, besides every pii field's own label / aliases (folded by normHeader). */
export const PERSONAL_HEADER_HINTS: readonly string[] = Object.freeze([
  'cin',
  'cni',
  'cnie',
  'cnss',
  'carte nationale',
  "carte d'identite",
  "piece d'identite",
  'passeport',
  'بطاقة',
  'البطاقة',
  'الوطنية',
  'رقم البطاقة',
]);

/** A header that names a personal column (any target's pii field label / alias, or a hint above). */
export function isPersonalHeader(header: string, metas: readonly ImportTargetMeta[] = Object.values(IMPORT_TARGET_METAS)): boolean {
  const h = normHeader(header);
  if (h === '') return false;
  const hints = new Set(PERSONAL_HEADER_HINTS.map(normHeader));
  for (const m of metas) for (const f of m.fields) if (f.pii) for (const a of [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases]) hints.add(normHeader(a));
  const words = ` ${h} `;
  for (const x of hints) if (x !== '' && (h === x || words.includes(` ${x} `))) return true;
  return false;
}

/** A header cell as stored and shown: a CIN-shaped one (a file whose first line is a person) masked. */
export function maskHeader(h: string): string {
  return isCinShaped(h) ? (maskValue(h) ?? '') : h;
}

/**
 * Fields that hold document or article numbers, never a person's: a CIN-shaped value there (an invoice
 * "FA-26-000123" folds to FA26000123) is a number the user must see to fix his file, not a CIN. By
 * target key -> field keys. A matricule (employees) is NOT here: it may well be the person's CIN.
 */
export const NEVER_PERSONAL_FIELDS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  customer_open_items: ['reference'],
  supplier_open_items: ['reference', 'supplierRef'],
  items: ['code', 'barcode'],
  stock_opening: ['item'],
  site_opening_stock: ['item'],
  price_rules: ['itemCode'],
  tender_lines: ['priceNo'],
  // a supplier's printed reference ("AB12345") is shaped like a CIN: it is a reference, never a person
  calc_price_list: ['reference'],
});

/** The field keys of `meta` that are never personal (NEVER_PERSONAL_FIELDS, pii fields excluded). */
export function neverPersonalKeys(meta: ImportTargetMeta | undefined): Set<string> {
  const keys = new Set(meta ? (NEVER_PERSONAL_FIELDS[meta.key] ?? []) : []);
  for (const f of meta?.fields ?? []) if (f.pii) keys.delete(f.key);
  return keys;
}

/**
 * One file line as it may be shown (screen sample, imports.rows, report, upload preview):
 *   - a column mapped to a personal field: masked;
 *   - any column holding a CIN-shaped value (a matricule that is a CIN, a mis-mapped CIN column): masked,
 *     except a column mapped to a document / article number field (NEVER_PERSONAL_FIELDS);
 *   - a column mapped to nothing whose header names a personal column (headers given): masked.
 */
export function maskCells(
  meta: ImportTargetMeta | undefined,
  mapping: Readonly<Record<string, number | null>>,
  cells: readonly ImportCell[],
  headers?: readonly string[],
): ImportCell[] {
  const pii = new Set<number>();
  for (const f of meta?.fields ?? []) {
    const col = mapping[f.key];
    if (f.pii && typeof col === 'number') pii.add(col);
  }
  const mapped = new Set(Object.values(mapping).filter((c): c is number => typeof c === 'number'));
  const plain = new Set<number>();
  for (const k of neverPersonalKeys(meta)) {
    const col = mapping[k];
    if (typeof col === 'number') plain.add(col);
  }
  return cells.map((c, i) => {
    if (pii.has(i) || (isCinShaped(c) && !plain.has(i))) return maskValue(c);
    if (!mapped.has(i) && headers?.[i] !== undefined && isPersonalHeader(headers[i]!)) return maskValue(c);
    return c;
  });
}

/** Field key -> column index (null = not imported). */
export const ImportMapping = z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,59}$/), z.number().int().min(0).max(IMPORT_MAX_COLUMNS - 1).nullable());
export type ImportMapping = z.infer<typeof ImportMapping>;
