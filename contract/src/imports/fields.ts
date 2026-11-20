// Import targets as the web and the API both see them (plan 2026-11-19 D4): key, labels, limits, the
// permission codes shown on the button, and the file columns (fields) with their aliases. The rules of
// a row (parse, checks, which ops) live in the API (api/src/imports/targets/<key>.ts); this file is
// only what a screen needs to offer the import and map the columns.
//
// A later slice adds a target in three places: its meta here (one entry in IMPORT_TARGET_METAS), its
// file api/src/imports/targets/<key>.ts, and one line in api/src/imports/targets/index.ts.
import { z } from 'zod';
import type { ImportCell } from './cells.js';
import type { HeaderSpec } from './headers.js';
import { EMPLOYEES_IMPORT_META } from './meta-employees.js';
import { CUSTOMER_OPEN_ITEMS_IMPORT_META, SUPPLIER_OPEN_ITEMS_IMPORT_META } from './meta-openings.js';
import { CUSTOMERS_IMPORT_META, SUPPLIERS_IMPORT_META } from './meta-partners.js';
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
  kind: ImportFieldKind;
  /** Personal data (CIN…): masked in every preview, message and report, never logged. */
  pii?: boolean;
  /** Example value for the template's example row. */
  example: string;
  help?: string;
  /** Offered only to a caller holding all these codes (wage columns: wages.edit). */
  needs?: readonly string[];
}

export interface ImportTargetMeta {
  key: string;
  labelFr: string;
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
export const IMPORT_MAX_ROWS = 5000;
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
});

/** Targets a caller may use: data.import is already checked; every `needs` code held; pack ones only while the pack is on. */
export function visibleTargets(metas: readonly ImportTargetMeta[], permissions: ReadonlySet<string>, packOn: boolean): ImportTargetMeta[] {
  return metas
    .filter((m) => (packOn || !m.pack) && m.needs.every((c) => permissions.has(c)))
    .map((m) => ({ ...m, fields: m.fields.filter((f) => (f.needs ?? []).every((c) => permissions.has(c))) }));
}

/** A personal value as shown anywhere: first 2 and last 2 characters ('BK•••••56'); short values fully hidden. */
export function maskValue(v: ImportCell): string | null {
  if (v === null) return null;
  const s = String(v);
  if (s.length <= 4) return '•'.repeat(Math.max(s.length, 1));
  return `${s.slice(0, 2)}${'•'.repeat(s.length - 4)}${s.slice(-2)}`;
}

/** True for a value written by maskValue (a masked value sent back is refused by validation). */
export function isMasked(v: ImportCell): boolean {
  return typeof v === 'string' && v.includes('•');
}

/** One file line with every column mapped to a personal field masked. */
export function maskCells(meta: ImportTargetMeta | undefined, mapping: Readonly<Record<string, number | null>>, cells: readonly ImportCell[]): ImportCell[] {
  const pii = new Set<number>();
  for (const f of meta?.fields ?? []) {
    const col = mapping[f.key];
    if (f.pii && typeof col === 'number') pii.add(col);
  }
  return cells.map((c, i) => (pii.has(i) ? maskValue(c) : c));
}

/** Field key -> column index (null = not imported). */
export const ImportMapping = z.record(z.string().regex(/^[a-z][a-zA-Z0-9_]{0,59}$/), z.number().int().min(0).max(IMPORT_MAX_COLUMNS - 1).nullable());
export type ImportMapping = z.infer<typeof ImportMapping>;
