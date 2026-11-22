-- F2: Gate writes by the stored record type, after the existing permission and visibility checks.
-- ID-only operations resolve the record inside their existing company-scoped row lock.
CREATE FUNCTION app._require_plan_record_write(p_type app.chatter_record_type) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tier text;
  BEGIN
    -- Same tier classes as MARCHES_RECORD_TYPES / PRO_RECORD_TYPES in contract/src/ops/plan.ts.
    IF p_type IN ('tender', 'guarantee', 'public_contract', 'decompte', 'opportunity', 'project', 'project_task', 'production_run', 'product') THEN
      v_tier := app.company_plan_tier();
      IF v_tier = 'atelier' OR (v_tier = 'pro' AND p_type IN ('tender', 'guarantee', 'public_contract', 'decompte')) THEN
        RAISE EXCEPTION 'plan_module_locked';
      END IF;
    END IF;
  END
  $$;

ALTER FUNCTION app._require_plan_record_write(app.chatter_record_type) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._require_plan_record_write(app.chatter_record_type) FROM PUBLIC;

-- The current chatter permission check also serves delete_note and all planned-activity mutations.
CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
  BEGIN
    IF p_type IS DISTINCT FROM 'opportunity'::app.chatter_record_type THEN
      PERFORM app._chatter_require_before_crm(p_type, p_id, p_write);
      IF p_write THEN
        PERFORM app._require_plan_record_write(p_type);
      END IF;
      RETURN;
    END IF;
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app.has_permission('crm.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- A card the caller may not see answers as an unknown one (no hint that it exists).
    IF NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
      PERFORM app._require_plan_record_write(p_type);
    END IF;
  END
  $$;

-- Drive writes use the current link, including version changes, trash, restore and permanent
-- delete. A link change checks both the current link and its proposed destination.
CREATE OR REPLACE FUNCTION app._drive_doc_for_write(p_document uuid) RETURNS public.drive_documents
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document FOR UPDATE;
    IF NOT FOUND OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._drive_require_write(d.folder_id);
    PERFORM app._require_plan_record_write(d.linked_type);
    IF d.trashed_at IS NOT NULL OR d.locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN d;
  END
  $$;

CREATE OR REPLACE FUNCTION app._drive_doc_for_manage(p_document uuid) RETURNS public.drive_documents
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document FOR UPDATE;
    IF NOT FOUND OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_plan_record_write(d.linked_type);
    RETURN d;
  END
  $$;

CREATE OR REPLACE FUNCTION app._drive_check_link(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (p_type IS NULL) <> (p_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_type IS NULL THEN
      RETURN;
    END IF;
    IF p_type IN ('drive_document', 'project_task', 'opportunity', 'public_contract', 'decompte', 'inbox_item') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app.chatter_require(p_type, p_id, false);
    PERFORM app._require_plan_record_write(p_type);
  END
  $$;
