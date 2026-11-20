// T1 "Clients" -> customers.create (partners.edit). The rules: ./partners.ts.
import { CUSTOMERS_IMPORT_META } from '@erp/contract';
import { partnerTarget } from './partners.js';

export const customersTarget = partnerTarget({
  meta: CUSTOMERS_IMPORT_META,
  entity: 'customer',
  listOp: 'customers.list',
  createOp: 'customers.create',
});
