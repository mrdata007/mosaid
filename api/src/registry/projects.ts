// Projets (0066, plan 2026-11-18-plan-new-apps.md §4 + decision 7). Reads are fixed SELECTs under row
// security: projects, tasks, stages and tags are readable by every member (guard member_no_shop: the
// shop phone is refused by the API); timesheet lines by their policy (own lines; every line with
// timesheets.approve or tasks.manage), checked once in a CTE with timesheets.log. Employee names and
// faces come from app.employee_cards (every member may see faces, as employees.faces); minutes logged
// per task / project from app.task_spent_minutes / app.project_spent_minutes; a line's cost from
// app.timesheet_line_cost (costs.view, else null). Money figures (sheet, cost lines) and the journal
// are app.* definer functions that check their own permission. Writes are one app.* call each.
import {
  PHOTO_PLACEHOLDER_WEB,
  projectsAccept,
  projectsAggregate,
  projectsCancel,
  projectsClose,
  projectsCostLines,
  projectsCreate,
  projectsGet,
  projectsJournal,
  projectsList,
  projectsReopen,
  projectsCollaborators,
  projectsSetCollaborator,
  projectsSetFiling,
  projectsSetCostKind,
  projectsSetHealth,
  projectsSheet,
  projectsUpdate,
  projectTagsList,
  projectTagsSave,
  taskStagesList,
  taskStagesReorder,
  taskStagesSave,
  tasksAggregate,
  tasksArchive,
  tasksAssign,
  tasksCalendar,
  tasksCreate,
  tasksGet,
  tasksList,
  tasksSetStage,
  tasksSetState,
  tasksUpdate,
  timesheetsAggregate,
  timesheetsDeleteDraft,
  timesheetsList,
  timesheetsLog,
  timesheetsUpdate,
  timesheetsValidate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, iso, jsonOf, ok, pageOf, str, strOrNull } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;
const intOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const PROJECTS_ENTRIES = [
  // ---- projects ---------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 tagId, $10 / $11 open one group.
  registerOp(projectsList, {
    // 0250 / 0251: a project seen by NAME only (a reader of its documents, not the details rule) shows
    // only id, number / year, name, status and createdAt; every other field is blanked here, in base, so
    // search, groups and filters cannot reveal it either. 'placeholder:web' = PHOTO_PLACEHOLDER_WEB (no substitution in sql).
    sql: `WITH det AS MATERIALIZED (SELECT v AS id FROM app.visible_projects(false) v),
          base AS (
            SELECT p.id, p.number, p.year, p.name, CASE WHEN dt.id IS NOT NULL THEN p.photo_path ELSE 'placeholder:web' END AS photo_path,
                   p.status::text AS status, CASE WHEN dt.id IS NOT NULL THEN p.health END AS health,
                   CASE WHEN dt.id IS NOT NULL THEN p.filing_state END AS filing_state,
                   CASE WHEN dt.id IS NOT NULL THEN p.customer_id END AS customer_id,
                   CASE WHEN dt.id IS NOT NULL THEN cu.name END AS customer_name,
                   CASE WHEN dt.id IS NOT NULL THEN p.manager_user_id END AS manager_user_id,
                   CASE WHEN dt.id IS NOT NULL THEN mu.display_name END AS manager_name,
                   CASE WHEN dt.id IS NOT NULL THEN p.allocated_minutes END AS allocated_minutes,
                   CASE WHEN dt.id IS NOT NULL THEN p.accepted_at END AS accepted_at,
                   CASE WHEN dt.id IS NOT NULL THEN p.closed_at END AS closed_at,
                   p.created_at, dt.id IS NOT NULL AS det
              FROM public.projects p
              LEFT JOIN det dt ON dt.id = p.id
              LEFT JOIN public.customers cu ON cu.company_id = p.company_id AND cu.id = p.customer_id
              LEFT JOIN public.users mu ON mu.id = p.manager_user_id
             WHERE p.company_id = app.current_company_id()
               AND CASE WHEN 'archived' = ANY ($1::text[]) THEN
                 dt.id IS NOT NULL AND (p.filing_state = 'archived'
                   OR (p.filing_state = 'removed' AND app.has_permission('projects.manage')))
                 ELSE p.filing_state = 'active' END
               AND (NOT ($1::text[] && ARRAY['open', 'draft', 'accepted', 'closed', 'cancelled'])
                    OR ('open' = ANY ($1::text[]) AND p.status IN ('draft', 'accepted'))
                    OR p.status::text = ANY ($1::text[]))
               AND (NOT 'mine' = ANY ($1::text[]) OR (dt.id IS NOT NULL AND p.manager_user_id = app.current_user_id()))
               AND ($9::uuid IS NULL OR EXISTS (SELECT 1 FROM public.project_tag_links l WHERE l.project_id = p.id AND l.tag_id = $9::uuid))
               AND ($3::text IS NULL
                    OR ($3::text = 'name' AND strpos(lower(p.name), lower($4::text)) > 0)
                    OR ($3::text = 'customer' AND dt.id IS NOT NULL AND strpos(lower(coalesce(cu.name, '')), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'status' THEN b.status WHEN 'health' THEN b.health
                                      WHEN 'manager' THEN b.manager_user_id::text WHEN 'customer' THEN b.customer_id::text END AS gkey,
                        CASE $2::text WHEN 'status' THEN b.status WHEN 'health' THEN b.health
                                      WHEN 'manager' THEN b.manager_name WHEN 'customer' THEN b.customer_name END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $10::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $11::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'name' AND $6::text = 'asc' THEN lower(b.name) END ASC,
                     CASE WHEN $5::text = 'name' AND $6::text = 'desc' THEN lower(b.name) END DESC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'asc' THEN b.year * 1000000 + b.number END ASC,
                     CASE WHEN $5::text = 'number' AND $6::text = 'desc' THEN b.year * 1000000 + b.number END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          spent AS MATERIALIZED (SELECT * FROM app.project_spent_minutes(ARRAY(SELECT page.id FROM page WHERE page.det))),
          markers AS MATERIALIZED (SELECT * FROM app.project_cost_basis_markers(ARRAY(SELECT page.id FROM page WHERE page.det)))
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'number', r.number, 'year', r.year, 'name', r.name, 'photoPath', r.photo_path, 'status', r.status,
                           'filingState', r.filing_state,
                           'health', r.health, 'customerId', r.customer_id, 'customerName', r.customer_name,
                           'managerUserId', r.manager_user_id, 'managerName', r.manager_name, 'allocatedMinutes', r.allocated_minutes,
                           'spentMinutes', coalesce((SELECT s.minutes FROM spent s WHERE s.project_id = r.id), 0),
                           'openTaskCount', (SELECT count(*)::int FROM public.project_tasks t
                                              WHERE t.company_id = app.current_company_id() AND t.project_id = r.id
                                                AND t.state NOT IN ('done', 'cancelled') AND NOT t.archived),
                           'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.project_tag_links l WHERE l.project_id = r.id), '[]'::json),
                           'acceptedAt', r.accepted_at, 'closedAt', r.closed_at, 'createdAt', r.created_at,
                           'costBasisMarker', (SELECT m.marker FROM markers m WHERE m.project_id = r.id),
                           'costBasisSwitchDate', (SELECT m.switch_date::text FROM markers m WHERE m.project_id = r.id))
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
      i.tagId,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: 'member_no_shop',
    map: pageOf,
  }),

  // 0251: counts follow the details rule (a name-only reader counts nothing).
  registerOp(projectsAggregate, {
    sql: `SELECT coalesce((SELECT json_agg(json_build_object('status', x.s, 'count', x.n) ORDER BY x.s)
                            FROM (SELECT p.status::text AS s, count(*)::int AS n FROM public.projects p
                                   WHERE p.company_id = app.current_company_id() AND p.filing_state = 'active' AND p.id IN (SELECT app.visible_projects(false)) GROUP BY 1) x), '[]'::json) AS by_status,
                 coalesce((SELECT json_agg(json_build_object('health', x.h, 'count', x.n) ORDER BY x.h NULLS LAST)
                            FROM (SELECT p.health AS h, count(*)::int AS n FROM public.projects p
                                   WHERE p.company_id = app.current_company_id() AND p.filing_state = 'active' AND p.id IN (SELECT app.visible_projects(false)) GROUP BY 1) x), '[]'::json) AS by_health`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => ({ byStatus: arr(rows, 'by_status'), byHealth: arr(rows, 'by_health') }),
  }),

  registerOp(projectsGet, {
    // 0250 / 0251: a project seen by NAME only shows id, number / year, name, status and createdAt;
    // everything else is blanked (null, '' or 0; the can* flags stay: they are the caller's rights).
    sql: `WITH det AS MATERIALIZED (SELECT coalesce(app.can_see_project($1::uuid), false) AS ok),
          p AS (
            SELECT p.id, p.company_id, p.number, p.year, p.name,
                   CASE WHEN d.ok THEN p.filing_state END AS filing_state,
                   CASE WHEN d.ok THEN p.filing_version END AS filing_version,
                   CASE WHEN d.ok THEN p.photo_path ELSE 'placeholder:web' END AS photo_path, p.status,
                   CASE WHEN d.ok THEN p.health END AS health, CASE WHEN d.ok THEN p.customer_id END AS customer_id,
                   CASE WHEN d.ok THEN p.manager_user_id END AS manager_user_id, CASE WHEN d.ok THEN p.allocated_minutes END AS allocated_minutes,
                   CASE WHEN d.ok THEN p.accepted_at END AS accepted_at, CASE WHEN d.ok THEN p.closed_at END AS closed_at, p.created_at,
                   CASE WHEN d.ok THEN p.description ELSE '' END AS description, CASE WHEN d.ok THEN p.task_label END AS task_label,
                   CASE WHEN d.ok THEN p.cancel_reason END AS cancel_reason,
                   CASE WHEN d.ok THEN cu.name END AS customer_name, CASE WHEN d.ok THEN mu.display_name END AS manager_name, d.ok AS det
              FROM det d
              JOIN public.projects p ON p.company_id = app.current_company_id() AND p.id = $1::uuid
                 AND (p.filing_state <> 'removed' OR (d.ok AND app.has_permission('projects.manage')))
              LEFT JOIN public.customers cu ON cu.company_id = p.company_id AND cu.id = p.customer_id
              LEFT JOIN public.users mu ON mu.id = p.manager_user_id
          ),
          mk AS MATERIALIZED (SELECT * FROM app.project_cost_basis_markers(ARRAY(SELECT p.id FROM p WHERE p.det)))
          SELECT (SELECT json_build_object(
                    'id', p.id, 'number', p.number, 'year', p.year, 'name', p.name, 'photoPath', p.photo_path, 'status', p.status,
                    'filingState', p.filing_state, 'filingVersion', p.filing_version,
                    'health', p.health, 'customerId', p.customer_id, 'customerName', p.customer_name,
                    'managerUserId', p.manager_user_id, 'managerName', p.manager_name, 'allocatedMinutes', p.allocated_minutes,
                    'spentMinutes', CASE WHEN p.det THEN coalesce((SELECT s.minutes FROM app.project_spent_minutes(ARRAY[p.id]) s), 0) ELSE 0 END,
                    'openTaskCount', (SELECT count(*)::int FROM public.project_tasks t
                                       WHERE t.company_id = p.company_id AND t.project_id = p.id AND t.state NOT IN ('done', 'cancelled') AND NOT t.archived),
                    'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.project_tag_links l WHERE l.project_id = p.id), '[]'::json),
                    'acceptedAt', p.accepted_at, 'closedAt', p.closed_at, 'createdAt', p.created_at,
                    'costBasisMarker', (SELECT m.marker FROM mk m WHERE m.project_id = p.id),
                    'costBasisSwitchDate', (SELECT m.switch_date::text FROM mk m WHERE m.project_id = p.id),
                    'description', p.description, 'taskLabel', p.task_label, 'cancelReason', p.cancel_reason,
                    'salePriceCentimes', (SELECT v.sale_price_centimes FROM public.project_sale_prices v WHERE v.id = p.id),
                    'saleVatCentimes', (SELECT CASE WHEN v.sale_price_centimes IS NULL THEN NULL ELSE v.sale_vat_centimes END
                                          FROM public.project_sale_prices v WHERE v.id = p.id),
                    'taskCount', (SELECT count(*)::int FROM public.project_tasks t WHERE t.company_id = p.company_id AND t.project_id = p.id AND NOT t.archived),
                    'quoteCount', CASE WHEN p.det AND app.has_permission('sales.view')
                                       THEN (SELECT count(*)::int FROM public.quotes q WHERE q.company_id = p.company_id AND q.project_id = p.id) END,
                    'orderCount', CASE WHEN p.det AND app.has_permission('sales.view')
                                       THEN (SELECT count(*)::int FROM public.sales_orders o WHERE o.company_id = p.company_id AND o.project_id = p.id) END,
                    'invoiceCount', CASE WHEN p.det AND app.has_permission('sales.view')
                                         THEN (SELECT count(*)::int FROM public.invoices i
                                                WHERE i.company_id = p.company_id AND i.project_id = p.id AND i.kind = 'invoice' AND i.status = 'posted') END,
                    'documentCount', CASE WHEN p.det THEN (SELECT count(*)::int FROM public.drive_documents d
                                       WHERE d.company_id = p.company_id AND d.linked_type = 'project' AND d.linked_id = p.id AND d.trashed_at IS NULL) ELSE 0 END,
                    'runCount', CASE WHEN app.has_permission('production.manage') OR app.has_permission('production.confirm')
                                     THEN (SELECT count(*)::int FROM public.production_runs r WHERE r.company_id = p.company_id AND r.project_id = p.id) END,
                    'canManage', app.has_permission('projects.manage'),
                    'canClose', app.has_permission('projects.close'),
                    'canManageTasks', app.has_permission('tasks.manage'),
                    'canSeeCosts', app.has_permission('costs.view'))
                    FROM p) AS project`,
    params: (i) => [i.projectId],
    guard: 'member_no_shop',
    map: (rows) => col(rows, 'project') as never,
  }),

  registerOp(projectsCreate, {
    sql: `SELECT app.project_create_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.name,
      i.photoPath ?? PHOTO_PLACEHOLDER_WEB,
      jsonOf({
        customerId: i.customerId,
        managerUserId: i.managerUserId,
        description: i.description,
        allocatedMinutes: i.allocatedMinutes,
        taskLabel: i.taskLabel,
        tagIds: i.tagIds,
      }),
    ],
    guard: { permission: 'projects.manage' },
    map: idOf,
  }),
  registerOp(projectsUpdate, {
    sql: `SELECT app.project_update($1, $2::jsonb)`,
    params: (i) => [i.projectId, jsonOf(i.fields)],
    guard: { permission: 'projects.manage' },
    map: ok,
  }),
  registerOp(projectsCollaborators, {
    sql: `SELECT app.project_collaborators($1,$2) AS list`,
    params: (i) => [i.projectId, i.q],
    guard: { permission: 'projects.manage' },
    map: (rows) => arr(rows, 'list'),
  }),

  registerOp(projectsSetCollaborator, {
    sql: `SELECT app.project_collaborator_once($1,$2,$3,$4,$5)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.userId, i.revision, i.assigned],
    guard: { permission: 'projects.manage' },
    map: idOf,
  }),

  registerOp(projectsSetFiling, {
    sql: `SELECT app.project_file_once($1,$2,$3,$4)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.version, i.action],
    guard: { permission: 'projects.manage' },
    map: idOf,
  }),

  registerOp(projectsSetHealth, {
    sql: `SELECT app.project_set_health($1, $2)`,
    params: (i) => [i.projectId, i.health],
    guard: { permission: 'projects.manage' },
    map: ok,
  }),
  registerOp(projectsAccept, {
    sql: `SELECT app.accept_project($1, $2, $3)`,
    params: (i) => [i.projectId, i.salePriceCentimes, i.saleVatCentimes],
    guard: { permission: 'projects.manage' },
    map: ok,
  }),
  registerOp(projectsClose, {
    sql: `SELECT app.close_project($1)`,
    params: (i) => [i.projectId],
    guard: { permission: 'projects.close' },
    map: ok,
  }),
  registerOp(projectsCancel, {
    sql: `SELECT app.cancel_project($1, $2)`,
    params: (i) => [i.projectId, i.reason],
    guard: { permission: 'projects.close' },
    map: ok,
  }),
  registerOp(projectsReopen, {
    sql: `SELECT app.reopen_project($1)`,
    params: (i) => [i.projectId],
    guard: { permission: 'projects.close' },
    map: ok,
  }),
  registerOp(projectsSheet, {
    sql: `SELECT app.project_sheet($1) AS sheet`,
    params: (i) => [i.projectId],
    guard: { permission: 'costs.view' },
    map: (rows) => col(rows, 'sheet') as never,
  }),
  registerOp(projectsCostLines, {
    sql: `SELECT source, id::text AS id, doc_id::text AS doc_id, doc_date::text AS doc_date, label, kind, kind_set, amount_centimes
            FROM app.project_cost_lines($1)`,
    params: (i) => [i.projectId],
    guard: { permission: 'costs.view' },
    map: (rows) =>
      rows.map((r) => ({
        source: str(r.source) as never,
        id: str(r.id),
        docId: str(r.doc_id),
        docDate: strOrNull(r.doc_date),
        label: strOrNull(r.label),
        kind: str(r.kind) as never,
        kindSet: r.kind_set === true,
        amountCentimes: int(r.amount_centimes),
      })),
  }),
  registerOp(projectsSetCostKind, {
    sql: `SELECT app.set_project_cost_kind($1, $2, $3)`,
    params: (i) => [i.source, i.id, i.kind],
    guard: { permission: 'projects.assign_run' },
    map: ok,
  }),
  registerOp(projectsJournal, {
    sql: `SELECT item_id, at, kind, record_type, record_id::text AS record_id, label, amount_centimes, author_name, body
            FROM app.project_journal($1, $2::timestamptz, $3, $4)`,
    params: (i) => [i.projectId, i.before?.at ?? null, i.before?.itemId ?? null, i.limit],
    guard: { permission: 'projects.manage' },
    map: (rows) =>
      rows.map((r) => ({
        itemId: str(r.item_id),
        at: iso(r.at),
        kind: str(r.kind) as never,
        recordType: str(r.record_type),
        recordId: str(r.record_id),
        label: strOrNull(r.label),
        amountCentimes: intOrNull(r.amount_centimes),
        authorName: strOrNull(r.author_name),
        body: strOrNull(r.body),
      })),
  }),

  // ---- tags -------------------------------------------------------------------------------------
  registerOp(projectTagsList, {
    sql: `SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'color', g.color) ORDER BY lower(g.name), g.id) AS list
            FROM public.project_tags g WHERE g.company_id = app.current_company_id()`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(projectTagsSave, {
    sql: `SELECT app.project_tag_save($1, $2, $3)::text AS id`,
    params: (i) => [i.id, i.name, i.color],
    guard: { permission: 'projects.manage' },
    map: idOf,
  }),

  // ---- stages -----------------------------------------------------------------------------------
  registerOp(taskStagesList, {
    sql: `SELECT json_agg(json_build_object(
                    'id', s.id, 'name', s.name, 'position', s.position, 'folded', s.folded, 'isClosed', s.is_closed,
                    'taskCount', (SELECT count(*)::int FROM public.project_tasks t WHERE t.company_id = s.company_id AND t.stage_id = s.id AND NOT t.archived))
                    ORDER BY s.position, s.id) AS list
            FROM public.project_task_stages s
           WHERE s.company_id = app.current_company_id() AND s.project_id = $1::uuid`,
    params: (i) => [i.projectId],
    guard: 'member_no_shop',
    map: (rows) => arr(rows, 'list'),
  }),
  registerOp(taskStagesSave, {
    sql: `SELECT app.task_stage_save($1, $2, $3, $4, $5)::text AS id`,
    params: (i) => [i.projectId, i.id, i.name, i.folded, i.isClosed],
    guard: { permission: 'tasks.manage' },
    map: idOf,
  }),
  registerOp(taskStagesReorder, {
    sql: `SELECT app.task_stages_reorder($1, $2::uuid[])`,
    params: (i) => [i.projectId, i.stageIds],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),

  // ---- tasks ------------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 projectId, $10 parentTaskId, $11 / $12 open one group. Today = Casablanca day.
  registerOp(tasksList, {
    sql: `WITH td AS (SELECT (now() AT TIME ZONE 'Africa/Casablanca')::date AS d),
          base AS (
            SELECT t.*, p.name AS project_name, s.name AS stage_name, s.position AS stage_position
              FROM public.project_tasks t
              JOIN public.projects p ON p.company_id = t.company_id AND p.id = t.project_id
              JOIN public.project_task_stages s ON s.company_id = t.company_id AND s.id = t.stage_id
             WHERE t.company_id = app.current_company_id()
               AND (CASE WHEN 'archived' = ANY ($1::text[]) THEN t.archived ELSE NOT t.archived END)
               AND (NOT ($1::text[] && ARRAY['open', 'closed'])
                    OR ('open' = ANY ($1::text[]) AND t.state NOT IN ('done', 'cancelled'))
                    OR ('closed' = ANY ($1::text[]) AND t.state IN ('done', 'cancelled')))
               AND (NOT 'mine' = ANY ($1::text[])
                    OR EXISTS (SELECT 1 FROM public.project_task_assignees a
                                WHERE a.task_id = t.id AND a.employee_id IN (SELECT unnest(app._my_employee_ids()))))
               AND (NOT 'unassigned' = ANY ($1::text[]) OR NOT EXISTS (SELECT 1 FROM public.project_task_assignees a WHERE a.task_id = t.id))
               AND (NOT 'late' = ANY ($1::text[]) OR (t.state NOT IN ('done', 'cancelled') AND t.deadline < (SELECT td.d FROM td)))
               AND (NOT 'high' = ANY ($1::text[]) OR t.priority = 1)
               AND ($9::uuid IS NULL OR t.project_id = $9::uuid)
               AND ($10::uuid IS NULL OR t.parent_task_id = $10::uuid)
               AND ($3::text IS NULL
                    OR ($3::text = 'title' AND strpos(lower(t.title), lower($4::text)) > 0)
                    OR ($3::text = 'project' AND strpos(lower(p.name), lower($4::text)) > 0))
          ),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'project' THEN b.project_id::text WHEN 'stage' THEN b.stage_id::text
                                      WHEN 'state' THEN b.state WHEN 'priority' THEN b.priority::text END AS gkey,
                        CASE $2::text WHEN 'project' THEN b.project_name WHEN 'stage' THEN b.stage_name
                                      WHEN 'state' THEN b.state WHEN 'priority' THEN b.priority::text END AS glabel
              FROM base b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $11::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $12::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'position' AND $6::text = 'asc' THEN b.stage_position END ASC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'asc' THEN b.position END ASC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'desc' THEN b.stage_position END DESC,
                     CASE WHEN $5::text = 'position' AND $6::text = 'desc' THEN b.position END DESC,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'asc' THEN b.deadline END ASC NULLS LAST,
                     CASE WHEN $5::text = 'deadline' AND $6::text = 'desc' THEN b.deadline END DESC NULLS LAST,
                     CASE WHEN $5::text = 'priority' AND $6::text = 'asc' THEN b.priority END ASC,
                     CASE WHEN $5::text = 'priority' AND $6::text = 'desc' THEN b.priority END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     CASE WHEN $5::text = 'title' AND $6::text = 'asc' THEN lower(b.title) END ASC,
                     CASE WHEN $5::text = 'title' AND $6::text = 'desc' THEN lower(b.title) END DESC,
                     b.project_id, b.stage_position, b.position, b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int),
          spent AS MATERIALIZED (SELECT * FROM app.task_spent_minutes(ARRAY(SELECT page.id FROM page))),
          cards AS MATERIALIZED (SELECT * FROM app.employee_cards())
          SELECT (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'htCentimes', NULL, 'ttcCentimes', NULL) FROM filtered) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'projectId', r.project_id, 'projectName', r.project_name, 'title', r.title,
                           'stageId', r.stage_id, 'stageName', r.stage_name, 'state', r.state, 'priority', r.priority,
                           'deadline', r.deadline, 'plannedMinutes', r.planned_minutes,
                           'spentMinutes', coalesce((SELECT s.minutes FROM spent s WHERE s.task_id = r.id), 0),
                           'parentTaskId', r.parent_task_id,
                           'subtaskCount', (SELECT count(*)::int FROM public.project_tasks c
                                             WHERE c.company_id = r.company_id AND c.parent_task_id = r.id AND NOT c.archived),
                           'position', r.position,
                           'assignees', coalesce((SELECT json_agg(json_build_object('employeeId', a.employee_id, 'name', e.display_name, 'facePhotoPath', e.face_photo_path)
                                                                  ORDER BY lower(e.display_name), a.employee_id)
                                                    FROM public.project_task_assignees a JOIN cards e ON e.id = a.employee_id
                                                   WHERE a.task_id = r.id), '[]'::json),
                           'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.project_task_tag_links l WHERE l.task_id = r.id), '[]'::json),
                           'archived', r.archived, 'closedAt', r.closed_at, 'createdAt', r.created_at)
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
      i.projectId,
      i.parentTaskId,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: 'member_no_shop',
    map: pageOf,
  }),

  registerOp(tasksAggregate, {
    sql: `WITH t AS (
            SELECT x.stage_id, x.state, x.planned_minutes FROM public.project_tasks x
             WHERE x.company_id = app.current_company_id() AND NOT x.archived AND ($1::uuid IS NULL OR x.project_id = $1::uuid)
          )
          SELECT coalesce((SELECT json_agg(json_build_object('stageId', y.stage_id, 'count', y.n, 'plannedMinutes', y.m) ORDER BY y.stage_id)
                             FROM (SELECT t.stage_id, count(*)::int AS n, coalesce(sum(t.planned_minutes), 0)::bigint AS m FROM t GROUP BY 1) y), '[]'::json) AS by_stage,
                 coalesce((SELECT json_agg(json_build_object('state', y.state, 'count', y.n) ORDER BY y.state)
                             FROM (SELECT t.state, count(*)::int AS n FROM t GROUP BY 1) y), '[]'::json) AS by_state`,
    params: (i) => [i.projectId],
    guard: 'member_no_shop',
    map: (rows) => ({ byStage: arr(rows, 'by_stage'), byState: arr(rows, 'by_state') }),
  }),

  // At most 92 days from $1 (the rest is cut).
  registerOp(tasksCalendar, {
    sql: `SELECT json_agg(json_build_object(
                    'id', t.id, 'title', t.title, 'deadline', t.deadline, 'projectId', t.project_id, 'projectName', p.name,
                    'stageId', t.stage_id, 'state', t.state, 'priority', t.priority)
                    ORDER BY t.deadline, t.priority DESC, lower(t.title), t.id) AS list
            FROM public.project_tasks t
            JOIN public.projects p ON p.company_id = t.company_id AND p.id = t.project_id
           WHERE t.company_id = app.current_company_id() AND NOT t.archived
             AND t.deadline >= $1::date AND t.deadline <= least($2::date, $1::date + 92)
             AND ($3::uuid IS NULL OR t.project_id = $3::uuid)`,
    params: (i) => [i.from, i.to, i.projectId],
    guard: 'member_no_shop',
    map: (rows) => arr(rows, 'list'),
  }),

  registerOp(tasksGet, {
    sql: `WITH r AS (
            SELECT t.*, p.name AS project_name, p.status AS project_status, s.name AS stage_name, pt.title AS parent_title
              FROM public.project_tasks t
              JOIN public.projects p ON p.company_id = t.company_id AND p.id = t.project_id
              JOIN public.project_task_stages s ON s.company_id = t.company_id AND s.id = t.stage_id
              LEFT JOIN public.project_tasks pt ON pt.company_id = t.company_id AND pt.id = t.parent_task_id
             WHERE t.company_id = app.current_company_id() AND t.id = $1::uuid
          ),
          cards AS MATERIALIZED (SELECT * FROM app.employee_cards())
          SELECT (SELECT json_build_object(
                    'id', r.id, 'projectId', r.project_id, 'projectName', r.project_name, 'title', r.title,
                    'projectStatus', r.project_status,
                    'stageId', r.stage_id, 'stageName', r.stage_name, 'state', r.state, 'priority', r.priority,
                    'deadline', r.deadline, 'plannedMinutes', r.planned_minutes,
                    'spentMinutes', coalesce((SELECT s.minutes FROM app.task_spent_minutes(ARRAY[r.id]) s), 0),
                    'parentTaskId', r.parent_task_id,
                    'subtaskCount', (SELECT count(*)::int FROM public.project_tasks c WHERE c.company_id = r.company_id AND c.parent_task_id = r.id AND NOT c.archived),
                    'position', r.position,
                    'assignees', coalesce((SELECT json_agg(json_build_object('employeeId', a.employee_id, 'name', e.display_name, 'facePhotoPath', e.face_photo_path)
                                                           ORDER BY lower(e.display_name), a.employee_id)
                                             FROM public.project_task_assignees a JOIN cards e ON e.id = a.employee_id
                                            WHERE a.task_id = r.id), '[]'::json),
                    'tagIds', coalesce((SELECT json_agg(l.tag_id ORDER BY l.tag_id) FROM public.project_task_tag_links l WHERE l.task_id = r.id), '[]'::json),
                    'archived', r.archived, 'closedAt', r.closed_at, 'createdAt', r.created_at,
                    'description', r.description, 'photoPath', r.photo_path, 'parentTitle', r.parent_title,
                    'subtasks', coalesce((SELECT json_agg(json_build_object('id', c.id, 'title', c.title, 'state', c.state, 'stageId', c.stage_id)
                                                          ORDER BY c.created_at, c.id)
                                            FROM public.project_tasks c WHERE c.company_id = r.company_id AND c.parent_task_id = r.id AND NOT c.archived), '[]'::json),
                    'canEdit', app.has_permission('tasks.manage'))
                    FROM r) AS task`,
    params: (i) => [i.taskId],
    guard: 'member_no_shop',
    map: (rows) => col(rows, 'task') as never,
  }),

  registerOp(tasksCreate, {
    sql: `SELECT app.task_create_once($1, $2, $3, $4, $5::jsonb)::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.projectId,
      i.title,
      i.stageId,
      jsonOf({
        parentTaskId: i.parentTaskId,
        priority: i.priority,
        deadline: i.deadline,
        plannedMinutes: i.plannedMinutes,
        description: i.description,
        photoPath: i.photoPath,
        assigneeIds: i.assigneeIds,
        tagIds: i.tagIds,
      }),
    ],
    guard: { permission: 'tasks.manage' },
    map: idOf,
  }),
  registerOp(tasksUpdate, {
    sql: `SELECT app.task_update($1, $2::jsonb)`,
    params: (i) => [i.taskId, jsonOf(i.fields)],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),
  registerOp(tasksSetStage, {
    sql: `SELECT app.task_set_stage($1, $2, $3)`,
    params: (i) => [i.taskId, i.stageId, i.afterTaskId],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),
  registerOp(tasksSetState, {
    sql: `SELECT app.task_set_state($1, $2)`,
    params: (i) => [i.taskId, i.state],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),
  registerOp(tasksAssign, {
    sql: `SELECT app.task_assign($1, $2::uuid[])`,
    params: (i) => [i.taskId, i.employeeIds],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),
  registerOp(tasksArchive, {
    sql: `SELECT app.task_archive($1, $2)`,
    params: (i) => [i.taskId, i.archived],
    guard: { permission: 'tasks.manage' },
    map: ok,
  }),

  // ---- timesheets -------------------------------------------------------------------------------
  // $1 filters, $2 groupBy, $3 search field, $4 search text, $5 sort field, $6 sort dir, $7 offset,
  // $8 limit, $9 projectId, $10 taskId, $11 employeeId, $12 from, $13 to, $14 / $15 open one group.
  registerOp(timesheetsList, {
    sql: `WITH g AS (SELECT app.require_permission('timesheets.log') AS ok),
          cards AS MATERIALIZED (SELECT * FROM app.employee_cards()),
          base AS (
            SELECT l.id, l.employee_id, e.display_name AS employee_name, l.project_id, p.name AS project_name, l.task_id, t.title AS task_title,
                   l.work_date, l.minutes, l.note, l.status, l.source, l.validated_by, vu.display_name AS validated_by_name, l.validated_at,
                   l.created_at, app.timesheet_overlaps_steps(l.employee_id, l.work_date) AS overlaps
              FROM public.timesheet_lines l
              JOIN cards e ON e.id = l.employee_id
              JOIN public.projects p ON p.company_id = l.company_id AND p.id = l.project_id
              LEFT JOIN public.project_tasks t ON t.company_id = l.company_id AND t.id = l.task_id
              LEFT JOIN public.users vu ON vu.id = l.validated_by
             WHERE l.company_id = app.current_company_id()
               AND (NOT ($1::text[] && ARRAY['draft', 'validated']) OR l.status = ANY ($1::text[]))
               AND (NOT 'mine' = ANY ($1::text[]) OR l.employee_id IN (SELECT unnest(app._my_employee_ids())))
               AND ($9::uuid IS NULL OR l.project_id = $9::uuid)
               AND ($10::uuid IS NULL OR l.task_id = $10::uuid)
               AND ($11::uuid IS NULL OR l.employee_id = $11::uuid)
               AND ($12::date IS NULL OR l.work_date >= $12::date)
               AND ($13::date IS NULL OR l.work_date <= $13::date)
               AND ($3::text IS NULL
                    OR ($3::text = 'note' AND strpos(lower(l.note), lower($4::text)) > 0)
                    OR ($3::text = 'employee' AND strpos(lower(e.display_name), lower($4::text)) > 0)
                    OR ($3::text = 'project' AND strpos(lower(p.name), lower($4::text)) > 0))
          ),
          flagged AS (SELECT b.* FROM base b WHERE NOT 'overlap' = ANY ($1::text[]) OR b.overlaps),
          keyed AS (
            SELECT b.*, CASE $2::text WHEN 'employee' THEN b.employee_id::text WHEN 'project' THEN b.project_id::text
                                      WHEN 'task' THEN b.task_id::text WHEN 'work_date' THEN b.work_date::text WHEN 'status' THEN b.status END AS gkey,
                        CASE $2::text WHEN 'employee' THEN b.employee_name WHEN 'project' THEN b.project_name
                                      WHEN 'task' THEN b.task_title WHEN 'work_date' THEN b.work_date::text WHEN 'status' THEN b.status END AS glabel
              FROM flagged b
          ),
          filtered AS (SELECT k.* FROM keyed k WHERE NOT $14::boolean OR ($2::text IS NOT NULL AND k.gkey IS NOT DISTINCT FROM $15::text)),
          ranked AS (
            SELECT b.*, row_number() OVER (ORDER BY
                     CASE WHEN $5::text = 'work_date' AND $6::text = 'asc' THEN b.work_date END ASC,
                     CASE WHEN $5::text = 'work_date' AND $6::text = 'desc' THEN b.work_date END DESC,
                     CASE WHEN $5::text = 'employee' AND $6::text = 'asc' THEN lower(b.employee_name) END ASC,
                     CASE WHEN $5::text = 'employee' AND $6::text = 'desc' THEN lower(b.employee_name) END DESC,
                     CASE WHEN $5::text = 'minutes' AND $6::text = 'asc' THEN b.minutes END ASC,
                     CASE WHEN $5::text = 'minutes' AND $6::text = 'desc' THEN b.minutes END DESC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'asc' THEN b.created_at END ASC,
                     CASE WHEN $5::text = 'created' AND $6::text = 'desc' THEN b.created_at END DESC,
                     b.created_at DESC, b.id) AS rn
              FROM filtered b
          ),
          page AS MATERIALIZED (SELECT r.* FROM ranked r WHERE r.rn > $7::int AND r.rn <= $7::int + $8::int)
          SELECT g.ok IS NULL AS checked,
                 (SELECT count(*)::int FROM filtered) AS total,
                 (SELECT json_build_object('count', count(*)::int, 'minutes', coalesce(sum(f.minutes), 0)::bigint) FROM filtered f) AS totals,
                 (SELECT json_agg(json_build_object(
                           'id', r.id, 'employeeId', r.employee_id, 'employeeName', r.employee_name, 'projectId', r.project_id,
                           'projectName', r.project_name, 'taskId', r.task_id, 'taskTitle', r.task_title, 'workDate', r.work_date,
                           'minutes', r.minutes, 'note', r.note, 'status', r.status, 'source', r.source, 'validatedBy', r.validated_by,
                           'validatedByName', r.validated_by_name, 'validatedAt', r.validated_at, 'overlapsSteps', r.overlaps,
                           'costPending', app.timesheet_cost_pending(r.employee_id), 'labourCentimes', app.timesheet_line_cost(r.id),
                           'canEdit', r.status = 'draft'
                                      AND (r.employee_id IN (SELECT unnest(app._my_employee_ids())) OR app.has_permission('tasks.manage')))
                           ORDER BY r.rn)
                    FROM page r) AS list,
                 (SELECT json_agg(json_build_object('key', x.gkey, 'label', x.glabel, 'count', x.n, 'minutes', x.m) ORDER BY x.glabel NULLS LAST, x.gkey)
                    FROM (SELECT k.gkey, min(k.glabel) AS glabel, count(*)::int AS n, sum(k.minutes)::bigint AS m
                            FROM keyed k WHERE $2::text IS NOT NULL GROUP BY k.gkey) x) AS groups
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
      i.projectId,
      i.taskId,
      i.employeeId,
      i.from,
      i.to,
      i.groupKey !== null,
      i.groupKey?.value ?? null,
    ],
    guard: { permission: 'timesheets.log' },
    map: pageOf,
  }),

  registerOp(timesheetsAggregate, {
    sql: `WITH g AS (SELECT app.require_permission('timesheets.log') AS ok),
          cards AS MATERIALIZED (SELECT * FROM app.employee_cards())
          SELECT g.ok IS NULL AS checked,
                 (SELECT json_agg(json_build_object('employeeId', x.employee_id, 'employeeName', x.employee_name, 'projectId', x.project_id,
                                                    'projectName', x.project_name, 'minutes', x.m, 'validatedMinutes', x.v)
                                  ORDER BY lower(x.employee_name), lower(x.project_name), x.employee_id, x.project_id)
                    FROM (SELECT l.employee_id, e.display_name AS employee_name, l.project_id, p.name AS project_name,
                                 sum(l.minutes)::bigint AS m, coalesce(sum(l.minutes) FILTER (WHERE l.status = 'validated'), 0)::bigint AS v
                            FROM public.timesheet_lines l
                            JOIN cards e ON e.id = l.employee_id
                            JOIN public.projects p ON p.company_id = l.company_id AND p.id = l.project_id
                           WHERE l.company_id = app.current_company_id()
                             AND ($1::date IS NULL OR l.work_date >= $1::date)
                             AND ($2::date IS NULL OR l.work_date <= $2::date)
                             AND ($3::uuid IS NULL OR l.project_id = $3::uuid)
                           GROUP BY l.employee_id, e.display_name, l.project_id, p.name) x) AS list
            FROM g`,
    params: (i) => [i.from, i.to, i.projectId],
    guard: { permission: 'timesheets.log' },
    map: (rows) => arr(rows, 'list'),
  }),

  registerOp(timesheetsLog, {
    sql: `SELECT app.timesheet_log_once($1, $2, $3, $4, $5::date, $6, $7)::text AS id`,
    params: (i) => [i.clientEventId, i.employeeId, i.projectId, i.taskId, i.workDate, i.minutes, i.note],
    guard: { permission: 'timesheets.log' },
    map: idOf,
  }),
  registerOp(timesheetsUpdate, {
    sql: `SELECT app.timesheet_update($1, $2::jsonb)`,
    params: (i) => [i.lineId, jsonOf(i.fields)],
    guard: { permission: 'timesheets.log' },
    map: ok,
  }),
  registerOp(timesheetsDeleteDraft, {
    sql: `SELECT app.timesheet_delete_draft($1)`,
    params: (i) => [i.lineId],
    guard: { permission: 'timesheets.log' },
    map: ok,
  }),
  registerOp(timesheetsValidate, {
    sql: `SELECT app.timesheet_validate($1::uuid[]) AS n`,
    params: (i) => [i.lineIds],
    guard: { permission: 'timesheets.approve' },
    map: (rows) => ({ validated: int(rows[0]?.n) }),
  }),
];
