-- 0237: books start, activation, replay, pause (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 8 + D6; REVIEW STOP: money, history).
--
-- LOCK RULE (plan, Global Constraints): the ledger takes ledger_settings (FOR SHARE) and one fiscal_periods row (FOR SHARE)
-- wherever a fact row is written, in the middle of business transactions, not last. So any function that locks
-- ledger_settings or a fiscal period FOR UPDATE (activation, settings save, lock / unlock / close) takes NO other business
-- lock after it. ledger_activate / ledger_pause / ledger_resume_once lock the company's ledger_settings row FOR UPDATE first
-- and then only READ documents (the replay reads, the posters take FOR SHARE locks on the settings row we already hold and
-- on one fiscal-period row, and may freeze an item's nature). A posting in flight finishes first, a new one waits.
--
-- What this file adds
--  1. ledger_activations (one row per company: books_start, owner's VAT answer, the result of the run).
--  2. app._ledger_pending_events(company): every event the 8 source tables expect in ledger_source_events (the list the
--     triggers of 0233-0236 follow), minus the ones that already have a row there. Used by the carry-in, the replay and the
--     events_posted check, so the three always agree on what "handled" means (a skip row counts as handled).
--  3. app._ledger_carry_in(company, start) (D6 step 3). Everything dated BEFORE books_start becomes numbered-at-once opening
--     entries (journal AN, origin opening, dated books_start, source type ledger_carry_in) against the opening account:
--       customers / suppliers  the pure builders (D2) are run over the events before the start; only their lines on partner
--                              accounts (partner_kind set: 3421 3423 3425 4411 4413 4415 ...) are kept and netted per account
--                              and partner. Retenue de garantie on pre-go-live invoices is therefore carried on 3423, and a
--                              release after go-live leaves 3423 at 0. Releases, withholdings and payments before the start net in.
--       stock                  per stock account, the stored value of every movement dated before the start, per FROZEN item
--                              nature. Both stock modes. This is exactly the stock check at books_start - 1.
--       cash                   per cash box, the sum of its cash movements before the start (tagged with the box).
--       instruments            cheques / LCN on their own accounts (51111 51112 51132, 51419 unless it is the bank): the
--                              payments whose last status on books_start - 1 sits there. (3425 / 4415 are partner accounts,
--                              they come with the partner lines.)
--     The books opening is never recognised afterwards by journal AN or by origin: the stock month entry and the checks use
--     books_start and the carry-in key, nothing else. Every event dated before the start is then marked before_start.
--  4. app._ledger_replay(company, from) (D6 step 4 and the pause exit): every pending event dated on or after `from`, in date
--     order, originals before reversals (an expense's confirm before its cancel, a movement before its reversal), through the
--     POSTERS of 0233-0236 (never the pure parts). An expense cancel whose confirm was carried in (no entry) reverses the
--     confirm's lines (see 5).
--  5. app._ledger_lines_expense restated (0234 is another lane's file; ONE change, in the cancel branch): a cancel whose
--     confirm is marked before_start has no entry to swap, so it swaps the lines the confirm builder returns now. Without it
--     that cancel stays unhandled forever (events_posted red). Everything else is the 0234 body, unchanged.
--  6. app.ledger_activate(start, recovers_vat, dry_run), app.ledger_activate_once(event, start, recovers_vat),
--     app.ledger_pause(), app.ledger_resume_once(event). Owner only (activation also needs periods.close). A dry run does all
--     the work inside a sub-transaction and rolls it back, then returns the checks; a real run that is not clean raises
--     ledger_mismatch (nothing is recorded, the same request can be retried after the fix).
--  7. app._ledger_checks_activation(as_of): rows events_posted (blocking) and opening_account (the balance of 8900, NOT blocking
--     here: it blocks the first year close, Task 10). The lead adds ONE line to app.ledger_checks in 0243 (see STATUS).
--  8. app.ledger_checks_by_partner(kind[, as_of]): drill-down of receivables / payables per partner.
--  9. A guard trigger on ledger_settings: no stock-mode change while paused (live = false after books_start was set).
--
-- Choices where the plan left room (written down in STATUS.md): one carry-in entry per family (customers, suppliers, stock,
-- cash, instruments) so each reads "Dr account / Cr 8900"; the result of a resume is the company id; a paused company can only
-- be switched back on with ledger_resume_once (ledger_activate then answers invalid_transition); a document dated before books_start can no longer be typed during a pause (H2 guard triggers: period_locked), except supplier bills / expenses, which slide at the replay. New error codes raised here: basis_conflict, ledger_mismatch (to add to contract / api / web).

-- ---------------------------------------------------------------------------------------------
-- 1. ledger_activations
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_activations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  books_start   date NOT NULL,
  recovers_vat  boolean NOT NULL,
  result        jsonb NOT NULL,
  by            uuid NOT NULL,
  at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.ledger_activations OWNER TO app_owner;
CREATE TRIGGER ledger_activations_immutable BEFORE UPDATE OR DELETE ON public.ledger_activations
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER ledger_activations_no_truncate BEFORE TRUNCATE ON public.ledger_activations
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER audit_row AFTER INSERT ON public.ledger_activations
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
ALTER TABLE public.ledger_activations ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_activations_select ON public.ledger_activations FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_activations TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Guard: no stock-mode change while paused
-- ---------------------------------------------------------------------------------------------

-- Paused = not live after books_start was set (activation sets both; only ledger_pause clears live). Replaying a pause
-- under another stock mode would book part of the history one way and part the other.
CREATE FUNCTION app.tg_ledger_settings_paused_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.stock_posting IS DISTINCT FROM OLD.stock_posting AND NOT OLD.live AND OLD.books_start IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER ledger_settings_paused_guard BEFORE UPDATE OF stock_posting ON public.ledger_settings
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_settings_paused_guard();

-- Security read H2 / verdict X1: once a company has been activated (live OR paused) nothing can be typed into the carried-in
-- past. Live, most posters refuse it (period_locked) but the stock poster would skip it as before_start and leave the stock
-- check red for good; paused, every trigger is silent. These BEFORE triggers refuse it at entry time in both states. Covered: invoices / credit notes / customer openings (becoming posted), the
-- release of a retenue, payment status rows, cash box moves that post by themselves (opening, to_bank, from_bank,
-- count_adjustment), stock movements, VAT withholdings (record and cancel), supplier openings. NOT covered on purpose: supplier
-- bills and expenses dated before the start (live they slide to the first open day; the replay of a resume does the same).
CREATE FUNCTION app.tg_ledger_pause_past_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_set  public.ledger_settings;
    v_date date;
  BEGIN
    -- FOR SHARE: the same lock the posters take, so a pause in flight is seen.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF NOT FOUND OR v_set.books_start IS NULL THEN
      RETURN NEW;
    END IF;
    IF TG_TABLE_NAME = 'invoices' THEN
      IF NEW.status = 'posted' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'posted') THEN
        v_date := NEW.invoice_date;
      END IF;
    ELSIF TG_TABLE_NAME = 'invoice_holdbacks' THEN
      IF NEW.released_on IS NOT NULL AND (TG_OP = 'INSERT' OR OLD.released_on IS NULL) THEN
        v_date := NEW.released_on;
      END IF;
    ELSIF TG_TABLE_NAME = 'payment_status_history' THEN
      v_date := NEW.on_day;
    ELSIF TG_TABLE_NAME = 'cash_movements' THEN
      IF NEW.kind IN ('opening', 'to_bank', 'from_bank', 'count_adjustment') THEN
        v_date := NEW.occurred_on;
      END IF;
    ELSIF TG_TABLE_NAME = 'stock_movements' THEN
      v_date := app._casablanca_day(NEW.occurred_at);
    ELSIF TG_TABLE_NAME = 'ledger_vat_withholdings' THEN
      v_date := CASE WHEN TG_OP = 'INSERT' THEN NEW.withheld_on ELSE NEW.cancelled_on END;
    ELSIF TG_TABLE_NAME = 'supplier_invoices' THEN
      IF NEW.kind::text = 'opening' AND NEW.status::text = 'confirmed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'confirmed') THEN
        v_date := NEW.invoice_date;
      END IF;
    END IF;
    IF v_date IS NOT NULL AND v_date < v_set.books_start THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    -- Integration (verdict-t10 X1): while PAUSED a document dated in a LOCKED month would make the resume fail for good
    -- (the replay posts it with late = refuse, and a month cannot be unlocked while paused). So it is refused here, for the
    -- tables whose poster refuses. Stock movements (the poster slides them) are not refused.
    IF v_date IS NOT NULL AND NOT v_set.live AND TG_TABLE_NAME <> 'stock_movements'
       AND EXISTS (SELECT 1 FROM public.fiscal_periods p
                    WHERE p.company_id = NEW.company_id AND p.status = 'locked' AND v_date BETWEEN p.start_date AND p.end_date) THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER ledger_pause_guard BEFORE INSERT OR UPDATE OF status ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT OR UPDATE OF released_on ON public.invoice_holdbacks
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT ON public.payment_status_history
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT OR UPDATE OF cancelled_at ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT OR UPDATE OF status ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. The events the triggers expect, and which of them have no source-event row yet
-- ---------------------------------------------------------------------------------------------

-- One row per (source type, source id, event). The list follows the triggers of 0233-0236 exactly:
--   invoice/post (status posted), invoice_holdback/release (retenue_garantie with released_on), supplier_invoice/confirm,
--   expense/confirm (confirmed, or cancelled after a confirm) and expense/cancel, payment/status:<seq> (every history row),
--   cash_movement/move (every row), stock_movement/move (every row), vat_withholding/record and /cancel.
-- rnk 0 = an original, 1 = a reversal (expense cancel, movement reversal, withholding cancel): originals first on the same day.
CREATE FUNCTION app._ledger_pending_events(p_company uuid)
  RETURNS TABLE (source_type text, source_id uuid, source_event text, event_date date, rnk integer, ord1 timestamptz, ord2 bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.source_type, x.source_id, x.source_event, x.event_date, x.rnk, x.ord1, x.ord2
      FROM (
        SELECT 'invoice'::text AS source_type, i.id AS source_id, 'post'::text AS source_event, i.invoice_date AS event_date,
               0 AS rnk, i.posted_at AS ord1, 0::bigint AS ord2
          FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'
        UNION ALL
        SELECT 'invoice_holdback', h.id, 'release', h.released_on, 0, h.created_at, 0
          FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.kind = 'retenue_garantie' AND h.released_on IS NOT NULL
        UNION ALL
        SELECT 'supplier_invoice', s.id, 'confirm', s.invoice_date, 0, s.decided_at, 0
          FROM public.supplier_invoices s WHERE s.company_id = p_company AND s.status::text = 'confirmed'
        UNION ALL
        SELECT 'expense', e.id, 'confirm', e.expense_date, 0, e.decided_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
        UNION ALL
        SELECT 'expense', e.id, 'cancel', app._casablanca_day(e.cancelled_at), 1, e.cancelled_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text = 'cancelled'
        UNION ALL
        SELECT 'payment', h.payment_id, 'status:' || h.seq::text, h.on_day, 0, h.changed_at, h.seq
          FROM public.payment_status_history h WHERE h.company_id = p_company
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
          FROM public.cash_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'stock_movement', m.id, 'move', app._casablanca_day(m.occurred_at),
               CASE WHEN m.movement_type::text = 'reversal' THEN 1 ELSE 0 END, m.created_at, 0
          FROM public.stock_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'record', w.withheld_on, 0, w.created_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'cancel', w.cancelled_on, 1, w.cancelled_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company AND w.cancelled_at IS NOT NULL
      ) x
     WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = p_company AND ev.source_type = x.source_type AND ev.source_id = x.source_id
                          AND ev.source_event = x.source_event)
  $$;

-- The pure builder of one event (D2). Only the sources that can touch a partner account are needed by the carry-in.
CREATE FUNCTION app._ledger_event_lines(p_type text, p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type = 'invoice' THEN
      RETURN app._ledger_lines_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      RETURN app._ledger_lines_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      RETURN app._ledger_lines_supplier_invoice(p_id);
    ELSIF p_type = 'payment' THEN
      RETURN app._ledger_lines_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'vat_withholding' THEN
      RETURN app._ledger_lines_vat_withholding(p_id, p_event);
    END IF;
    RETURN NULL;
  END
  $$;

-- The poster of one event (what the trigger of that source calls).
CREATE FUNCTION app._ledger_event_post(p_type text, p_id uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type = 'invoice' THEN
      PERFORM app._ledger_from_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      PERFORM app._ledger_from_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      PERFORM app._ledger_from_supplier_invoice(p_id);
    ELSIF p_type = 'expense' THEN
      PERFORM app._ledger_from_expense(p_id, p_event);
    ELSIF p_type = 'payment' THEN
      PERFORM app._ledger_from_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'cash_movement' THEN
      PERFORM app._ledger_from_cash_movement(p_id);
    ELSIF p_type = 'stock_movement' THEN
      PERFORM app._ledger_from_stock_movement(p_id);
    ELSIF p_type = 'vat_withholding' THEN
      PERFORM app._ledger_from_vat_withholding(p_id, p_event);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Expense cancel after a carried-in confirm (restated from 0234; the cancel branch only)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ledger_lines_expense(p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e         public.expenses;
    v_ht      boolean;
    v_acc     uuid;
    v_ded     boolean;
    v_class2  boolean;
    v_vatacc  uuid;
    v_pay     uuid;
    v_label   text;
    v_base    bigint;
    v_lines   jsonb;
    v_journal text;
    v_entry   uuid;
    v_day     date;
    v_conf    jsonb;
  BEGIN
    SELECT * INTO e FROM public.expenses x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_event NOT IN ('confirm', 'cancel') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_label := 'Dépense ' || coalesce(e.year::text || '/' || e.number::text, '');

    IF p_event = 'cancel' THEN
      SELECT en.id, j.code INTO v_entry, v_journal
        FROM public.ledger_entries en JOIN public.ledger_journals j ON j.company_id = en.company_id AND j.id = en.journal_id
       WHERE en.company_id = e.company_id AND en.source_type = 'expense' AND en.source_id = e.id AND en.source_event = 'confirm';
      v_day := app._casablanca_day(e.cancelled_at);
      IF v_entry IS NULL THEN
        -- Task 8: the confirm was carried in at activation (before books_start, no entry): the cancel reverses what the
        -- confirm builder returns now. Any other missing confirm keeps the 0234 answer (NULL: nothing to reverse yet).
        IF NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = e.company_id AND ev.source_type = 'expense' AND ev.source_id = e.id
                          AND ev.source_event = 'confirm' AND ev.reason = 'before_start') THEN
          RETURN NULL;
        END IF;
        v_conf := app._ledger_lines_expense(p_id, 'confirm');
        SELECT jsonb_agg(jsonb_build_object('account_id', l.elem -> 'account_id', 'debit', coalesce(l.elem -> 'credit', '0'::jsonb),
                                            'credit', coalesce(l.elem -> 'debit', '0'::jsonb),
                                            'supplier_id', l.elem -> 'supplier_id', 'project_id', l.elem -> 'project_id',
                                            'cash_register_id', l.elem -> 'cash_register_id',
                                            'vat_rate_bp', l.elem -> 'vat_rate_bp', 'vat_base', l.elem -> 'vat_base',
                                            'label', 'Annulation ' || v_label) ORDER BY l.ord)
          INTO v_lines
          FROM jsonb_array_elements(v_conf -> 'lines') WITH ORDINALITY AS l (elem, ord);
        RETURN jsonb_build_object('journal', v_conf ->> 'journal', 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'slide',
                                  'label', 'Annulation ' || v_label, 'lines', v_lines);
      END IF;
      SELECT jsonb_agg(jsonb_build_object('account_id', l.account_id, 'debit', l.credit_centimes, 'credit', l.debit_centimes,
                                          'supplier_id', l.supplier_id, 'project_id', l.project_id, 'cash_register_id', l.cash_register_id,
                                          'vat_rate_bp', l.vat_rate_bp, 'vat_base', l.vat_base_centimes, 'label', 'Annulation ' || v_label)
                       ORDER BY l.line_no)
        INTO v_lines
        FROM public.ledger_lines l WHERE l.company_id = e.company_id AND l.entry_id = v_entry;
      RETURN jsonb_build_object('journal', v_journal, 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'slide',
                                'label', 'Annulation ' || v_label, 'lines', v_lines);
    END IF;

    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = e.company_id;
    SELECT g.acc_id, g.deductible INTO v_acc, v_ded FROM app._ledger_expense_rule(e.id) g;
    SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = e.company_id AND a.id = v_acc;
    IF e.paid_from = 'cash' THEN
      v_pay := (app._ledger_rule(e.company_id, 'cash', 'cash_register', e.cash_register_id)).account_id;
      v_journal := 'CS';
    ELSE
      v_pay := (app._ledger_rule(e.company_id, 'bank')).account_id;
      v_journal := 'BQ';
    END IF;

    IF v_ht AND v_ded AND e.vat_centimes > 0 THEN
      v_base := e.total_centimes - e.vat_centimes;
      v_vatacc := (app._ledger_rule(e.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, e.vat_rate_bp)).account_id;
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_acc, 'debit', v_base, 'project_id', e.project_id, 'supplier_id', e.supplier_id, 'label', v_label),
        jsonb_build_object('account_id', v_vatacc, 'debit', e.vat_centimes, 'vat_rate_bp', e.vat_rate_bp, 'vat_base', v_base,
                           'supplier_id', e.supplier_id, 'label', 'TVA récupérable'));
    ELSE
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_acc, 'debit', e.total_centimes, 'project_id', e.project_id, 'supplier_id', e.supplier_id, 'label', v_label));
    END IF;
    v_lines := v_lines || jsonb_build_array(
      jsonb_build_object('account_id', v_pay, 'credit', e.total_centimes, 'cash_register_id', e.cash_register_id, 'label', v_label));

    RETURN jsonb_build_object('journal', v_journal, 'date', e.expense_date, 'doc_date', e.expense_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Carry-in (D6 step 3)
-- ---------------------------------------------------------------------------------------------

-- One opening entry: the given lines plus ONE line on the opening account for their net. Nothing to post -> NULL.
CREATE FUNCTION app._ledger_carry_post(p_company uuid, p_start date, p_event text, p_label text, p_lines jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_net  bigint;
    v_open uuid;
  BEGIN
    IF p_lines IS NULL OR jsonb_array_length(p_lines) = 0 THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(sum(coalesce(x.debit, 0) - coalesce(x.credit, 0)), 0) INTO v_net
      FROM jsonb_to_recordset(p_lines) AS x (debit bigint, credit bigint);
    v_open := (app._ledger_rule(p_company, 'opening_balance')).account_id;
    IF v_net > 0 THEN
      p_lines := p_lines || jsonb_build_array(jsonb_build_object('account_id', v_open, 'credit', v_net, 'label', p_label));
    ELSIF v_net < 0 THEN
      p_lines := p_lines || jsonb_build_array(jsonb_build_object('account_id', v_open, 'debit', -v_net, 'label', p_label));
    END IF;
    RETURN app._ledger_post(p_company, 'AN', p_start, p_start, 'opening', 'ledger_carry_in', p_company, p_event, p_label, p_lines, 'refuse');
  END
  $$;

-- Posts the opening entries of everything dated before p_start and marks those events before_start.
-- Needs ledger_settings.books_start already set to p_start (the ledger writer refuses earlier dates). Returns the number of entries.
CREATE FUNCTION app._ledger_carry_in(p_company uuid, p_start date) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_n     integer := 0;
    v_lines jsonb;
    v_id    uuid;
    b       record;
    v_acc   uuid;
    v_amt   bigint;
  BEGIN
    -- Customers and suppliers: the pure builders over the events before the start, partner-account lines only, netted.
    FOR b IN SELECT * FROM (VALUES ('customer', 'carry_in:customers', 'Report des soldes clients'),
                                   ('supplier', 'carry_in:suppliers', 'Report des soldes fournisseurs')) AS q (kind, event, label) LOOP
      WITH ev AS MATERIALIZED (
        SELECT p.source_type, p.source_id, p.source_event
          FROM app._ledger_pending_events(p_company) p
         WHERE p.event_date < p_start AND p.source_type IN ('invoice', 'invoice_holdback', 'supplier_invoice', 'payment', 'vat_withholding')
      ), net AS (
        SELECT x.account_id, x.customer_id, x.supplier_id,
               sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) AS net
          FROM ev
          CROSS JOIN LATERAL app._ledger_event_lines(ev.source_type, ev.source_id, ev.source_event) j
          CROSS JOIN LATERAL jsonb_to_recordset(coalesce(j -> 'lines', '[]'::jsonb))
                 AS x (account_id uuid, debit bigint, credit bigint, customer_id uuid, supplier_id uuid)
          JOIN public.ledger_accounts a ON a.company_id = p_company AND a.id = x.account_id AND a.partner_kind = b.kind
         GROUP BY x.account_id, x.customer_id, x.supplier_id
        HAVING sum(coalesce(x.debit, 0)) - sum(coalesce(x.credit, 0)) <> 0
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', n.account_id, 'debit', greatest(n.net, 0), 'credit', greatest(-n.net, 0),
                                                   'customer_id', n.customer_id, 'supplier_id', n.supplier_id, 'label', b.label)), '[]'::jsonb)
        INTO v_lines FROM net n;
      v_id := app._ledger_carry_post(p_company, p_start, b.event, b.label, v_lines);
      IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;
    END LOOP;

    -- Stock: the stored value of every movement before the start, per frozen nature, per stock account (the stock check at start - 1).
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', s.account_id, 'debit', greatest(s.net, 0), 'credit', greatest(-s.net, 0),
                                                 'label', 'Report du stock')), '[]'::jsonb)
      INTO v_lines
      FROM (
        SELECT k.account_id, sum(k.net)::bigint AS net
          FROM (SELECT (app._ledger_rule(p_company, app._ledger_nature_key('stock_', v.nature))).account_id AS account_id, v.net
                  FROM (SELECT n.nature, sum(m.value_centimes)::bigint AS net
                          FROM public.stock_movements m
                          JOIN public.ledger_item_natures n ON n.company_id = m.company_id AND n.item_id = m.item_id
                         WHERE m.company_id = p_company AND app._casablanca_day(m.occurred_at) < p_start
                         GROUP BY n.nature) v) k
         GROUP BY k.account_id
        HAVING sum(k.net) <> 0
      ) s;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:stock', 'Report du stock', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cash: per box, the sum of its movements before the start.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', (app._ledger_rule(p_company, 'cash', 'cash_register', c.register_id)).account_id,
                                                 'debit', greatest(c.net, 0), 'credit', greatest(-c.net, 0),
                                                 'cash_register_id', c.register_id, 'label', 'Report de caisse')), '[]'::jsonb)
      INTO v_lines
      FROM (SELECT m.register_id, sum(m.amount_centimes)::bigint AS net
              FROM public.cash_movements m
             WHERE m.company_id = p_company AND m.occurred_on < p_start
             GROUP BY m.register_id
            HAVING sum(m.amount_centimes) <> 0) c;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:cash', 'Report de caisse', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Cheques and LCN on their own (non partner) accounts: payments whose last status on start - 1 sits there.
    v_lines := '[]'::jsonb;
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'in',  'cheque', ARRAY['deposited']::text[],              1),
        ('notes_deposited',   'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (key, direction, method, statuses, sign)
    LOOP
      v_acc := (app._ledger_rule(p_company, b.key)).account_id;
      IF EXISTS (SELECT 1 FROM public.ledger_accounts a WHERE a.company_id = p_company AND a.id = v_acc AND a.partner_kind IS NOT NULL) THEN
        CONTINUE;   -- a partner account: its balance came with the partner lines
      END IF;
      IF b.key = 'cheques_issued' AND EXISTS (SELECT 1 FROM public.ledger_account_rules r WHERE r.company_id = p_company AND r.key = 'bank' AND r.account_id = v_acc) THEN
        CONTINUE;   -- pointed to the bank: nothing sits on its own account
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0)::bigint INTO v_amt
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = p_company AND hh.on_day < p_start
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = p_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      IF v_amt <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc,
          CASE WHEN b.sign > 0 THEN 'debit' ELSE 'credit' END, v_amt, 'label', 'Report des chèques et effets'));
      END IF;
    END LOOP;
    v_id := app._ledger_carry_post(p_company, p_start, 'carry_in:instruments', 'Report des chèques et effets', v_lines);
    IF v_id IS NOT NULL THEN v_n := v_n + 1; END IF;

    -- Everything before the start is now handled: a row per event, so events_posted does not count it.
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    SELECT p_company, p.source_type, p.source_id, p.source_event, NULL, 'before_start'
      FROM app._ledger_pending_events(p_company) p
     WHERE p.event_date < p_start
    ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
    RETURN v_n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Replay (D6 step 4; also the exit of a pause)
-- ---------------------------------------------------------------------------------------------

-- Every pending event dated on or after p_from, through the posters, in date order (originals before reversals on the same
-- day). Events dated before p_from are left alone, except supplier bills and expenses (they slide to the first open day, as when
-- live; at activation the carry-in has already marked the old ones). Returns how many events were handed to a poster.
CREATE FUNCTION app._ledger_replay(p_company uuid, p_from date) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r   record;
    v_n integer := 0;
  BEGIN
    -- Speed (Fix A): the whole replay is one transaction, so autovacuum never analyzes the rows it writes and the planner keeps
    -- the row counts of the empty tables (every insert then scans the whole ledger: quadratic). ANALYZE (owner = app_owner, allowed
    -- in a transaction) before the loop, every 1 000 events, and once after it so the checks that follow plan on real numbers.
    ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
    FOR r IN
      SELECT p.source_type, p.source_id, p.source_event
        FROM app._ledger_pending_events(p_company) p
       WHERE p.event_date >= p_from OR p.source_type IN ('supplier_invoice', 'expense')   -- bills / expenses typed during a pause slide (H2)
          -- cash rows that only get a skip row (written by an expense / a payment), whatever their date (X2)
          OR (p.source_type = 'cash_movement' AND EXISTS (SELECT 1 FROM public.cash_movements m
                                                           WHERE m.id = p.source_id AND m.kind IN ('expense', 'reversal', 'payment_in', 'payment_out')))
       ORDER BY p.event_date, p.rnk, p.ord1, p.ord2, p.source_type, p.source_id
    LOOP
      PERFORM app._ledger_event_post(r.source_type, r.source_id, r.source_event);
      v_n := v_n + 1;
      IF v_n % 1000 = 0 THEN
        ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
      END IF;
      -- A cancel with no confirm entry to reverse writes no row of its own (0234): inside a replay the confirm came first, so
      -- if it is still missing there is nothing to reverse and the event is handled.
      IF r.source_type = 'expense' AND r.source_event = 'cancel'
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = p_company AND ev.source_type = r.source_type AND ev.source_id = r.source_id
                            AND ev.source_event = r.source_event) THEN
        PERFORM app._ledger_skip(p_company, r.source_type, r.source_id, r.source_event, 'no_confirm_entry');
      END IF;
    END LOOP;
    ANALYZE public.ledger_entries; ANALYZE public.ledger_lines; ANALYZE public.ledger_source_events;
    RETURN v_n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Checks of this task (area function; the lead adds one line to app.ledger_checks in 0243)
-- ---------------------------------------------------------------------------------------------

--   events_posted    source rows of the 8 source tables with no ledger_source_events row (a skip row counts as handled). Blocking.
--   opening_account  balance of the opening account (8900): "bilan d'ouverture déséquilibré" while not 0. NOT blocking: it blocks
--                    the first year close (Task 10), not activation or a month lock.
-- Rows exist from the moment books_start is set, so a PAUSED ledger (live = false) still shows events_posted.
CREATE FUNCTION app._ledger_checks_activation(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_n       bigint;
    v_bal     bigint;
    v_open    uuid;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR v_set.books_start IS NULL THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_n FROM app._ledger_pending_events(v_company) p WHERE p_as_of IS NULL OR p.event_date <= p_as_of;
    RETURN QUERY SELECT 'events_posted'::text, 'Documents sans écriture ni raison de saut'::text, 0::bigint, v_n, v_n, true;
    v_open := (app._ledger_rule(v_company, 'opening_balance')).account_id;
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_bal
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_open AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    RETURN QUERY SELECT 'opening_account'::text, 'Bilan d''ouverture déséquilibré (compte 8900)'::text, 0::bigint, v_bal, v_bal, false;
  END
  $$;

-- Drill-down of receivables ('customer') or payables ('supplier') per partner: what the documents say, what the books say.
-- Same formulas as the receivables / payables rows of ledger_checks (0243); only partners with a figure are listed.
CREATE FUNCTION app.ledger_checks_by_partner(p_kind text, p_as_of date DEFAULT NULL)
  RETURNS TABLE (partner_id uuid, partner_name text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
  BEGIN
    PERFORM app.require_permission('ledger.view');
    IF p_kind IS NULL OR p_kind NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'customer' THEN
      RETURN QUERY
        WITH docs AS (
          SELECT i.customer_id AS pid, sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)::bigint AS v
            FROM public.invoices i
           WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(h.amount_centimes)::bigint
            FROM public.invoice_holdbacks h
            JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
           WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
             AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.customer_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'in'
             AND (st.status::text IN ('cleared', 'deposited') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, -sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT i.customer_id, sum(w.amount_centimes)::bigint
            FROM public.ledger_vat_withholdings w
            JOIN public.invoices i ON i.company_id = w.company_id AND i.id = w.invoice_id
           WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT l.customer_id, sum(l.debit_centimes - l.credit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.customer_id AS pid, sum(l.debit_centimes - l.credit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.customers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    ELSE
      RETURN QUERY
        WITH docs AS (
          SELECT s.supplier_id AS pid, sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)::bigint AS v
            FROM public.supplier_invoices s
           WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
           GROUP BY 1
          UNION ALL
          SELECT p.supplier_id, -sum(p.amount_centimes)::bigint
            FROM public.payments p
            JOIN LATERAL (SELECT hh.status FROM public.payment_status_history hh
                           WHERE hh.company_id = p.company_id AND hh.payment_id = p.id AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
                           ORDER BY hh.seq DESC LIMIT 1) st ON true
           WHERE p.company_id = v_company AND p.direction = 'out'
             AND (st.status::text = 'cleared' OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))
           GROUP BY 1
          UNION ALL
          SELECT l.supplier_id, sum(l.credit_centimes - l.debit_centimes)::bigint
            FROM public.ledger_lines l
            JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
           GROUP BY 1
        ), exp AS (
          SELECT d.pid, sum(d.v)::bigint AS v FROM docs d GROUP BY d.pid
        ), act AS (
          SELECT l.supplier_id AS pid, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
            FROM public.ledger_lines l
            JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
           WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
           GROUP BY 1
        )
        SELECT coalesce(e.pid, a.pid), c.name, coalesce(e.v, 0)::bigint, coalesce(a.v, 0)::bigint, (coalesce(a.v, 0) - coalesce(e.v, 0))::bigint
          FROM exp e
          FULL JOIN act a ON a.pid = e.pid
          LEFT JOIN public.suppliers c ON c.company_id = v_company AND c.id = coalesce(e.pid, a.pid)
         WHERE coalesce(e.v, 0) <> 0 OR coalesce(a.v, 0) <> 0
         ORDER BY abs(coalesce(a.v, 0) - coalesce(e.v, 0)) DESC, c.name;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Activation, pause, resume
-- ---------------------------------------------------------------------------------------------

-- All checks (ledger_checks + this task's rows, one row per code) as jsonb, and the blocking differences.
CREATE FUNCTION app._ledger_checks_json(OUT p_all jsonb, OUT p_bad jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'label', c.label, 'expected', c.expected_centimes,
                                                 'actual', c.actual_centimes, 'diff', c.diff_centimes, 'blocking', c.blocking) ORDER BY c.code), '[]'::jsonb),
           coalesce(jsonb_agg(jsonb_build_object('code', c.code, 'label', c.label, 'expected', c.expected_centimes,
                                                 'actual', c.actual_centimes, 'diff', c.diff_centimes) ORDER BY c.code)
                    FILTER (WHERE c.blocking AND c.diff_centimes <> 0), '[]'::jsonb)
      FROM (SELECT DISTINCT ON (x.code) x.code, x.label, x.expected_centimes, x.actual_centimes, x.diff_centimes, x.blocking
              FROM (SELECT * FROM app.ledger_checks()
                    UNION ALL
                    SELECT * FROM app._ledger_checks_activation()) x
             ORDER BY x.code) c
  $$;

-- D6. p_dry_run: everything is done and rolled back, the answer holds the checks. A real run that is not clean raises
-- ledger_mismatch (nothing recorded). Answer: { ok, dry_run, books_start, carry_in_entries, events_replayed, checks, diffs, ms,
-- activation_id (real run only) }.
CREATE FUNCTION app.ledger_activate(p_books_start date, p_recovers_vat boolean, p_dry_run boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid;
    v_set      public.ledger_settings;
    v_basis    text;
    v_t0       timestamptz := clock_timestamp();
    v_carry    integer := 0;
    v_replayed integer := 0;
    v_totals   jsonb := '[]'::jsonb;
    v_all      jsonb;
    v_bad      jsonb;
    v_ok       boolean;
    v_res      jsonb;
    v_id       uuid;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.require_owner();
    IF p_books_start IS NULL OR p_recovers_vat IS NULL OR p_dry_run IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF extract(day FROM p_books_start) <> 1 OR p_books_start > app.today() OR p_books_start < DATE '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- First lock: the company's switch row. Only reads of documents follow (lock rule above).
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_set.live THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company) THEN
      RAISE EXCEPTION 'invalid_transition';   -- paused: switch back on with ledger_resume_once
    END IF;
    SELECT c.cost_basis::text INTO v_basis FROM public.companies c WHERE c.id = v_company;
    IF v_basis = 'ttc' AND (p_recovers_vat OR EXISTS (SELECT 1 FROM public.invoices i
                                                       WHERE i.company_id = v_company AND i.status = 'posted' AND i.vat_centimes > 0)) THEN
      RAISE EXCEPTION 'basis_conflict';
    END IF;

    BEGIN
      -- books start + live first: the posters and the checks read both; a dry run rolls all of this back.
      UPDATE public.ledger_settings s SET books_start = p_books_start, live = true, live_at = now(), updated_at = now()
       WHERE s.company_id = v_company;
      -- Step 2: freeze the nature of every item that has movements; the fiscal years from the start to the next one.
      PERFORM app._item_nature(x.item_id)
        FROM (SELECT DISTINCT m.item_id FROM public.stock_movements m WHERE m.company_id = v_company) x;
      PERFORM app._ledger_ensure_period(v_company, p_books_start);
      PERFORM app._ledger_ensure_period(v_company, (p_books_start + interval '1 year')::date);
      -- Steps 3 and 4.
      v_carry := app._ledger_carry_in(v_company, p_books_start);
      SELECT coalesce(jsonb_agg(jsonb_build_object('account', q.code, 'name', q.name, 'debit', q.dr, 'credit', q.cr) ORDER BY q.code), '[]'::jsonb) INTO v_totals
        FROM (SELECT a.code, a.name, sum(l.debit_centimes)::bigint AS dr, sum(l.credit_centimes)::bigint AS cr
                FROM public.ledger_lines l
                JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
               WHERE l.company_id = v_company AND e.source_type = 'ledger_carry_in'
               GROUP BY a.code, a.name) q;
      v_replayed := app._ledger_replay(v_company, p_books_start);
      -- Step 5.
      SELECT c.p_all, c.p_bad INTO v_all, v_bad FROM app._ledger_checks_json() c;
      v_ok := jsonb_array_length(v_bad) = 0;
      v_res := jsonb_build_object('ok', v_ok, 'dry_run', p_dry_run, 'books_start', p_books_start,
                                  'carry_in_entries', v_carry, 'carry_in_totals', v_totals, 'events_replayed', v_replayed,
                                  'checks', v_all, 'diffs', v_bad);
      IF p_dry_run THEN
        RAISE EXCEPTION 'dry run' USING ERRCODE = 'P0A01';
      END IF;
    EXCEPTION WHEN SQLSTATE 'P0A01' THEN
      NULL;   -- the sub-transaction is rolled back; v_res keeps its value
    END;

    IF p_dry_run THEN
      RETURN v_res || jsonb_build_object('ms', round(extract(epoch FROM clock_timestamp() - v_t0) * 1000));
    END IF;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = (SELECT string_agg(d ->> 'code', ', ') FROM jsonb_array_elements(v_bad) d);
    END IF;
    v_res := v_res || jsonb_build_object('ms', round(extract(epoch FROM clock_timestamp() - v_t0) * 1000));
    INSERT INTO public.ledger_activations (company_id, books_start, recovers_vat, result, by)
    VALUES (v_company, p_books_start, p_recovers_vat, v_res, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_res || jsonb_build_object('activation_id', v_id);
  END
  $$;

CREATE FUNCTION app.ledger_activate_once(p_event uuid, p_books_start date, p_recovers_vat boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h   text;
    v   uuid;
    res jsonb;
  BEGIN
    PERFORM app.require_permission('periods.close');
    PERFORM app.require_owner();
    h := md5(jsonb_build_array(p_books_start, p_recovers_vat)::text);
    v := app._event_begin(p_event, 'ledger_activate', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    res := app.ledger_activate(p_books_start, p_recovers_vat, false);
    RETURN app._event_end(p_event, 'ledger_activate', h, (res ->> 'activation_id')::uuid);
  END
  $$;

-- Emergency exit (D2): business goes on without postings. Owner only.
CREATE FUNCTION app.ledger_pause() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    v_set     public.ledger_settings;
  BEGIN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_set.live THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.ledger_settings s SET live = false, updated_at = now() WHERE s.company_id = v_company;
  END
  $$;

-- After the fix: replay what was missed (same code as the activation), run the checks, switch back on. Not clean ->
-- ledger_mismatch and nothing changes. Result = the company id.
CREATE FUNCTION app.ledger_resume_once(p_event uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
    h         text := md5('ledger_resume');
    v         uuid;
    v_set     public.ledger_settings;
    v_bad     jsonb;
  BEGIN
    v := app._event_begin(p_event, 'ledger_resume', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_set.live OR v_set.books_start IS NULL OR NOT EXISTS (SELECT 1 FROM public.ledger_activations a WHERE a.company_id = v_company) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.ledger_settings s SET live = true, updated_at = now() WHERE s.company_id = v_company;
    PERFORM app._ledger_replay(v_company, v_set.books_start);
    SELECT c.p_bad INTO v_bad FROM app._ledger_checks_json() c;
    IF jsonb_array_length(v_bad) > 0 THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = (SELECT string_agg(d ->> 'code', ', ') FROM jsonb_array_elements(v_bad) d);
    END IF;
    RETURN app._event_end(p_event, 'ledger_resume', h, v_company);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_ledger_settings_paused_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_ledger_pause_past_guard() OWNER TO app_owner;
ALTER FUNCTION app._ledger_pending_events(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_event_lines(text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_event_post(text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_expense(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_carry_post(uuid, date, text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._ledger_carry_in(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_replay(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_activation(date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_checks_by_partner(text, date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_json() OWNER TO app_owner;
ALTER FUNCTION app.ledger_activate(date, boolean, boolean) OWNER TO app_owner;
ALTER FUNCTION app.ledger_activate_once(uuid, date, boolean) OWNER TO app_owner;
ALTER FUNCTION app.ledger_pause() OWNER TO app_owner;
ALTER FUNCTION app.ledger_resume_once(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.tg_ledger_settings_paused_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_pause_past_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_pending_events(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_event_lines(text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_event_post(text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_carry_post(uuid, date, text, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_carry_in(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_replay(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_activation(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_checks_by_partner(text, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_json() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_activate(date, boolean, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_activate_once(uuid, date, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_pause() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_resume_once(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app._ledger_checks_activation(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_checks_by_partner(text, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_activate(date, boolean, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_activate_once(uuid, date, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_pause() TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_resume_once(uuid) TO app_user;
