-- Payroll C6 (spec docs/superpowers/specs/2026-11-30-payroll-architecture.md §3.2, §3.4, §3.6, §4.5, §5): the tables
-- of a posted run.
--   * pay_runs gains its reversal columns (who, when, why); the 0956 guard is restated with every rule it had.
--   * payslips / payslip_lines: written once, at posting, from the run's STORED preview (never a new compute); a
--     gap-free number per company and year (document_counters 'payslip'); labels and ledger keys copied from the
--     company's rubrics at posting. Same table rules as 0952-0958: owner app_owner, RLS ENABLED and FORCED, nothing
--     granted to PUBLIC / app_user, one policy TO app_owner with the company, a payroll right, the company switch and
--     NOT app._payroll_ai_channel(); masked row audit readable with payroll.view only.
--   * ledger_pay_run_events: the ONE aggregated entry of a run (per ledger rule key, no person, no name) kept on the
--     ledger side. The ledger can be off (or paused) when a run is posted: like every other source (0305 pattern), the
--     entry is then written later by the replay (activation / resume), and the ledger functions that do it
--     (_ledger_pending_events, _ledger_event_post, the checks) cannot read the walled pay tables (forced RLS, payroll
--     rights, AI wall). This table holds exactly what the entry holds and nothing more (§5.1: ledger.view holders see
--     the totals of a run, never a person). No grant to app_user: only the ledger's definer functions read it.
--   * audit_log_select (0261) restated: payroll audit rows (tables whose audit rule is a payroll.* right) are hidden
--     under an AI channel or a connector and while the company switch is off, on top of the payroll.view rule
--     (C2 security review).

-- ---------------------------------------------------------------------------------------------
-- 1. pay_runs: reversal columns, posting coherence, and the poster's write right
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.pay_runs
  ADD COLUMN reversed_by uuid,
  ADD COLUMN reversed_at timestamptz,
  ADD COLUMN reverse_reason text CHECK (reverse_reason IS NULL OR (reverse_reason = btrim(reverse_reason)
                                         AND char_length(reverse_reason) BETWEEN 1 AND 300)),
  ADD FOREIGN KEY (company_id, reversed_by) REFERENCES public.memberships (company_id, user_id),
  -- Posted together: number, who and when (the ledger entry id stays NULL while the ledger is off).
  ADD CHECK ((posted_at IS NULL) = (posted_by IS NULL) AND (posted_at IS NULL) = (number IS NULL)),
  ADD CHECK (number IS NULL OR number ~ '^PAIE-[0-9]{4}-[0-9]{4,}$'),
  ADD CHECK (posted_at IS NULL OR status IN ('valide', 'annule')),
  ADD CHECK (ledger_entry_id IS NULL OR posted_at IS NOT NULL),
  ADD CHECK (status <> 'valide' OR (posted_at IS NOT NULL AND reversed_at IS NULL)),
  -- Reversed together; only a posted run is reversed, and a posted run that is annule was reversed.
  ADD CHECK ((reversed_at IS NULL) = (reversed_by IS NULL) AND (reversed_at IS NULL) = (reverse_reason IS NULL)),
  ADD CHECK (reversed_at IS NULL OR (status = 'annule' AND posted_at IS NOT NULL)),
  ADD CHECK (status <> 'annule' OR posted_at IS NULL OR reversed_at IS NOT NULL);
CREATE UNIQUE INDEX pay_runs_number_uq ON public.pay_runs (company_id, number) WHERE number IS NOT NULL;

-- Restated from 0956 (the only policy of pay_runs): the poster (payroll.post) writes the run too (verifie -> valide,
-- valide -> annule). Reads, the switch and the AI term unchanged.
ALTER POLICY pay_runs_company ON public.pay_runs
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('payroll.prepare')) OR (SELECT app.has_permission('payroll.check'))
              OR (SELECT app.has_permission('payroll.post')))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));

-- Restated from 0956_pay_runs.sql:132 (app.tg_pay_runs_guard). Every 0956 rule is kept as it was:
--   never deleted; identity never changes; moves brouillon <-> verifie, brouillon -> annule, verifie -> valide,
--   valide -> annule only; verifie frozen (only back to brouillon); a checked snapshot never changes; verifie -> valide
--   carries snapshot, compute, check and stale columns unchanged; a draft is cancelled as it is; annule for good.
-- C6 additions:
--   * the posting columns (number, posted_by, posted_at, ledger_entry_id) are written by verifie -> valide only, all
--     three of number / posted_by / posted_at at once, and never again;
--   * the reversal columns (reversed_by, reversed_at, reverse_reason) are written by valide -> annule only, all three,
--     and never again; that move changes nothing else (the 0956 "valide frozen except its move to annule").
CREATE OR REPLACE FUNCTION app.tg_pay_runs_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF (OLD.id, OLD.company_id, OLD.year, OLD.month, OLD.kind, OLD.prepared_by, OLD.client_event_id, OLD.created_at)
     IS DISTINCT FROM (NEW.id, NEW.company_id, NEW.year, NEW.month, NEW.kind, NEW.prepared_by, NEW.client_event_id, NEW.created_at)
     OR (OLD.status, NEW.status) NOT IN (('brouillon', 'brouillon'), ('brouillon', 'verifie'), ('brouillon', 'annule'),
                                         ('verifie', 'brouillon'), ('verifie', 'verifie'), ('verifie', 'valide'), ('valide', 'annule'))
     OR (OLD.status = 'verifie' AND NEW.status = 'verifie' AND to_jsonb(OLD) - 'updated_at' IS DISTINCT FROM to_jsonb(NEW) - 'updated_at')
     OR (NEW.status = 'verifie' AND (OLD.params_snapshot, OLD.computed_at, OLD.computed_by)
                                    IS DISTINCT FROM (NEW.params_snapshot, NEW.computed_at, NEW.computed_by))
     OR (OLD.status = 'verifie' AND NEW.status = 'valide'
         AND (OLD.params_snapshot, OLD.computed_at, OLD.computed_by, OLD.checked_at, OLD.checked_by, OLD.self_checked,
              OLD.stale_at, OLD.stale_reason)
             IS DISTINCT FROM (NEW.params_snapshot, NEW.computed_at, NEW.computed_by, NEW.checked_at, NEW.checked_by,
              NEW.self_checked, NEW.stale_at, NEW.stale_reason))
     OR (OLD.status = 'brouillon' AND NEW.status = 'annule'
         AND (to_jsonb(OLD) - 'status' - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'updated_at'))
     OR (OLD.status = 'valide'
         AND (to_jsonb(OLD) - 'status' - 'updated_at' - 'reversed_by' - 'reversed_at' - 'reverse_reason')
             IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'updated_at' - 'reversed_by' - 'reversed_at' - 'reverse_reason'))
     -- C6: posting columns only on verifie -> valide, all of number / by / at, and from nothing.
     OR (NOT (OLD.status = 'verifie' AND NEW.status = 'valide')
         AND (OLD.number, OLD.posted_by, OLD.posted_at, OLD.ledger_entry_id)
             IS DISTINCT FROM (NEW.number, NEW.posted_by, NEW.posted_at, NEW.ledger_entry_id))
     OR (OLD.status = 'verifie' AND NEW.status = 'valide'
         AND (OLD.number IS NOT NULL OR OLD.posted_at IS NOT NULL OR NEW.number IS NULL OR NEW.posted_by IS NULL OR NEW.posted_at IS NULL))
     -- C6: reversal columns only on valide -> annule, all three, from nothing.
     OR (NOT (OLD.status = 'valide' AND NEW.status = 'annule')
         AND (OLD.reversed_by, OLD.reversed_at, OLD.reverse_reason)
             IS DISTINCT FROM (NEW.reversed_by, NEW.reversed_at, NEW.reverse_reason))
     OR (OLD.status = 'valide' AND NEW.status = 'annule'
         AND (OLD.reversed_at IS NOT NULL OR NEW.reversed_by IS NULL OR NEW.reversed_at IS NULL OR NEW.reverse_reason IS NULL)) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_pay_runs_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_pay_runs_guard() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. payslips: one per paid person of a posted run
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.payslips (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id uuid NOT NULL,
  employee_id uuid NOT NULL,
  year smallint NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  month smallint NOT NULL CHECK (month BETWEEN 1 AND 12),
  -- Gap-free per company and year (the run's year), given at posting; printed BP-YYYY-NNNN. A reversed payslip keeps
  -- its number.
  number integer NOT NULL CHECK (number >= 1),
  display_number text NOT NULL CHECK (display_number ~ '^BP-[0-9]{4}-[0-9]{4,}$'),
  status text NOT NULL DEFAULT 'valide' CHECK (status IN ('valide', 'annule')),
  cancelled_at timestamptz,
  pay_basis text NOT NULL CHECK (pay_basis IN ('mois', 'jour', 'heure')),
  -- From the person's pay facts in effect for the month (NULL when none: the run warned pay_facts_missing).
  pay_method text CHECK (pay_method IN ('virement', 'especes', 'cheque')),
  dependents smallint NOT NULL CHECK (dependents >= 0),
  days_declared integer NOT NULL CHECK (days_declared >= 0),
  -- The engine's totals of the stored preview, verbatim (integer centimes except the three annual IR amounts), and the
  -- main ones as columns (each equal to its totals key, CHECK below).
  totals jsonb NOT NULL CHECK (jsonb_typeof(totals) = 'object'),
  gross_centimes bigint NOT NULL,
  cnss_base_centimes bigint NOT NULL,
  net_taxable_centimes bigint NOT NULL,
  ir_centimes bigint NOT NULL,
  net_centimes bigint NOT NULL,
  net_to_pay_centimes bigint NOT NULL,
  employer_total_centimes bigint NOT NULL,
  -- Annual amounts before the ÷ 12, exact (0955: they can be fractional, e.g. 135 203,6 centimes): numeric, never
  -- integers.
  ir_annual_base_centimes numeric NOT NULL,
  ir_annual_before_family_centimes numeric NOT NULL,
  ir_annual_centimes numeric NOT NULL,
  -- The engine's choices and the person's dated legal rows (pay_run_employees.params_snapshot), so the payslip says
  -- which rates it used.
  choices jsonb NOT NULL CHECK (jsonb_typeof(choices) = 'object'),
  params_snapshot jsonb NOT NULL CHECK (jsonb_typeof(params_snapshot) = 'object'),
  -- The PDF (C7), set once.
  file_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, run_id, employee_id),
  FOREIGN KEY (company_id, run_id) REFERENCES public.pay_runs (company_id, id),
  -- The person's row of the run (itself tied to employees): posting never takes a lock on an employees row (lock
  -- order run -> employees; the pay terms writers hold an employee and then wait on the run, 0958).
  FOREIGN KEY (company_id, run_id, employee_id) REFERENCES public.pay_run_employees (company_id, run_id, employee_id),
  CHECK ((status = 'annule') = (cancelled_at IS NOT NULL)),
  CHECK (display_number = 'BP-' || year::text || '-' || lpad(number::text, greatest(4, length(number::text)), '0')),
  CHECK (gross_centimes = (totals ->> 'gross_centimes')::bigint
         AND cnss_base_centimes = (totals ->> 'cnss_base_centimes')::bigint
         AND net_taxable_centimes = (totals ->> 'net_taxable_centimes')::bigint
         AND ir_centimes = (totals ->> 'ir_centimes')::bigint
         AND net_centimes = (totals ->> 'net_centimes')::bigint
         AND net_to_pay_centimes = (totals ->> 'net_to_pay_centimes')::bigint
         AND employer_total_centimes = (totals ->> 'employer_total_centimes')::bigint
         AND days_declared = (totals ->> 'days_declared')::numeric
         AND ir_annual_base_centimes = (totals ->> 'ir_annual_base_centimes')::numeric
         AND ir_annual_before_family_centimes = (totals ->> 'ir_annual_before_family_centimes')::numeric
         AND ir_annual_centimes = (totals ->> 'ir_annual_centimes')::numeric)
);
CREATE INDEX payslips_employee_idx ON public.payslips (company_id, employee_id);
ALTER TABLE public.payslips OWNER TO app_owner;
ALTER TABLE public.payslips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payslips FORCE ROW LEVEL SECURITY;
CREATE POLICY payslips_company ON public.payslips FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.post'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.payslips FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. payslip_lines: the engine's lines of the stored preview, labels copied at posting
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.payslip_lines (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  payslip_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position >= 1),
  rubric_code text NOT NULL CHECK (rubric_code ~ '^[a-z][a-z0-9_]{1,39}$'),
  kind text NOT NULL CHECK (kind IN ('gain', 'deduction', 'employer', 'refund', 'info')),
  -- Copied from pay_rubrics at posting: a later rename never changes an old payslip.
  label_fr text NOT NULL CHECK (char_length(label_fr) BETWEEN 1 AND 80),
  label_ar text NOT NULL CHECK (char_length(label_ar) BETWEEN 1 AND 80),
  ledger_key text CHECK (ledger_key ~ '^payroll_[a-z_]{2,40}$'),
  quantity numeric,
  unit text,
  base_centimes bigint,
  rate_bp numeric,
  gain_centimes bigint NOT NULL,
  deduction_centimes bigint NOT NULL,
  employer_centimes bigint NOT NULL,
  -- The advance taken back (avance lines only).
  ref text,
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, payslip_id, position),
  FOREIGN KEY (company_id, payslip_id) REFERENCES public.payslips (company_id, id),
  -- A line that moves money names the ledger key it posts to.
  CHECK (kind = 'info' OR (gain_centimes = 0 AND deduction_centimes = 0 AND employer_centimes = 0) OR ledger_key IS NOT NULL)
);
ALTER TABLE public.payslip_lines OWNER TO app_owner;
ALTER TABLE public.payslip_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payslip_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY payslip_lines_company ON public.payslip_lines FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.view'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payroll.post'))
         AND (SELECT app.payroll_enabled()) AND NOT (SELECT app._payroll_ai_channel()));
REVOKE ALL ON public.payslip_lines FROM PUBLIC, app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Guards (every role, app_owner and the migration login included; error immutable_row)
-- ---------------------------------------------------------------------------------------------
-- payslips: written while their run is verifie (inside the posting, which then moves the run to valide); never deleted;
-- the only changes: valide -> annule with cancelled_at (the reversal, nothing else), and the PDF file id set once (C7).
CREATE FUNCTION app.tg_payslips_guard() RETURNS trigger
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
  IF (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'file_id') IS DISTINCT FROM (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'file_id')
     OR ((OLD.status, OLD.cancelled_at) IS DISTINCT FROM (NEW.status, NEW.cancelled_at)
         AND NOT (OLD.status = 'valide' AND NEW.status = 'annule'))
     OR (OLD.file_id IS DISTINCT FROM NEW.file_id AND OLD.file_id IS NOT NULL) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payslips_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payslips
  FOR EACH ROW EXECUTE FUNCTION app.tg_payslips_guard();
CREATE TRIGGER payslips_no_truncate BEFORE TRUNCATE ON public.payslips
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- payslip_lines: written with their payslip (its run still verifie), never changed, never deleted.
CREATE FUNCTION app.tg_payslip_lines_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  SELECT r.status INTO v_status
    FROM public.payslips p JOIN public.pay_runs r ON r.company_id = p.company_id AND r.id = p.run_id
   WHERE p.company_id = NEW.company_id AND p.id = NEW.payslip_id;
  IF v_status IS DISTINCT FROM 'verifie' THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payslip_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON public.payslip_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_payslip_lines_guard();
CREATE TRIGGER payslip_lines_no_truncate BEFORE TRUNCATE ON public.payslip_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

ALTER FUNCTION app.tg_payslips_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_payslip_lines_guard() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_payslips_guard(), app.tg_payslip_lines_guard() FROM PUBLIC;

-- Masked row audit: every pay figure and pay fact; the audit rows need payroll.view on top of audit.view.
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payslips
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('pay_method', 'dependents', 'days_declared', 'totals', 'gross_centimes',
    'cnss_base_centimes', 'net_taxable_centimes', 'ir_centimes', 'net_centimes', 'net_to_pay_centimes', 'employer_total_centimes',
    'ir_annual_base_centimes', 'ir_annual_before_family_centimes', 'ir_annual_centimes', 'choices', 'params_snapshot');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payslip_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('quantity', 'base_centimes', 'rate_bp', 'gain_centimes', 'deduction_centimes',
    'employer_centimes', 'ref');
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('payslips', 'payroll.view'), ('payslip_lines', 'payroll.view');

-- ---------------------------------------------------------------------------------------------
-- 5. ledger_pay_run_events: the aggregated entry of a posted (or reversed) run, ledger side
-- ---------------------------------------------------------------------------------------------
-- One row per run and event ('post', 'reverse'): the entry date (last day of the pay month), its label (period and run
-- number, no name) and its lines BY RULE KEY ([{key, debit, credit}], whole centimes, the run's totals): the accounts are
-- resolved when the entry is written (live: at once; off or paused: at the replay), from ledger_account_rules. No
-- employee id, no per-person amount. Append-only. RLS on with a ledger.view policy, but NO grant to app_user: only the
-- ledger's definer functions (posting, replay, checks) read it.
CREATE TABLE public.ledger_pay_run_events (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  run_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN ('post', 'reverse')),
  event_date date NOT NULL,
  label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 200),
  lines jsonb NOT NULL CHECK (jsonb_typeof(lines) = 'array' AND jsonb_array_length(lines) >= 1),
  total_centimes bigint NOT NULL CHECK (total_centimes >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, run_id, event),
  UNIQUE (run_id, event)
);
ALTER TABLE public.ledger_pay_run_events OWNER TO app_owner;
ALTER TABLE public.ledger_pay_run_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_pay_run_events_select ON public.ledger_pay_run_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
REVOKE ALL ON public.ledger_pay_run_events FROM PUBLIC, app_user;
CREATE TRIGGER ledger_pay_run_events_immutable BEFORE UPDATE OR DELETE ON public.ledger_pay_run_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_pay_run_events_no_truncate BEFORE TRUNCATE ON public.ledger_pay_run_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- ---------------------------------------------------------------------------------------------
-- 6. Audit rows of the pay tables: AI wall and company switch (C2 security review)
-- ---------------------------------------------------------------------------------------------
-- The tables whose audit rule is a payroll.* right, when the caller is on an AI channel or a connector, or when the
-- company's payroll switch is off; '{}' otherwise (the payroll.view rule of app._audit_hidden_tables still applies).
-- Names no pay table: the list is the audit rules' own data.
CREATE FUNCTION app._audit_payroll_walled_tables() RETURNS text[]
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  v text[];
BEGIN
  IF NOT (app._payroll_ai_channel() OR NOT app.payroll_enabled()) THEN
    RETURN '{}'::text[];
  END IF;
  SELECT coalesce(array_agg(r.table_name ORDER BY r.table_name), '{}'::text[]) INTO v
    FROM public.audit_read_rules r WHERE r.permission_code LIKE 'payroll.%';
  RETURN v;
END $$;
ALTER FUNCTION app._audit_payroll_walled_tables() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._audit_payroll_walled_tables() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app._audit_payroll_walled_tables() TO app_user;

-- Restated from 0261_audit_read_rules.sql:35 (the highest definition of audit_log_select): the same three terms, plus
-- the payroll wall.
ALTER POLICY audit_log_select ON public.audit_log
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('audit.view'))
    AND NOT (table_name = ANY ((SELECT app._audit_hidden_tables())::text[]))
    AND NOT (table_name = ANY ((SELECT app._audit_payroll_walled_tables())::text[]))
  );
