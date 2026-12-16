// CRM (0145, plan 2026-11-18-plan-new-apps.md §5). Reads are fixed SELECTs under row security: a card
// is readable with crm.view AND (crm.view_all OR the caller is its salesperson or its author); stages,
// tags and lost reasons with crm.view. The filter / search rule of the list and of the board's column
// sums is ONE SQL function (app._opportunity_list_match), so the two cannot drift apart. Activity states
// come from app.crm_activities() (definer: record_activities is closed to app_user; it answers only for
// visible cards). The customer name follows the customers policy (partners.view, else null). Linked
// quotes are read only with sales.view. Writes are one app.* call each; the database checks crm.manage,
// the row rule and (Nouveau devis) sales.manage.
import {
  crmLostReasonsList,
  crmLostReasonsSave,
  crmStagesList,
  crmStagesReorder,
  crmStagesSave,
  crmTagsList,
  crmTagsSave,
  opportunitiesAggregate,
  opportunitiesArchive,
  opportunitiesCreate,
  opportunitiesCreateQuote,
  opportunitiesGet,
  opportunitiesRemind,
  opportunitiesList,
  opportunitiesMarkLost,
  opportunitiesMarkWon,
  opportunitiesReopen,
  opportunitiesSetStage,
  opportunitiesUpdate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok, pageOf } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;

const VIEW = { permission: 'crm.view' } as const;
const MANAGE = { permission: 'crm.manage' } as const;
const CONFIGURE = { permission: 'crm.configure' } as const;

export const CRM_ENTRIES = [
  // ---- cards --------------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 tagId, $10 stageId, $11 / $12 open one group.
  registerOp(opportunitiesList, {
    sql: `WITH g AS (SELECT app.require_permission('crm.view') AS ok),
          acts AS MATERIALIZED (SELECT * FROM app.crm_activities()),
          base AS (
            SELECT o.id, o.name, o.customer_id, cu.name AS customer_name, o.contact_name, o.partner_name, o.phone, o.email, o.city,
                   o.expected_revenue_centimes, o.probability_bp, o.stage_id, s.name AS stage_name, s.position AS stage_position,
                   o.salesperson_user_id, u.display_name AS salesperson_name, o.priority, o.expected_close, o.source, o.state,
                   o.lost_reason_id, r.name AS lost_reason_name, o.archived, o.position, o.created_at,
                   coalesce(a.activity_state, 'none') AS activity_state, a.next_summary, a.next_due, a.next_type, coalesce(a.mine, false) AS act_mine
              FROM public.opportunities o
              JOIN public.crm_stages s ON s.company_id = o.company_id AND s.id = o.stage_id
              LEFT JOIN public.customers cu ON cu.company_id = o.company_id AND cu.id = o.customer_id
              LEFT JOIN public.users u ON u.id = o.salesperson_user_id
              LEFT JOIN public.crm_lost_reasons r ON r.company_id = o.company_id AND r.id = o.lost_reason_id
              LEFT JOIN acts a ON a.opportunity_id = o.id
             WHERE o.company_id = app.current_company_id()
               AND app._opportunity_list_match($1::text[], $3::text, $4::text, $9::uuid, o.id, o.name, o.contact_name, o.partner_name,
                                               o.email, o.phone, cu.name, o.salesperson_user_id, o.state, o.archived, a.activity_state, a.mine)
               AND ($10::uuid IS NULL OR o.stage_id = $10::uuid)
          ),
          keyed AS (
            SELECT b.*,
                   CASE $2::text WHEN 'stage' THEN b.stage_id::text WHEN 'salesperson' THEN b.salesperson_user_id::text WHEN 'state' THEN b.state
                                 WHEN 'close_month' THEN to_char(b.expected_close, 'YYYY-MM') WHEN 'source' THEN b.source
                                 WHEN 'customer' THEN b.customer_id::text WHEN 'lost_reason' THEN b.lost_reason_id::text
                                 WHEN 'priority' THEN b.priority::text END AS gkey,
                   CASE $2::text WHEN 'stage' THEN b.stage_name WHEN 'salesperson' THEN b.salesperson_name WHEN 'state' THEN b.state
                                 WHEN 'close_month' THEN to_char(b.expected_close, 'YYYY-MM') WHEN 'source' THEN b.source
                                 WHEN 'customer' THEN b.customer_name WHEN 'lost_reason' THEN b.lost_reason_name
                                 WHEN 'priority' THEN b.priority::text END AS glabel,
                   CASE $2::text WHEN 'stage' THEN lpad(b.stage_position::text, 6, '0') || b.stage_id::text
                                 WHEN 'salesperson' THEN lower(b.salesperson_name) WHEN 'customer' THEN lower(b.customer_name)
                                 WHEN 'lost_reason' THEN lower(b.lost_reason_name)
                                 ELSE CASE $2::text WHEN 'state' THEN b.state WHEN 'close_month' THEN to_char(b.expected_close, 'YYYY-MM')
                                                    WHEN 'source' THEN b.source WHEN 'priority' THEN b.priority::text END END AS gsort
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $11::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $12::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'position' AND $6::text = 'asc' THEN b.stage_position END ASC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'asc' THEN b.position END ASC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'desc' THEN b.stage_position END DESC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'desc' THEN b.position END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'expected_revenue' AND $6::text = 'asc' THEN b.expected_revenue_centimes END ASC,
                     CASE WHEN $5::text = 'expected_revenue' AND $6::text = 'desc' THEN b.expected_revenue_centimes END DESC,
                     CASE WHEN $5::text = 'expected_close' AND $6::text = 'asc' THEN b.expected_close END ASC NULLS LAST,
                     CASE WHEN $5::text = 'expected_close' AND $6::text = 'desc' THEN b.expected_close END DESC NULLS LAST,
                     CASE WHEN $5::text = 'next_activity' AND $6::text = 'asc' THEN b.next_due END ASC NULLS LAST,
                     CASE WHEN $5::text = 'next_activity' AND $6::text = 'desc' THEN b.next_due END DESC NULLS LAST,
                     CASE WHEN $5::text = 'priority' AND $6::text = 'asc' THEN b.priority END ASC,
                     CASE WHEN $5::text = 'priority' AND $6::text = 'desc' THEN b.priority END DESC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(b.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(b.name) END DESC,
                     b.id) AS rn
              FROM filtered b
          )
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', coalesce(sum(f.expected_revenue_centimes), 0)::bigint, 'ttcCentimes', NULL)
                    FROM filtered f) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'name', r.name, 'customerId', r.customer_id, 'customerName', r.customer_name,
                           'contactName', r.contact_name, 'partnerName', r.partner_name, 'phone', r.phone, 'email', r.email, 'city', r.city,
                           'expectedRevenueCentimes', r.expected_revenue_centimes, 'probabilityBp', r.probability_bp,
                           'stageId', r.stage_id, 'stageName', r.stage_name, 'salespersonUserId', r.salesperson_user_id,
                           'salespersonName', r.salesperson_name, 'priority', r.priority, 'expectedClose', r.expected_close, 'source', r.source,
                           'state', r.state, 'lostReasonId', r.lost_reason_id, 'lostReasonName', r.lost_reason_name, 'archived', r.archived,
                           'position', r.position,
                           'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.opportunity_tags l WHERE l.opportunity_id = r.id), '[]'::json),
                           'activityState', r.activity_state,
                           'nextActivity', CASE WHEN r.next_due IS NULL THEN NULL
                                                ELSE json_build_object('summary', r.next_summary, 'dueDate', r.next_due, 'typeName', r.next_type) END,
                           'myActivity', r.act_mine, 'createdAt', r.created_at)
                           ORDER BY r.rn)
                    FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.glabel, 'count', x.n, 'htCentimes', x.rev, 'ttcCentimes', NULL)
                                  ORDER BY x.gsort NULLS LAST, x.gkey)
                    FROM (SELECT k.gkey, min(k.glabel) AS glabel, min(k.gsort) AS gsort, count(*)::int AS n,
                                 coalesce(sum(k.expected_revenue_centimes), 0)::bigint AS rev
                            FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups,
                 g.ok IS NULL AS checked
            FROM g`,
    params: (i) => [
      i.filters,
      i.groupBy,
      i.search?.field ?? null,
      i.search?.text ?? null,
      i.sort.field,
      i.sort.dir,
      i.offset,
      i.limit,
      i.tagId,
      i.stageId,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: VIEW,
    map: pageOf,
  }),

  // $1 filters, $2 search field, $3 search text, $4 tagId. Same rule as the list (no stage filter).
  registerOp(opportunitiesAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('crm.view') AS ok),
          acts AS MATERIALIZED (SELECT * FROM app.crm_activities()),
          base AS (
            SELECT o.stage_id, o.expected_revenue_centimes, coalesce(a.activity_state, 'none') AS activity_state
              FROM public.opportunities o
              LEFT JOIN public.customers cu ON cu.company_id = o.company_id AND cu.id = o.customer_id
              LEFT JOIN acts a ON a.opportunity_id = o.id
             WHERE o.company_id = app.current_company_id()
               AND app._opportunity_list_match($1::text[], $2::text, $3::text, $4::uuid, o.id, o.name, o.contact_name, o.partner_name,
                                               o.email, o.phone, cu.name, o.salesperson_user_id, o.state, o.archived, a.activity_state, a.mine)
          ),
          per AS (
            SELECT b.stage_id, count(*)::int AS n, coalesce(sum(b.expected_revenue_centimes), 0)::bigint AS rev,
                   count(*) FILTER (WHERE b.activity_state = 'overdue')::int AS overdue,
                   count(*) FILTER (WHERE b.activity_state = 'today')::int AS today,
                   count(*) FILTER (WHERE b.activity_state = 'planned')::int AS planned,
                   count(*) FILTER (WHERE b.activity_state = 'none')::int AS none
              FROM base b GROUP BY b.stage_id
          )
          SELECT coalesce((SELECT json_agg(json_build_object(
                             'stageId', s.id, 'count', coalesce(p.n, 0), 'expectedRevenueCentimes', coalesce(p.rev, 0),
                             'overdue', coalesce(p.overdue, 0), 'today', coalesce(p.today, 0), 'planned', coalesce(p.planned, 0),
                             'none', coalesce(p.none, 0)) ORDER BY s.position, s.id)
                             FROM public.crm_stages s LEFT JOIN per p ON p.stage_id = s.id
                            WHERE s.company_id = app.current_company_id()), '[]'::json) AS by_stage,
                 (SELECT json_build_object('count', count(*)::int, 'expectedRevenueCentimes', coalesce(sum(b.expected_revenue_centimes), 0)::bigint)
                    FROM base b) AS total,
                 g.ok IS NULL AS checked
            FROM g`,
    params: (i) => [i.filters, i.search?.field ?? null, i.search?.text ?? null, i.tagId],
    guard: VIEW,
    map: (rows) => ({ byStage: arr(rows, 'by_stage'), total: col(rows, 'total') as never }),
  }),

  registerOp(opportunitiesGet, {
    sql: `WITH g AS (SELECT app.require_permission('crm.view') AS ok),
          o AS (
            SELECT o.*, cu.name AS customer_name, s.name AS stage_name, u.display_name AS salesperson_name, r.name AS lost_reason_name,
                   cb.display_name AS created_by_name
              FROM public.opportunities o
              JOIN public.crm_stages s ON s.company_id = o.company_id AND s.id = o.stage_id
              LEFT JOIN public.customers cu ON cu.company_id = o.company_id AND cu.id = o.customer_id
              LEFT JOIN public.users u ON u.id = o.salesperson_user_id
              LEFT JOIN public.users cb ON cb.id = o.created_by
              LEFT JOIN public.crm_lost_reasons r ON r.company_id = o.company_id AND r.id = o.lost_reason_id
             WHERE o.company_id = app.current_company_id() AND o.id = $1::uuid
          ),
          a AS (SELECT x.* FROM app.crm_activities() x WHERE x.opportunity_id = $1::uuid)
          SELECT (SELECT json_build_object(
                    'id', o.id, 'name', o.name, 'customerId', o.customer_id, 'customerName', o.customer_name,
                    'contactName', o.contact_name, 'partnerName', o.partner_name, 'phone', o.phone, 'email', o.email, 'city', o.city,
                    'expectedRevenueCentimes', o.expected_revenue_centimes, 'probabilityBp', o.probability_bp,
                    'stageId', o.stage_id, 'stageName', o.stage_name, 'salespersonUserId', o.salesperson_user_id,
                    'salespersonName', o.salesperson_name, 'priority', o.priority, 'expectedClose', o.expected_close, 'source', o.source,
                    'state', o.state, 'lostReasonId', o.lost_reason_id, 'lostReasonName', o.lost_reason_name, 'archived', o.archived,
                    'position', o.position,
                    'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.opportunity_tags l WHERE l.opportunity_id = o.id), '[]'::json),
                    'activityState', coalesce((SELECT a.activity_state FROM a), 'none'),
                    'nextActivity', (SELECT json_build_object('summary', a.next_summary, 'dueDate', a.next_due, 'typeName', a.next_type) FROM a),
                    'myActivity', coalesce((SELECT a.mine FROM a), false), 'createdAt', o.created_at,
                    'description', o.description, 'lostNote', o.lost_note, 'wonAt', o.won_at, 'lostAt', o.lost_at,
                    'createdByName', o.created_by_name,
                    'quotes', CASE WHEN app.has_permission('sales.view') THEN
                                coalesce((SELECT json_agg(json_build_object(
                                            'id', q.id, 'displayNumber', app._doc_display_number('quote', q.year, q.number), 'status', q.status,
                                            'ttcCentimes', q.ttc_centimes,
                                            'ordered', EXISTS (SELECT 1 FROM public.sales_orders so WHERE so.company_id = q.company_id AND so.quote_id = q.id),
                                            'createdAt', q.created_at) ORDER BY q.created_at DESC, q.id)
                                            FROM public.quotes q WHERE q.company_id = o.company_id AND q.opportunity_id = o.id), '[]'::json) END,
                    'canManage', app.has_permission('crm.manage'),
                    'canCreateQuote', app.has_permission('crm.manage') AND app.has_permission('sales.manage'),
                    'canLinkCustomer', app.has_permission('crm.manage') AND app.has_permission('partners.view'))
                    FROM o) AS opportunity,
                 g.ok IS NULL AS checked
            FROM g`,
    params: (i) => [i.opportunityId],
    guard: VIEW,
    map: (rows) => col(rows, 'opportunity') as never,
  }),

  registerOp(opportunitiesRemind, {
    sql: 'SELECT app.crm_reminder_once($1, $2, $3, $4::date)::text AS id',
    params: i => [i.clientEventId, i.opportunityId, i.activityTypeId, i.dueDate],
    guard: { allOf: ['crm.view', 'chatter.post'] },
    map: idOf,
  }),
  registerOp(opportunitiesCreate, {
    sql: `SELECT app.opportunity_create_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.name,
      i.stageId,
      jsonOf({
        customerId: i.customerId,
        contactName: i.contactName,
        partnerName: i.partnerName,
        phone: i.phone,
        email: i.email,
        city: i.city,
        expectedRevenueCentimes: i.expectedRevenueCentimes,
        probabilityBp: i.probabilityBp,
        salespersonUserId: i.salespersonUserId,
        priority: i.priority,
        expectedClose: i.expectedClose,
        source: i.source,
        description: i.description,
        tagIds: i.tagIds,
      }),
    ],
    guard: MANAGE,
    map: idOf,
  }),
  registerOp(opportunitiesUpdate, {
    sql: `SELECT app.opportunity_update($1, $2::jsonb)`,
    params: (i) => [i.opportunityId, jsonOf(i.fields)],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesSetStage, {
    sql: `SELECT app.opportunity_set_stage($1, $2, $3)`,
    params: (i) => [i.opportunityId, i.stageId, i.afterId],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesMarkWon, {
    sql: `SELECT app.opportunity_mark_won($1)`,
    params: (i) => [i.opportunityId],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesMarkLost, {
    sql: `SELECT app.opportunity_mark_lost($1, $2, $3)`,
    params: (i) => [i.opportunityId, i.lostReasonId, i.note],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesReopen, {
    sql: `SELECT app.opportunity_reopen($1)`,
    params: (i) => [i.opportunityId],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesArchive, {
    sql: `SELECT app.opportunity_archive($1, $2)`,
    params: (i) => [i.opportunityId, i.archived],
    guard: MANAGE,
    map: ok,
  }),
  registerOp(opportunitiesCreateQuote, {
    sql: `SELECT app.opportunity_create_quote_once($1, $2)::text AS id`,
    params: (i) => [i.clientEventId, i.opportunityId],
    guard: MANAGE,
    map: idOf,
  }),

  // ---- stages, lost reasons, tags -----------------------------------------------------------------
  registerOp(crmStagesList, {
    sql: `SELECT json_agg(json_build_object('id', s.id, 'name', s.name, 'position', s.position, 'folded', s.folded, 'isWon', s.is_won)
                          ORDER BY s.position, s.id) FILTER (WHERE s.id IS NOT NULL) AS list, bool_and(g.ok IS NULL) AS checked
            FROM (SELECT app.require_permission('crm.view') AS ok) g
            LEFT JOIN public.crm_stages s ON s.company_id = app.current_company_id()`,
    params: () => [],
    guard: VIEW,
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(crmStagesSave, {
    sql: `SELECT app.crm_stage_save($1, $2, $3, $4)::text AS id`,
    params: (i) => [i.id, i.name, i.folded, i.isWon],
    guard: CONFIGURE,
    map: idOf,
  }),
  registerOp(crmStagesReorder, {
    sql: `SELECT app.crm_stages_reorder($1::uuid[])`,
    params: (i) => [i.stageIds],
    guard: CONFIGURE,
    map: ok,
  }),
  // useCount: the cards the caller may see that carry the reason.
  registerOp(crmLostReasonsList, {
    sql: `SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'active', r.active,
                          'useCount', (SELECT count(*)::int FROM public.opportunities o WHERE o.company_id = r.company_id AND o.lost_reason_id = r.id))
                          ORDER BY lower(r.name), r.id) FILTER (WHERE r.id IS NOT NULL) AS list, bool_and(g.ok IS NULL) AS checked
            FROM (SELECT app.require_permission('crm.view') AS ok) g
            LEFT JOIN public.crm_lost_reasons r ON r.company_id = app.current_company_id()`,
    params: () => [],
    guard: VIEW,
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(crmLostReasonsSave, {
    sql: `SELECT app.crm_lost_reason_save($1, $2, $3)::text AS id`,
    params: (i) => [i.id, i.name, i.active],
    guard: CONFIGURE,
    map: idOf,
  }),
  registerOp(crmTagsList, {
    sql: `SELECT json_agg(json_build_object('id', t.id, 'name', t.name, 'color', t.color) ORDER BY lower(t.name), t.id) FILTER (WHERE t.id IS NOT NULL) AS list, bool_and(g.ok IS NULL) AS checked
            FROM (SELECT app.require_permission('crm.view') AS ok) g
            LEFT JOIN public.crm_tags t ON t.company_id = app.current_company_id()`,
    params: () => [],
    guard: VIEW,
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(crmTagsSave, {
    sql: `SELECT app.crm_tag_save($1, $2, $3)::text AS id`,
    params: (i) => [i.id, i.name, i.color],
    guard: MANAGE,
    map: idOf,
  }),
];
