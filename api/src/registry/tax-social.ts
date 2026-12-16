import { moneyTaxSocial } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const taxSocialEntry = registerOp(moneyTaxSocial, {
  sql: 'SELECT app.money_tax_social() AS report',
  params: () => [],
  guard: { allOf: ['payments.view', 'cash.view', 'supplier_payments.view', 'vat.view'] },
  map: rows => rows[0]?.report as never,
});
