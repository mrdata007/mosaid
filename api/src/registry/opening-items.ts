// Opening unpaid invoices (T4, REVIEW STOP: money): one app.*_once call each (0199: permission, event
// lock, replay, then the 0042 function). stepUp is enforced by the executor from the contract. Not
// shop ops, not connector tools.
import { customerOpenItemsAdd, supplierOpenItemsAdd } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

export const OPENING_ITEMS_ENTRIES = [
  registerOp(customerOpenItemsAdd, {
    sql: `SELECT app.add_customer_open_item_once($1, $2, $3, $4, $5::date, $6::date)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, i.reference, i.amountCentimes, i.date, i.dueDate],
    guard: { permission: 'sales.post' },
    map: idOf,
  }),
  registerOp(supplierOpenItemsAdd, {
    sql: `SELECT app.add_supplier_open_item_once($1, $2, $3, $4, $5, $6::date, $7::date)::text AS id`,
    params: (i) => [i.clientEventId, i.supplierId, i.reference, i.supplierRef, i.amountCentimes, i.date, i.dueDate],
    guard: { permission: 'purchases.post' },
    map: idOf,
  }),
];
