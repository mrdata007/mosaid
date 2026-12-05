// Calculateur de devis, phase 2c: supplier price lists (migrations 1419-1420). The company's OWN dated snapshots of a
// supplier's printed prices (« Liste <fournisseur> <date> », source = the file), switchable per calculation, usable from the
// material line picker. All of it is money: calc.price only, never on an AI channel (the calc wall), never sent to a model.
// The rows come in through the Excel / CSV importer (target `calc_price_list`: api/src/imports/targets/calc-price-list.ts),
// which calls calc.price_list_ensure and calc.price_list_upsert_row as the caller (so the importer adds no write path).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, Ok, Timestamp } from './common.js';

const Centimes = z.number().int().min(0).max(1_000_000_000_000);

export const CalcPriceList = z.strictObject({
  id: Id,
  /** « Liste <fournisseur> <date> ». */
  name: z.string(),
  supplier: z.string(),
  listDate: z.iso.date(),
  /** The file of the latest import into this list. */
  sourceFile: z.string().nullable(),
  rows: z.number().int(),
  /** The list the given calculation looks at (false everywhere when no calculation is given). */
  selected: z.boolean(),
  updatedAt: Timestamp,
});

export const CalcPriceListRow = z.strictObject({
  id: Id,
  listId: Id,
  ref: z.string().nullable(),
  refKey: z.string(),
  designation: z.string(),
  unit: z.string().nullable(),
  /** Unit price HT, per ONE unit. */
  unitCostCentimes: z.number().int(),
  vatRateBp: z.number().int().nullable(),
  supplier: z.string().nullable(),
  priceDate: z.iso.date().nullable(),
  /** +1 each time a re-import changes the row. */
  version: z.number().int(),
});

/** calc.price. The company's lists, newest first; with an estimate, `selected` marks the one it looks at. */
export const calcPriceLists = defineOp({
  name: 'calc.price_lists',
  input: z.strictObject({ estimateId: Id.nullable().default(null) }),
  output: z.array(CalcPriceList),
});

/** calc.price. The rows of one list: search on reference / designation, at most `limit` (the importer reads a whole list). */
export const calcPriceListRows = defineOp({
  name: 'calc.price_list_rows',
  input: z.strictObject({
    listId: Id,
    search: z.string().trim().max(64).default(''),
    limit: z.number().int().min(1).max(20_000).default(60),
  }),
  output: z.array(CalcPriceListRow),
});

/** calc.price. The list a calculation looks at (null: none). A preference, shared by the versions; refused once frozen. */
export const calcPriceListSelect = defineOp({
  name: 'calc.price_list_select',
  input: z.strictObject({ id: Id, listId: Id.nullable() }),
  output: Ok,
});

/**
 * calc.price. « Utiliser »: a row of a list as the unit cost of a line (source `library`, dated, reference pl:<row>), only on
 * a line of the same unit (no silent conversion). Revision lock like every money write.
 */
export const calcPriceListUseLine = defineOp({
  name: 'calc.price_list_use_line',
  input: z.strictObject({ id: Id, revision: z.number().int().min(1), lineId: Id, rowId: Id }),
  output: z.strictObject({ revision: z.number().int() }),
});

/** calc.price. The list of a supplier and a day: found or made (idempotent). Called by the importer. */
export const calcPriceListEnsure = defineOp({
  name: 'calc.price_list_ensure',
  input: z.strictObject({
    supplier: z.string().trim().min(1).max(120),
    listDate: z.iso.date(),
    sourceFile: z.string().trim().max(200).nullable().default(null),
  }),
  output: z.strictObject({ id: Id, name: z.string(), created: z.boolean() }),
});

/** calc.price. One row of a list, matched by reference: created, same (nothing written) or updated. Called by the importer. */
export const calcPriceListUpsertRow = defineOp({
  name: 'calc.price_list_upsert_row',
  input: z.strictObject({
    listId: Id,
    ref: z.string().trim().min(1).max(60).nullable(),
    designation: z.string().trim().min(1).max(300),
    unit: z.string().trim().min(1).max(20).nullable(),
    unitCostCentimes: Centimes,
    vatRateBp: z.number().int().min(0).max(10_000).nullable(),
    supplier: z.string().trim().min(1).max(120).nullable(),
    priceDate: z.iso.date().nullable(),
  }),
  output: z.strictObject({ id: Id, outcome: z.enum(['created', 'updated', 'same']), version: z.number().int() }),
});

export const CALC_PRICE_LIST_OPS = [
  calcPriceLists,
  calcPriceListRows,
  calcPriceListSelect,
  calcPriceListUseLine,
  calcPriceListEnsure,
  calcPriceListUpsertRow,
] as const;
