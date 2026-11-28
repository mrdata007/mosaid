-- 0706: Finance agent V1 core tables, rule permissions, origin marker on test_companies,
-- masked audit trigger, and shared helpers (spec specs/agent-finance-2026-11-27.md §6, §8;
-- audit specs/agent-finance-2026-11-27-audit.md B3, B4, SHOULD 1-4).
-- REVIEW STOP: money-adjacent agent tables, per-row visibility helpers, masked audit.
--
-- V1 is TEMPLATE-ONLY: no model call, no AI budget table touched.
-- All new tenant tables have RLS enabled, a deny-all app_user policy, and NO grant to app_user
-- (SECURITY DEFINER read/write functions only). Audit keeps ids, status, decider and reason only —
-- never facts or sections jsonb.

-- ---------------------------------------------------------------------------------------------
-- 1. Test-company origin marker (SHOULD 3) and staff rollout list
-- ---------------------------------------------------------------------------------------------

ALTER TABLE app.test_companies
  ADD COLUMN origin text NOT NULL DEFAULT 'unknown'
  CHECK (origin IN ('seed', 'clone', 'unknown'));

CREATE TABLE app.finance_agent_rollout (
  company_id    uuid PRIMARY KEY REFERENCES public.companies (id) ON DELETE CASCADE,
  model_allowed boolean NOT NULL DEFAULT false,
  note          text CHECK (note IS NULL OR length(note) <= 500),
  added_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.finance_agent_rollout OWNER TO app_owner;
REVOKE ALL ON app.finance_agent_rollout FROM PUBLIC, app_user, app_auth, app_staff;

-- ---------------------------------------------------------------------------------------------
-- 2. Worker schema (app_auth only, pattern of intake.*)
-- ---------------------------------------------------------------------------------------------

CREATE SCHEMA finance AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA finance FROM PUBLIC;
GRANT USAGE ON SCHEMA finance TO app_auth;

CREATE FUNCTION finance.tz_ok() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT (timestamp '2026-12-01 12:00' AT TIME ZONE 'Africa/Casablanca') = timestamptz '2026-12-01 12:00:00+00'
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Rule / section permission matrix (one source of truth for spec §5 & §8)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.finance_rule_permissions (
  key            text PRIMARY KEY CHECK (key ~ '^[A-Za-z0-9_]{2,40}$'),
  kind           text NOT NULL CHECK (kind IN ('rule', 'section')),
  required_codes text[] NOT NULL DEFAULT '{}',
  manage_codes   text[] NOT NULL DEFAULT '{}'
);
ALTER TABLE public.finance_rule_permissions OWNER TO app_owner;
ALTER TABLE public.finance_rule_permissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.finance_rule_permissions FROM PUBLIC, app_user, app_auth, app_staff;

-- Rules: A3 and A4 require manage rights (or owner) even to view (spec §8).
-- A4 value fields / value-only trigger additionally require costs.view + stock_value.view at read time.
INSERT INTO public.finance_rule_permissions (key, kind, required_codes, manage_codes) VALUES
  ('A1_purchase',        'rule',    ARRAY['purchases.view', 'purchase_prices.view'], ARRAY['purchases.manage']),
  ('A1_sale',            'rule',    ARRAY['sales.view', 'sale_prices.view'],         ARRAY['sales.manage']),
  ('A2_bill',            'rule',    ARRAY['purchases.view'],                         ARRAY['purchases.manage']),
  ('A2_expense',         'rule',    ARRAY['expenses.view'],                          ARRAY['expenses.confirm']),
  ('A3_cash_nodoc',      'rule',    ARRAY['cash.view', 'cash.manage'],               ARRAY['cash.manage']),
  ('A3_cash_count',      'rule',    ARRAY['cash.view', 'cash.manage'],               ARRAY['cash.manage']),
  ('A3_cash_limit',      'rule',    ARRAY['cash.view', 'supplier_payments.view', 'cash.manage'], ARRAY['cash.manage']),
  ('A4_stock',           'rule',    ARRAY['stock.view_movements', 'stock.correct'],  ARRAY['stock.correct']),
  ('A5_customer',        'rule',    ARRAY['payments.view'],                          ARRAY['payments.record']),
  ('A5_supplier',        'rule',    ARRAY['supplier_payments.view'],                 ARRAY['supplier_payments.record']),
  ('A6_cash_sale',       'rule',    ARRAY['payments.view', 'cash.view'],             ARRAY['payments.record']),
  ('sec_cash_flow',      'section', ARRAY['cash.view', 'payments.view', 'supplier_payments.view', 'expenses.view'], '{}'),
  ('sec_cash_position',  'section', ARRAY['cash.view'],                              '{}'),
  ('sec_late_customers', 'section', ARRAY['sales.view', 'payments.view'],            '{}'),
  ('sec_bills_due',      'section', ARRAY['purchases.view', 'supplier_payments.view'], '{}'),
  ('sec_vat',            'section', ARRAY['vat.view'],                               '{}'),
  ('sec_alerts',         'section', '{}'::text[],                                    '{}');

-- ---------------------------------------------------------------------------------------------
-- 4. Tenant tables (RLS on, deny-all app_user policy, zero grants to app_user)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.finance_agent_settings (
  company_id       uuid PRIMARY KEY REFERENCES public.companies (id) ON DELETE CASCADE,
  enabled          boolean NOT NULL DEFAULT false,
  enabled_by       uuid REFERENCES public.users (id),
  enabled_at       timestamptz,
  notice_version   text CHECK (notice_version IS NULL OR notice_version ~ '^[a-z0-9._-]{1,32}$'),
  letter_weekday   smallint NOT NULL DEFAULT 1 CHECK (letter_weekday BETWEEN 1 AND 7),
  vat_regime       text NOT NULL DEFAULT 'encaissement' CHECK (vat_regime IN ('encaissement', 'debit')),
  vat_period       text NOT NULL DEFAULT 'monthly' CHECK (vat_period IN ('monthly', 'quarterly')),
  -- Optional internal reminder day (e.g. 20); NULL = legal télédéclaration deadline (last day of following month).
  vat_deadline_day smallint CHECK (vat_deadline_day IS NULL OR vat_deadline_day BETWEEN 1 AND 31),
  vat_confirmed_at timestamptz,
  vat_confirmed_by uuid REFERENCES public.users (id),
  paused_at        timestamptz,
  paused_reason    text CHECK (paused_reason IS NULL OR paused_reason ~ '^[a-z_]{1,40}$'),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (enabled_by IS NOT NULL AND enabled_at IS NOT NULL AND notice_version IS NOT NULL)),
  CHECK ((vat_confirmed_at IS NULL) = (vat_confirmed_by IS NULL)),
  CHECK ((paused_at IS NULL) = (paused_reason IS NULL))
);

CREATE TABLE public.finance_agent_runs (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('letter', 'alerts')),
  period_key  text NOT NULL CHECK (period_key ~ '^[a-z0-9:_-]{1,64}$'),
  attempts    smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 2),
  status      text NOT NULL CHECK (status IN ('running', 'ok', 'failed', 'paused')),
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_code  text CHECK (error_code IS NULL OR error_code ~ '^[a-z0-9_]{1,60}$'),
  acting_for  uuid NOT NULL REFERENCES public.users (id),
  UNIQUE (company_id, kind, period_key)
);
CREATE INDEX finance_agent_runs_company_idx ON public.finance_agent_runs (company_id, kind, started_at DESC);

CREATE TABLE public.finance_letters (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  run_id     uuid NOT NULL REFERENCES public.finance_agent_runs (id) ON DELETE CASCADE,
  week_start date NOT NULL,
  week_end   date NOT NULL,
  sections   jsonb NOT NULL CHECK (jsonb_typeof(sections) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (week_end >= week_start)
);
CREATE INDEX finance_letters_company_idx ON public.finance_letters (company_id, week_end DESC, created_at DESC);

CREATE TABLE public.finance_alerts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  rule           text NOT NULL REFERENCES public.finance_rule_permissions (key),
  dedupe_key     text NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 160),
  facts_hash     text NOT NULL CHECK (facts_hash ~ '^[0-9a-f]{64}$'),
  subject_type   text NOT NULL CHECK (subject_type IN (
    'supplier_invoice', 'supplier_invoice_line', 'invoice', 'invoice_line',
    'expense', 'cash_movement', 'payment', 'supplier', 'stock_movement'
  )),
  subject_ids    uuid[] NOT NULL DEFAULT '{}',
  subject_actors uuid[] NOT NULL DEFAULT '{}',
  location_id    uuid,
  project_id     uuid,
  supplier_id    uuid,
  item_id        uuid,
  facts          jsonb NOT NULL CHECK (jsonb_typeof(facts) = 'object'),
  severity       text NOT NULL CHECK (severity IN ('info', 'warning', 'high')),
  status         text NOT NULL DEFAULT 'nouveau' CHECK (status IN ('nouveau', 'vu', 'normal', 'a_corriger')),
  decided_by     uuid REFERENCES public.users (id),
  decided_at         timestamptz,
  reason             text CHECK (reason IS NULL OR length(reason) <= 500),
  first_detected_day date NOT NULL,
  detected_day       date NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, rule, dedupe_key)
);
ALTER TABLE public.finance_alerts ADD CONSTRAINT finance_alerts_project_fk
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id);
CREATE INDEX finance_alerts_company_status_idx ON public.finance_alerts (company_id, status, detected_day DESC, created_at DESC);
CREATE INDEX finance_alerts_company_rule_idx ON public.finance_alerts (company_id, rule, detected_day DESC);

CREATE TABLE public.finance_alert_overflow (
  company_id      uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  detected_day    date NOT NULL,
  rule            text NOT NULL REFERENCES public.finance_rule_permissions (key),
  extra_count     integer NOT NULL CHECK (extra_count > 0),
  qty_extra_count integer NOT NULL DEFAULT 0 CHECK (qty_extra_count >= 0),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, detected_day, rule)
);

CREATE TABLE public.finance_mutes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  rule        text NOT NULL REFERENCES public.finance_rule_permissions (key),
  supplier_id uuid,
  item_id     uuid,
  muted_by    uuid NOT NULL REFERENCES public.users (id),
  muted_at    timestamptz NOT NULL DEFAULT now(),
  reason      text NOT NULL CHECK (btrim(reason) <> '' AND length(reason) <= 500),
  lifted_by   uuid REFERENCES public.users (id),
  lifted_at   timestamptz,
  UNIQUE (company_id, id),
  CHECK ((supplier_id IS NOT NULL) <> (item_id IS NOT NULL)),
  CHECK ((lifted_at IS NULL) = (lifted_by IS NULL)),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);
CREATE UNIQUE INDEX finance_mutes_active_supplier_uq ON public.finance_mutes (company_id, rule, supplier_id)
  WHERE supplier_id IS NOT NULL AND lifted_at IS NULL;
CREATE UNIQUE INDEX finance_mutes_active_item_uq ON public.finance_mutes (company_id, rule, item_id)
  WHERE item_id IS NOT NULL AND lifted_at IS NULL;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'finance_agent_settings', 'finance_agent_runs', 'finance_letters',
    'finance_alerts', 'finance_alert_overflow', 'finance_mutes'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()) AND false)', t || '_no_direct', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user, app_auth, app_staff', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Masked audit trigger (ids, status, decider, reason only — NEVER facts or sections)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._finance_audit_view(p_table text, p_row jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_acting text := nullif(current_setting('app.finance_acting_for', true), '');
    v_out jsonb;
  BEGIN
    IF p_row IS NULL THEN
      RETURN NULL;
    END IF;
    v_out := CASE p_table
      WHEN 'finance_agent_settings' THEN jsonb_build_object(
        'company_id', p_row -> 'company_id',
        'enabled', p_row -> 'enabled',
        'enabled_by', p_row -> 'enabled_by',
        'enabled_at', p_row -> 'enabled_at',
        'notice_version', p_row -> 'notice_version',
        'letter_weekday', p_row -> 'letter_weekday',
        'vat_regime', p_row -> 'vat_regime',
        'vat_period', p_row -> 'vat_period',
        'vat_deadline_day', p_row -> 'vat_deadline_day',
        'vat_confirmed_at', p_row -> 'vat_confirmed_at',
        'vat_confirmed_by', p_row -> 'vat_confirmed_by',
        'paused_at', p_row -> 'paused_at',
        'paused_reason', p_row -> 'paused_reason'
      )
      WHEN 'finance_agent_runs' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'kind', p_row -> 'kind',
        'period_key', p_row -> 'period_key',
        'attempts', p_row -> 'attempts',
        'status', p_row -> 'status',
        'error_code', p_row -> 'error_code',
        'acting_for', p_row -> 'acting_for'
      )
      WHEN 'finance_letters' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'run_id', p_row -> 'run_id',
        'week_start', p_row -> 'week_start',
        'week_end', p_row -> 'week_end'
      )
      WHEN 'finance_alerts' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'rule', p_row -> 'rule',
        'dedupe_key', p_row -> 'dedupe_key',
        'subject_type', p_row -> 'subject_type',
        'severity', p_row -> 'severity',
        'status', p_row -> 'status',
        'decided_by', p_row -> 'decided_by',
        'decided_at', p_row -> 'decided_at',
        'reason', p_row -> 'reason',
        'detected_day', p_row -> 'detected_day'
      )
      WHEN 'finance_mutes' THEN jsonb_build_object(
        'id', p_row -> 'id',
        'company_id', p_row -> 'company_id',
        'rule', p_row -> 'rule',
        'supplier_id', p_row -> 'supplier_id',
        'item_id', p_row -> 'item_id',
        'muted_by', p_row -> 'muted_by',
        'muted_at', p_row -> 'muted_at',
        'reason', p_row -> 'reason',
        'lifted_by', p_row -> 'lifted_by',
        'lifted_at', p_row -> 'lifted_at'
      )
      ELSE jsonb_build_object('id', p_row -> 'id', 'company_id', p_row -> 'company_id')
    END;
    IF v_acting IS NOT NULL THEN
      v_out := v_out || jsonb_build_object('actor', 'agent', 'acting_for', v_acting);
    END IF;
    RETURN v_out;
  END
  $$;

CREATE FUNCTION app.tg_finance_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
    v_row jsonb;
    v_key text;
    v_company uuid;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := app._finance_audit_view(TG_TABLE_NAME, to_jsonb(OLD));
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := app._finance_audit_view(TG_TABLE_NAME, to_jsonb(NEW));
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;
    v_row := coalesce(v_new, v_old);
    v_company := (v_row ->> 'company_id')::uuid;
    v_key := coalesce(v_row ->> 'id', v_row ->> 'company_id');
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (v_company, TG_TABLE_NAME, v_key, lower(TG_OP), v_old, v_new, app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;

CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_agent_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();
CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_agent_runs
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();
CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_letters
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();
CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_alerts
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();
CREATE TRIGGER finance_audit AFTER INSERT OR UPDATE OR DELETE ON public.finance_mutes
  FOR EACH ROW EXECUTE FUNCTION app.tg_finance_audit();

-- ---------------------------------------------------------------------------------------------
-- 6. Shared SQL helpers (import check, VAT period & deadline, permission & row visibility)
-- ---------------------------------------------------------------------------------------------

-- True when p_target_id was created by an Odoo or Excel/CSV file import (0042 / 0195).
CREATE FUNCTION app._finance_is_imported(p_company uuid, p_entity text, p_target_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.import_refs r
       WHERE r.company_id = p_company AND r.target_id = p_target_id
         AND (p_entity IS NULL OR r.entity = p_entity)
    ) OR EXISTS (
      SELECT 1 FROM public.import_job_rows jr
       WHERE jr.company_id = p_company AND jr.target_id = p_target_id
         AND jr.status IN ('created', 'updated')
    )
  $$;

-- Legal filing deadline for a VAT period ending on p_period_end (accountant answer: télédéclaration):
-- ALWAYS the last day of the following month (never moved by the optional internal reminder day).
CREATE FUNCTION app._finance_vat_deadline(p_period_end date) RETURNS date
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ((date_trunc('month', p_period_end)::date + interval '2 months')::date - 1)
  $$;

-- Optional internal reminder date for a VAT period ending on p_period_end (clamped to the following month).
CREATE FUNCTION app._finance_vat_reminder(p_period_end date, p_reminder_day smallint) RETURNS date
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_next_start date;
    v_next_end   date;
    v_day        integer;
  BEGIN
    IF p_reminder_day IS NULL THEN
      RETURN NULL;
    END IF;
    v_next_start := (date_trunc('month', p_period_end)::date + interval '1 month')::date;
    v_next_end := (date_trunc('month', p_period_end)::date + interval '2 months')::date - 1;
    v_day := least(greatest(p_reminder_day::integer, 1), extract(day FROM v_next_end)::integer);
    RETURN make_date(extract(year FROM v_next_start)::integer, extract(month FROM v_next_start)::integer, v_day);
  END
  $$;

-- Target VAT period on p_as_of: the LAST CLOSED period until its LEGAL filing deadline, then the running one.
-- p_reminder_day never shifts the period switch or legal deadline; it only populates reminder_date.
CREATE FUNCTION app._finance_vat_target_period(p_as_of date, p_period_kind text, p_reminder_day smallint DEFAULT NULL)
  RETURNS TABLE (
    year integer, period_no integer, period_start date, period_end date,
    deadline date, reminder_date date, is_closed boolean
  )
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cur_start  date;
    v_cur_end    date;
    v_prev_start date;
    v_prev_end   date;
    v_prev_dl    date;
    v_cur_dl     date;
    v_m          integer;
    v_q          integer;
  BEGIN
    IF p_period_kind = 'quarterly' THEN
      v_q := ((extract(month FROM p_as_of)::integer - 1) / 3) + 1;
      v_cur_start := make_date(extract(year FROM p_as_of)::integer, (v_q - 1) * 3 + 1, 1);
      v_cur_end := (v_cur_start + interval '3 months')::date - 1;
      v_prev_start := (v_cur_start - interval '3 months')::date;
      v_prev_end := v_cur_start - 1;
    ELSE
      v_cur_start := date_trunc('month', p_as_of)::date;
      v_cur_end := (v_cur_start + interval '1 month')::date - 1;
      v_prev_start := (v_cur_start - interval '1 month')::date;
      v_prev_end := v_cur_start - 1;
    END IF;
    v_prev_dl := app._finance_vat_deadline(v_prev_end);
    v_cur_dl := app._finance_vat_deadline(v_cur_end);
    IF p_as_of <= v_prev_dl THEN
      v_m := extract(month FROM v_prev_start)::integer;
      RETURN QUERY SELECT extract(year FROM v_prev_start)::integer,
                          CASE WHEN p_period_kind = 'quarterly' THEN ((v_m - 1) / 3) + 1 ELSE v_m END,
                          v_prev_start, v_prev_end, v_prev_dl,
                          app._finance_vat_reminder(v_prev_end, p_reminder_day), true;
    ELSE
      v_m := extract(month FROM v_cur_start)::integer;
      RETURN QUERY SELECT extract(year FROM v_cur_start)::integer,
                          CASE WHEN p_period_kind = 'quarterly' THEN ((v_m - 1) / 3) + 1 ELSE v_m END,
                          v_cur_start, v_cur_end, v_cur_dl,
                          app._finance_vat_reminder(v_cur_end, p_reminder_day), false;
    END IF;
  END
  $$;

-- Does the current caller hold EVERY code required by a rule or section key?
CREATE FUNCTION app._finance_has_rule_perms(p_key text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_codes text[];
    v_code  text;
  BEGIN
    IF app.is_owner() THEN
      RETURN true;
    END IF;
    SELECT r.required_codes INTO v_codes FROM public.finance_rule_permissions r WHERE r.key = p_key;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    FOREACH v_code IN ARRAY v_codes LOOP
      IF NOT app.has_permission(v_code) THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END
  $$;

-- Does the current caller hold a manage right for this rule (or is owner)?
CREATE FUNCTION app._finance_has_manage_perm(p_rule text) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_codes text[];
    v_code  text;
  BEGIN
    IF app.is_owner() THEN
      RETURN true;
    END IF;
    SELECT r.manage_codes INTO v_codes FROM public.finance_rule_permissions r WHERE r.key = p_rule AND r.kind = 'rule';
    IF NOT FOUND OR cardinality(v_codes) = 0 THEN
      RETURN false;
    END IF;
    FOREACH v_code IN ARRAY v_codes LOOP
      IF app.has_permission(v_code) THEN
        RETURN true;
      END IF;
    END LOOP;
    RETURN false;
  END
  $$;

-- Does the current caller hold stock value visibility (costs.view AND stock_value.view)?
CREATE FUNCTION app._finance_can_see_stock_value() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.is_owner() OR (app.has_permission('costs.view') AND app.has_permission('stock_value.view'))
  $$;

-- Per-row read-time check for an alert (spec §8 + audit B3 + builder fix #1):
--   1. rule permissions in finance_rule_permissions
--   2. location_id not in app.hidden_stock_locations()
--   3. project_id passes app.can_see_project()
--   4. A4: if reader lacks costs.view + stock_value.view, alert is visible ONLY when qty_triggered = true
--   5. every referenced document still exists in the company and is not hidden by project/location rules
CREATE FUNCTION app._finance_can_see_alert(a public.finance_alerts) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_hidden  uuid[];
    v_sid     uuid;
    v_proj    uuid;
    v_loc     uuid;
  BEGIN
    IF v_company IS NULL OR a.company_id <> v_company THEN
      RETURN false;
    END IF;
    IF NOT app._finance_has_rule_perms(a.rule) THEN
      RETURN false;
    END IF;
    -- Builder fix #1: A4 value-only trigger is invisible to readers without costs.view + stock_value.view
    IF a.rule = 'A4_stock' AND NOT app._finance_can_see_stock_value()
       AND coalesce((a.facts ->> 'qty_triggered')::boolean, false) IS NOT TRUE THEN
      RETURN false;
    END IF;
    v_hidden := app.hidden_stock_locations();
    IF a.location_id IS NOT NULL AND a.location_id = ANY (v_hidden) THEN
      RETURN false;
    END IF;
    IF a.project_id IS NOT NULL AND NOT app.can_see_project(a.project_id) THEN
      RETURN false;
    END IF;
    -- Re-check every subject's own project / location visibility at read time
    FOREACH v_sid IN ARRAY a.subject_ids LOOP
      IF a.subject_type IN ('invoice', 'invoice_line') THEN
        SELECT i.project_id INTO v_proj
          FROM public.invoices i
          LEFT JOIN public.invoice_lines il ON il.company_id = i.company_id AND il.invoice_id = i.id AND il.id = v_sid
         WHERE i.company_id = v_company AND (i.id = v_sid OR il.id = v_sid)
         LIMIT 1;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type IN ('supplier_invoice', 'supplier_invoice_line') THEN
        IF a.subject_type = 'supplier_invoice_line' THEN
          SELECT l.project_id INTO v_proj
            FROM public.supplier_invoice_lines l
           WHERE l.company_id = v_company AND l.id = v_sid;
          IF NOT FOUND THEN
            RETURN false;
          END IF;
          IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
            RETURN false;
          END IF;
        ELSE
          IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = v_sid) THEN
            RETURN false;
          END IF;
          IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines l
                      WHERE l.company_id = v_company AND l.supplier_invoice_id = v_sid
                        AND l.project_id IS NOT NULL AND NOT app.can_see_project(l.project_id)) THEN
            RETURN false;
          END IF;
        END IF;
      ELSIF a.subject_type = 'expense' THEN
        SELECT e.project_id INTO v_proj FROM public.expenses e WHERE e.company_id = v_company AND e.id = v_sid;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_proj IS NOT NULL AND NOT app.can_see_project(v_proj) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'stock_movement' THEN
        SELECT m.location_id, m.project_id INTO v_loc, v_proj
          FROM public.stock_movements m WHERE m.company_id = v_company AND m.id = v_sid;
        IF NOT FOUND THEN
          RETURN false;
        END IF;
        IF v_loc = ANY (v_hidden) OR (v_proj IS NOT NULL AND NOT app.can_see_project(v_proj)) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'cash_movement' THEN
        IF NOT EXISTS (SELECT 1 FROM public.cash_movements m WHERE m.company_id = v_company AND m.id = v_sid) THEN
          RETURN false;
        END IF;
      ELSIF a.subject_type = 'payment' THEN
        IF NOT EXISTS (SELECT 1 FROM public.payments p WHERE p.company_id = v_company AND p.id = v_sid) THEN
          RETURN false;
        END IF;
        IF EXISTS (SELECT 1 FROM public.payment_allocations pa
                     JOIN public.invoices i ON i.company_id = pa.company_id AND i.id = pa.invoice_id
                    WHERE pa.company_id = v_company AND pa.payment_id = v_sid AND pa.released_at IS NULL
                      AND i.project_id IS NOT NULL AND NOT app.can_see_project(i.project_id)) THEN
          RETURN false;
        END IF;
      END IF;
    END LOOP;
    RETURN true;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'finance.tz_ok()',
    'app._finance_audit_view(text,jsonb)',
    'app.tg_finance_audit()',
    'app._finance_is_imported(uuid,text,uuid)',
    'app._finance_vat_deadline(date)',
    'app._finance_vat_reminder(date,smallint)',
    'app._finance_vat_target_period(date,text,smallint)',
    'app._finance_has_rule_perms(text)',
    'app._finance_has_manage_perm(text)',
    'app._finance_can_see_stock_value()',
    'app._finance_can_see_alert(public.finance_alerts)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  GRANT EXECUTE ON FUNCTION finance.tz_ok() TO app_auth;
END $$;
