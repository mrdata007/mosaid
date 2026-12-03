-- Payroll C7 (spec docs/superpowers/specs/2026-11-30-payroll-architecture.md §4.1, §5; research
-- docs/reviews/accountant-research-impacts-2026-11-30.md C15, C16, C20): the bulletin de paie.
--   * payslip_mentions: the identity mentions of arrêté 346-05 a posted payslip does not carry yet (employer name and
--     address, employer CNSS affiliation, employee name / CIN / CNSS number / job / hire date) and the payment date,
--     FROZEN at the first print of the payslip: one row per payslip, written once, never changed, never deleted (every
--     role, the migration login included). Every later print reads this row, so the document never changes. The pay
--     figures stay where C6 froze them (payslips / payslip_lines, written from the stored preview at posting): nothing
--     here or in the renderer computes a figure.
--   * layout_version: the PDF layout the first print used (api/src/pdf/payslip.ts keeps every layout by version), so a
--     later layout never changes an old payslip's reprint.
--   * app.payroll_payslip_print(payslip, paid_on, layout) (payroll.view, the AI wall first): the payslip as stored + its
--     mentions. First print: the mentions are read from the employee card and the company's legal card; a mandatory
--     one missing is refused with payslip_incomplete, DETAIL = the missing field codes (comma separated, no value),
--     and nothing is frozen: the user completes the card and prints again. paid_on is asked at the first print only
--     (no wage payment exists before C8): later prints answer the frozen date.
--   * Retention (loi 9-88 art. 22, CGI art. 211: at least 10 years): payslips, payslip_lines (0959) and payslip_mentions
--     are never deleted. The PDF is rendered on demand from these rows, in their frozen layout (same bytes every time)
--     and is never a stored file: tg_payslips_guard (restated from 0959) now refuses any file_id, so no payslip PDF can
--     sit in Drive (where the RH tree is open to admin, who has no payroll right) nor be removed by app.purge_drive.
-- No PIN (spec §5.4: no PIN on PDFs). Same table rules as 0959: owner app_owner, RLS ENABLED and FORCED, nothing
-- granted to PUBLIC / app_user, one policy TO app_owner with the company, a payroll right, the company switch and
-- NOT app._payroll_ai_channel(); masked row audit readable with payroll.view only.

-- ---------------------------------------------------------------------------------------------
-- 1. payslip_mentions: the identity mentions and the payment date, frozen at the first print
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.payslip_mentions (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  payslip_id uuid NOT NULL,
  -- Employer (company_legal_details; the company name when no legal name): name, address, CNSS affiliation.
  employer_name text NOT NULL CHECK (char_length(btrim(employer_name)) BETWEEN 1 AND 200),
  employer_address text NOT NULL CHECK (char_length(btrim(employer_address)) BETWEEN 1 AND 400),
  employer_cnss text NOT NULL CHECK (char_length(btrim(employer_cnss)) BETWEEN 1 AND 40),
  employer_ice text CHECK (employer_ice IS NULL OR char_length(btrim(employer_ice)) BETWEEN 1 AND 40),
  employer_tax_id text CHECK (employer_tax_id IS NULL OR char_length(btrim(employer_tax_id)) BETWEEN 1 AND 40),
  -- Employee (employees): name, CIN, CNSS number, job (trade), hire date.
  employee_name text NOT NULL CHECK (char_length(btrim(employee_name)) BETWEEN 1 AND 200),
  employee_cin text,
  employee_cnss text NOT NULL CHECK (char_length(btrim(employee_cnss)) BETWEEN 1 AND 40),
  employee_job text NOT NULL CHECK (char_length(btrim(employee_job)) BETWEEN 1 AND 60),
  employee_hired_on date NOT NULL,
  paid_on date NOT NULL,
  -- The PDF layout of the first print ('v1', 'v2', ...): every reprint uses it.
  layout_version text NOT NULL CHECK (layout_version ~ '^v[0-9]{1,3}$'),
  printed_by uuid NOT NULL,
  printed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, payslip_id),
  FOREIGN KEY (company_id, payslip_id) REFERENCES public.payslips (company_id, id),
  FOREIGN KEY (company_id, printed_by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.payslip_mentions OWNER TO app_owner;
ALTER TABLE public.payslip_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payslip_mentions FORCE ROW LEVEL SECURITY;
CREATE POLICY payslip_mentions_company ON public.payslip_mentions FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.payslip_mentions FROM PUBLIC, app_user;

-- Written once (at the first print), never changed, never deleted, never truncated: every role.
CREATE FUNCTION app.tg_payslip_mentions_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_payslip_mentions_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_payslip_mentions_guard() FROM PUBLIC;
CREATE TRIGGER payslip_mentions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payslip_mentions
  FOR EACH ROW EXECUTE FUNCTION app.tg_payslip_mentions_guard();
CREATE TRIGGER payslip_mentions_no_truncate BEFORE TRUNCATE ON public.payslip_mentions
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- Masked row audit (CIN, CNSS number, payment date); the audit rows need payroll.view on top of audit.view, and the
-- 0959 wall (app._audit_payroll_walled_tables reads audit_read_rules) hides them from an AI channel.
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payslip_mentions
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('employee_cin', 'employee_cnss', 'paid_on');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('payslip_mentions', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 2. payslips: the PDF is never a stored file (restated guard)
-- ---------------------------------------------------------------------------------------------
-- Restated from 0959_payslips.sql:222 (app.tg_payslips_guard, its only definition). Every 0959 rule is kept:
-- inserted only while the run is verifie, as valide and without a file; never deleted; nothing changes but
-- valide -> annule with cancelled_at. One change (C7): file_id stays NULL for good (0959 let it be set once): the
-- payslip PDF is rendered on demand from the frozen rows, never filed, so no file purge can ever reach a payslip.
CREATE OR REPLACE FUNCTION app.tg_payslips_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT r.status INTO v_status FROM public.pay_runs r WHERE r.company_id = NEW.company_id AND r.id = NEW.run_id;
    IF v_status IS DISTINCT FROM 'verifie' OR NEW.status <> 'valide' OR NEW.file_id IS NOT NULL THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(OLD) - 'status' - 'cancelled_at') IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'cancelled_at')
     OR ((OLD.status, OLD.cancelled_at) IS DISTINCT FROM (NEW.status, NEW.cancelled_at)
         AND NOT (OLD.status = 'valide' AND NEW.status = 'annule')) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_payslips_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_payslips_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. The payslip to print (payroll.view)
-- ---------------------------------------------------------------------------------------------
-- Mandatory mention codes (payslip_incomplete DETAIL): employer_address, employer_cnss, employee_cnss, employee_job,
-- employee_hired_on, paid_on. The employer and employee names always exist (companies.name, employees.display_name).
CREATE FUNCTION app.payroll_payslip_print(p_payslip uuid, p_paid_on date, p_layout text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  p public.payslips%ROWTYPE;
  r public.pay_runs%ROWTYPE;
  m public.payslip_mentions%ROWTYPE;
  e public.employees%ROWTYPE;
  l public.company_legal_details%ROWTYPE;
  v_company text;
  v_missing text[] := '{}'::text[];
BEGIN
  PERFORM app._payroll_guard('payroll.view');
  IF p_payslip IS NULL OR p_layout IS NULL OR p_layout !~ '^v[0-9]{1,3}$' THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT * INTO p FROM public.payslips x WHERE x.company_id = c AND x.id = p_payslip;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- A payslip exists only for a posted run (0959 guard + posting): the run is valide, or annule after its reversal.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p.run_id;
  IF r.posted_at IS NULL THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  SELECT * INTO m FROM public.payslip_mentions x WHERE x.company_id = c AND x.payslip_id = p.id;
  IF NOT FOUND THEN
    SELECT * INTO e FROM public.employees x WHERE x.company_id = c AND x.id = p.employee_id;
    SELECT * INTO l FROM public.company_legal_details x WHERE x.company_id = c;
    SELECT co.name INTO v_company FROM public.companies co WHERE co.id = c;
    IF nullif(btrim(l.address), '') IS NULL THEN
      v_missing := v_missing || 'employer_address'::text;
    END IF;
    IF nullif(btrim(l.cnss_number), '') IS NULL THEN
      v_missing := v_missing || 'employer_cnss'::text;
    END IF;
    IF nullif(btrim(e.cnss_number), '') IS NULL THEN
      v_missing := v_missing || 'employee_cnss'::text;
    END IF;
    IF nullif(btrim(e.trade), '') IS NULL THEN
      v_missing := v_missing || 'employee_job'::text;
    END IF;
    IF e.hired_on IS NULL THEN
      v_missing := v_missing || 'employee_hired_on'::text;
    END IF;
    IF p_paid_on IS NULL THEN
      v_missing := v_missing || 'paid_on'::text;
    END IF;
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'payslip_incomplete' USING DETAIL = array_to_string(v_missing, ',');
    END IF;
    -- Paid in or after the pay month, never in the future.
    IF p_paid_on < make_date(p.year, p.month, 1) OR p_paid_on > app.today() THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.payslip_mentions (company_id, payslip_id, employer_name, employer_address, employer_cnss, employer_ice,
                                         employer_tax_id, employee_name, employee_cin, employee_cnss, employee_job,
                                         employee_hired_on, paid_on, layout_version, printed_by)
    VALUES (c, p.id, left(coalesce(nullif(btrim(l.legal_name), ''), btrim(v_company)), 200),
            left(concat_ws(', ', btrim(l.address), nullif(btrim(l.city), '')), 400), left(btrim(l.cnss_number), 40),
            left(nullif(btrim(l.ice), ''), 40), left(nullif(btrim(l.tax_id), ''), 40), left(btrim(e.display_name), 200),
            e.id_number, btrim(e.cnss_number), btrim(e.trade), e.hired_on, p_paid_on, p_layout, app.current_user_id())
    ON CONFLICT (company_id, payslip_id) DO NOTHING;
    -- Two first prints at once: the first one's row wins, both answer it.
    SELECT * INTO m FROM public.payslip_mentions x WHERE x.company_id = c AND x.payslip_id = p.id;
  END IF;

  RETURN jsonb_build_object(
    'id', p.id, 'employee_id', p.employee_id, 'year', p.year, 'month', p.month, 'number', p.display_number,
    'status', p.status, 'cancelled_at', p.cancelled_at, 'run_number', r.number, 'posted_at', r.posted_at,
    'pay_basis', p.pay_basis, 'pay_method', p.pay_method, 'dependents', p.dependents, 'days_declared', p.days_declared,
    'totals', p.totals,
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                'position', x.position, 'rubric', x.rubric_code, 'kind', x.kind, 'label_fr', x.label_fr, 'label_ar', x.label_ar,
                'ledger_key', x.ledger_key, 'quantity', x.quantity, 'unit', x.unit, 'base_centimes', x.base_centimes,
                'rate_bp', x.rate_bp, 'gain_centimes', x.gain_centimes, 'deduction_centimes', x.deduction_centimes,
                'employer_centimes', x.employer_centimes) ORDER BY x.position), '[]'::jsonb)
                FROM public.payslip_lines x WHERE x.company_id = c AND x.payslip_id = p.id),
    'mentions', jsonb_build_object(
      'employer_name', m.employer_name, 'employer_address', m.employer_address, 'employer_cnss', m.employer_cnss,
      'employer_ice', m.employer_ice, 'employer_tax_id', m.employer_tax_id, 'employee_name', m.employee_name,
      'employee_cin', m.employee_cin, 'employee_cnss', m.employee_cnss, 'employee_job', m.employee_job,
      'employee_hired_on', m.employee_hired_on, 'paid_on', m.paid_on, 'layout_version', m.layout_version, 'printed_at', m.printed_at));
END $$;
ALTER FUNCTION app.payroll_payslip_print(uuid, date, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_payslip_print(uuid, date, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_payslip_print(uuid, date, text) TO app_user;
