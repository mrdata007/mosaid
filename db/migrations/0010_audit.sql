-- 0010: audit trail. (Plan 2, Task 9; plan said 0009.)
--
-- app.audit_row() is an AFTER INSERT / UPDATE / DELETE row trigger: one audit_log row with the old
-- and new row as jsonb, who (app.current_user_id()) and from which device (app.current_device_id()).
-- An UPDATE that changes nothing writes nothing.
-- Trigger arguments = the primary-key columns that make row_id (default 'id'); several are joined
-- with ':' (document_counters -> 'project:2026').
--
-- audit_log is append-only for everyone: app_user has SELECT only (rows come only from the trigger,
-- which runs as app_owner), and a trigger raises immutable_row on UPDATE / DELETE / TRUNCATE even
-- for app_owner.
-- Reading: owner only [Ali 2026-11-17: audit log owner only — the plan said owner/office/checker].
-- Not audited: step_events (already an append-only log), item_costs (derived from stock_movements).
-- Plans 3+ must attach this trigger to their financial, payroll and tender tables and add them to
-- AUDITED_TABLES in test/audit.test.ts (spec 7).

CREATE TABLE public.audit_log (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  table_name text NOT NULL,
  row_id     text NOT NULL,
  action     text NOT NULL CHECK (action IN ('insert', 'update', 'delete')),
  old_row    jsonb,
  new_row    jsonb,
  user_id    uuid,
  device_id  uuid,
  at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_company_idx ON public.audit_log (company_id, table_name, row_id);
ALTER TABLE public.audit_log OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- The audit trigger
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.audit_row() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
    v_row jsonb;
    v_key text;
    v_company uuid;
    i integer;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := to_jsonb(OLD);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;
    v_row := coalesce(v_new, v_old);

    IF TG_NARGS = 0 THEN
      v_key := v_row ->> 'id';
    ELSE
      FOR i IN 0 .. TG_NARGS - 1 LOOP
        v_key := concat_ws(':', v_key, v_row ->> TG_ARGV[i]);
      END LOOP;
    END IF;

    IF TG_TABLE_NAME = 'companies' THEN
      v_company := (v_row ->> 'id')::uuid;
    ELSE
      v_company := (v_row ->> 'company_id')::uuid;
    END IF;

    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (v_company, TG_TABLE_NAME, v_key, lower(TG_OP), v_old, v_new, app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app.audit_row() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.audit_row() FROM PUBLIC;

-- Same list as AUDITED_TABLES in test/audit.test.ts.
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.memberships
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('user_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.enrolled_devices
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.document_counters
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('doc_type', 'year');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.employees
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.material_usages
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.production_runs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.projects
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.project_budgets
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('project_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.project_budget_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- Append-only, for every role (app_owner and superuser included)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_audit_log_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
ALTER FUNCTION app.tg_audit_log_immutable() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_audit_log_immutable() FROM PUBLIC;

CREATE TRIGGER audit_log_immutable
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- ---------------------------------------------------------------------------------------------
-- Row Level Security: owner of the company reads; nobody writes directly.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY audit_log_select ON public.audit_log FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.audit_log TO app_user;
