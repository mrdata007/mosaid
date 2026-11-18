// Customers and the Checker (Plan 4b S1). Writes: app.create_customer / update_customer /
// decide_text_check (0024). Reads: one row whose first column calls app.require_permission, so a
// role without the code gets forbidden_role from the database (not an empty list); RLS still applies.
import { checksDecide, checksWaiting, customersCreate, customersList, customersUpdate } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, iso, ok, pageOf, snakeKeys, str } from '../rows.js';


export const PARTNERS_ENTRIES = [
  // $1 filters text[], $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir,
  // $7 offset, $8 limit (all enums of the contract, compared inside this one statement).
  registerOp(customersList, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          base AS (
            SELECT c.* FROM public.customers c
             WHERE c.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND c.active) OR ('archived' = ANY ($1::text[]) AND NOT c.active))
               AND (NOT ($1::text[] && ARRAY['companies', 'individuals'])
                    OR ('companies' = ANY ($1::text[]) AND c.is_company) OR ('individuals' = ANY ($1::text[]) AND NOT c.is_company))
               AND ($3::text IS NULL
                    OR ($3::text = 'name' AND strpos(lower(c.name), lower($4::text)) > 0)
                    OR ($3::text = 'city' AND strpos(lower(coalesce(c.city, '')), lower($4::text)) > 0)
                    OR ($3::text = 'ice' AND c.ice = $4::text))
               -- $9 / $10: open one group (city, a bound value, NULL = no city).
               AND (NOT $9::boolean OR ($2::text = 'city' AND c.city IS NOT DISTINCT FROM $10::text))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(b.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(b.name) END DESC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'asc' THEN lower(b.city) END ASC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'desc' THEN lower(b.city) END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     lower(b.name), b.id) AS rn
              FROM base b
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'name', r.name, 'photoPath', r.photo_path, 'legalName', r.legal_name, 'ice', r.ice,
                           'taxId', r.tax_id, 'address', r.address, 'city', r.city, 'phone', r.phone, 'isCompany', r.is_company,
                           'paymentTermsDays', r.payment_terms_days, 'active', r.active) ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.key, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.key)
                    FROM (SELECT b.city AS key, count(*)::int AS n FROM base b WHERE $2::text = 'city' GROUP BY 1) x) AS groups
            FROM g`,
    params: (i) => [
      i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
      i.groupKey !== null, i.groupKey?.value ?? null,
    ],
    guard: { permission: 'partners.view' },
    map: pageOf,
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
