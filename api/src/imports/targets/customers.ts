// T1 "Clients" -> customers.create, then customers.set_mail for its e-mail (partners.edit). The rules: ./partners.ts.
import { CUSTOMERS_IMPORT_META } from '@erp/contract';
import { partnerTarget } from './partners.js';

export const customersTarget = partnerTarget({
  meta: CUSTOMERS_IMPORT_META,
  entity: 'customer',
  indexKind: 'customers',
  createOp: 'customers.create',
  mailOp: 'customers.set_mail',
});
