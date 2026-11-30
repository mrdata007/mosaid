-- Payroll C1. A signature is evidence about the exact dated 0260 row the accountant saw.
-- The original rate and its source (including the original signatures) remain append-only.
CREATE TABLE public.legal_parameter_signoffs (
  code text NOT NULL,
  valid_from date NOT NULL,
  verified_by text NOT NULL CHECK (btrim(verified_by) <> ''),
  verified_at timestamptz NOT NULL CHECK (isfinite(verified_at)),
  verified_doc text NOT NULL CHECK (btrim(verified_doc) <> ''),
  PRIMARY KEY (code, valid_from),
  FOREIGN KEY (code, valid_from) REFERENCES public.legal_parameters (code, valid_from)
);
ALTER TABLE public.legal_parameter_signoffs OWNER TO app_owner;
ALTER TABLE public.legal_parameter_signoffs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.legal_parameter_signoffs FORCE ROW LEVEL SECURITY;
CREATE POLICY legal_parameter_signoffs_owner ON public.legal_parameter_signoffs TO app_owner
  USING (true) WITH CHECK (true);
REVOKE ALL ON public.legal_parameter_signoffs FROM PUBLIC, app_user;
CREATE TRIGGER legal_parameter_signoffs_immutable
  BEFORE UPDATE OR DELETE ON public.legal_parameter_signoffs
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER legal_parameter_signoffs_no_truncate
  BEFORE TRUNCATE ON public.legal_parameter_signoffs
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- Source: 0260. Both public lookups use this function, including the existing
-- rate_unverified guard in legal_parameter_verified. Snapshot readers get the effective evidence.
CREATE OR REPLACE FUNCTION app.legal_parameter(p_code text, p_on date) RETURNS public.legal_parameters
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_parameter public.legal_parameters%ROWTYPE;
  BEGIN
    SELECT * INTO v_parameter
      FROM public.legal_parameters
      WHERE code = p_code AND daterange(valid_from, valid_to, '[]') @> p_on;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parameter_missing';
    END IF;
    IF v_parameter.verified_at IS NULL THEN
      SELECT s.verified_by, s.verified_at, s.verified_doc
        INTO v_parameter.verified_by, v_parameter.verified_at, v_parameter.verified_doc
        FROM public.legal_parameter_signoffs s
        WHERE s.code = p_code AND s.valid_from = v_parameter.valid_from;
    END IF;
    RETURN v_parameter;
  END
  $$;
ALTER FUNCTION app.legal_parameter(text, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.legal_parameter(text, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.legal_parameter(text, date) TO app_user;

-- Same admin login as 0260's CLI. An identical retry succeeds. A second, different signer,
-- document or timestamp cannot overwrite the first one, including under concurrent calls.
CREATE FUNCTION app.admin_verify_legal_parameter(
  p_code text, p_valid_from date, p_verified_by text, p_verified_at timestamptz, p_verified_doc text
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_by text;
    v_at timestamptz;
    v_doc text;
  BEGIN
    SELECT verified_by, verified_at, verified_doc INTO v_by, v_at, v_doc
      FROM public.legal_parameters WHERE code = p_code AND valid_from = p_valid_from;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'parameter_missing';
    END IF;
    IF v_at IS NULL THEN
      INSERT INTO public.legal_parameter_signoffs (code, valid_from, verified_by, verified_at, verified_doc)
        VALUES (p_code, p_valid_from, p_verified_by, p_verified_at, p_verified_doc)
        ON CONFLICT (code, valid_from) DO NOTHING;
      IF FOUND THEN
        RETURN;
      END IF;
      SELECT verified_by, verified_at, verified_doc INTO STRICT v_by, v_at, v_doc
        FROM public.legal_parameter_signoffs WHERE code = p_code AND valid_from = p_valid_from;
    END IF;
    IF (v_by, v_at, v_doc) IS DISTINCT FROM (p_verified_by, p_verified_at, p_verified_doc) THEN
      RAISE EXCEPTION 'parameter_already_verified';
    END IF;
  END
  $$;
ALTER FUNCTION app.admin_verify_legal_parameter(text, date, text, timestamptz, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.admin_verify_legal_parameter(text, date, text, timestamptz, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.admin_verify_legal_parameter(text, date, text, timestamptz, text) TO CURRENT_USER;

-- §2.1 (v1, non-agricultural). Source dates identify the edition, publication or dated rate
-- table. For the undated vendor guide the date is its read on 2026-11-30. Read all sources
-- on 2026-11-30. "confirmed" describes the published legal text;
-- ALL seeds are unsigned and cannot be posted until the accountant signs them.
-- A company’s CIMR/accident premiums, exempt ceilings, agricultural rates and unavailable
-- portal layouts have no v1 national rate. No inferred rates or 2027 carry-over.
WITH sources (id, url, source_date, source_status) AS (
  VALUES
    ('cleiss', 'https://www.cleiss.fr/docs/cotisations/maroc.html', DATE '2024-01-01', 'secondary'),
    ('cgi', 'https://www.finances.gov.ma/Publication/dgi/2025/CGI-2026-FR.pdf', DATE '2026-01-05', 'confirmed'),
    ('circular', 'https://www.finances.gov.ma/Publication/dgi/2026/NC737LF2026.pdf', DATE '2026-02-27', 'confirmed'),
    ('labour', 'https://adala.justice.gov.ma/api/uploads/2024/04/30/code%20du%20travail-1714463246806.pdf', DATE '2011-10-26', 'confirmed'),
    ('smig', 'https://fr.hespress.com/454613-salaire-minimum-lexecutif-acte-une-hausse-de-5-en-2026-dans-lagricole-et-le-non-agricole.html', DATE '2025-12-18', 'secondary'),
    ('cnss_days', 'https://easy-pointages.ma/guide-damancom-cnss', DATE '2026-11-30', 'unconfirmed'),
    ('plan', 'https://github.com/mrdata007/mosaid/blob/b04adcafaf5658320350d3a3ac3b0e4b23f9815f/docs/superpowers/specs/2026-11-30-payroll-architecture.md', DATE '2026-11-30', 'house_default')
),
parameters (code, source_id, value) AS (
  VALUES
    ('cnss_short_term', 'cleiss', '{"employee_bp":52,"employer_bp":105,"ipe_employee_bp":19,"ipe_employer_bp":38}'::jsonb),
    ('cnss_long_term', 'cleiss', '{"employee_bp":396,"employer_bp":793}'),
    ('cnss_capped', 'cleiss', '{"employee_bp":448,"employer_bp":898,"monthly_ceiling_centimes":600000}'),
    ('family_allowances', 'cleiss', '{"employer_bp":640}'),
    ('amo', 'cleiss', '{"employee_bp":226,"employer_bp":411,"employer_base_bp":226,"solidarity_bp":185}'),
    ('tfp', 'cleiss', '{"employer_bp":160}'),
    -- CGI art. 73-I. Upper limits are inclusive, null is unbounded. The fixed deductions
    -- follow by summing the preceding marginal bands. All amounts are annual centimes.
    ('ir_brackets', 'cgi', '{"bands":[
      {"up_to_centimes":4000000,"rate_bp":0,"deduction_centimes":0},
      {"up_to_centimes":6000000,"rate_bp":1000,"deduction_centimes":400000},
      {"up_to_centimes":8000000,"rate_bp":2000,"deduction_centimes":1000000},
      {"up_to_centimes":10000000,"rate_bp":3000,"deduction_centimes":1800000},
      {"up_to_centimes":18000000,"rate_bp":3400,"deduction_centimes":2200000},
      {"up_to_centimes":null,"rate_bp":3700,"deduction_centimes":2740000}]}'),
    -- CGI arts. 59-I-A, 59-II/III and 28-III. The 50% limit is on deductibility, not a contribution rate.
    ('professional_expenses', 'cgi', '{"annual_threshold_centimes":7800000,"lower_income_bp":3500,"higher_income_bp":2500,"annual_cap_centimes":3500000}'),
    ('deductible_contributions', 'cgi', '{"employee_cnss":true,"employee_amo":true,"qualifying_retirement":true}'),
    ('cimr_deduction', 'circular', '{"net_taxable_salary_cap_bp":5000}'),
    -- CGI art. 74 and DGI circular 737 §II-1; the age condition is waived for a qualifying disability.
    ('family_reduction', 'cgi', '{"annual_per_person_centimes":60000,"annual_cap_centimes":360000,"maximum_people":6,
      "child_max_age":27,"qualifying_disability_waives_age_limit":true,"child_annual_income_limit_centimes":4000000,"effective_months_after_change":1}'),
    -- Code du travail arts. 350/353, 201/202, 184.
    ('seniority', 'labour', '{"bands":[{"years":2,"rate_bp":500},{"years":5,"rate_bp":1000},
      {"years":12,"rate_bp":1500},{"years":20,"rate_bp":2000},{"years":25,"rate_bp":2500}]}'),
    ('overtime', 'labour', '{"day_start_hour":6,"night_start_hour":21,"day_bp":2500,"night_bp":5000,"rest_day_bp":5000,"rest_night_bp":10000}'),
    ('working_time', 'labour', '{"annual_hours":2288,"weekly_hours":44}'),
    ('monthly_hours', 'cleiss', '{"hours":191}'),
    ('smig', 'smig', '{"hourly_centimes":1792}'),
    -- CGI arts. 156/174, 79, 167. Application of art. 167 to a monthly payslip is unconfirmed.
    ('ir_remittance', 'cgi', '{"months_after_payment":1}'),
    ('annual_declaration', 'cgi', '{"before_month":3,"before_day":1}'),
    ('ir_payment_rounding', 'cgi', '{"base_round_up_centimes":1000,"remittance_round_up_centimes":100,"monthly_payslip_application":"unconfirmed"}'),
    -- Code du travail arts. 371–373 and 363.
    ('pay_book_retention', 'labour', '{"minimum_years":2}'),
    ('pay_frequency', 'labour', '{"workers_min_per_month":2,"workers_max_interval_days":16,"employees_min_per_month":1}'),
    ('declared_days_warning', 'cnss_days', '{"monthly_days":26}'),
    -- §2.2 payroll assumptions, subject to accountant confirmation and company settings.
    ('calculation_defaults', 'plan', '{"ir_rounding":"centime","annualize_month":true,"line_rounding":"half_away_from_zero",
      "hours_per_day":8,"absence_divisor_days":26,"declared_half_days":"round_up"}')
)
INSERT INTO public.legal_parameters (code, valid_from, valid_to, value, source_url, source_date)
  SELECT 'payroll.' || p.code, DATE '2026-01-01', DATE '2026-12-31',
         p.value || jsonb_build_object('source_status', s.source_status), s.url, s.source_date
  FROM parameters p JOIN sources s ON s.id = p.source_id;
