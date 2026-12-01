-- Payroll law fixes, data side (docs/reviews/accountant-research-impacts-2026-11-30.md §1: D6, D1, E5).
--   D6  pay_rubrics.in_overtime_base ("inclus base HS", art. 202): a gain the C3 engine adds to the overtime hourly
--       rate. Seeded true for prime_imposable only: the one seeded taxable prime, a salary accessory (in the CNSS and
--       IR bases). Never for the exempt allowances (transport, panier, représentation: job expense refunds), nor
--       seniority (computed after overtime, C10 order), nor family allowances (employer only), nor any refund.
--   D1  payroll_settings.cnss_hours_rounding ('nearest' | 'up', NULL = the engine default 'nearest'): how normal hours
--       of hourly staff become CNSS declared days (× 26 / 191). The accountant picks.
--   E5  a new engine line, jour_ferie_travaille (the +100 % of a public holiday worked), seeded like every engine code.
-- Restated (copied from the highest migration defining each, changes marked):
--   app._payroll_rubric_seed()        0960:98 (C6, #219: allocations_familiales -> payroll_family_allowances, kept)
--                                     + in_overtime_base column, + jour_ferie_travaille
--   app._payroll_seed_rubrics()       0952:168  + in_overtime_base
--   app.pay_rubrics_list()            0952:276  + in_overtime_base (new OUT column: dropped and created again)
--   app.payroll_settings_list()       0952:217  + cnss_hours_rounding (new OUT column: dropped and created again)
--   app.payroll_settings_set_once()   0952:234  + p_cnss_hours_rounding (12th argument, DEFAULT NULL: dropped and created)
--   app._payroll_settings_profile()   0957:44   + cnss_hours_rounding (the engine's 'settings')
-- app.payroll_rubric_code_reserved (0952:156) reads the seed: jour_ferie_travaille becomes a reserved system code.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.pay_rubrics ADD COLUMN in_overtime_base boolean NOT NULL DEFAULT false;
ALTER TABLE public.pay_rubrics
  ADD CONSTRAINT pay_rubrics_overtime_base_gain CHECK (kind = 'gain' OR NOT in_overtime_base);

ALTER TABLE public.payroll_settings
  ADD COLUMN cnss_hours_rounding text CHECK (cnss_hours_rounding IN ('nearest', 'up'));

-- ---------------------------------------------------------------------------------------------
-- 2. The rubric seed
-- ---------------------------------------------------------------------------------------------
-- The return type changes: drop and create. payroll_rubric_code_reserved (LANGUAGE sql) reads it at call time.
DROP FUNCTION app._payroll_rubric_seed();
CREATE FUNCTION app._payroll_rubric_seed()
  RETURNS TABLE (code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, in_overtime_base boolean, ledger_key text, active boolean, "position" smallint)
  LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp AS $$
  SELECT r.code, r.label_fr, r.label_ar, r.kind, r.cnss, r.ir, r.seniority, r.overtime, r.ledger_key, r.active, r.pos::smallint
    FROM (VALUES
      ('base',                     'Salaire de base',                          'الأجر الأساسي',                          'gain',      true,  true,  true,  false, 'payroll_wages',               true,  10),
      ('absence',                  'Absence non payée',                        'غياب غير مؤدى عنه',                      'gain',      true,  true,  true,  false, 'payroll_wages',               true,  15),
      ('days',                     'Jours travaillés',                         'أيام العمل',                             'gain',      true,  true,  true,  false, 'payroll_wages',               true,  20),
      ('hours',                    'Heures travaillées',                       'ساعات العمل',                            'gain',      true,  true,  true,  false, 'payroll_wages',               true,  30),
      ('hs_day',                   'Heures supplémentaires de jour',           'ساعات إضافية نهارية',                    'gain',      true,  true,  true,  false, 'payroll_wages',               true,  40),
      ('hs_night',                 'Heures supplémentaires de nuit',           'ساعات إضافية ليلية',                     'gain',      true,  true,  true,  false, 'payroll_wages',               true,  50),
      ('hs_rest_day',              'Heures supplémentaires, repos, de jour',   'ساعات إضافية يوم الراحة نهارا',          'gain',      true,  true,  true,  false, 'payroll_wages',               true,  60),
      ('hs_rest_night',            'Heures supplémentaires, repos, de nuit',   'ساعات إضافية يوم الراحة ليلا',           'gain',      true,  true,  true,  false, 'payroll_wages',               true,  65),
      ('conge_paye',               'Congé payé',                               'عطلة مؤدى عنها',                         'gain',      true,  true,  true,  false, 'payroll_wages',               true,  70),
      ('jour_ferie_paye',          'Jour férié payé',                          'يوم عطلة رسمية مؤدى عنه',                'gain',      true,  true,  true,  false, 'payroll_wages',               true,  80),
      ('jour_ferie_travaille',     'Majoration jour férié travaillé',          'زيادة عن العمل يوم عطلة رسمية',          'gain',      true,  true,  true,  false, 'payroll_wages',               true,  85),
      ('anciennete',               'Prime d''ancienneté',                      'منحة الأقدمية',                          'gain',      true,  true,  false, false, 'payroll_wages',               true,  90),
      ('prime_imposable',          'Prime imposable',                          'منحة خاضعة للضريبة',                     'gain',      true,  true,  false, true,  'payroll_bonuses',             true, 100),
      ('indemnite_transport',      'Indemnité de transport',                   'تعويض عن التنقل',                        'gain',      false, false, false, false, 'payroll_allowances',          false, 110),
      ('prime_panier',             'Prime de panier',                          'منحة السلة',                             'gain',      false, false, false, false, 'payroll_allowances',          false, 120),
      ('indemnite_representation', 'Indemnité de représentation',              'تعويض عن التمثيل',                       'gain',      false, false, false, false, 'payroll_allowances',          false, 130),
      ('cnss',                     'Cotisation CNSS',                          'اشتراك الضمان الاجتماعي',                'deduction', false, false, false, false, 'payroll_cnss',                true, 200),
      ('amo',                      'Cotisation AMO',                           'اشتراك التأمين الإجباري عن المرض',       'deduction', false, false, false, false, 'payroll_cnss',                true, 210),
      ('cimr',                     'Cotisation CIMR',                          'اشتراك التقاعد التكميلي',                 'deduction', false, false, false, false, 'payroll_retirement',          true, 220),
      ('ir',                       'Impôt sur le revenu (IR)',                 'الضريبة على الدخل',                      'deduction', false, false, false, false, 'payroll_ir',                  true, 230),
      ('avance',                   'Avance sur salaire',                       'تسبيق على الأجر',                        'deduction', false, false, false, false, 'payroll_advances',            true, 240),
      ('cnss_employer',            'CNSS part patronale',                      'حصة المشغل في الضمان الاجتماعي',         'employer',  false, false, false, false, 'payroll_social_employer',     true, 300),
      ('allocations_familiales',   'Allocations familiales',                   'التعويضات العائلية',                     'employer',  false, false, false, false, 'payroll_family_allowances',   true, 310),
      ('amo_employer',             'AMO part patronale',                       'حصة المشغل في التأمين الإجباري عن المرض', 'employer',  false, false, false, false, 'payroll_social_employer',     true, 320),
      ('tfp',                      'Taxe de formation professionnelle',        'رسم التكوين المهني',                     'employer',  false, false, false, false, 'payroll_tfp',                 true, 330),
      ('cimr_employer',            'CIMR part patronale',                      'حصة المشغل في التقاعد التكميلي',          'employer',  false, false, false, false, 'payroll_retirement_employer', true, 340)
    ) AS r (code, label_fr, label_ar, kind, cnss, ir, seniority, overtime, ledger_key, active, pos)
$$;
ALTER FUNCTION app._payroll_rubric_seed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_rubric_seed() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._payroll_seed_rubrics() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                  in_seniority_base, in_overtime_base, ledger_key, system, active, position)
  SELECT app.current_company_id(), r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base,
         r.in_seniority_base, r.in_overtime_base, r.ledger_key, true, r.active, r."position"
    FROM app._payroll_rubric_seed() r
  ON CONFLICT (company_id, code) DO NOTHING;
END $$;
ALTER FUNCTION app._payroll_seed_rubrics() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_seed_rubrics() FROM PUBLIC;

-- Companies that already turned payroll on (migration login, BYPASSRLS): the new engine line, and the overtime flag
-- on the seeded system prime (never on a company's own rubric: its owner decides).
INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                in_seniority_base, in_overtime_base, ledger_key, system, active, position)
SELECT c.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
       r.in_overtime_base, r.ledger_key, true, r.active, r."position"
  FROM public.companies c CROSS JOIN app._payroll_rubric_seed() r
 WHERE c.payroll_enabled AND r.code = 'jour_ferie_travaille'
ON CONFLICT (company_id, code) DO NOTHING;
UPDATE public.pay_rubrics x SET in_overtime_base = true
  FROM app._payroll_rubric_seed() r
 WHERE x.system AND x.code = r.code AND r.in_overtime_base AND NOT x.in_overtime_base;

DROP FUNCTION app.pay_rubrics_list();
CREATE FUNCTION app.pay_rubrics_list()
  RETURNS TABLE (id uuid, code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, in_overtime_base boolean, ledger_key text, system boolean, active boolean,
                 "position" smallint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT r.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
           r.in_overtime_base, r.ledger_key, r.system, r.active, r.position
      FROM public.pay_rubrics r
     WHERE r.company_id = app.current_company_id()
     ORDER BY r.position, r.code;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Settings: cnss_hours_rounding
-- ---------------------------------------------------------------------------------------------
DROP FUNCTION app.payroll_settings_list();
CREATE FUNCTION app.payroll_settings_list()
  RETURNS TABLE (id uuid, valid_from date, monthly_hours numeric, hours_per_day numeric, absence_divisor_days smallint,
                 ir_rounding text, amo_solidarity_only boolean, cimr_employee_bp integer, cimr_employer_bp integer,
                 work_accident_bp integer, salary_bank_account_id uuid, cnss_hours_rounding text, updated_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT s.id, s.valid_from, s.monthly_hours, s.hours_per_day, s.absence_divisor_days, s.ir_rounding,
           s.amo_solidarity_only, s.cimr_employee_bp, s.cimr_employer_bp, s.work_accident_bp,
           s.salary_bank_account_id, s.cnss_hours_rounding, s.updated_at
      FROM public.payroll_settings s
     WHERE s.company_id = app.current_company_id()
     ORDER BY s.valid_from DESC;
END $$;

-- One row per month start: the same month again replaces its values (audited); a new month adds a row.
-- The 12th argument has a default, so an 11-argument call still works. cnss_hours_rounding is never wiped by a save
-- that does not send it (NULL): the same month keeps its value, and a new month's row inherits the value of the latest
-- earlier row. To go back to the default, send 'nearest'.
DROP FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid);
CREATE FUNCTION app.payroll_settings_set_once(
  p_event uuid, p_valid_from date, p_monthly_hours numeric, p_hours_per_day numeric, p_absence_divisor_days integer,
  p_ir_rounding text, p_amo_solidarity_only boolean, p_cimr_employee_bp integer, p_cimr_employer_bp integer,
  p_work_accident_bp integer, p_salary_bank_account_id uuid, p_cnss_hours_rounding text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'payroll_settings_set';
  h text;
  v uuid;
  v_cnss_hours text;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date OR p_amo_solidarity_only IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  -- The 11 values hash as before (a replay of an event made before this migration still matches); the new choice is
  -- appended only when given.
  h := encode(sha256(convert_to((jsonb_build_array(p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days,
    p_ir_rounding, p_amo_solidarity_only, p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp,
    p_salary_bank_account_id) || CASE WHEN p_cnss_hours_rounding IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(p_cnss_hours_rounding) END)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  -- Not sent: carried from the latest earlier row (a new month); the same month keeps its own (ON CONFLICT below).
  v_cnss_hours := coalesce(p_cnss_hours_rounding,
    (SELECT x.cnss_hours_rounding FROM public.payroll_settings x
      WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1));
  BEGIN
    INSERT INTO public.payroll_settings AS s (company_id, valid_from, monthly_hours, hours_per_day, absence_divisor_days,
      ir_rounding, amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id,
      cnss_hours_rounding, created_by)
    VALUES (c, p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days, p_ir_rounding, p_amo_solidarity_only,
      p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp, p_salary_bank_account_id, v_cnss_hours,
      app.current_user_id())
    ON CONFLICT (company_id, valid_from) DO UPDATE SET
      monthly_hours = EXCLUDED.monthly_hours, hours_per_day = EXCLUDED.hours_per_day,
      absence_divisor_days = EXCLUDED.absence_divisor_days, ir_rounding = EXCLUDED.ir_rounding,
      amo_solidarity_only = EXCLUDED.amo_solidarity_only, cimr_employee_bp = EXCLUDED.cimr_employee_bp,
      cimr_employer_bp = EXCLUDED.cimr_employer_bp, work_accident_bp = EXCLUDED.work_accident_bp,
      salary_bank_account_id = EXCLUDED.salary_bank_account_id,
      cnss_hours_rounding = coalesce(p_cnss_hours_rounding, s.cnss_hours_rounding),
      updated_at = now()
    RETURNING s.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
    WHEN foreign_key_violation THEN RAISE EXCEPTION 'not_found';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

ALTER FUNCTION app.payroll_settings_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.pay_rubrics_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text),
  app.pay_rubrics_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text),
  app.pay_rubrics_list() TO app_user;

-- Restated from 0957_pay_run_functions.sql:44. Change: + cnss_hours_rounding (JSON null = the engine default).
-- The stale trigger of 0958 / 0960 compares this whole object, so a change of the choice flags a computed run.
CREATE OR REPLACE FUNCTION app._payroll_settings_profile(p_company uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb;
BEGIN
  PERFORM app._payroll_wall();
  SELECT jsonb_build_object(
           'monthly_hours', s.monthly_hours, 'hours_per_day', s.hours_per_day,
           'absence_divisor_days', s.absence_divisor_days, 'ir_rounding', s.ir_rounding,
           'amo_solidarity_only', s.amo_solidarity_only, 'cimr_employee_bp', s.cimr_employee_bp,
           'cimr_employer_bp', s.cimr_employer_bp, 'cnss_hours_rounding', s.cnss_hours_rounding)
    INTO v
    FROM public.payroll_settings s
   WHERE s.company_id = p_company AND s.valid_from <= p_month
   ORDER BY s.valid_from DESC LIMIT 1;
  RETURN coalesce(v, '{}'::jsonb);
END $$;
ALTER FUNCTION app._payroll_settings_profile(uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_settings_profile(uuid, date) FROM PUBLIC, app_user;
