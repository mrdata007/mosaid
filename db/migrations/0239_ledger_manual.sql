-- 0239: manual ledger entries, reversal, per-partner check (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md,
-- Task 11 + D5 "Manual entries and partner accounts"; REVIEW STOP Block E: money + rights).
--
-- LOCK RULE (plan, Global Constraints): the ledger takes ledger_settings (FOR SHARE) and one fiscal_periods row
-- (FOR SHARE) wherever a fact row is written, in the middle of business transactions, not last. So any function that locks
-- ledger_settings or a fiscal period FOR UPDATE (activation, settings save, lock / unlock / close) takes NO other business
-- lock after it. The functions here take ledger_settings FOR SHARE only (and an advisory lock on the entry being reversed,
-- taken first), never FOR UPDATE.
--
--   app.post_ledger_entry_once(event, journal, date, label, ref, lines)   ledger.post_manual; kind ledger_manual.
--     Journals OD / BQ / AN only; AN entries have origin 'opening', the others 'manual'. Date: not in the future, not before
--     books_start, in an open month (period_locked / year_closed from _ledger_post). Lines (2 to 200), each an object with
--     account (code) OR account_id, debit OR credit (positive integer centimes), optional label, customer_id, supplier_id,
--     project_id; any other key -> invalid_event. A control account (stock, cash, cheques, notes in hand: their only source is
--     the documents) -> control_account. A partner account (customer / supplier) needs that partner on the line
--     (invalid_event), the partner of this company (not_found); a partner tag on a non-partner account -> invalid_event.
--     Partner accounts are refused in AN (invalid_event): open items are opened through their documents, and the receivables /
--     payables checks count only origin 'manual' partner lines on the expected side. source_type 'ledger_manual',
--     source_id = the event id, source_event 'post'. The label carries the reference.
--   app.reverse_ledger_entry_once(event, entry, date, reason)             ledger.post_manual; kind ledger_reverse.
--     Only entries made by post_ledger_entry_once (source_type 'ledger_manual': an automatic entry is undone by undoing its
--     document -> invalid_event); a reversal cannot be reversed (invalid_event); once (already_reversed); the date is not in
--     the future, not before the entry's date, in an open month. The mirror has the same journal, origin and tags, its
--     reverses_id points to the entry (source_type 'ledger_reversal', source_id = the event id, source_event 'reverse').
--   app.ledger_checks_by_partner(as_of)   ledger.view: per customer / supplier, what the partner accounts hold in the books,
--     how much of it is manual lines, and the rest (what documents explain). Read only, never locks.
--   Both writers need the ledger live (ledger_not_live) and are idempotent per event (client_events, no CHECK list on kinds).
--
-- Choices where the plan left room (written down in STATUS.md by the lead):
--  * reverses_id: app._ledger_post (0230, the one writer) has no parameter for it and entries are append-only. A BEFORE INSERT
--    trigger (ledger_reverses) fills it, only for source_type 'ledger_reversal', only from a row of the private table
--    app.ledger_reversal_tokens (no grant to app_user) that reverse_ledger_entry_once writes in the same transaction and the
--    trigger consumes. Any other insert with that source_type fails invalid_event; no session variable has any effect. _ledger_post is not restated here.
--  * reversal only of source_type 'ledger_manual' entries (not of the go-live / carry-forward opening entries of Tasks 8 / 10).
--  * no partner lines in AN (see above). Old customer / supplier balances that are not in Mosaid go in OD dated books_start
--    against 8900, with the partner on the line (partner lines stay refused in AN).
--  * AN by hand (post, and reversal of an `opening` entry) only inside the first fiscal year (date before the start of the
--    second one, from books_start and fiscal_start_month): 0240 _ledger_is_pair drops opening + AN entries dated on the first
--    day of a later year from the reports. Later years open through the year close (Task 10).
--  * the ledger_reverses trigger guards source_type 'ledger_reversal' only (Task 10 names its own 'period_reversal').

-- ---------------------------------------------------------------------------------------------
-- 1. reverses_id hook
-- ---------------------------------------------------------------------------------------------

-- Private token table (security read M1): app_user has no grant on it and no session variable counts. Only
-- reverse_ledger_entry_once writes it, in the same transaction; the trigger consumes the row (identity: transaction id +
-- the reversal's source_id) and deletes it.
CREATE TABLE app.ledger_reversal_tokens (
  txid        bigint NOT NULL,
  source_id   uuid   NOT NULL,
  reverses_id uuid   NOT NULL,
  PRIMARY KEY (txid, source_id)
);
ALTER TABLE app.ledger_reversal_tokens OWNER TO app_owner;
REVOKE ALL ON app.ledger_reversal_tokens FROM PUBLIC;

CREATE FUNCTION app.tg_ledger_reverses() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    IF NEW.source_type = 'ledger_reversal' THEN
      DELETE FROM app.ledger_reversal_tokens k
       WHERE k.txid = txid_current() AND k.source_id = NEW.source_id
       RETURNING k.reverses_id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      NEW.reverses_id := v;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER ledger_reverses BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_reverses();

-- ---------------------------------------------------------------------------------------------
-- 2. Manual entry
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.post_ledger_entry_once(p_event uuid, p_journal text, p_date date, p_label text, p_ref text, p_lines jsonb)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    v_lines   jsonb := '[]'::jsonb;
    r         record;
    a         public.ledger_accounts;
    v_ds      text;
    v_cs      text;
    v_d       bigint;
    v_c       bigint;
    v_acc     text;
    v_cust    uuid;
    v_sup     uuid;
    v_proj    uuid;
    v_lab     text;
    v_label   text;
    v_entry   uuid;
  BEGIN
    PERFORM app.require_permission('ledger.post_manual');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_journal, p_date, p_label, coalesce(p_ref, ''), p_lines)::text);
    v := app._event_begin(p_event, 'ledger_manual', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;

    IF p_journal IS NULL OR p_journal NOT IN ('OD', 'BQ', 'AN') OR p_date IS NULL OR p_date > app.today()
       OR nullif(btrim(coalesce(p_label, '')), '') IS NULL OR length(btrim(p_label)) > 200
       OR length(btrim(coalesce(p_ref, ''))) > 100
       OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) < 2 OR jsonb_array_length(p_lines) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- AN by hand is the go-live opening only, inside the first fiscal year (0240 _ledger_is_pair would hide a later one).
    IF p_journal = 'AN' AND p_date >= (app._ledger_year_start(v_set.fiscal_start_month, v_set.books_start) + interval '1 year')::date THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    FOR r IN SELECT el.elem, el.ord FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS el (elem, ord) ORDER BY el.ord LOOP
      IF jsonb_typeof(r.elem) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(r.elem) k
                     WHERE k NOT IN ('account', 'account_id', 'debit', 'credit', 'label', 'customer_id', 'supplier_id', 'project_id')) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Amounts: positive integer centimes, exactly one side.
      IF (r.elem ? 'debit' AND jsonb_typeof(r.elem -> 'debit') <> 'number')
         OR (r.elem ? 'credit' AND jsonb_typeof(r.elem -> 'credit') <> 'number') THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_ds := coalesce(r.elem ->> 'debit', '0');
      v_cs := coalesce(r.elem ->> 'credit', '0');
      IF v_ds !~ '^[0-9]{1,15}$' OR v_cs !~ '^[0-9]{1,15}$' THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_d := v_ds::bigint;
      v_c := v_cs::bigint;
      IF (v_d > 0) = (v_c > 0) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      -- Account: by code or by id, of this company.
      IF (r.elem ? 'account') = (r.elem ? 'account_id') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF r.elem ? 'account' THEN
        v_acc := r.elem ->> 'account';
        IF jsonb_typeof(r.elem -> 'account') <> 'string' OR v_acc !~ '^[0-9]{1,10}$' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT * INTO a FROM public.ledger_accounts x WHERE x.company_id = v_company AND x.code = v_acc;
      ELSE
        v_acc := r.elem ->> 'account_id';
        IF jsonb_typeof(r.elem -> 'account_id') <> 'string' OR v_acc !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT * INTO a FROM public.ledger_accounts x WHERE x.company_id = v_company AND x.id = v_acc::uuid;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF app._ledger_is_control(a.id) THEN
        RAISE EXCEPTION 'control_account';
      END IF;
      -- Tags: the partner the account asks for (and no other), the project.
      v_cust := NULL;
      v_sup := NULL;
      v_proj := NULL;
      IF (r.elem ? 'customer_id' AND jsonb_typeof(r.elem -> 'customer_id') <> 'string')
         OR (r.elem ? 'supplier_id' AND jsonb_typeof(r.elem -> 'supplier_id') <> 'string')
         OR (r.elem ? 'project_id' AND jsonb_typeof(r.elem -> 'project_id') <> 'string')
         OR (r.elem ? 'label' AND jsonb_typeof(r.elem -> 'label') <> 'string')
         OR coalesce(r.elem ->> 'customer_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         OR coalesce(r.elem ->> 'supplier_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         OR coalesce(r.elem ->> 'project_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_cust := (r.elem ->> 'customer_id')::uuid;
      v_sup := (r.elem ->> 'supplier_id')::uuid;
      v_proj := (r.elem ->> 'project_id')::uuid;
      v_lab := left(nullif(btrim(coalesce(r.elem ->> 'label', '')), ''), 500);
      IF a.partner_kind IS NOT NULL THEN
        IF p_journal = 'AN' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF (a.partner_kind = 'customer' AND (v_cust IS NULL OR v_sup IS NOT NULL))
           OR (a.partner_kind = 'supplier' AND (v_sup IS NULL OR v_cust IS NOT NULL)) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      ELSIF v_cust IS NOT NULL OR v_sup IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_cust IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = v_cust) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers c WHERE c.company_id = v_company AND c.id = v_sup) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_proj IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects c WHERE c.company_id = v_company AND c.id = v_proj) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account_id', a.id, 'debit', v_d, 'credit', v_c, 'label', v_lab,
        'customer_id', v_cust, 'supplier_id', v_sup, 'project_id', v_proj));
    END LOOP;

    v_label := left(btrim(p_label) || CASE WHEN nullif(btrim(coalesce(p_ref, '')), '') IS NOT NULL THEN ' - réf. ' || btrim(p_ref) ELSE '' END, 500);
    v_entry := app._ledger_post(v_company, p_journal, p_date, p_date, CASE WHEN p_journal = 'AN' THEN 'opening' ELSE 'manual' END,
                                'ledger_manual', p_event, 'post', v_label, v_lines, 'refuse');
    IF v_entry IS NULL THEN
      RAISE EXCEPTION 'invalid_event'; -- the lines net to nothing
    END IF;
    RETURN app._event_end(p_event, 'ledger_manual', h, v_entry);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Reversal
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.reverse_ledger_entry_once(p_event uuid, p_entry_id uuid, p_date date, p_reason text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    e         public.ledger_entries;
    v_journal text;
    v_lines   jsonb;
    v_new     uuid;
  BEGIN
    PERFORM app.require_permission('ledger.post_manual');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_entry_id, p_date, p_reason)::text);
    v := app._event_begin(p_event, 'ledger_reverse', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    IF p_entry_id IS NULL OR p_date IS NULL OR p_date > app.today()
       OR nullif(btrim(coalesce(p_reason, '')), '') IS NULL OR length(btrim(p_reason)) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT * INTO e FROM public.ledger_entries x WHERE x.company_id = v_company AND x.id = p_entry_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Two reversals of the same entry at once: the second waits here, then sees the first one.
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':' || p_entry_id::text, 239));
    IF e.reverses_id IS NOT NULL OR e.source_type <> 'ledger_manual' OR e.origin NOT IN ('manual', 'opening') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_entries x WHERE x.company_id = v_company AND x.reverses_id = e.id) THEN
      RAISE EXCEPTION 'already_reversed';
    END IF;
    IF p_date < e.entry_date
       OR (e.origin = 'opening' AND p_date >= (app._ledger_year_start(v_set.fiscal_start_month, v_set.books_start) + interval '1 year')::date) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT j.code INTO v_journal FROM public.ledger_journals j WHERE j.company_id = v_company AND j.id = e.journal_id;
    SELECT jsonb_agg(jsonb_build_object(
             'account_id', l.account_id, 'debit', l.credit_centimes, 'credit', l.debit_centimes, 'label', l.label,
             'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'project_id', l.project_id,
             'cash_register_id', l.cash_register_id, 'vat_rate_bp', l.vat_rate_bp, 'vat_base', l.vat_base_centimes)
           ORDER BY l.line_no)
      INTO v_lines
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.entry_id = e.id;

    INSERT INTO app.ledger_reversal_tokens (txid, source_id, reverses_id) VALUES (txid_current(), p_event, e.id);
    BEGIN
      v_new := app._ledger_post(v_company, v_journal, p_date, p_date, e.origin, 'ledger_reversal', p_event, 'reverse',
                                left('Annulation : ' || e.label || ' (' || btrim(p_reason) || ')', 500), v_lines, 'refuse');
    EXCEPTION WHEN unique_violation THEN
      -- (company, reverses_id) is unique: a concurrent reversal got there first (the advisory lock makes this a backstop).
      RAISE EXCEPTION 'already_reversed';
    END;
    DELETE FROM app.ledger_reversal_tokens k WHERE k.txid = txid_current() AND k.source_id = p_event;
    IF v_new IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app._event_end(p_event, 'ledger_reverse', h, v_new);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Per-partner view of the receivables / payables checks
-- ---------------------------------------------------------------------------------------------

-- Per customer / supplier: ledger_centimes = what the partner accounts hold (customers: debit - credit; suppliers: credit -
-- debit), manual_centimes = the part that comes from manual entries (origin 'manual', reversals included),
-- documents_centimes = the rest, what invoices, bills and payments explain. Partners with nothing on either side are left out.
CREATE FUNCTION app.ledger_checks_by_partner(p_as_of date DEFAULT NULL)
  RETURNS TABLE (partner_kind text, partner_id uuid, ledger_centimes bigint, manual_centimes bigint, documents_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY
      SELECT q.kind, q.pid, sum(q.v)::bigint,
             coalesce(sum(q.v) FILTER (WHERE q.is_manual), 0)::bigint,
             (sum(q.v) - coalesce(sum(q.v) FILTER (WHERE q.is_manual), 0))::bigint
        FROM (SELECT a.partner_kind AS kind,
                     CASE a.partner_kind WHEN 'customer' THEN l.customer_id ELSE l.supplier_id END AS pid,
                     CASE a.partner_kind WHEN 'customer' THEN l.debit_centimes - l.credit_centimes ELSE l.credit_centimes - l.debit_centimes END AS v,
                     (e.origin = 'manual') AS is_manual
                FROM public.ledger_lines l
                JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind IS NOT NULL
               WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)) q
       WHERE q.pid IS NOT NULL
       GROUP BY q.kind, q.pid
      HAVING sum(q.v) <> 0 OR coalesce(sum(q.v) FILTER (WHERE q.is_manual), 0) <> 0
       ORDER BY q.kind, q.pid;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_ledger_reverses() OWNER TO app_owner;
ALTER FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.reverse_ledger_entry_once(uuid, uuid, date, text) OWNER TO app_owner;
ALTER FUNCTION app.ledger_checks_by_partner(date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_reverses() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reverse_ledger_entry_once(uuid, uuid, date, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_checks_by_partner(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.reverse_ledger_entry_once(uuid, uuid, date, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_checks_by_partner(date) TO app_user;
