// Calculateur de devis, phase 2c: supplier price lists (1419-1420). Every rule is in the database functions; the only thing
// prepared here is the row's identity (contract priceListRefKey), computed by the SAME function the importer target uses to
// match a file line with the rows already in the list. calc.price for every op (money), never on an AI channel (the wall).
import {
  calcPriceListEnsure,
  calcPriceListRows,
  calcPriceListSelect,
  calcPriceListUpsertRow,
  calcPriceListUseLine,
  calcPriceLists,
  priceListRefKey,
} from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import { ok } from '../rows.js';

const price = { permission: 'calc.price' } as const;
// the two writes of the importer: calc.price AND data.import (a price list is written only by an import job, never straight through the API)
const importer = { allOf: ['calc.price', 'data.import'] } as const;
const one = (col: string) => (rows: Record<string, unknown>[]) => rows[0]?.[col] as never;

export const CALC_PRICE_LIST_ENTRIES: readonly RegistryEntry[] = [
  registerOp(calcPriceLists, { sql: 'SELECT app.calc_price_lists($1) AS v', params: (i) => [i.estimateId], guard: price, map: one('v') }),
  registerOp(calcPriceListRows, {
    sql: 'SELECT app.calc_price_list_rows($1, $2, $3) AS v',
    params: (i) => [i.listId, i.search, i.limit],
    guard: price,
    map: one('v'),
  }),
  registerOp(calcPriceListSelect, { sql: 'SELECT app.calc_price_list_select($1, $2) AS done', params: (i) => [i.id, i.listId], guard: price, map: ok }),
  registerOp(calcPriceListUseLine, {
    sql: 'SELECT app.calc_price_list_use_line($1, $2, $3, $4) AS revision',
    params: (i) => [i.id, i.revision, i.lineId, i.rowId],
    guard: price,
    map: (rows) => ({ revision: Number(rows[0]?.revision) }),
  }),
  registerOp(calcPriceListEnsure, {
    sql: 'SELECT app.calc_price_list_ensure($1, $2::date, $3) AS v',
    params: (i) => [i.supplier, i.listDate, i.sourceFile],
    guard: importer,
    map: one('v'),
  }),
  registerOp(calcPriceListUpsertRow, {
    sql: 'SELECT app.calc_price_list_upsert_row($1, $2, $3, $4, $5, $6, $7, $8, $9::date) AS v',
    params: (i) => [i.listId, i.ref, priceListRefKey(i.ref, i.designation), i.designation, i.unit, i.unitCostCentimes, i.vatRateBp, i.supplier, i.priceDate],
    guard: importer,
    map: one('v'),
  }),
];
