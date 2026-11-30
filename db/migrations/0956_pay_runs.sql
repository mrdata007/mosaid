-- Payroll C4 (spec docs/superpowers/specs/2026-11-30-payroll-architecture.md §3.2, §3.4, §5): the monthly run
-- and one row per person of the run. Same table rules as 0952-0954:
--   * owner app_owner, RLS ENABLED and FORCED, REVOKE ALL FROM PUBLIC, app_user: no direct read or write.
--   * the only policy is TO app_owner (the definer functions of 0957 / 0958) and needs the company, payroll.view
--     (rows read) or payroll.prepare (rows written; pay_runs also payroll.check, the check writes the run), the
--     company switch, and NO AI channel or connector.
--   * every function that names these tables starts with app._payroll_guard (entry points) or app._payroll_wall
--     (internal helpers, not granted to app_user).
--   * row audit masks every column that carries a pay figure; the audit rows need payroll.view on top of audit.view.
-- Lifecycle (§3.4): brouillon -> (compute, as often as wanted) -> brouillon -> payroll.run_check -> verifie.
-- verifie -> brouillon on any input change (typed input, pay terms / facts / settings of the month, recompute).
-- verifie -> valide and valide -> annule belong to C6 (posting, reversal); no C4 function reaches them, but the
-- guard below already freezes a run once it is valide (and an annule run for good).

-- ---------------------------------------------------------------------------------------------
-- 1. pay_runs
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.pay_runs (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  -- 'complementaire' (a person forgotten in a posted month) is opened by C12; C4 opens principal runs only.
  kind text NOT NULL DEFAULT 'principal' CHECK (kind IN ('principal', 'complementaire')),
  status text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'verifie', 'valide', 'annule')),
  -- Given at posting (C6).
  number text,
  prepared_by uuid NOT NULL,
  computed_by uuid,
  computed_at timestamptz,
  checked_by uuid,
  checked_at timestamptz,
  -- The checker was the preparer (owner only, app._owner_may_self_approve()).
  self_checked boolean NOT NULL DEFAULT false,
  posted_by uuid,
  posted_at timestamptz,
  ledger_entry_id uuid,
  -- The exact parameters of the last compute: the month's payroll.* legal_parameters rows (code, dates, source)
  -- and the p_params jsonb passed to app._payroll_compute (legal values + the company settings in effect).
  -- A run is reproducible from params_snapshot.p_params and each person's inputs.
  params_snapshot jsonb CHECK (params_snapshot IS NULL OR jsonb_typeof(params_snapshot) = 'object'),
  -- Set when an input of the month changed after the last compute (never cleared but by a compute):
  -- the preview is out of date, the check refuses (stale), a checked run went back to brouillon.
  stale_at timestamptz,
  stale_reason text CHECK (stale_reason IN ('typed_input', 'employee_pay_terms', 'employee_pay_facts', 'payroll_settings')),
  client_event_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  CHECK ((stale_at IS NULL) = (stale_reason IS NULL)),
  CHECK ((computed_at IS NULL) = (computed_by IS NULL) AND (computed_at IS NULL) = (params_snapshot IS NULL)),
  CHECK ((checked_at IS NULL) = (checked_by IS NULL)),
  -- Checked, posted or reversed runs carry their check; a draft cancelled by mistake (brouillon -> annule) never had one.
  CHECK (status IN ('brouillon', 'annule') OR (checked_at IS NOT NULL AND computed_at IS NOT NULL AND stale_at IS NULL)),
  CHECK (status <> 'brouillon' OR (checked_at IS NULL AND NOT self_checked)),
  FOREIGN KEY (company_id, prepared_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, computed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, checked_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id)
);
-- One principal run per company and month (§3.2); a reversed (annule) run frees the month.
CREATE UNIQUE INDEX pay_runs_principal_month_uq ON public.pay_runs (company_id, year, month)
  WHERE kind = 'principal' AND status <> 'annule';
ALTER TABLE public.pay_runs OWNER TO app_owner;
ALTER TABLE public.pay_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_runs FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_runs_company ON public.pay_runs FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('payroll.prepare')) OR (SELECT app.has_permission('payroll.check')))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.pay_runs FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. pay_run_employees: one row per person listed by the run (included, or left out with a reason)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.pay_run_employees (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  -- Left out of the run, and why (§3.4 "Lists people left out and why"). NULL = paid by this run.
  excluded_reason text CHECK (excluded_reason IN
    ('no_pay_terms', 'piece_work', 'left_before_month', 'not_hired_yet', 'inactive')),
  -- What RH typed for this person and month (paid days, unpaid absence, overtime split, variables, refunds,
  -- advances taken back, manual time, a switch to manual time with its reason, CNSS number acknowledged).
  typed jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(typed) = 'object'),
  -- What the engine received at the last compute (app._payroll_compute p_inputs).
  inputs jsonb CHECK (inputs IS NULL OR jsonb_typeof(inputs) = 'object'),
  -- What the run read: the pay terms / facts in effect for the month (profile) and the time source rows
  -- (attendance days or timesheet lines: count, ids hash, totals), so a later change can be detected.
  source jsonb CHECK (source IS NULL OR jsonb_typeof(source) = 'object'),
  warnings jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(warnings) = 'array'),
  -- The preview: the engine's lines, totals and warnings (all money in integer centimes).
  result jsonb CHECK (result IS NULL OR jsonb_typeof(result) = 'object'),
  -- The engine's own record of what it used: params_used, choices (rounding, seniority order and step, hours,
  -- divisor...) and the dated legal rows behind params_used.
  params_snapshot jsonb CHECK (params_snapshot IS NULL OR jsonb_typeof(params_snapshot) = 'object'),
  computed_at timestamptz,
  filled_by uuid,
  filled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, run_id, employee_id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.pay_runs (company_id, id),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, filled_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (excluded_reason IS NULL OR (inputs IS NULL AND result IS NULL AND params_snapshot IS NULL)),
  CHECK ((inputs IS NULL) = (result IS NULL) AND (inputs IS NULL) = (params_snapshot IS NULL))
);
CREATE INDEX pay_run_employees_employee_idx ON public.pay_run_employees (company_id, employee_id);
ALTER TABLE public.pay_run_employees OWNER TO app_owner;
ALTER TABLE public.pay_run_employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_run_employees FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_run_employees_company ON public.pay_run_employees FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.pay_run_employees FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Guards (every role, app_owner and the migration login included; error immutable_row)
-- ---------------------------------------------------------------------------------------------
-- pay_runs: never deleted; identity never changes; allowed moves brouillon <-> verifie and brouillon -> annule (a draft
-- opened by mistake, C4), verifie -> valide and valide -> annule (C6). A checked run keeps the snapshot that was
-- checked: while verifie nothing changes (it can only go back to brouillon), and the move to valide carries the
-- checked snapshot, compute, check and stale columns unchanged. A draft is cancelled as it is. valide is frozen
-- except its move to annule; annule for good.
CREATE FUNCTION app.tg_pay_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (OLD.id, OLD.company_id, OLD.year, OLD.month, OLD.kind, OLD.prepared_by, OLD.client_event_id, OLD.created_at)
     IS DISTINCT FROM (NEW.id, NEW.company_id, NEW.year, NEW.month, NEW.kind, NEW.prepared_by, NEW.client_event_id, NEW.created_at)
     OR (OLD.status, NEW.status) NOT IN (('brouillon', 'brouillon'), ('brouillon', 'verifie'), ('brouillon', 'annule'),
                                         ('verifie', 'brouillon'), ('verifie', 'verifie'), ('verifie', 'valide'), ('valide', 'annule'))
     OR (OLD.status = 'verifie' AND NEW.status = 'verifie' AND to_jsonb(OLD) - 'updated_at' IS DISTINCT FROM to_jsonb(NEW) - 'updated_at')
     OR (NEW.status = 'verifie' AND (OLD.params_snapshot, OLD.computed_at, OLD.computed_by)
                                    IS DISTINCT FROM (NEW.params_snapshot, NEW.computed_at, NEW.computed_by))
     OR (OLD.status = 'verifie' AND NEW.status = 'valide'
         AND (OLD.params_snapshot, OLD.computed_at, OLD.computed_by, OLD.checked_at, OLD.checked_by, OLD.self_checked,
              OLD.stale_at, OLD.stale_reason)
             IS DISTINCT FROM (NEW.params_snapshot, NEW.computed_at, NEW.computed_by, NEW.checked_at, NEW.checked_by,
              NEW.self_checked, NEW.stale_at, NEW.stale_reason))
     OR (OLD.status = 'brouillon' AND NEW.status = 'annule'
         AND (to_jsonb(OLD) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'updated_at'))
     OR (OLD.status = 'valide' AND (to_jsonb(OLD) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'updated_at')) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pay_runs_guard BEFORE UPDATE OR DELETE ON public.pay_runs
  FOR EACH ROW EXECUTE FUNCTION app.tg_pay_runs_guard();
CREATE TRIGGER pay_runs_no_truncate BEFORE TRUNCATE ON public.pay_runs
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- pay_run_employees: never deleted; identity never changes; written only while the run is brouillon (§3.2: frozen
-- once the run is verifie; going back to brouillon unfreezes it).
CREATE FUNCTION app.tg_pay_run_employees_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF TG_OP = 'UPDATE' AND (OLD.id, OLD.company_id, OLD.run_id, OLD.employee_id, OLD.created_at)
                          IS DISTINCT FROM (NEW.id, NEW.company_id, NEW.run_id, NEW.employee_id, NEW.created_at) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  SELECT r.status INTO v_status FROM public.pay_runs r WHERE r.company_id = NEW.company_id AND r.id = NEW.run_id;
  IF v_status IS DISTINCT FROM 'brouillon' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER pay_run_employees_guard BEFORE INSERT OR UPDATE OR DELETE ON public.pay_run_employees
  FOR EACH ROW EXECUTE FUNCTION app.tg_pay_run_employees_guard();
CREATE TRIGGER pay_run_employees_no_truncate BEFORE TRUNCATE ON public.pay_run_employees
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

ALTER FUNCTION app.tg_pay_runs_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_pay_run_employees_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_pay_runs_guard(), app.tg_pay_run_employees_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Audit (masked: every column that carries a pay figure or a pay fact)
-- ---------------------------------------------------------------------------------------------
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_runs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('params_snapshot');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_run_employees
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('typed', 'inputs', 'source', 'warnings', 'result', 'params_snapshot');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('pay_runs', 'payroll.view'), ('pay_run_employees', 'payroll.view');
