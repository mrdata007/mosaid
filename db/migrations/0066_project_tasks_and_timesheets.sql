-- 0066: Projets — tasks by stage, minimal timesheets, cost by kind, the project journal.
-- Slice PJ1 of docs/superpowers/plans/2026-11-18-plan-new-apps.md §4 (+ §7 decision 7).
-- REVIEW STOP: labour in app.project_actuals now counts validated timesheet lines (an owner-only figure).
--
-- 1. Permissions tasks.manage (tasks, stages, assignees), timesheets.log (own lines; lines of other
--    employees need tasks.manage too), timesheets.approve (+ timesheets.log: validate lines, see every
--    line). Templates of NEW companies: admin and production all three. Existing companies: owners only
--    until the CEO ticks them (rule of 0012).
-- 2. projects gains customer_id (customers of the company), manager_user_id (a member), health
--    (on_track | at_risk | off_track | on_hold | done, NULL = not set; separate from the lifecycle
--    status), allocated_minutes, description, task_label. All readable by every member (as 0009);
--    the customer NAME stays behind partners.view (customers RLS). photo_path stays NOT NULL.
-- 3. project_tags + project_tag_links (projects) + project_task_tag_links (tasks): same tag list.
-- 4. project_task_stages (per project; À faire · En cours · Terminé seeded for every project, existing
--    ones included, by trigger for new ones). is_closed: moving a task INTO such a stage sets its state
--    to done; moving a done task OUT of it sets it back to in_progress (cancelled stays cancelled).
-- 5. project_tasks (state in_progress | changes_requested | approved | done | cancelled; closed_at set
--    while done / cancelled; one level of sub-tasks, same project; position server-assigned) +
--    project_task_assignees (employees, not logins). Every member reads tasks, stages, tags (as
--    projects). Writes: tasks.manage, through app.* definer functions only. Audited (chatter tracking).
--    Positions: every write that places a task locks ALL stage rows of the project (ordered by id)
--    first, then renumbers the stages it touched 1..n, so two concurrent drags serialise and leave
--    distinct positions.
-- 6. timesheet_lines (employee, project, task NULL, work_date, minutes 1..1440, note, hourly cost
--    COPIED from the employee when written (again when a draft changes employee), status draft |
--    validated, source checked text manual | shop — 'attendance' comes with 0086, no enum). Validated
--    lines are frozen for every role (immutable_row). hourly_cost_centimes is not granted: the line's
--    cost is read through app.timesheet_line_cost (costs.view, else NULL). SELECT policy:
--    timesheets.log AND (own employee OR timesheets.approve OR tasks.manage). Audited; in COST_TABLES.
--    Closed / cancelled project -> project_closed for new tasks and lines, task writes and validation.
--    A future work day -> invalid_date. A line on the same Casablanca day as a step tap of the same
--    employee is NOT refused: the list flags it (overlapsSteps).
-- 7. app.project_actuals restated ONCE: labour = step taps (unchanged) + validated timesheet lines
--    (round(minutes x copied hourly cost / 60) per line); labour_minutes adds their minutes. A project
--    without validated lines returns exactly what 0034 returned.
-- 8. Cost by kind (Ali's decision 7, no second cost engine): the "other" figure split in six kinds
--    subcontracting | equipment | transport | bank_fees | penalties | other. Expenses: their own
--    cost_kind if set, else their category's (expense_categories.cost_kind, default other). Supplier
--    bill lines without an item: their cost_kind, else other. Set with app.set_project_cost_kind
--    (projects.assign_run, as app.assign_cost_to_project; allowed on confirmed rows: the posted-row
--    guards of both tables are restated with cost_kind among the allowed columns). The sum of the six
--    kinds equals other_centimes. app.project_other_by_kind / app.project_cost_lines / app.project_sheet
--    (planned vs real): costs.view.
-- 9. app.project_journal (projects.manage): dated events of the project and of its linked records —
--    project created / accepted / closed, notes on the project and (tasks.manage) on its tasks, tasks
--    created / closed, quotes / orders / deliveries / invoices (sales.view), supplier bills
--    (purchases.view), expenses (expenses.view), runs, Drive documents linked to it (Drive rules).
--    Amounts: sale documents with sales.view, bills with purchases.view, expenses with expenses.view.
-- 10. Chatter: project_task joins app.chatter_require (tasks.manage to read / write the thread) and
--    app._chatter_table (audit of project_tasks); tracked: title, state, deadline.
-- 11. client_events kinds project_create, task_create, timesheet_log.
--
-- Lock order: project stages (all, by id) -> task -> project (share, _require_open_project) -> lines.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('tasks.manage', '{}', false),
  ('timesheets.log', '{}', false),
  ('timesheets.approve', '{timesheets.log}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, p FROM unnest(ARRAY['admin', 'production']) AS k,
                 unnest(ARRAY['tasks.manage', 'timesheets.log', 'timesheets.approve']) AS p;

-- ---------------------------------------------------------------------------------------------
-- 2. projects: new columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.projects
  ADD COLUMN customer_id       uuid,
  ADD COLUMN manager_user_id   uuid,
  ADD COLUMN health            text CHECK (health IN ('on_track', 'at_risk', 'off_track', 'on_hold', 'done')),
  ADD COLUMN allocated_minutes integer CHECK (allocated_minutes BETWEEN 0 AND 10000000),
  ADD COLUMN description       text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  ADD COLUMN task_label        text CHECK (task_label IS NULL OR (task_label = btrim(task_label) AND length(task_label) BETWEEN 1 AND 60)),
  ADD CONSTRAINT projects_customer_fk FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  ADD CONSTRAINT projects_manager_fk FOREIGN KEY (company_id, manager_user_id) REFERENCES public.memberships (company_id, user_id);
CREATE INDEX projects_customer_idx ON public.projects (company_id, customer_id) WHERE customer_id IS NOT NULL;
GRANT SELECT (customer_id, manager_user_id, health, allocated_minutes, description, task_label) ON public.projects TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.project_tags (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  color      integer NOT NULL DEFAULT 0 CHECK (color BETWEEN 0 AND 11),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX project_tags_name_uq ON public.project_tags (company_id, lower(name));

CREATE TABLE public.project_tag_links (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  project_id uuid NOT NULL,
  tag_id     uuid NOT NULL,
  PRIMARY KEY (project_id, tag_id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, tag_id) REFERENCES public.project_tags (company_id, id)
);
CREATE INDEX project_tag_links_company_idx ON public.project_tag_links (company_id, tag_id);

CREATE TABLE public.project_task_stages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  project_id uuid NOT NULL,
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  position   integer NOT NULL CHECK (position BETWEEN 0 AND 100000),
  folded     boolean NOT NULL DEFAULT false,
  is_closed  boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, project_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id)
);
CREATE INDEX project_task_stages_project_idx ON public.project_task_stages (company_id, project_id, position);

CREATE TABLE public.project_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  project_id      uuid NOT NULL,
  title           text NOT NULL CHECK (title = btrim(title) AND length(title) BETWEEN 1 AND 200),
  stage_id        uuid NOT NULL,
  state           text NOT NULL DEFAULT 'in_progress'
                  CHECK (state IN ('in_progress', 'changes_requested', 'approved', 'done', 'cancelled')),
  priority        smallint NOT NULL DEFAULT 0 CHECK (priority IN (0, 1)),
  deadline        date,
  planned_minutes integer CHECK (planned_minutes BETWEEN 0 AND 10000000),
  parent_task_id  uuid,
  position        integer NOT NULL CHECK (position BETWEEN 0 AND 10000000),
  description     text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  photo_path      text CHECK (photo_path IS NULL OR btrim(photo_path) <> ''),
  closed_at       timestamptz,
  archived        boolean NOT NULL DEFAULT false,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, project_id, id),
  CHECK ((state IN ('done', 'cancelled')) = (closed_at IS NOT NULL)),
  CHECK (parent_task_id IS NULL OR parent_task_id <> id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id, stage_id) REFERENCES public.project_task_stages (company_id, project_id, id),
  FOREIGN KEY (company_id, project_id, parent_task_id) REFERENCES public.project_tasks (company_id, project_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX project_tasks_stage_idx ON public.project_tasks (company_id, stage_id, position);
CREATE INDEX project_tasks_project_idx ON public.project_tasks (company_id, project_id);
CREATE INDEX project_tasks_parent_idx ON public.project_tasks (company_id, parent_task_id) WHERE parent_task_id IS NOT NULL;
CREATE INDEX project_tasks_deadline_idx ON public.project_tasks (company_id, deadline) WHERE deadline IS NOT NULL;

CREATE TABLE public.project_task_assignees (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  task_id     uuid NOT NULL,
  employee_id uuid NOT NULL,
  PRIMARY KEY (task_id, employee_id),
  FOREIGN KEY (company_id, task_id) REFERENCES public.project_tasks (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id)
);
CREATE INDEX project_task_assignees_employee_idx ON public.project_task_assignees (company_id, employee_id);

CREATE TABLE public.project_task_tag_links (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  task_id    uuid NOT NULL,
  tag_id     uuid NOT NULL,
  PRIMARY KEY (task_id, tag_id),
  FOREIGN KEY (company_id, task_id) REFERENCES public.project_tasks (company_id, id),
  FOREIGN KEY (company_id, tag_id) REFERENCES public.project_tags (company_id, id)
);
CREATE INDEX project_task_tag_links_company_idx ON public.project_task_tag_links (company_id, tag_id);

CREATE TABLE public.timesheet_lines (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  employee_id          uuid NOT NULL,
  project_id           uuid NOT NULL,
  task_id              uuid,
  work_date            date NOT NULL,
  minutes              integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  note                 text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  hourly_cost_centimes bigint NOT NULL CHECK (hourly_cost_centimes >= 0),
  status               text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated')),
  validated_by         uuid,
  validated_at         timestamptz,
  source               text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'shop')),
  client_event_id      uuid,
  created_by           uuid NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((status = 'validated') = (validated_at IS NOT NULL AND validated_by IS NOT NULL)),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id, task_id) REFERENCES public.project_tasks (company_id, project_id, id),
  FOREIGN KEY (company_id, validated_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX timesheet_lines_project_idx ON public.timesheet_lines (company_id, project_id);
CREATE INDEX timesheet_lines_task_idx ON public.timesheet_lines (company_id, task_id) WHERE task_id IS NOT NULL;
CREATE INDEX timesheet_lines_employee_idx ON public.timesheet_lines (company_id, employee_id, work_date);

ALTER TABLE public.project_tags OWNER TO app_owner;
ALTER TABLE public.project_tag_links OWNER TO app_owner;
ALTER TABLE public.project_task_stages OWNER TO app_owner;
ALTER TABLE public.project_tasks OWNER TO app_owner;
ALTER TABLE public.project_task_assignees OWNER TO app_owner;
ALTER TABLE public.project_task_tag_links OWNER TO app_owner;
ALTER TABLE public.timesheet_lines OWNER TO app_owner;

-- Cost kinds (section 8).
ALTER TABLE public.expense_categories
  ADD COLUMN cost_kind text NOT NULL DEFAULT 'other'
  CHECK (cost_kind IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other'));
GRANT INSERT (cost_kind), UPDATE (cost_kind) ON public.expense_categories TO app_user;
ALTER TABLE public.expenses
  ADD COLUMN cost_kind text CHECK (cost_kind IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other'));
ALTER TABLE public.supplier_invoice_lines
  ADD COLUMN cost_kind text CHECK (cost_kind IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other'));

-- The posted-row guards of 0026 / 0035, with cost_kind among the allowed columns.
DROP TRIGGER supplier_invoice_lines_immutable ON public.supplier_invoice_lines;
CREATE TRIGGER supplier_invoice_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'supplier_invoices', 'supplier_invoice_id', 'proposed,needs_check',
                                                         'project_id', 'cost_kind');
DROP TRIGGER expenses_immutable ON public.expenses;
CREATE TRIGGER expenses_immutable BEFORE UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check', 'project_id', 'status', 'cancelled_by',
                                                         'cancelled_at', 'cancel_reason', 'cost_kind');

-- ---------------------------------------------------------------------------------------------
-- 4. Triggers: seeded stages, frozen validated lines, audit
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_project_seed_stages() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    INSERT INTO public.project_task_stages (company_id, project_id, name, position, folded, is_closed)
    VALUES (NEW.company_id, NEW.id, 'À faire', 1, false, false),
           (NEW.company_id, NEW.id, 'En cours', 2, false, false),
           (NEW.company_id, NEW.id, 'Terminé', 3, true, true);
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.tg_project_seed_stages() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_project_seed_stages() FROM PUBLIC;
CREATE TRIGGER project_seed_stages AFTER INSERT ON public.projects
  FOR EACH ROW EXECUTE FUNCTION app.tg_project_seed_stages();

INSERT INTO public.project_task_stages (company_id, project_id, name, position, folded, is_closed)
SELECT p.company_id, p.id, s.name, s.position, s.folded, s.is_closed
  FROM public.projects p
 CROSS JOIN (VALUES ('À faire', 1, false, false), ('En cours', 2, false, false), ('Terminé', 3, true, true))
            AS s (name, position, folded, is_closed);

-- A validated line never changes and is never deleted, for every role (app_owner included).
CREATE FUNCTION app.tg_timesheet_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'validated' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_timesheet_frozen() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_timesheet_frozen() FROM PUBLIC;
CREATE TRIGGER timesheet_lines_frozen BEFORE UPDATE OR DELETE ON public.timesheet_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_timesheet_frozen();

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.project_tasks
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.timesheet_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 5. Row security and grants
-- ---------------------------------------------------------------------------------------------

-- The caller's own employee rows (employees is behind employees.view; this reads only one's own ids).
CREATE FUNCTION app._my_employee_ids() RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(e.id), '{}')
      FROM public.employees e
     WHERE e.company_id = app.current_company_id() AND e.user_id = app.current_user_id()
  $$;
ALTER FUNCTION app._my_employee_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._my_employee_ids() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._my_employee_ids() TO app_user;

ALTER TABLE public.project_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_tag_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_task_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_task_assignees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_task_tag_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.timesheet_lines ENABLE ROW LEVEL SECURITY;

-- Every member reads (as projects); written only through app.* functions.
CREATE POLICY project_tags_select ON public.project_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY project_tag_links_select ON public.project_tag_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY project_task_stages_select ON public.project_task_stages FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY project_tasks_select ON public.project_tasks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY project_task_assignees_select ON public.project_task_assignees FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY project_task_tag_links_select ON public.project_task_tag_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
-- Own lines with timesheets.log; every line with timesheets.approve or tasks.manage (+ timesheets.log).
CREATE POLICY timesheet_lines_select ON public.timesheet_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('timesheets.log'))
         AND ((SELECT app.has_permission('timesheets.approve'))
              OR (SELECT app.has_permission('tasks.manage'))
              OR employee_id IN (SELECT unnest(app._my_employee_ids()))));

GRANT SELECT ON public.project_tags, public.project_tag_links, public.project_task_stages, public.project_tasks,
                public.project_task_assignees, public.project_task_tag_links TO app_user;
GRANT SELECT (id, company_id, employee_id, project_id, task_id, work_date, minutes, note, status, validated_by, validated_at,
              source, client_event_id, created_by, created_at) ON public.timesheet_lines TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Small helpers
-- ---------------------------------------------------------------------------------------------

-- Names and faces of the company's employees (inactive ones too, for old lines). Every member may
-- see faces (as app.list_employee_faces); no wage, no login link.
CREATE FUNCTION app.employee_cards() RETURNS TABLE (id uuid, display_name text, face_photo_path text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT e.id, e.display_name, e.face_photo_path
      FROM public.employees e
     WHERE e.company_id = app.current_company_id()
  $$;

-- Minutes logged (draft + validated) per task / per project, whoever logged them. Minutes are not a
-- cost; the lines themselves stay behind the timesheet_lines policy.
CREATE FUNCTION app.task_spent_minutes(p_task_ids uuid[]) RETURNS TABLE (task_id uuid, minutes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.task_id, sum(l.minutes)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id() AND l.task_id = ANY (p_task_ids)
     GROUP BY l.task_id
  $$;

CREATE FUNCTION app.project_spent_minutes(p_project_ids uuid[]) RETURNS TABLE (project_id uuid, minutes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.project_id, sum(l.minutes)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id() AND l.project_id = ANY (p_project_ids)
     GROUP BY l.project_id
  $$;

-- The line's cost round(minutes x copied hourly cost / 60) when the caller holds costs.view, else
-- NULL (also NULL for an id not of the company). It checks costs.view only, not the line's own
-- visibility rule: costs.view requires wages.view, and only timesheets.list calls it.
CREATE FUNCTION app.timesheet_line_cost(p_line_id uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT round(l.minutes::numeric * l.hourly_cost_centimes / 60)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = app.current_company_id() AND l.id = p_line_id AND app.has_permission('costs.view')
  $$;

-- True when the employee has a step tap on that Casablanca day (possible double count, flagged only).
CREATE FUNCTION app.timesheet_overlaps_steps(p_employee_id uuid, p_day date) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.step_events e
                    WHERE e.company_id = app.current_company_id() AND e.employee_id = p_employee_id
                      AND e.device_at >= (p_day::timestamp AT TIME ZONE 'Africa/Casablanca')
                      AND e.device_at < ((p_day + 1)::timestamp AT TIME ZONE 'Africa/Casablanca'))
  $$;

-- Validated timesheet labour of a project (no permission check: internal, callers check costs.view).
CREATE FUNCTION app._timesheet_labour(p_company uuid, p_project_id uuid, OUT minutes bigint, OUT centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(l.minutes), 0)::bigint,
           coalesce(sum(round(l.minutes::numeric * l.hourly_cost_centimes / 60)), 0)::bigint
      FROM public.timesheet_lines l
     WHERE l.company_id = p_company AND l.project_id = p_project_id AND l.status = 'validated'
  $$;

-- Locks every stage row of a project (by id). Every write that places a task calls it first.
CREATE FUNCTION app._lock_project_stages(p_company uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM (SELECT s.id FROM public.project_task_stages s
                     WHERE s.company_id = p_company AND s.project_id = p_project_id
                     ORDER BY s.id FOR UPDATE) x;
  END
  $$;

-- Renumbers one stage 1..n (position, then id), writing only rows that change.
CREATE FUNCTION app._renumber_stage(p_company uuid, p_stage_id uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.project_tasks x SET position = o.n
      FROM (SELECT t.id, row_number() OVER (ORDER BY t.position, t.id)::int AS n
              FROM public.project_tasks t WHERE t.company_id = p_company AND t.stage_id = p_stage_id) o
     WHERE x.id = o.id AND x.position <> o.n
  $$;

-- A task that writes may be changed: of the company (not_found), project open (project_closed).
-- Returns the row, locked (after the project's stages, see the lock order).
CREATE FUNCTION app._task_for_write(p_task_id uuid) RETURNS public.project_tasks
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_project uuid;
    t public.project_tasks%ROWTYPE;
  BEGIN
    SELECT x.project_id INTO v_project FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_task_id;
    IF v_project IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, v_project);
    SELECT * INTO t FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_task_id FOR UPDATE;
    PERFORM app._require_open_project(t.project_id);
    RETURN t;
  END
  $$;

-- Tag ids (json array of uuids, NULL = none): each of the company, else not_found. Deduplicated.
CREATE FUNCTION app._project_tag_ids(p jsonb) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid[];
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
      RETURN '{}';
    END IF;
    IF jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 50
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e) <> 'string') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v := ARRAY(SELECT DISTINCT (e #>> '{}')::uuid FROM jsonb_array_elements(p) e);
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    IF EXISTS (SELECT 1 FROM unnest(v) x(id)
                WHERE NOT EXISTS (SELECT 1 FROM public.project_tags g WHERE g.company_id = app.current_company_id() AND g.id = x.id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

-- Employee ids (uuid array): each an employee of the company (not_found). Deduplicated.
CREATE FUNCTION app._employee_ids(p uuid[]) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid[] := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p, '{}')) x WHERE x IS NOT NULL);
  BEGIN
    IF cardinality(v) > 50 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(v) x(id)
                WHERE NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = app.current_company_id() AND e.id = x.id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Projects
-- ---------------------------------------------------------------------------------------------

-- Internal: applies the optional keys of a project create / update (absent key = unchanged).
CREATE FUNCTION app._project_apply_fields(p_project_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    p public.projects%ROWTYPE;
    v_tags uuid[];
    v_n numeric;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['name', 'photo_path', 'customer_id', 'manager_user_id', 'description',
                                           'allocated_minutes', 'task_label', 'tag_ids']);
    SELECT * INTO p FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_fields ? 'name' THEN
      p.name := app._j_text(p_fields, 'name');
      IF p.name IS NULL OR length(p.name) > 120 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'photo_path' THEN
      p.photo_path := app._j_text(p_fields, 'photo_path');
      IF p.photo_path IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'customer_id' THEN
      p.customer_id := app._j_uuid(p_fields, 'customer_id');
      IF p.customer_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p.customer_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'manager_user_id' THEN
      p.manager_user_id := app._j_uuid(p_fields, 'manager_user_id');
      IF p.manager_user_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = c AND m.user_id = p.manager_user_id AND m.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'description' THEN
      IF jsonb_typeof(p_fields -> 'description') NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      p.description := coalesce(p_fields ->> 'description', '');
      IF length(p.description) > 20000 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'allocated_minutes' THEN
      v_n := app._j_num(p_fields, 'allocated_minutes');
      IF v_n IS NOT NULL AND (v_n <> trunc(v_n) OR v_n < 0 OR v_n > 10000000) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      p.allocated_minutes := v_n::integer;
    END IF;
    IF p_fields ? 'task_label' THEN
      p.task_label := app._j_text(p_fields, 'task_label');
      IF length(p.task_label) > 60 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    UPDATE public.projects
       SET name = p.name, photo_path = p.photo_path, customer_id = p.customer_id, manager_user_id = p.manager_user_id,
           description = p.description, allocated_minutes = p.allocated_minutes, task_label = p.task_label
     WHERE id = p.id
       AND (name, photo_path, customer_id, manager_user_id, description, allocated_minutes, task_label)
           IS DISTINCT FROM (p.name, p.photo_path, p.customer_id, p.manager_user_id, p.description, p.allocated_minutes, p.task_label);
    IF p_fields ? 'tag_ids' THEN
      v_tags := app._project_tag_ids(p_fields -> 'tag_ids');
      DELETE FROM public.project_tag_links l WHERE l.company_id = c AND l.project_id = p.id AND NOT (l.tag_id = ANY (v_tags));
      INSERT INTO public.project_tag_links (company_id, project_id, tag_id)
      SELECT c, p.id, x FROM unnest(v_tags) x ON CONFLICT DO NOTHING;
    END IF;
  END
  $$;

-- projects.manage. A new draft project (number of the year, three stages) + the optional keys.
-- Same event + same content -> the first id.
CREATE FUNCTION app.project_create_once(p_event uuid, p_name text, p_photo_path text, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('projects.manage');
    h := md5(jsonb_build_array(p_name, p_photo_path, p_fields)::text);
    v := app._event_begin(p_event, 'project_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 120 OR p_photo_path IS NULL OR btrim(p_photo_path) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app.create_project(btrim(p_name), p_photo_path);
    PERFORM app._project_apply_fields(v, coalesce(p_fields, '{}'::jsonb));
    RETURN app._event_end(p_event, 'project_create', h, v);
  END
  $$;

-- projects.manage. Any status (description and team stay editable on a closed project).
CREATE FUNCTION app.project_update(p_project_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('projects.manage');
    PERFORM app._project_apply_fields(p_project_id, p_fields);
  END
  $$;

-- projects.manage. NULL clears the dot.
CREATE FUNCTION app.project_set_health(p_project_id uuid, p_health text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('projects.manage');
    IF p_health IS NOT NULL AND p_health NOT IN ('on_track', 'at_risk', 'off_track', 'on_hold', 'done') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.projects SET health = p_health
     WHERE company_id = app.current_company_id() AND id = p_project_id AND health IS DISTINCT FROM p_health;
    IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = app.current_company_id() AND x.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- projects.manage. New tag (p_id NULL) or rename / recolour. Same name (any case) -> code_taken.
CREATE FUNCTION app.project_tag_save(p_id uuid, p_name text, p_color integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('projects.manage');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 60 OR p_color IS NULL OR p_color NOT BETWEEN 0 AND 11 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.project_tags (company_id, name, color) VALUES (c, btrim(p_name), p_color) RETURNING id INTO v;
      ELSE
        UPDATE public.project_tags SET name = btrim(p_name), color = p_color WHERE company_id = c AND id = p_id RETURNING id INTO v;
        IF v IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Stages
-- ---------------------------------------------------------------------------------------------

-- tasks.manage. New stage at the end (p_id NULL) or rename / fold / closed flag. Open project only.
CREATE FUNCTION app.task_stage_save(p_project_id uuid, p_id uuid, p_name text, p_folded boolean, p_is_closed boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 60 OR p_folded IS NULL OR p_is_closed IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF p_id IS NULL THEN
      IF (SELECT count(*) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id) >= 30 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.project_task_stages (company_id, project_id, name, position, folded, is_closed)
      VALUES (c, p_project_id, btrim(p_name),
              coalesce((SELECT max(s.position) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id), 0) + 1,
              p_folded, p_is_closed)
      RETURNING id INTO v;
    ELSE
      UPDATE public.project_task_stages SET name = btrim(p_name), folded = p_folded, is_closed = p_is_closed
       WHERE company_id = c AND project_id = p_project_id AND id = p_id
      RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN v;
  END
  $$;

-- tasks.manage. p_stage_ids = every stage of the project exactly once, in the new order.
CREATE FUNCTION app.task_stages_reorder(p_project_id uuid, p_stage_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF p_stage_ids IS NULL OR cardinality(p_stage_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_stage_ids) x)
       OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_stage_ids) x)
          IS DISTINCT FROM (SELECT array_agg(s.id ORDER BY s.id) FROM public.project_task_stages s WHERE s.company_id = c AND s.project_id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.project_task_stages s SET position = o.n
      FROM unnest(p_stage_ids) WITH ORDINALITY AS o (id, n)
     WHERE s.company_id = c AND s.id = o.id AND s.position <> o.n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Tasks
-- ---------------------------------------------------------------------------------------------

-- Internal: the optional keys of a task create / update (absent key = unchanged). Not stage / state.
CREATE FUNCTION app._task_apply_fields(p_task_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.project_tasks%ROWTYPE;
    v_n numeric;
    v_tags uuid[];
    v_emps uuid[];
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['title', 'parent_task_id', 'priority', 'deadline', 'planned_minutes', 'description',
                                           'photo_path', 'assignee_ids', 'tag_ids']);
    SELECT * INTO t FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_task_id;
    IF p_fields ? 'title' THEN
      t.title := app._j_text(p_fields, 'title');
      IF t.title IS NULL OR length(t.title) > 200 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'parent_task_id' THEN
      t.parent_task_id := app._j_uuid(p_fields, 'parent_task_id');
      IF t.parent_task_id IS NOT NULL THEN
        -- One level: the parent is a task of the same project without a parent, and this task has no sub-task.
        IF NOT EXISTS (SELECT 1 FROM public.project_tasks x
                        WHERE x.company_id = c AND x.id = t.parent_task_id AND x.project_id = t.project_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        IF t.parent_task_id = t.id
           OR EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.company_id = c AND x.id = t.parent_task_id AND x.parent_task_id IS NOT NULL)
           OR EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.company_id = c AND x.parent_task_id = t.id) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
    END IF;
    IF p_fields ? 'priority' THEN
      v_n := app._j_num(p_fields, 'priority');
      IF v_n IS NULL OR v_n NOT IN (0, 1) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      t.priority := v_n::smallint;
    END IF;
    IF p_fields ? 'deadline' THEN
      t.deadline := app._j_date(p_fields, 'deadline');
    END IF;
    IF p_fields ? 'planned_minutes' THEN
      v_n := app._j_num(p_fields, 'planned_minutes');
      IF v_n IS NOT NULL AND (v_n <> trunc(v_n) OR v_n < 0 OR v_n > 10000000) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      t.planned_minutes := v_n::integer;
    END IF;
    IF p_fields ? 'description' THEN
      IF jsonb_typeof(p_fields -> 'description') NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      t.description := coalesce(p_fields ->> 'description', '');
      IF length(t.description) > 20000 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'photo_path' THEN
      t.photo_path := app._j_text(p_fields, 'photo_path');
    END IF;
    UPDATE public.project_tasks
       SET title = t.title, parent_task_id = t.parent_task_id, priority = t.priority, deadline = t.deadline,
           planned_minutes = t.planned_minutes, description = t.description, photo_path = t.photo_path
     WHERE id = t.id
       AND (title, parent_task_id, priority, deadline, planned_minutes, description, photo_path)
           IS DISTINCT FROM (t.title, t.parent_task_id, t.priority, t.deadline, t.planned_minutes, t.description, t.photo_path);
    IF p_fields ? 'tag_ids' THEN
      v_tags := app._project_tag_ids(p_fields -> 'tag_ids');
      DELETE FROM public.project_task_tag_links l WHERE l.company_id = c AND l.task_id = t.id AND NOT (l.tag_id = ANY (v_tags));
      INSERT INTO public.project_task_tag_links (company_id, task_id, tag_id)
      SELECT c, t.id, x FROM unnest(v_tags) x ON CONFLICT DO NOTHING;
    END IF;
    IF p_fields ? 'assignee_ids' THEN
      IF jsonb_typeof(p_fields -> 'assignee_ids') NOT IN ('array', 'null')
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_fields -> 'assignee_ids', '[]')) e WHERE jsonb_typeof(e) <> 'string') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      BEGIN
        v_emps := ARRAY(SELECT (e #>> '{}')::uuid FROM jsonb_array_elements(coalesce(p_fields -> 'assignee_ids', '[]')) e);
      EXCEPTION WHEN data_exception THEN
        RAISE EXCEPTION 'invalid_event';
      END;
      PERFORM app._task_set_assignees(t.id, v_emps);
    END IF;
  END
  $$;

CREATE FUNCTION app._task_set_assignees(p_task_id uuid, p_employee_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid[] := app._employee_ids(p_employee_ids);
  BEGIN
    DELETE FROM public.project_task_assignees a WHERE a.company_id = c AND a.task_id = p_task_id AND NOT (a.employee_id = ANY (v));
    INSERT INTO public.project_task_assignees (company_id, task_id, employee_id)
    SELECT c, p_task_id, x FROM unnest(v) x ON CONFLICT DO NOTHING;
  END
  $$;

-- Internal: state + closed_at.
CREATE FUNCTION app._task_write_state(p_task_id uuid, p_state text) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.project_tasks
       SET state = p_state,
           closed_at = CASE WHEN p_state IN ('done', 'cancelled') THEN coalesce(closed_at, now()) END
     WHERE id = p_task_id AND state IS DISTINCT FROM p_state
  $$;

-- tasks.manage. New task at the end of its stage (the project's first stage when NULL). Open project.
CREATE FUNCTION app.task_create_once(p_event uuid, p_project_id uuid, p_title text, p_stage_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    v_stage uuid := p_stage_id;
    v_closed boolean;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project_id, p_title, p_stage_id, p_fields)::text);
    v := app._event_begin(p_event, 'task_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_title IS NULL OR btrim(p_title) = '' OR length(btrim(p_title)) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._lock_project_stages(c, p_project_id);
    PERFORM app._require_open_project(p_project_id);
    IF v_stage IS NULL THEN
      SELECT s.id INTO v_stage FROM public.project_task_stages s
       WHERE s.company_id = c AND s.project_id = p_project_id ORDER BY s.position, s.id LIMIT 1;
    END IF;
    SELECT s.is_closed INTO v_closed FROM public.project_task_stages s
     WHERE s.company_id = c AND s.project_id = p_project_id AND s.id = v_stage;
    IF v_closed IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.project_tasks (company_id, project_id, title, stage_id, position, state, closed_at, created_by)
    VALUES (c, p_project_id, btrim(p_title), v_stage,
            coalesce((SELECT max(t.position) FROM public.project_tasks t WHERE t.company_id = c AND t.stage_id = v_stage), 0) + 1,
            CASE WHEN v_closed THEN 'done' ELSE 'in_progress' END, CASE WHEN v_closed THEN now() END,
            app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._task_apply_fields(v, coalesce(p_fields, '{}'::jsonb));
    RETURN app._event_end(p_event, 'task_create', h, v);
  END
  $$;

-- tasks.manage.
CREATE FUNCTION app.task_update(p_task_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    PERFORM app._task_for_write(p_task_id);
    PERFORM app._task_apply_fields(p_task_id, p_fields);
  END
  $$;

-- tasks.manage. The drag: the task goes to p_stage_id, right after p_after_task_id (NULL = first).
-- Positions are given by the server (1..n in each stage touched). Into a closed stage -> done; a done
-- task out of a closed stage -> in_progress.
CREATE FUNCTION app.task_set_stage(p_task_id uuid, p_stage_id uuid, p_after_task_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.project_tasks%ROWTYPE;
    v_closed boolean;
    v_was_closed boolean;
    v_ids uuid[];
    v_at integer;
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    c := app.current_company_id();
    t := app._task_for_write(p_task_id);
    SELECT s.is_closed INTO v_closed FROM public.project_task_stages s
     WHERE s.company_id = c AND s.project_id = t.project_id AND s.id = p_stage_id;
    IF v_closed IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_after_task_id = p_task_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_after_task_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_after_task_id AND x.stage_id = p_stage_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT s.is_closed INTO v_was_closed FROM public.project_task_stages s WHERE s.id = t.stage_id;

    v_ids := ARRAY(SELECT x.id FROM public.project_tasks x
                    WHERE x.company_id = c AND x.stage_id = p_stage_id AND x.id <> p_task_id
                    ORDER BY x.position, x.id);
    v_at := CASE WHEN p_after_task_id IS NULL THEN 0 ELSE array_position(v_ids, p_after_task_id) END;
    v_ids := v_ids[1:v_at] || p_task_id || v_ids[v_at + 1:];
    UPDATE public.project_tasks x SET stage_id = p_stage_id, position = o.n
      FROM unnest(v_ids) WITH ORDINALITY AS o (id, n)
     WHERE x.company_id = c AND x.id = o.id AND (x.position <> o.n OR x.stage_id <> p_stage_id);
    IF t.stage_id <> p_stage_id THEN
      PERFORM app._renumber_stage(c, t.stage_id);
      IF v_closed AND t.state <> 'cancelled' THEN
        PERFORM app._task_write_state(p_task_id, 'done');
      ELSIF v_was_closed AND NOT v_closed AND t.state = 'done' THEN
        PERFORM app._task_write_state(p_task_id, 'in_progress');
      END IF;
    END IF;
  END
  $$;

-- tasks.manage.
CREATE FUNCTION app.task_set_state(p_task_id uuid, p_state text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    IF p_state IS NULL OR p_state NOT IN ('in_progress', 'changes_requested', 'approved', 'done', 'cancelled') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._task_for_write(p_task_id);
    PERFORM app._task_write_state(p_task_id, p_state);
  END
  $$;

-- tasks.manage. Replaces the assignees (employees of the company).
CREATE FUNCTION app.task_assign(p_task_id uuid, p_employee_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    IF p_employee_ids IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._task_for_write(p_task_id);
    PERFORM app._task_set_assignees(p_task_id, p_employee_ids);
  END
  $$;

-- tasks.manage.
CREATE FUNCTION app.task_archive(p_task_id uuid, p_archived boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tasks.manage');
    IF p_archived IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._task_for_write(p_task_id);
    UPDATE public.project_tasks SET archived = p_archived WHERE id = p_task_id AND archived <> p_archived;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Timesheets
-- ---------------------------------------------------------------------------------------------

-- Internal: may the caller write a line for this employee? Own employee with timesheets.log; another
-- one needs tasks.manage too. Employee of the company -> else not_found.
CREATE FUNCTION app._timesheet_employee_ok(p_employee_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_employee_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = app.current_company_id() AND e.id = p_employee_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT (p_employee_id = ANY (app._my_employee_ids())) AND NOT app.has_permission('tasks.manage') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

-- Internal: project open, task (when given) of that project, day not in the future (Casablanca).
CREATE FUNCTION app._timesheet_target_ok(p_project_id uuid, p_task_id uuid, p_date date, p_minutes integer) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_minutes IS NULL OR p_minutes < 1 OR p_minutes > 1440 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF p_date IS NULL OR p_date > (now() AT TIME ZONE 'Africa/Casablanca')::date OR p_date < date '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_project_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(p_project_id);
    IF p_task_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.project_tasks t
                        WHERE t.company_id = app.current_company_id() AND t.id = p_task_id AND t.project_id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- timesheets.log. p_employee_id NULL = the caller's own employee (not_found when none). The hourly
-- cost is copied now. Same event + same content -> the first id.
CREATE FUNCTION app.timesheet_log_once(p_event uuid, p_employee_id uuid, p_project_id uuid, p_task_id uuid, p_work_date date,
                                       p_minutes integer, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    v_emp uuid := p_employee_id;
    v_note text := btrim(coalesce(p_note, ''));
  BEGIN
    PERFORM app.require_permission('timesheets.log');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_employee_id, p_project_id, p_task_id, p_work_date, p_minutes, p_note)::text);
    v := app._event_begin(p_event, 'timesheet_log', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF v_emp IS NULL THEN
      IF cardinality(app._my_employee_ids()) <> 1 THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_emp := (app._my_employee_ids())[1];
    END IF;
    PERFORM app._timesheet_employee_ok(v_emp);
    IF length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._timesheet_target_ok(p_project_id, p_task_id, p_work_date, p_minutes);
    INSERT INTO public.timesheet_lines (company_id, employee_id, project_id, task_id, work_date, minutes, note,
                                        hourly_cost_centimes, source, client_event_id, created_by)
    SELECT c, v_emp, p_project_id, p_task_id, p_work_date, p_minutes, v_note, e.hourly_cost_centimes, 'manual', p_event,
           app.current_user_id()
      FROM public.employees e WHERE e.company_id = c AND e.id = v_emp
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'timesheet_log', h, v);
  END
  $$;

-- Internal: the draft line, locked, that the caller may change (else not_found / forbidden_role /
-- immutable_row for a validated one).
CREATE FUNCTION app._timesheet_for_write(p_line_id uuid) RETURNS public.timesheet_lines
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l public.timesheet_lines%ROWTYPE;
  BEGIN
    SELECT * INTO l FROM public.timesheet_lines x WHERE x.company_id = app.current_company_id() AND x.id = p_line_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._timesheet_employee_ok(l.employee_id);
    IF l.status = 'validated' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN l;
  END
  $$;

-- timesheets.log. A draft line; keys employee_id, project_id, task_id, work_date, minutes, note.
CREATE FUNCTION app.timesheet_update(p_line_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    l public.timesheet_lines%ROWTYPE;
    v_n numeric;
  BEGIN
    PERFORM app.require_permission('timesheets.log');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['employee_id', 'project_id', 'task_id', 'work_date', 'minutes', 'note']);
    l := app._timesheet_for_write(p_line_id);
    PERFORM app._require_open_project(l.project_id);
    IF p_fields ? 'employee_id' THEN
      l.employee_id := app._j_uuid(p_fields, 'employee_id');
      PERFORM app._timesheet_employee_ok(l.employee_id);
      SELECT e.hourly_cost_centimes INTO l.hourly_cost_centimes FROM public.employees e WHERE e.company_id = c AND e.id = l.employee_id;
    END IF;
    IF p_fields ? 'project_id' THEN
      l.project_id := app._j_uuid(p_fields, 'project_id');
      IF NOT (p_fields ? 'task_id') THEN
        l.task_id := NULL;
      END IF;
    END IF;
    IF p_fields ? 'task_id' THEN
      l.task_id := app._j_uuid(p_fields, 'task_id');
    END IF;
    IF p_fields ? 'work_date' THEN
      l.work_date := app._j_date(p_fields, 'work_date');
    END IF;
    IF p_fields ? 'minutes' THEN
      v_n := app._j_num(p_fields, 'minutes');
      IF v_n IS NULL OR v_n <> trunc(v_n) OR v_n < 1 OR v_n > 1440 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      l.minutes := v_n::integer;
    END IF;
    IF p_fields ? 'note' THEN
      IF jsonb_typeof(p_fields -> 'note') NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      l.note := btrim(coalesce(p_fields ->> 'note', ''));
      IF length(l.note) > 500 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    PERFORM app._timesheet_target_ok(l.project_id, l.task_id, l.work_date, l.minutes);
    UPDATE public.timesheet_lines
       SET employee_id = l.employee_id, project_id = l.project_id, task_id = l.task_id, work_date = l.work_date,
           minutes = l.minutes, note = l.note, hourly_cost_centimes = l.hourly_cost_centimes
     WHERE id = l.id;
  END
  $$;

-- timesheets.log. Deletes a draft line (own, or with tasks.manage).
CREATE FUNCTION app.timesheet_delete_draft(p_line_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l public.timesheet_lines%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('timesheets.log');
    l := app._timesheet_for_write(p_line_id);
    DELETE FROM public.timesheet_lines WHERE id = l.id;
  END
  $$;

-- timesheets.approve. Validates draft lines (already validated ones are skipped). Any id not of the
-- company -> not_found; a line on a closed / cancelled project -> project_closed. Returns how many
-- lines this call validated.
CREATE FUNCTION app.timesheet_validate(p_line_ids uuid[]) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ids uuid[];
    v_p uuid;
    n integer;
  BEGIN
    PERFORM app.require_permission('timesheets.approve');
    c := app.current_company_id();
    v_ids := ARRAY(SELECT DISTINCT x FROM unnest(coalesce(p_line_ids, '{}')) x WHERE x IS NOT NULL);
    IF cardinality(v_ids) = 0 OR cardinality(v_ids) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (SELECT count(*) FROM public.timesheet_lines l WHERE l.company_id = c AND l.id = ANY (v_ids)) <> cardinality(v_ids) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR v_p IN SELECT DISTINCT l.project_id FROM public.timesheet_lines l
                WHERE l.company_id = c AND l.id = ANY (v_ids) AND l.status = 'draft' ORDER BY l.project_id LOOP
      PERFORM app._require_open_project(v_p);
    END LOOP;
    UPDATE public.timesheet_lines
       SET status = 'validated', validated_by = app.current_user_id(), validated_at = now()
     WHERE company_id = c AND id = ANY (v_ids) AND status = 'draft';
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Costs: actuals restated, cost by kind, sheet
-- ---------------------------------------------------------------------------------------------

-- costs.view. Same body as 0034, plus validated timesheet lines in the labour (header 7).
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    v_ht boolean;
    ts record;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    SELECT * INTO ts FROM app._timesheet_labour(v_company, p_project_id);
    IF ts.minutes > 0 THEN
      res.labour_minutes := res.labour_minutes + ts.minutes;
      res.labour_centimes := res.labour_centimes + ts.centimes;
    END IF;

    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;

-- costs.view. Every line of the "other" figure, with its kind (same rows and amounts as
-- app.project_actuals: confirmed bill lines without an item, credit notes negative; confirmed
-- expenses; each on the company cost basis).
CREATE FUNCTION app.project_cost_lines(p_project_id uuid)
  RETURNS TABLE (source text, id uuid, doc_id uuid, doc_date date, label text, kind text, kind_set boolean, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_ht boolean;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;
    RETURN QUERY
      SELECT x.source, x.id, x.doc_id, x.doc_date, x.label, x.kind, x.kind_set, x.amount
        FROM (
          SELECT 'supplier_invoice_line'::text AS source, l.id, s.id AS doc_id, s.invoice_date AS doc_date,
                 coalesce(nullif(btrim(l.description), ''), su.name, s.supplier_ref) AS label,
                 coalesce(l.cost_kind, 'other') AS kind, l.cost_kind IS NOT NULL AS kind_set,
                 (CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
                  * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END))::bigint AS amount
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
            LEFT JOIN public.suppliers su ON su.company_id = s.company_id AND su.id = s.supplier_id
           WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
             AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
          UNION ALL
          SELECT 'expense', e.id, e.id, e.expense_date, coalesce(cat.name, su.name),
                 coalesce(e.cost_kind, cat.cost_kind, 'other'), e.cost_kind IS NOT NULL,
                 (e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END)::bigint
            FROM public.expenses e
            LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
            LEFT JOIN public.suppliers su ON su.company_id = e.company_id AND su.id = e.supplier_id
           WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
        ) x
       ORDER BY x.doc_date NULLS LAST, x.source, x.id;
  END
  $$;

-- costs.view. The "other" figure by kind: one row per kind, in a fixed order, 0 when none. Their sum
-- equals app.project_actuals(p).other_centimes.
CREATE FUNCTION app.project_other_by_kind(p_project_id uuid) RETURNS TABLE (kind text, amount_centimes bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH lines AS MATERIALIZED (SELECT * FROM app.project_cost_lines(p_project_id))
    SELECT k.kind, coalesce((SELECT sum(l.amount_centimes) FROM lines l WHERE l.kind = k.kind), 0)::bigint
      FROM unnest(ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other']) WITH ORDINALITY AS k (kind, n)
     ORDER BY k.n
  $$;

-- projects.assign_run (as app.assign_cost_to_project). Kind of one "other" cost: a supplier bill line
-- without an item, or an expense; NULL = back to the default (other / the expense's category kind).
-- Allowed on confirmed rows (only this column). A closed / cancelled project -> project_closed.
CREATE FUNCTION app.set_project_cost_kind(p_source text, p_id uuid, p_kind text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_project uuid;
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    c := app.current_company_id();
    IF p_kind IS NOT NULL AND p_kind NOT IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_source IS NOT DISTINCT FROM 'supplier_invoice_line' THEN
      SELECT l.project_id, l.item_id INTO v_project, v_item FROM public.supplier_invoice_lines l
       WHERE l.company_id = c AND l.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_item IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.supplier_invoice_lines SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSIF p_source IS NOT DISTINCT FROM 'expense' THEN
      SELECT e.project_id INTO v_project FROM public.expenses e WHERE e.company_id = c AND e.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.expenses SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- costs.view. Planned vs real for the Bilan tab (M-PR-60), one json object:
--   planned: budget totals by kind (material, labour, overhead, other), total, sale price / VAT,
--            frozen (null without a budget row);
--   actual: app.project_actuals + labour split (steps / timesheets) + other by kind.
CREATE FUNCTION app.project_sheet(p_project_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    a app.project_actuals;
    ts record;
    b public.project_budgets%ROWTYPE;
    v_planned jsonb;
  BEGIN
    PERFORM app.require_permission('costs.view');
    c := app.current_company_id();
    a := app.project_actuals(p_project_id);   -- not_found for another company's project
    SELECT * INTO ts FROM app._timesheet_labour(c, p_project_id);
    SELECT * INTO b FROM public.project_budgets x WHERE x.company_id = c AND x.project_id = p_project_id;
    SELECT jsonb_object_agg(t.kind::text, t.planned_centimes) INTO v_planned FROM app.project_budget_totals(p_project_id) t;
    RETURN jsonb_build_object(
      'planned', jsonb_build_object(
        'materialCentimes', (v_planned ->> 'material')::bigint,
        'labourCentimes', (v_planned ->> 'labour')::bigint,
        'overheadCentimes', (v_planned ->> 'overhead')::bigint,
        'otherCentimes', (v_planned ->> 'other')::bigint,
        'totalCentimes', (SELECT sum(v.value::bigint) FROM jsonb_each_text(v_planned) v),
        'salePriceCentimes', b.planned_sale_price_centimes,
        'saleVatCentimes', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.planned_sale_vat_centimes END,
        'frozen', CASE WHEN b.project_id IS NULL THEN NULL ELSE b.frozen_at IS NOT NULL END),
      'actual', jsonb_build_object(
        'materialsCentimes', a.materials_centimes,
        'labourMinutes', a.labour_minutes::text,
        'labourCentimes', a.labour_centimes,
        'stepLabourCentimes', a.labour_centimes - ts.centimes,
        'timesheetMinutes', ts.minutes,
        'timesheetLabourCentimes', ts.centimes,
        'otherCentimes', a.other_centimes,
        'otherByKind', (SELECT jsonb_object_agg(k.kind, k.amount_centimes) FROM app.project_other_by_kind(p_project_id) k),
        'totalCostCentimes', a.total_cost_centimes,
        'salePriceCentimes', a.sale_price_centimes,
        'saleVatCentimes', CASE WHEN a.sale_price_centimes IS NULL THEN NULL ELSE a.sale_vat_centimes END,
        'grossMarginCentimes', a.gross_margin_centimes,
        'grossMarginBp', a.gross_margin_bp));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 12. Journal
-- ---------------------------------------------------------------------------------------------

-- projects.manage. Dated events of the project and of its linked records, newest first, keyset
-- paged on (at, item_id). Each linked kind is shown only to who may see it (header 9). `at` is cut to
-- the millisecond (date_trunc) for the value returned, the order and the cursor comparison: the API
-- carries timestamps as JS dates (milliseconds), and rows written in one transaction share now(), so
-- a microsecond cursor would skip the rest of a same-millisecond batch (Verdict PJ1 F1).
CREATE FUNCTION app.project_journal(p_project_id uuid, p_before_at timestamptz, p_before_id text, p_limit integer)
  RETURNS TABLE (item_id text, at timestamptz, kind text, record_type text, record_id uuid, label text,
                 amount_centimes bigint, author_name text, body text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_sales boolean;
    v_purch boolean;
    v_exp boolean;
    v_tasks boolean;
    v_drive boolean;
  BEGIN
    PERFORM app.require_permission('projects.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 101 OR ((p_before_at IS NULL) <> (p_before_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_sales := app.has_permission('sales.view');
    v_purch := app.has_permission('purchases.view');
    v_exp := app.has_permission('expenses.view');
    v_tasks := app.has_permission('tasks.manage');
    v_drive := app.has_permission('drive.view');
    RETURN QUERY
      WITH ev AS (
        SELECT 'project:' || p.id || ':created' AS item_id, p.created_at AS at, 'project_created'::text AS kind,
               'project'::text AS record_type, p.id AS record_id, p.name AS label, NULL::bigint AS amount,
               p.created_by AS author, NULL::text AS body
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id
        UNION ALL
        SELECT 'project:' || p.id || ':accepted', p.accepted_at, 'project_accepted', 'project', p.id, p.name, NULL, NULL, NULL
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id AND p.accepted_at IS NOT NULL
        UNION ALL
        SELECT 'project:' || p.id || ':closed', p.closed_at, 'project_closed', 'project', p.id, p.name, NULL, NULL, NULL
          FROM public.projects p WHERE p.company_id = c AND p.id = p_project_id AND p.closed_at IS NOT NULL
        UNION ALL
        SELECT 'note:' || n.id, n.created_at, 'note', 'project', n.record_id, NULL, NULL, n.author_user_id, n.body
          FROM public.record_notes n
         WHERE n.company_id = c AND n.record_type = 'project' AND n.record_id = p_project_id AND n.deleted_at IS NULL
        UNION ALL
        SELECT 'note:' || n.id, n.created_at, 'note', 'project_task', n.record_id, t.title, NULL, n.author_user_id, n.body
          FROM public.record_notes n
          JOIN public.project_tasks t ON t.company_id = c AND t.id = n.record_id AND t.project_id = p_project_id
         WHERE v_tasks AND n.company_id = c AND n.record_type = 'project_task' AND n.deleted_at IS NULL
        UNION ALL
        SELECT 'task:' || t.id || ':created', t.created_at, 'task_created', 'project_task', t.id, t.title, NULL, t.created_by, NULL
          FROM public.project_tasks t WHERE t.company_id = c AND t.project_id = p_project_id
        UNION ALL
        SELECT 'task:' || t.id || ':closed', t.closed_at, 'task_' || t.state, 'project_task', t.id, t.title, NULL, NULL, NULL
          FROM public.project_tasks t WHERE t.company_id = c AND t.project_id = p_project_id AND t.closed_at IS NOT NULL
        UNION ALL
        SELECT 'quote:' || q.id, q.created_at, 'quote', 'quote', q.id, app._doc_display_number('quote', q.year, q.number),
               q.ttc_centimes, q.created_by, NULL
          FROM public.quotes q WHERE v_sales AND q.company_id = c AND q.project_id = p_project_id
        UNION ALL
        SELECT 'order:' || o.id, o.created_at, 'sales_order', 'sales_order', o.id, app._doc_display_number('sales_order', o.year, o.number),
               o.ttc_centimes, o.created_by, NULL
          FROM public.sales_orders o WHERE v_sales AND o.company_id = c AND o.project_id = p_project_id
        UNION ALL
        SELECT 'delivery:' || d.id, d.posted_at, 'delivery_posted', 'delivery_note', d.id,
               app._doc_display_number('delivery_note', d.year, d.number), NULL, d.posted_by, NULL
          FROM public.delivery_notes d
         WHERE v_sales AND d.company_id = c AND d.project_id = p_project_id AND d.status = 'posted' AND d.posted_at IS NOT NULL
        UNION ALL
        SELECT 'invoice:' || i.id, i.posted_at, CASE i.kind::text WHEN 'credit_note' THEN 'credit_note_posted' ELSE 'invoice_posted' END,
               'invoice', i.id, i.display_number, i.ttc_centimes, i.posted_by, NULL
          FROM public.invoices i
         WHERE v_sales AND i.company_id = c AND i.project_id = p_project_id AND i.status = 'posted' AND i.posted_at IS NOT NULL
        UNION ALL
        SELECT 'bill:' || s.id, s.decided_at, CASE s.kind::text WHEN 'credit_note' THEN 'supplier_credit_note' ELSE 'supplier_invoice' END,
               'supplier_invoice', s.id, coalesce(su.name, s.supplier_ref),
               (SELECT sum(coalesce(l.line_total_centimes, 0)) FROM public.supplier_invoice_lines l
                 WHERE l.supplier_invoice_id = s.id AND l.project_id = p_project_id)::bigint,
               s.decided_by, NULL
          FROM public.supplier_invoices s
          LEFT JOIN public.suppliers su ON su.company_id = s.company_id AND su.id = s.supplier_id
         WHERE v_purch AND s.company_id = c AND s.status = 'confirmed' AND s.decided_at IS NOT NULL
           AND EXISTS (SELECT 1 FROM public.supplier_invoice_lines l WHERE l.supplier_invoice_id = s.id AND l.project_id = p_project_id)
        UNION ALL
        SELECT 'expense:' || e.id, e.decided_at, 'expense', 'expense', e.id, cat.name, e.total_centimes, e.decided_by, NULL
          FROM public.expenses e
          LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
         WHERE v_exp AND e.company_id = c AND e.project_id = p_project_id AND e.status = 'confirmed' AND e.decided_at IS NOT NULL
        UNION ALL
        SELECT 'run:' || r.id || ':created', r.created_at, 'run_created', 'production_run', r.id, r.year || '-' || r.number, NULL, r.created_by, NULL
          FROM public.production_runs r WHERE r.company_id = c AND r.project_id = p_project_id
        UNION ALL
        SELECT 'run:' || r.id || ':closed', r.closed_at, 'run_closed', 'production_run', r.id, r.year || '-' || r.number, NULL, r.closed_by, NULL
          FROM public.production_runs r WHERE r.company_id = c AND r.project_id = p_project_id AND r.closed_at IS NOT NULL
        UNION ALL
        SELECT 'document:' || d.id, d.created_at, 'document', 'drive_document', d.id, d.name, NULL, d.owner_id, NULL
          FROM public.drive_documents d
         WHERE v_drive AND d.company_id = c AND d.trashed_at IS NULL
           AND ((d.linked_type = 'project' AND d.linked_id = p_project_id)
                OR (d.linked_type = 'project_task'
                    AND EXISTS (SELECT 1 FROM public.project_tasks t WHERE t.company_id = c AND t.id = d.linked_id AND t.project_id = p_project_id)))
           AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id)
      )
      SELECT ev.item_id, ev.at_ms, ev.kind, ev.record_type, ev.record_id, ev.label, ev.amount, u.display_name, ev.body
        FROM (SELECT e.*, date_trunc('milliseconds', e.at) AS at_ms FROM ev e WHERE e.at IS NOT NULL) ev
        LEFT JOIN public.users u ON u.id = ev.author
       WHERE p_before_at IS NULL OR (ev.at_ms, ev.item_id) < (date_trunc('milliseconds', p_before_at), p_before_id)
       ORDER BY ev.at_ms DESC, ev.item_id DESC
       LIMIT p_limit;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 12b. Close: refused while draft timesheet lines wait (Verdict PJ1 F2)
-- ---------------------------------------------------------------------------------------------

-- projects.close. Same as 0023, plus: a draft timesheet line on the project -> project_not_closable
-- (its labour could no longer be validated). cancel_project is unchanged (a cancelled job keeps its
-- drafts; they stay deletable). timesheet_log_once takes the project's share lock before writing, so
-- a new line and a close cannot cross.
CREATE OR REPLACE FUNCTION app.close_project(p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.close');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF v_status <> 'accepted'
       OR EXISTS (SELECT 1 FROM public.production_runs r
                   WHERE r.company_id = v_company AND r.project_id = p_project_id AND r.status = 'open')
       OR EXISTS (SELECT 1 FROM public.timesheet_lines l
                   WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.status = 'draft') THEN
      RAISE EXCEPTION 'project_not_closable';
    END IF;
    UPDATE public.projects
       SET status = 'closed', closed_at = now()
     WHERE company_id = v_company AND id = p_project_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 13. Chatter: project_task
-- ---------------------------------------------------------------------------------------------

-- Same as 0064, plus project_task (tasks.manage).
CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_found boolean;
    v_code text;
    v_dir text;
    v_extra boolean := true;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    CASE p_type
      WHEN 'quote' THEN v_found := EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'sales_order' THEN v_found := EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'delivery_note' THEN v_found := EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'invoice' THEN v_found := EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'customer' THEN v_found := EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'supplier' THEN v_found := EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'purchase_order' THEN v_found := EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'receipt' THEN v_found := EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'supplier_invoice' THEN v_found := EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'payment' THEN
        SELECT x.direction::text INTO v_dir FROM public.payments x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_dir IS NOT NULL;
        v_code := CASE WHEN v_dir = 'in' THEN 'payments.view' ELSE 'supplier_payments.view' END;
      WHEN 'expense' THEN v_found := EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = p_id); v_code := 'expenses.view';
      WHEN 'product' THEN v_found := EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'item' THEN v_found := EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'production_run' THEN v_found := EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'project' THEN v_found := EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_id); v_code := 'projects.manage';
      WHEN 'employee' THEN v_found := EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = p_id); v_code := 'employees.view';
      WHEN 'drive_document' THEN
        v_found := EXISTS (SELECT 1 FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'drive.view';
        v_extra := v_found AND app.drive_can_read(p_id);
      WHEN 'project_task' THEN
        v_found := EXISTS (SELECT 1 FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'tasks.manage';
      ELSE
        -- 0063 values whose table does not exist yet.
        v_found := false;
    END CASE;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (v_code IS NOT NULL AND NOT app.has_permission(v_code)) OR NOT v_extra THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
    END IF;
  END
  $$;

-- Same as 0045, plus project_task -> project_tasks (audited here).
CREATE OR REPLACE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_type
      WHEN 'quote' THEN 'quotes' WHEN 'sales_order' THEN 'sales_orders' WHEN 'delivery_note' THEN 'delivery_notes'
      WHEN 'invoice' THEN 'invoices' WHEN 'customer' THEN 'customers' WHEN 'supplier' THEN 'suppliers'
      WHEN 'purchase_order' THEN 'purchase_orders' WHEN 'receipt' THEN 'receipts' WHEN 'supplier_invoice' THEN 'supplier_invoices'
      WHEN 'payment' THEN 'payments' WHEN 'expense' THEN 'expenses' WHEN 'product' THEN 'products' WHEN 'item' THEN 'items'
      WHEN 'production_run' THEN 'production_runs' WHEN 'project' THEN 'projects' WHEN 'employee' THEN 'employees'
      WHEN 'project_task' THEN 'project_tasks' END
  $$;

INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('project_task', 'title', 'title', 'text', NULL),
  ('project_task', 'state', 'status', 'status', NULL),
  ('project_task', 'deadline', 'deadline', 'date', NULL);

-- ---------------------------------------------------------------------------------------------
-- 14. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no grant to app_user).
  FOREACH f IN ARRAY ARRAY[
    'app._timesheet_labour(uuid, uuid)',
    'app._lock_project_stages(uuid, uuid)',
    'app._renumber_stage(uuid, uuid)',
    'app._task_for_write(uuid)',
    'app._project_tag_ids(jsonb)',
    'app._employee_ids(uuid[])',
    'app._project_apply_fields(uuid, jsonb)',
    'app._task_apply_fields(uuid, jsonb)',
    'app._task_set_assignees(uuid, uuid[])',
    'app._task_write_state(uuid, text)',
    'app._timesheet_employee_ok(uuid)',
    'app._timesheet_target_ok(uuid, uuid, date, integer)',
    'app._timesheet_for_write(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- Called by app_user (each checks its own permission, or reveals nothing sensitive).
  FOREACH f IN ARRAY ARRAY[
    'app.employee_cards()',
    'app.task_spent_minutes(uuid[])',
    'app.project_spent_minutes(uuid[])',
    'app.timesheet_line_cost(uuid)',
    'app.timesheet_overlaps_steps(uuid, date)',
    'app.project_create_once(uuid, text, text, jsonb)',
    'app.project_update(uuid, jsonb)',
    'app.project_set_health(uuid, text)',
    'app.project_tag_save(uuid, text, integer)',
    'app.task_stage_save(uuid, uuid, text, boolean, boolean)',
    'app.task_stages_reorder(uuid, uuid[])',
    'app.task_create_once(uuid, uuid, text, uuid, jsonb)',
    'app.task_update(uuid, jsonb)',
    'app.task_set_stage(uuid, uuid, uuid)',
    'app.task_set_state(uuid, text)',
    'app.task_assign(uuid, uuid[])',
    'app.task_archive(uuid, boolean)',
    'app.timesheet_log_once(uuid, uuid, uuid, uuid, date, integer, text)',
    'app.timesheet_update(uuid, jsonb)',
    'app.timesheet_delete_draft(uuid)',
    'app.timesheet_validate(uuid[])',
    'app.project_cost_lines(uuid)',
    'app.project_other_by_kind(uuid)',
    'app.set_project_cost_kind(text, uuid, text)',
    'app.project_sheet(uuid)',
    'app.project_journal(uuid, timestamptz, text, integer)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
