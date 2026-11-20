// Automatic e-mails (design 2026-11-20). Writes: one app.* call each; reads: one app.* read function.
import { customersGetMail, customersSetMail } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { ok } from '../rows.js';

export const MAIL_ENTRIES = [
  registerOp(customersSetMail, {
    sql: `SELECT app.set_customer_mail($1, $2, $3, $4) AS done`,
    params: (i) => [i.customerId, i.email, i.language, i.optedOut],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
  registerOp(customersGetMail, {
    sql: `SELECT app.customer_mail($1) AS v`,
    params: (i) => [i.customerId],
    guard: { permission: 'partners.view' },
    map: (rows) => rows[0]?.v as { email: string | null; language: 'fr' | 'ar'; optedOut: boolean },
  }),
];
