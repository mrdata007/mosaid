-- Payroll D3 / D4 / D2 decisions (docs/reviews/accountant-research-impacts-2026-11-30.md §2, §6): CIMR products, flat
-- exempt allowances with their IR and CNSS ceilings, the private health insurance employee share, expense refunds.
-- MONEY. Each is a rubric behaviour or a company contract setting; every figure is a dated legal parameter.
--   D3  CIMR: the company's product (payroll_settings.cimr_product, NULL = 'al_kamil', the behaviour before this
--       migration): Al Kamil on the taxable gross; Al Mounassib on the part of it above the CNSS ceiling ("la partie de
--       la rémunération supérieure au plafond du régime de base de la CNSS", https://www.cimr.ma/univers-entreprise/
--       enterprise-non-adherente/cimr-al-mounassib/, read 2026-12-01): the threshold IS payroll.cnss_capped
--       .monthly_ceiling_centimes (6 000 DH in 2026), never a second figure. The IR deduction of the employee share stays
--       capped at 50 % (payroll.cimr_deduction) of the net taxable salary before CIMR (CGI art. 59-II-A), the health
--       insurance share now taken off that base too.
--   D4  Exempt allowances: a gain rubric with behaviour 'exempt_allowance' and an exempt_code. Its amount is in the
--       gross; the part above the IR ceiling enters the taxable gross, the part above the CNSS ceiling the CNSS base
--       (both monthly, per exempt code, payroll.exempt_allowances -> code -> ir_monthly_ceiling_centimes /
--       cnss_monthly_ceiling_centimes). The exempt parts go on the line and in the totals (listElementsExonere of the
--       état 9421). NO 2026 ROW is loaded: the ceilings of arrêté 1314-25 (BO 7443) could not be read from an official
--       text (the adala.justice.gov.ma copy is a scanned image), so using an exempt allowance raises parameter_missing
--       until the accountant's figures are loaded as a dated row with their source. The three seeded allowances stay
--       inactive.
--   D2  Private health insurance, employee share: a deduction rubric with behaviour 'health_insurance' (seeded
--       'assurance_sante', active), typed by RH ('deductions'); deductible from the taxable salary under the same rule
--       as AMO (payroll.deductible_contributions.employee_amo, "AMO / prévoyance", CGI art. 59-III); credited to the new
--       ledger key payroll_insurance (default 4445 Mutuelles, [Verify] with the accountant).
--   D4  Expense refunds with receipts: already outside the gross (kind 'refund', after the net, outside IR and CNSS,
--       0955); a system refund rubric is seeded ('remboursement_frais', active) so RH can type one.
-- Restated (copied from the highest migration defining each; changes marked D2 / D3 / D4):
--   app._payroll_rubric_seed()          0969:34   + behaviour, exempt_code; + assurance_sante, remboursement_frais
--   app._payroll_seed_rubrics()         0969:71   + behaviour, exempt_code
--   app.pay_rubrics_list()              0969:99   + behaviour, exempt_code (new OUT columns: dropped and created again)
--   app._payroll_typed_rubric_allowed() 0957:31   + assurance_sante, remboursement_frais
--   app._payroll_typed_check()          0970:13   + 'deductions'
--   app.payroll_settings_list()         0969:118  + cimr_product (new OUT column: dropped and created again)
--   app.payroll_settings_set_once()     0969:139  + p_cimr_product (13th argument, DEFAULT NULL: dropped and created)
--   app._payroll_settings_profile()     0969:205  + cimr_product
--   app._payroll_run_ledger_lines()     0960:144  + payroll_insurance among the deduction keys
--   ledger_account_rules_key_check      0960:66   + payroll_insurance
--   app._payroll_compute()              0973:38
--   app._payroll_run_build()            0973:704
-- app.payroll_rubric_code_reserved (0952:156) reads the seed: the two new codes become reserved system codes.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.pay_rubrics
  ADD COLUMN behaviour text CHECK (behaviour IN ('exempt_allowance', 'health_insurance')),
  ADD COLUMN exempt_code text CHECK (exempt_code ~ '^[a-z][a-z0-9_]{1,39}$');
ALTER TABLE public.pay_rubrics
  -- An exempt allowance is a gain outside every base (the ceilings put its excess back), with its exempt code.
  ADD CONSTRAINT pay_rubrics_exempt_allowance CHECK ((behaviour = 'exempt_allowance') = (exempt_code IS NOT NULL)
    AND (behaviour IS DISTINCT FROM 'exempt_allowance'
         OR (kind = 'gain' AND NOT in_cnss_base AND NOT in_ir_base AND NOT in_seniority_base AND NOT in_overtime_base))),
  ADD CONSTRAINT pay_rubrics_health_insurance CHECK (behaviour IS DISTINCT FROM 'health_insurance' OR kind = 'deduction');

ALTER TABLE public.payroll_settings
  ADD COLUMN cimr_product text CHECK (cimr_product IN ('al_kamil', 'al_mounassib'));

-- ---------------------------------------------------------------------------------------------
-- 2. Ledger key of the health insurance share (account numbers are data; [Verify] with the accountant)
-- ---------------------------------------------------------------------------------------------
-- Same guard as 0730 / 0960: only once 0329 is installed (0329 restates the CHECK without later keys).
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES
    ('payroll_insurance', '4445', '{444}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 0960_payroll_post.sql:66 (+ payroll_insurance).
  ALTER TABLE public.ledger_account_rules
    DROP CONSTRAINT ledger_account_rules_key_check,
    ADD CONSTRAINT ledger_account_rules_key_check CHECK (key IN (
      'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
      'customer_advances', 'supplier_advances',
      'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
      'vat_withholding_payable', 'vat_lost_charge',
      'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
      'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
      'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
      'purchase_packaging', 'purchase_no_item',
      'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging', 'stock_finished',
      'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished',
      'stock_correction_prior_years',
      'expense_default', 'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus',
      'opening_balance', 'result_profit', 'result_loss',
      'payroll_wages', 'payroll_bonuses', 'payroll_allowances', 'payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
      'payroll_retirement_employer', 'payroll_net', 'payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances',
      'payroll_insurance'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key = 'payroll_insurance'
  ON CONFLICT DO NOTHING;
END
$key$;

-- ---------------------------------------------------------------------------------------------
-- 3. The rubric seed: behaviours, and the two new typed rubrics
-- ---------------------------------------------------------------------------------------------
-- Restated from 0969_payroll_rubric_ot_base_settings.sql:34. The return type changes: drop and create.
-- payroll_rubric_code_reserved (LANGUAGE sql) reads it at call time.
DROP FUNCTION app._payroll_rubric_seed();
CREATE FUNCTION app._payroll_rubric_seed()
  RETURNS TABLE (code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, in_overtime_base boolean, ledger_key text, active boolean, "position" smallint,
                 behaviour text, exempt_code text)
  LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp AS $$
  SELECT r.code, r.label_fr, r.label_ar, r.kind, r.cnss, r.ir, r.seniority, r.overtime, r.ledger_key, r.active, r.pos::smallint,
         b.behaviour, b.exempt_code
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
      -- D2: the employee share of a private health insurance (typed by RH, deductible like AMO).
      ('assurance_sante',          'Assurance maladie, part salariale',        'التأمين الصحي، حصة الأجير',               'deduction', false, false, false, false, 'payroll_insurance',           true, 225),
      -- D4: an expense refund on receipts, after the net (outside IR and CNSS).
      ('remboursement_frais',      'Remboursement de frais justifiés',         'استرجاع مصاريف مثبتة',                    'refund',    false, false, false, false, 'payroll_allowances',          true, 250),
      ('cnss_employer',            'CNSS part patronale',                      'حصة المشغل في الضمان الاجتماعي',         'employer',  false, false, false, false, 'payroll_social_employer',     true, 300),
      ('allocations_familiales',   'Allocations familiales',                   'التعويضات العائلية',                     'employer',  false, false, false, false, 'payroll_family_allowances',   true, 310),
      ('amo_employer',             'AMO part patronale',                       'حصة المشغل في التأمين الإجباري عن المرض', 'employer',  false, false, false, false, 'payroll_social_employer',     true, 320),
      ('tfp',                      'Taxe de formation professionnelle',        'رسم التكوين المهني',                     'employer',  false, false, false, false, 'payroll_tfp',                 true, 330),
      ('cimr_employer',            'CIMR part patronale',                      'حصة المشغل في التقاعد التكميلي',          'employer',  false, false, false, false, 'payroll_retirement_employer', true, 340)
    ) AS r (code, label_fr, label_ar, kind, cnss, ir, seniority, overtime, ledger_key, active, pos)
    -- D2 / D4: the rubric behaviours. The exempt codes name the allowance kinds of payroll.exempt_allowances.
    LEFT JOIN (VALUES
      ('indemnite_transport',      'exempt_allowance', 'transport'),
      ('prime_panier',             'exempt_allowance', 'panier'),
      ('indemnite_representation', 'exempt_allowance', 'representation'),
      ('assurance_sante',          'health_insurance', NULL)
    ) AS b (code, behaviour, exempt_code) ON b.code = r.code
$$;
ALTER FUNCTION app._payroll_rubric_seed() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_rubric_seed() FROM PUBLIC;

-- Restated from 0969_payroll_rubric_ot_base_settings.sql:71 (+ behaviour, exempt_code).
CREATE OR REPLACE FUNCTION app._payroll_seed_rubrics() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                  in_seniority_base, in_overtime_base, ledger_key, system, active, position, behaviour, exempt_code)
  SELECT app.current_company_id(), r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base,
         r.in_seniority_base, r.in_overtime_base, r.ledger_key, true, r.active, r."position", r.behaviour, r.exempt_code
    FROM app._payroll_rubric_seed() r
  ON CONFLICT (company_id, code) DO NOTHING;
END $$;
ALTER FUNCTION app._payroll_seed_rubrics() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_seed_rubrics() FROM PUBLIC;

-- 0974 data step (begin): idempotent, a rerun changes nothing (db/test/payroll-0974-upgrade.test.ts runs it twice).
-- Companies whose rubrics are already seeded (migration login, BYPASSRLS): the behaviours of their seeded system rubrics
-- (an exempt allowance only while it is still outside every base, as seeded), and the two new rubrics. "Already
-- seeded" (a system rubric exists), not companies.payroll_enabled: 0972 (payroll by plan) retires that switch; any
-- company seeded later gets the whole seed above through app._payroll_seed_rubrics.
UPDATE public.pay_rubrics x SET behaviour = r.behaviour, exempt_code = r.exempt_code
  FROM app._payroll_rubric_seed() r
 WHERE x.system AND x.code = r.code AND r.behaviour IS NOT NULL AND x.behaviour IS NULL AND x.kind = r.kind
   AND (r.behaviour <> 'exempt_allowance' OR NOT (x.in_cnss_base OR x.in_ir_base OR x.in_seniority_base OR x.in_overtime_base));
INSERT INTO public.pay_rubrics (company_id, code, label_fr, label_ar, kind, in_cnss_base, in_ir_base,
                                in_seniority_base, in_overtime_base, ledger_key, system, active, position, behaviour, exempt_code)
SELECT c.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
       r.in_overtime_base, r.ledger_key, true, r.active, r."position", r.behaviour, r.exempt_code
  FROM public.companies c CROSS JOIN app._payroll_rubric_seed() r
 WHERE r.code IN ('assurance_sante', 'remboursement_frais')
   AND EXISTS (SELECT 1 FROM public.pay_rubrics x WHERE x.company_id = c.id AND x.system)
ON CONFLICT (company_id, code) DO NOTHING;
-- 0974 data step (end)

-- Restated from 0969_payroll_rubric_ot_base_settings.sql:99 (+ behaviour, exempt_code, read-only on the web). The
-- return type changes: drop and create.
DROP FUNCTION app.pay_rubrics_list();
CREATE FUNCTION app.pay_rubrics_list()
  RETURNS TABLE (id uuid, code text, label_fr text, label_ar text, kind text, in_cnss_base boolean, in_ir_base boolean,
                 in_seniority_base boolean, in_overtime_base boolean, ledger_key text, system boolean, active boolean,
                 "position" smallint, behaviour text, exempt_code text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT r.id, r.code, r.label_fr, r.label_ar, r.kind, r.in_cnss_base, r.in_ir_base, r.in_seniority_base,
           r.in_overtime_base, r.ledger_key, r.system, r.active, r.position, r.behaviour, r.exempt_code
      FROM public.pay_rubrics r
     WHERE r.company_id = app.current_company_id()
     ORDER BY r.position, r.code;
END $$;
ALTER FUNCTION app.pay_rubrics_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.pay_rubrics_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.pay_rubrics_list() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. What RH may type: the two new rubrics, and health insurance shares ('deductions')
-- ---------------------------------------------------------------------------------------------
-- Restated from 0957_pay_run_functions.sql:31 (+ assurance_sante, remboursement_frais).
CREATE OR REPLACE FUNCTION app._payroll_typed_rubric_allowed(p_code text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  SELECT p_code IS NOT NULL AND (NOT app.payroll_rubric_code_reserved(p_code)
    OR p_code IN ('prime_imposable', 'indemnite_transport', 'prime_panier', 'indemnite_representation',
                   'assurance_sante', 'remboursement_frais'))
$$;
ALTER FUNCTION app._payroll_typed_rubric_allowed(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_rubric_allowed(text) FROM PUBLIC, app_user;

-- Restated from 0970_pay_run_law_fixes.sql:13 (D2: + 'deductions', the health insurance shares, same shape as the
-- variables; the rubric must be an active deduction with behaviour health_insurance).
CREATE OR REPLACE FUNCTION app._payroll_typed_check(p_typed jsonb) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k text;
  v jsonb;
  n numeric;
  item jsonb;
  rb public.pay_rubrics%ROWTYPE;
BEGIN
  PERFORM app._payroll_wall();
  IF p_typed IS NULL OR jsonb_typeof(p_typed) <> 'object' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(p_typed) LOOP
    CASE
      WHEN k = 'time_source_override' THEN
        IF v <> '"manual"'::jsonb THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k = 'override_reason' THEN
        IF jsonb_typeof(v) <> 'string' OR btrim(v #>> '{}') = '' OR char_length(v #>> '{}') > 300 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      WHEN k IN ('cnss_missing_ack', 'excluded_time_ack', 'partial_month_ack') THEN
        IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k IN ('full_days', 'half_days', 'worked_minutes', 'days_declared') THEN
        IF jsonb_typeof(v) <> 'number' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        n := (v #>> '{}')::numeric;
        IF n < 0 OR n <> trunc(n) OR n > (CASE k WHEN 'full_days' THEN 31 WHEN 'half_days' THEN 62
                                                 WHEN 'days_declared' THEN 31 ELSE 44640 END) THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      WHEN k IN ('absence_days', 'paid_leave_days', 'paid_holiday_days', 'worked_holiday_days') THEN  -- E5: + worked_holiday_days
        IF jsonb_typeof(v) <> 'number' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        n := (v #>> '{}')::numeric;
        IF n < 0 OR n > 31 OR n * 2 <> trunc(n * 2) THEN RAISE EXCEPTION 'invalid_input'; END IF;
      WHEN k = 'overtime_minutes' THEN
        IF jsonb_typeof(v) <> 'object' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT jsonb_build_object('k', e.key, 'v', e.value) FROM jsonb_each(v) e LOOP
          IF item ->> 'k' NOT IN ('day', 'night', 'rest_day', 'rest_night') OR jsonb_typeof(item -> 'v') <> 'number'
             OR (item ->> 'v')::numeric < 0 OR (item ->> 'v')::numeric > 44640
             OR (item ->> 'v')::numeric <> trunc((item ->> 'v')::numeric) THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      WHEN k IN ('variables', 'refunds', 'deductions') THEN  -- D2: + deductions (health insurance shares)
        IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT e FROM jsonb_array_elements(v) e LOOP
          IF jsonb_typeof(item) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
             OR jsonb_typeof(item -> 'rubric') IS DISTINCT FROM 'string'
             OR jsonb_typeof(item -> 'amount_centimes') IS DISTINCT FROM 'number'
             OR (item ->> 'amount_centimes')::numeric <> trunc((item ->> 'amount_centimes')::numeric)
             OR (item ->> 'amount_centimes')::numeric NOT BETWEEN 1 AND 100000000 THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
          IF NOT app._payroll_typed_rubric_allowed(item ->> 'rubric') THEN
            RAISE EXCEPTION 'rubric_reserved';
          END IF;
          SELECT * INTO rb FROM public.pay_rubrics x WHERE x.company_id = c AND x.code = item ->> 'rubric';
          IF NOT FOUND THEN
            RAISE EXCEPTION 'not_found';
          END IF;
          IF NOT rb.active OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' WHEN 'deductions' THEN 'deduction' ELSE 'refund' END)
             OR (k = 'deductions' AND rb.behaviour IS DISTINCT FROM 'health_insurance') THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      WHEN k = 'advances' THEN
        IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 20 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        FOR item IN SELECT e FROM jsonb_array_elements(v) e LOOP
          IF jsonb_typeof(item) <> 'object' OR (SELECT count(*) FROM jsonb_object_keys(item)) <> 2
             OR jsonb_typeof(item -> 'ref') IS DISTINCT FROM 'string'
             OR btrim(item ->> 'ref') = '' OR char_length(item ->> 'ref') > 60
             OR jsonb_typeof(item -> 'amount_centimes') IS DISTINCT FROM 'number'
             OR (item ->> 'amount_centimes')::numeric <> trunc((item ->> 'amount_centimes')::numeric)
             OR (item ->> 'amount_centimes')::numeric NOT BETWEEN 1 AND 100000000 THEN
            RAISE EXCEPTION 'invalid_input';
          END IF;
        END LOOP;
      ELSE
        RAISE EXCEPTION 'invalid_input';
    END CASE;
  END LOOP;
  -- A switch to manual time always says why (logged in the row's audit), and a reason needs the switch.
  IF (p_typed ? 'time_source_override') <> (p_typed ? 'override_reason') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
END $$;
ALTER FUNCTION app._payroll_typed_check(jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_typed_check(jsonb) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Settings: the company's CIMR product
-- ---------------------------------------------------------------------------------------------
-- Restated from 0969_payroll_rubric_ot_base_settings.sql:118 and :139 (D3: + cimr_product).
DROP FUNCTION app.payroll_settings_list();
CREATE FUNCTION app.payroll_settings_list()
  RETURNS TABLE (id uuid, valid_from date, monthly_hours numeric, hours_per_day numeric, absence_divisor_days smallint,
                 ir_rounding text, amo_solidarity_only boolean, cimr_employee_bp integer, cimr_employer_bp integer,
                 work_accident_bp integer, salary_bank_account_id uuid, cnss_hours_rounding text, updated_at timestamptz,
                 cimr_product text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  RETURN QUERY
    SELECT s.id, s.valid_from, s.monthly_hours, s.hours_per_day, s.absence_divisor_days, s.ir_rounding,
           s.amo_solidarity_only, s.cimr_employee_bp, s.cimr_employer_bp, s.work_accident_bp,
           s.salary_bank_account_id, s.cnss_hours_rounding, s.updated_at, s.cimr_product
      FROM public.payroll_settings s
     WHERE s.company_id = app.current_company_id()
     ORDER BY s.valid_from DESC;
END $$;

-- One row per month start: the same month again replaces its values (audited); a new month adds a row.
-- The 12th and 13th arguments have a default, so an 11- or 12-argument call still works. cnss_hours_rounding and (D3)
-- cimr_product are never wiped by a save that does not send them (NULL): the same month keeps its value, and a new
-- month's row inherits the value of the latest earlier row. To go back to the default, send 'nearest' / 'al_kamil'.
DROP FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text);
CREATE FUNCTION app.payroll_settings_set_once(
  p_event uuid, p_valid_from date, p_monthly_hours numeric, p_hours_per_day numeric, p_absence_divisor_days integer,
  p_ir_rounding text, p_amo_solidarity_only boolean, p_cimr_employee_bp integer, p_cimr_employer_bp integer,
  p_work_accident_bp integer, p_salary_bank_account_id uuid, p_cnss_hours_rounding text DEFAULT NULL,
  p_cimr_product text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'payroll_settings_set';
  h text;
  v uuid;
  v_cnss_hours text;
  v_cimr_product text;  -- D3
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date OR p_amo_solidarity_only IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  -- The 11 values hash as before (a replay of an event made before 0969 / this migration still matches); each newer
  -- choice is appended only when given (D3: the CIMR product tagged, so it never reads as the hours rounding).
  h := encode(sha256(convert_to((jsonb_build_array(p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days,
    p_ir_rounding, p_amo_solidarity_only, p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp,
    p_salary_bank_account_id) || CASE WHEN p_cnss_hours_rounding IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(p_cnss_hours_rounding) END
                              || CASE WHEN p_cimr_product IS NULL THEN '[]'::jsonb
                                      ELSE jsonb_build_array(jsonb_build_object('cimr_product', p_cimr_product)) END)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  -- Not sent: carried from the latest earlier row (a new month); the same month keeps its own (ON CONFLICT below).
  v_cnss_hours := coalesce(p_cnss_hours_rounding,
    (SELECT x.cnss_hours_rounding FROM public.payroll_settings x
      WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1));
  v_cimr_product := coalesce(p_cimr_product,
    (SELECT x.cimr_product FROM public.payroll_settings x
      WHERE x.company_id = c AND x.valid_from < p_valid_from ORDER BY x.valid_from DESC LIMIT 1));
  BEGIN
    INSERT INTO public.payroll_settings AS s (company_id, valid_from, monthly_hours, hours_per_day, absence_divisor_days,
      ir_rounding, amo_solidarity_only, cimr_employee_bp, cimr_employer_bp, work_accident_bp, salary_bank_account_id,
      cnss_hours_rounding, cimr_product, created_by)
    VALUES (c, p_valid_from, p_monthly_hours, p_hours_per_day, p_absence_divisor_days, p_ir_rounding, p_amo_solidarity_only,
      p_cimr_employee_bp, p_cimr_employer_bp, p_work_accident_bp, p_salary_bank_account_id, v_cnss_hours,
      v_cimr_product, app.current_user_id())
    ON CONFLICT (company_id, valid_from) DO UPDATE SET
      monthly_hours = EXCLUDED.monthly_hours, hours_per_day = EXCLUDED.hours_per_day,
      absence_divisor_days = EXCLUDED.absence_divisor_days, ir_rounding = EXCLUDED.ir_rounding,
      amo_solidarity_only = EXCLUDED.amo_solidarity_only, cimr_employee_bp = EXCLUDED.cimr_employee_bp,
      cimr_employer_bp = EXCLUDED.cimr_employer_bp, work_accident_bp = EXCLUDED.work_accident_bp,
      salary_bank_account_id = EXCLUDED.salary_bank_account_id,
      cnss_hours_rounding = coalesce(p_cnss_hours_rounding, s.cnss_hours_rounding),
      cimr_product = coalesce(p_cimr_product, s.cimr_product),
      updated_at = now()
    RETURNING s.id INTO v;
  EXCEPTION
    WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
    WHEN foreign_key_violation THEN RAISE EXCEPTION 'not_found';
  END;
  RETURN app._event_end(p_event, k, h, v);
END $$;

ALTER FUNCTION app.payroll_settings_list() OWNER TO app_owner;
ALTER FUNCTION app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_settings_list(),
  app.payroll_settings_set_once(uuid, date, numeric, numeric, integer, text, boolean, integer, integer, integer, uuid, text, text) TO app_user;

-- Restated from 0969_payroll_rubric_ot_base_settings.sql:205 (D3: + cimr_product; JSON null = 'al_kamil').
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
           'cimr_employer_bp', s.cimr_employer_bp, 'cnss_hours_rounding', s.cnss_hours_rounding,
           'cimr_product', s.cimr_product)
    INTO v
    FROM public.payroll_settings s
   WHERE s.company_id = p_company AND s.valid_from <= p_month
   ORDER BY s.valid_from DESC LIMIT 1;
  RETURN coalesce(v, '{}'::jsonb);
END $$;
ALTER FUNCTION app._payroll_settings_profile(uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_settings_profile(uuid, date) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. The run's ledger lines: the health insurance share is a deduction posted to its own key
-- ---------------------------------------------------------------------------------------------
-- Restated from 0960_payroll_post.sql:144 (D2: + payroll_insurance among the deduction keys).
CREATE OR REPLACE FUNCTION app._payroll_run_ledger_lines(p_run uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_bad text;
  v jsonb;
  v_dr bigint;
  v_cr bigint;
BEGIN
  PERFORM app._payroll_wall();
  SELECT pl.rubric_code || ':' || coalesce(pl.ledger_key, '-') INTO v_bad
    FROM public.payslip_lines pl
    JOIN public.payslips p ON p.company_id = pl.company_id AND p.id = pl.payslip_id
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide' AND pl.kind <> 'info'
     AND (pl.gain_centimes <> 0 OR pl.deduction_centimes <> 0 OR pl.employer_centimes <> 0)
     AND NOT coalesce(CASE pl.kind
           WHEN 'gain' THEN pl.ledger_key IN ('payroll_wages', 'payroll_bonuses', 'payroll_allowances')
           WHEN 'refund' THEN pl.ledger_key IN ('payroll_wages', 'payroll_bonuses', 'payroll_allowances')
           WHEN 'deduction' THEN pl.ledger_key IN ('payroll_cnss', 'payroll_retirement', 'payroll_ir', 'payroll_advances',
                                                   'payroll_insurance')  -- D2
           WHEN 'employer' THEN pl.ledger_key IN ('payroll_social_employer', 'payroll_family_allowances', 'payroll_tfp',
                                                  'payroll_retirement_employer')
         END, false)
   ORDER BY pl.rubric_code LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'rule_missing' USING DETAIL = v_bad;
  END IF;
  WITH s AS (
    SELECT p.id, p.net_to_pay_centimes FROM public.payslips p
     WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
  ), l AS (
    SELECT pl.ledger_key AS key,
           CASE WHEN pl.kind IN ('gain', 'refund') THEN pl.gain_centimes WHEN pl.kind = 'employer' THEN pl.employer_centimes ELSE 0 END AS dr,
           CASE WHEN pl.kind = 'deduction' THEN pl.deduction_centimes ELSE 0 END AS cr
      FROM public.payslip_lines pl JOIN s ON pl.company_id = c AND pl.payslip_id = s.id
     WHERE pl.kind <> 'info'
    UNION ALL
    -- The employer's contributions are owed: CIMR to the retirement fund, the rest to the CNSS (CNSS, AF, AMO, TFP).
    SELECT CASE WHEN pl.ledger_key = 'payroll_retirement_employer' THEN 'payroll_retirement' ELSE 'payroll_cnss' END, 0, pl.employer_centimes
      FROM public.payslip_lines pl JOIN s ON pl.company_id = c AND pl.payslip_id = s.id
     WHERE pl.kind = 'employer'
    UNION ALL
    SELECT 'payroll_net', 0, s.net_to_pay_centimes FROM s
  ), k AS (
    SELECT l.key, sum(l.dr)::bigint - sum(l.cr)::bigint AS net FROM l GROUP BY l.key
    HAVING sum(l.dr) - sum(l.cr) <> 0
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('key', k.key, 'debit', greatest(k.net, 0), 'credit', greatest(-k.net, 0))
                            ORDER BY (k.net < 0), k.key), '[]'::jsonb),
         coalesce(sum(greatest(k.net, 0)), 0), coalesce(sum(greatest(-k.net, 0)), 0)
    INTO v, v_dr, v_cr
    FROM k;
  IF v_dr <> v_cr THEN
    RAISE EXCEPTION 'unbalanced_entry';
  END IF;
  RETURN v;
END $$;
ALTER FUNCTION app._payroll_run_ledger_lines(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_ledger_lines(uuid) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. The engine and the run's inputs
-- ---------------------------------------------------------------------------------------------
-- Restated from 0973_payroll_cumulative_ir.sql:38 (its D1, D6, D7, E5, C7 marks kept; this migration's changes marked
-- D2, D3, D4).
-- Not STRICT on purpose: jsonb_object_agg over no parameter row (a month whose rates are not loaded yet) is
-- NULL, and a NULL payslip must never pass silently.
CREATE OR REPLACE FUNCTION app._payroll_compute(p_inputs jsonb, p_params jsonb) RETURNS jsonb
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_basis text := p_inputs ->> 'pay_basis';
  v_year int;
  v_month int;
  -- calculation choices
  v_line_mode text;
  v_ir_rounding text;
  v_half_days text;
  v_sen_order text;
  v_sen_step text;
  v_cnss_hours_mode text;  -- D1
  v_monthly_hours numeric;
  v_hours_per_day numeric;
  v_divisor numeric;
  v_month_days numeric;
  v_amo_solidarity boolean;
  v_cimr_employee_bp numeric;
  v_cimr_employer_bp numeric;
  -- work
  v_lines jsonb := '[]';
  v_var_lines jsonb := '[]';
  v_warnings jsonb := '[]';
  v_used text[] := ARRAY['payroll.calculation_defaults'];
  v_rate bigint;
  v_amount bigint;
  v_qty numeric;
  v_days_raw numeric;
  v_days_declared bigint;
  v_hourly_num numeric;   -- hourly rate = v_hourly_num / v_hourly_den centimes
  v_hourly_den numeric;
  v_normal_minutes numeric := 0;  -- D1: hourly staff's worked minutes, overtime excluded
  v_cnss_x numeric;               -- D1: normal hours × 26 / 191, before rounding
  v_ot_acc bigint := 0;           -- D6: the month's variables flagged in_overtime_base
  v_ot_num numeric;               -- D6: overtime hourly rate = v_ot_num / v_ot_den centimes
  v_ot_den numeric;
  v_day_value numeric;            -- E5: one day's pay of the person
  v_sen_years int := 0;
  v_sen_bp numeric := 0;
  v_sen_base bigint := 0;
  v_gross bigint := 0;
  v_cnss_gross bigint := 0;
  v_gross_taxable bigint := 0;
  v_cnss_base bigint;
  v_cnss_employee bigint;
  v_amo_employee bigint;
  v_cimr_employee bigint := 0;
  v_cimr_deductible bigint := 0;
  v_fp_rate numeric;
  v_frais_pro bigint;
  v_cnss_deductible bigint;
  v_amo_deductible bigint;
  v_net_taxable bigint;
  v_annual_base numeric;
  v_ir_before_family numeric;
  v_family numeric;
  v_ir_annual numeric;
  v_ir bigint;
  v_net bigint;
  v_advances bigint := 0;
  v_refunds bigint := 0;
  v_net_to_pay bigint;
  v_cnss_employer bigint;
  v_af bigint;
  v_amo_employer bigint;
  v_tfp bigint;
  v_cimr_employer bigint := 0;
  v_employer_total bigint;
  -- C7: the year to date (earlier posted payslips of the year, given by the run) and this month's place in it
  v_ytd jsonb;
  v_ytd_months int := 0;
  v_ytd_gross numeric := 0;
  v_ytd_fp numeric := 0;
  v_ytd_net_taxable numeric := 0;
  v_ytd_family numeric := 0;
  v_ytd_ir numeric := 0;
  v_ytd_days numeric := 0;
  v_leaving boolean;
  v_regularise boolean;
  v_n int;                 -- months of the year with a payslip, this one included
  v_g_cum numeric;         -- taxable gross, year to date
  v_fp_cum numeric;        -- frais professionnels, year to date, exact
  v_s_cum numeric;         -- net taxable, year to date
  v_f_sum numeric;         -- annual family reduction of each month of the year to date, added up
  v_ir_due numeric;        -- IR due on the year to date, exact
  -- D3: the company's CIMR product and the base it gives
  v_cimr_product text;
  v_cimr_base bigint := 0;
  v_cimr_on boolean := false;
  -- D4: exempt allowances (per exempt code, the ceilings are monthly: what earlier lines of the month already used)
  v_exempt_code text;
  v_ceilings jsonb;
  v_exempt_used jsonb := '{}';
  v_ir_exempt bigint;
  v_cnss_exempt bigint;
  v_ir_exempt_total bigint := 0;
  v_cnss_exempt_total bigint := 0;
  -- D2: the employee share of a private health insurance
  v_ins_lines jsonb := '[]';
  v_insurance bigint := 0;
  v_ins_deductible bigint := 0;
  v_dependents numeric;
  v_smig numeric;
  v_bucket text;
  v_bp numeric;
  v_item jsonb;
  v_text text;
  v_sy int; v_sm int; v_sd int;
  b jsonb;
BEGIN
  IF p_params IS NULL OR p_params = 'null'::jsonb OR p_params = '{}'::jsonb THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'params';
  END IF;
  IF p_inputs IS NULL OR jsonb_typeof(p_inputs) <> 'object' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'inputs';
  END IF;
  IF jsonb_typeof(p_params) <> 'object' THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'params';
  END IF;

  -- Period (only used for seniority; the engine has no clock).
  v_year := app._payroll_in(p_inputs -> 'period', 'year', NULL, true)::int;
  v_month := app._payroll_in(p_inputs -> 'period', 'month', NULL, true)::int;
  IF v_month NOT BETWEEN 1 AND 12 OR v_year NOT BETWEEN 2000 AND 2200 THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'period';
  END IF;

  -- Calculation choices.
  v_line_mode := app._payroll_setting(p_params, 'line_rounding') #>> '{}';
  IF v_line_mode IS NULL THEN
    RAISE EXCEPTION 'parameter_missing' USING DETAIL = 'line_rounding';
  END IF;
  v_ir_rounding := app._payroll_setting(p_params, 'ir_rounding') #>> '{}';
  v_half_days := app._payroll_setting(p_params, 'declared_half_days') #>> '{}';
  v_sen_order := coalesce(app._payroll_setting(p_params, 'seniority_order') #>> '{}', 'overtime_then_seniority');
  v_sen_step := coalesce(app._payroll_setting(p_params, 'seniority_step') #>> '{}', 'anniversary_month');
  -- D1: no legal default row can carry it for 2026 (rows cannot overlap): the switch's default is here, echoed in
  -- choices, and the company's payroll_settings.cnss_hours_rounding overrides it.
  v_cnss_hours_mode := coalesce(app._payroll_setting(p_params, 'cnss_hours_rounding') #>> '{}', 'nearest');
  IF v_cnss_hours_mode NOT IN ('nearest', 'up') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'cnss_hours_rounding';
  END IF;
  -- D7: 'down' is refused here (parameter_invalid, line_rounding).
  PERFORM app._payroll_round(0, v_line_mode);
  IF v_ir_rounding IS NULL OR v_ir_rounding NOT IN ('centime', 'art167') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'ir_rounding';
  END IF;
  IF v_half_days IS NULL OR v_half_days NOT IN ('round_up', 'round_down') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'declared_half_days';
  END IF;
  IF v_sen_order NOT IN ('overtime_then_seniority', 'seniority_then_overtime') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'seniority_order';
  END IF;
  IF v_sen_step NOT IN ('anniversary_month', 'month_after') THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'seniority_step';
  END IF;
  IF NOT app._payroll_bool(app._payroll_setting(p_params, 'annualize_month'), NULL, 'parameter_invalid', 'annualize_month') THEN
    -- C7: the tax is always computed on an annualised base (the year to date × 12 / N); nothing else is built.
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'annualize_month';
  END IF;

  -- C7: the year to date. 'ytd' = the sums of this person's earlier posted payslips of the same calendar year at this
  -- company (months before this one, and an earlier payslip of this same month); absent = none (first payslip of
  -- the year). 'months' counts the distinct earlier months only, so it is at most month − 1, and
  -- 'family_annual_sum_centimes' holds one annual reduction per earlier month (this month's is added below, once).
  v_ytd := nullif(p_inputs -> 'ytd', 'null'::jsonb);
  IF v_ytd IS NOT NULL THEN
    IF jsonb_typeof(v_ytd) <> 'object' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(v_ytd) k
                WHERE k NOT IN ('months', 'gross_taxable_centimes', 'frais_pro_centimes', 'net_taxable_centimes',
                                'family_annual_sum_centimes', 'ir_centimes', 'days_declared')) THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd';
    END IF;
    v_ytd_months := app._payroll_in(v_ytd, 'months', NULL, true)::int;
    v_ytd_fp := app._payroll_in(v_ytd, 'frais_pro_centimes', NULL, true);
    v_ytd_family := app._payroll_in(v_ytd, 'family_annual_sum_centimes', NULL, true);
    v_ytd_ir := app._payroll_in(v_ytd, 'ir_centimes', NULL, true);
    v_ytd_days := app._payroll_in(v_ytd, 'days_declared', NULL, true);
    -- Taxable gross and net taxable can be below zero (a correction line); whole centimes all the same.
    FOREACH v_bucket IN ARRAY ARRAY['gross_taxable_centimes', 'net_taxable_centimes'] LOOP
      IF jsonb_typeof(v_ytd -> v_bucket) IS DISTINCT FROM 'number'
         OR (v_ytd ->> v_bucket)::numeric <> trunc((v_ytd ->> v_bucket)::numeric) THEN
        RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd.' || v_bucket;
      END IF;
    END LOOP;
    v_ytd_gross := (v_ytd ->> 'gross_taxable_centimes')::numeric;
    v_ytd_net_taxable := (v_ytd ->> 'net_taxable_centimes')::numeric;
    IF v_ytd_months > v_month - 1 THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'ytd.months';
    END IF;
  END IF;
  v_n := v_ytd_months + 1;
  v_leaving := app._payroll_bool(p_inputs -> 'leaving', false, 'payroll_input_invalid', 'leaving');
  v_regularise := v_month = 12 OR v_leaving;
  v_hours_per_day := app._payroll_setting_num(p_params, 'hours_per_day');
  v_divisor := app._payroll_setting_num(p_params, 'absence_divisor_days');
  IF app._payroll_setting(p_params, 'monthly_hours') IS NOT NULL THEN
    v_monthly_hours := app._payroll_setting_num(p_params, 'monthly_hours');
  ELSE
    v_monthly_hours := app._payroll_param_num(p_params, 'payroll.monthly_hours', 'hours');
    v_used := v_used || 'payroll.monthly_hours'::text;
    IF v_monthly_hours = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.monthly_hours.hours';
    END IF;
  END IF;
  v_amo_solidarity := app._payroll_bool(p_params -> 'settings' -> 'amo_solidarity_only', false, 'parameter_invalid', 'amo_solidarity_only');
  -- CIMR rates come from the company's adhesion contract (settings); JSON null = no CIMR.
  FOREACH v_bucket IN ARRAY ARRAY['cimr_employee_bp', 'cimr_employer_bp'] LOOP
    v_item := nullif(p_params -> 'settings' -> v_bucket, 'null'::jsonb);
    IF v_item IS NOT NULL AND (jsonb_typeof(v_item) <> 'number' OR (v_item #>> '{}')::numeric NOT BETWEEN 0 AND 10000) THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = v_bucket;
    END IF;
  END LOOP;
  v_cimr_employee_bp := (p_params -> 'settings' ->> 'cimr_employee_bp')::numeric;
  v_cimr_employer_bp := (p_params -> 'settings' ->> 'cimr_employer_bp')::numeric;
  -- D3: the CIMR product of the adhesion contract; not set = Al Kamil (the base used before 0974).
  v_cimr_product := coalesce(app._payroll_setting(p_params, 'cimr_product') #>> '{}', 'al_kamil');
  IF v_cimr_product NOT IN ('al_kamil', 'al_mounassib')
     OR coalesce(jsonb_typeof(app._payroll_setting(p_params, 'cimr_product')), 'string') <> 'string' THEN
    RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'cimr_product';
  END IF;
  v_month_days := app._payroll_param_num(p_params, 'payroll.declared_days_warning', 'monthly_days');
  v_smig := app._payroll_param_num(p_params, 'payroll.smig', 'hourly_centimes');
  v_used := v_used || ARRAY['payroll.declared_days_warning', 'payroll.smig'];

  -- Seniority (Code du travail art. 350): completed years at the end of the pay month.
  v_text := p_inputs ->> 'seniority_start';
  IF v_text IS NOT NULL THEN
    IF v_text !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'seniority_start';
    END IF;
    v_sy := split_part(v_text, '-', 1)::int;
    v_sm := split_part(v_text, '-', 2)::int;
    v_sd := split_part(v_text, '-', 3)::int;
    BEGIN
      PERFORM make_date(v_sy, v_sm, v_sd);  -- refuses 2023-02-31, 2023-13-01, year 0
    EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'seniority_start';
    END;
    v_sen_years := v_year - v_sy - CASE
      WHEN v_sen_step = 'anniversary_month' AND v_month < v_sm THEN 1
      WHEN v_sen_step = 'month_after' AND v_month <= v_sm THEN 1
      ELSE 0 END;
    v_sen_years := greatest(v_sen_years, 0);
    v_used := v_used || 'payroll.seniority'::text;
    b := app._payroll_param(p_params, 'payroll.seniority', 'bands');
    IF jsonb_typeof(b) <> 'array' THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.seniority.bands';
    END IF;
    SELECT coalesce(max((e ->> 'rate_bp')::numeric), 0) INTO v_sen_bp
      FROM jsonb_array_elements(b) AS e WHERE (e ->> 'years')::numeric <= v_sen_years;
  END IF;

  -- Base pay.
  IF v_basis = 'mois' THEN
    v_rate := app._payroll_in(p_inputs, 'base_monthly_centimes', NULL, true);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('base', 'gain', NULL, NULL, NULL, NULL, v_rate, 0, 0));
    v_gross := v_rate;
    v_sen_base := v_rate;
    v_qty := app._payroll_in(p_inputs, 'absence_days', 0, false);
    IF v_qty > 0 THEN
      v_amount := app._payroll_round(v_rate * v_qty / v_divisor, v_line_mode);
      IF v_amount > v_rate THEN
        v_amount := v_rate;
        v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'absence_exceeds_month', 'blocking', false));
      END IF;
      v_lines := v_lines || jsonb_build_array(app._payroll_line('absence', 'gain', v_qty, 'day', v_rate, NULL, -v_amount, 0, 0));
      v_gross := v_gross - v_amount;
      v_sen_base := v_sen_base - v_amount;
    END IF;
    v_hourly_num := v_rate;
    v_hourly_den := v_monthly_hours;
    v_days_raw := greatest(v_month_days - v_qty, 0);
    IF v_rate < v_smig * v_monthly_hours THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'jour' THEN
    v_rate := app._payroll_in(p_inputs, 'day_rate_centimes', NULL, true);
    v_qty := app._payroll_in(p_inputs, 'full_days', 0, true) + app._payroll_in(p_inputs, 'half_days', 0, true) / 2;
    v_amount := app._payroll_round(v_rate * v_qty, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('days', 'gain', v_qty, 'day', v_rate, NULL, v_amount, 0, 0));
    v_gross := v_amount;
    v_sen_base := v_amount;
    v_hourly_num := v_rate;
    v_hourly_den := v_hours_per_day;
    v_days_raw := v_qty;
    IF v_rate < v_smig * v_hours_per_day THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'heure' THEN
    v_rate := app._payroll_in(p_inputs, 'hourly_rate_centimes', NULL, true);
    v_qty := app._payroll_in(p_inputs, 'worked_minutes', 0, true);
    v_amount := app._payroll_round(v_rate * v_qty / 60, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('hours', 'gain', round(v_qty / 60, 2), 'hour', v_rate, NULL, v_amount, 0, 0));
    v_gross := v_amount;
    v_sen_base := v_amount;
    v_hourly_num := v_rate;
    v_hourly_den := 1;
    -- D1: declared days come from the normal hours at the end (191 h = 26 days), never hours ÷ hours_per_day;
    -- v_days_raw keeps only the paid days typed below.
    v_normal_minutes := v_qty;
    v_days_raw := 0;
    IF v_rate < v_smig THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'below_smig', 'blocking', false));
    END IF;
  ELSIF v_basis = 'tache' THEN
    RAISE EXCEPTION 'payroll_basis_unsupported';
  ELSE
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'pay_basis';
  END IF;

  -- Paid days typed by RH (congé payé, jour férié payé). Monthly staff: already inside the salary.
  FOREACH v_bucket IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days'] LOOP
    v_qty := app._payroll_in(p_inputs, v_bucket, 0, false);
    IF v_qty > 0 AND v_basis <> 'mois' THEN
      v_amount := app._payroll_round(v_qty * v_hourly_num * CASE WHEN v_basis = 'heure' THEN v_hours_per_day ELSE 1 END,
                                     v_line_mode);
      v_lines := v_lines || jsonb_build_array(app._payroll_line(
        CASE v_bucket WHEN 'paid_leave_days' THEN 'conge_paye' ELSE 'jour_ferie_paye' END,
        'gain', v_qty, 'day', NULL, NULL, v_amount, 0, 0));
      v_gross := v_gross + v_amount;
      v_sen_base := v_sen_base + v_amount;
      v_days_raw := v_days_raw + v_qty;
    END IF;
  END LOOP;

  -- E5: a jour férié WORKED (art. 224/226). The day itself is already in the time worked (days, hours, or the
  -- monthly salary); this adds its majoration (+100 %) as money only: never a declared CNSS day.
  v_qty := app._payroll_in(p_inputs, 'worked_holiday_days', 0, false);
  IF v_qty > 0 THEN
    v_bp := app._payroll_param_num(p_params, 'payroll.public_holidays', 'worked_majoration_bp');
    v_used := v_used || 'payroll.public_holidays'::text;
    -- One day's pay, exact: monthly = base ÷ absence divisor, day worker = day rate, hourly = hours per day × rate.
    v_day_value := CASE v_basis WHEN 'mois' THEN v_rate / v_divisor WHEN 'jour' THEN v_rate::numeric
                                ELSE v_rate * v_hours_per_day END;
    v_amount := app._payroll_round(v_qty * v_day_value * v_bp / 10000, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('jour_ferie_travaille', 'gain', v_qty, 'day',
      app._payroll_round(v_day_value, v_line_mode), v_bp, v_amount, 0, 0));
    v_gross := v_gross + v_amount;
    v_sen_base := v_sen_base + v_amount;
  END IF;

  -- D6 (art. 202): overtime is paid on the salary AND its accessories. The month's variables whose rubric is flagged
  -- in_overtime_base (fixed salary accessories; never family allowances, tips, expense refunds, nor seniority, which
  -- comes after overtime) raise the hourly rate by their amount ÷ monthly hours. Shape errors are raised by the
  -- variables loop below. Never below zero: a negative flagged line (a correction) cannot lower the rate under the
  -- base (art. 203 punishes paying overtime on less than the salary).
  IF jsonb_typeof(p_inputs -> 'variables') = 'array' THEN
    SELECT greatest(coalesce(sum((e ->> 'amount_centimes')::numeric), 0), 0)::bigint INTO v_ot_acc
      FROM jsonb_array_elements(p_inputs -> 'variables') AS e
     WHERE jsonb_typeof(e) = 'object' AND e -> 'in_overtime_base' = 'true'::jsonb
       AND jsonb_typeof(e -> 'amount_centimes') = 'number';
  END IF;
  IF v_ot_acc = 0 THEN
    v_ot_num := v_hourly_num;
    v_ot_den := v_hourly_den;
  ELSE
    v_ot_num := v_hourly_num * v_monthly_hours + v_ot_acc * v_hourly_den;
    v_ot_den := v_hourly_den * v_monthly_hours;
  END IF;

  -- Overtime (art. 201-202) on the hourly rate of salary + flagged accessories; buckets named after payroll.overtime keys.
  IF p_inputs -> 'overtime_minutes' IS NOT NULL AND jsonb_typeof(p_inputs -> 'overtime_minutes') <> 'object' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'overtime_minutes';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(coalesce(p_inputs -> 'overtime_minutes', '{}')) k
             WHERE k NOT IN ('day', 'night', 'rest_day', 'rest_night')) THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'overtime_minutes';
  END IF;
  FOREACH v_bucket IN ARRAY ARRAY['day', 'night', 'rest_day', 'rest_night'] LOOP
    v_qty := app._payroll_in(coalesce(p_inputs -> 'overtime_minutes', '{}'), v_bucket, 0, true);
    IF v_qty > 0 THEN
      v_bp := app._payroll_param_num(p_params, 'payroll.overtime', v_bucket || '_bp');
      v_used := v_used || 'payroll.overtime'::text;
      v_amount := app._payroll_round(
        v_qty * v_ot_num * (10000 + v_bp)
          * CASE WHEN v_sen_order = 'seniority_then_overtime' THEN 10000 + v_sen_bp ELSE 10000 END
          / (60 * v_ot_den * 10000 * 10000),
        v_line_mode);
      v_lines := v_lines || jsonb_build_array(app._payroll_line(
        'hs_' || v_bucket, 'gain', round(v_qty / 60, 2), 'hour',
        app._payroll_round(v_ot_num / v_ot_den, v_line_mode), v_bp, v_amount, 0, 0));
      v_gross := v_gross + v_amount;
      IF v_sen_order = 'overtime_then_seniority' THEN
        v_sen_base := v_sen_base + v_amount;
      END IF;
    END IF;
  END LOOP;

  -- Variable gains typed by RH. Their taxability is data (pay_rubrics flags), passed with each line.
  IF p_inputs -> 'variables' IS NOT NULL AND jsonb_typeof(p_inputs -> 'variables') <> 'array' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
  END IF;
  FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> 'variables', '[]')) AS e LOOP
    IF coalesce(btrim(v_item ->> 'rubric'), '') = ''
       OR jsonb_typeof(v_item -> 'amount_centimes') IS DISTINCT FROM 'number'
       OR (v_item ->> 'amount_centimes')::numeric <> trunc((v_item ->> 'amount_centimes')::numeric)
       OR jsonb_typeof(v_item -> 'in_cnss_base') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_item -> 'in_ir_base') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_item -> 'in_seniority_base') IS DISTINCT FROM 'boolean'
       -- D6: optional (absent = not in the overtime base), a JSON boolean when given.
       OR coalesce(jsonb_typeof(v_item -> 'in_overtime_base'), 'boolean') <> 'boolean'
       -- D4: optional exempt code (an exempt allowance): a code, outside every base, never below zero.
       OR coalesce(jsonb_typeof(v_item -> 'exempt_code'), 'string') <> 'string'
       OR (v_item ? 'exempt_code' AND (coalesce(v_item ->> 'exempt_code', '') !~ '^[a-z][a-z0-9_]{1,39}$'
             OR (v_item ->> 'in_cnss_base')::boolean OR (v_item ->> 'in_ir_base')::boolean
             OR (v_item ->> 'in_seniority_base')::boolean OR v_item -> 'in_overtime_base' = 'true'::jsonb
             OR (v_item ->> 'amount_centimes')::numeric < 0)) THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'variables';
    END IF;
    v_amount := (v_item ->> 'amount_centimes')::bigint;
    v_exempt_code := v_item ->> 'exempt_code';
    IF v_exempt_code IS NULL THEN
      v_var_lines := v_var_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'gain', NULL, NULL, NULL, NULL, v_amount, 0, 0));
    ELSE
      -- D4: a flat exempt allowance. In the gross; exempt up to its monthly IR and CNSS ceilings (per exempt code, all
      -- lines of the month together); the part above a ceiling goes back into that base. No ceiling row = no payslip
      -- (parameter_missing), never an exemption guessed.
      v_used := v_used || 'payroll.exempt_allowances'::text;
      v_ceilings := app._payroll_param(p_params, 'payroll.exempt_allowances', v_exempt_code);
      IF jsonb_typeof(v_ceilings) <> 'object' THEN
        RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.exempt_allowances.' || v_exempt_code;
      END IF;
      v_ceilings := jsonb_build_object('payroll.exempt_allowances.' || v_exempt_code, v_ceilings);
      v_ir_exempt := least(v_amount, greatest(app._payroll_param_num(v_ceilings, 'payroll.exempt_allowances.' || v_exempt_code,
        'ir_monthly_ceiling_centimes') - coalesce((v_exempt_used -> v_exempt_code ->> 'ir')::bigint, 0), 0));
      v_cnss_exempt := least(v_amount, greatest(app._payroll_param_num(v_ceilings, 'payroll.exempt_allowances.' || v_exempt_code,
        'cnss_monthly_ceiling_centimes') - coalesce((v_exempt_used -> v_exempt_code ->> 'cnss')::bigint, 0), 0));
      v_exempt_used := v_exempt_used || jsonb_build_object(v_exempt_code, jsonb_build_object(
        'ir', coalesce((v_exempt_used -> v_exempt_code ->> 'ir')::bigint, 0) + v_ir_exempt,
        'cnss', coalesce((v_exempt_used -> v_exempt_code ->> 'cnss')::bigint, 0) + v_cnss_exempt));
      v_var_lines := v_var_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'gain', NULL, NULL, NULL, NULL, v_amount, 0, 0)
        || jsonb_build_object('exempt_code', v_exempt_code, 'ir_exempt_centimes', v_ir_exempt, 'cnss_exempt_centimes', v_cnss_exempt));
      v_ir_exempt_total := v_ir_exempt_total + v_ir_exempt;
      v_cnss_exempt_total := v_cnss_exempt_total + v_cnss_exempt;
      -- Its flags say "outside both bases" (taken out below); the excess over each ceiling comes back in.
      v_cnss_gross := v_cnss_gross + (v_amount - v_cnss_exempt);
      v_gross_taxable := v_gross_taxable + (v_amount - v_ir_exempt);
    END IF;
    v_gross := v_gross + v_amount;
    IF (v_item ->> 'in_seniority_base')::boolean THEN
      v_sen_base := v_sen_base + v_amount;
    END IF;
    IF NOT (v_item ->> 'in_cnss_base')::boolean THEN
      v_cnss_gross := v_cnss_gross - v_amount;  -- every system gain is in the base; take this one out
    END IF;
    IF NOT (v_item ->> 'in_ir_base')::boolean THEN
      v_gross_taxable := v_gross_taxable - v_amount;
    END IF;
  END LOOP;

  -- Prime d'ancienneté (art. 350, 353).
  IF v_sen_bp > 0 THEN
    v_amount := app._payroll_round(v_sen_base * v_sen_bp / 10000, v_line_mode);
    v_lines := v_lines || jsonb_build_array(app._payroll_line('anciennete', 'gain', v_sen_years, 'year', v_sen_base, v_sen_bp, v_amount, 0, 0));
    v_gross := v_gross + v_amount;
  END IF;
  v_lines := v_lines || v_var_lines;

  -- Every system gain line is in both the CNSS and the IR base; variables corrected above.
  v_cnss_gross := v_cnss_gross + v_gross;
  v_gross_taxable := v_gross_taxable + v_gross;

  -- Employee contributions.
  v_used := v_used || ARRAY['payroll.cnss_capped', 'payroll.amo', 'payroll.family_allowances', 'payroll.tfp',
                            'payroll.professional_expenses', 'payroll.deductible_contributions', 'payroll.ir_brackets',
                            'payroll.family_reduction'];
  v_cnss_base := least(greatest(v_cnss_gross, 0),
                       app._payroll_param_num(p_params, 'payroll.cnss_capped', 'monthly_ceiling_centimes')::bigint);
  v_cnss_employee := app._payroll_round(
    v_cnss_base * app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employee_bp') / 10000, v_line_mode);
  IF v_amo_solidarity THEN
    -- Company with group cover from before 2006: only the employer's solidarity part goes to CNSS.
    v_amo_employee := 0;
  ELSE
    v_amo_employee := app._payroll_round(
      greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.amo', 'employee_bp') / 10000, v_line_mode);
  END IF;
  IF app._payroll_bool(p_inputs -> 'cimr_member', false, 'payroll_input_invalid', 'cimr_member') THEN
    IF v_cimr_employee_bp IS NULL OR v_cimr_employer_bp IS NULL THEN
      v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'cimr_rate_missing', 'blocking', true));
    ELSE
      -- D3: Al Kamil on the taxable gross; Al Mounassib on the part of it above the CNSS ceiling (the "plafond du
      -- régime de base de la CNSS", the payroll.cnss_capped row: 6 000 DH in 2026).
      v_cimr_on := true;
      v_cimr_base := CASE v_cimr_product
        WHEN 'al_kamil' THEN greatest(v_gross_taxable, 0)
        ELSE greatest(v_gross_taxable - app._payroll_param_num(p_params, 'payroll.cnss_capped', 'monthly_ceiling_centimes')::bigint, 0) END;
      v_cimr_employee := app._payroll_round(v_cimr_base * v_cimr_employee_bp / 10000, v_line_mode);
      v_cimr_employer := app._payroll_round(v_cimr_base * v_cimr_employer_bp / 10000, v_line_mode);
    END IF;
  END IF;

  -- D2: the employee share of a private health insurance (typed by RH; withheld from the net).
  IF p_inputs -> 'insurance' IS NOT NULL AND jsonb_typeof(p_inputs -> 'insurance') <> 'array' THEN
    RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'insurance';
  END IF;
  FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> 'insurance', '[]')) AS e LOOP
    IF jsonb_typeof(v_item) IS DISTINCT FROM 'object' OR coalesce(btrim(v_item ->> 'rubric'), '') = '' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'insurance';
    END IF;
    v_amount := app._payroll_in(v_item, 'amount_centimes', NULL, true);
    v_ins_lines := v_ins_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'deduction', NULL, NULL, NULL, NULL, 0, v_amount, 0));
    v_insurance := v_insurance + v_amount;
  END LOOP;

  -- Frais professionnels (CGI art. 59-I-A). C7: on the year to date. Rate by the annualised taxable gross of the year
  -- to date (G_cum × 12 / N against the annual threshold, compared as G_cum × 12 <= threshold × N), cap = annual cap ×
  -- N / 12; FP_cum = min(G_cum × 12 × rate, cap × N) / 12, floor 0, rounded once; this month's = FP_cum − the earlier
  -- payslips' (below zero when the rate of the year to date falls from 35 % to 25 %: the year is put right). With
  -- N = 1 this is the 0968 formula exactly.
  v_g_cum := v_ytd_gross + v_gross_taxable;
  v_fp_rate := CASE
    WHEN v_g_cum * 12 <= app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_threshold_centimes') * v_n
      THEN app._payroll_param_num(p_params, 'payroll.professional_expenses', 'lower_income_bp')
    ELSE app._payroll_param_num(p_params, 'payroll.professional_expenses', 'higher_income_bp') END;
  v_fp_cum := greatest(least(v_g_cum * 12 * v_fp_rate / 10000,
          app._payroll_param_num(p_params, 'payroll.professional_expenses', 'annual_cap_centimes') * v_n), 0) / 12;
  v_frais_pro := app._payroll_round(v_fp_cum, v_line_mode) - v_ytd_fp;

  -- Net taxable salary (CGI art. 59-II, 59-III; CIMR capped at a share of the net taxable salary).
  v_cnss_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_cnss'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_cnss')
                            THEN v_cnss_employee ELSE 0 END;
  v_amo_deductible := CASE WHEN app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_amo'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_amo')
                           THEN v_amo_employee ELSE 0 END;
  -- D2: the health insurance share is deductible under the AMO / prévoyance rule (CGI art. 59-III).
  v_ins_deductible := CASE WHEN v_insurance > 0 AND app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'employee_amo'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.employee_amo')
                           THEN v_insurance ELSE 0 END;
  -- D3: the CIMR deduction is capped at 50 % of the net taxable salary before it (CGI art. 59-II-A).
  IF v_cimr_employee > 0
     AND app._payroll_bool(app._payroll_param(p_params, 'payroll.deductible_contributions', 'qualifying_retirement'), NULL,
           'parameter_invalid', 'payroll.deductible_contributions.qualifying_retirement') THEN
    v_used := v_used || 'payroll.cimr_deduction'::text;
    v_cimr_deductible := least(v_cimr_employee, greatest(app._payroll_round(
      (v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_ins_deductible - v_frais_pro)
        * app._payroll_param_num(p_params, 'payroll.cimr_deduction', 'net_taxable_salary_cap_bp') / 10000, v_line_mode), 0));
  END IF;
  IF v_gross_taxable < 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'negative_taxable_base', 'blocking', false));
  END IF;
  v_net_taxable := v_gross_taxable - v_cnss_deductible - v_amo_deductible - v_ins_deductible - v_cimr_deductible - v_frais_pro;

  -- IR (CGI art. 73-I, 74). C7: cumulative month to date. S_cum = the year's net taxable to date, annualised over the
  -- N months (A = S_cum × 12 / N), barème, the family reductions of the year to date, floor 0; the tax due on the year
  -- to date is that × N / 12, and this month withholds what is due minus what was withheld.
  v_s_cum := v_ytd_net_taxable + v_net_taxable;
  v_annual_base := CASE WHEN v_n = 1 THEN v_s_cum * 12 ELSE trim_scale(v_s_cum * 12 / v_n) END;
  IF v_ir_rounding = 'art167' THEN
    v_used := v_used || 'payroll.ir_payment_rounding'::text;
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'base_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.base_round_up_centimes';
    END IF;
    v_annual_base := ceil(v_annual_base / v_bp) * v_bp;
  END IF;
  v_ir_before_family := app._payroll_ir_bareme(v_annual_base, app._payroll_param(p_params, 'payroll.ir_brackets', 'bands'));
  v_dependents := app._payroll_in(p_inputs, 'dependents', 0, true);
  v_family := least(
    least(v_dependents, app._payroll_param_num(p_params, 'payroll.family_reduction', 'maximum_people'))
      * app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_per_person_centimes'),
    app._payroll_param_num(p_params, 'payroll.family_reduction', 'annual_cap_centimes'));
  -- C7: F_sum = this month's annual reduction + the earlier payslips' (a change of dependents counts from its month).
  -- IR_due (year to date) = max(barème(A) × N − F_sum, 0) / 12; its annual equivalent (ir_annual) = the same ÷ N.
  -- With N = 1: max(barème − family, 0), ÷ 12, as in 0968.
  v_f_sum := v_ytd_family + v_family;
  v_ir_annual := greatest(v_ir_before_family * v_n - v_f_sum, 0);
  v_ir_due := v_ir_annual / 12;
  v_ir_annual := CASE WHEN v_n = 1 THEN v_ir_annual ELSE trim_scale(v_ir_annual / v_n) END;
  IF v_ir_rounding = 'art167' THEN
    v_bp := app._payroll_param_num(p_params, 'payroll.ir_payment_rounding', 'remittance_round_up_centimes');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.ir_payment_rounding.remittance_round_up_centimes';
    END IF;
    -- Art. 167 (upper dirham) on what this payslip withholds.
    v_ir := (ceil((v_ir_due - v_ytd_ir) / v_bp) * v_bp)::bigint;
  ELSE
    -- Decision C6: the payslip is to the centime (half away from zero) on the year to date.
    v_ir := round(v_ir_due)::bigint - v_ytd_ir::bigint;
  END IF;
  -- C7: more already withheld than due (the pay went down): an ordinary month withholds 0 and carries the difference;
  -- December and the leaving month pay it back (a negative IR line: the regularisation).
  IF v_ir < 0 AND NOT v_regularise THEN
    v_ir := 0;
  END IF;

  v_lines := v_lines || jsonb_build_array(
    app._payroll_line('cnss', 'deduction', NULL, NULL, v_cnss_base,
      app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employee_bp'), 0, v_cnss_employee, 0));
  IF NOT v_amo_solidarity THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('amo', 'deduction', NULL, NULL, greatest(v_cnss_gross, 0),
      app._payroll_param_num(p_params, 'payroll.amo', 'employee_bp'), 0, v_amo_employee, 0));
  END IF;
  v_lines := v_lines || v_ins_lines;  -- D2
  IF v_cimr_employee > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr', 'deduction', NULL, NULL, v_cimr_base,  -- D3: its base
      v_cimr_employee_bp, 0, v_cimr_employee, 0));
  END IF;
  v_lines := v_lines || jsonb_build_array(app._payroll_line('ir', 'deduction', NULL, NULL, v_net_taxable, NULL, 0, v_ir, 0));
  v_net := v_gross - v_cnss_employee - v_amo_employee - v_insurance - v_cimr_employee - v_ir;

  -- Advances taken back and non-taxable refunds (outside the gross).
  FOREACH v_bucket IN ARRAY ARRAY['advances', 'refunds'] LOOP
    IF p_inputs -> v_bucket IS NOT NULL AND jsonb_typeof(p_inputs -> v_bucket) <> 'array' THEN
      RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = v_bucket;
    END IF;
    FOR v_item IN SELECT e FROM jsonb_array_elements(coalesce(p_inputs -> v_bucket, '[]')) AS e LOOP
      v_amount := app._payroll_in(v_item, 'amount_centimes', NULL, true);
      IF v_bucket = 'advances' THEN
        v_lines := v_lines || jsonb_build_array(app._payroll_line('avance', 'deduction', NULL, NULL, NULL, NULL, 0, v_amount, 0)
                                                 || jsonb_build_object('ref', v_item -> 'ref'));
        v_advances := v_advances + v_amount;
      ELSE
        IF coalesce(btrim(v_item ->> 'rubric'), '') = '' THEN
          RAISE EXCEPTION 'payroll_input_invalid' USING DETAIL = 'refunds';
        END IF;
        v_lines := v_lines || jsonb_build_array(app._payroll_line(v_item ->> 'rubric', 'refund', NULL, NULL, NULL, NULL, v_amount, 0, 0));
        v_refunds := v_refunds + v_amount;
      END IF;
    END LOOP;
  END LOOP;
  v_net_to_pay := v_net - v_advances + v_refunds;
  IF v_net_to_pay < 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'negative_net_to_pay', 'blocking', true));
  END IF;

  -- Employer contributions.
  v_cnss_employer := app._payroll_round(
    v_cnss_base * app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employer_bp') / 10000, v_line_mode);
  v_af := app._payroll_round(
    greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.family_allowances', 'employer_bp') / 10000, v_line_mode);
  v_bp := CASE WHEN v_amo_solidarity THEN app._payroll_param_num(p_params, 'payroll.amo', 'solidarity_bp')
               ELSE app._payroll_param_num(p_params, 'payroll.amo', 'employer_bp') END;
  v_amo_employer := app._payroll_round(greatest(v_cnss_gross, 0) * v_bp / 10000, v_line_mode);
  v_lines := v_lines || jsonb_build_array(
    app._payroll_line('cnss_employer', 'employer', NULL, NULL, v_cnss_base,
      app._payroll_param_num(p_params, 'payroll.cnss_capped', 'employer_bp'), 0, 0, v_cnss_employer),
    app._payroll_line('allocations_familiales', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
      app._payroll_param_num(p_params, 'payroll.family_allowances', 'employer_bp'), 0, 0, v_af),
    app._payroll_line('amo_employer', 'employer', NULL, NULL, greatest(v_cnss_gross, 0), v_bp, 0, 0, v_amo_employer));
  v_tfp := app._payroll_round(
    greatest(v_cnss_gross, 0) * app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp') / 10000, v_line_mode);
  v_lines := v_lines || jsonb_build_array(app._payroll_line('tfp', 'employer', NULL, NULL, greatest(v_cnss_gross, 0),
    app._payroll_param_num(p_params, 'payroll.tfp', 'employer_bp'), 0, 0, v_tfp));
  IF v_cimr_employer > 0 THEN
    v_lines := v_lines || jsonb_build_array(app._payroll_line('cimr_employer', 'employer', NULL, NULL, v_cimr_base,  -- D3
      v_cimr_employer_bp, 0, 0, v_cimr_employer));
  END IF;
  v_employer_total := v_cnss_employer + v_af + v_amo_employer + v_tfp + v_cimr_employer;

  -- CNSS declared days: given by the caller, or derived; fractions of days per declared_half_days.
  IF p_inputs -> 'days_declared' IS NOT NULL AND p_inputs -> 'days_declared' <> 'null'::jsonb THEN
    v_days_declared := app._payroll_in(p_inputs, 'days_declared', NULL, true);
  ELSIF v_half_days = 'round_up' THEN
    v_days_declared := ceil(v_days_raw);
  ELSE
    v_days_declared := floor(v_days_raw);
  END IF;
  -- D1/E4: hourly non-agricultural staff, 191 h = 26 days (art. 238): min(26, round(normal hours × 26 / 191)), plus
  -- the paid days typed (above), capped at 26. Overtime minutes are not in the normal hours, so never count.
  IF v_basis = 'heure' AND (p_inputs -> 'days_declared' IS NULL OR p_inputs -> 'days_declared' = 'null'::jsonb) THEN
    v_used := v_used || 'payroll.cnss_hourly_days'::text;
    v_bp := app._payroll_param_num(p_params, 'payroll.cnss_hourly_days', 'monthly_hours');
    IF v_bp = 0 THEN
      RAISE EXCEPTION 'parameter_invalid' USING DETAIL = 'payroll.cnss_hourly_days.monthly_hours';
    END IF;
    v_qty := app._payroll_param_num(p_params, 'payroll.cnss_hourly_days', 'monthly_days');
    v_cnss_x := v_normal_minutes * v_qty / (60 * v_bp);
    v_days_declared := least(v_qty,
      CASE v_cnss_hours_mode WHEN 'up' THEN ceil(v_cnss_x) ELSE round(v_cnss_x) END + v_days_declared)::bigint;
  END IF;
  IF v_days_declared > v_month_days THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'declared_days_over', 'blocking', false));
  END IF;

  -- Every *_centimes value is a whole number EXCEPT ir_annual_base_centimes, ir_annual_before_family_centimes and
  -- ir_annual_centimes: annual amounts before the ÷ 12, kept exact (e.g. 135 203,6 centimes). C6 must store them as
  -- numeric or not at all, never as integers; only ir_centimes is the rounded amount withheld. C7 adds one more exact
  -- amount, ytd_ir_due_centimes (the tax due on the year to date, before rounding).
  RETURN jsonb_build_object(
    'lines', (SELECT coalesce(jsonb_agg(l || jsonb_build_object('position', n) ORDER BY n), '[]')
                FROM jsonb_array_elements(v_lines) WITH ORDINALITY AS x(l, n)),
    'totals', jsonb_build_object(
      'gross_centimes', v_gross,
      'cnss_gross_centimes', v_cnss_gross,
      'cnss_base_centimes', v_cnss_base,
      'gross_taxable_centimes', v_gross_taxable,
      'cnss_employee_centimes', v_cnss_employee,
      'amo_employee_centimes', v_amo_employee,
      'cimr_employee_centimes', v_cimr_employee,
      'cimr_deductible_centimes', v_cimr_deductible,
      'frais_pro_rate_bp', v_fp_rate,
      'frais_pro_centimes', v_frais_pro,
      'net_taxable_centimes', v_net_taxable,
      'ir_annual_base_centimes', v_annual_base,
      'ir_annual_before_family_centimes', v_ir_before_family,
      'family_reduction_annual_centimes', v_family,
      'ir_annual_centimes', v_ir_annual,
      'ir_centimes', v_ir,
      'net_centimes', v_net,
      'advances_centimes', v_advances,
      'refunds_centimes', v_refunds,
      -- D2 / D4: the health insurance share (withheld, and its deductible part); the exempt parts of the allowances.
      'insurance_employee_centimes', v_insurance,
      'insurance_deductible_centimes', v_ins_deductible,
      'ir_exempt_centimes', v_ir_exempt_total,
      'cnss_exempt_centimes', v_cnss_exempt_total,
      'net_to_pay_centimes', v_net_to_pay,
      'cnss_employer_centimes', v_cnss_employer,
      'family_allowances_centimes', v_af,
      'amo_employer_centimes', v_amo_employer,
      'tfp_centimes', v_tfp,
      'cimr_employer_centimes', v_cimr_employer,
      'employer_total_centimes', v_employer_total,
      'days_declared', v_days_declared,
      'seniority_years', v_sen_years,
      'seniority_rate_bp', v_sen_bp,
      -- C7: the year to date, this payslip included (whole numbers except ytd_ir_due_centimes, the exact tax due).
      'ytd_months', v_n,
      'ytd_gross_taxable_centimes', v_g_cum,
      'ytd_frais_pro_centimes', v_ytd_fp + v_frais_pro,
      'ytd_net_taxable_centimes', v_s_cum,
      'ytd_family_annual_sum_centimes', v_f_sum,
      'ytd_ir_due_centimes', v_ir_due,
      'ytd_ir_centimes', v_ytd_ir + v_ir,
      'ytd_days_declared', v_ytd_days + v_days_declared,
      -- 1 = December or the leaving month: a negative IR (paid back) is allowed; 0 = an ordinary month.
      'ir_regularisation', CASE WHEN v_regularise THEN 1 ELSE 0 END),
    'warnings', v_warnings,
    'params_used', (SELECT to_jsonb(array_agg(DISTINCT u ORDER BY u)) FROM unnest(v_used) AS u),
    'choices', jsonb_build_object(
      'ir_rounding', v_ir_rounding, 'line_rounding', v_line_mode, 'declared_half_days', v_half_days,
      'seniority_order', v_sen_order, 'seniority_step', v_sen_step, 'monthly_hours', v_monthly_hours,
      'hours_per_day', v_hours_per_day, 'absence_divisor_days', v_divisor, 'amo_solidarity_only', v_amo_solidarity,
      'cnss_hours_rounding', v_cnss_hours_mode)
      -- D3: the CIMR product, when the person is a member under a contract with rates.
      || CASE WHEN v_cimr_on THEN jsonb_build_object('cimr_product', v_cimr_product) ELSE '{}'::jsonb END);
END $$;

-- Restated from 0973_payroll_cumulative_ir.sql:704 (its D1, D6, E5, C9, C7 marks kept; this migration's changes marked
-- D2 / D4: each variable carries its rubric's exempt_code; the typed 'deductions' become the engine's 'insurance').
-- 0973's note on the year to date:
--   * 'ytd' = the person's POSTED payslips (status valide; a reversed one is annule and never counts) of the same
--     company and calendar year, months before the run's month, plus an earlier payslip of the run's own month from
--     another run (a complementary run): its amounts count, its month does not ('months' = distinct earlier months).
--     Always given, zeros included, so the engine's input says what it was told.
--   * 'leaving' = true when employees.left_on falls in the month: the IR regularisation month.
--   * a payslip of a LATER month of the year already posted (a month paid out of order): warning
--     'ytd_later_month_posted'; that later payslip did not count this month, the next run's year to date will. Blocking
--     when that later payslip is a regularisation (December or the leaving month): reverse that run first (Fable review).
--   * 'family_annual_sum_centimes' counts each earlier month's annual family reduction once (Fable review).
CREATE OR REPLACE FUNCTION app._payroll_run_build(p_run uuid, p_employee uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  r public.pay_runs%ROWTYPE;
  e public.employees%ROWTYPE;
  ms date;
  me date;
  v_typed jsonb;
  v_prof jsonb;
  v_terms jsonb;
  v_basis text;
  v_src text;
  v_inputs jsonb;
  v_time jsonb;
  v_warn jsonb := '[]';
  v_ot jsonb;
  v_full bigint;
  v_half bigint;
  v_minutes bigint;
  v_days bigint;
  v_rows bigint;
  v_hash text;
  v_moved bigint;
  v_paid numeric;
  v_list jsonb;
  item jsonb;
  rb public.pay_rubrics%ROWTYPE;
  k text;
  v_excl text;
  v_abs bigint;
  v_misfits text[];
  v_settings jsonb;
  v_hours numeric;
  v_partial boolean;
  v_prev_days numeric;      -- C9
  v_min_days numeric;       -- C9
  v_ytd jsonb;              -- C7
  v_later smallint;         -- C7
  v_later_regul boolean;    -- C7 (Fable review)
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO e FROM public.employees x WHERE x.company_id = c AND x.id = p_employee;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  ms := make_date(r.year, r.month, 1);
  me := (ms + interval '1 month' - interval '1 day')::date;
  SELECT x.typed INTO v_typed FROM public.pay_run_employees x
   WHERE x.company_id = c AND x.run_id = p_run AND x.employee_id = p_employee;
  v_typed := coalesce(v_typed, '{}'::jsonb);
  v_prof := app._payroll_profile(c, p_employee, ms);
  v_terms := nullif(v_prof -> 'terms', 'null'::jsonb);

  -- Left out, and why.
  v_excl := CASE
    WHEN e.hired_on > me THEN 'not_hired_yet'
    WHEN e.left_on < ms THEN 'left_before_month'
    WHEN NOT e.active AND e.left_on IS NULL THEN 'inactive'
    -- Piece work (tache) is out of v1 and has no pay terms: listed "hors paie".
    WHEN v_terms IS NULL AND (e.pay_basis = 'tache' OR e.worker_kind = 'tacheron') THEN 'piece_work'
    WHEN v_terms IS NULL THEN 'no_pay_terms' END;
  IF v_excl IS NOT NULL THEN
    -- Someone left out without terms (or made inactive) who still worked this month: validated roll-call days (net of
    -- reversals) or validated timesheet lines. Blocking until the person gets pay terms or RH acknowledges it.
    IF v_excl IN ('no_pay_terms', 'inactive') THEN
      SELECT coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END * CASE d.state WHEN 'present' THEN 1.0 ELSE 0.5 END), 0)
        INTO v_paid
        FROM public.attendance_days d
        JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
       WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide' AND d.state IN ('present', 'demi')
         AND d.work_date BETWEEN ms AND me;
      SELECT count(*) INTO v_rows FROM public.timesheet_lines l
       WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated' AND l.work_date BETWEEN ms AND me;
      IF v_paid <> 0 OR v_rows > 0 THEN
        v_warn := jsonb_build_array(jsonb_build_object('code', 'excluded_has_time',
          'blocking', NOT coalesce((v_typed ->> 'excluded_time_ack')::boolean, false),
          'detail', jsonb_build_object('attendance_days', v_paid, 'timesheet_lines', v_rows)));
      END IF;
    END IF;
    RETURN jsonb_build_object('excluded_reason', v_excl, 'source', jsonb_build_object('profile', v_prof), 'warnings', v_warn);
  END IF;

  v_basis := v_terms ->> 'pay_basis';
  v_src := coalesce(v_typed ->> 'time_source_override', v_terms ->> 'time_source');
  v_inputs := jsonb_build_object(
    'period', jsonb_build_object('year', r.year, 'month', r.month),
    'pay_basis', v_basis,
    CASE v_basis WHEN 'mois' THEN 'base_monthly_centimes' WHEN 'jour' THEN 'day_rate_centimes' ELSE 'hourly_rate_centimes' END,
      (v_terms -> 'amount_centimes'),
    'cimr_member', coalesce((v_terms ->> 'cimr_member')::boolean, false),
    'dependents', coalesce((v_prof -> 'facts' ->> 'dependents')::int, 0));
  IF v_terms ->> 'seniority_start' IS NOT NULL THEN
    v_inputs := v_inputs || jsonb_build_object('seniority_start', v_terms ->> 'seniority_start');
  END IF;
  -- C7: the year to date from the posted payslips (stored totals, never recomputed), and the leaving month.
  SELECT jsonb_build_object(
           'months', count(DISTINCT p.month) FILTER (WHERE p.month < r.month),
           'gross_taxable_centimes', coalesce(sum((p.totals ->> 'gross_taxable_centimes')::bigint), 0)::bigint,
           'frais_pro_centimes', coalesce(sum((p.totals ->> 'frais_pro_centimes')::bigint), 0)::bigint,
           'net_taxable_centimes', coalesce(sum(p.net_taxable_centimes), 0)::bigint,
           -- Fable review: one annual family reduction per EARLIER month (the engine adds this month's once), never one
           -- per payslip: a complementary payslip of a month carries the same reduction again.
           'family_annual_sum_centimes', coalesce((
             SELECT sum(m.f) FROM (
               SELECT max((q.totals ->> 'family_reduction_annual_centimes')::numeric) AS f
                 FROM public.payslips q
                WHERE q.company_id = c AND q.employee_id = p_employee AND q.year = r.year AND q.status = 'valide'
                  AND q.month < r.month
                GROUP BY q.month) m), 0),
           'ir_centimes', coalesce(sum(p.ir_centimes), 0)::bigint,
           'days_declared', coalesce(sum(p.days_declared), 0)::bigint)
    INTO v_ytd
    FROM public.payslips p
   WHERE p.company_id = c AND p.employee_id = p_employee AND p.year = r.year AND p.status = 'valide'
     AND (p.month < r.month OR (p.month = r.month AND p.run_id <> p_run));
  v_inputs := v_inputs || jsonb_build_object('ytd', v_ytd);
  IF e.left_on BETWEEN ms AND me THEN
    v_inputs := v_inputs || jsonb_build_object('leaving', true);
  END IF;
  -- Fable review (lead decision): when that later payslip is a regularisation (December or the leaving month,
  -- totals.ir_regularisation = 1) the year is closed on it: blocking, its run must be reversed first.
  SELECT max(p.month), coalesce(bool_or(p.totals ->> 'ir_regularisation' = '1'), false) INTO v_later, v_later_regul
    FROM public.payslips p
   WHERE p.company_id = c AND p.employee_id = p_employee AND p.year = r.year AND p.status = 'valide' AND p.month > r.month;
  IF v_later IS NOT NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'ytd_later_month_posted', 'blocking', v_later_regul,
      'detail', v_later));
  END IF;
  IF nullif(v_prof -> 'facts', 'null'::jsonb) IS NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'pay_facts_missing', 'blocking', false));
  END IF;
  IF v_typed ? 'time_source_override' THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_overridden', 'blocking', false,
      'detail', v_terms ->> 'time_source'));
  END IF;
  -- Typed values that no longer fit the person's terms (changed after the fill) are ignored: never silently.
  v_misfits := app._payroll_typed_misfits(v_typed, v_terms);
  IF cardinality(v_misfits) > 0 THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'typed_input_ignored', 'blocking', true, 'detail', to_jsonb(v_misfits)));
  END IF;
  -- The month's monthly hours, as the engine reads them (company setting first, then the month's legal row; a month
  -- without legal rows stops the compute on parameter_missing before this is used).
  v_settings := app._payroll_settings_profile(c, ms);
  v_hours := coalesce((v_settings ->> 'monthly_hours')::numeric,
    (SELECT (p.value ->> 'hours')::numeric FROM public.legal_parameters p
      WHERE p.code = 'payroll.monthly_hours' AND daterange(p.valid_from, p.valid_to, '[]') @> ms));

  -- Paid days typed by RH (congé payé, jour férié payé; inside the salary of monthly staff).
  v_paid := coalesce((v_typed ->> 'paid_leave_days')::numeric, 0) + coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0);
  -- E5: + worked_holiday_days (the majoration of a holiday worked; money only, for every pay basis).
  FOREACH k IN ARRAY ARRAY['paid_leave_days', 'paid_holiday_days', 'worked_holiday_days', 'absence_days'] LOOP
    IF v_typed ? k AND (k <> 'absence_days' OR v_basis = 'mois') THEN
      v_inputs := v_inputs || jsonb_build_object(k, v_typed -> k);
    END IF;
  END LOOP;
  v_ot := coalesce(v_typed -> 'overtime_minutes', '{}'::jsonb);

  -- Time, from the person's single source.
  IF v_src = 'manual' THEN
    IF v_basis = 'jour' THEN
      v_inputs := v_inputs || jsonb_build_object('full_days', coalesce(v_typed -> 'full_days', '0'), 'half_days', coalesce(v_typed -> 'half_days', '0'));
    ELSIF v_basis = 'heure' THEN
      v_inputs := v_inputs || jsonb_build_object('worked_minutes', coalesce(v_typed -> 'worked_minutes', '0'));
    END IF;
    IF v_typed ? 'days_declared' THEN
      v_inputs := v_inputs || jsonb_build_object('days_declared', v_typed -> 'days_declared');
    END IF;
    v_time := jsonb_build_object('kind', 'manual');
  ELSIF v_src = 'attendance' THEN
    -- app.attendance_month's counting rule (0801), every site of the company.
    SELECT coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'present'), 0),
           coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'demi'), 0),
           coalesce(sum(k2.sign * k2.overtime_minutes), 0),
           coalesce(sum(k2.sign) FILTER (WHERE k2.state = 'absent'), 0),
           count(*), md5(coalesce(string_agg(k2.id::text, ',' ORDER BY k2.id), ''))
      INTO v_full, v_half, v_minutes, v_abs, v_rows, v_hash
      FROM (SELECT d.id, CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END AS sign, d.state, d.overtime_minutes
              FROM public.attendance_days d
              JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
             WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide'
               AND d.work_date BETWEEN ms AND me) k2;
    IF EXISTS (SELECT 1 FROM public.attendance_days d
                 JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
                WHERE d.company_id = c AND d.employee_id = p_employee AND s.status <> 'valide'
                  AND d.work_date BETWEEN ms AND me) THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'sheet_unvalidated', 'blocking', true));
    END IF;
    -- Roll-call overtime is all 'day' (25 %); RH moves minutes to the other buckets, taken from that total.
    v_moved := coalesce((v_ot ->> 'night')::bigint, 0) + coalesce((v_ot ->> 'rest_day')::bigint, 0) + coalesce((v_ot ->> 'rest_night')::bigint, 0);
    IF v_moved > v_minutes THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_moved_exceeds', 'blocking', true));
      v_ot := (v_ot - 'day') || jsonb_build_object('day', 0);
    ELSE
      v_ot := (v_ot - 'day') || jsonb_build_object('day', v_minutes - v_moved);
    END IF;
    IF v_basis = 'jour' THEN
      v_inputs := v_inputs || jsonb_build_object('full_days', v_full, 'half_days', v_half);
    ELSIF v_basis = 'heure' THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_unsupported', 'blocking', true));
    ELSIF v_abs > 0 THEN
      -- Monthly staff on Pointage: the roll call's absences are not read (unpaid absence is typed); say how many.
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'attendance_absences', 'blocking', false, 'detail', v_abs));
    END IF;
    v_time := jsonb_build_object('kind', 'attendance', 'rows', v_rows, 'hash', v_hash, 'full_days', v_full,
                                 'half_days', v_half, 'overtime_minutes', v_minutes);
  ELSE
    SELECT coalesce(sum(l.minutes), 0), count(DISTINCT l.work_date), count(*), md5(coalesce(string_agg(l.id::text, ',' ORDER BY l.id), ''))
      INTO v_minutes, v_days, v_rows, v_hash
      FROM public.timesheet_lines l
     WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated' AND l.work_date BETWEEN ms AND me;
    IF v_basis <> 'mois' AND EXISTS (SELECT 1 FROM public.timesheet_lines l
                WHERE l.company_id = c AND l.employee_id = p_employee AND l.status <> 'validated'
                  AND l.work_date BETWEEN ms AND me) THEN
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'timesheet_unvalidated', 'blocking', true));
    END IF;
    IF v_basis = 'heure' THEN
      -- Overtime typed by RH is part of the validated minutes: paid once, in its bucket.
      SELECT coalesce(sum(x.value::bigint), 0) INTO v_moved FROM jsonb_each_text(v_ot) x;
      IF v_moved > v_minutes THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_moved_exceeds', 'blocking', true));
        v_inputs := v_inputs || jsonb_build_object('worked_minutes', 0);
      ELSE
        v_inputs := v_inputs || jsonb_build_object('worked_minutes', v_minutes - v_moved);
      END IF;
      IF v_moved = 0 AND v_hours IS NOT NULL AND v_minutes > v_hours * 60 THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'overtime_not_typed', 'blocking', false,
          'detail', v_minutes - v_hours * 60));
      END IF;
      -- D1/E4: the CNSS declared days are the engine's (normal hours × 26 / 191, + paid days, capped at 26), never
      -- the number of distinct dates (25 dates of 8 h are 200 h = 26 days, not 25).
    ELSIF v_basis = 'jour' THEN
      -- A timesheet line is minutes, not a day: a day worker on timesheets is typed (manual, with a reason) for the run.
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_unsupported', 'blocking', true));
    ELSE
      v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'time_source_ignored', 'blocking', false));
    END IF;
    v_time := CASE WHEN v_basis = 'mois' THEN jsonb_build_object('kind', 'timesheets')
                   ELSE jsonb_build_object('kind', 'timesheets', 'rows', v_rows, 'hash', v_hash, 'minutes', v_minutes, 'days', v_days) END;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb) THEN
    v_inputs := v_inputs || jsonb_build_object('overtime_minutes',
      (SELECT jsonb_object_agg(x.key, x.value) FROM jsonb_each(v_ot) x WHERE x.value <> '0'::jsonb));
  END IF;

  -- Variables, refunds and (D2) health insurance shares: the flags and behaviours come from the company's rubric, never
  -- from what was typed. The typed 'deductions' reach the engine as 'insurance'.
  FOREACH k IN ARRAY ARRAY['variables', 'refunds', 'deductions'] LOOP
    v_list := '[]';
    FOR item IN SELECT x FROM jsonb_array_elements(coalesce(v_typed -> k, '[]'::jsonb)) x LOOP
      SELECT * INTO rb FROM public.pay_rubrics x WHERE x.company_id = c AND x.code = item ->> 'rubric';
      IF NOT FOUND OR NOT rb.active
         OR rb.kind <> (CASE k WHEN 'variables' THEN 'gain' WHEN 'deductions' THEN 'deduction' ELSE 'refund' END)
         OR (k = 'deductions' AND rb.behaviour IS DISTINCT FROM 'health_insurance')
         OR NOT app._payroll_typed_rubric_allowed(rb.code) THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'rubric_unusable', 'blocking', true, 'detail', item ->> 'rubric'));
      ELSIF k = 'variables' THEN
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes',
          'in_cnss_base', rb.in_cnss_base, 'in_ir_base', rb.in_ir_base, 'in_seniority_base', rb.in_seniority_base,
          'in_overtime_base', rb.in_overtime_base)  -- D6
          -- D4: an exempt allowance names its exempt code (its ceilings are legal parameters).
          || CASE WHEN rb.exempt_code IS NOT NULL THEN jsonb_build_object('exempt_code', rb.exempt_code) ELSE '{}'::jsonb END);
      ELSE
        v_list := v_list || jsonb_build_array(jsonb_build_object('rubric', rb.code, 'amount_centimes', item -> 'amount_centimes'));
      END IF;
    END LOOP;
    IF jsonb_array_length(v_list) > 0 THEN
      v_inputs := v_inputs || jsonb_build_object(CASE k WHEN 'deductions' THEN 'insurance' ELSE k END, v_list);
    END IF;
  END LOOP;
  IF jsonb_array_length(coalesce(v_typed -> 'advances', '[]'::jsonb)) > 0 THEN
    v_inputs := v_inputs || jsonb_build_object('advances', v_typed -> 'advances');
  END IF;

  -- Person checks (§2.2, §3.4).
  IF e.cnss_number IS NULL THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'no_cnss_number',
      'blocking', NOT coalesce((v_typed ->> 'cnss_missing_ack')::boolean, false)));
  END IF;
  -- Monthly staff who join after the 1st or leave before the last day would get a whole month: blocking until RH
  -- types the unpaid days and acknowledges (partial_month_ack). Day and hourly staff are paid for their time anyway.
  v_partial := v_basis = 'mois' AND NOT coalesce((v_typed ->> 'partial_month_ack')::boolean, false);
  IF e.hired_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'entered_in_month', 'blocking', v_partial AND e.hired_on > ms));
  END IF;
  IF e.left_on BETWEEN ms AND me THEN
    v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'left_in_month', 'blocking', v_partial AND e.left_on < me));
  END IF;
  -- C9 (art. 219): a day / hourly worker is paid a public holiday not worked when he worked the day before it OR at least
  -- 13 days in the previous month. The run has no holiday dates (paid_holiday_days is a count), so the day-before part
  -- cannot be checked: when paid holiday days are typed and the person's dated source (validated roll call, validated
  -- timesheets) shows fewer days last month than the threshold, a non-blocking hint asks RH to check. Typed (manual)
  -- time has no dates: no hint.
  IF coalesce((v_typed ->> 'paid_holiday_days')::numeric, 0) > 0 AND v_basis IN ('jour', 'heure')
     AND v_src IN ('attendance', 'timesheets') THEN
    SELECT (p.value ->> 'previous_month_min_days')::numeric INTO v_min_days FROM public.legal_parameters p
     WHERE p.code = 'payroll.public_holidays' AND daterange(p.valid_from, p.valid_to, '[]') @> ms;
    IF v_min_days IS NOT NULL THEN
      IF v_src = 'attendance' THEN
        SELECT coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END * CASE d.state WHEN 'present' THEN 1.0 ELSE 0.5 END), 0)
          INTO v_prev_days
          FROM public.attendance_days d
          JOIN public.attendance_sheets s ON s.company_id = d.company_id AND s.id = d.sheet_id
         WHERE d.company_id = c AND d.employee_id = p_employee AND s.status = 'valide' AND d.state IN ('present', 'demi')
           AND d.work_date BETWEEN (ms - interval '1 month')::date AND ms - 1;
      ELSE
        SELECT count(DISTINCT l.work_date) INTO v_prev_days FROM public.timesheet_lines l
         WHERE l.company_id = c AND l.employee_id = p_employee AND l.status = 'validated'
           AND l.work_date BETWEEN (ms - interval '1 month')::date AND ms - 1;
      END IF;
      IF v_prev_days < v_min_days THEN
        v_warn := v_warn || jsonb_build_array(jsonb_build_object('code', 'holiday_pay_eligibility', 'blocking', false,
          'detail', jsonb_build_object('previous_month_days', v_prev_days, 'minimum_days', v_min_days)));
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('excluded_reason', NULL, 'inputs', v_inputs,
    'source', jsonb_build_object('profile', v_prof, 'time', v_time), 'warnings', v_warn);
END $$;

ALTER FUNCTION app._payroll_compute(jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._payroll_run_build(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_compute(jsonb, jsonb), app._payroll_run_build(uuid, uuid) FROM PUBLIC, app_user;
