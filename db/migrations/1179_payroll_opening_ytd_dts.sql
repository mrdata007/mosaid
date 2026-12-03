-- MONEY. Payroll: the état 9421 covers the whole year when Mosaid payroll started after January (Ali, 2026-12-02;
-- Fable's design): the opening year to date (1177) is a row of the year like a payslip.
-- Restated (copied from the migration APPLIED LAST that defines it; changes marked OPENING):
--   app.payroll_dts_year(integer)  1145_payroll_dts_real_format.sql:16
-- Helpers used as they are: app._dts_natural_person and app._dts_ir_due 1110, app.legal_parameter 0951,
-- app._payroll_guard 0952. app.payroll_dts_file (1111) calls this function by name and is unchanged.
--   * OPENING-1: each person's current opening row of the year (kind 'amounts') joins the posted payslips: gross,
--     taxable gross, frais pro, net taxable, IR, declared days (periode), the deductible retirement (its CIMR share,
--     within the contributions, as for a payslip), the exempt amounts by code (transport NAT_ELEM_EXO_5, panier _14,
--     representation _9, other and the unnamed rest _25). A person paid only before Mosaid (an opening row, no
--     payslip) is declared too: dependents from the pay facts in effect at 31 December, the frais pro rate from the
--     opening figures (the annualised taxable gross against the year's threshold, as the engine).
--   * OPENING-2: 'payslips' counts the opening row as one row, and 'check' reads the same rows straight from
--     payslips + payroll_opening_ytd (they still agree; api/src/payroll/dts-xml.ts checkDtsYear). New per person:
--     opening_months (0 without a row); new in check: opening_rows.
--   * The IR payments recap and its warnings stay Mosaid's months only (the opening IR was paid by the earlier
--     payroll; app._dts_ir_due unchanged).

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
