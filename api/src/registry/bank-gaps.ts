import { moneyBankGaps } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const bankGapsEntry = registerOp(moneyBankGaps, {
  sql: 'SELECT app.money_bank_gaps($1::text,$2::integer,$3::text) AS report',
  params: i => [i.bucket ?? null, i.page ?? 1, i.revision ?? null],
  guard: { allOf: ['bank.view', 'ledger.view', 'cash.view', 'payments.view', 'supplier_payments.view'] },
  map: rows => rows[0]?.report as never,
});
