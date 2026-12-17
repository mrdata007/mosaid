-- Project filing is separate from acceptance, cancellation and closing. Both
-- archive and soft removal retain the project, number and audit_row history.
ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS filing_state text NOT NULL DEFAULT 'active'
    CHECK (filing_state IN ('active', 'archived', 'removed')),
  ADD COLUMN IF NOT EXISTS filing_version integer NOT NULL DEFAULT 0 CHECK (filing_version >= 0);
GRANT SELECT (filing_state, filing_version) ON public.projects TO app_user;

-- This roster is metadata for managers. It never grants access, shares a
-- project, changes site membership or sends messages outside the company.
CREATE TABLE IF NOT EXISTS public.project_collaborators (
  company_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  assigned boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (company_id, project_id, user_id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.project_collaborators OWNER TO app_owner;
ALTER TABLE public.project_collaborators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_collaborators FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.project_collaborators FROM PUBLIC, app_user;
DROP POLICY IF EXISTS project_collaborators_owner ON public.project_collaborators;
CREATE POLICY project_collaborators_owner ON public.project_collaborators FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.project_collaborators
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('project_id', 'user_id');

-- Called only by the definer write below, after locking the parent project.
-- Count even records invisible to the operator, without revealing their details.
-- Empty budgets, default task stages and label assignments are project metadata.
CREATE OR REPLACE FUNCTION app._project_removal_blocked(p_company uuid, p_project uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = app, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.project_budgets b
     WHERE b.company_id = p_company AND b.project_id = p_project
       AND (b.frozen_at IS NOT NULL OR b.planned_sale_price_centimes IS NOT NULL
         OR b.planned_start IS NOT NULL OR b.planned_end IS NOT NULL)
  )
  OR EXISTS (SELECT 1 FROM public.project_budget_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.production_runs WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.stock_movements WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.quotes WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.sales_orders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.delivery_notes WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.invoices WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.expenses WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_collaborators WHERE company_id = p_company AND project_id = p_project AND assigned)
  OR EXISTS (SELECT 1 FROM public.project_tasks WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.timesheet_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.tenders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.locations WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.chantiers WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_lots WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_cost_lots WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.chantier_members WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.site_requests WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.worker_proposals WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.attendance_sheets WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.attendance_days WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.contracts WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.ledger_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.ledger_source_line_postings WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.finance_alerts WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.cost_basis_switch_project_adjustments WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.calc_project_links WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.drive_documents
              WHERE company_id = p_company AND linked_type = 'project' AND linked_id = p_project)
$$;
ALTER FUNCTION app._project_removal_blocked(uuid,uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._project_removal_blocked(uuid,uuid) FROM PUBLIC;

-- A removal sends only an unlinked draft to the recycle bin. Archiving
-- leaves financial documents, project history and the lifecycle untouched.
CREATE OR REPLACE FUNCTION app.project_file_once(
  p_event uuid, p_project uuid, p_version integer, p_action text
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  prior uuid;
  h text;
  rec public.projects%ROWTYPE;
BEGIN
  PERFORM app.require_permission('projects.manage');
  IF p_event IS NULL OR p_project IS NULL OR p_version IS NULL OR p_version < 0
     OR p_action IS NULL OR p_action NOT IN ('archive', 'restore', 'remove') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF app.can_see_project(p_project) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;

  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_project,
              p_version, p_action)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'project_filing', h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;

  SELECT * INTO rec FROM public.projects
   WHERE company_id = c AND id = p_project FOR UPDATE;
  IF NOT FOUND OR app.can_see_project(p_project) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;
  IF rec.filing_version <> p_version THEN RAISE EXCEPTION 'value_changed'; END IF;
  IF (p_action = 'restore') <> (rec.filing_state <> 'active') THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF p_action = 'remove' THEN
    IF rec.status <> 'draft' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    IF app._project_removal_blocked(c, p_project) THEN RAISE EXCEPTION 'document_linked'; END IF;
  END IF;
  UPDATE public.projects
     SET filing_state = CASE p_action WHEN 'archive' THEN 'archived' WHEN 'remove' THEN 'removed' ELSE 'active' END,
         filing_version = filing_version + 1
   WHERE company_id = c AND id = p_project;
  RETURN app._event_end(p_event, 'project_filing', h, p_project);
END
$$;
ALTER FUNCTION app.project_file_once(uuid,uuid,integer,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_file_once(uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_file_once(uuid,uuid,integer,text) TO app_user;

-- A stale form cannot edit or accept a project after it leaves the active list.
-- Restore only changes the filing fields. The existing lifecycle guards continue
-- to apply to active projects, including the rules for already closed work.
CREATE OR REPLACE FUNCTION app._project_filed_read_only() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, public, pg_temp
AS $$
BEGIN
  IF NEW.filing_state <> 'active' OR NEW.filing_version <> OLD.filing_version + 1 THEN
    RAISE EXCEPTION 'project_closed';
  END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION app._project_filed_read_only() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._project_filed_read_only() FROM PUBLIC;
CREATE OR REPLACE TRIGGER project_filed_read_only BEFORE UPDATE ON public.projects
  FOR EACH ROW WHEN (OLD.filing_state <> 'active') EXECUTE FUNCTION app._project_filed_read_only();

-- Serialize new links with project_file_once's FOR UPDATE. If a link wins,
-- removal sees it. If removal wins, even a stale writer cannot add a link to a
-- removed draft. Ordinary archived projects still accept downstream postings.
CREATE OR REPLACE FUNCTION app._project_link_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  target uuid;
  state text;
BEGIN
  IF TG_TABLE_NAME = 'drive_documents' THEN
    target := NEW.linked_id;
  ELSE
    target := NEW.project_id;
  END IF;
  SELECT filing_state INTO state FROM public.projects
   WHERE company_id = NEW.company_id AND id = target FOR KEY SHARE;
  IF state = 'removed' THEN RAISE EXCEPTION 'project_closed'; END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION app._project_link_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._project_link_guard() FROM PUBLIC;

DO $$
DECLARE
  rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY[
    'project_budgets', 'project_budget_lines', 'production_runs', 'stock_movements',
    'supplier_invoice_lines', 'quotes', 'sales_orders', 'delivery_notes',
    'invoices', 'expenses', 'project_tag_links', 'project_task_stages',
    'project_tasks', 'timesheet_lines', 'tenders', 'locations',
    'chantiers', 'project_lots', 'project_cost_lots', 'chantier_members',
    'site_requests', 'worker_proposals', 'attendance_sheets', 'attendance_days',
    'contracts', 'ledger_lines', 'ledger_source_line_postings', 'finance_alerts',
    'cost_basis_switch_project_adjustments', 'calc_project_links', 'purchase_orders'
  ] LOOP
    EXECUTE format('CREATE OR REPLACE TRIGGER project_link_guard BEFORE INSERT OR UPDATE OF project_id ON public.%I
      FOR EACH ROW WHEN (NEW.project_id IS NOT NULL) EXECUTE FUNCTION app._project_link_guard()', rel);
  END LOOP;
END
$$;
CREATE OR REPLACE TRIGGER project_link_guard BEFORE INSERT OR UPDATE OF linked_type, linked_id ON public.drive_documents
  FOR EACH ROW WHEN (NEW.linked_type = 'project' AND NEW.linked_id IS NOT NULL)
  EXECUTE FUNCTION app._project_link_guard();

-- A project manager can search active internal members without requiring
-- chatter.post or users.manage. Keep inactive assignees visible for removal.
CREATE OR REPLACE FUNCTION app.project_collaborators(p_project uuid, p_query text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  result jsonb;
BEGIN
  PERFORM app.require_permission('projects.manage');
  IF app.can_see_project(p_project) IS NOT TRUE OR NOT EXISTS (
    SELECT 1 FROM public.projects WHERE company_id = c AND id = p_project AND filing_state <> 'removed'
  ) THEN RAISE EXCEPTION 'not_found'; END IF;
  IF length(p_query) > 60 THEN RAISE EXCEPTION 'invalid_input'; END IF;

  WITH members AS MATERIALIZED (
    SELECT u.id, u.display_name, coalesce(pc.assigned, false) AS assigned,
           coalesce(pc.revision, 0) AS revision, m.active AND r.active AND u.active AS available
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.id = m.role_id AND r.company_id = m.company_id
      LEFT JOIN public.project_collaborators pc
        ON pc.company_id = m.company_id AND pc.project_id = p_project AND pc.user_id = m.user_id
     WHERE m.company_id = c AND NOT u.is_shop_account
  ), shown AS (
    SELECT * FROM members WHERE assigned
    UNION ALL
    (SELECT * FROM members WHERE NOT assigned AND available
        AND strpos(lower(display_name), lower(coalesce(btrim(p_query), ''))) > 0
      ORDER BY lower(display_name), id LIMIT 40)
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'userId', id, 'name', display_name, 'assigned', assigned, 'revision', revision, 'available', available
         ) ORDER BY assigned DESC, lower(display_name), id), '[]'::jsonb)
    INTO result FROM shown;
  RETURN result;
END
$$;
ALTER FUNCTION app.project_collaborators(uuid,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_collaborators(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_collaborators(uuid,text) TO app_user;

CREATE OR REPLACE FUNCTION app.project_collaborator_once(
  p_event uuid, p_project uuid, p_user uuid, p_revision integer, p_assign boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  digest text;
  prior uuid;
  state text;
  rev integer;
  present boolean;
BEGIN
  PERFORM app.require_permission('projects.manage');
  IF p_event IS NULL OR p_project IS NULL OR p_user IS NULL OR p_assign IS NULL
     OR p_revision IS NULL OR p_revision < 0 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  IF app.can_see_project(p_project) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;
  digest := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_project,
                   p_user, p_revision, p_assign)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'project_collaborator', digest);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  SELECT filing_state INTO state FROM public.projects WHERE company_id = c AND id = p_project FOR UPDATE;
  IF NOT FOUND OR app.can_see_project(p_project) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;
  IF state <> 'active' THEN RAISE EXCEPTION 'project_closed'; END IF;

  PERFORM 1 FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
   WHERE m.company_id = c AND m.user_id = p_user AND NOT u.is_shop_account
     AND (NOT p_assign OR (m.active AND u.active AND r.active)) FOR SHARE OF m, u, r;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT revision, assigned INTO rev, present FROM public.project_collaborators
   WHERE company_id = c AND project_id = p_project AND user_id = p_user;
  IF coalesce(rev, 0) <> p_revision OR coalesce(present, false) = p_assign THEN
    RAISE EXCEPTION 'value_changed';
  END IF;
  INSERT INTO public.project_collaborators (company_id, project_id, user_id, assigned, revision)
  VALUES (c, p_project, p_user, p_assign, p_revision + 1)
  ON CONFLICT (company_id, project_id, user_id) DO UPDATE
    SET assigned = excluded.assigned, revision = excluded.revision;
  RETURN app._event_end(p_event, 'project_collaborator', digest, p_project);
END
$$;
ALTER FUNCTION app.project_collaborator_once(uuid,uuid,uuid,integer,boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.project_collaborator_once(uuid,uuid,uuid,integer,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.project_collaborator_once(uuid,uuid,uuid,integer,boolean) TO app_user;

-- DO-21. Managers define named buttons for a workspace. A user invokes one
-- explicitly on a single document with their own current permissions.
CREATE TABLE IF NOT EXISTS public.drive_workspace_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  folder_id uuid NOT NULL,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80 AND label = btrim(label)),
  destination_id uuid,
  tag_id uuid,
  enabled boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK (destination_id IS NOT NULL OR tag_id IS NOT NULL),
  CHECK (destination_id IS DISTINCT FROM folder_id),
  FOREIGN KEY (company_id, folder_id) REFERENCES public.drive_folders(company_id, id),
  FOREIGN KEY (company_id, destination_id) REFERENCES public.drive_folders(company_id, id),
  FOREIGN KEY (company_id, tag_id) REFERENCES public.drive_tags(company_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS drive_workspace_action_label ON public.drive_workspace_actions(company_id, folder_id, lower(label));
ALTER TABLE public.drive_workspace_actions OWNER TO app_owner;
ALTER TABLE public.drive_workspace_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_workspace_actions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.drive_workspace_actions FROM PUBLIC, app_user;
-- These manual buttons can name sensitive folders. Never expose their metadata to an AI channel.
DROP POLICY IF EXISTS drive_workspace_actions_owner ON public.drive_workspace_actions;
CREATE POLICY drive_workspace_actions_owner ON public.drive_workspace_actions FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND NOT (SELECT app._payroll_ai_channel()));
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.drive_workspace_actions
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Tags are global or belong to the workspace in which the document will end up.
CREATE OR REPLACE FUNCTION app._drive_action_tag_allowed(p_folder uuid, p_tag uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = app, public, pg_temp
AS $$
  SELECT p_tag IS NULL OR EXISTS (
    SELECT 1 FROM public.drive_tags t
      JOIN public.drive_tag_categories g ON g.company_id = t.company_id AND g.id = t.category_id
     WHERE t.company_id = app.current_company_id() AND t.id = p_tag
       AND (g.folder_id IS NULL OR g.folder_id = p_folder)
  )
$$;
ALTER FUNCTION app._drive_action_tag_allowed(uuid,uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_action_tag_allowed(uuid,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.drive_workspace_actions(p_folder uuid, p_config boolean) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  result jsonb;
BEGIN
  IF p_config THEN
    PERFORM app.require_permission('drive.manage');
    PERFORM app._drive_require_folder_manage(p_folder, false);
  ELSE
    PERFORM app.require_permission('drive.upload');
  END IF;
  IF app.drive_level(p_folder) <> 'write' THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'folderId', a.folder_id, 'label', a.label, 'destinationId', a.destination_id,
           'tagId', a.tag_id, 'revision', a.revision, 'enabled', a.enabled
         ) ORDER BY lower(a.label), a.id), '[]'::jsonb)
    INTO result
    FROM public.drive_workspace_actions a
    JOIN public.drive_folders f ON f.id = a.folder_id AND f.company_id = a.company_id
    LEFT JOIN public.drive_folders dest ON dest.id = a.destination_id AND dest.company_id = a.company_id
   WHERE a.company_id = c AND a.folder_id = p_folder
     AND (a.destination_id IS NULL OR app.drive_level(dest.id) = 'write')
     AND (p_config OR (a.enabled AND NOT f.archived AND NOT coalesce(dest.archived, false)
          AND app._drive_action_tag_allowed(coalesce(a.destination_id, p_folder), a.tag_id)));
  RETURN result;
END
$$;
ALTER FUNCTION app.drive_workspace_actions(uuid,boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_workspace_actions(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_workspace_actions(uuid,boolean) TO app_user;

CREATE OR REPLACE FUNCTION app.drive_save_workspace_action_once(
  p_event uuid, p_folder uuid, p_action uuid, p_revision integer, p_label text,
  p_destination uuid, p_tag uuid, p_enabled boolean
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  v_label text := btrim(p_label);
  v_id uuid;
  v_rev integer;
  digest text;
BEGIN
  PERFORM app.require_permission('drive.manage');
  IF app._payroll_ai_channel() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF p_event IS NULL OR p_folder IS NULL OR p_revision IS NULL OR p_revision < 0
     OR (p_action IS NULL) <> (p_revision = 0) OR p_enabled IS NULL
     OR v_label IS NULL OR length(v_label) NOT BETWEEN 1 AND 80
     OR (p_destination IS NULL AND p_tag IS NULL) OR p_destination = p_folder THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._drive_require_folder_manage(p_folder, false);
  IF app.drive_level(p_folder) <> 'write' THEN RAISE EXCEPTION 'not_found'; END IF;
  IF p_destination IS NOT NULL THEN
    PERFORM app._drive_require_folder_manage(p_destination, false);
    IF app.drive_level(p_destination) <> 'write' THEN RAISE EXCEPTION 'not_found'; END IF;
  END IF;
  digest := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_folder, p_action,
                p_revision, v_label, p_destination, p_tag, p_enabled)::text, 'UTF8')), 'hex');
  v_id := app._event_begin(p_event, 'drive_action_save', digest);
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  PERFORM 1 FROM public.drive_folders
   WHERE company_id = c AND id IN (p_folder, p_destination) ORDER BY id FOR SHARE;
  IF EXISTS (SELECT 1 FROM public.drive_folders WHERE company_id = c AND archived
             AND (id = p_folder OR (id = p_destination AND p_enabled))) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF NOT app._drive_action_tag_allowed(coalesce(p_destination, p_folder), p_tag) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_action IS NULL THEN
    INSERT INTO public.drive_workspace_actions(company_id, folder_id, label, destination_id, tag_id, enabled)
    VALUES(c, p_folder, v_label, p_destination, p_tag, p_enabled) RETURNING id INTO v_id;
  ELSE
    SELECT id, revision INTO v_id, v_rev FROM public.drive_workspace_actions
     WHERE company_id = c AND id = p_action AND folder_id = p_folder FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF v_rev <> p_revision THEN RAISE EXCEPTION 'value_changed'; END IF;
    UPDATE public.drive_workspace_actions
       SET label = v_label, destination_id = p_destination, tag_id = p_tag,
           enabled = p_enabled, revision = revision + 1
     WHERE company_id = c AND id = p_action;
  END IF;
  RETURN app._event_end(p_event, 'drive_action_save', digest, v_id);
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION 'code_taken';
END
$$;
ALTER FUNCTION app.drive_save_workspace_action_once(uuid,uuid,uuid,integer,text,uuid,uuid,boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_save_workspace_action_once(uuid,uuid,uuid,integer,text,uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_save_workspace_action_once(uuid,uuid,uuid,integer,text,uuid,uuid,boolean) TO app_user;

CREATE OR REPLACE FUNCTION app.drive_run_workspace_action_once(
  p_event uuid, p_document uuid, p_action uuid, p_revision integer
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  prior uuid;
  digest text;
  a public.drive_workspace_actions%ROWTYPE;
  d public.drive_documents%ROWTYPE;
  tags uuid[];
BEGIN
  PERFORM app.require_permission('drive.upload');
  IF app._payroll_ai_channel() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF p_event IS NULL OR p_document IS NULL OR p_action IS NULL OR p_revision IS NULL OR p_revision < 1 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF app.drive_can_read(p_document) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;
  digest := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_document,
                p_action, p_revision)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'drive_action_run', digest);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  d := app._drive_doc_for_write(p_document);
  IF app.drive_can_read(p_document) IS NOT TRUE THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO a FROM public.drive_workspace_actions
   WHERE company_id = c AND id = p_action AND folder_id = d.folder_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF a.revision <> p_revision OR NOT a.enabled THEN RAISE EXCEPTION 'value_changed'; END IF;
  IF NOT app._drive_action_tag_allowed(coalesce(a.destination_id, a.folder_id), a.tag_id) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF a.destination_id IS NOT NULL THEN
    PERFORM app.drive_move_document(d.id, a.destination_id);
  END IF;
  IF a.tag_id IS NOT NULL THEN
    tags := ARRAY(SELECT x.tag_id FROM public.drive_document_tags x WHERE x.company_id = c AND x.document_id = d.id);
    IF NOT a.tag_id = ANY(tags) THEN
      IF cardinality(tags) >= 50 THEN RAISE EXCEPTION 'invalid_transition'; END IF;
      PERFORM app.drive_set_document_tags(d.id, array_append(tags, a.tag_id));
    END IF;
  END IF;
  RETURN app._event_end(p_event, 'drive_action_run', digest, d.id);
END
$$;
ALTER FUNCTION app.drive_run_workspace_action_once(uuid,uuid,uuid,integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_run_workspace_action_once(uuid,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_run_workspace_action_once(uuid,uuid,uuid,integer) TO app_user;
