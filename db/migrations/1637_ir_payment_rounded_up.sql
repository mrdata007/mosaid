-- 1637. The income tax withheld (IR) is paid in whole dirhams, rounded up.
--
-- CGI art. 167: "Le montant de chaque versement est arrondi au dirham supérieur". A run that withholds 1 234,56 DH is
-- paid 1 235 DH, but app.payroll_run_pay_once refused anything above what is due (over_allocated): the payment that
-- really left the bank could not be recorded, and typing 1 234,56 left 0,44 DH off against the bank statement.
--
--   1. New rule key payroll_ir_rounding, default 61678 "Autres impôts, taxes et droits assimilés" (account numbers are
--      data, allowed class 6167; the accountant may change it).
--   2. app.payroll_run_pay_once: an IR payment in whole dirhams may pass what is left by less than one dirham, while
--      something is left. 44525 is debited for what was due (closes at zero), the centimes go to the new key.
--      Wages, CNSS and CIMR keep the exact limit.
--   3. app.payroll_dts_year: that rounding no longer raises the warning ir_payment_differs.
-- Payslips are unchanged (IR to the centime).

DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  INSERT INTO public.ledger_rule_defaults (key, code, allowed_prefixes) VALUES ('payroll_ir_rounding', '61678', '{6167}')
  ON CONFLICT (key) DO NOTHING;

  -- Restated from 1034_payroll_management_rule_key.sql (applied last) + the key payroll_ir_rounding.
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
      'payroll_insurance',
      'occasional_pay',
      'payroll_management',
      'payroll_ir_rounding'));

  -- Existing companies (new ones are seeded from ledger_rule_defaults by the 0302 company trigger).
  INSERT INTO public.ledger_account_rules (company_id, key, account_id, from_seed)
  SELECT a.company_id, d.key, a.id, true
    FROM public.ledger_rule_defaults d
    JOIN public.ledger_accounts a ON a.code = d.code AND a.active AND NOT a.is_group
   WHERE d.key = 'payroll_ir_rounding'
  ON CONFLICT DO NOTHING;
END
$key$;

-- Restated from 1171_payroll_cash_after_bank_file.sql:105.
CREATE OR REPLACE FUNCTION app.payroll_run_pay_once(
  p_event uuid,
  p_run uuid,
  p_kind text,
  p_method text,
  p_paid_on date,
  p_amount_centimes bigint,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_pay';
  v_ref text := nullif(btrim(p_reference), '');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_bactive boolean;
  v_rule_key text;
  v_due bigint;
  v_paid bigint;
  v_rounding bigint := 0;
  v_in_file bigint;
  v_other_paid bigint;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_id uuid;
  v_mv uuid;
  v_target record;
  v_target_bank uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_run IS NULL OR p_kind IS NULL OR p_kind NOT IN ('wages', 'cnss', 'ir', 'cimr')
     OR p_method IS NULL OR p_method NOT IN ('virement', 'cheque', 'especes') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_kind <> 'wages' AND p_method = 'especes' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF (v_ref IS NOT NULL AND char_length(v_ref) > 80) OR (v_note IS NOT NULL AND char_length(v_note) > 300) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account, p_cash_register, v_ref, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: pay_runs -> bank_accounts -> ledger_settings -> cash_register -> ledger.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;

  v_rule_key := CASE p_kind
    WHEN 'wages' THEN 'payroll_net'
    WHEN 'cnss'  THEN 'payroll_cnss'
    WHEN 'ir'    THEN 'payroll_ir'
    WHEN 'cimr'  THEN 'payroll_retirement'
  END;
  SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_due
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post' AND x ->> 'key' = v_rule_key;
  SELECT coalesce(sum(p.amount_centimes), 0) INTO v_paid
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run AND p.kind = p_kind;
  IF p_amount_centimes > v_due - v_paid THEN
    -- 1637: the IR is paid in whole dirhams, each payment rounded up (CGI art. 167). Only the centimes that reach the
    -- next dirham may pass what is left, and only while something is left.
    IF p_kind <> 'ir' OR v_due <= v_paid OR p_amount_centimes % 100 <> 0 OR p_amount_centimes - (v_due - v_paid) >= 100 THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    v_rounding := p_amount_centimes - (v_due - v_paid);
  END IF;

  -- P1-12: the wages in the last live (not voided) transfer file go through the bank only. Cash or cheque may only
  -- pay what is due to the people outside the file.
  IF p_kind = 'wages' AND p_method <> 'virement' THEN
    SELECT b.total_centimes INTO v_in_file
      FROM public.payroll_transfer_batches b
     WHERE b.company_id = c AND b.run_id = p_run
       AND NOT EXISTS (SELECT 1 FROM public.payroll_transfer_batch_voids w WHERE w.company_id = b.company_id AND w.batch_id = b.id)
     ORDER BY b.created_at DESC, b.id DESC
     LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_other_paid
        FROM public.pay_run_payments p
       WHERE p.company_id = c AND p.run_id = p_run AND p.kind = 'wages' AND p.method <> 'virement';
      IF p_amount_centimes > v_due - v_in_file - v_other_paid THEN
        RAISE EXCEPTION 'wages_in_transfer_file';
      END IF;
    END IF;
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_paid_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_id := gen_random_uuid();
  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_wage', -p_amount_centimes, p_paid_on, 'pay_run_payment', v_id, r.number);
  END IF;

  INSERT INTO public.pay_run_payments (
    id, company_id, run_id, kind, method, paid_on, amount_centimes, bank_account_id,
    cash_register_id, cash_movement_id, reference, note, created_by
  ) VALUES (
    v_id, c, p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account,
    p_cash_register, v_mv, v_ref, v_note, app.current_user_id()
  );

  IF p_method = 'especes' THEN
    v_journal := 'CS';
  ELSE
    SELECT * INTO v_target FROM app._ledger_bank_target(c, p_bank_account);
    v_target_bank := v_target.bank_account_id;
    v_journal := v_target.journal_code;
  END IF;
  v_label := CASE p_kind
    WHEN 'wages' THEN 'Paiement salaires '
    WHEN 'cnss'  THEN 'Paiement CNSS '
    WHEN 'ir'    THEN 'Paiement IR '
    WHEN 'cimr'  THEN 'Paiement CIMR '
  END || coalesce(r.number, to_char(make_date(r.year, r.month, 1), 'YYYY-MM'));

  v_lines := jsonb_build_array(
    jsonb_build_object('key', v_rule_key, 'debit', p_amount_centimes - v_rounding, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      WHEN v_target_bank IS NOT NULL
      THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target_bank, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  -- 1637: the rounding is the company's charge, so 44525 closes at zero.
  IF v_rounding > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', 'payroll_ir_rounding', 'debit', v_rounding, 'credit', 0));
  END IF;
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'pay', p_kind, p_paid_on, v_journal, left(v_label, 200), v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'pay');
    UPDATE public.pay_run_payments SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

ALTER FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) TO app_user;

-- Restated from 1179_payroll_opening_ytd_dts.sql:19.
CREATE OR REPLACE FUNCTION app.payroll_dts_year(p_year integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_from date;
  v_to date;
  d public.company_legal_details;
  x public.payroll_dts_declarants;
  v_natural boolean;
  v_max integer := 0;
  v_people jsonb;
  v_occasional jsonb;
  v_payments jsonb;
  v_check jsonb;
  v_pp jsonb;
  v_po jsonb;
  v_missing jsonb := '[]'::jsonb;
  v_warnings jsonb := '[]'::jsonb;
  v_months jsonb;
  v_opening boolean;        -- OPENING: someone has an opening row with amounts this year
  v_fp jsonb;               -- OPENING: the year's frais pro row (rate of a person paid only before Mosaid)
BEGIN
  PERFORM app._payroll_guard('payroll.declare');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  v_from := make_date(p_year, 1, 1);
  v_to := make_date(p_year, 12, 31);
  SELECT * INTO d FROM public.company_legal_details y WHERE y.company_id = c;
  SELECT * INTO x FROM public.payroll_dts_declarants y WHERE y.company_id = c;
  v_natural := app._dts_natural_person(d.legal_form);

  -- OPENING: someone's current opening row of the year holds amounts.
  v_opening := EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (o.employee_id) o.kind FROM public.payroll_opening_ytd o
                                       WHERE o.company_id = c AND o.year = p_year
                                       ORDER BY o.employee_id, o.version DESC) z
                        WHERE z.kind = 'amounts');
  IF v_opening THEN
    v_fp := (app.legal_parameter('payroll.professional_expenses', v_to)).value;
  END IF;
  -- The family reduction cap of the year (a legal row, not a constant): read only when someone was paid.
  IF v_opening OR EXISTS (SELECT 1 FROM public.payslips p JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
              WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide') THEN
    v_max := ((app.legal_parameter('payroll.family_reduction', v_to)).value ->> 'maximum_people')::integer;
  END IF;

  -- 1. The permanent staff: one row per employee with a posted payslip in the year (OPENING: or an opening row).
  WITH opening AS (
    -- OPENING-1: each person's current opening row of the year, when it holds amounts.
    SELECT z.* FROM (SELECT DISTINCT ON (o.employee_id) o.* FROM public.payroll_opening_ytd o
                      WHERE o.company_id = c AND o.year = p_year
                      ORDER BY o.employee_id, o.version DESC) z
     WHERE z.kind = 'amounts'
  ), slips AS (
    SELECT p.id, p.run_id, p.employee_id, p.month::integer AS month, p.created_at, p.dependents::integer AS dependents,
           p.gross_centimes AS gross, (p.totals ->> 'gross_taxable_centimes')::bigint AS gross_taxable,
           (p.totals ->> 'frais_pro_centimes')::bigint AS frais_pro, p.net_taxable_centimes AS net_taxable, p.ir_centimes AS ir,
           p.days_declared,
           -- mtCotisationAssur: retirement insurance only (CIMR or a private retirement plan, its deductible part);
           -- the employee CNSS and AMO go to mtAutresRetenues (accepted file, 2026-12-02).
           coalesce((p.totals ->> 'cimr_deductible_centimes')::bigint, 0) AS retirement_cap,
           (p.totals ->> 'frais_pro_rate_bp')::numeric AS fp_rate,
           false AS opening, 0 AS months_paid
      FROM public.payslips p
      JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
     WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide'
    UNION ALL
    -- OPENING-1: the opening row, as one row of the year before every payslip (month 0). Its retirement is its CIMR
    -- share, within its contributions (split below), as a payslip's deductible CIMR. Its rate (used only when the
    -- person has no payslip): the engine's, on the annualised taxable gross of its months.
    SELECT o.id, NULL::uuid, o.employee_id, 0, o.entered_at, NULL::integer,
           o.gross_centimes, o.gross_taxable_centimes, o.frais_pro_centimes, o.net_taxable_centimes, o.ir_centimes,
           o.days_declared, o.cimr_employee_centimes,
           CASE WHEN o.gross_taxable_centimes * 12 <= (v_fp ->> 'annual_threshold_centimes')::numeric * o.months_paid
                THEN (v_fp ->> 'lower_income_bp')::numeric ELSE (v_fp ->> 'higher_income_bp')::numeric END,
           true, o.months_paid::integer
      FROM opening o
  ), split AS (
    SELECT s.*, greatest(least(s.gross_taxable - s.frais_pro - s.net_taxable, s.retirement_cap), 0) AS retirement,
           s.gross_taxable - s.frais_pro - s.net_taxable AS contributions
      FROM slips s
  ), per AS (
    SELECT s.employee_id, count(*)::integer AS payslips, sum(s.gross)::bigint AS gross,
           sum(s.gross_taxable)::bigint AS gross_taxable, sum(s.frais_pro)::bigint AS frais_pro,
           sum(s.retirement)::bigint AS retirement, sum(s.contributions - s.retirement)::bigint AS other,
           sum(s.net_taxable)::bigint AS net_taxable, sum(s.ir)::bigint AS ir,
           sum(s.months_paid)::integer AS opening_months
      FROM split s GROUP BY s.employee_id
  ), last_slip AS (
    SELECT DISTINCT ON (s.employee_id) s.employee_id, s.dependents, s.fp_rate
      FROM slips s ORDER BY s.employee_id, s.month DESC, s.created_at DESC, s.id
  ), days AS (
    -- periode: the CNSS days declared on the posted payslips (26 for a full month, 312 for a full year), not calendar days.
    SELECT s.employee_id, sum(s.days_declared)::integer AS days
      FROM slips s
     GROUP BY s.employee_id
  ), exempt_lines AS (
    SELECT s.employee_id,
           CASE l ->> 'exempt_code' WHEN 'transport' THEN 'NAT_ELEM_EXO_5' WHEN 'panier' THEN 'NAT_ELEM_EXO_14'
                                    WHEN 'representation' THEN 'NAT_ELEM_EXO_9' ELSE 'NAT_ELEM_EXO_25' END AS code,
           (l ->> 'ir_exempt_centimes')::bigint AS amount
      FROM slips s
      JOIN public.pay_run_employees y ON y.company_id = c AND y.run_id = s.run_id AND y.employee_id = s.employee_id
     CROSS JOIN LATERAL jsonb_array_elements(coalesce(y.result -> 'lines', '[]'::jsonb)) AS l
     WHERE l ? 'exempt_code' AND coalesce((l ->> 'ir_exempt_centimes')::bigint, 0) <> 0
    UNION ALL
    -- OPENING-1: the opening exempt amounts by code ('other' = NAT_ELEM_EXO_25).
    SELECT o.employee_id,
           CASE ek.key WHEN 'transport' THEN 'NAT_ELEM_EXO_5' WHEN 'panier' THEN 'NAT_ELEM_EXO_14'
                      WHEN 'representation' THEN 'NAT_ELEM_EXO_9' ELSE 'NAT_ELEM_EXO_25' END,
           ek.value::bigint
      FROM opening o
     CROSS JOIN LATERAL jsonb_each_text(o.exempt) AS ek
  ), exempt_rest AS (
    SELECT p.employee_id, 'NAT_ELEM_EXO_25'::text AS code,
           (p.gross - p.gross_taxable) - coalesce((SELECT sum(z.amount) FROM exempt_lines z WHERE z.employee_id = p.employee_id), 0)::bigint AS amount
      FROM per p
  ), exempt AS (
    SELECT g.employee_id,
           jsonb_agg(jsonb_build_object('code', g.code, 'centimes', g.amount) ORDER BY g.code COLLATE "C") AS rows
      FROM (SELECT u.employee_id, u.code, sum(u.amount)::bigint AS amount
              FROM (SELECT * FROM exempt_lines UNION ALL SELECT * FROM exempt_rest) u
             GROUP BY u.employee_id, u.code) g
     WHERE g.amount <> 0
     GROUP BY g.employee_id
  ), facts AS (
    SELECT DISTINCT ON (f.employee_id) f.employee_id, f.marital_status, f.address, f.dependents
      FROM public.employee_pay_facts f
     WHERE f.company_id = c AND f.valid_from <= v_to
     ORDER BY f.employee_id, f.valid_from DESC
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'employee_id', e.id, 'display_name', e.display_name,
           'last_name', i.last_name, 'first_name', i.first_name, 'id_doc_type', i.id_doc_type, 'id_number', e.id_number,
           'address', f.address, 'cnss_number', e.cnss_number, 'tax_id', i.tax_id, 'ppr_number', i.ppr_number,
           'employee_number', i.employee_number, 'payslips', p.payslips, 'days', dy.days,
           'present_at_year_end', (e.left_on IS NULL OR e.left_on >= v_to) AND (e.hired_on IS NULL OR e.hired_on <= v_to),
           'gross_centimes', p.gross, 'exempt_centimes', p.gross - p.gross_taxable, 'instalments_centimes', 0,
           'allowances_centimes', 0, 'benefits_centimes', 0, 'gross_taxable_centimes', p.gross_taxable,
           'frais_pro_centimes', p.frais_pro, 'retirement_centimes', p.retirement, 'other_deductions_centimes', p.other,
           'total_deductions_centimes', p.frais_pro + p.retirement + p.other, 'net_taxable_centimes', p.net_taxable,
           -- OPENING-1: a person paid only before Mosaid has no payslip: the pay facts in effect at 31 December.
           'ir_centimes', p.ir, 'dependents', coalesce(ls.dependents, f.dependents, 0),
           'reductions', least(coalesce(ls.dependents, f.dependents, 0), v_max),
           'marital_status', f.marital_status, 'frais_pro_rate_bp', ls.fp_rate,
           'rate_code', CASE ls.fp_rate WHEN 3500 THEN 'TPP.35.2009' WHEN 2500 THEN 'TPP.25.2009' END,
           'exempt', coalesce(ex.rows, '[]'::jsonb),
           -- OPENING-2: the months taken over from the earlier payroll (0 without an opening row).
           'opening_months', p.opening_months)
           ORDER BY lower(coalesce(i.last_name, e.display_name)), lower(coalesce(i.first_name, '')), e.id), '[]'::jsonb)
    INTO v_people
    FROM per p
    JOIN public.employees e ON e.company_id = c AND e.id = p.employee_id
    JOIN last_slip ls ON ls.employee_id = p.employee_id
    JOIN days dy ON dy.employee_id = p.employee_id
    LEFT JOIN public.employee_pay_identities i ON i.company_id = c AND i.employee_id = p.employee_id
    LEFT JOIN facts f ON f.employee_id = p.employee_id
    LEFT JOIN exempt ex ON ex.employee_id = p.employee_id;

  -- 2. The occasional staff (1030: people outside the staff, IR withheld at the flat rate), per payee.
  SELECT coalesce(jsonb_agg(jsonb_build_object('payee_id', e.id, 'full_name', e.full_name, 'cin', e.cin, 'address', e.address,
           'payments', s.n, 'gross_centimes', s.gross, 'ir_centimes', s.ir) ORDER BY lower(e.full_name), e.cin), '[]'::jsonb)
    INTO v_occasional
    FROM (SELECT o.payee_id, count(*)::integer AS n, sum(o.gross_centimes)::bigint AS gross, sum(o.withholding_centimes)::bigint AS ir
            FROM public.occasional_payments o
           WHERE o.company_id = c AND o.status = 'valide' AND o.paid_on BETWEEN v_from AND v_to
           GROUP BY o.payee_id) s
    JOIN public.occasional_payees e ON e.company_id = c AND e.id = s.payee_id;

  -- 3. The IR payments recap (listVersements), per pay month.
  SELECT coalesce(jsonb_agg(jsonb_build_object('month', g.month, 'total_centimes', g.total, 'last_paid_on', g.last_paid_on,
           'rows', g.rows) ORDER BY g.month), '[]'::jsonb)
    INTO v_payments
    FROM (SELECT r.month, sum(r.principal_centimes + r.penalty_centimes + r.majoration_centimes)::bigint AS total,
                 max(r.paid_on) AS last_paid_on,
                 jsonb_agg(jsonb_build_object('reference', r.reference, 'receipt_number', r.receipt_number,
                   'total_centimes', r.principal_centimes + r.penalty_centimes + r.majoration_centimes,
                   'principal_centimes', r.principal_centimes, 'penalty_centimes', r.penalty_centimes,
                   'majoration_centimes', r.majoration_centimes, 'paid_on', r.paid_on, 'means', r.means)
                   ORDER BY r.paid_on, r.created_at, r.id) AS rows
            FROM public.payroll_ir_remittances r
           WHERE r.company_id = c AND r.year = p_year AND r.status = 'valide'
           GROUP BY r.month) g;

  -- 4. Totals of the rows, and the same figures read straight from the posted payslips (they must agree).
  SELECT jsonb_build_object(
           'gross_centimes', coalesce(sum((q ->> 'gross_centimes')::bigint), 0),
           'gross_taxable_centimes', coalesce(sum((q ->> 'gross_taxable_centimes')::bigint), 0),
           'total_deductions_centimes', coalesce(sum((q ->> 'total_deductions_centimes')::bigint), 0),
           'net_taxable_centimes', coalesce(sum((q ->> 'net_taxable_centimes')::bigint), 0),
           'ir_centimes', coalesce(sum((q ->> 'ir_centimes')::bigint), 0))
    INTO v_pp FROM jsonb_array_elements(v_people) AS q;
  SELECT jsonb_build_object(
           'gross_centimes', coalesce(sum((q ->> 'gross_centimes')::bigint), 0),
           'ir_centimes', coalesce(sum((q ->> 'ir_centimes')::bigint), 0))
    INTO v_po FROM jsonb_array_elements(v_occasional) AS q;
  -- OPENING-2: the posted payslips and the current opening rows with amounts, read straight from their tables.
  SELECT jsonb_build_object('payslips', count(*), 'opening_rows', count(*) FILTER (WHERE q.opening),
           'gross_centimes', coalesce(sum(q.gross), 0),
           'gross_taxable_centimes', coalesce(sum(q.gross_taxable), 0),
           'net_taxable_centimes', coalesce(sum(q.net_taxable), 0),
           'ir_centimes', coalesce(sum(q.ir), 0))
    INTO v_check
    FROM (SELECT false AS opening, p.gross_centimes AS gross, (p.totals ->> 'gross_taxable_centimes')::bigint AS gross_taxable,
                 p.net_taxable_centimes AS net_taxable, p.ir_centimes AS ir
            FROM public.payslips p JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
           WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide'
          UNION ALL
          SELECT true, z.gross_centimes, z.gross_taxable_centimes, z.net_taxable_centimes, z.ir_centimes
            FROM (SELECT DISTINCT ON (o.employee_id) o.* FROM public.payroll_opening_ytd o
                   WHERE o.company_id = c AND o.year = p_year
                   ORDER BY o.employee_id, o.version DESC) z
           WHERE z.kind = 'amounts') q;

  -- 5. What is missing (blocks the file), named: the company first, then each person.
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'subject', 'company') ORDER BY m.ord), '[]'::jsonb)
    INTO v_missing
    -- Simpl-IR refuses an IF that is not digits only ("IF 4040 4040"): such a value is named as missing (Fable #261).
    FROM (VALUES (1, 'company_tax_id', coalesce(btrim(d.tax_id), '') !~ '^[0-9]{1,15}$'),
                 (2, 'company_legal_name', NOT v_natural AND coalesce(btrim(d.legal_name), '') = ''),
                 -- Header nom / prénom / numeroCIN: the legal representative of any company (the owner of a sole
                 -- proprietorship), filled in the accepted file of a company (2026-12-02).
                 (3, 'company_owner_name', x.owner_last_name IS NULL),
                 (4, 'company_owner_id', x.owner_id_number IS NULL),
                 (5, 'company_commune', x.commune_code IS NULL),
                 (6, 'company_address', coalesce(btrim(d.address), '') = '')) AS m(ord, code, bad)
   WHERE m.bad;
  SELECT v_missing || coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'subject', 'employee', 'id', q.v ->> 'employee_id',
           'name', q.v ->> 'display_name') ORDER BY q.n, m.ord), '[]'::jsonb)
    INTO v_missing
    FROM jsonb_array_elements(v_people) WITH ORDINALITY AS q(v, n)
   CROSS JOIN LATERAL (VALUES (1, 'employee_name', q.v ->> 'last_name' IS NULL),
                              (2, 'employee_id_number', q.v ->> 'id_number' IS NULL),
                              (3, 'employee_address', q.v ->> 'address' IS NULL),
                              (4, 'employee_marital_status', q.v ->> 'marital_status' IS NULL),
                              (5, 'employee_rate_code', q.v ->> 'rate_code' IS NULL)) AS m(ord, code, bad)
   WHERE m.bad;

  -- 6. Warnings (the file can still be made).
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'subject', 'company') ORDER BY m.ord), '[]'::jsonb)
    INTO v_warnings
    FROM (VALUES (1, 'company_cnss_number', coalesce(btrim(d.cnss_number), '') = ''),
                 (2, 'company_trade_register', coalesce(btrim(d.trade_register), '') = ''),
                 (3, 'company_professional_tax', coalesce(btrim(d.professional_tax), '') = '')) AS m(ord, code, bad)
   WHERE m.bad;
  SELECT v_warnings || coalesce(jsonb_agg(jsonb_build_object('code', 'employee_cnss_number', 'subject', 'employee',
           'id', q.v ->> 'employee_id', 'name', q.v ->> 'display_name') ORDER BY q.n), '[]'::jsonb)
    INTO v_warnings
    FROM jsonb_array_elements(v_people) WITH ORDINALITY AS q(v, n)
   WHERE q.v ->> 'cnss_number' IS NULL;
  -- periode above a full year (312 declared days = 26 x 12): the CNSS days look wrong; the file can still be made.
  SELECT v_warnings || coalesce(jsonb_agg(jsonb_build_object('code', 'employee_days_over', 'subject', 'employee',
           'id', q.v ->> 'employee_id', 'name', q.v ->> 'display_name') ORDER BY q.n), '[]'::jsonb)
    INTO v_warnings
    FROM jsonb_array_elements(v_people) WITH ORDINALITY AS q(v, n)
   WHERE (q.v ->> 'days')::integer > 312;
  SELECT jsonb_agg(DISTINCT r.month ORDER BY r.month) INTO v_months
    FROM public.pay_runs r WHERE r.company_id = c AND r.year = p_year AND r.status IN ('brouillon', 'verifie');
  IF v_months IS NOT NULL THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'runs_not_posted', 'subject', 'payroll', 'months', v_months));
  END IF;
  SELECT jsonb_agg(u.month ORDER BY u.month) INTO v_months
    FROM app._dts_ir_due(p_year) u
   WHERE u.payslips_centimes + u.occasional_centimes > 0
     AND NOT EXISTS (SELECT 1 FROM public.payroll_ir_remittances r
                      WHERE r.company_id = c AND r.year = p_year AND r.month = u.month AND r.status = 'valide');
  IF v_months IS NOT NULL THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'ir_payment_missing', 'subject', 'payroll', 'months', v_months));
  END IF;
  SELECT jsonb_agg(u.month ORDER BY u.month) INTO v_months
    FROM app._dts_ir_due(p_year) u
    JOIN (SELECT r.month, sum(r.principal_centimes) AS paid, count(*) AS n FROM public.payroll_ir_remittances r
           WHERE r.company_id = c AND r.year = p_year AND r.status = 'valide' GROUP BY r.month) pd ON pd.month = u.month
   -- 1637: each payment is rounded up to the dirham (CGI art. 167): under one dirham more per payment is not a difference.
   WHERE pd.paid < u.payslips_centimes + u.occasional_centimes
      OR pd.paid >= u.payslips_centimes + u.occasional_centimes + 100 * pd.n;
  IF v_months IS NOT NULL THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'ir_payment_differs', 'subject', 'payroll', 'months', v_months));
  END IF;
  IF jsonb_array_length(v_people) = 0 AND jsonb_array_length(v_occasional) = 0 THEN
    v_warnings := v_warnings || jsonb_build_array(jsonb_build_object('code', 'nothing_paid', 'subject', 'payroll'));
  END IF;

  RETURN jsonb_build_object(
    'year', p_year,
    'dts_version', '5.1',
    'declarant', jsonb_build_object(
      'tax_id', nullif(btrim(d.tax_id), ''), 'legal_name', nullif(btrim(d.legal_name), ''), 'natural_person', v_natural,
      'last_name', x.owner_last_name, 'first_name', x.owner_first_name, 'id_doc_type', x.owner_id_doc_type,
      'id_number', x.owner_id_number, 'commune_code', x.commune_code,
      'address', nullif(concat_ws(', ', nullif(btrim(d.address), ''), nullif(btrim(d.city), '')), ''),
      'cnss_number', nullif(btrim(d.cnss_number), ''), 'trade_register', nullif(btrim(d.trade_register), ''),
      'professional_tax', nullif(btrim(d.professional_tax), ''), 'phone', nullif(btrim(d.phone), ''), 'fax', x.fax,
      'email', nullif(btrim(d.email), '')),
    -- effectifTotal: everyone paid as permanent staff during the year (= nbrPersoPermanent, as in the file Simpl-IR
    -- accepted, 2026-12-02); not the headcount at 31 December (the 1111 reading), not the occasional payees.
    'headcount', jsonb_build_object('permanent', jsonb_array_length(v_people), 'occasional', jsonb_array_length(v_occasional),
      'trainees', 0, 'total', jsonb_array_length(v_people)),
    'people', v_people,
    'occasional', v_occasional,
    'payments', v_payments,
    'totals', jsonb_build_object('permanent', v_pp, 'occasional', v_po,
      'paid_centimes', (v_pp ->> 'gross_centimes')::bigint + (v_po ->> 'gross_centimes')::bigint),
    'check', v_check,
    'missing', v_missing,
    'warnings', v_warnings);
END $$;

ALTER FUNCTION app.payroll_dts_year(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_dts_year(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_dts_year(integer) TO app_user;
