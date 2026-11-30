-- Payroll C2 (spec 2026-11-30 §3.2): an employee's pay terms and pay facts, both dated by month.
-- Same table rules as 0952 (forced RLS, no app_user privilege, owner policy with the AI wall and the
-- switch, app._payroll_guard first in every function, masked audit readable with payroll.view only).
-- The sealed RIB columns live on employee_pay_facts; only 0954's PIN-protected writer sets them, and no
-- function ever returns the ciphertext.

-- ---------------------------------------------------------------------------------------------
-- 1. employee_pay_terms: source of truth for pay (piece work 'tache' is out of v1: no terms)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.employee_pay_terms (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  valid_from date NOT NULL CHECK (valid_from = date_trunc('month', valid_from)::date AND valid_from >= DATE '2000-01-01'),
  pay_basis text NOT NULL CHECK (pay_basis IN ('mois', 'jour', 'heure')),
  base_monthly_centimes bigint CHECK (base_monthly_centimes BETWEEN 1 AND 100000000),
  -- Same ceiling as employees.day_rate_centimes (0080), which this row keeps in step.
  day_rate_centimes bigint CHECK (day_rate_centimes BETWEEN 1 AND 10000000),
  hourly_rate_centimes bigint CHECK (hourly_rate_centimes BETWEEN 1 AND 10000000),
  time_source text NOT NULL CHECK (time_source IN ('attendance', 'timesheets', 'manual')),
  seniority_start date CHECK (seniority_start >= DATE '1950-01-01'),
  cimr_member boolean NOT NULL DEFAULT false,
  contract_kind text NOT NULL CHECK (contract_kind IN ('cdi', 'cdd', 'chantier', 'autre')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, employee_id, valid_from),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  -- Exactly the amount of the pay basis.
  CHECK ((base_monthly_centimes IS NOT NULL) = (pay_basis = 'mois')
     AND (day_rate_centimes IS NOT NULL) = (pay_basis = 'jour')
     AND (hourly_rate_centimes IS NOT NULL) = (pay_basis = 'heure'))
);
ALTER TABLE public.employee_pay_terms OWNER TO app_owner;
ALTER TABLE public.employee_pay_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_pay_terms FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_pay_terms_company ON public.employee_pay_terms FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.employee_pay_terms FROM PUBLIC, app_user;
CREATE TRIGGER employee_pay_terms_no_delete BEFORE DELETE ON public.employee_pay_terms
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER employee_pay_terms_no_truncate BEFORE TRUNCATE ON public.employee_pay_terms
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.employee_pay_terms
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('base_monthly_centimes', 'day_rate_centimes', 'hourly_rate_centimes');

-- ---------------------------------------------------------------------------------------------
-- 2. employee_pay_facts: tax and payment facts (no names of family members)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.employee_pay_facts (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  valid_from date NOT NULL CHECK (valid_from = date_trunc('month', valid_from)::date AND valid_from >= DATE '2000-01-01'),
  -- People counted for the family reduction; the legal cap (6 in 2026) is a legal parameter, not a check.
  dependents smallint NOT NULL DEFAULT 0 CHECK (dependents BETWEEN 0 AND 20),
  marital_status text CHECK (marital_status IN ('celibataire', 'marie', 'divorce', 'veuf')),
  address text CHECK (address = btrim(address) AND char_length(address) BETWEEN 1 AND 300),
  pay_method text NOT NULL DEFAULT 'virement' CHECK (pay_method IN ('virement', 'especes', 'cheque')),
  -- Sealed like 0262 bank_accounts: the API encrypts with the company file key, the database keeps the
  -- MSDRV1 envelope, the key id and the last four digits only.
  rib_key_id uuid,
  rib_enc bytea CHECK (
    octet_length(rib_enc) BETWEEN 44 AND 552 AND substring(rib_enc FROM 1 FOR 8) = decode('4d53445256310000', 'hex')
  ),
  rib_last4 text CHECK (rib_last4 ~ '^[0-9]{4}$'),
  rib_changed_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, employee_id, valid_from),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, rib_key_id) REFERENCES public.company_file_keys (company_id, id),
  CHECK (num_nonnulls(rib_key_id, rib_enc, rib_last4, rib_changed_at) IN (0, 4))
);
ALTER TABLE public.employee_pay_facts OWNER TO app_owner;
ALTER TABLE public.employee_pay_facts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.employee_pay_facts FORCE ROW LEVEL SECURITY;
CREATE POLICY employee_pay_facts_company ON public.employee_pay_facts FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.employee_pay_facts FROM PUBLIC, app_user;
CREATE TRIGGER employee_pay_facts_no_delete BEFORE DELETE ON public.employee_pay_facts
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER employee_pay_facts_no_truncate BEFORE TRUNCATE ON public.employee_pay_facts
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.employee_pay_facts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('dependents', 'marital_status', 'address', 'rib_enc', 'rib_last4');

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('employee_pay_terms', 'payroll.view'), ('employee_pay_facts', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 3. Read: one employee's pay profile (payroll.view). Never the RIB ciphertext or its key.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.employee_pay_profile(p_employee uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_employee IS NULL OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  RETURN jsonb_build_object(
    'terms', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', t.id, 'valid_from', t.valid_from, 'pay_basis', t.pay_basis,
               'amount_centimes', coalesce(t.base_monthly_centimes, t.day_rate_centimes, t.hourly_rate_centimes),
               'time_source', t.time_source, 'seniority_start', t.seniority_start, 'cimr_member', t.cimr_member,
               'contract_kind', t.contract_kind, 'updated_at', t.updated_at) ORDER BY t.valid_from DESC)
        FROM public.employee_pay_terms t WHERE t.company_id = c AND t.employee_id = p_employee), '[]'::jsonb),
    'facts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', f.id, 'valid_from', f.valid_from, 'dependents', f.dependents, 'marital_status', f.marital_status,
               'address', f.address, 'pay_method', f.pay_method, 'rib_last4', f.rib_last4,
               'rib_changed_at', f.rib_changed_at, 'updated_at', f.updated_at) ORDER BY f.valid_from DESC)
        FROM public.employee_pay_facts f WHERE f.company_id = c AND f.employee_id = p_employee), '[]'::jsonb)
  );
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Writes (payroll.prepare, no PIN). Same month again replaces its values; a new month adds a row.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.employee_pay_terms_set_once(
  p_event uuid, p_employee uuid, p_valid_from date, p_pay_basis text, p_amount_centimes bigint, p_time_source text,
  p_seniority_start date, p_cimr_member boolean, p_contract_kind text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'employee_pay_terms_set';
  h text;
  v uuid;
  t public.employee_pay_terms%ROWTYPE;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_employee IS NULL OR p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date
     OR p_pay_basis IS NULL OR p_time_source IS NULL OR p_cimr_member IS NULL OR p_contract_kind IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes < 1 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_employee, p_valid_from, p_pay_basis, p_amount_centimes, p_time_source,
    p_seniority_start, p_cimr_member, p_contract_kind)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  -- Lock order of the employee writers (0080 save_employee): the employee row first.
  PERFORM 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  BEGIN
    INSERT INTO public.employee_pay_terms AS x (company_id, employee_id, valid_from, pay_basis, base_monthly_centimes,
      day_rate_centimes, hourly_rate_centimes, time_source, seniority_start, cimr_member, contract_kind, created_by)
    VALUES (c, p_employee, p_valid_from, p_pay_basis,
      CASE WHEN p_pay_basis = 'mois' THEN p_amount_centimes END,
      CASE WHEN p_pay_basis = 'jour' THEN p_amount_centimes END,
      CASE WHEN p_pay_basis = 'heure' THEN p_amount_centimes END,
      p_time_source, p_seniority_start, p_cimr_member, p_contract_kind, app.current_user_id())
    ON CONFLICT (company_id, employee_id, valid_from) DO UPDATE SET
      pay_basis = EXCLUDED.pay_basis, base_monthly_centimes = EXCLUDED.base_monthly_centimes,
      day_rate_centimes = EXCLUDED.day_rate_centimes, hourly_rate_centimes = EXCLUDED.hourly_rate_centimes,
      time_source = EXCLUDED.time_source, seniority_start = EXCLUDED.seniority_start,
      cimr_member = EXCLUDED.cimr_member, contract_kind = EXCLUDED.contract_kind, updated_at = now()
    RETURNING x.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
  END;
  -- Keep Pointage's reads in step (§3.2): the terms in effect today set employees.pay_basis, and the day
  -- rate of a day worker. hourly_cost_centimes (management cost) is never touched.
  SELECT * INTO t FROM public.employee_pay_terms x
   WHERE x.company_id = c AND x.employee_id = p_employee AND x.valid_from <= current_date
   ORDER BY x.valid_from DESC LIMIT 1;
  IF FOUND AND t.id = v THEN
    UPDATE public.employees e
       SET pay_basis = t.pay_basis,
           day_rate_centimes = CASE WHEN t.pay_basis = 'jour' THEN t.day_rate_centimes ELSE e.day_rate_centimes END
     WHERE e.company_id = c AND e.id = p_employee
       AND (e.pay_basis IS DISTINCT FROM t.pay_basis
            OR (t.pay_basis = 'jour' AND e.day_rate_centimes IS DISTINCT FROM t.day_rate_centimes));
  END IF;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- The RIB is not an input here: a new month's row carries the RIB of the row before it, and an
-- existing row keeps its own. Only app.employee_rib_set_once (0954, PIN) changes a RIB.
CREATE FUNCTION app.employee_pay_facts_set_once(
  p_event uuid, p_employee uuid, p_valid_from date, p_dependents integer, p_marital_status text, p_address text,
  p_pay_method text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'employee_pay_facts_set';
  h text;
  v uuid;
  prev public.employee_pay_facts%ROWTYPE;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_employee IS NULL OR p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date
     OR p_dependents IS NULL OR p_pay_method IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_employee, p_valid_from, p_dependents, p_marital_status, p_address,
    p_pay_method)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  PERFORM 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO prev FROM public.employee_pay_facts f
   WHERE f.company_id = c AND f.employee_id = p_employee AND f.valid_from < p_valid_from
   ORDER BY f.valid_from DESC LIMIT 1;
  BEGIN
    INSERT INTO public.employee_pay_facts AS x (company_id, employee_id, valid_from, dependents, marital_status, address,
      pay_method, rib_key_id, rib_enc, rib_last4, rib_changed_at, created_by)
    VALUES (c, p_employee, p_valid_from, p_dependents, p_marital_status, nullif(btrim(p_address), ''), p_pay_method,
      prev.rib_key_id, prev.rib_enc, prev.rib_last4, prev.rib_changed_at, app.current_user_id())
    ON CONFLICT (company_id, employee_id, valid_from) DO UPDATE SET
      dependents = EXCLUDED.dependents, marital_status = EXCLUDED.marital_status, address = EXCLUDED.address,
      pay_method = EXCLUDED.pay_method, updated_at = now()
    RETURNING x.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

ALTER FUNCTION app.employee_pay_profile(uuid) OWNER TO app_owner;
ALTER FUNCTION app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text) OWNER TO app_owner;
ALTER FUNCTION app.employee_pay_facts_set_once(uuid, uuid, date, integer, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.employee_pay_profile(uuid),
  app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text),
  app.employee_pay_facts_set_once(uuid, uuid, date, integer, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.employee_pay_profile(uuid),
  app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text),
  app.employee_pay_facts_set_once(uuid, uuid, date, integer, text, text, text) TO app_user;
