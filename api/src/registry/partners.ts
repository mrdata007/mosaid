// Customers and the Checker (Plan 4b S1). Writes: app.create_customer / update_customer /
// decide_text_check (0024). Reads: one row whose first column calls app.require_permission, so a
// role without the code gets forbidden_role from the database (not an empty list); RLS still applies.
import { checksDecide, checksWaiting, customersCreate, customersList, customersUpdate } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, iso, ok, snakeKeys, str } from '../rows.js';

/** The JSON array column `list` of a one-row read (json_agg gives null for no rows). */
const listOf = (rows: Record<string, unknown>[]): unknown[] => (Array.isArray(rows[0]?.list) ? (rows[0]!.list as unknown[]) : []);

export const PARTNERS_ENTRIES = [
  registerOp(customersList, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', c.id, 'name', c.name, 'photoPath', c.photo_path, 'legalName', c.legal_name, 'ice', c.ice,
                           'taxId', c.tax_id, 'address', c.address, 'city', c.city, 'phone', c.phone, 'isCompany', c.is_company,
                           'paymentTermsDays', c.payment_terms_days, 'active', c.active,
                           'checkStatus', app.text_check_status('customer', c.id))
                         ORDER BY lower(c.name), c.id)
                    FROM public.customers c
                   WHERE c.company_id = app.current_company_id()) AS list
            FROM g`,
    params: () => [],
    guard: { permission: 'partners.view' },
    map: (rows) => listOf(rows) as never,
  }),
  registerOp(customersCreate, {
    sql: `SELECT app.create_customer($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.name, i.photoPath, JSON.stringify(snakeKeys(i.legal))],
    guard: { permission: 'partners.edit' },
    map: idOf,
  }),
  registerOp(customersUpdate, {
    sql: `SELECT app.update_customer($1, $2::jsonb) AS done`,
    params: (i) => [i.customerId, JSON.stringify(snakeKeys(i.fields))],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
  registerOp(checksWaiting, {
    sql: `SELECT id::text AS id, subject_type, subject_id::text AS subject_id, requested_at FROM app.waiting_checks()`,
    params: () => [],
    guard: { permission: 'text.check' },
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        subjectType: str(r.subject_type) as 'customer',
        subjectId: str(r.subject_id),
        requestedAt: iso(r.requested_at),
      })),
  }),
  registerOp(checksDecide, {
    sql: `SELECT app.decide_text_check($1, $2, $3) AS done`,
    params: (i) => [i.checkId, i.approve, i.note],
    guard: { permission: 'text.check' },
    map: ok,
  }),
];
