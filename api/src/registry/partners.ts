// Customers and the Checker (Plan 4b S1). Writes: app.create_customer / update_customer /
// decide_text_check (0024). Reads: one row whose first column calls app.require_permission, so a
// role without the code gets forbidden_role from the database (not an empty list); RLS still applies.
// customers.list / customers.get rows (verdict V4 §1-§2): activityState = ONE
// app.record_activity_states('customer', ids) call per page (0057); salesCount / invoiceCount = one
// grouped count per table for the page's ids (never one per row), NULL without sales.view (checked
// once with app.has_permission; the rows are under the sales.view RLS policy anyway).
import {
  checksDecide,
  checksDecideCompanyLegal,
  checksGet,
  checksWaiting,
  customersCreate,
  customersGet,
  customersList,
  customersRequestCheck,
  customersUpdate,
  PHOTO_PLACEHOLDER_WEB,
  suppliersCreate,
  suppliersGet,
  suppliersUpdate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, iso, ok, pageOf, snakeKeys, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;


export const PARTNERS_ENTRIES = [
  // $1 filters text[], $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir,
  // $7 offset, $8 limit (all enums of the contract, compared inside this one statement).
  registerOp(customersList, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          -- 0721: the typed text folded, cut in words and reduced to its phone digits ONCE per call
          sq AS MATERIALIZED (SELECT app.search_fold($4::text) AS t, app.search_patterns($4::text) AS p, app.phone_digits($4::text) AS d),
          base AS (
            SELECT c.* FROM public.customers c
             WHERE c.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND c.active) OR ('archived' = ANY ($1::text[]) AND NOT c.active))
               AND (NOT ($1::text[] && ARRAY['companies', 'individuals'])
                    OR ('companies' = ANY ($1::text[]) AND c.is_company) OR ('individuals' = ANY ($1::text[]) AND NOT c.is_company))
               -- 0721 GA-05 / GA-06: accents and case ignored, 'all' = name, legal name, city, ICE or phone
               AND ($3::text IS NULL
                    OR ($3::text = 'all' AND (c.search_text LIKE ALL ((SELECT sq.p FROM sq)::text[])
                         OR (length((SELECT sq.d FROM sq)) >= 6 AND strpos(c.phone_key, (SELECT sq.d FROM sq)) > 0)))
                    -- $11: the whole name (exactName, as suppliers.list and the keyed create 1603), else "contains"
                    OR ($3::text = 'name' AND CASE WHEN $11::boolean THEN
                         app.search_fold(normalize(btrim(c.name), NFC)) = app.search_fold(normalize(btrim($4::text), NFC))
                         ELSE strpos(app.search_fold(normalize(c.name, NFC)), app.search_fold(normalize($4::text, NFC))) > 0 END)
                    OR ($3::text = 'phone' AND (SELECT sq.d FROM sq) <> '' AND strpos(c.phone_key, (SELECT sq.d FROM sq)) > 0)
                    OR ($3::text = 'city' AND strpos(app.search_fold(c.city), (SELECT sq.t FROM sq)) > 0)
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
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          -- The clock of the page: ONE call for all its ids (0057, partners.view checked inside, once).
          st AS MATERIALIZED (
            SELECT s.record_id, s.activity_state
              FROM app.record_activity_states('customer', (SELECT coalesce(array_agg(p.id), '{}'::uuid[]) FROM page p)) s
          ),
          sv AS MATERIALIZED (SELECT app.has_permission('sales.view') AS ok),
          -- Counters: one grouped count per table for the page's ids, only with sales.view.
          so AS MATERIALIZED (
            SELECT o.customer_id, count(*)::int AS n FROM public.sales_orders o
             WHERE (SELECT ok FROM sv) AND o.company_id = app.current_company_id() AND o.status <> 'cancelled'
               AND o.customer_id IN (SELECT p.id FROM page p)
             GROUP BY o.customer_id
          ),
          inv AS MATERIALIZED (
            SELECT i.customer_id, count(*)::int AS n FROM public.invoices i
             WHERE (SELECT ok FROM sv) AND i.company_id = app.current_company_id() AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
               AND i.customer_id IN (SELECT p.id FROM page p)
             GROUP BY i.customer_id
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'name', r.name, 'photoPath', r.photo_path, 'legalName', r.legal_name, 'ice', r.ice,
                           'taxId', r.tax_id, 'tradeRegister', r.trade_register,
                           'tradeRegisterCity', r.trade_register_city, 'professionalTax', r.professional_tax, 'address', r.address, 'city', r.city, 'phone', r.phone, 'isCompany', r.is_company,
                           'paymentTermsDays', r.payment_terms_days, 'active', r.active,
                           'activityState', coalesce(st.activity_state, 'none'),
                           'salesCount', CASE WHEN (SELECT ok FROM sv) THEN coalesce(so.n, 0) END,
                           'invoiceCount', CASE WHEN (SELECT ok FROM sv) THEN coalesce(inv.n, 0) END) ORDER BY r.rn)
                    FROM page r LEFT JOIN st ON st.record_id = r.id
                    LEFT JOIN so ON so.customer_id = r.id LEFT JOIN inv ON inv.customer_id = r.id) AS list,
                 (SELECT json_agg(json_build_object('key', x.key, 'label', x.key, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.key)
                    FROM (SELECT b.city AS key, count(*)::int AS n FROM base b WHERE $2::text = 'city' GROUP BY 1) x) AS groups
            FROM g`,
    params: (i) => [
      i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit,
      i.groupKey !== null, i.groupKey?.value ?? null, i.exactName === true,
    ],
    guard: { permission: 'partners.view' },
    map: pageOf,
  }),
  // One customer: the list row's fields (same counters / clock rule) + app.text_check_status (current revision).
  registerOp(customersGet, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          c AS MATERIALIZED (
            SELECT c.* FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = $1
          ),
          st AS MATERIALIZED (
            SELECT s.activity_state FROM app.record_activity_states('customer', (SELECT coalesce(array_agg(c.id), '{}'::uuid[]) FROM c)) s
          ),
          sv AS MATERIALIZED (SELECT app.has_permission('sales.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', c.id, 'name', c.name, 'photoPath', c.photo_path, 'legalName', c.legal_name, 'ice', c.ice,
                           'taxId', c.tax_id, 'tradeRegister', c.trade_register,
                           'tradeRegisterCity', c.trade_register_city, 'professionalTax', c.professional_tax, 'address', c.address, 'city', c.city, 'phone', c.phone, 'isCompany', c.is_company,
                           'paymentTermsDays', c.payment_terms_days, 'active', c.active,
                           'activityState', coalesce((SELECT st.activity_state FROM st), 'none'),
                           'salesCount', CASE WHEN (SELECT ok FROM sv) THEN (
                             SELECT count(*)::int FROM public.sales_orders o
                              WHERE o.company_id = c.company_id AND o.customer_id = c.id AND o.status <> 'cancelled') END,
                           'invoiceCount', CASE WHEN (SELECT ok FROM sv) THEN (
                             SELECT count(*)::int FROM public.invoices i
                              WHERE i.company_id = c.company_id AND i.customer_id = c.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted') END,
                           -- 0024 definer (partners.view): text_checks itself is readable with text.check only.
                           'checkStatus', app.text_check_status('customer', c.id),
                           -- 0166 (GW3): rep, zone, visit note
                           'salespersonUserId', c.salesperson_user_id,
                           'salespersonName', (SELECT u.display_name FROM public.users u WHERE u.id = c.salesperson_user_id),
                           'zoneId', c.zone_id,
                           'zoneName', (SELECT z.name FROM public.delivery_zones z WHERE z.company_id = c.company_id AND z.id = c.zone_id),
                           'visitNote', c.visit_note)::jsonb
                         || CASE WHEN $2::boolean THEN jsonb_build_object('fiscal', jsonb_build_object('kind', c.cgi_kind,
                              'publicProcurement', c.cgi_public_procurement, 'turnoverCentimes', c.cgi_turnover_centimes)) ELSE '{}'::jsonb END
                    FROM c) AS customer
            FROM g`,
    params: (i) => [i.customerId, i.withFiscal === true],
    guard: { permission: 'partners.view' },
    map: (rows) => col(rows, 'customer') as never,
  }),
  // No photoPath: the shared placeholder (the column stays NOT NULL; verdict V4 §6).
  registerOp(customersCreate, {
    sql: `SELECT app.create_customer_once($1::uuid, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId ?? null, i.name, i.photoPath ?? PHOTO_PLACEHOLDER_WEB, JSON.stringify(snakeKeys(i.legal))],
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
    // 0075: who asked, and for a bill without a file the snapshot the Checker approves (text_checks
    // is readable with text.check, which waiting_checks has just required).
    sql: `SELECT w.id::text AS id, w.subject_type, w.subject_id::text AS subject_id, w.requested_at,
                 c.requested_by::text AS requested_by, u.display_name AS requested_by_name,
                 $1::boolean AS names_requested, coalesce(cust.name, supp.name) AS partner_name,
                 -- BTP-010: the "Objet" of the other subjects, from what the Checker approves (the snapshot) and,
                 -- for a caution / décompte / invoice, the record's reference read with the caller's own rights
                 nullif(left(CASE w.subject_type
                   WHEN 'worker_identity' THEN c.snapshot ->> 'display_name'
                   WHEN 'tender_bid' THEN concat_ws(' — ', c.snapshot ->> 'reference', c.snapshot ->> 'object')
                   WHEN 'guarantee' THEN concat_ws(' — ', coalesce(gt.reference, gk.number), c.snapshot ->> 'bank')
                   WHEN 'company_qualification' THEN concat_ws(' — ', c.snapshot ->> 'qualification_label', c.snapshot ->> 'certificate_no')
                   WHEN 'contract_terms' THEN concat_ws(' — ', c.snapshot ->> 'number', c.snapshot ->> 'object')
                   WHEN 'decompte_approved' THEN dk.number || ' — n° ' || (c.snapshot ->> 'number')
                   WHEN 'invoice' THEN ic.name
                 END, 160), '') AS subject_label,
                 CASE WHEN w.subject_type = 'supplier_invoice' THEN json_build_object(
                   'supplierName', c.snapshot ->> 'supplier_name', 'supplierRef', c.snapshot ->> 'supplier_ref',
                   'invoiceDate', c.snapshot ->> 'invoice_date', 'totalCentimes', (c.snapshot ->> 'total_centimes')::bigint,
                   'vatCentimes', (c.snapshot ->> 'vat_centimes')::bigint, 'fileAttached', coalesce((c.snapshot ->> 'file_attached')::boolean, false),
                   'lines', coalesce((SELECT json_agg(json_build_object(
                                        'description', l ->> 'description', 'qty', l ->> 'qty',
                                        'unitPriceCentimes', (l ->> 'unit_price_centimes')::bigint, 'vatCentimes', (l ->> 'vat_centimes')::bigint,
                                        'vatRateBp', (l ->> 'vat_rate_bp')::int, 'lineTotalCentimes', (l ->> 'line_total_centimes')::bigint)
                                      ORDER BY n)
                                        FROM jsonb_array_elements(c.snapshot -> 'lines') WITH ORDINALITY AS e (l, n)), '[]'::json))::jsonb
                   || CASE WHEN c.snapshot ->> 'kind' = 'credit_note' AND c.snapshot ->> 'credit_note_reason' IS NOT NULL
                           THEN jsonb_build_object('creditNoteReason', c.snapshot ->> 'credit_note_reason')
                           ELSE '{}'::jsonb END END AS bill
            FROM app.waiting_checks() w
            JOIN public.text_checks c ON c.id = w.id
            LEFT JOIN public.customers cust ON $1::boolean AND w.subject_type = 'customer'
              AND cust.company_id = c.company_id AND cust.id = w.subject_id
            LEFT JOIN public.suppliers supp ON $1::boolean AND w.subject_type = 'supplier'
              AND supp.company_id = c.company_id AND supp.id = w.subject_id
            LEFT JOIN public.users u ON u.id = c.requested_by
            LEFT JOIN public.guarantees gg ON w.subject_type = 'guarantee' AND gg.company_id = c.company_id AND gg.id = w.subject_id
            LEFT JOIN public.tenders gt ON gt.company_id = gg.company_id AND gt.id = gg.tender_id
            LEFT JOIN public.contracts gk ON gk.company_id = gg.company_id AND gk.id = gg.contract_id
            LEFT JOIN public.decomptes dd ON w.subject_type = 'decompte_approved' AND dd.company_id = c.company_id AND dd.id = w.subject_id
            LEFT JOIN public.contracts dk ON dk.company_id = dd.company_id AND dk.id = dd.contract_id
            LEFT JOIN public.customers ic ON w.subject_type = 'invoice' AND ic.company_id = c.company_id
              AND ic.id::text = c.snapshot ->> 'customer_id'
           -- 0175: the construction pack's subjects (contract CONSTRUCTION_PACK_CHECK_SUBJECTS) only while it is on
           WHERE app.construction_pack_on()
              OR w.subject_type NOT IN ('tender_bid', 'guarantee', 'company_qualification', 'contract_terms', 'decompte_approved')
           ORDER BY w.requested_at, w.id`,
    params: (i) => [i.includePartnerName === true],
    guard: { permission: 'text.check' },
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        subjectType: str(r.subject_type) as 'customer',
        subjectId: str(r.subject_id),
        requestedAt: iso(r.requested_at),
        requestedBy: str(r.requested_by),
        requestedByName: r.requested_by_name === null || r.requested_by_name === undefined ? null : str(r.requested_by_name),
        ...(r.names_requested ? { partnerName: r.partner_name == null ? null : str(r.partner_name) } : {}),
        subjectLabel: r.subject_label == null ? null : str(r.subject_label),
        bill: (r.bill ?? null) as never,
      })),
  }),
  registerOp(checksDecide, {
    // 0076: refuses a self-approval of a bill by anybody but the owner (forbidden_role).
    // 0103: with expectedRev, refused 'stale' when the subject moved on (app.decide_text_check_at).
    sql: `SELECT app.decide_text_check_at($1, $2, $3, $4) AS done`,
    params: (i) => [i.checkId, i.approve, i.note, i.expectedRev ?? null],
    guard: { permission: 'text.check' },
    map: ok,
  }),
  registerOp(checksDecideCompanyLegal, {
    // 0774: step-up PIN required for approving company_legal (switches on official invoicing).
    sql: `SELECT app.decide_company_legal_check($1, $2, $3, $4) AS done`,
    params: (i) => [i.checkId, i.approve, i.note, i.expectedRev ?? null],
    guard: { permission: 'text.check' },
    map: ok,
  }),
  registerOp(customersRequestCheck, {
    // 0773: opens or returns the current legal_rev check for a customer.
    sql: `SELECT app.request_customer_check($1)::text AS check_id`,
    params: (i) => [i.customerId],
    guard: { anyOf: ['sales.manage', 'partners.edit'] },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  // 0076 app.text_check_get (text.check): the check, and for a bill the bill as it is now.
  // FW2 (MOS-UX-012): each bill line also carries its HT (its TTC total minus its VAT, both as stored), computed here so
  // the Checker's screen never does money arithmetic. Any other subject (no bill lines) is returned as it is.
  registerOp(checksGet, {
    sql: `SELECT CASE WHEN jsonb_typeof(x.c -> 'bill' -> 'lines') = 'array'
                      THEN jsonb_set(x.c, '{bill,lines}', (
                             SELECT coalesce(jsonb_agg(l || jsonb_build_object('htCentimes',
                                      (l ->> 'lineTotalCentimes')::bigint - (l ->> 'vatCentimes')::bigint) ORDER BY n), '[]'::jsonb)
                               FROM jsonb_array_elements(x.c -> 'bill' -> 'lines') WITH ORDINALITY AS e (l, n)))
                      ELSE x.c END AS c
            FROM (SELECT app.text_check_get($1) AS c) x`,
    params: (i) => [i.checkId],
    guard: { permission: 'text.check' },
    map: (rows) => col(rows, 'c') as never,
  }),

  // Suppliers: the customer ops' twins (0024 app.create_supplier / update_supplier, the same
  // _partner_* code). Counters only with purchases.view (checked once).
  registerOp(suppliersGet, {
    sql: `WITH g AS (SELECT app.require_permission('partners.view') AS ok),
          s AS MATERIALIZED (
            SELECT s.* FROM public.suppliers s WHERE s.company_id = app.current_company_id() AND s.id = $1
          ),
          st AS MATERIALIZED (
            SELECT x.activity_state FROM app.record_activity_states('supplier', (SELECT coalesce(array_agg(s.id), '{}'::uuid[]) FROM s)) x
          ),
          pv AS MATERIALIZED (SELECT app.has_permission('purchases.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', s.id, 'name', s.name, 'photoPath', s.photo_path, 'legalName', s.legal_name, 'ice', s.ice,
                           'taxId', s.tax_id, 'tradeRegister', s.trade_register,
                           'tradeRegisterCity', s.trade_register_city, 'professionalTax', s.professional_tax, 'address', s.address, 'city', s.city, 'phone', s.phone, 'isCompany', s.is_company,
                           'paymentTermsDays', s.payment_terms_days, 'active', s.active,
                           'taxCertificateDate', to_char(s.tax_certificate_date, 'YYYY-MM-DD'),
                           'taxCertificateWasRecorded', s.tax_certificate_date IS NOT NULL OR app.supplier_arf_was_recorded(s.id),
                           'taxCertificateExpiresOn', to_char(cert.expires_on, 'YYYY-MM-DD'),
                           'taxCertificateStatus', cert.status,
                           'activityState', coalesce((SELECT st.activity_state FROM st), 'none'),
                           'checkStatus', app.text_check_status('supplier', s.id),
                           'purchaseOrderCount', CASE WHEN (SELECT ok FROM pv) THEN (
                             SELECT count(*)::int FROM public.purchase_orders o
                              WHERE o.company_id = s.company_id AND o.supplier_id = s.id AND o.status <> 'cancelled') END,
                           'billCount', CASE WHEN (SELECT ok FROM pv) THEN (
                             SELECT count(*)::int FROM public.supplier_invoices b
                              WHERE b.company_id = s.company_id AND b.supplier_id = s.id AND b.kind = 'invoice' AND b.status = 'confirmed') END)::jsonb
                         || CASE WHEN $2::boolean THEN jsonb_build_object('vatWithholding', app.supplier_withholding(s.id, d.today)) ELSE '{}'::jsonb END
                    FROM s
                    CROSS JOIN LATERAL (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS today) d
                    -- An older certificate that is still valid outlives an early renewal (1613).
                    CROSS JOIN LATERAL app.supplier_tax_certificate(
                      app.supplier_certificate_in_force(s.id, d.today), d.today
                    ) cert) AS supplier
            FROM g`,
    params: (i) => [i.supplierId, i.withFiscal === true],
    guard: { permission: 'partners.view' },
    map: (rows) => col(rows, 'supplier') as never,
  }),
  registerOp(suppliersCreate, {
    sql: `SELECT app.create_supplier_once($1::uuid, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId ?? null, i.name, i.photoPath ?? PHOTO_PLACEHOLDER_WEB, JSON.stringify(snakeKeys(i.legal))],
    guard: { permission: 'partners.edit' },
    map: idOf,
  }),
  registerOp(suppliersUpdate, {
    sql: `SELECT app.update_supplier($1, $2::jsonb) AS done`,
    params: (i) => [i.supplierId, JSON.stringify(snakeKeys(i.fields))],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
];
