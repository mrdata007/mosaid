-- 0230: ledger core (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 1; REVIEW STOP: money structure, rights).
--
-- The general ledger's skeleton: the company's chart (empty until 0231 copies the CGNC), 7 fixed journals,
-- append-only entries and lines, the source-event log, fiscal years and months, the company switches, and
-- the ONE writer app._ledger_post. Nothing posts yet (Tasks 4-8 add the triggers on the fact tables).
--
-- LOCK RULE (plan, Global Constraints): the ledger takes ledger_settings (FOR SHARE) and one fiscal_periods
-- row (FOR SHARE) wherever a fact row is written, in the middle of business transactions, not last. So any
-- function that locks ledger_settings or a fiscal period FOR UPDATE (activation, settings save, lock /
-- unlock / close) takes NO other business lock after it. The ledger takes no counter lock when posting.
--
-- 1. Permissions (4 new codes): ledger.view (requires vat.view, costs.view, stock_value.view, payments.view,
--    supplier_payments.view, cash.view), ledger.post_manual / ledger.setup (require ledger.view),
--    periods.close (requires ledger.view). connector_safe = false, not shop-safe. Template finance gets the
--    first three and, by their requires, stock_value.view. Admin gets none (they reach costs.view).
--    Existing companies: owners only until the CEO ticks them (rule of 0012).
-- 2. Tables (all company tables: company_id, UNIQUE (company_id, id), composite FKs, RLS with the company
--    term AND ledger.view, SELECT only for app_user, owner app_owner): ledger_accounts, ledger_journals,
--    ledger_entries, ledger_lines, ledger_source_events, fiscal_years, fiscal_periods, ledger_settings.
-- 3. Append-only: entries, lines and source events accept no UPDATE, DELETE or TRUNCATE for any role
--    (immutable_row), app_owner included. One exception: the legal number of an entry (number +
--    fiscal_year_id) is set once, nothing else changing.
-- 4. Balance guard: app._ledger_post inserts the header, then all lines in ONE INSERT; a statement trigger
--    with a transition table re-checks every entry touched (>= 2 lines, debits = credits = header total,
--    no line of that entry existed before the statement). A direct INSERT as app_owner of a one-sided line,
--    or of a balanced pair into an existing entry, fails unbalanced_entry.
-- 5. app._ledger_post(...) - the only writer, not granted to app_user. app._ledger_skip - the builders'
--    early exit. app.ledger_checks(p_as_of) - rows balanced, unbalanced_entries (Tasks 4-8 restate it).
-- 6. Seed: 7 journals (VT AC BQ CS ST OD AN) and one ledger_settings row (live = false) per company, by a
--    trigger on company creation (like 0217) and a back-fill.
--
-- Choices where the plan left room (all written down in STATUS.md):
--  * the entry's year is stored as fiscal_year_id (uuid), not "fiscal_year";
--  * a year created lazily has its natural bounds (fiscal_start_month); months that end before
--    books_start are not created, so nothing exists before the start;
--  * audit_row: ledger_accounts audits every change except the seeding of template rows; journals, months
--    and settings audit UPDATE / DELETE only (their rows are seeds or lazy);
--  * a posted entry with p_late 'closing' (origins closing, carry_forward, accrual, opening, month_end) goes into a locked month and is numbered at once (D5; QA T1/T2: the numbered AN opening and the month-end entries need it).

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('ledger.view', '{vat.view,costs.view,stock_value.view,payments.view,supplier_payments.view,cash.view}', false, false),
  ('ledger.post_manual', '{ledger.view}', false, false),
  ('ledger.setup', '{ledger.view}', false, false),
  ('periods.close', '{ledger.view}', false, false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('finance', 'ledger.view'),
  ('finance', 'ledger.post_manual'),
  ('finance', 'ledger.setup'),
  ('finance', 'stock_value.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_accounts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  code          text NOT NULL CHECK (code ~ '^[0-9]{1,10}$'),
  name          text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 200),
  parent_id     uuid,
  is_group      boolean NOT NULL DEFAULT false,
  from_template boolean NOT NULL DEFAULT false,
  technical     boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,
  partner_kind  text CHECK (partner_kind IN ('customer', 'supplier')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, code),
  FOREIGN KEY (company_id, parent_id) REFERENCES public.ledger_accounts (company_id, id)
);

CREATE TABLE public.ledger_journals (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  code       text NOT NULL CHECK (code IN ('VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN')),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 80),
  UNIQUE (company_id, id),
  UNIQUE (company_id, code)
);

CREATE TABLE public.fiscal_years (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  start_date       date NOT NULL,
  end_date         date NOT NULL,
  status           text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closing_entry_id uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, start_date),
  CHECK (end_date > start_date)
);

CREATE TABLE public.fiscal_periods (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  fiscal_year_id uuid NOT NULL,
  period_no      smallint NOT NULL CHECK (period_no BETWEEN 1 AND 12),
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  status         text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'locked')),
  locked_at      timestamptz,
  locked_by      uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, start_date),
  UNIQUE (company_id, fiscal_year_id, period_no),
  CHECK (end_date >= start_date),
  CHECK ((status = 'locked') = (locked_at IS NOT NULL)),
  FOREIGN KEY (company_id, fiscal_year_id) REFERENCES public.fiscal_years (company_id, id)
);

CREATE TABLE public.ledger_settings (
  company_id                         uuid PRIMARY KEY REFERENCES public.companies (id),
  live                               boolean NOT NULL DEFAULT false,
  live_at                            timestamptz,
  books_start                        date,
  fiscal_start_month                 smallint NOT NULL DEFAULT 1 CHECK (fiscal_start_month BETWEEN 1 AND 12),
  stock_posting                      text NOT NULL DEFAULT 'monthly' CHECK (stock_posting IN ('monthly', 'per_move')),
  vat_regime                         text NOT NULL DEFAULT 'encaissement' CHECK (vat_regime IN ('encaissement', 'debit')),
  vat_period                         text NOT NULL DEFAULT 'monthly' CHECK (vat_period IN ('monthly', 'quarterly')),
  instrument_vat_date                text NOT NULL DEFAULT 'cleared' CHECK (instrument_vat_date IN ('cleared', 'recorded')),
  vat_prorata_bp                     integer NOT NULL DEFAULT 10000 CHECK (vat_prorata_bp BETWEEN 0 AND 10000),
  advance_vat_rate_bp                integer NOT NULL DEFAULT 2000 CHECK (advance_vat_rate_bp BETWEEN 0 AND 10000),
  default_exemption_kind             text NOT NULL DEFAULT 'art92_with_deduction'
    CHECK (default_exemption_kind IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope')),
  cash_deduction_mode                text NOT NULL DEFAULT 'excess' CHECK (cash_deduction_mode IN ('excess', 'all', 'off')),
  cash_deduction_day_limit_centimes  bigint NOT NULL DEFAULT 500000 CHECK (cash_deduction_day_limit_centimes >= 0),
  cash_deduction_month_limit_centimes bigint NOT NULL DEFAULT 5000000 CHECK (cash_deduction_month_limit_centimes >= 0),
  penalty_vat_due                    boolean NOT NULL DEFAULT true,
  expense_vat_needs_supplier         boolean NOT NULL DEFAULT true,
  default_item_nature                text NOT NULL DEFAULT 'goods'
    CHECK (default_item_nature IN ('goods', 'raw_material', 'consumable', 'packaging', 'finished')),
  updated_at                         timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT live OR (books_start IS NOT NULL AND live_at IS NOT NULL))
);

CREATE TABLE public.ledger_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  journal_id     uuid NOT NULL,
  entry_date     date NOT NULL,
  doc_date       date NOT NULL,
  origin         text NOT NULL CHECK (origin IN ('auto', 'manual', 'opening', 'closing', 'carry_forward', 'accrual', 'vat', 'month_end')),
  source_type    text NOT NULL CHECK (length(source_type) BETWEEN 1 AND 60),
  source_id      uuid NOT NULL,
  source_event   text NOT NULL CHECK (length(source_event) BETWEEN 1 AND 60),
  label          text NOT NULL DEFAULT '' CHECK (length(label) <= 500),
  reverses_id    uuid,
  number         integer CHECK (number > 0),
  fiscal_year_id uuid,
  crossed_year   boolean NOT NULL DEFAULT false,
  total_centimes bigint NOT NULL CHECK (total_centimes > 0),
  created_by     uuid,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, source_type, source_id, source_event),
  UNIQUE (company_id, reverses_id),
  CHECK ((number IS NULL) = (fiscal_year_id IS NULL)),
  FOREIGN KEY (company_id, journal_id) REFERENCES public.ledger_journals (company_id, id),
  FOREIGN KEY (company_id, reverses_id) REFERENCES public.ledger_entries (company_id, id),
  FOREIGN KEY (company_id, fiscal_year_id) REFERENCES public.fiscal_years (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
-- Legal number: gap-free per journal and fiscal year, given when the month is locked (Task 10).
CREATE UNIQUE INDEX ledger_entries_number_uq ON public.ledger_entries (company_id, journal_id, fiscal_year_id, number)
  WHERE number IS NOT NULL;
CREATE INDEX ledger_entries_date_idx ON public.ledger_entries (company_id, entry_date, seq);
CREATE INDEX ledger_entries_journal_idx ON public.ledger_entries (company_id, journal_id, entry_date);

CREATE TABLE public.ledger_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  entry_id            uuid NOT NULL,
  line_no             integer NOT NULL CHECK (line_no > 0),
  account_id          uuid NOT NULL,
  debit_centimes      bigint NOT NULL DEFAULT 0 CHECK (debit_centimes >= 0),
  credit_centimes     bigint NOT NULL DEFAULT 0 CHECK (credit_centimes >= 0),
  label               text NOT NULL DEFAULT '' CHECK (length(label) <= 500),
  customer_id         uuid,
  supplier_id         uuid,
  project_id          uuid,
  cash_register_id    uuid,
  vat_rate_bp         integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  vat_base_centimes   bigint,
  entry_date          date NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (entry_id, line_no),
  CHECK ((debit_centimes > 0) <> (credit_centimes > 0)),
  FOREIGN KEY (company_id, entry_id) REFERENCES public.ledger_entries (company_id, id),
  FOREIGN KEY (company_id, account_id) REFERENCES public.ledger_accounts (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id)
);
CREATE INDEX ledger_lines_account_idx ON public.ledger_lines (company_id, account_id, entry_date);
CREATE INDEX ledger_lines_entry_idx ON public.ledger_lines (company_id, entry_id);

CREATE TABLE public.ledger_source_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  source_type  text NOT NULL CHECK (length(source_type) BETWEEN 1 AND 60),
  source_id    uuid NOT NULL,
  source_event text NOT NULL CHECK (length(source_event) BETWEEN 1 AND 60),
  entry_id     uuid,
  reason       text NOT NULL CHECK (length(reason) BETWEEN 1 AND 60),
  at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, source_type, source_id, source_event),
  FOREIGN KEY (company_id, entry_id) REFERENCES public.ledger_entries (company_id, id)
);

ALTER TABLE public.ledger_accounts OWNER TO app_owner;
ALTER TABLE public.ledger_journals OWNER TO app_owner;
ALTER TABLE public.fiscal_years OWNER TO app_owner;
ALTER TABLE public.fiscal_periods OWNER TO app_owner;
ALTER TABLE public.ledger_settings OWNER TO app_owner;
ALTER TABLE public.ledger_entries OWNER TO app_owner;
ALTER TABLE public.ledger_lines OWNER TO app_owner;
ALTER TABLE public.ledger_source_events OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- 3. Append-only guards
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_ledger_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;

CREATE TRIGGER ledger_lines_immutable BEFORE UPDATE OR DELETE ON public.ledger_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_lines_no_truncate BEFORE TRUNCATE ON public.ledger_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_source_events_immutable BEFORE UPDATE OR DELETE ON public.ledger_source_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_source_events_no_truncate BEFORE TRUNCATE ON public.ledger_source_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_entries_no_delete BEFORE DELETE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON public.ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- An entry never changes, except that its legal number (number + fiscal_year_id) is set once.
CREATE FUNCTION app.tg_ledger_entries_update() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.number IS NULL AND OLD.fiscal_year_id IS NULL
       AND NEW.number IS NOT NULL AND NEW.fiscal_year_id IS NOT NULL
       AND (to_jsonb(OLD) - 'number' - 'fiscal_year_id') = (to_jsonb(NEW) - 'number' - 'fiscal_year_id') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER ledger_entries_update BEFORE UPDATE ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_entries_update();

-- ---------------------------------------------------------------------------------------------
-- 4. Balance guard (statement trigger on ledger_lines)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_ledger_lines_balanced() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (
      SELECT 1
        FROM (SELECT n.company_id, n.entry_id, count(*) AS cnt, sum(n.debit_centimes) AS dr, sum(n.credit_centimes) AS cr
                FROM new_lines n GROUP BY n.company_id, n.entry_id) s
        JOIN public.ledger_entries e ON e.company_id = s.company_id AND e.id = s.entry_id
       WHERE s.cnt < 2
          OR s.dr <> s.cr
          OR s.dr <> e.total_centimes
          -- no line of this entry existed before the statement: the table now holds exactly the new ones
          OR (SELECT count(*) FROM public.ledger_lines l WHERE l.company_id = s.company_id AND l.entry_id = s.entry_id) <> s.cnt
    ) THEN
      RAISE EXCEPTION 'unbalanced_entry';
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_lines_balanced AFTER INSERT ON public.ledger_lines
  REFERENCING NEW TABLE AS new_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_lines_balanced();

-- Security read M4: a header with no line is refused at commit (the statement trigger above covers lines that
-- exist; this one covers the header that never got any). Deferred: _ledger_post inserts the header first.
CREATE FUNCTION app.tg_ledger_entry_has_lines() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.ledger_lines l WHERE l.company_id = NEW.company_id AND l.entry_id = NEW.id) THEN
      RAISE EXCEPTION 'unbalanced_entry';
    END IF;
    RETURN NULL;
  END
  $$;
CREATE CONSTRAINT TRIGGER ledger_entries_has_lines AFTER INSERT ON public.ledger_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_entry_has_lines();

CREATE VIEW public.ledger_unbalanced WITH (security_invoker = true) AS
  SELECT e.company_id, e.id AS entry_id, e.total_centimes,
         coalesce(s.dr, 0)::bigint AS debit_centimes, coalesce(s.cr, 0)::bigint AS credit_centimes
    FROM public.ledger_entries e
    LEFT JOIN (SELECT l.company_id, l.entry_id, sum(l.debit_centimes) AS dr, sum(l.credit_centimes) AS cr
                 FROM public.ledger_lines l GROUP BY l.company_id, l.entry_id) s
           ON s.company_id = e.company_id AND s.entry_id = e.id
   WHERE coalesce(s.dr, 0) <> coalesce(s.cr, 0) OR coalesce(s.dr, 0) <> e.total_centimes;
ALTER VIEW public.ledger_unbalanced OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- 5. Audit (see the header for what is audited)
-- ---------------------------------------------------------------------------------------------

CREATE TRIGGER audit_row_ins AFTER INSERT ON public.ledger_accounts
  FOR EACH ROW WHEN (NOT NEW.from_template) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.ledger_journals
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.fiscal_years
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.fiscal_periods
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.ledger_settings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');

-- ---------------------------------------------------------------------------------------------
-- 6. Row security and grants
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_journals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_years ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fiscal_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_source_events ENABLE ROW LEVEL SECURITY;

CREATE POLICY ledger_accounts_select ON public.ledger_accounts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_journals_select ON public.ledger_journals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY fiscal_years_select ON public.fiscal_years FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY fiscal_periods_select ON public.fiscal_periods FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_settings_select ON public.ledger_settings FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_entries_select ON public.ledger_entries FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_lines_select ON public.ledger_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_source_events_select ON public.ledger_source_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));

GRANT SELECT ON public.ledger_accounts, public.ledger_journals, public.fiscal_years, public.fiscal_periods,
  public.ledger_settings, public.ledger_entries, public.ledger_lines, public.ledger_source_events,
  public.ledger_unbalanced TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. Seed: journals and settings per company (trigger on company creation + back-fill)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._seed_ledger_core(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.ledger_journals (company_id, code, name)
    SELECT p_company, j.code, j.name
      FROM (VALUES ('VT', 'Ventes'), ('AC', 'Achats'), ('BQ', 'Banque'), ('CS', 'Caisse'),
                   ('ST', 'Stock'), ('OD', 'Opérations diverses'), ('AN', 'À-nouveaux')) AS j (code, name)
    ON CONFLICT (company_id, code) DO NOTHING;
    INSERT INTO public.ledger_settings (company_id) VALUES (p_company)
    ON CONFLICT (company_id) DO NOTHING;
  $$;

CREATE FUNCTION app.tg_company_ledger_core() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_ledger_core(NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER company_ledger_core AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_ledger_core();

SELECT app._seed_ledger_core(c.id) FROM public.companies c;

-- ---------------------------------------------------------------------------------------------
-- 8. Fiscal calendar helpers (internal)
-- ---------------------------------------------------------------------------------------------

-- First day of the fiscal year that contains p_date, for a year starting in month p_month.
CREATE FUNCTION app._ledger_year_start(p_month integer, p_date date) RETURNS date
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT make_date(extract(year FROM p_date)::int - CASE WHEN extract(month FROM p_date)::int < p_month THEN 1 ELSE 0 END, p_month, 1)
  $$;

-- The month (fiscal_periods row) that contains p_date; the year and its months are created when missing
-- (months that end before books_start are not). NULL when the date falls in no month (before books_start).
CREATE FUNCTION app._ledger_ensure_period(p_company uuid, p_date date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id    uuid;
    v_month integer;
    v_start date;
    v_year  uuid;
    v_bs    date;
  BEGIN
    -- Security read M1: no year is ever created for a far date (a typo or an overflow).
    IF p_date IS NULL OR p_date < DATE '2000-01-01' OR p_date > app.today() + interval '2 years' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT p.id INTO v_id FROM public.fiscal_periods p
     WHERE p.company_id = p_company AND p_date BETWEEN p.start_date AND p.end_date;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    SELECT s.fiscal_start_month, s.books_start INTO v_month, v_bs
      FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF v_month IS NULL THEN
      RETURN NULL;
    END IF;
    v_start := app._ledger_year_start(v_month, p_date);
    INSERT INTO public.fiscal_years (company_id, start_date, end_date)
    VALUES (p_company, v_start, (v_start + interval '1 year' - interval '1 day')::date)
    ON CONFLICT (company_id, start_date) DO NOTHING;
    SELECT y.id INTO v_year FROM public.fiscal_years y WHERE y.company_id = p_company AND y.start_date = v_start;
    INSERT INTO public.fiscal_periods (company_id, fiscal_year_id, period_no, start_date, end_date)
    SELECT p_company, v_year, g.n,
           (v_start + make_interval(months => g.n - 1))::date,
           (v_start + make_interval(months => g.n) - interval '1 day')::date
      FROM generate_series(1, 12) AS g (n)
     WHERE v_bs IS NULL OR (v_start + make_interval(months => g.n) - interval '1 day')::date >= v_bs
    ON CONFLICT DO NOTHING;
    SELECT p.id INTO v_id FROM public.fiscal_periods p
     WHERE p.company_id = p_company AND p_date BETWEEN p.start_date AND p.end_date;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. The one writer
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_skip(p_company uuid, p_source_type text, p_source_id uuid, p_source_event text, p_reason text)
  RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    VALUES (p_company, p_source_type, p_source_id, p_source_event, NULL, p_reason)
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING
  $$;

-- p_lines: a jsonb array of { account_id, debit, credit, label, customer_id, supplier_id, project_id,
-- cash_register_id, vat_rate_bp, vat_base } (amounts in centimes, >= 0). Identical lines (same account and
-- tags) are merged and netted, zero lines dropped. p_late: 'refuse' (locked month -> period_locked /
-- year_closed), 'slide' (to the first open day; crossed_year when the fiscal year changes), 'closing' (into
-- a locked month, only with origin closing / carry_forward / accrual / opening / month_end, called from the
-- lock / close / reopen functions only; numbered at once). Skip reasons in ledger_source_events are free text
-- (posted, zero, covered_by_payment, covered_by_expense, transfer, before_start, monthly_stock, skipped_kind, ...).
CREATE FUNCTION app._ledger_post(
  p_company uuid, p_journal text, p_date date, p_doc_date date, p_origin text,
  p_source_type text, p_source_id uuid, p_source_event text, p_label text, p_lines jsonb, p_late text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_set      public.ledger_settings;
    v_existing public.ledger_source_events;
    v_net      jsonb;
    v_dr       bigint;
    v_cr       bigint;
    v_bad      integer;
    v_journal  uuid;
    v_d        date := p_date;
    v_period   uuid;
    v_pstatus  text;
    v_pend     date;
    v_year     uuid;
    v_ystatus  text;
    v_ystart   date;
    v_orig_ys  date;
    v_crossed  boolean := false;
    v_entry    uuid;
    v_n        integer := 0;
  BEGIN
    IF p_company IS NULL OR p_date IS NULL OR p_source_type IS NULL OR p_source_id IS NULL OR p_source_event IS NULL
       OR p_journal IS NULL OR p_origin IS NULL OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_late IS NULL OR p_late NOT IN ('refuse', 'slide', 'closing') OR (p_late = 'closing' AND p_origin NOT IN ('closing', 'carry_forward', 'accrual', 'opening', 'month_end')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Locks (plan lock rule): the company's switch row, FOR SHARE.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = p_company FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- The same source event again: the first answer stands.
    SELECT * INTO v_existing FROM public.ledger_source_events e
     WHERE e.company_id = p_company AND e.source_type = p_source_type AND e.source_id = p_source_id AND e.source_event = p_source_event;
    IF FOUND THEN
      RETURN v_existing.entry_id;
    END IF;

    -- Merge identical lines (same account and tags), net debit against credit, drop zeros.
    IF EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_lines) AS x (account_id uuid, debit bigint, credit bigint)
       WHERE x.account_id IS NULL OR coalesce(x.debit, 0) < 0 OR coalesce(x.credit, 0) < 0
    ) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    SELECT jsonb_agg(to_jsonb(r) ORDER BY r.first_ord) INTO v_net
      FROM (
        SELECT x.account_id, x.customer_id, x.supplier_id, x.project_id, x.cash_register_id, x.vat_rate_bp,
               (array_agg(x.label ORDER BY el.ord))[1] AS label,
               sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) AS net,
               sum(x.vat_base) AS vat_base,
               min(el.ord) AS first_ord
          FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS el (elem, ord),
               LATERAL jsonb_to_record(el.elem) AS x
                 (account_id uuid, debit bigint, credit bigint, label text, customer_id uuid, supplier_id uuid,
                  project_id uuid, cash_register_id uuid, vat_rate_bp integer, vat_base bigint)
         GROUP BY x.account_id, x.customer_id, x.supplier_id, x.project_id, x.cash_register_id, x.vat_rate_bp
        HAVING sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) <> 0
      ) r;

    IF v_net IS NULL THEN
      INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
      VALUES (p_company, p_source_type, p_source_id, p_source_event, NULL, 'zero')
      ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
      RETURN NULL;
    END IF;

    SELECT coalesce(sum(greatest(n.net, 0)), 0), coalesce(sum(greatest(-n.net, 0)), 0) INTO v_dr, v_cr
      FROM jsonb_to_recordset(v_net) AS n (net bigint);
    IF v_dr <> v_cr OR jsonb_array_length(v_net) < 2 THEN
      RAISE EXCEPTION 'unbalanced_entry';
    END IF;

    -- Accounts: same company, postable, partner on partner accounts.
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid)
      LEFT JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE a.id IS NULL;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid)
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE a.is_group OR NOT a.active;
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'account_not_postable';
    END IF;
    SELECT count(*) INTO v_bad
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid)
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = n.account_id
     WHERE (a.partner_kind = 'customer' AND n.customer_id IS NULL)
        OR (a.partner_kind = 'supplier' AND n.supplier_id IS NULL);
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT j.id INTO v_journal FROM public.ledger_journals j WHERE j.company_id = p_company AND j.code = p_journal;
    IF v_journal IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- Date: never before books_start; a locked month refuses or slides to the first open day.
    IF v_set.books_start IS NOT NULL AND v_d < v_set.books_start THEN
      IF p_late = 'slide' THEN
        v_d := v_set.books_start;
      ELSE
        RAISE EXCEPTION 'period_locked';
      END IF;
    END IF;
    LOOP
      v_n := v_n + 1;
      IF v_n > 60 THEN
        RAISE EXCEPTION 'period_locked';
      END IF;
      v_period := app._ledger_ensure_period(p_company, v_d);
      IF v_period IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT p.status, p.end_date, p.fiscal_year_id, y.status, y.start_date
        INTO v_pstatus, v_pend, v_year, v_ystatus, v_ystart
        FROM public.fiscal_periods p
        JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
       WHERE p.company_id = p_company AND p.id = v_period;
      EXIT WHEN v_pstatus = 'open' OR p_late = 'closing';
      IF p_late = 'slide' THEN
        v_d := v_pend + 1;
      ELSIF v_ystatus = 'closed' THEN
        RAISE EXCEPTION 'year_closed';
      ELSE
        RAISE EXCEPTION 'period_locked';
      END IF;
    END LOOP;
    -- One fiscal-period row, FOR SHARE (a lock / close in flight finishes first or waits).
    PERFORM 1 FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = v_period FOR SHARE;
    IF v_d <> p_date THEN
      v_orig_ys := app._ledger_year_start(v_set.fiscal_start_month, p_date);
      v_crossed := v_orig_ys <> v_ystart;
    END IF;

    INSERT INTO public.ledger_entries AS e (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id,
                                            source_event, label, crossed_year, total_centimes, created_by)
    VALUES (p_company, v_journal, v_d, coalesce(p_doc_date, p_date), p_origin, p_source_type, p_source_id,
            p_source_event, left(coalesce(p_label, ''), 500), v_crossed, v_dr,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = app.current_user_id()))
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING
    RETURNING e.id INTO v_entry;
    IF v_entry IS NULL THEN
      -- A concurrent writer got there first and has committed: its answer stands.
      SELECT e.entry_id INTO v_entry FROM public.ledger_source_events e
       WHERE e.company_id = p_company AND e.source_type = p_source_type AND e.source_id = p_source_id AND e.source_event = p_source_event;
      RETURN v_entry;
    END IF;

    -- All lines in ONE statement (the statement trigger checks the balance).
    INSERT INTO public.ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, label,
                                     customer_id, supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base_centimes, entry_date)
    SELECT p_company, v_entry, (row_number() OVER (ORDER BY n.first_ord))::integer, n.account_id,
           greatest(n.net, 0), greatest(-n.net, 0), left(coalesce(n.label, ''), 500),
           n.customer_id, n.supplier_id, n.project_id, n.cash_register_id, n.vat_rate_bp, n.vat_base, v_d
      FROM jsonb_to_recordset(v_net) AS n (account_id uuid, customer_id uuid, supplier_id uuid, project_id uuid,
                                           cash_register_id uuid, vat_rate_bp integer, label text, net bigint,
                                           vat_base bigint, first_ord bigint);

    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    VALUES (p_company, p_source_type, p_source_id, p_source_event, v_entry, 'posted');

    IF p_late = 'closing' THEN
      -- Year-close entries are numbered at once, in the journal and year of their date (the closing
      -- function holds the year row FOR UPDATE, so two of them never race for a number).
      UPDATE public.ledger_entries e
         SET number = (SELECT coalesce(max(x.number), 0) + 1 FROM public.ledger_entries x
                        WHERE x.company_id = p_company AND x.journal_id = v_journal AND x.fiscal_year_id = v_year),
             fiscal_year_id = v_year
       WHERE e.company_id = p_company AND e.id = v_entry;
    END IF;
    RETURN v_entry;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Checks (Tasks 4-8 restate this function and add their rows)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_checks(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_dr      bigint;
    v_cr      bigint;
    v_bad     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    RETURN QUERY SELECT 'balanced'::text, 'Total des débits = total des crédits'::text, v_dr, v_cr, v_cr - v_dr, true;
    RETURN QUERY SELECT 'unbalanced_entries'::text, 'Écritures déséquilibrées'::text, 0::bigint, v_bad, v_bad, true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_ledger_immutable() OWNER TO app_owner;
ALTER FUNCTION app.tg_ledger_entries_update() OWNER TO app_owner;
ALTER FUNCTION app.tg_ledger_lines_balanced() OWNER TO app_owner;
ALTER FUNCTION app.tg_ledger_entry_has_lines() OWNER TO app_owner;
ALTER FUNCTION app._seed_ledger_core(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_company_ledger_core() OWNER TO app_owner;
ALTER FUNCTION app._ledger_year_start(integer, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_ensure_period(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_skip(uuid, text, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_post(uuid, text, date, date, text, text, uuid, text, text, jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app.ledger_checks(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.tg_ledger_immutable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_entries_update() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_lines_balanced() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_entry_has_lines() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seed_ledger_core(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_company_ledger_core() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_year_start(integer, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_ensure_period(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_skip(uuid, text, uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_post(uuid, text, date, date, text, text, uuid, text, text, jsonb, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_checks(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.ledger_checks(date) TO app_user;
