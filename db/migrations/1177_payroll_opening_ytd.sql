-- MONEY + personal pay data. Payroll: a company can start Mosaid payroll in any month (Ali, 2026-12-02; Fable's design).
-- The "opening year to date" (reprise des cumuls): per employee and fiscal year, what was paid and withheld before the
-- employee's first Mosaid payslip of that year, as RH reads it from the earlier payslips (another software, a
-- fiduciaire). 1178 adds it to the year to date the run hands the engine and adds the run guard; 1179 adds it to the
-- état 9421. No ledger posting, no bank file, no CNSS monthly declaration ever comes from an opening row.
--
--   * One CURRENT row per employee and year: the highest version. Append-only (no update, no delete, every role): a
--     correction is a new version, signed like the first (entered_by, entered_at).
--   * kind 'amounts' = the cumulative figures (integer centimes); kind 'none' = RH ticked "no earlier pay this year"
--     for that person (every figure 0), which also satisfies the run guard (opening_ytd_missing, 1178).
--   * LOCKED once any payslip of that employee for that year is posted (payslips.status = 'valide'): the set functions
--     refuse (opening_ytd_locked). A posted run that is reversed (its payslips annule) opens it again, as the month
--     has to be redone anyway.
--   * Figures (CGI art. 59, 73; état 9421): months_paid (1-11), gross (all gains, exempt included), gross taxable,
--     frais professionnels, net taxable, IR withheld, CNSS declared days, the family reductions actually deducted since
--     January as the last earlier payslip shows them (Ali's review, 2026-12-03: 1 person, 6 months = 300,00; the run
--     converts them x 12 to the engine's annual form, 1178), and for the 9421 the exempt
--     amounts per exempt code (transport, panier, representation; 'other' = NAT_ELEM_EXO_25) and the employee shares
--     (CNSS, AMO, CIMR, health insurance).
--
-- Payroll table rules (0952-0959, 1110): owner app_owner, RLS ENABLED and FORCED, nothing granted to PUBLIC / app_user,
-- one policy TO app_owner with the company, a payroll right, the company switch and NOT app._payroll_ai_channel();
-- every function starts with app._payroll_guard (AI wall, switch, right); row audit masked, audit rows behind
-- payroll.view. Rights (reused, no new code): read payroll.view; enter payroll.prepare (owner and the rh template).

CREATE TABLE public.payroll_opening_ytd (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  version integer NOT NULL CHECK (version >= 1),
  kind text NOT NULL CHECK (kind IN ('amounts', 'none')),
  months_paid smallint NOT NULL CHECK (months_paid BETWEEN 0 AND 11),
  gross_centimes bigint NOT NULL CHECK (gross_centimes BETWEEN 0 AND 100000000000),
  gross_taxable_centimes bigint NOT NULL CHECK (gross_taxable_centimes BETWEEN 0 AND 100000000000),
  frais_pro_centimes bigint NOT NULL CHECK (frais_pro_centimes BETWEEN 0 AND 100000000000),
  net_taxable_centimes bigint NOT NULL CHECK (net_taxable_centimes BETWEEN 0 AND 100000000000),
  ir_centimes bigint NOT NULL CHECK (ir_centimes BETWEEN 0 AND 100000000000),
  days_declared integer NOT NULL CHECK (days_declared BETWEEN 0 AND 286),
  family_deducted_centimes bigint NOT NULL CHECK (family_deducted_centimes BETWEEN 0 AND 100000000000),
  -- {"transport": n, "panier": n, "representation": n, "other": n}: whole centimes above 0, any subset.
  exempt jsonb NOT NULL DEFAULT '{}'::jsonb,
  cnss_employee_centimes bigint NOT NULL CHECK (cnss_employee_centimes BETWEEN 0 AND 100000000000),
  amo_employee_centimes bigint NOT NULL CHECK (amo_employee_centimes BETWEEN 0 AND 100000000000),
  cimr_employee_centimes bigint NOT NULL CHECK (cimr_employee_centimes BETWEEN 0 AND 100000000000),
  insurance_employee_centimes bigint NOT NULL CHECK (insurance_employee_centimes BETWEEN 0 AND 100000000000),
  note text CHECK (note = btrim(note) AND char_length(note) BETWEEN 1 AND 300),
  entered_by uuid NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, employee_id, year, version),
  FOREIGN KEY (company_id, employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, entered_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (jsonb_typeof(exempt) = 'object'),
  -- "No earlier pay": nothing at all.
  CHECK (kind <> 'none' OR (months_paid = 0 AND gross_centimes = 0 AND gross_taxable_centimes = 0 AND frais_pro_centimes = 0
         AND net_taxable_centimes = 0 AND ir_centimes = 0 AND days_declared = 0 AND family_deducted_centimes = 0
         AND exempt = '{}'::jsonb AND cnss_employee_centimes = 0 AND amo_employee_centimes = 0 AND cimr_employee_centimes = 0
         AND insurance_employee_centimes = 0)),
  -- Amounts: at least one month; the taxable gross within the gross; frais pro and net taxable within the taxable gross;
  -- at most 26 declared days a month (the CNSS month).
  CHECK (kind <> 'amounts' OR (months_paid >= 1 AND gross_taxable_centimes <= gross_centimes
         AND frais_pro_centimes + net_taxable_centimes <= gross_taxable_centimes AND days_declared <= 26 * months_paid))
);
CREATE INDEX payroll_opening_ytd_year ON public.payroll_opening_ytd (company_id, year, employee_id, version DESC);
ALTER TABLE public.payroll_opening_ytd OWNER TO app_owner;
ALTER TABLE public.payroll_opening_ytd ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payroll_opening_ytd FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_opening_ytd_company ON public.payroll_opening_ytd FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.prepare'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.payroll_opening_ytd FROM PUBLIC, app_user;
-- Append-only for every role (the migration login included): a correction is a new version.
CREATE TRIGGER payroll_opening_ytd_immutable BEFORE UPDATE OR DELETE ON public.payroll_opening_ytd
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER payroll_opening_ytd_no_truncate BEFORE TRUNCATE ON public.payroll_opening_ytd
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payroll_opening_ytd
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('gross_centimes', 'gross_taxable_centimes', 'frais_pro_centimes',
    'net_taxable_centimes', 'ir_centimes', 'family_deducted_centimes', 'exempt', 'cnss_employee_centimes',
    'amo_employee_centimes', 'cimr_employee_centimes', 'insurance_employee_centimes', 'note');

INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('payroll_opening_ytd', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- The current row of a person's year (highest version), for the run (1178) and the 9421 (1179). NULL when none.
-- Internal: no grant; callers have passed app._payroll_guard / app._payroll_wall.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._payroll_opening_ytd(p_company uuid, p_employee uuid, p_year integer) RETURNS public.payroll_opening_ytd
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  o public.payroll_opening_ytd%ROWTYPE;
BEGIN
  -- Every function that names a payroll table refuses an AI channel first (0950), internal ones included.
  PERFORM app._payroll_wall();
  SELECT x.* INTO o FROM public.payroll_opening_ytd x
   WHERE x.company_id = p_company AND x.employee_id = p_employee AND x.year = p_year
   ORDER BY x.version DESC
   LIMIT 1;
  RETURN o;
END $$;
ALTER FUNCTION app._payroll_opening_ytd(uuid, uuid, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_opening_ytd(uuid, uuid, integer) FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- Writing a version (shared by the two entry points). Locks the employee, then the year's open runs (the order of the
-- pay terms writers, 0958; posting locks only its run), so a run being posted either sees the new row in its freshness
-- check (0958 app._payroll_run_fresh: the inputs changed, the post refuses) or has posted first and the row is refused.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._payroll_opening_ytd_write(p_employee uuid, p_year integer, p_kind text, p_v jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v uuid;
  v_version integer;
  v_exempt jsonb := coalesce(p_v -> 'exempt', '{}'::jsonb);
  v_exempt_sum numeric := 0;
  k text;
  n numeric;
  v_note text := nullif(btrim(coalesce(p_v ->> 'note', '')), '');
  v_m numeric;              -- Fable S2-1: months paid
  v_fam jsonb;              -- the year's payroll.family_reduction row (at 31 December)
  v_fp jsonb;               -- the year's payroll.professional_expenses row
  v_top numeric;            -- the top rate of the year's payroll.ir_brackets (basis points)
BEGIN
  PERFORM app._payroll_wall();
  PERFORM 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM 1 FROM public.pay_runs r
   WHERE r.company_id = c AND r.year = p_year AND r.status IN ('brouillon', 'verifie')
   ORDER BY r.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.payslips p
              WHERE p.company_id = c AND p.employee_id = p_employee AND p.year = p_year AND p.status = 'valide') THEN
    RAISE EXCEPTION 'opening_ytd_locked';
  END IF;
  IF p_kind = 'amounts' THEN
    -- Every figure present, a whole number of centimes (days: whole days).
    FOREACH k IN ARRAY ARRAY['months_paid', 'gross_centimes', 'gross_taxable_centimes', 'frais_pro_centimes',
        'net_taxable_centimes', 'ir_centimes', 'days_declared', 'family_deducted_centimes', 'cnss_employee_centimes',
        'amo_employee_centimes', 'cimr_employee_centimes', 'insurance_employee_centimes'] LOOP
      IF jsonb_typeof(p_v -> k) IS DISTINCT FROM 'number' OR (p_v ->> k)::numeric <> trunc((p_v ->> k)::numeric)
         OR (p_v ->> k)::numeric < 0 THEN
        RAISE EXCEPTION 'invalid_input' USING DETAIL = k;
      END IF;
    END LOOP;
    -- The taxable gross within the gross (the table checks it too; said first, before the exempt part is read).
    IF (p_v ->> 'gross_taxable_centimes')::numeric > (p_v ->> 'gross_centimes')::numeric THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'gross_taxable_centimes';
    END IF;
    IF jsonb_typeof(v_exempt) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'exempt';
    END IF;
    FOR k IN SELECT x FROM jsonb_object_keys(v_exempt) x LOOP
      IF k NOT IN ('transport', 'panier', 'representation', 'other') OR jsonb_typeof(v_exempt -> k) <> 'number' THEN
        RAISE EXCEPTION 'invalid_input' USING DETAIL = 'exempt';
      END IF;
      n := (v_exempt ->> k)::numeric;
      IF n <> trunc(n) OR n < 0 THEN
        RAISE EXCEPTION 'invalid_input' USING DETAIL = 'exempt';
      END IF;
      v_exempt_sum := v_exempt_sum + n;
    END LOOP;
    -- Zero amounts are left out (the 9421 lists only what is above 0).
    v_exempt := coalesce((SELECT jsonb_object_agg(x.key, x.value) FROM jsonb_each(v_exempt) x WHERE x.value <> '0'::jsonb), '{}'::jsonb);
    -- The exempt amounts named by code are part of the gross outside the taxable gross; the rest of that part is
    -- NAT_ELEM_EXO_25 in the 9421, as for a payslip.
    IF v_exempt_sum > (p_v ->> 'gross_centimes')::numeric - (p_v ->> 'gross_taxable_centimes')::numeric THEN
      RAISE EXCEPTION 'opening_ytd_exempt_over';
    END IF;
    -- Fable S2-1 (review of #305): plausibility bounds, so a typing mistake (one zero too many) cannot become a wrong
    -- IR all year or a December refund. The year's legal rows are read at 31 December (parameter_missing without them).
    v_m := (p_v ->> 'months_paid')::numeric;
    v_fam := (app.legal_parameter('payroll.family_reduction', make_date(p_year, 12, 31))).value;
    v_fp := (app.legal_parameter('payroll.professional_expenses', make_date(p_year, 12, 31))).value;
    SELECT max((b ->> 'rate_bp')::numeric) INTO v_top
      FROM jsonb_array_elements((app.legal_parameter('payroll.ir_brackets', make_date(p_year, 12, 31))).value -> 'bands') b;
    -- 1. Family reductions deducted: at most the annual cap a month (6 people, 3 600,00 a year in 2026) x months / 12.
    IF (p_v ->> 'family_deducted_centimes')::numeric > v_m * (v_fam ->> 'annual_cap_centimes')::numeric / 12 THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'family_deducted_centimes';
    END IF;
    -- 2. Frais professionnels: at most the annual cap x months / 12, one centime a month more for a payroll that rounds
    --    2 916,67.
    IF (p_v ->> 'frais_pro_centimes')::numeric > ceil((v_fp ->> 'annual_cap_centimes')::numeric * v_m / 12.0) + v_m THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'frais_pro_centimes';
    END IF;
    -- 3. What the 9421 declares as deductions (taxable gross - frais pro - net taxable) cannot exceed the contributions
    --    typed (CNSS + AMO + CIMR + insurance).
    IF (p_v ->> 'gross_taxable_centimes')::numeric - (p_v ->> 'frais_pro_centimes')::numeric - (p_v ->> 'net_taxable_centimes')::numeric
       > (p_v ->> 'cnss_employee_centimes')::numeric + (p_v ->> 'amo_employee_centimes')::numeric
         + (p_v ->> 'cimr_employee_centimes')::numeric + (p_v ->> 'insurance_employee_centimes')::numeric THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'deductions_over_contributions';
    END IF;
    -- 4. IR withheld: at most the net taxable x the top rate of the barème.
    IF (p_v ->> 'ir_centimes')::numeric > (p_v ->> 'net_taxable_centimes')::numeric * v_top / 10000 THEN
      RAISE EXCEPTION 'invalid_input' USING DETAIL = 'ir_centimes';
    END IF;
  END IF;
  SELECT coalesce(max(o.version), 0) + 1 INTO v_version FROM public.payroll_opening_ytd o
   WHERE o.company_id = c AND o.employee_id = p_employee AND o.year = p_year;
  BEGIN
    INSERT INTO public.payroll_opening_ytd AS o (company_id, employee_id, year, version, kind, months_paid, gross_centimes,
        gross_taxable_centimes, frais_pro_centimes, net_taxable_centimes, ir_centimes, days_declared, family_deducted_centimes,
        exempt, cnss_employee_centimes, amo_employee_centimes, cimr_employee_centimes, insurance_employee_centimes, note,
        entered_by)
    SELECT c, p_employee, p_year, v_version, p_kind,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'months_paid')::smallint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'gross_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'gross_taxable_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'frais_pro_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'net_taxable_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'ir_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'days_declared')::integer ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'family_deducted_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN v_exempt ELSE '{}'::jsonb END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'cnss_employee_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'amo_employee_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'cimr_employee_centimes')::bigint ELSE 0 END,
           CASE WHEN p_kind = 'amounts' THEN (p_v ->> 'insurance_employee_centimes')::bigint ELSE 0 END,
           v_note, app.current_user_id()
    RETURNING o.id INTO v;
  EXCEPTION
    WHEN check_violation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
    WHEN unique_violation THEN RAISE EXCEPTION 'value_changed';
  END;
  RETURN v;
END $$;
ALTER FUNCTION app._payroll_opening_ytd_write(uuid, integer, text, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._payroll_opening_ytd_write(uuid, integer, text, jsonb) FROM PUBLIC, app_user;

-- The cumulative figures (a new version). p_values: months_paid, gross_centimes, gross_taxable_centimes,
-- frais_pro_centimes, net_taxable_centimes, ir_centimes, days_declared, family_deducted_centimes, exempt {code: n},
-- cnss_employee_centimes, amo_employee_centimes, cimr_employee_centimes, insurance_employee_centimes, note.
CREATE FUNCTION app.payroll_opening_ytd_set_once(p_event uuid, p_employee uuid, p_year integer, p_values jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  k CONSTANT text := 'payroll_opening_ytd_set';
  h text;
  v uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_employee IS NULL OR p_year IS NULL OR p_year < 2000 OR p_year > 2100 OR jsonb_typeof(p_values) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_employee, p_year, p_values)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  v := app._payroll_opening_ytd_write(p_employee, p_year, 'amounts', p_values);
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- "No earlier pay this year" for that person (a new version, every figure 0).
CREATE FUNCTION app.payroll_opening_ytd_none_once(p_event uuid, p_employee uuid, p_year integer, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  k CONSTANT text := 'payroll_opening_ytd_none';
  h text;
  v uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_employee IS NULL OR p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_employee, p_year, p_note)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  v := app._payroll_opening_ytd_write(p_employee, p_year, 'none', jsonb_build_object('note', p_note));
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- The year's people: everyone on the payroll that year (pay terms in effect on or before 31 December, not left before
-- 1 January), with the current row, whether it is locked, and the state the screen shows:
--   entered  an amounts row;            none     "no earlier pay" ticked;
--   locked   no row and a payslip of the year already posted (Mosaid had the person from an earlier month);
--   missing  no row, nothing posted, employed before the current month (before December for a past year; hired in
--            any year, or no hiring date): the first run after January will refuse him (opening_ytd_missing, 1178);
--   not_needed  hired this month or later (or the year is still in January): nothing earlier to take over.
CREATE FUNCTION app.payroll_opening_ytd_list(p_year integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  v_start date;
  v_end date;
  v_cut date;
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_year IS NULL OR p_year < 2000 OR p_year > 2100 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  v_start := make_date(p_year, 1, 1);
  v_end := make_date(p_year, 12, 31);
  -- The month the next run is for: this month in the current year, December for a past year, January for a later one.
  v_cut := CASE WHEN p_year = extract(year FROM current_date)::int THEN date_trunc('month', current_date)::date
                WHEN p_year < extract(year FROM current_date)::int THEN make_date(p_year, 12, 1)
                ELSE v_start END;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'employee_id', e.id, 'display_name', e.display_name, 'id_number', e.id_number, 'cnss_number', e.cnss_number,
             'hired_on', e.hired_on, 'left_on', e.left_on, 'locked', x.posted,
             'state', CASE WHEN o.kind = 'amounts' THEN 'entered' WHEN o.kind = 'none' THEN 'none'
                           WHEN x.posted THEN 'locked'
                           WHEN v_cut > v_start AND (e.hired_on IS NULL OR e.hired_on < v_cut) THEN 'missing'
                           ELSE 'not_needed' END,
             'opening', CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object(
               'id', o.id, 'version', o.version, 'kind', o.kind, 'months_paid', o.months_paid,
               'gross_centimes', o.gross_centimes, 'gross_taxable_centimes', o.gross_taxable_centimes,
               'frais_pro_centimes', o.frais_pro_centimes, 'net_taxable_centimes', o.net_taxable_centimes,
               'ir_centimes', o.ir_centimes, 'days_declared', o.days_declared,
               'family_deducted_centimes', o.family_deducted_centimes, 'exempt', o.exempt,
               'cnss_employee_centimes', o.cnss_employee_centimes, 'amo_employee_centimes', o.amo_employee_centimes,
               'cimr_employee_centimes', o.cimr_employee_centimes, 'insurance_employee_centimes', o.insurance_employee_centimes,
               'note', o.note, 'entered_at', o.entered_at,
               'entered_by_name', (SELECT u.display_name FROM public.users u WHERE u.id = o.entered_by)) END)
           ORDER BY lower(e.display_name), e.id)
      FROM public.employees e
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.payslips p
                                          WHERE p.company_id = c AND p.employee_id = e.id AND p.year = p_year
                                            AND p.status = 'valide') AS posted) x
      LEFT JOIN LATERAL (SELECT y.* FROM public.payroll_opening_ytd y
                          WHERE y.company_id = c AND y.employee_id = e.id AND y.year = p_year
                          ORDER BY y.version DESC LIMIT 1) o ON true
     WHERE e.company_id = c
       AND (e.hired_on IS NULL OR e.hired_on <= v_end) AND (e.left_on IS NULL OR e.left_on >= v_start)
       AND (o.id IS NOT NULL OR x.posted
            OR EXISTS (SELECT 1 FROM public.employee_pay_terms t
                        WHERE t.company_id = c AND t.employee_id = e.id AND t.valid_from <= v_end))), '[]'::jsonb);
END $$;

-- "No earlier pay" for every person listed (the screen's people still to enter), in one call (lead decision on #305):
-- one signed 'none' row each (version 1). A person who already has a row (amounts or none) or a posted payslip of the
-- year is left as he is (never overwritten). Every id must be an employee of the company (not_found otherwise). Locks
-- the listed employees in id order, then the year's open runs (the pay terms writers' order). Returns the event id.
-- payroll.prepare, as the single entry (no payroll.manage right exists; the owner and RH hold payroll.prepare).
CREATE FUNCTION app.payroll_opening_ytd_none_all_once(p_event uuid, p_year integer, p_employees uuid[], p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'payroll_opening_ytd_none_all';
  h text;
  v uuid;
  v_ids uuid[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_found integer;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_event IS NULL OR p_year IS NULL OR p_year < 2000 OR p_year > 2100 OR p_employees IS NULL
     OR cardinality(p_employees) = 0 OR cardinality(p_employees) > 2000 OR array_position(p_employees, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT array_agg(DISTINCT x ORDER BY x) INTO v_ids FROM unnest(p_employees) x;
  h := encode(sha256(convert_to(jsonb_build_array(p_year, to_jsonb(v_ids), v_note)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT count(*) INTO v_found FROM (SELECT 1 FROM public.employees e
                                      WHERE e.company_id = c AND e.id = ANY (v_ids) ORDER BY e.id FOR UPDATE) z;
  IF v_found <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM 1 FROM public.pay_runs r
   WHERE r.company_id = c AND r.year = p_year AND r.status IN ('brouillon', 'verifie')
   ORDER BY r.id FOR UPDATE;
  INSERT INTO public.payroll_opening_ytd (company_id, employee_id, year, version, kind, months_paid, gross_centimes,
      gross_taxable_centimes, frais_pro_centimes, net_taxable_centimes, ir_centimes, days_declared, family_deducted_centimes,
      exempt, cnss_employee_centimes, amo_employee_centimes, cimr_employee_centimes, insurance_employee_centimes, note,
      entered_by)
  SELECT c, x, p_year, 1, 'none', 0, 0, 0, 0, 0, 0, 0, 0, '{}'::jsonb, 0, 0, 0, 0, v_note, app.current_user_id()
    FROM unnest(v_ids) x
   WHERE NOT EXISTS (SELECT 1 FROM public.payroll_opening_ytd o WHERE o.company_id = c AND o.employee_id = x AND o.year = p_year)
     AND NOT EXISTS (SELECT 1 FROM public.payslips p
                      WHERE p.company_id = c AND p.employee_id = x AND p.year = p_year AND p.status = 'valide')
   ORDER BY x;
  RETURN app._event_end(p_event, k, h, p_event);
END $$;

ALTER FUNCTION app.payroll_opening_ytd_none_all_once(uuid, integer, uuid[], text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_opening_ytd_none_all_once(uuid, integer, uuid[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_opening_ytd_none_all_once(uuid, integer, uuid[], text) TO app_user;
ALTER FUNCTION app.payroll_opening_ytd_set_once(uuid, uuid, integer, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.payroll_opening_ytd_none_once(uuid, uuid, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_opening_ytd_list(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_opening_ytd_set_once(uuid, uuid, integer, jsonb),
  app.payroll_opening_ytd_none_once(uuid, uuid, integer, text), app.payroll_opening_ytd_list(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_opening_ytd_set_once(uuid, uuid, integer, jsonb),
  app.payroll_opening_ytd_none_once(uuid, uuid, integer, text), app.payroll_opening_ytd_list(integer) TO app_user;
