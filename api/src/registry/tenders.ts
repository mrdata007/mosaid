// Marchés publics, the win half (0068, plan 2026-11-18-plan-new-apps.md §6 slice MP1). Reads are fixed
// SELECTs under row security (tenders.view on every tender table); each read first runs
// app.require_permission in a MATERIALIZED CTE so a role without the code gets forbidden_role, not an
// empty answer. Paper states, rings, totals, chips and check states come from app.* definer functions
// (the Drive rules and costs.view are applied there); the line cost comes from app.tender_line_costs
// (no row without costs.view). Deadlines are printed in Casablanca wall-clock by app.casablanca_local.
// Writes are one app.* call each.
import {
  companyBidPriceHelpStatus,
  companyQualificationsDelete,
  companyQualificationsList,
  companyQualificationsRequestCheck,
  companyQualificationsSave,
  companySetBidPriceHelp,
  guaranteesGet,
  guaranteesList,
  guaranteesMarkCalled,
  guaranteesMarkReleased,
  guaranteesRequestCheck,
  guaranteesRequestRelease,
  guaranteesSave,
  publicBuyersList,
  publicBuyersSet,
  tenderHistoryAddPublic,
  tenderLinesDelete,
  tenderLinesImport,
  tenderLinesList,
  tenderLinesPriceFromEstimate,
  tenderLinesSave,
  tenderLotsDelete,
  tenderLotsSave,
  tenderRequirementsApplyTemplate,
  tenderRequirementsAttach,
  tenderRequirementsDelete,
  tenderRequirementsList,
  tenderRequirementsSave,
  tendersAggregate,
  tendersBidPriceHelp,
  tendersCalendar,
  tendersCancel,
  tendersSetBuyer,
  tendersCreate,
  tendersDecideGo,
  tendersGet,
  tendersList,
  tendersMarkLost,
  tendersMarkSubmitted,
  tendersMarkWon,
  tendersRequestCheck,
  tendersSetStage,
  tendersUpdate,
  tenderTemplatesList,
  tenderTemplatesSave,
  vaultExpiring,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, jsonOf, ok, pageOf, str } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;

export const TENDERS_ENTRIES = [
  // ---- tenders ----------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 / $10 open one group.
  registerOp(tendersList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          base AS (
            SELECT t.id, t.reference, t.object, t.buyer_name, t.buyer_customer_id, t.nature, t.procedure, t.stage, t.estimate_centimes,
                   t.caution_centimes, t.submission_deadline, t.opening_at, t.place, t.qualification_text, t.go_decision,
                   t.responsible_user_id, u.display_name AS responsible_name, t.portal_url, t.created_at, ch.days_left, ch.chip,
                   t.submitted_late_entry, t.site_visit_at,
                   -- 0506: no header caution but cautions on the lots we bid -> their sum, marked as such.
                   coalesce(t.caution_centimes, lc.total) AS caution_shown, (t.caution_centimes IS NULL AND lc.total IS NOT NULL) AS caution_from_lots
              FROM public.tenders t
              LEFT JOIN public.users u ON u.id = t.responsible_user_id
              CROSS JOIN LATERAL app.deadline_chip(t.submission_deadline, t.stage IN ('repere', 'etude', 'preparation')) ch
              LEFT JOIN LATERAL (SELECT sum(l.caution_centimes)::bigint AS total FROM public.tender_lots l
                                  WHERE l.company_id = t.company_id AND l.tender_id = t.id AND l.we_bid AND l.caution_centimes IS NOT NULL) lc ON true
             WHERE t.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)
               AND (NOT ($1::text[] && ARRAY['open', 'repere', 'etude', 'preparation', 'depose', 'gagne', 'perdu', 'annule'])
                    OR ('open' = ANY ($1::text[]) AND t.stage IN ('repere', 'etude', 'preparation', 'depose'))
                    OR t.stage = ANY ($1::text[]))
               AND (NOT 'mine' = ANY ($1::text[]) OR t.responsible_user_id = app.current_user_id())
               AND (NOT 'due_week' = ANY ($1::text[]) OR (t.submission_deadline > now() AND ch.days_left <= 7))
               AND ($3::text IS NULL
                    OR ($3::text = 'reference' AND strpos(lower(t.reference), lower($4::text)) > 0)
                    OR ($3::text = 'object' AND strpos(lower(t.object), lower($4::text)) > 0)
                    OR ($3::text = 'buyer' AND strpos(lower(t.buyer_name), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'stage' THEN b.stage WHEN 'nature' THEN b.nature WHEN 'buyer' THEN b.buyer_name
                                      WHEN 'responsible' THEN b.responsible_user_id::text END AS gkey,
                        CASE $2::text WHEN 'stage' THEN b.stage WHEN 'nature' THEN b.nature WHEN 'buyer' THEN b.buyer_name
                                      WHEN 'responsible' THEN b.responsible_name END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'deadline' THEN b.submission_deadline IS NULL END ASC,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'asc' THEN b.submission_deadline END ASC,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'desc' THEN b.submission_deadline END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'asc' THEN b.estimate_centimes END ASC NULLS LAST,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'desc' THEN b.estimate_centimes END DESC NULLS LAST,
                     CASE WHEN $5::text = 'reference' AND $6::text = 'asc' THEN lower(b.reference) END ASC,
                     CASE WHEN $5::text = 'reference' AND $6::text = 'desc' THEN lower(b.reference) END DESC,
                     b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          papers AS MATERIALIZED (SELECT * FROM app.tender_papers(ARRAY(SELECT page.id FROM page))),
          bid AS MATERIALIZED (SELECT * FROM app.tender_bid_amounts(ARRAY(SELECT page.id FROM page))),
          -- MP1b: the clock of the page, ONE call for all its ids (0103: tender added to 0057's function).
          st AS MATERIALIZED (SELECT s.record_id, s.activity_state FROM app.record_activity_states('tender', ARRAY(SELECT page.id FROM page)) s)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'reference', r.reference, 'object', r.object, 'buyerName', r.buyer_name,
                           'buyerCustomerId', r.buyer_customer_id, 'nature', r.nature, 'procedure', r.procedure, 'stage', r.stage,
                           'estimateCentimes', r.estimate_centimes, 'cautionCentimes', r.caution_shown, 'cautionFromLots', r.caution_from_lots,
                           'submissionDeadline', r.submission_deadline, 'submissionDeadlineLocal', app.casablanca_local(r.submission_deadline),
                           'daysLeft', r.days_left, 'deadlineChip', r.chip, 'openingLocal', app.casablanca_local(r.opening_at),
                           'place', r.place, 'qualificationText', r.qualification_text,
                           'papersReady', coalesce(p.ready, 0), 'papersTotal', coalesce(p.total, 0), 'papersRing', p.ring,
                           'bidTtcCentimes', coalesce((SELECT b.ttc_centimes FROM bid b WHERE b.tender_id = r.id), 0),
                           'goDecision', r.go_decision, 'responsibleUserId', r.responsible_user_id, 'responsibleName', r.responsible_name,
                           'portalUrl', r.portal_url, 'createdAt', r.created_at,
                           'activityState', coalesce(st.activity_state, 'none'), 'submittedLateEntry', r.submitted_late_entry,
                           'siteVisitLocal', app.casablanca_local(r.site_visit_at))
                           ORDER BY r.rn)
                    FROM page r LEFT JOIN papers p ON p.tender_id = r.id LEFT JOIN st ON st.record_id = r.id) AS list,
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
    ],
    guard: { permission: 'tenders.view' },
    map: pageOf,
  }),

  registerOp(tendersAggregate, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          b AS MATERIALIZED (SELECT * FROM app.guarantees_blocked())
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object('stage', x.s, 'count', x.n, 'estimateCentimes', x.e) ORDER BY x.s)
                             FROM (SELECT t.stage AS s, count(*)::int AS n, coalesce(sum(t.estimate_centimes), 0)::bigint AS e
                                     FROM public.tenders t WHERE t.company_id = app.current_company_id() GROUP BY 1) x), '[]'::json) AS by_stage,
                 (SELECT b.blocked_centimes FROM b) AS blocked, (SELECT b.to_set_up_centimes FROM b) AS to_set_up,
                 (SELECT b.blocked_count FROM b) AS blocked_count`,
    params: () => [],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({
      byStage: arr(rows, 'by_stage'),
      blockedCentimes: int(col(rows, 'blocked') ?? 0),
      toSetUpCentimes: int(col(rows, 'to_set_up') ?? 0),
      blockedCount: int(col(rows, 'blocked_count') ?? 0),
    }),
  }),

  // A window of at most 92 days from $1.
  registerOp(tendersCalendar, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          ev AS (
            SELECT 'submission_deadline' AS kind, t.id AS tid, NULL::uuid AS gid, t.submission_deadline AS ts, NULL::date AS d
              FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.submission_deadline IS NOT NULL
            UNION ALL
            SELECT 'opening', t.id, NULL, t.opening_at, NULL FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.opening_at IS NOT NULL
            UNION ALL
            SELECT 'site_visit', t.id, NULL, t.site_visit_at, NULL FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.site_visit_at IS NOT NULL
            UNION ALL
            SELECT 'questions_deadline', t.id, NULL, t.questions_deadline, NULL
              FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.questions_deadline IS NOT NULL
            UNION ALL
            SELECT 'guarantee_release', x.tender_id, x.id, NULL, x.expected_release_on
              FROM public.guarantees x
             WHERE x.company_id = app.current_company_id() AND x.expected_release_on IS NOT NULL AND x.tender_id IS NOT NULL
               AND x.status IN ('active', 'a_liberer', 'mainlevee_demandee')
          ),
          e AS (SELECT ev.*, coalesce(ev.d, (ev.ts AT TIME ZONE 'Africa/Casablanca')::date) AS day FROM ev)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'kind', e.kind, 'tenderId', e.tid, 'guaranteeId', e.gid, 'reference', t.reference, 'buyerName', t.buyer_name,
                           'stage', t.stage, 'day', e.day, 'at', e.ts, 'local', app.casablanca_local(e.ts),
                           'daysLeft', ch.days_left, 'chip', ch.chip)
                           ORDER BY e.day, e.ts NULLS LAST, e.kind, e.tid)
                    FROM e JOIN public.tenders t ON t.company_id = app.current_company_id() AND t.id = e.tid
                    -- G9: the J-n rule of the tenders (0068) on the event, a date-only one counts until its day ends
                    CROSS JOIN LATERAL app.deadline_chip(coalesce(e.ts, ((e.day + 1)::timestamp AT TIME ZONE 'Africa/Casablanca') - interval '1 second'), true) ch
                   WHERE e.day >= $1::date AND e.day <= least($2::date, $1::date + 92)
                     -- a dead tender's own dates are gone from the calendar (no-go or cancelled, won, lost), its
                     -- cautions' releases stay. A filed one keeps its opening (deadline and visit are past by then).
                     AND (e.kind = 'guarantee_release' OR t.stage IN ('repere', 'etude', 'preparation')
                          OR (t.stage = 'depose' AND e.kind = 'opening'))) AS list`,
    params: (i) => [i.from, i.to],
    guard: { permission: 'tenders.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  registerOp(tendersGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          t AS MATERIALIZED (
            SELECT t.*, u.display_name AS responsible_name, ch.days_left, ch.chip
              FROM public.tenders t
              LEFT JOIN public.users u ON u.id = t.responsible_user_id
              CROSS JOIN LATERAL app.deadline_chip(t.submission_deadline, t.stage IN ('repere', 'etude', 'preparation')) ch
             WHERE t.company_id = app.current_company_id() AND t.id = $1::uuid AND EXISTS (SELECT 1 FROM g)
          ),
          p AS MATERIALIZED (SELECT * FROM app.tender_papers(ARRAY(SELECT t.id FROM t))),
          tot AS MATERIALIZED (SELECT * FROM app.tender_totals($1::uuid) x WHERE x.is_total),
          bid AS MATERIALIZED (SELECT * FROM app.tender_bid_amounts(ARRAY[$1::uuid]))
          SELECT (SELECT jsonb_build_object(
                    'id', t.id, 'reference', t.reference, 'object', t.object, 'buyerName', t.buyer_name, 'buyerCustomerId', t.buyer_customer_id,
                    'nature', t.nature, 'procedure', t.procedure, 'stage', t.stage, 'estimateCentimes', t.estimate_centimes,
                    'cautionCentimes', t.caution_centimes, 'submissionDeadline', t.submission_deadline,
                    'submissionDeadlineLocal', app.casablanca_local(t.submission_deadline), 'daysLeft', t.days_left, 'deadlineChip', t.chip,
                    'openingLocal', app.casablanca_local(t.opening_at), 'place', t.place, 'qualificationText', t.qualification_text,
                    'papersReady', coalesce((SELECT p.ready FROM p), 0), 'papersTotal', coalesce((SELECT p.total FROM p), 0),
                    'papersRing', (SELECT p.ring FROM p), 'bidTtcCentimes', coalesce((SELECT bid.ttc_centimes FROM bid), 0),
                    'goDecision', t.go_decision, 'responsibleUserId', t.responsible_user_id, 'responsibleName', t.responsible_name,
                    'portalUrl', t.portal_url, 'createdAt', t.created_at)
                  || jsonb_build_object(
                    'portalRef', t.portal_ref, 'portalOrg', t.portal_org, 'openingAt', t.opening_at, 'siteVisitAt', t.site_visit_at,
                    'siteVisitLocal', app.casablanca_local(t.site_visit_at), 'questionsDeadline', t.questions_deadline,
                    'questionsDeadlineLocal', app.casablanca_local(t.questions_deadline), 'offerValidityDays', t.offer_validity_days,
                    'projectId', t.project_id, 'pricesIncludeVat', t.prices_include_vat, 'bidRev', t.bid_rev,
                    'checkState', app.tender_check_state(t.id), 'checkRedo', app.marches_check_redo('tender_bid', t.id), 'goDecidedBy', t.go_decided_by, 'goDecidedAt', t.go_decided_at,
                    'goNote', t.go_note, 'submittedAt', t.submitted_at,
                    'submittedAtLocal', app.casablanca_local(t.submitted_at), 'submittedBy', t.submitted_by, 'submittedRev', t.submitted_rev,
                    'submittedLateEntry', t.submitted_late_entry, 'submittedNote', t.submitted_note,
                    'portalReceiptDocumentId', t.portal_receipt_document_id, 'winnerName', t.winner_name,
                    'winningAmountCentimes', t.winning_amount_centimes, 'ourRank', t.our_rank, 'lostReason', t.lost_reason,
                    'resultAt', t.result_at, 'cancelReason', t.cancel_reason, 'driveFolderId', t.drive_folder_id)
                  || jsonb_build_object(
                    'lots', coalesce((SELECT jsonb_agg(jsonb_build_object(
                                        'id', l.id, 'lotNo', l.lot_no, 'object', l.object, 'estimateCentimes', l.estimate_centimes,
                                        'cautionCentimes', l.caution_centimes, 'weBid', l.we_bid, 'result', l.result,
                                        'qualificationText', l.qualification_text, 'agrements', l.agrements) ORDER BY l.lot_no)
                                        FROM public.tender_lots l WHERE l.company_id = t.company_id AND l.tender_id = t.id), '[]'::jsonb),
                    'papersExpired', coalesce((SELECT p.expired FROM p), 0), 'papersMissing', coalesce((SELECT p.missing FROM p), 0),
                    'bidHtCentimes', coalesce((SELECT bid.ht_centimes FROM bid), 0), 'bidVatCentimes', coalesce((SELECT bid.vat_centimes FROM bid), 0),
                    'unpricedLines', coalesce((SELECT tot.unpriced_lines FROM tot), 0),
                    'guaranteeCount', (SELECT count(*)::int FROM public.guarantees x WHERE x.company_id = t.company_id AND x.tender_id = t.id),
                    'documentCount', (SELECT count(*)::int FROM public.drive_documents d
                                       WHERE d.company_id = t.company_id AND d.linked_type = 'tender' AND d.linked_id = t.id AND d.trashed_at IS NULL),
                    'canManage', app.has_permission('tenders.manage'), 'canSubmit', app.has_permission('tenders.submit'),
                    'canSeeCosts', app.has_permission('costs.view'),
                    -- 0214 / 0215
                    'buyerCustomerName', (SELECT cu.name FROM public.customers cu WHERE cu.company_id = t.company_id AND cu.id = t.buyer_customer_id),
                    'contractId', (SELECT k.id FROM public.contracts k WHERE k.company_id = t.company_id AND k.tender_id = t.id ORDER BY k.created_at LIMIT 1),
                    'openingPlace', t.opening_place, 'agrements', t.agrements, 'variant', t.variant,
                    -- 0506: copied from the notice on "Suivre"
                    'publishedLocal', app.casablanca_local(t.published_at), 'noticeType', t.notice_type,
                    'activityDomains', t.activity_domains, 'plansPriceCentimes', t.plans_price_centimes)
                    FROM t) AS tender`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.view' },
    map: (rows) => col(rows, 'tender') as never,
  }),

  registerOp(tendersCreate, {
    sql: `SELECT app.tender_create_once($1, $2::jsonb)::text AS id`,
    params: (i) => {
      const { clientEventId, ...fields } = i;
      return [clientEventId, jsonOf(fields)];
    },
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(tendersUpdate, {
    sql: `SELECT app.tender_update($1, $2::jsonb)`,
    params: (i) => [i.tenderId, jsonOf(i.fields)],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tendersSetStage, {
    sql: `SELECT app.tender_set_stage($1, $2)`,
    params: (i) => [i.tenderId, i.stage],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tendersDecideGo, {
    sql: `SELECT app.tender_decide_go($1, $2, $3)`,
    params: (i) => [i.tenderId, i.go, i.note],
    guard: { permission: 'tenders.submit' },
    map: ok,
  }),
  registerOp(tendersRequestCheck, {
    sql: `SELECT app.tender_request_check($1)::text AS check_id`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  registerOp(tendersMarkSubmitted, {
    sql: `SELECT app.tender_mark_submitted_once($1, $2, $3, $4, $5)`,
    params: (i) => [i.clientEventId, i.tenderId, i.submittedAtLocal, i.note, i.receiptDocumentId],
    guard: { permission: 'tenders.submit' },
    map: ok,
  }),
  registerOp(tendersMarkWon, {
    sql: `SELECT app.tender_mark_won($1, $2::uuid[], $3)`,
    params: (i) => [i.tenderId, i.lotIds, i.winningAmountCentimes],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tendersMarkLost, {
    sql: `SELECT app.tender_mark_lost($1, $2, $3, $4, $5)`,
    params: (i) => [i.tenderId, i.winnerName, i.winningAmountCentimes, i.ourRank, i.reason],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tendersCancel, {
    sql: `SELECT app.tender_cancel($1, $2)`,
    params: (i) => [i.tenderId, i.reason],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tendersSetBuyer, {
    sql: `SELECT app.tender_set_buyer($1, $2)`,
    params: (i) => [i.tenderId, i.customerId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(publicBuyersSet, {
    sql: `SELECT app.customer_set_public_buyer($1, $2, $3)`,
    params: (i) => [i.customerId, i.isPublicBuyer, i.buyerType],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
  registerOp(publicBuyersList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('partners.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'buyerType', c.buyer_type, 'ice', c.ice) ORDER BY lower(c.name), c.id)
                    FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.is_public_buyer AND c.active) AS list`,
    params: () => [],
    guard: { permission: 'partners.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  // ---- lots -------------------------------------------------------------------------------------
  registerOp(tenderLotsSave, {
    sql: `SELECT app.tender_lot_save($1, $2, $3::jsonb)::text AS id`,
    params: (i) =>
      [i.tenderId, i.lotId ?? null, jsonOf({ lotNo: i.lotNo, object: i.object, estimateCentimes: i.estimateCentimes, cautionCentimes: i.cautionCentimes, weBid: i.weBid })],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(tenderLotsDelete, {
    sql: `SELECT app.tender_lot_delete($1)`,
    params: (i) => [i.lotId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),

  // ---- papers -----------------------------------------------------------------------------------
  registerOp(tenderRequirementsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          s AS MATERIALIZED (SELECT * FROM app.tender_requirement_states($1::uuid)),
          p AS MATERIALIZED (SELECT * FROM app.tender_papers(ARRAY[$1::uuid]))
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                             'id', r.id, 'lotId', r.lot_id, 'lotNo', l.lot_no, 'envelope', r.envelope, 'label', r.label, 'askedFrom', r.asked_from,
                             'docType', r.doc_type, 'markedReady', r.marked_ready, 'notApplicable', r.not_applicable, 'position', r.position,
                             'state', s.state, 'documentId', r.drive_document_id, 'documentName', s.document_name,
                             'documentExpiresOn', s.document_expires_on)
                             ORDER BY r.position, r.id)
                             FROM public.tender_requirements r
                             JOIN s ON s.requirement_id = r.id
                             LEFT JOIN public.tender_lots l ON l.company_id = r.company_id AND l.id = r.lot_id
                            WHERE r.company_id = app.current_company_id() AND r.tender_id = $1::uuid), '[]'::json) AS rows,
                 (SELECT p.ready FROM p) AS ready, (SELECT p.total FROM p) AS total, (SELECT p.expired FROM p) AS expired,
                 (SELECT p.missing FROM p) AS missing, (SELECT p.ring FROM p) AS ring`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({
      rows: arr(rows, 'rows'),
      ready: int(col(rows, 'ready') ?? 0),
      total: int(col(rows, 'total') ?? 0),
      expired: int(col(rows, 'expired') ?? 0),
      missing: int(col(rows, 'missing') ?? 0),
      ring: (col(rows, 'ring') ?? null) as never,
    }),
  }),
  registerOp(tenderRequirementsSave, {
    sql: `SELECT app.tender_requirement_save($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.tenderId, i.requirementId ?? null, jsonOf(i.fields)],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(tenderRequirementsDelete, {
    sql: `SELECT app.tender_requirement_delete($1)`,
    params: (i) => [i.requirementId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tenderRequirementsAttach, {
    sql: `SELECT app.tender_requirement_attach($1, $2)`,
    params: (i) => [i.requirementId, i.documentId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tenderRequirementsApplyTemplate, {
    sql: `SELECT app.tender_apply_template($1) AS added`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ added: int(col(rows, 'added') ?? 0) }),
  }),
  registerOp(tenderTemplatesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', m.id, 'nature', m.nature, 'envelope', m.envelope, 'label', m.label, 'askedFrom', m.asked_from,
                           'docType', m.doc_type, 'position', m.position, 'toCheck', m.to_check, 'active', m.active)
                           ORDER BY m.nature, m.position, m.id)
                    FROM public.tender_requirement_templates m
                   WHERE m.company_id = app.current_company_id() AND ($1::text IS NULL OR m.nature = $1::text)) AS list`,
    params: (i) => [i.nature],
    guard: { permission: 'tenders.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(tenderTemplatesSave, {
    sql: `SELECT app.tender_template_save($1, $2::jsonb)::text AS id`,
    params: (i) => [i.templateId ?? null, jsonOf(i.fields)],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),

  // ---- price lines ------------------------------------------------------------------------------
  registerOp(tenderLinesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          c AS MATERIALIZED (SELECT * FROM app.tender_line_costs($1::uuid)),
          tot AS MATERIALIZED (SELECT * FROM app.tender_totals($1::uuid))
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 coalesce((SELECT json_agg(json_build_object(
                             'id', x.id, 'lotId', x.lot_id, 'lotNo', l.lot_no, 'position', x.position, 'kind', x.kind, 'priceNo', x.price_no,
                             'designation', x.designation, 'unit', x.unit, 'quantity', x.quantity::text, 'unitPriceCentimes', x.unit_price_centimes,
                             'vatRateBp', x.vat_rate_bp, 'htCentimes', x.ht_centimes, 'vatCentimes', x.vat_centimes, 'ttcCentimes', x.ttc_centimes,
                             'itemId', x.item_id, 'productId', x.product_id,
                             'estimatedCostCentimes', (SELECT c.estimated_cost_centimes FROM c WHERE c.line_id = x.id),
                             'estimatedUnitCostCentimes', (SELECT c.estimated_unit_cost_centimes FROM c WHERE c.line_id = x.id))
                             ORDER BY l.lot_no NULLS FIRST, x.position, x.id)
                             FROM public.tender_price_lines x
                             LEFT JOIN public.tender_lots l ON l.company_id = x.company_id AND l.id = x.lot_id
                            WHERE x.company_id = app.current_company_id() AND x.tender_id = $1::uuid), '[]'::json) AS lines,
                 coalesce((SELECT json_agg(json_build_object(
                             'lotId', tot.lot_id, 'isTotal', tot.is_total, 'htCentimes', tot.ht_centimes, 'vatCentimes', tot.vat_centimes,
                             'ttcCentimes', tot.ttc_centimes, 'priceLines', tot.price_lines, 'unpricedLines', tot.unpriced_lines,
                             'costCentimes', tot.cost_centimes, 'marginBp', tot.margin_bp, 'vatByRate', tot.vat_by_rate)
                             ORDER BY tot.is_total, l.lot_no NULLS FIRST)
                             FROM tot LEFT JOIN public.tender_lots l ON l.company_id = app.current_company_id() AND l.id = tot.lot_id), '[]'::json) AS totals,
                 app.has_permission('costs.view') AS can_see_costs`,
    params: (i) => [i.tenderId],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({ lines: arr(rows, 'lines'), totals: arr(rows, 'totals'), canSeeCosts: col(rows, 'can_see_costs') === true }),
  }),
  registerOp(tenderLinesSave, {
    sql: `SELECT app.tender_line_save($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.tenderId, i.lineId ?? null, jsonOf(i.fields)],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(tenderLinesDelete, {
    sql: `SELECT app.tender_line_delete($1)`,
    params: (i) => [i.lineId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(tenderLinesImport, {
    sql: `SELECT app.tender_lines_import($1, $2, $3::jsonb) AS added`,
    params: (i) => [i.tenderId, i.lotId, JSON.stringify(i.lines.map((l) => JSON.parse(jsonOf(l)) as unknown))],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ added: int(col(rows, 'added') ?? 0) }),
  }),
  // Owner only (Verdict MP1 ruling 2): app.tender_line_price_from_estimate checks tenders.manage and
  // costs.view, then refuses every caller who is not the owner (a custom role with both codes too).
  registerOp(tenderLinesPriceFromEstimate, {
    sql: `SELECT app.tender_line_price_from_estimate($1, $2) AS price`,
    params: (i) => [i.lineId, i.marginBp],
    guard: 'owner',
    map: (rows) => ({ unitPriceCentimes: int(col(rows, 'price')) }),
  }),

  // ---- guarantees -------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 tenderId, $10 / $11 open one group.
  registerOp(guaranteesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          base AS (
            -- BTP-014: a contract's guarantee (tender_id NULL, 0130) shows its contract, the contract's tender, buyer
            -- (else the customer) and single lot, read with the caller's own rights (contracts / customers RLS)
            SELECT x.*, coalesce(t.reference, kt.reference) AS tender_reference,
                   coalesce(t.buyer_name, kt.buyer_name, cu.name) AS buyer_name, coalesce(l.lot_no, kl.lot_no) AS lot_no,
                   k.number AS contract_number,
                   CASE WHEN x.lot_id IS NOT NULL THEN nullif(l.caution_centimes, 0) ELSE nullif(t.caution_centimes, 0) END AS rule_centimes
              FROM public.guarantees x
              LEFT JOIN public.tenders t ON t.company_id = x.company_id AND t.id = x.tender_id
              LEFT JOIN public.tender_lots l ON l.company_id = x.company_id AND l.id = x.lot_id
              LEFT JOIN public.contracts k ON k.company_id = x.company_id AND k.id = x.contract_id
              LEFT JOIN public.tenders kt ON kt.company_id = k.company_id AND kt.id = k.tender_id
              LEFT JOIN public.tender_lots kl ON kl.company_id = k.company_id AND cardinality(k.lot_ids) = 1 AND kl.id = k.lot_ids[1]
              LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
             WHERE x.company_id = app.current_company_id() AND EXISTS (SELECT 1 FROM g)
               AND ($9::uuid IS NULL OR x.tender_id = $9::uuid)
               AND ($12::uuid IS NULL OR x.contract_id = $12::uuid)
               AND (cardinality($1::text[]) = 0
                    OR ('to_set_up' = ANY ($1::text[]) AND x.status = 'a_constituer')
                    OR ('active' = ANY ($1::text[]) AND x.status = 'active')
                    OR ('to_release' = ANY ($1::text[]) AND x.status IN ('a_liberer', 'mainlevee_demandee'))
                    OR ('released' = ANY ($1::text[]) AND x.status = 'liberee')
                    OR ('called' = ANY ($1::text[]) AND x.status = 'saisie'))
               AND ($3::text IS NULL
                    OR ($3::text = 'tender' AND (strpos(lower(coalesce(t.reference, kt.reference, '')), lower($4::text)) > 0
                                                 OR strpos(lower(coalesce(k.number, '')), lower($4::text)) > 0))
                    OR ($3::text = 'bank' AND strpos(lower(coalesce(x.bank, '')), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'status' THEN b.status WHEN 'bank' THEN b.bank WHEN 'kind' THEN b.kind END AS gkey
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $10::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $11::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'asc' THEN b.amount_centimes END ASC,
                     CASE WHEN $5::text = 'amount' AND $6::text = 'desc' THEN b.amount_centimes END DESC,
                     CASE WHEN $5::text = 'release' AND $6::text = 'asc' THEN b.expected_release_on END ASC NULLS LAST,
                     CASE WHEN $5::text = 'release' AND $6::text = 'desc' THEN b.expected_release_on END DESC NULLS LAST,
                     b.id) AS rn
              FROM filtered b
          ),
          page AS (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', coalesce(sum(f.amount_centimes), 0)::bigint)
                    FROM filtered f) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'tenderId', r.tender_id, 'tenderReference', r.tender_reference, 'buyerName', r.buyer_name,
                           'contractId', r.contract_id, 'contractNumber', r.contract_number,
                           'lotId', r.lot_id, 'lotNo', r.lot_no, 'kind', r.kind, 'form', r.form, 'bank', r.bank, 'reference', r.reference,
                           'amountCentimes', r.amount_centimes, 'ruleCentimes', r.rule_centimes, 'amountReason', r.amount_reason,
                           'issuedOn', r.issued_on, 'expectedReleaseOn', r.expected_release_on, 'releaseAskedOn', r.release_asked_on,
                           'releasedOn', r.released_on, 'calledOn', r.called_on, 'status', r.status, 'createdAt', r.created_at)
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.gkey, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', x.amt)
                                  ORDER BY x.gkey NULLS LAST)
                    FROM (SELECT k.gkey, count(*)::int AS n, coalesce(sum(k.amount_centimes), 0)::bigint AS amt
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
      i.tenderId,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
      i.contractId,
    ],
    guard: { permission: 'tenders.view' },
    map: pageOf,
  }),
  registerOp(guaranteesGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_build_object(
                           'id', x.id, 'tenderId', x.tender_id, 'tenderReference', coalesce(t.reference, kt.reference),
                           'buyerName', coalesce(t.buyer_name, kt.buyer_name, cu.name), 'contractId', x.contract_id, 'contractNumber', k.number,
                           'lotId', x.lot_id, 'lotNo', coalesce(l.lot_no, kl.lot_no), 'kind', x.kind, 'form', x.form, 'bank', x.bank, 'reference', x.reference,
                           'amountCentimes', x.amount_centimes,
                           'ruleCentimes', CASE WHEN x.lot_id IS NOT NULL THEN nullif(l.caution_centimes, 0) ELSE nullif(t.caution_centimes, 0) END,
                           'amountReason', x.amount_reason, 'issuedOn', x.issued_on, 'expectedReleaseOn', x.expected_release_on,
                           'releaseAskedOn', x.release_asked_on, 'releasedOn', x.released_on, 'calledOn', x.called_on, 'status', x.status,
                           'createdAt', x.created_at, 'documentId', x.document_id, 'callNote', x.call_note, 'rev', x.rev,
                           'checkState', app.marches_check_state('guarantee', x.id), 'checkRedo', app.marches_check_redo('guarantee', x.id),
                           'canManage', app.has_permission('tenders.manage'))
                    FROM public.guarantees x
                    LEFT JOIN public.tenders t ON t.company_id = x.company_id AND t.id = x.tender_id
                    LEFT JOIN public.tender_lots l ON l.company_id = x.company_id AND l.id = x.lot_id
                    LEFT JOIN public.contracts k ON k.company_id = x.company_id AND k.id = x.contract_id
                    LEFT JOIN public.tenders kt ON kt.company_id = k.company_id AND kt.id = k.tender_id
                    LEFT JOIN public.tender_lots kl ON kl.company_id = k.company_id AND cardinality(k.lot_ids) = 1 AND kl.id = k.lot_ids[1]
                    LEFT JOIN public.customers cu ON cu.company_id = k.company_id AND cu.id = k.customer_id
                   WHERE x.company_id = app.current_company_id() AND x.id = $1::uuid) AS guarantee`,
    params: (i) => [i.guaranteeId],
    guard: { permission: 'tenders.view' },
    map: (rows) => col(rows, 'guarantee') as never,
  }),
  registerOp(guaranteesSave, {
    sql: `SELECT app.guarantee_save_once($1, $2, $3::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.guaranteeId ?? null, jsonOf({ ...i.fields, tenderId: i.tenderId, lotId: i.lotId })],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(guaranteesRequestRelease, {
    sql: `SELECT app.guarantee_request_release($1, $2::date)`,
    params: (i) => [i.guaranteeId, i.on],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(guaranteesMarkReleased, {
    sql: `SELECT app.guarantee_mark_released($1, $2::date)`,
    params: (i) => [i.guaranteeId, i.on],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(guaranteesMarkCalled, {
    sql: `SELECT app.guarantee_mark_called($1, $2::date, $3)`,
    params: (i) => [i.guaranteeId, i.on, i.note],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(guaranteesRequestCheck, {
    sql: `SELECT app.guarantee_request_check($1)::text AS check_id`,
    params: (i) => [i.guaranteeId],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),

  // ---- qualifications and the vault --------------------------------------------------------------
  registerOp(companyQualificationsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', q.id, 'sectorCode', q.sector_code, 'sectorLabel', q.sector_label, 'qualificationCode', q.qualification_code,
                           'qualificationLabel', q.qualification_label, 'class', q.class, 'certificateNo', q.certificate_no,
                           'issuedOn', q.issued_on, 'expiresOn', q.expires_on,
                           'expired', coalesce(q.expires_on < (now() AT TIME ZONE 'Africa/Casablanca')::date, false),
                           'driveDocumentId', q.drive_document_id, 'rev', q.rev,
                           'checkState', app.marches_check_state('company_qualification', q.id))
                           ORDER BY q.sector_code, q.qualification_code NULLS FIRST, q.id)
                    FROM public.company_qualifications q WHERE q.company_id = app.current_company_id()) AS list`,
    params: () => [],
    guard: { permission: 'tenders.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(companyQualificationsSave, {
    sql: `SELECT app.company_qualification_save($1, $2::jsonb)::text AS id`,
    params: (i) => [i.qualificationId ?? null, jsonOf(i.fields)],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(companyQualificationsDelete, {
    sql: `SELECT app.company_qualification_delete($1)`,
    params: (i) => [i.qualificationId],
    guard: { permission: 'tenders.manage' },
    map: ok,
  }),
  registerOp(companyQualificationsRequestCheck, {
    sql: `SELECT app.company_qualification_request_check($1)::text AS check_id`,
    params: (i) => [i.qualificationId],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ checkId: str(col(rows, 'check_id')) }),
  }),
  // Drive documents are under their own row security (folder rule AND record rule).
  registerOp(vaultExpiring, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('drive.view') AS ok),
          today AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS d)
          SELECT (SELECT g.ok FROM g) IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'documentId', x.id, 'name', x.name, 'docType', x.doc_type, 'folderId', x.folder_id, 'expiresOn', x.expires_on,
                           'daysLeft', x.expires_on - (SELECT today.d FROM today), 'expired', x.expires_on < (SELECT today.d FROM today))
                           ORDER BY x.expires_on, x.id)
                    FROM public.drive_documents x
                   WHERE x.company_id = app.current_company_id() AND x.trashed_at IS NULL AND x.doc_type IS NOT NULL
                     AND x.expires_on IS NOT NULL AND x.expires_on <= (SELECT today.d FROM today) + $1::int) AS list`,
    params: (i) => [i.withinDays],
    guard: { permission: 'drive.view' },
    map: (rows) => arr(rows, 'list'),
  }),

  // ---- W5-4: Tender bid price help (1210-1213) ---------------------------------------------------
  registerOp(tendersBidPriceHelp, {
    sql: `SELECT app.bid_price_help($1::uuid, $2::uuid, $3::uuid, $4::int) AS v`,
    params: (i) => [i.tenderId, i.lotId, i.noticeId, i.noticeLotNo],
    guard: { permission: 'tenders.view' },
    map: (rows) => col(rows, 'v') as never,
  }),
  registerOp(tenderHistoryAddPublic, {
    sql: `SELECT app.tender_history_add_public($1::uuid, $2::date, $3::text, $4::text, $5::text, $6::bigint, $7::bigint, $8::text, $9::text, $10::int, $11::uuid, $12::text, $13::text)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.decidedOn,
      i.nature,
      i.buyerName,
      i.object,
      i.estimateCentimes,
      i.winningAmountCentimes,
      i.reference,
      i.place,
      i.lotNo,
      i.noticeId,
      i.amountsBasis,
      i.note,
    ],
    guard: { permission: 'tenders.manage' },
    map: idOf,
  }),
  registerOp(companyBidPriceHelpStatus, {
    sql: `SELECT s."on", s.enabled, s.in_plan, s.is_owner FROM app.bid_price_help_status() s`,
    params: () => [],
    guard: { permission: 'tenders.view' },
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        on: bool(r.on),
        enabled: bool(r.enabled),
        inPlan: bool(r.in_plan),
        isOwner: bool(r.is_owner),
      };
    },
  }),
  registerOp(companySetBidPriceHelp, {
    sql: `SELECT app.set_company_bid_price_help($1::boolean) AS "on"`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: bool(col(rows, 'on')) }),
  }),
];
