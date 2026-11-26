// Marchés, the run half (0130-0134, spec docs/superpowers/specs/2026-11-19-mp3-contracts-decomptes.md,
// slice MP3): contracts, their frozen price lines, service orders, avenants, receptions, contract
// guarantees, attachements, décomptes, holdbacks and the public payment clock. Reads are fixed SELECTs
// under row security (contracts.view on every contract table); each read first runs
// app.require_permission in a MATERIALIZED CTE so a role without the code gets forbidden_role, not an
// empty answer. EVERY amount comes from the database: the décompte figures from app.decompte_compute,
// the current amount from app.contract_current_amount, the deadline from app.contract_deadline, the
// clock and interest from app.public_payments, the holdbacks from app.holdbacks_list. Writes are one
// app.* call each (the *_once ones replay-safe on clientEventId).
import {
  amendmentsApprove,
  amendmentsList,
  amendmentsSave,
  attachementsAccept,
  attachementsFile,
  attachementsGet,
  attachementsList,
  attachementsSave,
  contractGuaranteesSave,
  contractLinesList,
  contractsCreate,
  contractsCreateFromTender,
  contractsDossier,
  contractsGet,
  contractsHoldbackRelease,
  contractsList,
  contractsRequestTermsCheck,
  contractsSetStatus,
  contractsUpdate,
  contractsUpdateTerms,
  contractTermSetsList,
  contractTermSetsSave,
  decomptesCreate,
  decomptesCreateInvoice,
  decomptesGet,
  decomptesList,
  decomptesPropose,
  decomptesRecordApproved,
  decomptesRequestCheck,
  decomptesSave,
  holdbacksList,
  paymentClocksSave,
  publicPaymentsList,
  receptionsList,
  receptionsSave,
  serviceOrdersDelete,
  serviceOrdersList,
  serviceOrdersSave,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, jsonOf, ok, pageOf, snakeKeys, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;
/** snake_case keys without the null values (the database refuses a null key where it means "absent"). */
const compact = (o: Record<string, unknown>): Record<string, unknown> =>
  snakeKeys(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null && v !== undefined)));

export const CONTRACTS_ENTRIES = [
  // ---- contracts --------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 / $10 open one group.
  registerOp(contractsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          base AS MATERIALIZED (
            SELECT k.id, k.number, k.object, k.nature, k.client_kind, k.customer_id, coalesce(cu.name, '') AS customer_name, k.tender_id,
                   k.project_id, k.status, k.approval_notified_on, k.execution_days, k.initial_ttc_centimes, k.created_at,
                   am.ttc_centimes AS current_ttc, dl.planned_end, coalesce(dl.days_late, 0) AS days_late
              FROM public.contracts k
              LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
              CROSS JOIN LATERAL app.contract_deadline(k.id) dl
              CROSS JOIN LATERAL app.contract_current_amount(k.id) am
             WHERE k.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)
               AND (NOT ($1::text[] && ARRAY['notifie', 'en_cours', 'ajourne', 'recu_provisoire', 'recu_definitif', 'solde', 'resilie'])
                    OR k.status = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['public', 'private']) OR k.client_kind = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'number' AND strpos(lower(k.number), lower($4::text)) > 0)
                    OR ($3::text = 'object' AND strpos(lower(k.object), lower($4::text)) > 0)
                    OR ($3::text = 'customer' AND strpos(lower(coalesce(cu.name, '')), lower($4::text)) > 0))
          ),
          late AS (SELECT b.* FROM base b WHERE NOT 'late' = ANY ($1::text[]) OR b.days_late > 0),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'status' THEN b.status WHEN 'client_kind' THEN b.client_kind
                                      WHEN 'customer' THEN b.customer_id::text WHEN 'nature' THEN b.nature END AS gkey,
                        CASE $2::text WHEN 'status' THEN b.status WHEN 'client_kind' THEN b.client_kind
                                      WHEN 'customer' THEN b.customer_name WHEN 'nature' THEN b.nature END AS glabel
              FROM late b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'notified' AND $6::text = 'asc' THEN b.approval_notified_on END ASC NULLS LAST,
                     CASE WHEN $5::text = 'notified' AND $6::text = 'desc' THEN b.approval_notified_on END DESC NULLS LAST,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'asc' THEN b.initial_ttc_centimes END ASC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'desc' THEN b.initial_ttc_centimes END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN lower(b.number) END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN lower(b.number) END DESC,
                     b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', coalesce(sum(f.initial_ttc_centimes), 0)::bigint)
                    FROM filtered f) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'object', r.object, 'nature', r.nature, 'clientKind', r.client_kind,
                           'customerId', r.customer_id, 'customerName', r.customer_name, 'tenderId', r.tender_id, 'projectId', r.project_id,
                           'status', r.status, 'approvalNotifiedOn', r.approval_notified_on, 'executionDays', r.execution_days,
                           'initialTtcCentimes', r.initial_ttc_centimes, 'currentTtcCentimes', r.current_ttc,
                           'invoicedTtcCentimes', app.contract_invoiced_ttc(r.id),
                           'plannedEndOn', r.planned_end, 'daysLate', r.days_late,
                           'decompteCount', (SELECT count(*)::int FROM public.decomptes x WHERE x.contract_id = r.id),
                           'termsCheckState', app.contract_check_state('contract_terms', r.id), 'createdAt', r.created_at)
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.glabel, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', x.amt)
                                  ORDER BY x.glabel NULLS LAST, x.gkey)
                    FROM (SELECT k.gkey, min(k.glabel) AS glabel, count(*)::int AS n, coalesce(sum(k.initial_ttc_centimes), 0)::bigint AS amt
                            FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups`,
    params: (i) => [
      i.filters,
      i.groupBy,
      i.search?.field ?? null,
      i.search?.text ?? null,
      i.sort.field,
      i.sort.dir,
      i.offset,
      i.limit,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: { permission: 'contracts.view' },
    map: pageOf,
  }),

  registerOp(contractsGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          k AS MATERIALIZED (
            SELECT k.*, coalesce(cu.name, '') AS customer_name
              FROM public.contracts k
              LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
             WHERE k.company_id = app.current_company_id() AND k.id = $1::uuid AND EXISTS (SELECT 1 FROM g)
          ),
          am AS MATERIALIZED (SELECT a.* FROM k CROSS JOIN LATERAL app.contract_current_amount(k.id) a),
          dl AS MATERIALIZED (SELECT d.* FROM k CROSS JOIN LATERAL app.contract_deadline(k.id) d)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT jsonb_build_object(
                    'id', k.id, 'number', k.number, 'object', k.object, 'nature', k.nature, 'clientKind', k.client_kind,
                    'direction', k.direction, 'customerId', k.customer_id, 'customerName', k.customer_name, 'tenderId', k.tender_id,
                    'lotIds', to_jsonb(k.lot_ids), 'projectId', k.project_id, 'driveFolderId', k.drive_folder_id, 'status', k.status,
                    'resiliationNote', k.resiliation_note, 'approvalNotifiedOn', k.approval_notified_on, 'executionDays', k.execution_days,
                    'terms', jsonb_build_object(
                      'termSet', k.term_set, 'cautionDefinitiveBp', k.caution_definitive_bp, 'cautionDefinitiveDays', k.caution_definitive_days,
                      'retenueBp', k.retenue_bp, 'retenueCapBp', k.retenue_cap_bp, 'retenueBasis', k.retenue_basis,
                      'retenueReplacedByCaution', k.retenue_replaced_by_caution, 'penaltyPerDayMillionths', k.penalty_per_day_millionths,
                      'penaltyCapBp', k.penalty_cap_bp, 'paymentDays', k.payment_days, 'guaranteeMonths', k.guarantee_months,
                      'revisable', k.revisable, 'revisionFormula', k.revision_formula, 'advanceTerms', k.advance_terms,
                      'revisionVatRateBp', k.revision_vat_rate_bp, 'paymentDecree', k.payment_decree),
                    'termsRev', k.terms_rev, 'termsCheckState', app.contract_check_state('contract_terms', k.id),
                    'termsCheckRedo', app.contract_check_state('contract_terms', k.id) = 'none'
                                      AND EXISTS (SELECT 1 FROM public.text_checks c
                                                   WHERE c.company_id = k.company_id AND c.subject_type = 'contract_terms' AND c.subject_id = k.id
                                                     AND c.subject_rev < k.terms_rev AND c.status = 'approved'))
                  || jsonb_build_object(
                    'amounts', jsonb_build_object(
                      'initialHtCentimes', k.initial_ht_centimes, 'initialVatCentimes', k.initial_vat_centimes,
                      'initialTtcCentimes', k.initial_ttc_centimes, 'currentTtcCentimes', (SELECT am.ttc_centimes FROM am),
                      'invoicedTtcCentimes', app.contract_invoiced_ttc(k.id)),
                    'deadline', (SELECT jsonb_build_object('startOn', dl.start_on, 'plannedEndOn', dl.planned_end, 'stoppedDays', dl.stopped_days,
                                                           'extensionDays', dl.extension_days, 'daysLate', coalesce(dl.days_late, 0)) FROM dl),
                    'decompteCount', (SELECT count(*)::int FROM public.decomptes x WHERE x.contract_id = k.id),
                    'invoiceCount', (SELECT count(*)::int FROM public.decomptes x WHERE x.contract_id = k.id AND x.status = 'facture'),
                    'guaranteeCount', (SELECT count(*)::int FROM public.guarantees x WHERE x.company_id = k.company_id AND x.contract_id = k.id),
                    'documentCount', (SELECT count(*)::int FROM public.drive_documents d
                                       WHERE d.company_id = k.company_id AND d.linked_type = 'public_contract' AND d.linked_id = k.id AND d.trashed_at IS NULL),
                    'rev', k.rev, 'canManage', app.has_permission('contracts.manage'),
                    'canPost', app.has_permission('contracts.post') AND app.has_permission('sales.manage'), 'createdAt', k.created_at)
                    FROM k) AS contract`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => col(rows, 'contract') as never,
  }),

  registerOp(contractsCreateFromTender, {
    sql: `SELECT app.contract_create_from_tender_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) =>
      [
        i.clientEventId,
        i.tenderId,
        JSON.stringify(compact({ number: i.number, approvalNotifiedOn: i.approvalNotifiedOn, executionDays: i.executionDays, termSet: i.termSet })),
      ],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  registerOp(contractsCreate, {
    sql: `SELECT app.contract_create_once($1, $2::jsonb)::text AS id`,
    params: (i) => {
      const { clientEventId, lines, ...fields } = i;
      return [clientEventId, JSON.stringify({ ...compact(fields), lines: lines.map((l) => compact(l)) })];
    },
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  registerOp(contractsUpdate, {
    sql: `SELECT app.contract_update($1, $2::jsonb)`,
    params: (i) => [i.contractId, jsonOf(i.fields)],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  registerOp(contractsUpdateTerms, {
    sql: `SELECT app.contract_update_terms($1, $2::jsonb)`,
    params: (i) => [i.contractId, jsonOf(i.terms)],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  registerOp(contractsRequestTermsCheck, {
    sql: `SELECT app.contract_request_terms_check($1)::text AS check_id`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  // recu_definitif -> solde, an open contract -> resilie (note); anything else -> 409 invalid_transition.
  registerOp(contractsSetStatus, {
    sql: `SELECT app.contract_set_status($1, $2, $3)`,
    params: (i) => [i.contractId, i.status, i.note],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),

  // ---- term sets --------------------------------------------------------------------------------
  // A set holds no revision formula / advance terms / revision VAT rate (contract-only terms): null.
  registerOp(contractTermSetsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', s.id, 'key', s.key, 'label', s.label, 'toCheck', s.to_check,
                           'terms', json_build_object(
                             'termSet', s.key, 'cautionDefinitiveBp', s.caution_definitive_bp, 'cautionDefinitiveDays', s.caution_definitive_days,
                             'retenueBp', s.retenue_bp, 'retenueCapBp', s.retenue_cap_bp, 'retenueBasis', s.retenue_basis,
                             'retenueReplacedByCaution', s.retenue_replaced_by_caution, 'penaltyPerDayMillionths', s.penalty_per_day_millionths,
                             'penaltyCapBp', s.penalty_cap_bp, 'paymentDays', s.payment_days, 'guaranteeMonths', s.guarantee_months,
                             'revisable', s.revisable, 'revisionFormula', NULL, 'advanceTerms', NULL, 'revisionVatRateBp', NULL,
                             'paymentDecree', s.payment_decree))
                           ORDER BY s.key)
                    FROM public.contract_term_sets s WHERE s.company_id = app.current_company_id()) AS list`,
    params: () => [],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  // The database function takes the set's key: read from the id (unknown id -> NULL -> not_found).
  registerOp(contractTermSetsSave, {
    sql: `SELECT app.contract_term_set_save(
                   (SELECT s.key FROM public.contract_term_sets s WHERE s.company_id = app.current_company_id() AND s.id = $1::uuid), $2::jsonb)::text AS id`,
    params: (i) => [i.termSetId, JSON.stringify({ ...snakeKeys(i.terms), ...(i.label !== undefined ? { label: i.label } : {}) })],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),

  // ---- price lines ------------------------------------------------------------------------------
  registerOp(contractLinesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          last AS MATERIALIZED (SELECT x.id FROM public.decomptes x
                                 WHERE x.company_id = app.current_company_id() AND x.contract_id = $1::uuid ORDER BY x.number DESC LIMIT 1)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', pl.id, 'kind', pl.kind, 'position', pl.position, 'lotId', pl.lot_id, 'priceNo', pl.price_no,
                           'designation', pl.designation, 'unit', pl.unit, 'quantity', pl.quantity, 'unitPriceCentimes', pl.unit_price_centimes,
                           'vatRateBp', pl.vat_rate_bp, 'htCentimes', pl.ht_centimes, 'qtyDoneCum', coalesce(l.qty_cum_ours, 0),
                           'donePercent', CASE WHEN pl.kind = 'prix' AND pl.quantity > 0 THEN round(coalesce(l.qty_cum_ours, 0) * 100 / pl.quantity, 2) END)
                           ORDER BY pl.position, pl.id)
                    FROM public.contract_price_lines pl
                    LEFT JOIN public.decompte_lines l ON l.decompte_id = (SELECT last.id FROM last) AND l.price_line_id = pl.id
                   WHERE pl.company_id = app.current_company_id() AND pl.contract_id = $1::uuid) AS list`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  // ---- service orders ---------------------------------------------------------------------------
  registerOp(serviceOrdersList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', s.id, 'contractId', s.contract_id, 'number', s.number, 'kind', s.kind, 'notifiedOn', s.notified_on,
                           'effectiveOn', s.effective_on, 'days', s.days, 'note', s.note, 'documentId', s.document_id)
                           ORDER BY s.number)
                    FROM public.service_orders s WHERE s.company_id = app.current_company_id() AND s.contract_id = $1::uuid) AS list`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(serviceOrdersSave, {
    sql: `SELECT app.service_order_save_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.contractId, i.serviceOrderId ?? null, jsonOf(i.fields)],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  registerOp(serviceOrdersDelete, {
    sql: `SELECT app.service_order_delete($1)`,
    params: (i) => [i.serviceOrderId],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),

  // ---- avenants ---------------------------------------------------------------------------------
  registerOp(amendmentsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', a.id, 'contractId', a.contract_id, 'number', a.number, 'reason', a.reason,
                           'amountChangeHtCentimes', a.amount_change_ht_centimes, 'amountChangeVatCentimes', a.amount_change_vat_centimes,
                           'amountChangeTtcCentimes', a.amount_change_ttc_centimes, 'daysChange', a.days_change, 'status', a.status,
                           'approvedOn', a.approved_on, 'documentId', a.document_id)
                           ORDER BY a.number)
                    FROM public.contract_amendments a WHERE a.company_id = app.current_company_id() AND a.contract_id = $1::uuid) AS list`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(amendmentsSave, {
    sql: `SELECT app.amendment_save_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.contractId, i.amendmentId ?? null, jsonOf(i.fields)],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  registerOp(amendmentsApprove, {
    sql: `SELECT app.amendment_approve($1, $2::date)`,
    params: (i) => [i.amendmentId, i.approvedOn],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),

  // ---- receptions -------------------------------------------------------------------------------
  registerOp(receptionsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'contractId', r.contract_id, 'kind', r.kind, 'receivedOn', r.reception_on,
                           'reservations', r.reservations, 'reservationsDeadline', r.reservations_deadline, 'liftedOn', r.lifted_on,
                           'documentId', r.document_id)
                           ORDER BY CASE r.kind WHEN 'provisoire' THEN 1 ELSE 2 END)
                    FROM public.contract_receptions r WHERE r.company_id = app.current_company_id() AND r.contract_id = $1::uuid) AS list`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  // app.reception_save keeps one reception per kind (a second save of the kind changes it), so the
  // save is replay-safe without a client event; receptionId is not needed by the database.
  registerOp(receptionsSave, {
    sql: `SELECT app.reception_save($1, $2, $3::jsonb)::text AS id`,
    params: (i) => {
      const { receivedOn, ...rest } = i.fields;
      return [i.contractId, i.kind, jsonOf({ ...rest, ...(receivedOn !== undefined ? { receptionOn: receivedOn } : {}) })];
    },
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),

  // ---- contract guarantees ----------------------------------------------------------------------
  // kind is a key of a NEW guarantee only (the database refuses it on a change).
  registerOp(contractGuaranteesSave, {
    sql: `SELECT app.contract_guarantee_save_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.contractId,
      i.guaranteeId ?? null,
      jsonOf(i.guaranteeId ? i.fields : { ...i.fields, kind: i.kind }),
    ],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),

  // ---- attachements -----------------------------------------------------------------------------
  registerOp(attachementsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', a.id, 'contractId', a.contract_id, 'number', a.number, 'periodFrom', a.period_from, 'periodTo', a.period_to,
                           'status', a.status, 'filedOn', a.filed_on, 'signedOn', a.signed_on, 'documentId', a.document_id,
                           'lineCount', (SELECT count(*)::int FROM public.attachement_lines l WHERE l.attachement_id = a.id AND l.qty_period > 0))
                           ORDER BY a.number)
                    FROM public.attachements a WHERE a.company_id = app.current_company_id() AND a.contract_id = $1::uuid) AS list`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(attachementsGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          a AS MATERIALIZED (SELECT x.* FROM public.attachements x
                              WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid AND EXISTS (SELECT 1 FROM g))
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', a.id, 'contractId', a.contract_id, 'number', a.number, 'periodFrom', a.period_from, 'periodTo', a.period_to,
                           'status', a.status, 'filedOn', a.filed_on, 'signedOn', a.signed_on, 'documentId', a.document_id,
                           'lineCount', (SELECT count(*)::int FROM public.attachement_lines l WHERE l.attachement_id = a.id AND l.qty_period > 0),
                           'canEdit', a.status = 'brouillon' AND app.has_permission('contracts.manage'),
                           'lines', coalesce((SELECT json_agg(json_build_object(
                                                'priceLineId', pl.id, 'priceNo', pl.price_no, 'designation', pl.designation, 'unit', pl.unit,
                                                'plannedQty', pl.quantity, 'qtyPeriod', coalesce(al.qty_period, 0),
                                                'qtyPreviousCum', (SELECT coalesce(sum(p.qty_period), 0) FROM public.attachement_lines p
                                                                     JOIN public.attachements pa ON pa.id = p.attachement_id
                                                                    WHERE pa.contract_id = a.contract_id AND pa.number < a.number AND p.price_line_id = pl.id))
                                                ORDER BY pl.position)
                                                FROM public.contract_price_lines pl
                                                LEFT JOIN public.attachement_lines al ON al.attachement_id = a.id AND al.price_line_id = pl.id
                                               WHERE pl.contract_id = a.contract_id AND pl.kind = 'prix'), '[]'::json))
                    FROM a) AS att`,
    params: (i) => [i.attachementId],
    guard: { permission: 'contracts.view' },
    map: (rows) => col(rows, 'att') as never,
  }),
  registerOp(attachementsSave, {
    sql: `SELECT app.attachement_save_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.contractId,
      i.attachementId ?? null,
      JSON.stringify({ ...snakeKeys(i.fields), ...(i.lines ? { lines: i.lines.map((l) => snakeKeys(l)) } : {}) }),
    ],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  registerOp(attachementsFile, {
    sql: `SELECT app.attachement_file($1, $2::date)`,
    params: (i) => [i.attachementId, i.filedOn],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  registerOp(attachementsAccept, {
    sql: `SELECT app.attachement_accept($1, $2::date)`,
    params: (i) => [i.attachementId, i.signedOn],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),

  // ---- décomptes --------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 / $10 open one group, $11 contractId. The nets come from app.decompte_compute
  // (ours), called for the page only.
  registerOp(decomptesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          base AS (
            SELECT d.id, d.contract_id, k.number AS contract_number, k.client_kind, d.number, d.kind, d.status, d.period_to,
                   d.buyer_net_cum_centimes, d.invoice_id, d.created_at
              FROM public.decomptes d
              JOIN public.contracts k ON k.id = d.contract_id
             WHERE d.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)
               AND ($11::uuid IS NULL OR d.contract_id = $11::uuid)
               AND (NOT ($1::text[] && ARRAY['brouillon', 'propose', 'approuve', 'facture']) OR d.status = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['public', 'private']) OR k.client_kind = ANY ($1::text[]))
               AND ($3::text IS NULL OR ($3::text = 'contract' AND strpos(lower(k.number), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'status' THEN b.status WHEN 'contract' THEN b.contract_id::text END AS gkey,
                        CASE $2::text WHEN 'status' THEN b.status WHEN 'contract' THEN b.contract_number END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'period' AND $6::text = 'asc' THEN b.period_to END ASC,
                     CASE WHEN $5::text = 'period' AND $6::text = 'desc' THEN b.period_to END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.number END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     b.contract_number, b.number, b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          fig AS MATERIALIZED (SELECT p.id, app.decompte_compute(p.id, 'ours') AS j FROM page p)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'contractId', r.contract_id, 'contractNumber', r.contract_number, 'clientKind', r.client_kind,
                           'number', r.number, 'kind', r.kind, 'status', r.status, 'periodTo', r.period_to,
                           'netCumCentimes', (f.j -> 'cum' ->> 'net')::bigint, 'netPeriodCentimes', (f.j -> 'period' ->> 'net')::bigint,
                           'buyerNetCumCentimes', r.buyer_net_cum_centimes, 'invoiceId', r.invoice_id,
                           'checkState', app.contract_check_state('decompte_approved', r.id))
                           ORDER BY r.rn)
                    FROM page r JOIN fig f ON f.id = r.id) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.glabel, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.glabel NULLS LAST, x.gkey)
                    FROM (SELECT k.gkey, min(k.glabel) AS glabel, count(*)::int AS n FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups`,
    params: (i) => [
      i.filters,
      i.groupBy,
      i.search?.field ?? null,
      i.search?.text ?? null,
      i.sort.field,
      i.sort.dir,
      i.offset,
      i.limit,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
      i.contractId,
    ],
    guard: { permission: 'contracts.view' },
    map: pageOf,
  }),

  // The whole comparison from app.decompte_compute, called once per side: 'ours' (cumulative and
  // period against the previous décompte's buyer figures) and 'buyer'. The buyer side is shown once
  // the buyer's net is recorded (record_approved). Keys renamed only; no figure is made here.
  registerOp(decomptesGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          d AS MATERIALIZED (
            SELECT x.*, k.number AS contract_number, k.client_kind, k.terms_complete
              FROM public.decomptes x
              JOIN (SELECT c.id, c.number, c.client_kind,
                           (c.caution_definitive_bp IS NOT NULL AND c.caution_definitive_days IS NOT NULL AND c.retenue_bp IS NOT NULL
                            AND c.retenue_cap_bp IS NOT NULL AND c.retenue_basis IS NOT NULL AND c.retenue_replaced_by_caution IS NOT NULL
                            AND c.penalty_per_day_millionths IS NOT NULL AND c.penalty_cap_bp IS NOT NULL AND c.payment_days IS NOT NULL
                            AND c.guarantee_months IS NOT NULL AND c.revisable IS NOT NULL
                            -- 0661 (BTP-012): the revision VAT only when the prices are revisable
                            AND (c.revision_vat_rate_bp IS NOT NULL OR c.revisable IS FALSE)
                            AND c.payment_decree IS NOT NULL AND c.penalty_cap_bp::bigint * 100 >= c.penalty_per_day_millionths) AS terms_complete
                      FROM public.contracts c) k ON k.id = x.contract_id
             WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid AND EXISTS (SELECT 1 FROM g)
          ),
          o AS MATERIALIZED (SELECT app.decompte_compute(d.id, 'ours') AS j FROM d),
          b AS MATERIALIZED (SELECT app.decompte_compute(d.id, 'buyer') AS j FROM d),
          hb AS MATERIALIZED (SELECT d.buyer_net_cum_centimes IS NOT NULL AS has FROM d),
          t AS MATERIALIZED (
            SELECT s.k, jsonb_build_object(
                     'worksHt', (s.j ->> 'works_ht')::bigint, 'revisionHt', (s.j ->> 'revision_ht')::bigint, 'ht', (s.j ->> 'ht')::bigint,
                     'vat', (s.j ->> 'vat')::bigint, 'ttc', (s.j ->> 'ttc')::bigint, 'retenue', (s.j ->> 'retenue')::bigint,
                     'penalty', (s.j ->> 'penalty')::bigint, 'advance', (s.j ->> 'avance')::bigint,
                     'withholding', (s.j ->> 'retenue_source')::bigint, 'other', (s.j ->> 'autre')::bigint, 'net', (s.j ->> 'net')::bigint) AS v
              FROM (SELECT 'oc' AS k, o.j -> 'cum' AS j FROM o
                    UNION ALL SELECT 'op', o.j -> 'period' FROM o
                    UNION ALL SELECT 'bc', b.j -> 'cum' FROM b
                    UNION ALL SELECT 'bp', b.j -> 'period' FROM b) s
          )
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT jsonb_build_object(
                    'id', d.id, 'contractId', d.contract_id, 'contractNumber', d.contract_number, 'clientKind', d.client_kind,
                    'number', d.number, 'kind', d.kind, 'status', d.status, 'attachementId', d.attachement_id, 'periodTo', d.period_to,
                    'penaltyDaysOurs', d.penalty_days_ours, 'buyerApprovedOn', d.approved_on, 'buyerNetCumCentimes', d.buyer_net_cum_centimes,
                    'buyerDocumentId', d.buyer_document_id, 'invoiceId', d.invoice_id, 'rev', d.rev,
                    'checkState', app.contract_check_state('decompte_approved', d.id),
                    'checkRedo', app.contract_check_state('decompte_approved', d.id) = 'none'
                                 AND EXISTS (SELECT 1 FROM public.text_checks c
                                              WHERE c.company_id = d.company_id AND c.subject_type = 'decompte_approved' AND c.subject_id = d.id
                                                AND c.subject_rev < d.rev AND c.status = 'approved'))
                  || jsonb_build_object(
                    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                         'priceLineId', e ->> 'price_line_id', 'priceNo', e -> 'price_no', 'designation', e -> 'designation',
                                         'unit', e -> 'unit', 'unitPriceCentimes', e -> 'unit_price_centimes', 'vatRateBp', e -> 'vat_rate_bp',
                                         'qtyCumOurs', e -> 'qty_cum_ours', 'qtyCumBuyer', e -> 'qty_cum_buyer', 'htOurs', e -> 'ht_ours',
                                         'htBuyer', CASE WHEN jsonb_typeof(e -> 'qty_cum_buyer') = 'null' THEN NULL ELSE e -> 'ht_buyer' END,
                                         'gap', e -> 'gap') ORDER BY ord)
                                         FROM o CROSS JOIN LATERAL jsonb_array_elements(o.j -> 'lines') WITH ORDINALITY AS z (e, ord)), '[]'::jsonb),
                    'adjustments', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                               'id', a.id, 'code', e ->> 'code', 'label', e ->> 'label', 'sign', (e ->> 'sign')::int,
                                               'basis', e ->> 'basis', 'amountCumOurs', (e ->> 'amount_cum_ours')::bigint,
                                               'amountCumBuyer', CASE WHEN (SELECT hb.has FROM hb) THEN (e ->> 'amount_cum_buyer')::bigint END,
                                               'gap', (SELECT hb.has FROM hb) AND (e ->> 'amount_cum_buyer')::bigint <> (e ->> 'amount_cum_ours')::bigint)
                                               ORDER BY ord)
                                               FROM o CROSS JOIN LATERAL jsonb_array_elements(o.j -> 'adjustments') WITH ORDINALITY AS z (e, ord)
                                               LEFT JOIN public.decompte_adjustments a ON a.decompte_id = d.id AND a.code = e ->> 'code'), '[]'::jsonb),
                    'ours', jsonb_build_object('cumulative', (SELECT t.v FROM t WHERE t.k = 'oc'), 'period', (SELECT t.v FROM t WHERE t.k = 'op')),
                    'buyer', CASE WHEN (SELECT hb.has FROM hb)
                                  THEN jsonb_build_object('cumulative', (SELECT t.v FROM t WHERE t.k = 'bc'), 'period', (SELECT t.v FROM t WHERE t.k = 'bp')) END,
                    'retenueCapReached', coalesce((SELECT (o.j -> 'cum' ->> 'retenue_capped')::boolean FROM o), false),
                    'penaltyCapReached', coalesce((SELECT (o.j -> 'cum' ->> 'penalty_capped')::boolean FROM o), false),
                    'buyerNetMatches', (SELECT o.j -> 'buyer_net_matches' FROM o),
                    'termsComplete', d.terms_complete,
                    'canEdit', d.status = 'brouillon' AND app.has_permission('contracts.manage'),
                    'canManage', app.has_permission('contracts.manage'),
                    'canPost', d.status = 'approuve' AND app.has_permission('contracts.post') AND app.has_permission('sales.manage'))
                    FROM d) AS decompte`,
    params: (i) => [i.decompteId],
    guard: { permission: 'contracts.view' },
    map: (rows) => col(rows, 'decompte') as never,
  }),

  registerOp(decomptesCreate, {
    sql: `SELECT app.decompte_create_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.contractId, JSON.stringify(compact({ kind: i.kind, attachementId: i.attachementId, periodTo: i.periodTo }))],
    guard: { permission: 'contracts.manage' },
    map: idOf,
  }),
  // Our side only: period_to, penalty_days_ours, our quantities and the manual adjustments. kind /
  // attachementId are not keys of app.decompte_save: passed on, the database refuses them (400
  // invalid_event); the rule codes likewise.
  registerOp(decomptesSave, {
    sql: `SELECT app.decompte_save($1, $2::jsonb)`,
    params: (i) =>
      [
        i.decompteId,
        JSON.stringify({
          ...snakeKeys(i.fields ?? {}),
          ...(i.lines ? { lines: i.lines.map((l) => snakeKeys(l)) } : {}),
          ...(i.adjustments
            ? { adjustments: i.adjustments.map((a) => ({ code: a.code, label: a.label, sign: a.sign, amount_cum_ours: a.amountCumOursCentimes })) }
            : {}),
        }),
      ],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  registerOp(decomptesPropose, {
    sql: `SELECT app.decompte_propose($1)`,
    params: (i) => [i.decompteId],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  // The buyer's quantities / amounts (null = ours / the rule) go to the database as typed; it computes
  // the buyer side and refuses a typed net that differs (totals_mismatch).
  registerOp(decomptesRecordApproved, {
    sql: `SELECT app.decompte_record_approved($1, $2::jsonb)`,
    params: (i) => [
      i.decompteId,
      JSON.stringify({
        ...compact({ approvedOn: i.approvedOn, buyerNetCumCentimes: i.buyerNetCumCentimes, buyerDocumentId: i.buyerDocumentId }),
        ...(i.lines ? { lines: i.lines.map((l) => ({ price_line_id: l.priceLineId, qty_cum_buyer: l.qtyCumBuyer })) } : {}),
        ...(i.adjustments ? { adjustments: i.adjustments.map((a) => ({ code: a.code, amount_cum_buyer: a.amountCumBuyerCentimes })) } : {}),
      }),
    ],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  registerOp(decomptesRequestCheck, {
    sql: `SELECT app.decompte_request_check($1)::text AS check_id`,
    params: (i) => [i.decompteId],
    guard: { permission: 'contracts.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  // contracts.post AND sales.manage in the database (the guard names the rarer code; every template
  // role with contracts.post holds sales.manage). stepUp in the contract: a fresh PIN.
  registerOp(decomptesCreateInvoice, {
    sql: `SELECT app.create_invoice_from_decompte_once($1, $2, $3::date)::text AS invoice_id`,
    params: (i) => [i.clientEventId, i.decompteId, i.invoiceDate],
    guard: { permission: 'contracts.post' },
    map: (rows) => ({ invoiceId: str(col(rows, 'invoice_id')) }),
  }),

  // ---- holdbacks ----------------------------------------------------------------------------------
  // Release of a retenue de garantie (0233, ledger Task 14): replay-safe, contracts.post, PIN.
  registerOp(contractsHoldbackRelease, {
    sql: `SELECT app.release_holdback_once($1, $2, $3::date)::text AS id`,
    params: (i) => [i.clientEventId, i.holdbackId, i.releasedOn],
    guard: { permission: 'contracts.post' },
    map: idOf,
  }),
  registerOp(holdbacksList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          h AS MATERIALIZED (
            SELECT x.*, ih.created_at
              FROM app.holdbacks_list($1::uuid) x
              JOIN public.invoice_holdbacks ih ON ih.id = x.id
             WHERE EXISTS (SELECT 1 FROM g)
               AND ($2::text = 'all' OR ($2::text = 'open' AND x.released_on IS NULL) OR ($2::text = 'released' AND x.released_on IS NOT NULL))
          ),
          page AS (SELECT h.* FROM h ORDER BY h.created_at DESC, h.id OFFSET $3::int LIMIT $4::int)
          SELECT (SELECT count(*)::int FROM h) AS total,
                 (SELECT coalesce(sum(h.amount_centimes) FILTER (WHERE h.released_on IS NULL), 0)::bigint FROM h) AS open_centimes,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'contractId', r.contract_id, 'contractNumber', r.contract_number, 'decompteId', r.decompte_id,
                           'decompteNumber', r.decompte_number, 'invoiceId', r.invoice_id, 'invoiceNumber', r.invoice_number, 'kind', r.kind,
                           'amountCentimes', r.amount_centimes, 'expectedReleaseOn', r.expected_release_on, 'releasedOn', r.released_on)
                           ORDER BY r.created_at DESC, r.id)
                    FROM page r) AS list`,
    params: (i) => [i.contractId, i.state, i.offset, i.limit],
    guard: { permission: 'contracts.view' },
    map: (rows) => ({ rows: arr(rows, 'list'), total: int(col(rows, 'total') ?? 0), openCentimes: int(col(rows, 'open_centimes') ?? 0) }),
  }),

  // ---- public payments ----------------------------------------------------------------------------
  // Rows of app.public_payments with a due date: under the decree, the décomptes with a clock; other
  // contracts (private, no decree), due = the invoice's due date, filed / service fait shown as the
  // invoice date, interest NULL. state: paid = paid_on known; late = unpaid past due; waiting = the rest.
  registerOp(publicPaymentsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok),
          p AS MATERIALIZED (
            SELECT x.*, k.client_kind, i.display_number AS invoice_number,
                   coalesce(x.filed_on, i.invoice_date) AS filed, coalesce(x.service_fait_on, i.invoice_date) AS service_fait,
                   coalesce(x.days_late, 0) AS late
              FROM app.public_payments() x
              JOIN public.contracts k ON k.id = x.contract_id
              LEFT JOIN public.invoices i ON i.id = x.invoice_id
             WHERE EXISTS (SELECT 1 FROM g) AND ($1::uuid IS NULL OR x.contract_id = $1::uuid)
               AND x.due_on IS NOT NULL AND coalesce(x.filed_on, i.invoice_date) IS NOT NULL AND x.base_centimes IS NOT NULL
          ),
          f AS MATERIALIZED (
            SELECT p.* FROM p
             WHERE $2::text = 'all' OR ($2::text = 'paid' AND p.paid_on IS NOT NULL)
                OR ($2::text = 'late' AND p.paid_on IS NULL AND p.late > 0) OR ($2::text = 'waiting' AND p.paid_on IS NULL AND p.late = 0)
          ),
          page AS (SELECT f.* FROM f ORDER BY f.paid_on IS NOT NULL, f.late DESC, f.contract_number, f.decompte_number OFFSET $3::int LIMIT $4::int)
          SELECT (SELECT count(*)::int FROM f) AS total,
                 (SELECT json_agg(json_build_object(
                           'decompteId', r.decompte_id, 'contractId', r.contract_id, 'contractNumber', r.contract_number,
                           'decompteNumber', r.decompte_number, 'invoiceId', r.invoice_id, 'invoiceNumber', r.invoice_number,
                           'baseCentimes', r.base_centimes, 'filedOn', r.filed, 'serviceFaitOn', r.service_fait, 'dueOn', r.due_on,
                           'paidOn', r.paid_on, 'daysLate', r.late, 'interestCentimes', r.interest_centimes,
                           'missingQuarters', to_json(coalesce(r.missing_quarters, '{}'::text[])), 'clientKind', r.client_kind)
                           ORDER BY r.paid_on IS NOT NULL, r.late DESC, r.contract_number, r.decompte_number)
                    FROM page r) AS list`,
    params: (i) => [i.contractId, i.state, i.offset, i.limit],
    guard: { permission: 'contracts.view' },
    map: (rows) => ({ rows: arr(rows, 'list'), total: int(col(rows, 'total') ?? 0) }),
  }),
  registerOp(paymentClocksSave, {
    sql: `SELECT app.payment_clock_save($1, $2::jsonb)`,
    params: (i) => [
      i.decompteId,
      JSON.stringify({ filed_on: i.filedOn, service_fait_on: i.serviceFaitOn, suspensions: i.suspensions.map((s) => snakeKeys(s)) }),
    ],
    guard: { permission: 'contracts.manage' },
    map: ok,
  }),
  // ---- Dossier du marché (0185): every figure from app.contract_dossier (costs only for costs.view) ----
  registerOp(contractsDossier, {
    sql: `SELECT app.contract_dossier($1) AS dossier`,
    params: (i) => [i.contractId],
    guard: { permission: 'contracts.view' },
    map: (rows) => col(rows, 'dossier') as never,
  }),
];
