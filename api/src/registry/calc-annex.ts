// Calculateur de devis phase 2b (1417): the one calculator read behind the customer-safe annex PDF. See migration 1417.
import { calcAnnexMap } from '@erp/contract';
import { registerOp, type RegistryEntry } from '../op-registry.js';

export const CALC_ANNEX_ENTRIES: readonly RegistryEntry[] = [
  registerOp(calcAnnexMap, {
    sql: 'SELECT app.calc_annex_map($1) AS v',
    params: (i) => [i.id],
    guard: { permission: 'sales.view' },
    map: (rows) => rows[0]?.v as never,
  }),
];
