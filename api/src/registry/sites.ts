// Chantiers (0078 / 0079, plan 2026-11-18-plan-construction.md slice C1). Reads are fixed SELECTs on
// the site tables under row security (app.can_see_site: owner, sites.view_all, or a member of the
// site), with the app permission checked once in a CTE; writes are one app.* definer call each (they
// check the permission first, then the row rule: not visible -> not_found). Declared guards are what
// the matrix test (setup-ops) sees for its sample bodies. site_requests.list / get are open to every
// member (the shop phone of a site included): the row rule alone decides which rows come back.
// No price is read here: the lot's planned amount goes through app.lot_planned_amount (costs.view).
import {
  chantiersAggregate,
  chantiersAssignLot,
  chantiersCostsByLot,
  chantiersCreate,
  chantiersGet,
  chantiersList,
  chantiersProgress,
  chantiersSetMembers,
  chantiersUpdate,
  projectLotsList,
  projectLotsSave,
  projectLotsSetProgress,
  siteRequestsDecide,
  siteRequestsDraft,
  siteRequestsGet,
  siteRequestsList,
  siteRequestsToPurchaseOrder,
  siteRequestsToTransfer,
  siteStockCancelDirectReceipt,
  siteStockCount,
  siteStockUse,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok, pageOf, snakeKeys } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;
const linesJson = (lines: readonly Record<string, unknown>[]): string => JSON.stringify(lines.map((l) => snakeKeys(l)));

export const SITES_ENTRIES = [
  // ---- chantiers ----------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 / $10 open one group.
  registerOp(chantiersList, {
    sql: `WITH g AS (SELECT app.require_permission('sites.view') AS ok),
          base AS (
            SELECT c.project_id, c.company_id, p.number, p.year, p.name, p.status::text AS project_status, c.city, c.address, c.archived,
                   l.site_mode, c.site_location_id, c.site_chief_employee_id, e.display_name AS chief_name, c.planned_start, c.planned_end,
                   (SELECT m.role FROM public.chantier_members m
                     WHERE m.company_id = c.company_id AND m.project_id = c.project_id AND m.user_id = app.current_user_id()) AS my_role
              FROM public.chantiers c
              JOIN public.projects p ON p.company_id = c.company_id AND p.id = c.project_id
              LEFT JOIN public.locations l ON l.company_id = c.company_id AND l.id = c.site_location_id
              LEFT JOIN public.employees e ON e.company_id = c.company_id AND e.id = c.site_chief_employee_id
             WHERE c.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['active', 'ongoing', 'draft', 'closed', 'archived'])
                    OR ('active' = ANY ($1::text[]) AND NOT c.archived) OR ('archived' = ANY ($1::text[]) AND c.archived)
                    OR (NOT c.archived AND (('ongoing' = ANY ($1::text[]) AND p.status = 'accepted')
                        OR ('draft' = ANY ($1::text[]) AND p.status = 'draft') OR ('closed' = ANY ($1::text[]) AND p.status = 'closed'))))
               AND (NOT 'mine' = ANY ($1::text[]) OR EXISTS (
                     SELECT 1 FROM public.chantier_members m
                      WHERE m.company_id = c.company_id AND m.project_id = c.project_id AND m.user_id = app.current_user_id()))
               AND ($3::text IS NULL
                    OR ($3::text = 'name' AND strpos(lower(p.name), lower($4::text)) > 0)
                    OR ($3::text = 'city' AND strpos(lower(c.city), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'city' THEN nullif(b.city, '') WHEN 'status' THEN b.project_status END AS gkey
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT f.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN f.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN f.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN f.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN f.number END DESC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(f.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(f.name) END DESC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'asc' THEN lower(f.city) END ASC,
                     CASE WHEN $5::text = 'city' AND $6::text = 'desc' THEN lower(f.city) END DESC,
                     CASE WHEN $5::text = 'planned_start' AND $6::text = 'asc' THEN f.planned_start END ASC NULLS LAST,
                     CASE WHEN $5::text = 'planned_start' AND $6::text = 'desc' THEN f.planned_start END DESC NULLS LAST,
                     f.year DESC, f.number DESC, f.project_id) AS rn
              FROM filtered f
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'projectId', r.project_id, 'number', r.number, 'year', r.year, 'name', r.name, 'projectStatus', r.project_status,
                           'city', r.city, 'address', r.address, 'archived', r.archived, 'siteMode', r.site_mode,
                           'siteLocationId', r.site_location_id, 'siteChiefEmployeeId', r.site_chief_employee_id, 'siteChiefName', r.chief_name,
                           'myRole', r.my_role,
                           'memberCount', (SELECT count(*)::int FROM public.chantier_members m WHERE m.company_id = r.company_id AND m.project_id = r.project_id),
                           'plannedStart', r.planned_start, 'plannedEnd', r.planned_end,
                           'progressBp', (SELECT pr.physical_bp FROM app.chantier_progress(r.project_id) pr),
                           'openRequests', (SELECT count(*)::int FROM public.site_requests q
                                             WHERE q.company_id = r.company_id AND q.project_id = r.project_id AND q.status = 'demande'))
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.gkey, 'count', x.n, 'htCentimes', NULL, 'ttcCentimes', NULL)
                                  ORDER BY x.gkey NULLS LAST)
                    FROM (SELECT k.gkey, count(*)::int AS n FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups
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
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: { permission: 'sites.view' },
    map: pageOf,
  }),

  registerOp(chantiersAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('sites.view') AS ok),
          base AS (
            SELECT CASE $1::text WHEN 'city' THEN nullif(c.city, '') WHEN 'status' THEN p.status::text WHEN 'site_mode' THEN l.site_mode END AS gkey
              FROM public.chantiers c
              JOIN public.projects p ON p.company_id = c.company_id AND p.id = c.project_id
              LEFT JOIN public.locations l ON l.company_id = c.company_id AND l.id = c.site_location_id
             WHERE c.company_id = app.current_company_id()
               AND (NOT ($2::text[] && ARRAY['active', 'ongoing', 'draft', 'closed', 'archived'])
                    OR ('active' = ANY ($2::text[]) AND NOT c.archived) OR ('archived' = ANY ($2::text[]) AND c.archived)
                    OR (NOT c.archived AND (('ongoing' = ANY ($2::text[]) AND p.status = 'accepted')
                        OR ('draft' = ANY ($2::text[]) AND p.status = 'draft') OR ('closed' = ANY ($2::text[]) AND p.status = 'closed'))))
               AND (NOT 'mine' = ANY ($2::text[]) OR EXISTS (
                     SELECT 1 FROM public.chantier_members m
                      WHERE m.company_id = c.company_id AND m.project_id = c.project_id AND m.user_id = app.current_user_id()))
               AND ($3::text IS NULL
                    OR ($3::text = 'name' AND strpos(lower(p.name), lower($4::text)) > 0)
                    OR ($3::text = 'city' AND strpos(lower(c.city), lower($4::text)) > 0))
          )
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM base) AS total,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.gkey, 'count', x.n) ORDER BY x.gkey NULLS LAST)
                    FROM (SELECT b.gkey, count(*)::int AS n FROM base b GROUP BY b.gkey) x) AS groups
            FROM g`,
    params: (i) => [i.rows, [...new Set(i.filters)], i.search?.field ?? null, i.search?.text ?? null],
    guard: { permission: 'sites.view' },
    map: (rows) => ({ total: Number(col(rows, 'total') ?? 0), groups: arr(rows, 'groups') }),
  }),

  registerOp(chantiersGet, {
    sql: `WITH g AS (SELECT app.require_permission('sites.view') AS ok),
          c AS (SELECT x.* FROM public.chantiers x WHERE x.company_id = app.current_company_id() AND x.project_id = $1::uuid)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_build_object(
                           'projectId', c.project_id, 'number', p.number, 'year', p.year, 'name', p.name, 'projectStatus', p.status,
                           'city', c.city, 'address', c.address, 'archived', c.archived, 'siteMode', l.site_mode,
                           'siteLocationId', c.site_location_id, 'siteChiefEmployeeId', c.site_chief_employee_id, 'siteChiefName', e.display_name,
                           'myRole', (SELECT m.role FROM public.chantier_members m
                                       WHERE m.company_id = c.company_id AND m.project_id = c.project_id AND m.user_id = app.current_user_id()),
                           'memberCount', (SELECT count(*)::int FROM public.chantier_members m WHERE m.company_id = c.company_id AND m.project_id = c.project_id),
                           'plannedStart', c.planned_start, 'plannedEnd', c.planned_end,
                           'progressBp', pr.physical_bp,
                           'openRequests', (SELECT count(*)::int FROM public.site_requests q
                                             WHERE q.company_id = c.company_id AND q.project_id = c.project_id AND q.status = 'demande'),
                           'region', c.region, 'latitude', c.latitude, 'longitude', c.longitude, 'clientContact', c.client_contact,
                           'architect', c.architect, 'designOffice', c.design_office, 'controlOffice', c.control_office,
                           'safetyOfficer', c.safety_officer, 'progressMode', c.progress_mode, 'driveFolderId', c.drive_folder_id,
                           'createdAt', c.created_at,
                           'members', coalesce((SELECT json_agg(json_build_object('userId', m.user_id, 'displayName', u.display_name, 'role', m.role)
                                                               ORDER BY m.role, lower(coalesce(u.display_name, '')), m.user_id)
                                                  FROM public.chantier_members m LEFT JOIN public.users u ON u.id = m.user_id
                                                 WHERE m.company_id = c.company_id AND m.project_id = c.project_id), '[]'::json),
                           'lots', coalesce((SELECT json_agg(json_build_object(
                                                      'id', lt.id, 'no', lt.no, 'name', lt.name, 'position', lt.position,
                                                      'plannedAmountCentimes', app.lot_planned_amount(lt.id),
                                                      'progressBp', lt.progress_bp, 'progressAt', lt.progress_at)
                                                    ORDER BY lt.position, lt.no)
                                               FROM public.project_lots lt WHERE lt.company_id = c.company_id AND lt.project_id = c.project_id), '[]'::json),
                           'progress', json_build_object('physicalBp', pr.physical_bp, 'financialBp', pr.financial_bp, 'physicalSource', pr.physical_source))
                    FROM c
                    JOIN public.projects p ON p.company_id = c.company_id AND p.id = c.project_id
                    LEFT JOIN public.locations l ON l.company_id = c.company_id AND l.id = c.site_location_id
                    LEFT JOIN public.employees e ON e.company_id = c.company_id AND e.id = c.site_chief_employee_id
                    CROSS JOIN LATERAL app.chantier_progress(c.project_id) pr) AS chantier
            FROM g`,
    params: (i) => [i.projectId],
    guard: { permission: 'sites.view' },
    map: (rows) => col(rows, 'chantier') as never,
  }),

  registerOp(chantiersCreate, {
    sql: `SELECT app.create_chantier_once($1, $2, $3, $4, $5::jsonb, $6, $7::text[])::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.name, i.photoPath, jsonOf(i.details), i.siteMode, i.lots],
    guard: { permission: 'sites.manage' },
    map: idOf,
  }),
  registerOp(chantiersUpdate, {
    sql: `SELECT app.update_chantier($1, $2::jsonb)`,
    params: (i) => [i.projectId, jsonOf(i.fields)],
    guard: { permission: 'sites.manage' },
    map: ok,
  }),
  registerOp(chantiersSetMembers, {
    sql: `SELECT app.set_chantier_members($1, $2::jsonb)`,
    params: (i) => [i.projectId, linesJson(i.members)],
    guard: { permission: 'sites.manage' },
    map: ok,
  }),
  registerOp(chantiersProgress, {
    sql: `SELECT pr.physical_bp, pr.financial_bp, pr.physical_source FROM app.chantier_progress($1) pr`,
    params: (i) => [i.projectId],
    guard: { permission: 'sites.view' },
    map: (rows) => ({
      physicalBp: (col(rows, 'physical_bp') as number | null) ?? null,
      financialBp: (col(rows, 'financial_bp') as number | null) ?? null,
      physicalSource: (col(rows, 'physical_source') as 'lots' | 'bordereau' | null) ?? null,
    }),
  }),
  registerOp(chantiersCostsByLot, {
    sql: `SELECT app.chantier_costs_by_lot($1, $2) AS costs`,
    params: (i) => [i.projectId, i.includeAssignable ?? false],
    guard: { permission: 'costs.view' },
    map: (rows) => col(rows, 'costs') as never,
  }),
  registerOp(chantiersAssignLot, {
    sql: `SELECT app.assign_cost_lot($1, $2, $3, $4)`,
    params: (i) => [i.projectId, i.source, i.sourceId, i.lotId],
    guard: { permission: 'sites.manage' },
    map: ok,
  }),

  // ---- lots ---------------------------------------------------------------------------------------
  registerOp(projectLotsList, {
    sql: `WITH g AS (SELECT app.require_permission('sites.view') AS ok)
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object(
                           'id', lt.id, 'no', lt.no, 'name', lt.name, 'position', lt.position,
                           'plannedAmountCentimes', app.lot_planned_amount(lt.id),
                           'progressBp', lt.progress_bp, 'progressAt', lt.progress_at)
                         ORDER BY lt.position, lt.no)
                    FROM public.project_lots lt WHERE lt.company_id = app.current_company_id() AND lt.project_id = $1::uuid) AS list
            FROM g`,
    params: (i) => [i.projectId],
    guard: { permission: 'sites.view' },
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(projectLotsSave, {
    sql: `SELECT app.save_project_lot($1, $2::jsonb)::text AS id`,
    params: (i) => [i.projectId, jsonOf({ id: i.id ?? undefined, name: i.name, position: i.position, plannedAmountCentimes: i.plannedAmountCentimes })],
    guard: { permission: 'sites.manage' },
    map: idOf,
  }),
  registerOp(projectLotsSetProgress, {
    sql: `SELECT app.set_lot_progress($1, $2)`,
    params: (i) => [i.lotId, i.progressBp],
    // sites.manage, or a chef / conducteur member: the sample lot sits on a site the template roles
    // are not members of, so the matrix sees sites.manage.
    guard: { permission: 'sites.manage' },
    map: ok,
  }),

  // ---- material requests --------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 / $10 open one group, $11 projectId.
  registerOp(siteRequestsList, {
    sql: `WITH base AS (
            SELECT r.id, r.company_id, r.number, r.year, r.project_id, p.name AS project_name, r.status, r.asked_by, u.display_name AS asked_by_name,
                   r.needed_on, r.note, r.purchase_order_id, r.created_at, r.decided_at,
                   (SELECT count(*)::int FROM public.site_request_lines x WHERE x.company_id = r.company_id AND x.request_id = r.id) AS line_count
              FROM public.site_requests r
              JOIN public.projects p ON p.company_id = r.company_id AND p.id = r.project_id
              LEFT JOIN public.users u ON u.id = r.asked_by
             WHERE r.company_id = app.current_company_id()
               AND ($11::uuid IS NULL OR r.project_id = $11::uuid)
               AND (NOT ($1::text[] && ARRAY['demande', 'commande', 'transfere', 'refuse']) OR r.status = ANY ($1::text[]))
               AND (NOT 'mine' = ANY ($1::text[]) OR r.asked_by = app.current_user_id())
               AND ($3::text IS NULL
                    OR ($3::text = 'project' AND strpos(lower(p.name), lower($4::text)) > 0)
                    OR ($3::text = 'text' AND EXISTS (
                          SELECT 1 FROM public.site_request_lines x LEFT JOIN public.items i ON i.company_id = x.company_id AND i.id = x.item_id
                           WHERE x.company_id = r.company_id AND x.request_id = r.id
                             AND (strpos(lower(x.text), lower($4::text)) > 0 OR strpos(lower(coalesce(i.name, '')), lower($4::text)) > 0))))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'status' THEN b.status WHEN 'project' THEN b.project_id::text END AS gkey,
                        CASE $2::text WHEN 'status' THEN b.status WHEN 'project' THEN b.project_name END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $9::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $10::text)),
          ranked AS (
            SELECT f.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'date' AND $6::text = 'asc' THEN f.created_at END ASC,
                     CASE WHEN $5::text = 'date' AND $6::text = 'desc' THEN f.created_at END DESC,
                     CASE WHEN $5::text = 'needed_on' AND $6::text = 'asc' THEN f.needed_on END ASC NULLS LAST,
                     CASE WHEN $5::text = 'needed_on' AND $6::text = 'desc' THEN f.needed_on END DESC NULLS LAST,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN f.year END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN f.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN f.year END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN f.number END DESC,
                     f.created_at DESC, f.id) AS rn
              FROM filtered f
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year,
                           'displayNumber', 'DM-' || r.year || '-' || lpad(r.number::text, 4, '0'),
                           'projectId', r.project_id, 'projectName', r.project_name, 'status', r.status,
                           'askedBy', r.asked_by, 'askedByName', r.asked_by_name, 'neededOn', r.needed_on, 'note', r.note,
                           'lineCount', r.line_count, 'purchaseOrderId', r.purchase_order_id, 'createdAt', r.created_at, 'decidedAt', r.decided_at)
                         ORDER BY r.rn)
                    FROM page r) AS list,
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
      i.projectId,
    ],
    guard: 'member',
    map: pageOf,
  }),

  registerOp(siteRequestsGet, {
    sql: `SELECT json_build_object(
                   'id', r.id, 'number', r.number, 'year', r.year,
                   'displayNumber', 'DM-' || r.year || '-' || lpad(r.number::text, 4, '0'),
                   'projectId', r.project_id, 'projectName', p.name, 'status', r.status,
                   'askedBy', r.asked_by, 'askedByName', u.display_name, 'neededOn', r.needed_on, 'note', r.note,
                   'lineCount', (SELECT count(*)::int FROM public.site_request_lines x WHERE x.company_id = r.company_id AND x.request_id = r.id),
                   'purchaseOrderId', r.purchase_order_id, 'createdAt', r.created_at, 'decidedAt', r.decided_at,
                   'decisionNote', r.decision_note, 'decidedByName', d.display_name, 'transferIds', to_json(r.transfer_ids),
                   'lines', coalesce((SELECT json_agg(json_build_object(
                                               'position', x.position, 'itemId', x.item_id, 'itemName', i.name, 'text', x.text,
                                               'photoPath', x.photo_path, 'qty', x.qty::text, 'unitId', x.unit_id, 'unitCode', un.code)
                                             ORDER BY x.position)
                                        FROM public.site_request_lines x
                                        LEFT JOIN public.items i ON i.company_id = x.company_id AND i.id = x.item_id
                                        LEFT JOIN public.units un ON un.company_id = x.company_id AND un.id = x.unit_id
                                       WHERE x.company_id = r.company_id AND x.request_id = r.id), '[]'::json)) AS request
            FROM public.site_requests r
            JOIN public.projects p ON p.company_id = r.company_id AND p.id = r.project_id
            LEFT JOIN public.users u ON u.id = r.asked_by
            LEFT JOIN public.users d ON d.id = r.decided_by
           WHERE r.company_id = app.current_company_id() AND r.id = $1::uuid`,
    params: (i) => [i.requestId],
    guard: 'member',
    map: (rows) => col(rows, 'request') as never,
  }),

  registerOp(siteRequestsDraft, {
    sql: `SELECT app.draft_site_request_once($1, $2, $3::date, $4, $5::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.neededOn, i.note, linesJson(i.lines)],
    guard: { permission: 'site_requests.draft' },
    map: idOf,
  }),
  registerOp(siteRequestsDecide, {
    sql: `SELECT app.refuse_site_request($1, $2)`,
    params: (i) => [i.requestId, i.note],
    guard: { permission: 'sites.manage' },
    map: ok,
  }),
  registerOp(siteRequestsToPurchaseOrder, {
    sql: `SELECT app.site_request_to_po_once($1, $2, $3, $4::jsonb, $5::date)::text AS id`,
    params: (i) => [i.clientEventId, i.requestId, i.supplierId, linesJson(i.lines), i.expectedDate],
    guard: { permission: 'purchases.manage' },
    map: idOf,
  }),
  registerOp(siteRequestsToTransfer, {
    sql: `SELECT app.site_request_to_transfer_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.requestId, i.fromLocationId, linesJson(i.lines)],
    guard: { permission: 'stock.post' },
    map: idOf,
  }),

  // ---- site store ---------------------------------------------------------------------------------
  registerOp(siteStockUse, {
    sql: `SELECT app.site_stock_use_once($1, $2, $3, $4, $5)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.itemId, i.batchId, i.qtyBase],
    guard: { permission: 'stock.post' },
    map: idOf,
  }),
  registerOp(siteStockCount, {
    sql: `SELECT app.site_stock_count_once($1, $2, $3, $4, $5, $6::numeric)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.itemId, i.batchId, i.countedQtyBase, i.seenQtyBase ?? null],
    guard: { permission: 'stock.post' },
    map: (rows) => ({ movementId: (col(rows, 'id') as string | null) ?? null }),
  }),
  // 0104: the uses of a direct-store receipt reversed and the receipt cancelled, one transaction.
  // The database checks stock.correct AND purchases.post (the declared guard is the rarer one: only
  // the owner holds stock.correct among the templates, 0037).
  registerOp(siteStockCancelDirectReceipt, {
    sql: `SELECT app.cancel_direct_receipt_once($1, $2, $3)::text AS id`,
    params: (i) => [i.clientEventId, i.receiptId, i.reason],
    guard: { permission: 'stock.correct' },
    map: idOf,
  }),
];
