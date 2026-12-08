-- 1485 (MONEY): follow-up states of RECEIVED cheques and LCN: « endossé », « protêt », « impayé soldé » (GCE gap list rows 31, 33, 34).
--
-- 1. « Endossé »: a received cheque / LCN handed on to a supplier instead of being deposited.
--    * app.payment_status gets the value 'endorsed' (value only here: PostgreSQL refuses to USE a new enum value in the
--      transaction that adds it, so this file only names it inside PL/pgSQL bodies, which run later).
--    * Move: recorded -> endorsed, cheque or LCN, money in, never from deposited / cleared / bounced / cancelled, never
--      while the paper sits on a live deposit slip. endorsed is a dead end (no bounce, no cancel: open question in the PR).
--    * The link: one row in public.received_instrument_endorsements ties the received paper to a real SUPPLIER PAYMENT
--      (direction out, same method, same number / amount, born in status 'endorsed' on the endorsement day) which carries
--      the supplier's bill allocations. So the bills are settled in the operational ledgers (open amounts, aging) exactly
--      as with any supplier payment, and the supplier payment points back at the received paper.
--    * Books (when the ledger is live): ONE entry, posted by the supplier payment's first status row,
--          Dr 4411 Fournisseurs (supplier line)   Cr the account that holds the paper (cheques in hand / customer notes)
--      The received paper's own 'endorsed' status row posts nothing (_ledger_skip 'covered_by_endorsement'). Nothing touches
--      the customer account (the customer stays paid by that paper) nor the bank (the paper never reaches our bank).
--    * ledger_checks (sales, purchases) and ledger_checks_by_partner count 'endorsed' as « left the partner account ».
-- 2. « Protêt »: an LCN that came back unpaid (bounced) may get one protest record: day and cost. Recorded only: the cost
--    is not posted (the user books it, or re-bills it to the drawee, like any other charge).
-- 3. « Impayé soldé »: a bounced paper later paid by a NEW customer payment of the same customer: one link row
--    (bounced_settlements). The bounced payment is never rewritten; « settled » is read from the link while the paying
--    payment is still alive (not bounced / cancelled). Several bounced papers may be settled by one bigger payment.
-- All three tables: forced RLS (owner policy only), no grant to app_user, immutable rows, audit trail. State changes are
-- enforced by triggers (a deposited paper can never be endorsed, whoever writes). Written only by the definer functions.
--
-- Restated functions (APPLIED LAST sources):
--   * app._ledger_from_payment_status(bigint)       <- 0305_ledger_post_treasury.sql:204 (a 'skip' result is recorded, not posted)
--   * app._ledger_lines_payment_status(bigint)      <- 1165_ledger_per_bank_account.sql:1371 (RENAMED to ..._base and wrapped:
--                                                      'endorsed' rows go to the endorsement builder, every other row to the base)
--   * app._ledger_checks_sales(date)                <- 0313_ledger_checks_union.sql:53
--   * app._ledger_checks_purchases(date)            <- 0329_settlement_journals_and_vat.sql:506
--   * app.ledger_checks_by_partner(text, date)      <- 0329_settlement_journals_and_vat.sql:685

ALTER TYPE app.payment_status ADD VALUE IF NOT EXISTS 'endorsed';

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.received_instrument_endorsements (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  payment_id          uuid NOT NULL,   -- the RECEIVED paper (direction in)
  supplier_payment_id uuid NOT NULL,   -- the supplier payment made of it (direction out)
  supplier_id         uuid NOT NULL,   -- the endorsee
  endorsed_on         date NOT NULL,
  amount_centimes     bigint NOT NULL CHECK (amount_centimes > 0),
  note                text CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 500)),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, payment_id),
  UNIQUE (company_id, supplier_payment_id),
  CHECK (payment_id <> supplier_payment_id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, supplier_payment_id) REFERENCES public.payments (company_id, id) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.received_instrument_protests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  payment_id      uuid NOT NULL,       -- the bounced received LCN
  protest_on      date NOT NULL,
  cost_centimes   bigint NOT NULL CHECK (cost_centimes >= 0 AND cost_centimes <= 1000000000000),
  note            text CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 500)),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, payment_id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.bounced_settlements (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies (id),
  bounced_payment_id    uuid NOT NULL,   -- the bounced paper (left as it is)
  settled_by_payment_id uuid NOT NULL,   -- the new payment that pays it
  settled_on            date NOT NULL,
  amount_centimes       bigint NOT NULL CHECK (amount_centimes > 0),
  note                  text CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 500)),
  created_by            uuid NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, bounced_payment_id, settled_by_payment_id),
  CHECK (bounced_payment_id <> settled_by_payment_id),
  FOREIGN KEY (company_id, bounced_payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, settled_by_payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

DO $$
DECLARE tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['received_instrument_endorsements', 'received_instrument_protests', 'bounced_settlements'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tb);
    EXECUTE format('CREATE POLICY company_wall ON public.%I FOR ALL TO app_owner USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()))', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', tb);
    EXECUTE format('INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES (%L, %L)', tb, 'payments.view');
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
    EXECUTE format('CREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_append_only()', tb);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable()', tb);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. State guards (the database refuses a wrong move, whoever writes)
-- ---------------------------------------------------------------------------------------------

-- The received paper may be endorsed: money in, cheque / LCN, still 'recorded', on no live deposit slip, day in range.
CREATE FUNCTION app.tg_endorsement_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    rp public.payments;
  BEGIN
    SELECT * INTO rp FROM public.payments x WHERE x.company_id = NEW.company_id AND x.id = NEW.payment_id;
    IF NOT FOUND OR rp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF rp.method NOT IN ('cheque', 'lcn') OR rp.status::text <> 'recorded' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_deposit_lines bl
                WHERE bl.company_id = rp.company_id AND bl.payment_id = rp.id AND NOT bl.released) THEN
      RAISE EXCEPTION 'instrument_unavailable';
    END IF;
    IF NEW.endorsed_on IS NULL OR NEW.endorsed_on < rp.status_changed_on OR NEW.endorsed_on < rp.paid_on OR NEW.endorsed_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF NEW.amount_centimes <> rp.amount_centimes THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER endorsement_guard BEFORE INSERT ON public.received_instrument_endorsements
  FOR EACH ROW EXECUTE FUNCTION app.tg_endorsement_guard();

-- The only two ways into 'endorsed' (INSERT of the supplier payment, UPDATE of the received paper), and no way out.
CREATE FUNCTION app.tg_payments_endorsed_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e public.received_instrument_endorsements;
    rp public.payments;
    sp public.payments;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.status::text <> 'endorsed' THEN
        RETURN NEW;
      END IF;
      -- born endorsed: the supplier side of an endorsement, matching its row to the cent
      SELECT * INTO e FROM public.received_instrument_endorsements x
       WHERE x.company_id = NEW.company_id AND x.supplier_payment_id = NEW.id;
      IF NOT FOUND OR NEW.direction <> 'out' OR NEW.method NOT IN ('cheque', 'lcn')
         OR e.supplier_id IS DISTINCT FROM NEW.supplier_id OR e.amount_centimes <> NEW.amount_centimes
         OR e.endorsed_on <> NEW.paid_on OR NEW.status_changed_on <> NEW.paid_on THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      SELECT * INTO rp FROM public.payments x WHERE x.company_id = e.company_id AND x.id = e.payment_id;
      IF NOT FOUND OR rp.method <> NEW.method OR rp.instrument_number IS DISTINCT FROM NEW.instrument_number
         OR rp.status::text <> 'recorded' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      RETURN NEW;
    END IF;
    -- UPDATE OF status
    IF NEW.status IS NOT DISTINCT FROM OLD.status THEN
      RETURN NEW;
    END IF;
    IF OLD.status::text = 'endorsed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NEW.status::text = 'endorsed' THEN
      IF OLD.direction <> 'in' OR OLD.method NOT IN ('cheque', 'lcn') OR OLD.status::text <> 'recorded' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      SELECT * INTO e FROM public.received_instrument_endorsements x
       WHERE x.company_id = OLD.company_id AND x.payment_id = OLD.id;
      IF NOT FOUND OR e.endorsed_on <> NEW.status_changed_on THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      SELECT * INTO sp FROM public.payments x WHERE x.company_id = e.company_id AND x.id = e.supplier_payment_id;
      IF NOT FOUND OR sp.status::text <> 'endorsed' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER payments_endorsed_guard BEFORE INSERT OR UPDATE OF status ON public.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_payments_endorsed_guard();

-- A protest: a received LCN that is bounced, not paid since, not protested yet, on a day from the bounce to today.
CREATE FUNCTION app.tg_protest_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    bp public.payments;
  BEGIN
    SELECT * INTO bp FROM public.payments x WHERE x.company_id = NEW.company_id AND x.id = NEW.payment_id;
    IF NOT FOUND OR bp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF bp.method <> 'lcn' OR bp.status::text <> 'bounced' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.received_instrument_protests x WHERE x.company_id = NEW.company_id AND x.payment_id = NEW.payment_id) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bounced_settlements s
                 JOIN public.payments sp ON sp.company_id = s.company_id AND sp.id = s.settled_by_payment_id
                WHERE s.company_id = NEW.company_id AND s.bounced_payment_id = NEW.payment_id
                  AND sp.status::text NOT IN ('bounced', 'cancelled')) THEN
      RAISE EXCEPTION 'invalid_transition';   -- paid since: no protest on a settled paper
    END IF;
    IF NEW.protest_on IS NULL OR NEW.protest_on < bp.status_changed_on OR NEW.protest_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER protest_guard BEFORE INSERT ON public.received_instrument_protests
  FOR EACH ROW EXECUTE FUNCTION app.tg_protest_guard();

-- A settlement: a bounced cheque / LCN of a customer, paid by another live payment of the same customer.
CREATE FUNCTION app.tg_bounced_settlement_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    bp public.payments;
    sp public.payments;
    v_used bigint;
  BEGIN
    SELECT * INTO bp FROM public.payments x WHERE x.company_id = NEW.company_id AND x.id = NEW.bounced_payment_id;
    SELECT * INTO sp FROM public.payments x WHERE x.company_id = NEW.company_id AND x.id = NEW.settled_by_payment_id;
    IF bp.id IS NULL OR sp.id IS NULL OR bp.direction <> 'in' OR sp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF bp.method NOT IN ('cheque', 'lcn') OR bp.status::text <> 'bounced' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF sp.status::text IN ('bounced', 'cancelled') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF sp.customer_id IS DISTINCT FROM bp.customer_id THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bounced_settlements s
                 JOIN public.payments p2 ON p2.company_id = s.company_id AND p2.id = s.settled_by_payment_id
                WHERE s.company_id = NEW.company_id AND s.bounced_payment_id = NEW.bounced_payment_id
                  AND p2.status::text NOT IN ('bounced', 'cancelled')) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NEW.amount_centimes <> bp.amount_centimes THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NEW.settled_on IS NULL OR NEW.settled_on < bp.status_changed_on OR NEW.settled_on > app.today() OR NEW.settled_on < sp.paid_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- what this paying payment already settles (links whose own paper is still settled by it)
    SELECT coalesce(sum(s.amount_centimes), 0) INTO v_used
      FROM public.bounced_settlements s
     WHERE s.company_id = NEW.company_id AND s.settled_by_payment_id = NEW.settled_by_payment_id;
    IF v_used + NEW.amount_centimes > sp.amount_centimes THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER bounced_settlement_guard BEFORE INSERT ON public.bounced_settlements
  FOR EACH ROW EXECUTE FUNCTION app.tg_bounced_settlement_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Ledger: the endorsement entry
-- ---------------------------------------------------------------------------------------------

-- Dr suppliers (the endorsee) / Cr the account that holds the received paper. Built for the SUPPLIER payment's first row.
CREATE FUNCTION app._ledger_lines_endorsement(p_history_seq bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h         public.payment_status_history;
    p         public.payments;
    e         public.received_instrument_endorsements;
    rp        public.payments;
    v_from    uuid;
    v_journal text;
    v_to      uuid;
    v_label   text;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO p FROM public.payments x WHERE x.company_id = h.company_id AND x.id = h.payment_id;
    SELECT * INTO e FROM public.received_instrument_endorsements x WHERE x.company_id = h.company_id AND x.supplier_payment_id = h.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO rp FROM public.payments x WHERE x.company_id = e.company_id AND x.id = e.payment_id;
    -- The account that ACTUALLY holds the paper: the debit line of its last entry (like a bounce does).
    SELECT l.account_id, j.code INTO v_from, v_journal
      FROM public.ledger_entries en
      JOIN public.ledger_journals j ON j.company_id = en.company_id AND j.id = en.journal_id
      JOIN public.ledger_lines l ON l.company_id = en.company_id AND l.entry_id = en.id AND l.debit_centimes > 0
     WHERE en.company_id = h.company_id AND en.source_type = 'payment' AND en.source_id = rp.id AND en.source_event LIKE 'status:%'
     ORDER BY substr(en.source_event, 8)::bigint DESC, l.line_no LIMIT 1;
    IF NOT FOUND THEN
      v_from := app._ledger_holding_account(rp, 'recorded');
      v_journal := NULL;
    END IF;
    v_to := (app._ledger_rule(h.company_id, 'suppliers')).account_id;
    v_label := 'Endossement ' || CASE rp.method WHEN 'lcn' THEN 'LCN ' ELSE 'chèque ' END || coalesce(rp.instrument_number, '')
               || ' (règlement fournisseur ' || p.year::text || '/' || p.number::text || ')';
    RETURN jsonb_build_object(
      'journal', coalesce(v_journal, 'BQ'),
      'date', h.on_day, 'doc_date', h.on_day, 'origin', 'auto', 'late', 'refuse', 'label', v_label,
      'lines', jsonb_build_array(app._ledger_pay_line(p, v_to, 'debit', v_label), app._ledger_pay_line(rp, v_from, 'credit', v_label)));
  END
  $$;

-- The base builder keeps its body (1165): renamed, then wrapped.
ALTER FUNCTION app._ledger_lines_payment_status(bigint) RENAME TO _ledger_lines_payment_status_base;

CREATE FUNCTION app._ledger_lines_payment_status(p_history_seq bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h public.payment_status_history;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF FOUND AND h.status::text = 'endorsed' THEN
      IF h.direction = 'in' THEN
        RETURN jsonb_build_object('skip', 'covered_by_endorsement');   -- the supplier payment's entry is the endorsement
      END IF;
      RETURN app._ledger_lines_endorsement(p_history_seq);
    END IF;
    RETURN app._ledger_lines_payment_status_base(p_history_seq);
  END
  $$;

-- Restated from 0305_ledger_post_treasury.sql:204: a 'skip' answer is recorded as a source event, nothing is posted.
CREATE OR REPLACE FUNCTION app._ledger_from_payment_status(p_history_seq bigint) RETURNS uuid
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
    IF v ? 'skip' THEN
      PERFORM app._ledger_skip(h.company_id, 'payment', h.payment_id, 'status:' || p_history_seq::text, v ->> 'skip');
      RETURN NULL;
    END IF;
    RETURN app._ledger_post(h.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'payment', h.payment_id, 'status:' || p_history_seq::text, v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app.tg_endorsement_guard()'::regprocedure, 'app.tg_payments_endorsed_guard()'::regprocedure,
    'app.tg_protest_guard()'::regprocedure, 'app.tg_bounced_settlement_guard()'::regprocedure,
    'app._ledger_lines_endorsement(bigint)'::regprocedure, 'app._ledger_lines_payment_status(bigint)'::regprocedure,
    'app._ledger_lines_payment_status_base(bigint)'::regprocedure, 'app._ledger_from_payment_status(bigint)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Operations (replay-safe, one transaction each)
-- ---------------------------------------------------------------------------------------------

-- payments.record + supplier_payments.record (it makes a supplier payment). Hands the received paper on to a supplier:
--   * the received paper: recorded -> endorsed on p_on;
--   * a supplier payment (same method, number, bank, drawer, due day, amount) born 'endorsed', with the optional
--     allocations on the supplier's confirmed bills (p_allocations: [{document_id, amount_centimes}], like any payment);
--   * the link row. PIN: the supplier-payment amount gate (10 000 DH), like paying that supplier. Returns the SUPPLIER payment id.
-- Errors: not_found (not a received paper of the company / unknown supplier), invalid_transition (not recorded: deposited,
-- cleared, bounced, cancelled, already endorsed), instrument_unavailable (on a live deposit slip), invalid_date,
-- over_allocated / partner_mismatch / invalid_transition (the allocations, as for a supplier payment), pin_required.
CREATE FUNCTION app.instrument_endorse_once(p_event uuid, p_payment_id uuid, p_supplier_id uuid, p_on date,
                                            p_allocations jsonb DEFAULT '[]'::jsonb, p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v         uuid;
    h         text;
    rp        public.payments;
    v_out     uuid := gen_random_uuid();
    v_note    text := nullif(btrim(p_note), '');
    v_docs    uuid[] := '{}';
    v_amounts bigint[] := '{}';
    el        jsonb;
    k         integer;
    v_sum     bigint := 0;
    v_seq     integer;
  BEGIN
    PERFORM app.require_permission('payments.record');
    PERFORM app.require_permission('supplier_payments.record');
    IF char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_payment_id, p_supplier_id, p_on, coalesce(p_allocations, '[]'::jsonb), v_note)::text);
    v := app._event_begin(p_event, 'instrument_endorse', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    rp := app._payment_for(p_payment_id);   -- locks the row
    IF rp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_supplier_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF rp.method NOT IN ('cheque', 'lcn') OR rp.status::text <> 'recorded' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < rp.status_changed_on OR p_on < rp.paid_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._json_array(coalesce(p_allocations, '[]'::jsonb));
    FOR el IN SELECT x FROM jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) AS x LOOP
      PERFORM app._json_keys(el, ARRAY['document_id', 'amount_centimes']);
      IF app._j_uuid(el, 'document_id') IS NULL OR app._j_bigint(el, 'amount_centimes') IS NULL OR app._j_bigint(el, 'amount_centimes') <= 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_docs := v_docs || app._j_uuid(el, 'document_id');
      v_amounts := v_amounts || app._j_bigint(el, 'amount_centimes');
      v_sum := v_sum + app._j_bigint(el, 'amount_centimes');
    END LOOP;
    IF v_sum > rp.amount_centimes THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    -- Like paying that supplier with money of the same size (customer paper, supplier family).
    PERFORM app.pin_gate_amount('supplier_payment', rp.amount_centimes);

    INSERT INTO public.received_instrument_endorsements (company_id, payment_id, supplier_payment_id, supplier_id, endorsed_on,
                                                         amount_centimes, note, created_by)
    VALUES (v_company, rp.id, v_out, p_supplier_id, p_on, rp.amount_centimes, v_note, app.current_user_id());

    IF cardinality(v_docs) > 0 THEN
      PERFORM app._cgi_lock_document_months(v_company, p_supplier_id, 'out', p_on, v_docs);
    END IF;
    v_seq := app.next_document_number(v_company, 'payment_out', extract(year FROM p_on)::integer);
    INSERT INTO public.payments (id, company_id, direction, number, year, supplier_id, method, amount_centimes, paid_on, status,
                                 status_changed_on, instrument_number, bank_name, drawer_name, due_date, note, created_by)
    VALUES (v_out, v_company, 'out', v_seq, extract(year FROM p_on)::integer, p_supplier_id, rp.method, rp.amount_centimes, p_on,
            'endorsed'::app.payment_status, p_on, rp.instrument_number, rp.bank_name, rp.drawer_name, rp.due_date, v_note,
            app.current_user_id());
    FOR k IN 1 .. coalesce(cardinality(v_docs), 0) LOOP
      PERFORM app._allocate(v_out, v_docs[k], v_amounts[k], '{}'::jsonb);
    END LOOP;

    UPDATE public.payments SET status = 'endorsed'::app.payment_status, status_changed_on = p_on
     WHERE company_id = v_company AND id = rp.id;
    RETURN app._event_end(p_event, 'instrument_endorse', h, v_out);
  END
  $$;

-- payments.record. Protest of a bounced received LCN: its day (from the bounce to today) and its cost (0 allowed). Recorded
-- only, nothing is posted. Returns the protest id. invalid_transition (not a bounced LCN, or paid since), already_decided
-- (protested already), invalid_date, invalid_amount, not_found.
CREATE FUNCTION app.instrument_protest_once(p_event uuid, p_payment_id uuid, p_on date, p_cost_centimes bigint,
                                            p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v      uuid;
    h      text;
    bp     public.payments;
    v_note text := nullif(btrim(p_note), '');
    v_id   uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    IF char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_payment_id, p_on, p_cost_centimes, v_note)::text);
    v := app._event_begin(p_event, 'instrument_protest', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    bp := app._payment_for(p_payment_id);
    IF bp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_cost_centimes IS NULL OR p_cost_centimes < 0 OR p_cost_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    INSERT INTO public.received_instrument_protests (company_id, payment_id, protest_on, cost_centimes, note, created_by)
    VALUES (bp.company_id, bp.id, p_on, p_cost_centimes, v_note, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'instrument_protest', h, v_id);
  END
  $$;

-- payments.record. « Impayé soldé »: the bounced paper p_bounced_id is paid by the live payment p_settled_by_id of the same
-- customer (received on or after the bounce day). The bounced payment is not touched. Returns the link id. Errors:
-- invalid_transition (not bounced / the paying payment is bounced or cancelled), already_decided (settled already),
-- partner_mismatch, invalid_date, over_allocated (the paying payment is too small for all the papers it settles), not_found.
CREATE FUNCTION app.bounce_settle_once(p_event uuid, p_bounced_id uuid, p_settled_by_id uuid, p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v      uuid;
    h      text;
    bp     public.payments;
    sp     public.payments;
    v_note text := nullif(btrim(p_note), '');
    v_id   uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    IF char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_bounced_id, p_settled_by_id, v_note)::text);
    v := app._event_begin(p_event, 'bounce_settle', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_bounced_id IS NULL OR p_settled_by_id IS NULL OR p_bounced_id = p_settled_by_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.payments x
     WHERE x.company_id = app.current_company_id() AND x.id IN (p_bounced_id, p_settled_by_id) ORDER BY x.id FOR UPDATE;
    bp := app._payment_for(p_bounced_id);
    sp := app._payment_for(p_settled_by_id);
    IF bp.direction <> 'in' OR sp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.bounced_settlements (company_id, bounced_payment_id, settled_by_payment_id, settled_on, amount_centimes, note, created_by)
    VALUES (bp.company_id, bp.id, sp.id, sp.paid_on, bp.amount_centimes, v_note, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'bounce_settle', h, v_id);
  END
  $$;

-- Read side (payments.get / supplier_payments.get): what follows a payment. NULL when the payment is not found. The caller's
-- permission is the one of the payment's direction.
CREATE FUNCTION app.instrument_follow_up(p_payment_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    p         public.payments;
  BEGIN
    PERFORM app.require_member();
    SELECT * INTO p FROM public.payments x WHERE x.company_id = v_company AND x.id = p_payment_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p.direction = 'in' THEN
      PERFORM app.require_permission('payments.view');
    ELSE
      PERFORM app.require_permission('supplier_payments.view');
    END IF;
    RETURN jsonb_build_object(
      'endorsement', (SELECT jsonb_build_object('id', e.id, 'supplierId', e.supplier_id, 'supplierName', s.name, 'endorsedOn', e.endorsed_on,
                                                'supplierPaymentId', e.supplier_payment_id, 'supplierPaymentYear', sp.year,
                                                'supplierPaymentNumber', sp.number, 'note', e.note)
                        FROM public.received_instrument_endorsements e
                        JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
                        JOIN public.payments sp ON sp.company_id = e.company_id AND sp.id = e.supplier_payment_id
                       WHERE e.company_id = v_company AND e.payment_id = p.id AND p.direction = 'in'),
      'endorsedFrom', (SELECT jsonb_build_object('id', e.id, 'paymentId', e.payment_id, 'paymentYear', rp.year, 'paymentNumber', rp.number,
                                                 'customerName', c.name, 'endorsedOn', e.endorsed_on, 'note', e.note)
                         FROM public.received_instrument_endorsements e
                         JOIN public.payments rp ON rp.company_id = e.company_id AND rp.id = e.payment_id
                         LEFT JOIN public.customers c ON c.company_id = rp.company_id AND c.id = rp.customer_id
                        WHERE e.company_id = v_company AND e.supplier_payment_id = p.id AND p.direction = 'out'),
      'protest', (SELECT jsonb_build_object('id', x.id, 'protestOn', x.protest_on, 'costCentimes', x.cost_centimes, 'note', x.note)
                    FROM public.received_instrument_protests x
                   WHERE x.company_id = v_company AND x.payment_id = p.id),
      'settlement', (SELECT jsonb_build_object('id', s.id, 'settledByPaymentId', s.settled_by_payment_id, 'settledByYear', sp.year,
                                               'settledByNumber', sp.number, 'settledOn', s.settled_on, 'amountCentimes', s.amount_centimes,
                                               'note', s.note, 'effective', sp.status::text NOT IN ('bounced', 'cancelled'))
                       FROM public.bounced_settlements s
                       JOIN public.payments sp ON sp.company_id = s.company_id AND sp.id = s.settled_by_payment_id
                      WHERE s.company_id = v_company AND s.bounced_payment_id = p.id
                      ORDER BY s.created_at DESC, s.id DESC LIMIT 1),
      'settles', coalesce((SELECT jsonb_agg(jsonb_build_object('id', s.id, 'bouncedPaymentId', s.bounced_payment_id, 'bouncedYear', bp.year,
                                                               'bouncedNumber', bp.number, 'amountCentimes', s.amount_centimes,
                                                               'settledOn', s.settled_on) ORDER BY s.created_at, s.id)
                             FROM public.bounced_settlements s
                             JOIN public.payments bp ON bp.company_id = s.company_id AND bp.id = s.bounced_payment_id
                            WHERE s.company_id = v_company AND s.settled_by_payment_id = p.id), '[]'::jsonb));
  END
  $$;

DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app.instrument_endorse_once(uuid,uuid,uuid,date,jsonb,text)'::regprocedure,
    'app.instrument_protest_once(uuid,uuid,date,bigint,text)'::regprocedure,
    'app.bounce_settle_once(uuid,uuid,uuid,text)'::regprocedure,
    'app.instrument_follow_up(uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Ledger checks: an endorsed paper has LEFT the partner account (customer side) / PAID the supplier (supplier side)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0313_ledger_checks_union.sql:53; only the payment status list of the partner check is new ('endorsed').
CREATE OR REPLACE FUNCTION app._ledger_checks_sales(p_as_of date DEFAULT NULL)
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
    v_manual  bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Receivables: every customer partner account together (3421, 3423, 3425, 4421 ...).
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_manual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'manual'
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'customer'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN i.kind = 'credit_note' THEN -i.ttc_centimes ELSE i.ttc_centimes END)
                  FROM public.invoices i
                 WHERE i.company_id = v_company AND i.status = 'posted' AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      - coalesce((SELECT sum(h.amount_centimes)
                    FROM public.invoice_holdbacks h
                    JOIN public.invoices i ON i.company_id = h.company_id AND i.id = h.invoice_id
                   WHERE h.company_id = v_company AND h.kind IN ('penalite', 'autre') AND i.status = 'posted' AND i.kind = 'invoice'
                     AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)), 0)
      -- Customer payments that have LEFT the customer accounts on p_as_of: status on that day = the last history row with
      -- on_day <= p_as_of (highest seq; no row = not counted). Counted when cleared, deposited, or recorded and not an LCN.
      -- Not counted: bounced, cancelled, and an LCN still recorded (it sits on 3425, a customer account, already in "actual";
      -- it has its own `notes` row). A cheque bounced next month therefore does not change an earlier month.
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'in'
                     AND (st.status::text IN ('cleared', 'deposited', 'endorsed') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))), 0)
      -- VAT withheld at source: minus those withheld on or before p_as_of, plus back those cancelled on or before it
      -- (the mirror entry is dated cancelled_on).
      - coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND (p_as_of IS NULL OR w.withheld_on <= p_as_of)), 0)
      + coalesce((SELECT sum(w.amount_centimes) FROM public.ledger_vat_withholdings w
                   WHERE w.company_id = v_company AND w.cancelled_on IS NOT NULL AND (p_as_of IS NULL OR w.cancelled_on <= p_as_of)), 0)
      + v_manual
      INTO v_exp;
    RETURN QUERY SELECT 'receivables'::text, 'Clients : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Sales HT per month (class 7 lines of invoice entries) and collected VAT per month and rate (VAT lines carry a base).
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m,
               sum(CASE WHEN i.kind = 'credit_note' THEN -i.ht_centimes ELSE i.ht_centimes END)::bigint AS v
          FROM public.invoices i
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
          JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.code LIKE '7%'
         WHERE l.company_id = v_company AND l.entry_date >= v_start AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1)
      SELECT ('sales_ht:' || coalesce(d.m, b.m))::text, ('Ventes HT ' || coalesce(d.m, b.m))::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m
       ORDER BY 1;
    RETURN QUERY
      WITH docs AS (
        SELECT to_char(i.invoice_date, 'YYYY-MM') AS m, x.vat_rate_bp AS r,
               sum(CASE WHEN i.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END)::bigint AS v
          FROM public.invoices i
          JOIN public.invoice_lines x ON x.company_id = i.company_id AND x.invoice_id = i.id
         WHERE i.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
           AND i.invoice_date >= v_start AND (p_as_of IS NULL OR i.invoice_date <= p_as_of)
         GROUP BY 1, 2
        HAVING sum(x.vat_centimes) > 0),
      booked AS (
        SELECT to_char(l.entry_date, 'YYYY-MM') AS m, l.vat_rate_bp AS r, sum(l.credit_centimes - l.debit_centimes)::bigint AS v
          FROM public.ledger_lines l
          JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto' AND e.source_type = 'invoice'
         WHERE l.company_id = v_company AND l.vat_base_centimes IS NOT NULL AND l.entry_date >= v_start
           AND (p_as_of IS NULL OR l.entry_date <= p_as_of)
         GROUP BY 1, 2)
      SELECT ('vat_collected:' || coalesce(d.m, b.m) || ':' || coalesce(d.r, b.r)::text)::text,
             ('TVA facturée ' || coalesce(d.m, b.m) || ' taux ' || coalesce(d.r, b.r)::text)::text,
             coalesce(d.v, 0)::bigint, coalesce(b.v, 0)::bigint, (coalesce(b.v, 0) - coalesce(d.v, 0))::bigint, true
        FROM docs d FULL JOIN booked b ON b.m = d.m AND b.r = d.r
       ORDER BY 1;
  END
  $$;


-- Restated from 0329_settlement_journals_and_vat.sql:506; only the payment status list of the partner check is new ('endorsed').
CREATE OR REPLACE FUNCTION app._ledger_checks_purchases(p_as_of date DEFAULT NULL)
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
    v_ht      boolean;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
    v_accrual bigint;
    v_n       bigint;
    v_missing bigint := 0;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    -- List each affected settlement for the accountant, including evidence-only companies.
    RETURN QUERY SELECT DISTINCT ON (a.id) 'cgi_recheck_'||a.id,format('Règlement %s/%s · %s',q.year,q.number,n.body),
        0::bigint,0::bigint,0::bigint,false
      FROM public.record_notes n JOIN public.payment_allocations a ON (a.company_id,a.id)=(n.company_id,n.cgi_recheck_allocation_id)
      JOIN public.payments q ON (q.company_id,q.id)=(a.company_id,a.payment_id)
      JOIN public.payments cheque ON (cheque.company_id,cheque.id)=(n.company_id,n.cgi_bounced_payment_id)
      WHERE n.company_id=v_company AND n.cgi_recheck_allocation_id IS NOT NULL
        AND (p_as_of IS NULL OR greatest(cheque.status_changed_on,q.paid_on)<=p_as_of)
        AND (a.released_at IS NULL OR a.released_on>p_as_of)
      ORDER BY a.id,cheque.status_changed_on DESC,n.id;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    -- Payables.
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'manual'), 0),
           coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'accrual'), 0)
      INTO v_manual, v_accrual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)
                  FROM public.supplier_invoices s
                 WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)), 0)
      -- Supplier payments by their status on p_as_of (last history row with on_day <= p_as_of, highest seq; no row = not
      -- counted). Counted when cleared, or a cheque recorded / deposited (the money left 441x for 51419 / the bank). Not
      -- counted: bounced, cancelled, and an LCN recorded / deposited (it sits on supplier_notes 4415, a SUPPLIER partner
      -- account (prefix 441), so it is still in "actual"; keep this in step with the account class of that key).
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                    JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                                   WHERE h.company_id = p.company_id AND h.payment_id = p.id AND (p_as_of IS NULL OR h.on_day <= p_as_of)
                                   ORDER BY h.seq DESC LIMIT 1) st ON true
                   WHERE p.company_id = v_company AND p.direction = 'out'
                     AND (st.status::text IN ('cleared', 'endorsed') OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))), 0)
      - coalesce((SELECT sum(amount) FROM app._cgi_supplier_ras(v_company,p_as_of)),0)
      + v_manual + v_accrual
      INTO v_exp;
    RETURN QUERY SELECT 'payables'::text, 'Fournisseurs : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Deductible VAT of bills and expenses.
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto'
                                  AND e.source_type IN ('supplier_invoice', 'expense', 'fiscal_expense')
     WHERE l.company_id = v_company
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r
                             WHERE r.company_id = v_company AND r.key IN ('vat_deductible', 'vat_deductible_assets'))
       AND e.doc_date >= v_start AND (p_as_of IS NULL OR e.doc_date <= p_as_of);
    -- Expected = what is booked + the deductible VAT of documents whose event was never handled (no source-event row):
    -- a rule, a supplier's IF or a setting changed after posting never makes this row differ, a missing entry does.
    v_exp := v_act;
    IF v_ht THEN
      SELECT coalesce(sum(CASE WHEN s.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END), 0) INTO v_missing
        FROM public.supplier_invoices s
        JOIN public.supplier_invoice_lines x ON x.company_id = s.company_id AND x.supplier_invoice_id = s.id
        CROSS JOIN LATERAL app._ledger_bill_line_rule(x.id) g
       WHERE s.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
         AND s.invoice_date >= v_start AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
         AND g.deductible
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = s.company_id AND ev.source_type = 'supplier_invoice' AND ev.source_id = s.id AND ev.source_event = 'confirm');
      v_missing := v_missing
        + coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text IN ('confirmed', 'cancelled') AND g.deductible
                       AND x.expense_date >= v_start AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'confirm')), 0)
        - coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text = 'cancelled' AND g.deductible
                       AND x.expense_date >= v_start
                       AND app._casablanca_day(x.cancelled_at) >= v_start
                       AND (p_as_of IS NULL OR app._casablanca_day(x.cancelled_at) <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'cancel')), 0);
      v_exp := v_exp + v_missing;
    END IF;
    RETURN QUERY SELECT 'purchase_vat'::text, 'TVA récupérable : écritures = factures et dépenses'::text, v_exp, v_act, v_act - v_exp, true;

    -- Blocking, needs no rule: the VAT of every bill / expense entry is bounded by the document itself (V = sum of debit - credit
    -- of the lines that carry a VAT base). Catches VAT booked for more than the document, a wrong sign, VAT on a bill that
    -- should carry none. Under-booking (deductible VAT left in the charge) stays invisible by design.
    --   bill invoice: 0 <= V <= vat;  credit note: -vat <= V <= 0;  opening: V = 0;
    --   expense confirm: V in (0, vat);  expense cancel: V = -(V of the confirm entry).
    SELECT count(*) INTO v_n
      FROM (SELECT en.id, en.source_type, en.source_id, en.source_event,
                   coalesce((SELECT sum(l.debit_centimes - l.credit_centimes) FROM public.ledger_lines l
                              WHERE l.company_id = en.company_id AND l.entry_id = en.id AND l.vat_base_centimes IS NOT NULL), 0) AS v
              FROM public.ledger_entries en
             WHERE en.company_id = v_company AND en.source_type IN ('supplier_invoice', 'expense') AND en.source_event IN ('confirm', 'cancel')
               AND (p_as_of IS NULL OR en.entry_date <= p_as_of)) q
      LEFT JOIN public.supplier_invoices s ON q.source_type = 'supplier_invoice' AND s.company_id = v_company AND s.id = q.source_id
      LEFT JOIN public.expenses x ON q.source_type = 'expense' AND x.company_id = v_company AND x.id = q.source_id
      LEFT JOIN LATERAL (SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) AS v, count(DISTINCT c.id) AS n
                           FROM public.ledger_entries c
                           JOIN public.ledger_lines l ON l.company_id = c.company_id AND l.entry_id = c.id AND l.vat_base_centimes IS NOT NULL
                          WHERE c.company_id = v_company AND c.source_type = 'expense' AND c.source_id = q.source_id AND c.source_event = 'confirm'
                            AND q.source_type = 'expense' AND q.source_event = 'cancel') cv ON true
     WHERE CASE
             WHEN q.source_type = 'supplier_invoice' THEN
               CASE s.kind::text
                 WHEN 'invoice'     THEN NOT (q.v >= 0 AND q.v <= s.vat_centimes)
                 WHEN 'credit_note' THEN NOT (q.v <= 0 AND q.v >= -s.vat_centimes)
                 WHEN 'opening'     THEN q.v <> 0
                 ELSE false
               END
             WHEN q.source_event = 'confirm' THEN q.v NOT IN (0, x.vat_centimes)
             -- Task 8: the confirm was carried in at activation (source row before_start, no entry): the cancel reverses the
             -- deductible VAT of the document, so 0 >= V >= -vat, like a bill credit note.
             WHEN cv.n = 0 AND EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = v_company AND ev.source_type = 'expense' AND ev.source_id = q.source_id
                                          AND ev.source_event = 'confirm' AND ev.reason = 'before_start')
               THEN NOT (q.v <= 0 AND q.v >= -x.vat_centimes)
             ELSE q.v <> -cv.v
           END;
    RETURN QUERY SELECT 'purchase_vat_docs'::text, 'TVA récupérable : écritures bornées par les documents'::text, 0::bigint, v_n, v_n, true;

    -- Compare each booked expense adjustment to the frozen assessment on the native VAT account.
    SELECT count(*) INTO v_n
      FROM public.expenses x
      JOIN public.ledger_entries e ON e.company_id=x.company_id AND e.source_type='expense'
           AND e.source_id=x.id AND e.source_event='confirm'
      JOIN public.ledger_lines n ON (n.company_id,n.entry_id)=(e.company_id,e.id)
           AND n.vat_base_centimes IS NOT NULL AND n.debit_centimes=x.vat_centimes
      JOIN public.ledger_entries event ON event.company_id=e.company_id AND event.source_type='expense'
           AND event.source_id=x.id AND event.source_event IN ('confirm','cancel')
      LEFT JOIN LATERAL (
        SELECT coalesce(sum(l.credit_centimes-l.debit_centimes),0) AS loss
        FROM public.ledger_entries f JOIN public.ledger_lines l ON (l.company_id,l.entry_id)=(f.company_id,f.id)
        WHERE f.company_id=x.company_id AND f.source_type='fiscal_expense' AND f.source_id=x.id
          AND f.source_event=event.source_event AND l.account_id=n.account_id
      ) booked ON true
     WHERE x.company_id=v_company AND (x.cash_fiscal_evidence->>'lost')::bigint>0
       AND (p_as_of IS NULL OR event.entry_date<=p_as_of)
       AND booked.loss<>(CASE WHEN event.source_event='confirm' THEN 1 ELSE -1 END)*(x.cash_fiscal_evidence->>'lost')::bigint;
    RETURN QUERY SELECT 'purchase_vat_cash_expense'::text, 'TVA sur dépenses en espèces : pertes et annulations'::text, 0::bigint, v_n, v_n, true;

    -- Information: expenses booked on the default account because their category is not mapped yet.
    SELECT count(*) INTO v_n
      FROM public.expenses x
     WHERE x.company_id = v_company AND x.status::text = 'confirmed' AND x.expense_date >= v_start
       AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules r
                        WHERE r.company_id = x.company_id AND r.key = 'expense_default'
                          AND r.scope_type = 'expense_category' AND r.scope_id = x.category_id);
    RETURN QUERY SELECT 'expenses_on_default_account'::text, 'Dépenses sur le compte par défaut (catégorie non reliée)'::text, v_n, v_n, 0::bigint, false;
  END
  $$;

-- Restated from 0329_settlement_journals_and_vat.sql:685; only the payment status list of the partner check is new ('endorsed').
CREATE OR REPLACE FUNCTION app.ledger_checks_by_partner(p_kind text, p_as_of date DEFAULT NULL)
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
             AND (st.status::text IN ('cleared', 'deposited', 'endorsed') OR (st.status::text = 'recorded' AND p.method::text <> 'lcn'))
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
          SELECT f.supplier AS pid,-f.amount AS v FROM app._cgi_supplier_ras(v_company,p_as_of) f
          UNION ALL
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
             AND (st.status::text IN ('cleared', 'endorsed') OR (p.method::text = 'cheque' AND st.status::text IN ('recorded', 'deposited')))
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

