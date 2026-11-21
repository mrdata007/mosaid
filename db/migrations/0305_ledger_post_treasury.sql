-- 0305: payments, cheques, LCN, cash box and VAT withheld at source post themselves
-- (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 6; REVIEW STOP: money).
--
-- Same pattern as 0303: a PURE builder app._ledger_lines_<source>(id) returns the entry as jsonb and writes no
-- ledger row; a thin poster app._ledger_from_<source>(id) hands it to app._ledger_post; an AFTER trigger named
-- `ledger_post` calls the poster inside the business transaction (it reads ledger_settings.live FOR SHARE first:
-- off -> nothing, no source-event row). None of the internal functions is granted.
--
-- LOCK RULE (plan): nothing here locks ledger_settings or a fiscal period FOR UPDATE. The two _once functions lock
-- their business rows (the invoice / the withholding) BEFORE the trigger takes the ledger's share locks.
--
-- What posts (D4, "Payments, cheques, LCN" and "Cash box"):
--   payment_status_history INSERT (one row per status of a payment, with its day) -> source type `payment`, event
--     `status:<seq>`, journal CS for a cash payment, BQ for every other, date = on_day, late = refuse. The entry moves
--     the payment amount from where it sat (first row: the partner account) to where it sits now
--     (app._ledger_holding_account, by rule key):
--        IN   cash cleared -> cash | transfer cleared -> bank | cheque recorded -> cheques_in_hand, deposited ->
--             cheques_deposited | LCN recorded -> customer_notes (partner), deposited -> notes_deposited | cleared -> bank |
--             bounced / cancelled -> customers (partner)
--        OUT  cash cleared -> cash | transfer cleared -> bank | cheque recorded / deposited -> cheques_issued (the bank
--             account 5141 moves only when the cheque clears; pointing the key to 5141 gives "bank at once" and the
--             clearing entry then nets to zero, reason `zero`) | LCN recorded / deposited -> supplier_notes (partner) |
--             cleared -> bank | bounced / cancelled -> suppliers (partner)
--     IN: Dr new place / Cr old place. OUT: Dr old place / Cr new place (the partner is debited when we pay).
--     Allocations and releases of payments post NOTHING.
--   cash_movements INSERT -> source type `cash_movement`, event `move`, journal CS, date = occurred_on, late = refuse.
--     opening Dr cash (tagged with the box) / Cr opening_balance (origin `opening`); to_bank Dr bank / Cr cash;
--     from_bank Dr cash / Cr bank; count_adjustment missing: Dr cash_shortage / Cr cash, extra: Dr cash / Cr cash_surplus.
--     Rows written by a payment (payment_in, payment_out, reversal of a payment) leave a source-event row
--     `covered_by_payment`; rows written by an expense (expense, reversal of an expense) `covered_by_expense`:
--     their entry is the payment's / the expense's own.
--   ledger_vat_withholdings: VAT withheld at source by a customer on one invoice (journal OD, dated the day the buyer
--     withholds): Dr vat_withheld / Cr customers (partner). Its cancellation posts the mirror, dated the cancel day.
--     Mosaid stores what the certificate says; no rate (75 % / 100 %) and no scope is coded.
-- Amounts are the stored ones; nothing is recomputed or rounded here.
--
-- Also: app._ledger_checks_treasury(p_as_of) (rows cash:<box>, cheques_in_hand, cheques_deposited, notes,
-- notes_deposited, cheques_issued, notes_issued, bank_vs_typed (information); same columns as app.ledger_checks).
--
-- TODO(lead-merge): union app._ledger_checks_treasury into app.ledger_checks; patch app._ledger_checks_sales: the
--   receivables expected figure subtracts the VAT withholdings (snippet in the Task 6 report).
-- TODO(Task 13): cancel_vat_withholding_once refuses with document_linked once a declared VAT return has counted it
--   (vat_returns does not exist yet).
-- TODO(Task 14): record_vat_withholding_once answers invalid_event when the ledger is off; the plan names
--   ledger_not_live for it, but that code is not yet in contract / api / web error lists.

-- ---------------------------------------------------------------------------------------------
-- 1. ledger_vat_withholdings
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_vat_withholdings (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  invoice_id       uuid NOT NULL,
  amount_centimes  bigint NOT NULL CHECK (amount_centimes > 0),
  withheld_on      date NOT NULL,
  certificate_ref  text NOT NULL CHECK (btrim(certificate_ref) <> ''),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_at     timestamptz,
  cancelled_on     date,
  cancelled_by     uuid,
  cancel_reason    text CHECK (cancel_reason IS NULL OR btrim(cancel_reason) <> ''),
  UNIQUE (company_id, id),
  CHECK ((cancelled_at IS NULL) = (cancelled_on IS NULL) AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
         AND (cancelled_at IS NULL) = (cancel_reason IS NULL)),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX ledger_vat_withholdings_invoice_idx ON public.ledger_vat_withholdings (company_id, invoice_id);
ALTER TABLE public.ledger_vat_withholdings OWNER TO app_owner;
-- Append-only for every role; only the four cancellation columns are set, once, by cancel_vat_withholding_once.
CREATE TRIGGER ledger_vat_withholdings_immutable BEFORE UPDATE OR DELETE ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('cancelled_at', 'cancelled_on', 'cancelled_by', 'cancel_reason');
CREATE TRIGGER ledger_vat_withholdings_no_truncate BEFORE TRUNCATE ON public.ledger_vat_withholdings
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
ALTER TABLE public.ledger_vat_withholdings ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_vat_withholdings_select ON public.ledger_vat_withholdings FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_vat_withholdings TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. Payments: where the money sits, per status
-- ---------------------------------------------------------------------------------------------

-- The D4 "sits in" table, by rule key. p_status NULL (nothing recorded yet), bounced and cancelled = the partner's
-- own account (customers for money in, suppliers for money out).
CREATE FUNCTION app._ledger_holding_account(p_payment public.payments, p_status app.payment_status) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_key text;
  BEGIN
    IF p_status IS NULL OR p_status IN ('bounced', 'cancelled') THEN
      RETURN (app._ledger_rule(p_payment.company_id, CASE p_payment.direction WHEN 'in' THEN 'customers' ELSE 'suppliers' END)).account_id;
    END IF;
    v_key := CASE
      WHEN p_status = 'cleared' AND p_payment.method = 'cash' THEN 'cash'
      WHEN p_status = 'cleared' THEN 'bank'
      WHEN p_payment.direction = 'in' AND p_payment.method = 'cheque' THEN CASE p_status WHEN 'recorded' THEN 'cheques_in_hand' ELSE 'cheques_deposited' END
      WHEN p_payment.direction = 'in' AND p_payment.method = 'lcn' THEN CASE p_status WHEN 'recorded' THEN 'customer_notes' ELSE 'notes_deposited' END
      WHEN p_payment.direction = 'out' AND p_payment.method = 'cheque' THEN 'cheques_issued'
      WHEN p_payment.direction = 'out' AND p_payment.method = 'lcn' THEN 'supplier_notes'
      ELSE NULL
    END;
    IF v_key IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_key = 'cash' THEN
      RETURN (app._ledger_rule(p_payment.company_id, 'cash', 'cash_register', p_payment.cash_register_id)).account_id;
    END IF;
    RETURN (app._ledger_rule(p_payment.company_id, v_key)).account_id;
  END
  $$;

-- One line of a payment entry: the partner is carried by a line on a partner account, the cash box by the cash line.
CREATE FUNCTION app._ledger_pay_line(p_payment public.payments, p_account uuid, p_side text, p_label text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_kind text;
    v_line jsonb;
  BEGIN
    SELECT a.partner_kind INTO v_kind FROM public.ledger_accounts a WHERE a.company_id = p_payment.company_id AND a.id = p_account;
    v_line := jsonb_build_object('account_id', p_account, p_side, p_payment.amount_centimes, 'label', p_label);
    IF v_kind = 'customer' THEN
      v_line := v_line || jsonb_build_object('customer_id', p_payment.customer_id);
    ELSIF v_kind = 'supplier' THEN
      v_line := v_line || jsonb_build_object('supplier_id', p_payment.supplier_id);
    END IF;
    IF p_payment.method = 'cash' AND p_payment.cash_register_id IS NOT NULL
       AND p_account = (app._ledger_rule(p_payment.company_id, 'cash', 'cash_register', p_payment.cash_register_id)).account_id THEN
      v_line := v_line || jsonb_build_object('cash_register_id', p_payment.cash_register_id);
    END IF;
    RETURN v_line;
  END
  $$;

CREATE FUNCTION app._ledger_lines_payment_status(p_history_seq bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h        public.payment_status_history;
    p        public.payments;
    v_prev   app.payment_status;
    v_from   uuid;
    v_to     uuid;
    v_label  text;
    v_box    uuid;
    v_fline  jsonb;
    v_found  boolean := false;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO p FROM public.payments x WHERE x.company_id = h.company_id AND x.id = h.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.status INTO v_prev FROM public.payment_status_history x
     WHERE x.company_id = h.company_id AND x.payment_id = h.payment_id AND x.seq < h.seq
     ORDER BY x.seq DESC LIMIT 1;
    v_from := app._ledger_holding_account(p, v_prev);   -- fallback: today's rule (first row = the partner account)
    -- The account that ACTUALLY holds the money is the one the last previous entry of this payment put it on
    -- (its debit line for money in, its credit line for money out), with its cash-box tag: re-pointing a rule
    -- later never credits an account that never held it.
    IF v_prev IS NOT NULL THEN
      SELECT l.account_id, l.cash_register_id, true INTO v_from, v_box, v_found
        FROM public.ledger_entries e
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
                                  AND ((p.direction = 'in' AND l.debit_centimes > 0) OR (p.direction = 'out' AND l.credit_centimes > 0))
       WHERE e.company_id = h.company_id AND e.source_type = 'payment' AND e.source_id = h.payment_id
         AND e.source_event LIKE 'status:%' AND substr(e.source_event, 8)::bigint < h.seq
       ORDER BY substr(e.source_event, 8)::bigint DESC, l.line_no LIMIT 1;
      IF NOT FOUND THEN
        v_from := app._ledger_holding_account(p, v_prev);
        v_found := false;
      END IF;
    END IF;
    v_to := app._ledger_holding_account(p, h.status);
    v_label := CASE p.direction WHEN 'in' THEN 'Règlement client ' ELSE 'Règlement fournisseur ' END
               || p.year::text || '/' || p.number::text || ' (' || h.status::text || ')';
    v_fline := app._ledger_pay_line(p, v_from, CASE p.direction WHEN 'in' THEN 'credit' ELSE 'debit' END, v_label);
    IF v_found THEN
      v_fline := (v_fline - 'cash_register_id') || CASE WHEN v_box IS NOT NULL THEN jsonb_build_object('cash_register_id', v_box) ELSE '{}'::jsonb END;
    END IF;
    RETURN jsonb_build_object(
      'journal', CASE WHEN p.method = 'cash' THEN 'CS' ELSE 'BQ' END,
      'date', h.on_day, 'doc_date', h.on_day, 'origin', 'auto', 'late', 'refuse', 'label', v_label,
      'lines', CASE p.direction
                 WHEN 'in'  THEN jsonb_build_array(app._ledger_pay_line(p, v_to, 'debit', v_label), v_fline)
                 ELSE            jsonb_build_array(v_fline, app._ledger_pay_line(p, v_to, 'credit', v_label))
               END);
  END
  $$;

CREATE FUNCTION app._ledger_from_payment_status(p_history_seq bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h public.payment_status_history;
    v jsonb;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_payment_status(p_history_seq);
    RETURN app._ledger_post(h.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'payment', h.payment_id, 'status:' || p_history_seq::text, v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_payment_status_history_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      PERFORM app._ledger_from_payment_status(NEW.seq);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT ON public.payment_status_history
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_status_history_ledger_post();

-- ---------------------------------------------------------------------------------------------
-- 3. Cash box movements
-- ---------------------------------------------------------------------------------------------

-- Pure builder. A movement that needs no entry answers {"skip": "<reason>"} (the poster records the reason).
CREATE FUNCTION app._ledger_lines_cash_movement(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m        public.cash_movements;
    v_cash   uuid;
    v_other  uuid;
    v_amount bigint;
    v_label  text;
    v_dr     jsonb;
    v_cr     jsonb;
    v_origin text := 'auto';
  BEGIN
    SELECT * INTO m FROM public.cash_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.kind IN ('payment_in', 'payment_out') OR (m.kind = 'reversal' AND m.source_type = 'payment') THEN
      RETURN jsonb_build_object('skip', 'covered_by_payment');
    END IF;
    IF m.kind IN ('expense', 'reversal') THEN
      RETURN jsonb_build_object('skip', 'covered_by_expense');
    END IF;
    v_cash := (app._ledger_rule(m.company_id, 'cash', 'cash_register', m.register_id)).account_id;
    v_amount := abs(m.amount_centimes);
    IF m.kind = 'opening' THEN
      v_label := 'Ouverture de caisse';
      v_origin := 'opening';
      v_other := (app._ledger_rule(m.company_id, 'opening_balance')).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'to_bank' THEN
      v_label := 'Versement de la caisse en banque';
      v_other := (app._ledger_rule(m.company_id, 'bank')).account_id;
      v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
    ELSIF m.kind = 'from_bank' THEN
      v_label := 'Retrait de banque en caisse';
      v_other := (app._ledger_rule(m.company_id, 'bank')).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'count_adjustment' THEN
      IF m.amount_centimes < 0 THEN
        v_label := 'Écart de caisse en moins';
        v_other := (app._ledger_rule(m.company_id, 'cash_shortage')).account_id;
        v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      ELSE
        v_label := 'Écart de caisse en plus';
        v_other := (app._ledger_rule(m.company_id, 'cash_surplus')).account_id;
        v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
      END IF;
    ELSE
      RETURN jsonb_build_object('skip', 'skipped_kind');
    END IF;
    RETURN jsonb_build_object('journal', 'CS', 'date', m.occurred_on, 'doc_date', m.occurred_on, 'origin', v_origin, 'late', 'refuse',
                              'label', v_label, 'lines', jsonb_build_array(v_dr, v_cr));
  END
  $$;

CREATE FUNCTION app._ledger_from_cash_movement(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT m.company_id INTO v_company FROM public.cash_movements m WHERE m.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_cash_movement(p_id);
    IF v ? 'skip' THEN
      PERFORM app._ledger_skip(v_company, 'cash_movement', p_id, 'move', v ->> 'skip');
      RETURN NULL;
    END IF;
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'cash_movement', p_id, 'move', v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_cash_movements_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      PERFORM app._ledger_from_cash_movement(NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT ON public.cash_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_cash_movements_ledger_post();

-- ---------------------------------------------------------------------------------------------
-- 4. VAT withheld at source
-- ---------------------------------------------------------------------------------------------

-- p_event 'record' (date = withheld_on) or 'cancel' (the mirror, date = cancelled_on).
CREATE FUNCTION app._ledger_lines_vat_withholding(p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w      public.ledger_vat_withholdings;
    v_cust uuid;
    v_vat  uuid;
    v_acc  uuid;
    v_day  date;
    v_lab  text;
    v_dr   text;
    v_cr   text;
  BEGIN
    IF p_event NOT IN ('record', 'cancel') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO w FROM public.ledger_vat_withholdings x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_event = 'cancel' AND w.cancelled_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT i.customer_id INTO v_cust FROM public.invoices i WHERE i.company_id = w.company_id AND i.id = w.invoice_id;
    v_vat := (app._ledger_rule(w.company_id, 'vat_withheld')).account_id;
    v_acc := (app._ledger_rule(w.company_id, 'customers')).account_id;
    v_day := CASE p_event WHEN 'record' THEN w.withheld_on ELSE w.cancelled_on END;
    v_lab := CASE p_event WHEN 'record' THEN 'TVA retenue à la source ' ELSE 'Annulation TVA retenue à la source ' END || w.certificate_ref;
    v_dr := CASE p_event WHEN 'record' THEN 'debit' ELSE 'credit' END;   -- side of the VAT-withheld line
    v_cr := CASE p_event WHEN 'record' THEN 'credit' ELSE 'debit' END;   -- side of the customer line
    RETURN jsonb_build_object('journal', 'OD', 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'refuse', 'label', v_lab,
      'lines', jsonb_build_array(
        jsonb_build_object('account_id', v_vat, v_dr, w.amount_centimes, 'label', v_lab),
        jsonb_build_object('account_id', v_acc, v_cr, w.amount_centimes, 'customer_id', v_cust, 'label', v_lab)));
  END
  $$;

CREATE FUNCTION app._ledger_from_vat_withholding(p_id uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT w.company_id INTO v_company FROM public.ledger_vat_withholdings w WHERE w.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_vat_withholding(p_id, p_event);
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'vat_withholding', p_id, p_event, v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_vat_withholdings_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      PERFORM app._ledger_from_vat_withholding(NEW.id, CASE TG_OP WHEN 'INSERT' THEN 'record' ELSE 'cancel' END);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT ON public.ledger_vat_withholdings
  FOR EACH ROW EXECUTE FUNCTION app.tg_vat_withholdings_ledger_post();
CREATE TRIGGER ledger_post_cancel AFTER UPDATE OF cancelled_at ON public.ledger_vat_withholdings
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION app.tg_vat_withholdings_ledger_post();

-- payments.record. One withholding on one posted invoice (kind invoice), any customer. The invoice is locked first
-- (business lock), then the checks, then the row (its trigger posts the entry). Result = the withholding id.
CREATE FUNCTION app.record_vat_withholding_once(p_event uuid, p_invoice_id uuid, p_amount_centimes bigint, p_withheld_on date,
                                                p_certificate_ref text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    inv       public.invoices;
    v_live    boolean;
    v_prev    bigint;
    v_open    bigint;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_invoice_id, p_amount_centimes, p_withheld_on, p_certificate_ref)::text);
    v := app._event_begin(p_event, 'vat_withholding', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF inv.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF inv.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT coalesce(v_live, false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_certificate_ref IS NULL OR btrim(p_certificate_ref) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_withheld_on IS NULL OR p_withheld_on > app.today() OR p_withheld_on < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT coalesce(sum(w.amount_centimes), 0) INTO v_prev
      FROM public.ledger_vat_withholdings w
     WHERE w.company_id = v_company AND w.invoice_id = inv.id AND w.cancelled_at IS NULL;
    v_open := app._document_open('in', inv.id);
    IF v_prev + p_amount_centimes > inv.vat_centimes OR v_prev + p_amount_centimes > v_open THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    INSERT INTO public.ledger_vat_withholdings (company_id, invoice_id, amount_centimes, withheld_on, certificate_ref, created_by)
    VALUES (v_company, inv.id, p_amount_centimes, p_withheld_on, btrim(p_certificate_ref), app.current_user_id())
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'vat_withholding', h, v_id);
  END
  $$;

-- payments.record. The mirror entry, dated today. A cancelled withholding cannot be cancelled again.
CREATE FUNCTION app.cancel_vat_withholding_once(p_event uuid, p_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    w         public.ledger_vat_withholdings;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_reason)::text);
    v := app._event_begin(p_event, 'vat_withholding_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO w FROM public.ledger_vat_withholdings x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Same refusal as record: no cancelled withholding without its mirror entry (FOR SHARE: a pause waits for us).
    IF NOT coalesce((SELECT s.live FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE), false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF w.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- TODO(Task 13): document_linked once a declared VAT return has counted this withholding.
    UPDATE public.ledger_vat_withholdings x
       SET cancelled_at = now(), cancelled_on = app.today(), cancelled_by = app.current_user_id(), cancel_reason = btrim(p_reason)
     WHERE x.id = w.id;
    RETURN app._event_end(p_event, 'vat_withholding_cancel', h, w.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Checks of this area (the lead unions this into app.ledger_checks)
-- ---------------------------------------------------------------------------------------------

-- Same columns as app.ledger_checks. diff = actual - expected. Nothing for a company whose ledger is off.
--   cash:<box>          the box's lines (tagged with it) vs its cash movements
--   cheques_in_hand     rule account(s) vs incoming cheques whose last status (on p_as_of) is recorded
--   cheques_deposited   ... deposited;   notes: incoming LCN recorded;   notes_deposited: incoming LCN deposited
--   cheques_issued      outgoing cheques recorded / deposited vs the cheques_issued account (credit balance; no row when
--                       the key points to the bank account);   notes_issued: outgoing LCN recorded / deposited (4415)
--   bank_vs_typed       INFORMATION (blocking = false): bank in the books vs the last bank balance typed on or before p_as_of
CREATE FUNCTION app._ledger_checks_treasury(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_start   date;
    v_exp     bigint;
    v_act     bigint;
    r         record;
    b         record;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Cash boxes.
    FOR r IN SELECT x.id, x.name FROM public.cash_registers x WHERE x.company_id = v_company ORDER BY x.created_at, x.id LOOP
      SELECT coalesce(sum(m.amount_centimes), 0) INTO v_exp
        FROM public.cash_movements m
       WHERE m.company_id = v_company AND m.register_id = r.id AND (p_as_of IS NULL OR greatest(m.occurred_on, v_start) <= p_as_of);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.cash_register_id = r.id AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
      RETURN QUERY SELECT ('cash:' || r.id::text)::text, ('Caisse ' || r.name || ' : écritures = mouvements')::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Instruments: (code, label, rule key, direction, method, statuses, sign of the balance).
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'Chèques en portefeuille',        'cheques_in_hand', 'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'Chèques à l''encaissement',      'cheques_deposited', 'in', 'cheque', ARRAY['deposited']::text[],             1),
        ('notes',             'Effets à recevoir en portefeuille', 'customer_notes', 'in', 'lcn',   ARRAY['recorded']::text[],               1),
        ('notes_deposited',   'Effets à l''encaissement',       'notes_deposited', 'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'Chèques émis non débités',       'cheques_issued',  'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1),
        ('notes_issued',      'Effets à payer',                 'supplier_notes',  'out', 'lcn',    ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (code, label, key, direction, method, statuses, sign)
    LOOP
      -- Key pointed to the bank account: the money is in the bank at once, nothing sits on its own account.
      IF b.key = 'cheques_issued' AND EXISTS (
           SELECT 1 FROM public.ledger_account_rules x
             JOIN public.ledger_account_rules y ON y.company_id = x.company_id AND y.account_id = x.account_id AND y.key = 'bank'
            WHERE x.company_id = v_company AND x.key = 'cheques_issued') THEN
        CONTINUE;
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_exp
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = v_company AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = v_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) * b.sign INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = b.key);
      RETURN QUERY SELECT b.code::text, b.label::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Information: the bank in the books vs the last bank balance typed by hand (nothing when none was typed).
    SELECT e.as_of, e.amount_centimes INTO r
      FROM public.bank_balance_entries e
     WHERE e.company_id = v_company AND e.as_of <= coalesce(p_as_of, app.today())
     ORDER BY e.as_of DESC, e.entered_at DESC LIMIT 1;
    IF FOUND THEN
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.entry_date <= r.as_of
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
      RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                          r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_holding_account(public.payments, app.payment_status) OWNER TO app_owner;
ALTER FUNCTION app._ledger_pay_line(public.payments, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_payment_status(bigint) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_payment_status(bigint) OWNER TO app_owner;
ALTER FUNCTION app.tg_payment_status_history_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_cash_movement(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_cash_movement(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_cash_movements_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_vat_withholding(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_vat_withholding(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.tg_vat_withholdings_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app.record_vat_withholding_once(uuid, uuid, bigint, date, text) OWNER TO app_owner;
ALTER FUNCTION app.cancel_vat_withholding_once(uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_treasury(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_holding_account(public.payments, app.payment_status) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_pay_line(public.payments, uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_payment_status(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_payment_status(bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_payment_status_history_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_cash_movement(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_cash_movement(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_cash_movements_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_vat_withholding(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_vat_withholding(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_vat_withholdings_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_vat_withholding_once(uuid, uuid, bigint, date, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_vat_withholding_once(uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_treasury(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.record_vat_withholding_once(uuid, uuid, bigint, date, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_vat_withholding_once(uuid, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_treasury(date) TO app_user;
