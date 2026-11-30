-- Payroll C2 (spec 2026-11-30 §3.2, §5): company pay settings and the rubric list.
-- Rules for every payroll table (here and in 0953 / 0954):
--   * owner app_owner, RLS ENABLED and FORCED, REVOKE ALL FROM PUBLIC, app_user: no direct read or write.
--   * the only policy is TO app_owner (the definer functions) and needs the company, payroll.view (rows read)
--     or payroll.prepare (rows written), the company switch, and NO AI channel or connector: a definer
--     function that forgot app._payroll_guard still sees nothing under app.ai_channel = '1'.
--   * every function that names a payroll table starts with app._payroll_guard (wall, switch, permission).
--   * row audit masks the private columns; the audit rows need payroll.view on top of audit.view.
-- Rates are never typed here: NULL in a setting means "the legal default" read from legal_parameters
-- (payroll.monthly_hours, payroll.calculation_defaults). CIMR and work-accident rates come from the
-- company's own contracts, so NULL means "none".

-- ---------------------------------------------------------------------------------------------
-- 1. The guard every payroll function calls first
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._payroll_guard(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  -- Order matters: the AI wall answers before the switch or the right is even looked at.
  PERFORM app._payroll_wall();
  PERFORM app.require_payroll_enabled();
  IF p_code IS NULL OR p_code NOT LIKE 'payroll.%' THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  PERFORM app.require_permission(p_code);
END $$;
ALTER FUNCTION app._payroll_guard(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_guard(text) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. payroll_settings (dated, per company)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.payroll_settings (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Payroll is monthly (mid-month changes are out of v1): a setting starts on the first of a month.
  valid_from date NOT NULL CHECK (valid_from = date_trunc('month', valid_from)::date AND valid_from >= DATE '2000-01-01'),
  monthly_hours numeric(5,2) CHECK (monthly_hours > 0 AND monthly_hours <= 400),
  hours_per_day numeric(4,2) CHECK (hours_per_day > 0 AND hours_per_day <= 24),
  absence_divisor_days smallint CHECK (absence_divisor_days BETWEEN 1 AND 31),
  ir_rounding text CHECK (ir_rounding IN ('centime', 'art167')),
  amo_solidarity_only boolean NOT NULL DEFAULT false,
  cimr_employee_bp integer CHECK (cimr_employee_bp BETWEEN 0 AND 10000),
  cimr_employer_bp integer CHECK (cimr_employer_bp BETWEEN 0 AND 10000),
  work_accident_bp integer CHECK (work_accident_bp BETWEEN 0 AND 10000),
  salary_bank_account_id uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, valid_from),
  -- CIMR is one adhesion contract: both shares or none.
  CHECK ((cimr_employee_bp IS NULL) = (cimr_employer_bp IS NULL)),
  FOREIGN KEY (company_id, salary_bank_account_id) REFERENCES public.bank_accounts (company_id, id)
);
ALTER TABLE public.payroll_settings OWNER TO app_owner;
ALTER TABLE public.payroll_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_settings_company ON public.payroll_settings FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.payroll_settings FROM PUBLIC, app_user;
CREATE TRIGGER payroll_settings_no_delete BEFORE DELETE ON public.payroll_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER payroll_settings_no_truncate BEFORE TRUNCATE ON public.payroll_settings
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payroll_settings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('cimr_employee_bp', 'cimr_employer_bp', 'work_accident_bp');

-- ---------------------------------------------------------------------------------------------
-- 3. pay_rubrics (per company, seeded when the owner turns payroll on)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.pay_rubrics (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,39}$'),
  label_fr text NOT NULL CHECK (label_fr = btrim(label_fr) AND char_length(label_fr) BETWEEN 1 AND 80),
  label_ar text NOT NULL CHECK (label_ar = btrim(label_ar) AND char_length(label_ar) BETWEEN 1 AND 80),
  -- 'refund' = a non-taxable refund paid with the salary, outside the gross (C3 engine line kind).
  kind text NOT NULL CHECK (kind IN ('gain', 'deduction', 'employer', 'refund', 'info')),
  in_cnss_base boolean NOT NULL,
  in_ir_base boolean NOT NULL,
  in_seniority_base boolean NOT NULL,
  -- Rule key of the future ledger posting (C6); the account numbers stay data in ledger_rule_defaults.
  ledger_key text CHECK (ledger_key ~ '^payroll_[a-z_]{2,40}$'),
  system boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 999),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, code),
  -- Only a gain can enter a contribution or tax base.
  CHECK (kind = 'gain' OR NOT (in_cnss_base OR in_ir_base OR in_seniority_base))
);
ALTER TABLE public.pay_rubrics OWNER TO app_owner;
ALTER TABLE public.pay_rubrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pay_rubrics FORCE ROW LEVEL SECURITY;
CREATE POLICY pay_rubrics_company ON public.pay_rubrics FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.pay_rubrics FROM PUBLIC, app_user;
CREATE TRIGGER pay_rubrics_no_delete BEFORE DELETE ON public.pay_rubrics
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER pay_rubrics_no_truncate BEFORE TRUNCATE ON public.pay_rubrics
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.pay_rubrics
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- The v1 seed (§3.2). Taxability is data. Exempt allowances exist but ship inactive until the
-- accountant gives their ceilings (§8). The codes are exactly the line codes the C3 engine
-- (0955 app._payroll_compute) emits: overtime buckets are the legal-parameter keys (day, night,
-- rest_day, rest_night), never a percentage; the payslip prints the rate from rate_bp, so no label
-- carries a rate either. Employee and employer shares are separate lines (cnss / cnss_employer ...).
CREATE FUNCTION app._payroll_rubric_seed()
  RETURNS TABLE (code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, ledger_key text, active boolean, "position" smallint)
  LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp AS $$
  SELECT r.code, r.label_fr, r.label_ar, r.kind, r.cnss, r.ir, r.seniority, r.ledger_key, r.active, r.pos::smallint
    FROM (VALUES
      ('base',                     'Salaire de base',                          'الأجر الأساسي',                          'gain',      true,  true,  true,  'payroll_wages',               true,  10),
      ('absence',                  'Absence non payée',                        'غياب غير مؤدى عنه',                      'gain',      true,  true,  true,  'payroll_wages',               true,  15),
      ('days',                     'Jours travaillés',                         'أيام العمل',                             'gain',      true,  true,  true,  'payroll_wages',               true,  20),
      ('hours',                    'Heures travaillées',                       'ساعات العمل',                            'gain',      true,  true,  true,  'payroll_wages',               true,  30),
      ('hs_day',                   'Heures supplémentaires de jour',           'ساعات إضافية نهارية',                    'gain',      true,  true,  true,  'payroll_wages',               true,  40),
      ('hs_night',                 'Heures supplémentaires de nuit',           'ساعات إضافية ليلية',                     'gain',      true,  true,  true,  'payroll_wages',               true,  50),
      ('hs_rest_day',              'Heures supplémentaires, repos, de jour',   'ساعات إضافية يوم الراحة نهارا',          'gain',      true,  true,  true,  'payroll_wages',               true,  60),
      ('hs_rest_night',            'Heures supplémentaires, repos, de nuit',   'ساعات إضافية يوم الراحة ليلا',           'gain',      true,  true,  true,  'payroll_wages',               true,  65),
      ('conge_paye',               'Congé payé',                               'عطلة مؤدى عنها',                         'gain',      true,  true,  true,  'payroll_wages',               true,  70),
      ('jour_ferie_paye',          'Jour férié payé',                          'يوم عطلة رسمية مؤدى عنه',                'gain',      true,  true,  true,  'payroll_wages',               true,  80),
      ('anciennete',               'Prime d''ancienneté',                      'منحة الأقدمية',                          'gain',      true,  true,  false, 'payroll_wages',               true,  90),
      ('prime_imposable',          'Prime imposable',                          'منحة خاضعة للضريبة',                     'gain',      true,  true,  false, 'payroll_bonuses',             true, 100),
      ('indemnite_transport',      'Indemnité de transport',                   'تعويض عن التنقل',                        'gain',      false, false, false, 'payroll_allowances',          false, 110),
      ('prime_panier',             'Prime de panier',                          'منحة السلة',                             'gain',      false, false, false, 'payroll_allowances',          false, 120),
      ('indemnite_representation', 'Indemnité de représentation',              'تعويض عن التمثيل',                       'gain',      false, false, false, 'payroll_allowances',          false, 130),
      ('cnss',                     'Cotisation CNSS',                          'اشتراك الضمان الاجتماعي',                'deduction', false, false, false, 'payroll_cnss',                true, 200),
      ('amo',                      'Cotisation AMO',                           'اشتراك التأمين الإجباري عن المرض',       'deduction', false, false, false, 'payroll_cnss',                true, 210),
      ('cimr',                     'Cotisation CIMR',                          'اشتراك التقاعد التكميلي',                 'deduction', false, false, false, 'payroll_retirement',          true, 220),
      ('ir',                       'Impôt sur le revenu (IR)',                 'الضريبة على الدخل',                      'deduction', false, false, false, 'payroll_ir',                  true, 230),
      ('avance',                   'Avance sur salaire',                       'تسبيق على الأجر',                        'deduction', false, false, false, 'payroll_advances',            true, 240),
      ('cnss_employer',            'CNSS part patronale',                      'حصة المشغل في الضمان الاجتماعي',         'employer',  false, false, false, 'payroll_social_employer',     true, 300),
      ('allocations_familiales',   'Allocations familiales',                   'التعويضات العائلية',                     'employer',  false, false, false, 'payroll_social_employer',     true, 310),
      ('amo_employer',             'AMO part patronale',                       'حصة المشغل في التأمين الإجباري عن المرض', 'employer',  false, false, false, 'payroll_social_employer',     true, 320),
      ('tfp',                      'Taxe de formation professionnelle',        'رسم التكوين المهني',                     'employer',  false, false, false, 'payroll_tfp',                 true, 330),
      ('cimr_employer',            'CIMR part patronale',                      'حصة المشغل في التقاعد التكميلي',          'employer',  false, false, false, 'payroll_retirement_employer', true, 340)
    ) AS r (code, label_fr, label_ar, kind, cnss, ir, seniority, ledger_key, active, pos)
$$;
ALTER FUNCTION app._payroll_rubric_seed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_rubric_seed() FROM PUBLIC;

-- System codes are reserved: a rubric made by a company (a typed variable or refund, C4) can never take
-- a code the engine emits, nor the engine's code families (hs_*, *_employer). C4 reuses this check for
-- the variables of a run.
CREATE FUNCTION app.payroll_rubric_code_reserved(p_code text) RETURNS boolean
  LANGUAGE sql IMMUTABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
  SELECT p_code IS NULL
      OR p_code ~ '^hs_' OR p_code ~ '_employer$'
      OR EXISTS (SELECT 1 FROM app._payroll_rubric_seed() r WHERE r.code = p_code)
$$;
ALTER FUNCTION app.payroll_rubric_code_reserved(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_rubric_code_reserved(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_rubric_code_reserved(text) TO app_user;
ALTER TABLE public.pay_rubrics
  ADD CONSTRAINT pay_rubrics_reserved_code CHECK (system = app.payroll_rubric_code_reserved(code));

CREATE FUNCTION app._payroll_seed_rubrics() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                  in_seniority_base, ledger_key, system, active, position)
  SELECT app.current_company_id(), r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base,
         r.in_seniority_base, r.ledger_key, true, r.active, r."position"
    FROM app._payroll_rubric_seed() r
  ON CONFLICT (company_id, code) DO NOTHING;
END $$;
ALTER FUNCTION app._payroll_seed_rubrics() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_seed_rubrics() FROM PUBLIC;

-- Restated from 0950_payroll_permissions.sql. Unchanged except: turning payroll on seeds the rubrics
-- of the company (idempotent; a rubric already there is never touched).
CREATE OR REPLACE FUNCTION app.set_payroll_enabled(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_wall();
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF p_on IS NULL THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  UPDATE public.companies SET payroll_enabled = p_on
   WHERE id = app.current_company_id() AND payroll_enabled IS DISTINCT FROM p_on;
  IF p_on THEN
    PERFORM app._payroll_seed_rubrics();
  END IF;
  RETURN p_on;
END $$;
ALTER FUNCTION app.set_payroll_enabled(boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.set_payroll_enabled(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_payroll_enabled(boolean) TO app_user;

-- Companies whose owner already turned payroll on (C1) get the seed now (migration login, BYPASSRLS).
INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                in_seniority_base, ledger_key, system, active, position)
SELECT c.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
       r.ledger_key, true, r.active, r."position"
  FROM public.companies c CROSS JOIN app._payroll_rubric_seed() r
 WHERE c.payroll_enabled
ON CONFLICT (company_id, code) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads and writes (payroll.view reads, payroll.prepare writes; no PIN)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.payroll_settings_list()
  RETURNS TABLE (id uuid, valid_from date, monthly_hours numeric, hours_per_day numeric, absence_divisor_days smallint,
                 ir_rounding text, amo_solidarity_only boolean, cimr_employee_bp integer, cimr_employer_bp integer,
                 work_accident_bp integer, salary_bank_account_id uuid, updated_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT s.id, s.valid_from, s.monthly_hours, s.hours_per_day, s.absence_divisor_days, s.ir_rounding,
           s.amo_solidarity_only, s.cimr_employee_bp, s.cimr_employer_bp, s.work_accident_bp,
           s.salary_bank_account_id, s.updated_at
      FROM public.payroll_settings s
     WHERE s.company_id = app.current_company_id()
     ORDER BY s.valid_from DESC;
END $$;

-- One row per month start: the same month again replaces its values (audited); a new month adds a row.
CREATE FUNCTION app.payroll_settings_set_once(
  p_event uuid, p_valid_from date, p_monthly_hours numeric, p_hours_per_day numeric, p_absence_divisor_days integer,
  p_ir_rounding text, p_amo_solidarity_only boolean, p_cimr_employee_bp integer, p_cimr_employer_bp integer,
  p_work_accident_bp integer, p_salary_bank_account_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'payroll_settings_set';
  h text;
  v uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date OR p_amo_solidarity_only IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days,
    p_ir_rounding, p_amo_solidarity_only, p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp,
    p_salary_bank_account_id)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  BEGIN
    INSERT INTO public.payroll_settings AS s (company_id, valid_from, monthly_hours, hours_per_day, absence_divisor_days,
      ir_rounding, amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id, created_by)
    VALUES (c, p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days, p_ir_rounding, p_amo_solidarity_only,
      p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp, p_salary_bank_account_id, app.current_user_id())
    ON CONFLICT (company_id, valid_from) DO UPDATE SET
      monthly_hours = EXCLUDED.monthly_hours, hours_per_day = EXCLUDED.hours_per_day,
      absence_divisor_days = EXCLUDED.absence_divisor_days, ir_rounding = EXCLUDED.ir_rounding,
      amo_solidarity_only = EXCLUDED.amo_solidarity_only, cimr_employee_bp = EXCLUDED.cimr_employee_bp,
      cimr_employer_bp = EXCLUDED.cimr_employer_bp, work_accident_bp = EXCLUDED.work_accident_bp,
      salary_bank_account_id = EXCLUDED.salary_bank_account_id, updated_at = now()
    RETURNING s.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
    WHEN foreign_key_violation THEN RAISE EXCEPTION 'not_found';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

CREATE FUNCTION app.pay_rubrics_list()
  RETURNS TABLE (id uuid, code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, ledger_key text, system boolean, active boolean, "position" smallint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT r.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
           r.ledger_key, r.system, r.active, r.position
      FROM public.pay_rubrics r
     WHERE r.company_id = app.current_company_id()
     ORDER BY r.position, r.code;
END $$;

ALTER FUNCTION app.payroll_settings_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid) OWNER TO app_owner;
ALTER FUNCTION app.pay_rubrics_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid),
  app.pay_rubrics_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid),
  app.pay_rubrics_list() TO app_user;

-- History of these rows (masked) needs payroll.view on top of audit.view.
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('payroll_settings', 'payroll.view'), ('pay_rubrics', 'payroll.view');
