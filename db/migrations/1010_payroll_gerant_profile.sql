-- W4-2 Payroll extras, C23 (docs/reviews/accountant-research-impacts-2026-11-30.md §2, decided 2026-12-01): the gérant
-- is paid in the same payroll, on a confidential profile posting to 61715, with an "assujetti CNSS" switch. MONEY.
--   * employee_pay_terms gains pay_profile ('salarie' | 'gerant', default 'salarie') and cnss_subject (default true).
--     Only a gérant can be outside the CNSS: a salaried row is always subject (CHECK).
--   * Confidential: a gérant's pay terms are written by the company OWNER only (app.is_owner(): never a connector).
--     Once a person has any gérant row, every pay terms save for that person is owner-only (RH can neither make
--     someone gérant, nor change the gérant's pay, nor turn him back into a salaried row). Reads stay behind
--     payroll.view (owner + RH by default, the payroll wall unchanged).
--   * A save that does not send the profile or the switch (NULL: an older client, a screen that does not show them)
--     keeps them: the same month keeps its values, a new month inherits the latest earlier row's (the 0974
--     cnss_hours_rounding rule). The event hash is unchanged for such a save.
--   * The run's profile (app._payroll_profile) carries pay_profile / cnss_subject for a gérant only, so the terms of
--     everyone else (and every run source stored before this migration) keep their exact shape, and a change of the
--     switch makes a computed run stale (0958/0960 triggers compare the terms).
--   * Ledger: new rule key payroll_management, default 61715 "Rémunérations des administrateurs, gérants et
--     associés" (CGNC; account numbers are data, allowed class 6171). The run's aggregated entry debits a gérant's
--     gains there instead of 61711 / 61712 / 61713 (the payslip lines keep their rubric's key: what kind of pay it
--     is). Employer contributions stay on their keys (61741 ...).
--   * Posting refuses (run_blocked, detail cnss_subject) a payslip whose CNSS lines disagree with the person's switch,
--     so a switch saved but not yet carried to the engine can never post CNSS for a gérant outside the CNSS.
--   * Fable review (#252): every rule key of the run's entry must resolve to an account at posting (rule_missing), the
--     ledger live, off or paused alike: a run posted while the ledger waits can never fail later at the replay
--     (payroll_management 61715, payroll_insurance 4445, every other key). The posting is one transaction: nothing of
--     it stays written.
-- Restated (copied from the highest migration defining each; changes marked C23):
--   app.employee_pay_terms_set_once  0953:132  + p_pay_profile, p_cnss_subject (10th, 11th, DEFAULT NULL: dropped and
--                                               created again; a 9-argument call still works), owner-only rule
--   app.employee_pay_profile         0953:103  + pay_profile, cnss_subject
--   app._payroll_profile             0957:67   + pay_profile, cnss_subject in 'terms' for a gérant only
--   ledger_account_rules_key_check   0974:68   + payroll_management
--   app._payroll_run_ledger_lines    0974:442  gains of a gérant -> payroll_management; the CNSS switch check; every
--                                               key resolves (Fable review)

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.employee_pay_terms
  ADD COLUMN pay_profile text NOT NULL DEFAULT 'salarie' CHECK (pay_profile IN ('salarie', 'gerant')),
  ADD COLUMN cnss_subject boolean NOT NULL DEFAULT true,
  ADD CONSTRAINT employee_pay_terms_cnss_subject_gerant CHECK (cnss_subject OR pay_profile = 'gerant');

-- ---------------------------------------------------------------------------------------------
-- 2. The pay terms writer (payroll.prepare; a gérant: owner only)
-- ---------------------------------------------------------------------------------------------
-- Restated from 0953_employee_pay_terms_facts.sql:132 (C23 marks). Two arguments are added: drop and create.
DROP FUNCTION app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text);
CREATE FUNCTION app.employee_pay_terms_set_once(
  p_event uuid, p_employee uuid, p_valid_from date, p_pay_basis text, p_amount_centimes bigint, p_time_source text,
  p_seniority_start date, p_cimr_member boolean, p_contract_kind text,
  p_pay_profile text DEFAULT NULL, p_cnss_subject boolean DEFAULT NULL  -- C23
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'employee_pay_terms_set';
  h text;
  v uuid;
  t public.employee_pay_terms%ROWTYPE;
  prev public.employee_pay_terms%ROWTYPE;  -- C23
  v_profile text;                          -- C23
  v_cnss boolean;                          -- C23
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_employee IS NULL OR p_valid_from IS NULL OR p_valid_from <> date_trunc('month', p_valid_from)::date
     OR p_pay_basis IS NULL OR p_time_source IS NULL OR p_cimr_member IS NULL OR p_contract_kind IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  -- C23: a salaried person is always subject to the CNSS; only a gérant may be outside it.
  IF (p_pay_profile IS NOT NULL AND p_pay_profile NOT IN ('salarie', 'gerant'))
     OR (p_pay_profile = 'salarie' AND p_cnss_subject IS FALSE) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes < 1 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  -- C23: a save that sends neither the profile nor the switch hashes exactly as before 1010.
  h := encode(sha256(convert_to((jsonb_build_array(p_employee, p_valid_from, p_pay_basis, p_amount_centimes, p_time_source,
    p_seniority_start, p_cimr_member, p_contract_kind)
    || CASE WHEN p_pay_profile IS NULL AND p_cnss_subject IS NULL THEN '[]'::jsonb
            ELSE jsonb_build_array(p_pay_profile, p_cnss_subject) END)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  -- Lock order of the employee writers (0080 save_employee): the employee row first.
  PERFORM 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- C23: what is not sent is kept: the row this save replaces (same month) or follows (latest earlier month).
  SELECT * INTO prev FROM public.employee_pay_terms x
   WHERE x.company_id = c AND x.employee_id = p_employee AND x.valid_from <= p_valid_from
   ORDER BY x.valid_from DESC LIMIT 1;
  v_profile := coalesce(p_pay_profile, prev.pay_profile, 'salarie');
  -- C23: outside the CNSS asked for someone whose kept profile is salaried: refused, never silently ignored.
  IF v_profile = 'salarie' AND p_cnss_subject IS FALSE THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  v_cnss := CASE WHEN v_profile = 'salarie' THEN true
                 ELSE coalesce(p_cnss_subject, CASE WHEN prev.pay_profile = 'gerant' THEN prev.cnss_subject END, true) END;
  -- C23 (confidential): a gérant's pay is the owner's to write; so is anyone who has ever had a gérant row.
  IF (v_profile = 'gerant'
      OR EXISTS (SELECT 1 FROM public.employee_pay_terms x
                  WHERE x.company_id = c AND x.employee_id = p_employee AND x.pay_profile = 'gerant'))
     AND NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  BEGIN
    INSERT INTO public.employee_pay_terms AS x (company_id, employee_id, valid_from, pay_basis, base_monthly_centimes,
      day_rate_centimes, hourly_rate_centimes, time_source, seniority_start, cimr_member, contract_kind, created_by,
      pay_profile, cnss_subject)  -- C23
    VALUES (c, p_employee, p_valid_from, p_pay_basis,
      CASE WHEN p_pay_basis = 'mois' THEN p_amount_centimes END,
      CASE WHEN p_pay_basis = 'jour' THEN p_amount_centimes END,
      CASE WHEN p_pay_basis = 'heure' THEN p_amount_centimes END,
      p_time_source, p_seniority_start, p_cimr_member, p_contract_kind, app.current_user_id(),
      v_profile, v_cnss)  -- C23
    ON CONFLICT (company_id, employee_id, valid_from) DO UPDATE SET
      pay_basis = EXCLUDED.pay_basis, base_monthly_centimes = EXCLUDED.base_monthly_centimes,
      day_rate_centimes = EXCLUDED.day_rate_centimes, hourly_rate_centimes = EXCLUDED.hourly_rate_centimes,
      time_source = EXCLUDED.time_source, seniority_start = EXCLUDED.seniority_start,
      cimr_member = EXCLUDED.cimr_member, contract_kind = EXCLUDED.contract_kind,
      pay_profile = EXCLUDED.pay_profile, cnss_subject = EXCLUDED.cnss_subject,  -- C23
      updated_at = now()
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
ALTER FUNCTION app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text, text, boolean)
  OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text, text, boolean)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.employee_pay_terms_set_once(uuid, uuid, date, text, bigint, text, date, boolean, text, text, boolean)
  TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Reads: the person's profile (screen) and the run's profile
-- ---------------------------------------------------------------------------------------------
-- Restated from 0953_employee_pay_terms_facts.sql:103 (C23: + pay_profile, cnss_subject).
CREATE OR REPLACE FUNCTION app.employee_pay_profile(p_employee uuid) RETURNS jsonb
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
               'contract_kind', t.contract_kind, 'updated_at', t.updated_at,
               'pay_profile', t.pay_profile, 'cnss_subject', t.cnss_subject) ORDER BY t.valid_from DESC)  -- C23
        FROM public.employee_pay_terms t WHERE t.company_id = c AND t.employee_id = p_employee), '[]'::jsonb),
    'facts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', f.id, 'valid_from', f.valid_from, 'dependents', f.dependents, 'marital_status', f.marital_status,
               'address', f.address, 'pay_method', f.pay_method, 'rib_last4', f.rib_last4,
               'rib_changed_at', f.rib_changed_at, 'updated_at', f.updated_at) ORDER BY f.valid_from DESC)
        FROM public.employee_pay_facts f WHERE f.company_id = c AND f.employee_id = p_employee), '[]'::jsonb)
  );
END $$;
ALTER FUNCTION app.employee_pay_profile(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.employee_pay_profile(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.employee_pay_profile(uuid) TO app_user;

-- Restated from 0957_pay_run_functions.sql:67 (C23: a gérant's terms carry pay_profile and cnss_subject; everyone
-- else's keep their exact shape).
CREATE OR REPLACE FUNCTION app._payroll_profile(p_company uuid, p_employee uuid, p_month date) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  t public.employee_pay_terms%ROWTYPE;
  f public.employee_pay_facts%ROWTYPE;
BEGIN
  PERFORM app._payroll_wall();
  SELECT * INTO t FROM public.employee_pay_terms x
   WHERE x.company_id = p_company AND x.employee_id = p_employee AND x.valid_from <= p_month
   ORDER BY x.valid_from DESC LIMIT 1;
  SELECT * INTO f FROM public.employee_pay_facts x
   WHERE x.company_id = p_company AND x.employee_id = p_employee AND x.valid_from <= p_month
   ORDER BY x.valid_from DESC LIMIT 1;
  RETURN jsonb_build_object(
    'terms', CASE WHEN t.id IS NOT NULL THEN jsonb_build_object(
      'pay_basis', t.pay_basis, 'amount_centimes', coalesce(t.base_monthly_centimes, t.day_rate_centimes, t.hourly_rate_centimes),
      'time_source', t.time_source, 'seniority_start', t.seniority_start, 'cimr_member', t.cimr_member,
      'contract_kind', t.contract_kind)
      || CASE WHEN t.pay_profile = 'gerant'  -- C23
              THEN jsonb_build_object('pay_profile', t.pay_profile, 'cnss_subject', t.cnss_subject) ELSE '{}'::jsonb END END,
    'facts', CASE WHEN f.id IS NOT NULL THEN jsonb_build_object('dependents', f.dependents, 'pay_method', f.pay_method) END,
    'refs', jsonb_build_object('terms_id', t.id, 'terms_from', t.valid_from, 'facts_id', f.id, 'facts_from', f.valid_from));
END $$;
ALTER FUNCTION app._payroll_profile(uuid, uuid, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_profile(uuid, uuid, date) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Ledger key of the gérant's pay (account numbers are data; [Verify] with the accountant)
-- ---------------------------------------------------------------------------------------------
-- Same guard as 0730 / 0960 / 0974: only once 0329 is installed (0329 restates the CHECK without later keys).
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES
    ('payroll_management', '61715', '{6171}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 0974_payroll_cimr_exempt_insurance.sql:68 (+ payroll_management).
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
      'payroll_insurance', 'payroll_management'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key = 'payroll_management'
  ON CONFLICT DO NOTHING;
END
$key$;

-- ---------------------------------------------------------------------------------------------
-- 5. The run's ledger lines: a gérant's gains on payroll_management; the CNSS switch checked
-- ---------------------------------------------------------------------------------------------
-- Restated from 0974_payroll_cimr_exempt_insurance.sql:442 (C23 marks). Whether a payslip is a gérant's, and his
-- switch, come from the run's stored source (app._payroll_profile, frozen with the run's inputs once checked).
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
  -- C23: a payslip's CNSS must follow the person's switch: off = the engine said so (totals.cnss_subject = 0) and no
  -- CNSS / AMO / allocations familiales / TFP amount; on = none of that marker. Anything else is never posted.
  SELECT p.display_number INTO v_bad
    FROM public.payslips p
    JOIN public.pay_run_employees pe ON pe.company_id = p.company_id AND pe.run_id = p.run_id AND pe.employee_id = p.employee_id
   WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
     AND (CASE WHEN pe.source -> 'profile' -> 'terms' -> 'cnss_subject' = 'false'::jsonb
               THEN coalesce(p.totals ->> 'cnss_subject', '1') <> '0'
                    OR EXISTS (SELECT 1 FROM public.payslip_lines pl
                                WHERE pl.company_id = p.company_id AND pl.payslip_id = p.id
                                  AND pl.rubric_code IN ('cnss', 'amo', 'cnss_employer', 'allocations_familiales', 'amo_employer', 'tfp')
                                  AND (pl.deduction_centimes <> 0 OR pl.employer_centimes <> 0))
               ELSE p.totals ? 'cnss_subject' END)
   ORDER BY p.number LIMIT 1;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'run_blocked' USING DETAIL = 'cnss_subject:' || v_bad;
  END IF;
  WITH s AS (
    SELECT p.id, p.net_to_pay_centimes,
           -- C23: the gérant's pay (the run's stored profile of the person)
           coalesce(pe.source -> 'profile' -> 'terms' ->> 'pay_profile' = 'gerant', false) AS gerant
      FROM public.payslips p
      JOIN public.pay_run_employees pe ON pe.company_id = p.company_id AND pe.run_id = p.run_id AND pe.employee_id = p.employee_id
     WHERE p.company_id = c AND p.run_id = p_run AND p.status = 'valide'
  ), l AS (
    SELECT CASE WHEN pl.kind = 'gain' AND s.gerant THEN 'payroll_management' ELSE pl.ledger_key END AS key,  -- C23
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
  -- Fable review (#252): each key of the entry has its account now (app._ledger_rule raises rule_missing), whether the
  -- ledger posts now or replays later.
  PERFORM app._ledger_rule(c, x ->> 'key') FROM jsonb_array_elements(v) AS x;
  RETURN v;
END $$;
ALTER FUNCTION app._payroll_run_ledger_lines(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_run_ledger_lines(uuid) FROM PUBLIC, app_user;
