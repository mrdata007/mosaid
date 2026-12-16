import { moneyInstrumentExposure } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const INSTRUMENT_EXPOSURE_ENTRIES = [
  registerOp(moneyInstrumentExposure, {
    sql: 'SELECT app.money_instrument_exposure($1::text, $2::integer) AS v',
    params: i => [i.bucket ?? null, i.page ?? 1],
    guard: { allOf: ['cash.view', 'payments.view', 'supplier_payments.view', 'sales.view'] },
    map: rows => rows[0]?.v as never,
  }),
];
