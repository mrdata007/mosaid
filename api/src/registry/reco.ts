// Marchés recommendations, slice R1 (database 0180; plan docs/superpowers/plans/2026-11-19-marches-
// recommendations.md §3.4). Every read: app.require_permission('tenders.view') in a MATERIALIZED CTE
// first (as registry/notices.ts), then app.* read functions that filter every company table on the
// session's company themselves (definer functions bypass RLS). The notice rows are read under the shared
// table's RLS policy and printed exactly as tender_notices.get prints them (NoticeRow). Writes are one
// app.* call each (tenders.manage). Every op is a construction-pack op (prefix marches_reco.).
// No cost, no margin anywhere in these outputs. Seen / alerts (0182) are personal: the database filters
// on the caller's company AND person.
import {
  marchesRecoAlertDelete,
  marchesRecoAlertOpen,
  marchesRecoAlertSave,
  marchesRecoAlertsList,
  marchesRecoCapacity,
  marchesRecoContracts,
  marchesRecoDigest,
  marchesRecoGet,
  marchesRecoHistoryDelete,
  marchesRecoHistoryImport,
  marchesRecoHistoryList,
  marchesRecoHistorySave,
  marchesRecoList,
  marchesRecoMark,
  marchesRecoMarket,
  marchesRecoOverview,
  marchesRecoPaperAlerts,
  marchesRecoPatterns,
  marchesRecoPricePosition,
  marchesRecoProfileGet,
  marchesRecoProfileSave,
  marchesRecoSeen,
  marchesRecoSimilar,
  marchesRecoUnmark,
  RECO_REGION_WORDS,
  RECO_REGIONS,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { bool, ok, pageOf, strOrNull } from '../rows.js';

const VIEW = { permission: 'tenders.view' } as const;
const MANAGE = { permission: 'tenders.manage' } as const;

export const RECO_ENTRIES = [
  registerOp(marchesRecoProfileGet, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.reco_profile() || jsonb_build_object('trades', app.reco_profile_trades()) AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoProfileSave, {
    sql: `SELECT app.marches_reco_profile_save($1::jsonb, $2) AS rev`,
    params: (i) => [
      JSON.stringify({
        natures: i.natures,
        estimate_min_centimes: i.estimateMinCentimes,
        estimate_max_centimes: i.estimateMaxCentimes,
        caution_ceiling_centimes: i.cautionCeilingCentimes,
        min_days: i.minDays,
        max_same_week: i.maxSameWeek,
        weights: i.weights,
        terms: i.terms.map((x) => ({ kind: x.kind, label: x.label, words: x.words, region_code: x.regionCode })),
        ...(i.trades !== undefined ? { trades: i.trades } : {}),
      }),
      i.expectedRev,
    ],
    guard: MANAGE,
    map: (rows) => ({ rev: Number(rows[0]?.rev) }),
  }),

  // $1 scope, $2 sort, $3 natures, $4 newOnly, $5 dueWeek, $6 alertId, $7 aiOnly, $8 limit, $9 offset. total: the filtered
  // scope's count (0 when the page is past the end).
  registerOp(marchesRecoList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          r AS MATERIALIZED (SELECT x.* FROM app.tender_recommendations($1, $2, $3::text[], $4, $5, $6, $7, $8, $9) x WHERE EXISTS (SELECT 1 FROM g))
          SELECT EXISTS (SELECT 1 FROM public.tender_reco_profiles p WHERE p.company_id = app.current_company_id()) AS has_profile,
                 (SELECT coalesce(max(r.total), 0)::int FROM r) AS total,
                 (SELECT json_agg(json_build_object(
                           'id', n.id, 'procedure', n.procedure, 'nature', n.nature, 'reference', n.reference, 'object', n.object,
                           'buyerName', n.buyer_name, 'buyerDisplayName', n.buyer_display_name, 'place', n.place, 'estimateCentimes', n.estimate_centimes,
                           'cautionCentimes', n.caution_centimes, 'qualificationText', n.qualification_text,
                           'submissionDeadline', n.submission_deadline, 'submissionDeadlineLocal', app.casablanca_local(n.submission_deadline),
                           'daysLeft', ch.days_left, 'deadlineChip', ch.chip,
                           'siteVisitLocal', app.casablanca_local(n.site_visit_at), 'openingLocal', app.casablanca_local(n.opening_at),
                           'portalUrl', n.official_url, 'readAt', n.read_at, 'readAtLocal', app.casablanca_local(n.read_at), 'rereadAtLocal', app.casablanca_local(n.reread_at),
                           'parseStatus', n.parse_status, 'missingFields', to_json(n.missing_fields),
                           'followedTenderId', (SELECT t.id FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.notice_id = n.id),
                           'reco', json_build_object('status', r.status, 'tier', r.tier, 'score', r.score, 'confidence', r.confidence,
                                                     'knownPct', r.known_pct, 'mark', r.mark, 'topReasons', r.top_reasons,
                                                     'setAside', r.set_aside, 'matchCount', r.match_count,
                                                     'criteriaCount', r.criteria_count, 'isNew', r.is_new,
                                                     'matchedWords', r.matched_words)::jsonb
                                   || CASE WHEN r.ai_read IS NOT NULL THEN jsonb_build_object('aiRead', r.ai_read) ELSE '{}'::jsonb END)
                           ORDER BY r.rn)
                    FROM r
                    JOIN public.tender_notices n ON n.id = r.notice_id
                    CROSS JOIN LATERAL app.deadline_chip(n.submission_deadline, n.submission_deadline IS NULL OR n.submission_deadline > now()) ch) AS list`,
    params: (i) => [i.scope, i.sort, i.natures, i.newOnly, i.dueWeek, i.alertId, i.aiOnly, i.limit, i.offset],
    guard: VIEW,
    map: (rows) => ({
      rows: (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as never,
      total: Number(rows[0]?.total ?? 0),
      hasProfile: bool(rows[0]?.has_profile),
    }),
  }),

  registerOp(marchesRecoGet, {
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
                   'followedTenderId', (SELECT t.id FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.notice_id = n.id)) AS notice,
                 app.tender_recommendation(n.id) AS reco,
                 EXISTS (SELECT 1 FROM public.tender_reco_profiles p WHERE p.company_id = app.current_company_id()) AS has_profile
            FROM public.tender_notices n
            CROSS JOIN LATERAL app.deadline_chip(n.submission_deadline, n.submission_deadline IS NULL OR n.submission_deadline > now()) ch
           WHERE n.id = $1 AND EXISTS (SELECT 1 FROM g)`,
    params: (i) => [i.noticeId],
    guard: VIEW,
    map: (rows) => {
      if (rows.length === 0) throw new ApiError(404, 'not_found');
      return { notice: rows[0]!.notice as never, reco: rows[0]!.reco as never, hasProfile: bool(rows[0]!.has_profile) };
    },
  }),

  registerOp(marchesRecoMark, {
    sql: `SELECT app.reco_notice_mark($1, $2, $3, $4)`,
    params: (i) => [i.noticeId, i.mark, i.reason, i.note],
    guard: MANAGE,
    map: ok,
  }),

  registerOp(marchesRecoUnmark, {
    sql: `SELECT app.reco_notice_unmark($1)`,
    params: (i) => [i.noticeId],
    guard: MANAGE,
    map: ok,
  }),

  registerOp(marchesRecoPaperAlerts, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_paper_alerts() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoCapacity, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_capacity() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoDigest, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_reco_digest() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),
  registerOp(marchesRecoSeen, {
    sql: `SELECT app.reco_seen() AS prev`,
    params: () => [],
    guard: VIEW,
    map: (rows) => ({ previousVisitLocal: strOrNull(rows[0]?.prev) }),
  }),

  registerOp(marchesRecoSimilar, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          r AS MATERIALIZED (SELECT x.* FROM app.tender_recommendation_similar($1) x WHERE EXISTS (SELECT 1 FROM g))
          SELECT (SELECT json_agg(json_build_object(
                           'id', n.id, 'procedure', n.procedure, 'nature', n.nature, 'reference', n.reference, 'object', n.object,
                           'buyerName', n.buyer_name, 'buyerDisplayName', n.buyer_display_name, 'place', n.place, 'estimateCentimes', n.estimate_centimes,
                           'cautionCentimes', n.caution_centimes, 'qualificationText', n.qualification_text,
                           'submissionDeadline', n.submission_deadline, 'submissionDeadlineLocal', app.casablanca_local(n.submission_deadline),
                           'daysLeft', ch.days_left, 'deadlineChip', ch.chip,
                           'siteVisitLocal', app.casablanca_local(n.site_visit_at), 'openingLocal', app.casablanca_local(n.opening_at),
                           'portalUrl', n.official_url, 'readAt', n.read_at, 'readAtLocal', app.casablanca_local(n.read_at), 'rereadAtLocal', app.casablanca_local(n.reread_at),
                           'parseStatus', n.parse_status, 'missingFields', to_json(n.missing_fields),
                           'followedTenderId', (SELECT t.id FROM public.tenders t WHERE t.company_id = app.current_company_id() AND t.notice_id = n.id),
                           'reco', json_build_object('status', r.status, 'tier', r.tier, 'score', r.score, 'confidence', r.confidence,
                                                     'knownPct', r.known_pct, 'mark', r.mark, 'topReasons', r.top_reasons,
                                                     'setAside', r.set_aside, 'matchCount', r.match_count,
                                                     'criteriaCount', r.criteria_count, 'isNew', r.is_new,
                                                     'matchedWords', r.matched_words)::jsonb
                                   || CASE WHEN r.ai_read IS NOT NULL THEN jsonb_build_object('aiRead', r.ai_read) ELSE '{}'::jsonb END,
                           'sharedWords', to_json(r.shared_words))
                           ORDER BY r.rn)
                    FROM r
                    JOIN public.tender_notices n ON n.id = r.notice_id
                    CROSS JOIN LATERAL app.deadline_chip(n.submission_deadline, n.submission_deadline IS NULL OR n.submission_deadline > now()) ch) AS list`,
    params: (i) => [i.noticeId],
    guard: VIEW,
    map: (rows) => ({ rows: (Array.isArray(rows[0]?.list) ? rows[0]!.list : []) as never }),
  }),

  // Alertes: personal saved searches (the database filters on the caller's company AND person).
  registerOp(marchesRecoAlertsList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.reco_alerts_list() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  // The region's place names come from the contract's constant (reco-geo.ts); unknown region -> NULL
  // -> 400 invalid_event in the database.
  registerOp(marchesRecoAlertSave, {
    sql: `SELECT app.reco_alert_save_once($1, $2, $3::jsonb, $4::text[]) AS id`,
    params: (i) => [
      i.clientEventId,
      i.alertId,
      JSON.stringify({
        label: i.fields.label,
        words: i.fields.words,
        region_code: i.fields.regionCode,
        natures: i.fields.natures,
        estimate_min_centimes: i.fields.estimateMinCentimes,
        estimate_max_centimes: i.fields.estimateMaxCentimes,
      }),
      i.fields.regionCode === null ? null : (RECO_REGIONS.find((r) => r.code === i.fields.regionCode)?.places.map((p) => p.name) ?? null),
    ],
    guard: VIEW,
    map: (rows) => ({ id: String(rows[0]?.id) }),
  }),

  registerOp(marchesRecoAlertDelete, {
    sql: `SELECT app.reco_alert_delete($1)`,
    params: (i) => [i.alertId],
    guard: VIEW,
    map: ok,
  }),

  registerOp(marchesRecoAlertOpen, {
    sql: `SELECT app.reco_alert_open($1)`,
    params: (i) => [i.alertId],
    guard: VIEW,
    map: ok,
  }),

  // Analyse (0181, R3): old results, win / loss patterns, price position. Readable with tenders.view (Q3).
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset, $8 limit.
  registerOp(marchesRecoHistoryList, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok),
          base AS (
            SELECT x.* FROM public.tender_history_entries x
             WHERE EXISTS (SELECT 1 FROM g) AND x.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['gagne', 'perdu']) OR x.result = ANY ($1::text[]))
               AND (NOT ($1::text[] && ARRAY['travaux', 'fournitures', 'services']) OR x.nature = ANY ($1::text[]))
               AND ($3::text IS NULL
                    OR ($3::text = 'words' AND strpos(lower(x.object), lower($4::text)) > 0)
                    OR ($3::text = 'buyer' AND strpos(lower(x.buyer_name), lower($4::text)) > 0)
                    OR ($3::text = 'reference' AND strpos(lower(x.reference), lower($4::text)) > 0))
          ),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'decided' AND $6::text = 'asc' THEN b.decided_on END ASC,
                     CASE WHEN $5::text = 'decided' AND $6::text = 'desc' THEN b.decided_on END DESC,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'asc' THEN b.estimate_centimes END ASC NULLS LAST,
                     CASE WHEN $5::text = 'estimate' AND $6::text = 'desc' THEN b.estimate_centimes END DESC NULLS LAST,
                     b.created_at DESC, b.id) AS rn
              FROM base b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM base) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'decidedOn', to_char(r.decided_on, 'YYYY-MM-DD'), 'nature', r.nature, 'procedure', r.procedure,
                           'reference', r.reference, 'buyerName', r.buyer_name, 'buyerType', r.buyer_type, 'place', r.place, 'object', r.object,
                           'estimateCentimes', r.estimate_centimes, 'ourAmountCentimes', r.our_amount_centimes,
                           'winningAmountCentimes', r.winning_amount_centimes, 'amountsBasis', r.amounts_basis, 'result', r.result,
                           'ourRank', r.our_rank, 'note', r.note, 'createdAtLocal', app.casablanca_local(r.created_at))
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', y.gkey, 'label', y.gkey, 'count', y.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY y.gkey)
                    FROM (SELECT CASE $2::text WHEN 'result' THEN b.result WHEN 'nature' THEN b.nature END AS gkey, count(*)::int AS n
                            FROM base b WHERE $2::text IS NOT NULL GROUP BY 1) y) AS groups`,
    params: (i) => [i.filters, i.groupBy, i.search?.field ?? null, i.search?.text ?? null, i.sort.field, i.sort.dir, i.offset, i.limit],
    guard: VIEW,
    map: pageOf,
  }),

  registerOp(marchesRecoHistorySave, {
    sql: `SELECT app.tender_history_save_once($1, $2, $3::jsonb) AS id`,
    params: (i) => [i.clientEventId, i.entryId, JSON.stringify(historyJson(i.fields))],
    guard: MANAGE,
    map: (rows) => ({ id: String(rows[0]?.id) }),
  }),

  registerOp(marchesRecoHistoryImport, {
    sql: `SELECT app.tender_history_import_once($1, $2::jsonb) AS n`,
    params: (i) => [i.clientEventId, JSON.stringify(i.rows.map(historyJson))],
    guard: MANAGE,
    map: (rows) => ({ count: Number(rows[0]?.n) }),
  }),

  registerOp(marchesRecoHistoryDelete, {
    sql: `SELECT app.tender_history_delete($1)`,
    params: (i) => [i.entryId],
    guard: MANAGE,
    map: ok,
  }),

  registerOp(marchesRecoPatterns, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_patterns() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoPricePosition, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_price_position() AS v FROM g`,
    params: () => [],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  // ---- Analyse, the full picture (1626) ---------------------------------------------------------
  registerOp(marchesRecoOverview, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_overview($1::int, $2::text) AS v FROM g`,
    params: (i) => [i.months, i.nature],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoMarket, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('tenders.view') AS ok)
          SELECT app.marches_market($1::int, $2::text, $3::jsonb) AS v FROM g`,
    params: (i) => [i.months, i.nature, JSON.stringify(RECO_REGION_WORDS)],
    guard: VIEW,
    map: (rows) => rows[0]!.v as never,
  }),

  registerOp(marchesRecoContracts, {
    sql: `WITH g AS MATERIALIZED (SELECT app.require_permission('contracts.view') AS ok)
          SELECT app.marches_contracts_overview() AS v FROM g`,
    params: () => [],
    guard: { permission: 'contracts.view' },
    map: (rows) => rows[0]!.v as never,
  }),
];

/** One old result as the database function reads it (snake_case keys). */
function historyJson(f: {
  decidedOn: string; nature: string; procedure: string | null; reference: string | null; buyerName: string; buyerType: string | null;
  place: string | null; object: string; estimateCentimes: number | null; ourAmountCentimes: number | null; winningAmountCentimes: number | null;
  amountsBasis: string; result: string; ourRank: number | null; note: string | null;
}) {
  return {
    decided_on: f.decidedOn, nature: f.nature, procedure: f.procedure, reference: f.reference, buyer_name: f.buyerName,
    buyer_type: f.buyerType, place: f.place, object: f.object, estimate_centimes: f.estimateCentimes,
    our_amount_centimes: f.ourAmountCentimes, winning_amount_centimes: f.winningAmountCentimes, amounts_basis: f.amountsBasis,
    result: f.result, our_rank: f.ourRank, note: f.note,
  };
}
