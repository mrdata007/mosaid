// T1 "Fournisseurs" -> suppliers.create (partners.edit). The rules: ./partners.ts.
import { SUPPLIERS_IMPORT_META } from '@erp/contract';
import { partnerTarget } from './partners.js';

export const suppliersTarget = partnerTarget({
  meta: SUPPLIERS_IMPORT_META,
  entity: 'supplier',
  indexKind: 'suppliers',
  createOp: 'suppliers.create',
});
