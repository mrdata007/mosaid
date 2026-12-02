-- Payroll C11: the annual salary declaration (DGI état 9421, Simpl-IR EDI v5.1) of a year, from POSTED payroll only.
-- MONEY. One new read, app.payroll_dts_year(year) (payroll.declare), answering everything the file needs as integer
-- centimes, plus what is missing (blocking, named) and what looks wrong (warnings). The API writes the XML from it
-- (api/src/payroll/dts-xml.ts) and refuses while anything is missing; nothing is computed there but the format.
--
-- WHICH PAYSLIPS (spec open point 6, builder choice): the payslips of the year's pay months (payslips.year), status
-- valide, of a run that is valide (a reversed run's payslips are annule). Runs still in brouillon / verifie are named in
-- a warning, never counted. Occasional payments (1030): confirmed (valide), by payment date in the year.
--
-- COLUMNS OF THE PERMANENT STAFF TABLE, per person, year sums of the payslips (spec open point 4: the DGI gives column
-- names only; these are Mosaid's reading, to check with the first accepted file):
--   mtBrutTraitementSalaire = Σ gross_centimes (the payslip gross: every gain, exempt allowances included; refunds out)
--   mtExonere               = Σ (gross - gross_taxable): the IR-exempt part of allowances and the gains outside the IR
--                             base; one listElementsExonere row per DTS nature code, the rows add up to mtExonere
--   mtIndemnite, mtAvantages, mtEcheances = 0 (no professional-expense allowance, benefit in kind or housing-loan
--                             deduction exists in the engine yet; the engine's net taxable has none of them)
--   mtRevenuBrutImposable   = Σ gross_taxable_centimes  (= brut - exonéré)
--   mtFraisProfess          = Σ frais_pro_centimes
--   mtCotisationAssur       = Σ per payslip min(deductible contributions, CNSS employee + CIMR deductible)
--   mtAutresRetenues        = Σ per payslip the rest of the deductible contributions (AMO, health insurance)
--                             where deductible contributions = gross_taxable - frais_pro - net_taxable (exact)
--   mtTotalDeduction        = frais + cotisations + autres + échéances (the Annexe 1 formula)
--   mtRevenuNetImposable    = Σ net_taxable_centimes    (= brut imposable - total déductions, exact)
--   irPreleve               = Σ ir_centimes (December's C7 regularisation included)
--   periode                 = calendar days of the months paid, inside the hire and leaving dates
--   nbrReductions           = the count (0..maximum_people of payroll.family_reduction) on the last payslip
--   refTaux                 = the frais-pro rate of the last payslip (the year to date: 0973 C7): 3500 -> TPP.35.2009,
--                             2500 -> TPP.25.2009; any other rate blocks (employee_rate_code)
--   refSituationFamiliale   = employee_pay_facts.marital_status in effect at 31 December (C/M/D/V in the API)
-- Exempt engine codes -> DTS nature (Annexe 2 §3): transport -> NAT_ELEM_EXO_5 (urban perimeter), panier ->
-- NAT_ELEM_EXO_14, representation -> NAT_ELEM_EXO_9, any other code and the gains outside the IR base ->
-- NAT_ELEM_EXO_25 (autres éléments).
--
-- New functions only: app.payroll_dts_year, app.payroll_dts_file (the year + the export trace, payroll_dts_exports). Helpers used as they are: app._dts_natural_person, app._dts_ir_due (1110),
-- app.legal_parameter (0951), app._payroll_guard (0952).

CREATE FUNCTION app.payroll_dts_year(p_year integer) RETURNS jsonb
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

  -- The family reduction cap of the year (a legal row, not a constant): read only when someone was paid.
  IF EXISTS (SELECT 1 FROM public.payslips p JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
              WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide') THEN
    v_max := ((app.legal_parameter('payroll.family_reduction', v_to)).value ->> 'maximum_people')::integer;
  END IF;

  -- 1. The permanent staff: one row per employee with a posted payslip in the year.
  WITH slips AS (
    SELECT p.id, p.run_id, p.employee_id, p.month, p.created_at, p.dependents,
           p.gross_centimes AS gross, (p.totals ->> 'gross_taxable_centimes')::bigint AS gross_taxable,
           (p.totals ->> 'frais_pro_centimes')::bigint AS frais_pro, p.net_taxable_centimes AS net_taxable, p.ir_centimes AS ir,
           coalesce((p.totals ->> 'cnss_employee_centimes')::bigint, 0)
             + coalesce((p.totals ->> 'cimr_deductible_centimes')::bigint, 0) AS retirement_cap,
           (p.totals ->> 'frais_pro_rate_bp')::numeric AS fp_rate
      FROM public.payslips p
      JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
     WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide'
  ), split AS (
    SELECT s.*, greatest(least(s.gross_taxable - s.frais_pro - s.net_taxable, s.retirement_cap), 0) AS retirement,
           s.gross_taxable - s.frais_pro - s.net_taxable AS contributions
      FROM slips s
  ), per AS (
    SELECT s.employee_id, count(*)::integer AS payslips, sum(s.gross)::bigint AS gross,
           sum(s.gross_taxable)::bigint AS gross_taxable, sum(s.frais_pro)::bigint AS frais_pro,
           sum(s.retirement)::bigint AS retirement, sum(s.contributions - s.retirement)::bigint AS other,
           sum(s.net_taxable)::bigint AS net_taxable, sum(s.ir)::bigint AS ir
      FROM split s GROUP BY s.employee_id
  ), last_slip AS (
    SELECT DISTINCT ON (s.employee_id) s.employee_id, s.dependents, s.fp_rate
      FROM slips s ORDER BY s.employee_id, s.month DESC, s.created_at DESC, s.id
  ), days AS (
    SELECT m.employee_id,
           sum(greatest(least((make_date(p_year, m.month, 1) + interval '1 month' - interval '1 day')::date, coalesce(e.left_on, v_to))
                        - greatest(make_date(p_year, m.month, 1), coalesce(e.hired_on, v_from)) + 1, 0))::integer AS days
      FROM (SELECT DISTINCT s.employee_id, s.month FROM slips s) m
      JOIN public.employees e ON e.company_id = c AND e.id = m.employee_id
     GROUP BY m.employee_id
  ), exempt_lines AS (
    SELECT s.employee_id,
           CASE l ->> 'exempt_code' WHEN 'transport' THEN 'NAT_ELEM_EXO_5' WHEN 'panier' THEN 'NAT_ELEM_EXO_14'
                                    WHEN 'representation' THEN 'NAT_ELEM_EXO_9' ELSE 'NAT_ELEM_EXO_25' END AS code,
           (l ->> 'ir_exempt_centimes')::bigint AS amount
      FROM slips s
      JOIN public.pay_run_employees y ON y.company_id = c AND y.run_id = s.run_id AND y.employee_id = s.employee_id
     CROSS JOIN LATERAL jsonb_array_elements(coalesce(y.result -> 'lines', '[]'::jsonb)) AS l
     WHERE l ? 'exempt_code' AND coalesce((l ->> 'ir_exempt_centimes')::bigint, 0) <> 0
  ), exempt_rest AS (
    SELECT p.employee_id, 'NAT_ELEM_EXO_25'::text AS code,
           (p.gross - p.gross_taxable) - coalesce((SELECT sum(z.amount) FROM exempt_lines z WHERE z.employee_id = p.employee_id), 0)::bigint AS amount
      FROM per p
  ), exempt AS (
    SELECT g.employee_id,
           jsonb_agg(jsonb_build_object('code', g.code, 'centimes', g.amount) ORDER BY substring(g.code FROM '[0-9]+$')::integer) AS rows
      FROM (SELECT u.employee_id, u.code, sum(u.amount)::bigint AS amount
              FROM (SELECT * FROM exempt_lines UNION ALL SELECT * FROM exempt_rest) u
             GROUP BY u.employee_id, u.code) g
     WHERE g.amount <> 0
     GROUP BY g.employee_id
  ), facts AS (
    SELECT DISTINCT ON (f.employee_id) f.employee_id, f.marital_status, f.address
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
           'ir_centimes', p.ir, 'dependents', ls.dependents, 'reductions', least(ls.dependents, v_max),
           'marital_status', f.marital_status, 'frais_pro_rate_bp', ls.fp_rate,
           'rate_code', CASE ls.fp_rate WHEN 3500 THEN 'TPP.35.2009' WHEN 2500 THEN 'TPP.25.2009' END,
           'exempt', coalesce(ex.rows, '[]'::jsonb))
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
  SELECT jsonb_build_object('payslips', count(*),
           'gross_centimes', coalesce(sum(p.gross_centimes), 0),
           'gross_taxable_centimes', coalesce(sum((p.totals ->> 'gross_taxable_centimes')::bigint), 0),
           'net_taxable_centimes', coalesce(sum(p.net_taxable_centimes), 0),
           'ir_centimes', coalesce(sum(p.ir_centimes), 0))
    INTO v_check
    FROM public.payslips p JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
   WHERE p.company_id = c AND p.year = p_year AND p.status = 'valide' AND r.status = 'valide';

  -- 5. What is missing (blocks the file), named: the company first, then each person.
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', m.code, 'subject', 'company') ORDER BY m.ord), '[]'::jsonb)
    INTO v_missing
    -- Simpl-IR refuses an IF that is not digits only ("IF 4040 4040"): such a value is named as missing (Fable #261).
    FROM (VALUES (1, 'company_tax_id', coalesce(btrim(d.tax_id), '') !~ '^[0-9]{1,15}$'),
                 (2, 'company_legal_name', NOT v_natural AND coalesce(btrim(d.legal_name), '') = ''),
                 (3, 'company_owner_name', v_natural AND x.owner_last_name IS NULL),
                 (4, 'company_owner_id', v_natural AND x.owner_id_number IS NULL),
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
    JOIN (SELECT r.month, sum(r.principal_centimes) AS paid FROM public.payroll_ir_remittances r
           WHERE r.company_id = c AND r.year = p_year AND r.status = 'valide' GROUP BY r.month) pd ON pd.month = u.month
   WHERE pd.paid <> u.payslips_centimes + u.occasional_centimes;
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
    -- effectifTotal (Annexe 1 p. 2, Fable #261): the staff present at 31 December (paid in the year and not gone before
    -- the year's end), not everyone paid in the year and not the occasional payees.
    'headcount', jsonb_build_object('permanent', jsonb_array_length(v_people), 'occasional', jsonb_array_length(v_occasional),
      'trainees', 0, 'total', (SELECT count(*) FROM jsonb_array_elements(v_people) AS q WHERE (q ->> 'present_at_year_end')::boolean)),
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

-- The file: the year as app.payroll_dts_year answers it and, when nothing is missing, one row of payroll_dts_exports (who,
-- when, year, format, people counts; no pay figure, no name) in the same transaction (Fable review #261). Called only by
-- POST /v1/payroll/dts/file through an internal op (never /v1/op). A year with something missing writes nothing.
CREATE FUNCTION app.payroll_dts_file(p_year integer, p_format text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v jsonb;
BEGIN
  PERFORM app._payroll_guard('payroll.declare');
  IF p_format IS NULL OR p_format NOT IN ('zip', 'xml') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  v := app.payroll_dts_year(p_year);
  IF jsonb_array_length(v -> 'missing') = 0 THEN
    INSERT INTO public.payroll_dts_exports (company_id, year, format, people, occasional, exported_by, device_id)
    VALUES (app.current_company_id(), p_year, p_format, jsonb_array_length(v -> 'people'), jsonb_array_length(v -> 'occasional'),
            app.current_user_id(), app.current_device_id());
  END IF;
  RETURN v;
END $$;
ALTER FUNCTION app.payroll_dts_file(integer, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_dts_file(integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_dts_file(integer, text) TO app_user;
