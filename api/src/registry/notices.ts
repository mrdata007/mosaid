// Public tender notices (0135, plan §6.10 MI1 + MI2). The notices are one shared table without a
// company column: read under its RLS policy (tenders.view of the caller's company; app.require_permission
// first so a role without the code gets forbidden_role, not an empty list). The "followed" mark joins
// the caller's own tenders (company wall + tenders.view through the tenders policy). Nothing here
// writes a notice; the follow is one app.* call. Times printed by app.casablanca_local; the J-n chip by
// app.deadline_chip (open = the deadline not passed).
import { tenderNoticesGet, tenderNoticesList, tenderNoticesMatchLink, tenderNoticesStatus, tendersCreateFromNotice } from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { bool, pageOf, str, strOrNull } from '../rows.js';

export const NOTICES_ENTRIES = [
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset, $8 limit,
  // $9 / $10 open one group, $11 estimate min, $12 estimate max, $13 caution max.
  registerOp(tenderNoticesList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          base AS (
            SELECT n.id, n.procedure, n.nature, n.reference, n.object, n.buyer_name, n.buyer_display_name, n.place, n.estimate_centimes, n.caution_centimes,
                   n.qualification_text, n.submission_deadline, n.site_visit_at, n.opening_at, n.official_url, n.read_at, n.reread_at, n.parse_status,
                   n.missing_fields, ch.days_left, ch.chip,
                   (SELECT t.id FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.notice_id = n.id) AS followed_id
              FROM public.tender_notices n
              CROSS JOIN LATERAL app.deadline_chip(n.submission_deadline, n.submission_deadline IS NULL OR n.submission_deadline > now()) ch
             WHERE EXISTS (SELECT 1 FROM g)
               AND ('show_closed' = ANY ($1::text[]) OR n.submission_deadline IS NULL OR n.submission_deadline > now())
               AND (NOT ($1::text[] && ARRAY['aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre']) OR n.procedure = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['travaux', 'fournitures', 'services']) OR n.nature = ANY ($1::text[]))
               AND (NOT 'due_week' = ANY ($1::text[]) OR (n.submission_deadline > now() AND ch.days_left <= 7))
               AND (NOT 'due_month' = ANY ($1::text[]) OR (n.submission_deadline > now() AND ch.days_left <= 31))
               AND (NOT 'with_caution' = ANY ($1::text[]) OR n.caution_centimes > 0)
               AND ($11::bigint IS NULL OR n.estimate_centimes >= $11::bigint)
               AND ($12::bigint IS NULL OR n.estimate_centimes <= $12::bigint)
               AND ($13::bigint IS NULL OR n.caution_centimes <= $13::bigint)
               AND ($3::text IS NULL
                    OR ($3::text = 'words' AND strpos(lower(n.object), lower($4::text)) > 0)
                    OR ($3::text = 'reference' AND strpos(lower(n.reference), lower($4::text)) > 0)
                    OR ($3::text = 'buyer' AND strpos(lower(n.buyer_name), lower($4::text)) > 0)
                    OR ($3::text = 'place' AND strpos(lower(n.place), lower($4::text)) > 0)
                    OR ($3::text = 'qualification' AND strpos(lower(n.qualification_text), lower($4::text)) > 0))
          ),
          marked AS (
            SELECT b.* FROM base b
             WHERE (NOT 'followed' = ANY ($1::text[]) OR b.followed_id IS NOT NULL)
               AND (NOT 'not_followed' = ANY ($1::text[]) OR b.followed_id IS NULL)
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'procedure' THEN b.procedure WHEN 'nature' THEN b.nature WHEN 'buyer' THEN b.buyer_name
                                      WHEN 'place' THEN b.place END AS gkey
              FROM marked b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'deadline' THEN b.submission_deadline IS NULL END ASC,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'asc' THEN b.submission_deadline END ASC,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'desc' THEN b.submission_deadline END DESC,
                     CASE WHEN $5::text = 'read' AND $6::text = 'asc' THEN b.read_at END ASC,
                     CASE WHEN $5::text = 'read' AND $6::text = 'desc' THEN b.read_at END DESC,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'asc' THEN b.estimate_centimes END ASC NULLS LAST,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'desc' THEN b.estimate_centimes END DESC NULLS LAST,
                     CASE WHEN $5::text = 'caution' AND $6::text = 'asc' THEN b.caution_centimes END ASC NULLS LAST,
                     CASE WHEN $5::text = 'caution' AND $6::text = 'desc' THEN b.caution_centimes END DESC NULLS LAST,
                     b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'procedure', r.procedure, 'nature', r.nature, 'reference', r.reference, 'object', r.object,
                           'buyerName', r.buyer_name, 'buyerDisplayName', r.buyer_display_name, 'place', r.place, 'estimateCentimes', r.estimate_centimes,
                           'cautionCentimes', r.caution_centimes, 'qualificationText', r.qualification_text,
                           'submissionDeadline', r.submission_deadline, 'submissionDeadlineLocal', app.casablanca_local(r.submission_deadline),
                           'daysLeft', r.days_left, 'deadlineChip', r.chip,
                           'siteVisitLocal', app.casablanca_local(r.site_visit_at), 'openingLocal', app.casablanca_local(r.opening_at),
                           'portalUrl', r.official_url, 'readAt', r.read_at, 'readAtLocal', app.casablanca_local(r.read_at), 'rereadAtLocal', app.casablanca_local(r.reread_at),
                           'parseStatus', r.parse_status, 'missingFields', to_json(r.missing_fields), 'followedTenderId', r.followed_id)
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.gkey, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.gkey NULLS LAST)
                    FROM (SELECT k.gkey, count(*)::int AS n FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups`,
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
      i.estimateMinCentimes,
      i.estimateMaxCentimes,
      i.cautionMaxCentimes,
    ],
    guard: { permission: 'tenders.view' },
    map: pageOf,
  }),

  registerOp(tenderNoticesGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT json_build_object(
                   'id', n.id, 'procedure', n.procedure, 'nature', n.nature, 'reference', n.reference, 'object', n.object,
                   'buyerName', n.buyer_name, 'buyerDisplayName', n.buyer_display_name, 'place', n.place, 'estimateCentimes', n.estimate_centimes,
                   'cautionCentimes', n.caution_centimes, 'qualificationText', n.qualification_text,
                   'submissionDeadline', n.submission_deadline, 'submissionDeadlineLocal', app.casablanca_local(n.submission_deadline),
                   'daysLeft', ch.days_left, 'deadlineChip', ch.chip,
                   'siteVisitLocal', app.casablanca_local(n.site_visit_at), 'openingLocal', app.casablanca_local(n.opening_at),
                   'portalUrl', n.official_url, 'readAt', n.read_at, 'readAtLocal', app.casablanca_local(n.read_at), 'rereadAtLocal', app.casablanca_local(n.reread_at),
                   'parseStatus', n.parse_status, 'missingFields', to_json(n.missing_fields),
                   'followedTenderId', (SELECT t.id FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.notice_id = n.id),
                   'publishedLocal', app.casablanca_local(n.published_at), 'noticeType', n.notice_type,
                   'activityDomains', n.activity_domains, 'agrements', n.agrements, 'meeting', n.meeting, 'variant', n.variant,
                   'plansPriceCentimes', n.plans_price_centimes, 'withdrawalAddress', n.withdrawal_address,
                   'submissionAddress', n.submission_address, 'openingPlace', n.opening_place,
                   'estimateFromLots', n.estimate_from_lots, 'cautionFromLots', n.caution_from_lots,
                   'lots', coalesce((SELECT json_agg(json_build_object(
                              'lotNo', l.lot_no, 'object', l.object, 'nature', l.nature, 'estimateCentimes', l.estimate_centimes,
                              'cautionCentimes', l.caution_centimes, 'qualificationText', l.qualification_text, 'agrements', l.agrements)
                              ORDER BY l.lot_no)
                            FROM public.tender_notice_lots l WHERE l.notice_id = n.id), '[]'::json)) AS notice
            FROM public.tender_notices n
            CROSS JOIN LATERAL app.deadline_chip(n.submission_deadline, n.submission_deadline IS NULL OR n.submission_deadline > now()) ch
           WHERE n.id = $1 AND EXISTS (SELECT 1 FROM g)`,
    params: (i) => [i.noticeId],
    guard: { permission: 'tenders.view' },
    map: (rows) => {
      if (rows.length === 0) throw new ApiError(404, 'not_found');
      return rows[0]!.notice as never;
    },
  }),

  registerOp(tenderNoticesMatchLink, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT (SELECT n.id FROM public.tender_notices n
                   WHERE n.portal_ref = substring($1::text FROM '[?&]refConsultation=([0-9]{1,20})(&|$|#)')
                     AND n.portal_org = substring($1::text FROM '[?&]orgAcronyme=([A-Za-z0-9_-]{1,40})(&|$|#)')) AS id,
                 (SELECT g.ok FROM g) IS NULL AS checked`,
    params: (i) => [i.portalUrl],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({ noticeId: strOrNull(rows[0]?.id) }),
  }),

  registerOp(tenderNoticesStatus, {
    sql: `SELECT app.casablanca_local(s.last_good_run_at) AS last_good, app.casablanca_local(s.last_run_at) AS last_run,
                 s.stopped, s.stopped_reason, s.halted
            FROM app.tender_notices_status() s`,
    params: () => [],
    guard: { permission: 'tenders.view' },
    map: (rows) => ({
      lastGoodRunLocal: strOrNull(rows[0]?.last_good),
      lastRunLocal: strOrNull(rows[0]?.last_run),
      stopped: bool(rows[0]?.stopped),
      stoppedReason: strOrNull(rows[0]?.stopped_reason) as never,
      halted: bool(rows[0]?.halted),
    }),
  }),

  registerOp(tendersCreateFromNotice, {
    sql: `SELECT * FROM app.tender_create_from_notice_once($1, $2, $3)`,
    params: (i) => [i.clientEventId, i.noticeId, i.nature],
    guard: { permission: 'tenders.manage' },
    map: (rows) => ({ id: str(rows[0]?.tender_id), created: bool(rows[0]?.created) }),
  }),
];
