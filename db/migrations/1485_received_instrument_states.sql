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
-- 4. « Endossement retourné » (review fix): the endorsee sent the paper back unpaid. PIN-gated op: reverses the endorsement entry
--    (the supplier payment ends 'cancelled', its allocations are released, the bills reopen) and puts the received paper to
--    'bounced' through app.set_payment_status (customer invoice reopens; protest / impayé soldé apply). Never back to 'recorded'.
-- 5. VAT (review fix, default « accountant may change »): an endorsed paper counts for VAT on the ENDORSEMENT day (customer side;
--    supplier side for a cheque); the supplier side of an LCN counts on the LATER of the endorsement day and the due date.
-- All tables: forced RLS (owner policy only), no grant to app_user, immutable rows, audit trail. State changes are
-- enforced by triggers (a deposited paper can never be endorsed, whoever writes). Written only by the definer functions.
--
-- Restated functions (APPLIED LAST sources):
--   * app._ledger_from_payment_status(bigint)       <- 0305_ledger_post_treasury.sql:204 (a 'skip' result is recorded, not posted)
--   * app._ledger_lines_payment_status(bigint)      <- 1165_ledger_per_bank_account.sql:1371 (RENAMED to ..._base and wrapped:
--                                                      'endorsed' rows go to the endorsement builder, every other row to the base)
--   * app._ledger_checks_sales(date)                <- 0313_ledger_checks_union.sql:53          (patched in place, section 5)
--   * app._ledger_checks_purchases(date)            <- 0329_settlement_journals_and_vat.sql:506 (patched in place, section 5)
--   * app.ledger_checks_by_partner(text, date)      <- 0329_settlement_journals_and_vat.sql:685 (patched in place, section 5)
--   * the 5 VAT readers of 1182 and app.set_payment_status (1320) and app.bank_proposals (1189): patched in place (sections 6, 7, 8)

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
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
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
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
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
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);

CREATE TABLE public.received_instrument_endorsement_returns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  endorsement_id  uuid NOT NULL,
  payment_id      uuid NOT NULL,       -- the received paper that came back
  returned_on     date NOT NULL,
  note            text CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 500)),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, endorsement_id),
  UNIQUE (company_id, payment_id),
  FOREIGN KEY (company_id, endorsement_id) REFERENCES public.received_instrument_endorsements (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);

DO $$
DECLARE tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['received_instrument_endorsements', 'received_instrument_protests', 'bounced_settlements', 'received_instrument_endorsement_returns'] LOOP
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
    rr public.received_instrument_endorsement_returns;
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
      -- the only ways out: an endorsement returned (supplier payment -> cancelled, then the received paper -> bounced, same day)
      IF OLD.direction = 'out' AND NEW.status::text = 'cancelled' THEN
        SELECT r.* INTO rr FROM public.received_instrument_endorsement_returns r
          JOIN public.received_instrument_endorsements x ON x.company_id = r.company_id AND x.id = r.endorsement_id
         WHERE x.company_id = OLD.company_id AND x.supplier_payment_id = OLD.id;
        IF FOUND AND rr.returned_on = NEW.status_changed_on THEN
          RETURN NEW;
        END IF;
      ELSIF OLD.direction = 'in' AND NEW.status::text = 'bounced' THEN
        SELECT r.* INTO rr FROM public.received_instrument_endorsement_returns r
         WHERE r.company_id = OLD.company_id AND r.payment_id = OLD.id;
        IF FOUND AND rr.returned_on = NEW.status_changed_on AND EXISTS (
             SELECT 1 FROM public.received_instrument_endorsements x
               JOIN public.payments spx ON spx.company_id = x.company_id AND spx.id = x.supplier_payment_id
              WHERE x.company_id = OLD.company_id AND x.id = rr.endorsement_id AND spx.status::text = 'cancelled') THEN
          RETURN NEW;
        END IF;
      END IF;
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

-- A return: the received paper is still 'endorsed'; the day is from the endorsement to today.
CREATE FUNCTION app.tg_endorsement_return_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e  public.received_instrument_endorsements;
    rp public.payments;
  BEGIN
    SELECT * INTO e FROM public.received_instrument_endorsements x
     WHERE x.company_id = NEW.company_id AND x.id = NEW.endorsement_id AND x.payment_id = NEW.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO rp FROM public.payments x WHERE x.company_id = e.company_id AND x.id = e.payment_id;
    IF NOT FOUND OR rp.direction <> 'in' OR rp.status::text <> 'endorsed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NEW.returned_on IS NULL OR NEW.returned_on < e.endorsed_on OR NEW.returned_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER endorsement_return_guard BEFORE INSERT ON public.received_instrument_endorsement_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_endorsement_return_guard();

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

-- The reversal of an endorsement (the supplier payment ends 'cancelled'): the exact mirror of the endorsement entry, on the return day.
CREATE FUNCTION app._ledger_lines_endorsement_return(p_history_seq bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h       public.payment_status_history;
    v_entry uuid;
    v_jrn   text;
    v_lines jsonb;
    v_label text;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT en.id, j.code INTO v_entry, v_jrn
      FROM public.ledger_entries en JOIN public.ledger_journals j ON j.company_id = en.company_id AND j.id = en.journal_id
      JOIN public.payment_status_history eh ON eh.company_id = en.company_id AND eh.payment_id = en.source_id AND eh.status::text = 'endorsed'
                                           AND en.source_event = 'status:' || eh.seq::text
     WHERE en.company_id = h.company_id AND en.source_type = 'payment' AND en.source_id = h.payment_id AND en.reverses_id IS NULL
     ORDER BY eh.seq DESC LIMIT 1;
    IF v_entry IS NULL THEN
      RETURN jsonb_build_object('skip', 'no_endorsement_entry');
    END IF;
    v_label := 'Endossement retourné (règlement fournisseur annulé)';
    SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('account_id', l.account_id, 'debit', l.credit_centimes, 'credit', l.debit_centimes,
                                                         'supplier_id', l.supplier_id, 'customer_id', l.customer_id, 'label', v_label)) ORDER BY l.line_no)
      INTO v_lines
      FROM public.ledger_lines l WHERE l.company_id = h.company_id AND l.entry_id = v_entry;
    RETURN jsonb_build_object('journal', v_jrn, 'date', h.on_day, 'doc_date', h.on_day, 'origin', 'auto', 'late', 'refuse',
                              'label', v_label, 'lines', v_lines);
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
    IF FOUND AND h.status::text = 'cancelled' AND h.direction = 'out' AND EXISTS (
         SELECT 1 FROM public.received_instrument_endorsements e WHERE e.company_id = h.company_id AND e.supplier_payment_id = h.payment_id) THEN
      RETURN app._ledger_lines_endorsement_return(p_history_seq);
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
    'app.tg_protest_guard()'::regprocedure, 'app.tg_endorsement_return_guard()'::regprocedure, 'app.tg_bounced_settlement_guard()'::regprocedure,
    'app._ledger_lines_endorsement(bigint)'::regprocedure, 'app._ledger_lines_endorsement_return(bigint)'::regprocedure, 'app._ledger_lines_payment_status(bigint)'::regprocedure,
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

-- payments.record + supplier_payments.record, PIN as endorsing. « Endossement retourné »: the endorsee sent the paper back unpaid.
-- One transaction: the return row, the supplier payment's allocations released (the bills reopen), the supplier payment ->
-- 'cancelled' (its ledger row reverses the endorsement entry on p_on), then the received paper -> 'bounced' by the existing
-- bounce path (app.set_payment_status: the customer invoice reopens; protest / impayé soldé apply). Never back to 'recorded'.
-- Day from the endorsement to today (invalid_date); a locked period refuses (period_locked from the ledger post). Returns the
-- return id. invalid_transition: the paper is not 'endorsed' (never endorsed, already returned, deposited...).
CREATE FUNCTION app.instrument_endorsement_return_once(p_event uuid, p_payment_id uuid, p_on date, p_note text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v      uuid;
    h      text;
    rp     public.payments;
    e      public.received_instrument_endorsements;
    v_note text := nullif(btrim(p_note), '');
    v_id   uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    PERFORM app.require_permission('supplier_payments.record');
    IF char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_payment_id, p_on, v_note)::text);
    v := app._event_begin(p_event, 'instrument_endorsement_return', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    rp := app._payment_for(p_payment_id);   -- locks the received paper
    IF rp.direction <> 'in' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO e FROM public.received_instrument_endorsements x WHERE x.company_id = rp.company_id AND x.payment_id = rp.id;
    IF NOT FOUND OR rp.status::text <> 'endorsed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < e.endorsed_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM 1 FROM public.payments x WHERE x.company_id = e.company_id AND x.id = e.supplier_payment_id FOR UPDATE;
    PERFORM app.pin_gate_amount('supplier_payment', rp.amount_centimes);
    INSERT INTO public.received_instrument_endorsement_returns (company_id, endorsement_id, payment_id, returned_on, note, created_by)
    VALUES (rp.company_id, e.id, rp.id, p_on, v_note, app.current_user_id())
    RETURNING id INTO v_id;
    UPDATE public.payment_allocations
       SET released_at = now(), released_by = app.current_user_id(), released_on = p_on
     WHERE company_id = e.company_id AND payment_id = e.supplier_payment_id AND released_at IS NULL;
    UPDATE public.payments SET status = 'cancelled'::app.payment_status, status_changed_on = p_on
     WHERE company_id = e.company_id AND id = e.supplier_payment_id;
    PERFORM app.set_payment_status(rp.id, 'bounced'::app.payment_status, p_on, NULL, coalesce(v_note, 'Endossement retourné impayé'));
    RETURN app._event_end(p_event, 'instrument_endorsement_return', h, v_id);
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
                                                'supplierPaymentNumber', sp.number, 'note', e.note,
                                                'returnedOn', (SELECT r.returned_on FROM public.received_instrument_endorsement_returns r
                                                                WHERE r.company_id = e.company_id AND r.endorsement_id = e.id))
                        FROM public.received_instrument_endorsements e
                        JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
                        JOIN public.payments sp ON sp.company_id = e.company_id AND sp.id = e.supplier_payment_id
                       WHERE e.company_id = v_company AND e.payment_id = p.id AND p.direction = 'in'),
      'endorsedFrom', (SELECT jsonb_build_object('id', e.id, 'paymentId', e.payment_id, 'paymentYear', rp.year, 'paymentNumber', rp.number,
                                                 'customerName', c.name, 'endorsedOn', e.endorsed_on, 'note', e.note,
                                                 'returnedOn', (SELECT r.returned_on FROM public.received_instrument_endorsement_returns r
                                                                 WHERE r.company_id = e.company_id AND r.endorsement_id = e.id))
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
    'app.instrument_endorsement_return_once(uuid,uuid,date,text)'::regprocedure,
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
-- The three partner checks (sales receivables 0313:53, purchases payables 0329:506, per-partner drill-down 0329:685) count a
-- payment by its last status: customer side 'cleared' / 'deposited' / a recorded cheque, supplier side 'cleared' / a cheque
-- recorded or deposited. 'endorsed' joins both lists. The installed body is patched in place (not restated in full), so the
-- change applies to whatever version is installed; each body must hold exactly the expected number of those two phrases,
-- or the migration stops (nothing changes silently).
DO $patch$
DECLARE
  r         record;
  v_def     text;
  c_cust_o  constant text := 'st.status::text IN (''cleared'', ''deposited'') OR';
  c_cust_n  constant text := 'st.status::text IN (''cleared'', ''deposited'', ''endorsed'') OR';
  c_sup_o   constant text := '(st.status::text = ''cleared'' OR (p.method::text = ''cheque'' AND';
  c_sup_n   constant text := '(st.status::text IN (''cleared'', ''endorsed'') OR (p.method::text = ''cheque'' AND';
BEGIN
  FOR r IN SELECT * FROM (VALUES ('app._ledger_checks_sales(date)', 1, 0),
                                 ('app._ledger_checks_purchases(date)', 0, 1),
                                 ('app.ledger_checks_by_partner(text,date)', 1, 1)) AS x (sig, cust, sup) LOOP
    v_def := pg_get_functiondef(r.sig::regprocedure);
    IF (length(v_def) - length(replace(v_def, c_cust_o, ''))) / length(c_cust_o) <> r.cust
       OR (length(v_def) - length(replace(v_def, c_sup_o, ''))) / length(c_sup_o) <> r.sup THEN
      RAISE EXCEPTION '1485: unexpected body of %', r.sig;
    END IF;
    EXECUTE replace(replace(v_def, c_cust_o, c_cust_n), c_sup_o, c_sup_n);
  END LOOP;
END
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 6. VAT: the day an endorsed paper counts (default, the accountant may change it)
-- ---------------------------------------------------------------------------------------------
-- The five VAT readers (1182) date a paper's VAT by its 'cleared' history row (instrument_vat_date = 'cleared'). 'endorsed' rows
-- join them: customer side (the received paper's row) = the endorsement day; supplier side (the supplier payment's row) = the
-- endorsement day for a cheque, the LATER of the endorsement day and the due date for an LCN. A returned endorsement ends both
-- payments (cancelled / bounced), which the readers already treat as the end of the payment.
CREATE FUNCTION app._ledger_vat_hday(p_payment uuid, p_on date, p_status text) RETURNS date
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_status = 'endorsed'
                THEN (SELECT CASE WHEN x.direction = 'out' AND x.method::text = 'lcn' AND x.due_date IS NOT NULL
                                  THEN greatest(p_on, x.due_date) ELSE p_on END
                        FROM public.payments x WHERE x.id = p_payment)
                ELSE p_on END
  $$;
ALTER FUNCTION app._ledger_vat_hday(uuid, date, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._ledger_vat_hday(uuid, date, text) FROM PUBLIC, app_user;

DO $patch$
DECLARE
  r     record;
  v_def text;
  v_new text;
  k     integer;
BEGIN
  -- (signature, [old, new] pairs): each old phrase must appear exactly once in the installed body.
  FOR r IN SELECT * FROM (VALUES
      ('app._ledger_vat_pay_eff(uuid,uuid)',
       'min(h.on_day) FROM public.payment_status_history h', 'min(app._ledger_vat_hday(h.payment_id, h.on_day, h.status::text)) FROM public.payment_status_history h',
       'h.status::text = ''cleared''', 'h.status::text IN (''cleared'', ''endorsed'')'),
      ('app._ledger_vat_pays(uuid)',
       'min(h0.on_day) FILTER (WHERE h0.status = ''cleared''', 'min(app._ledger_vat_hday(h0.pid, h0.on_day, h0.status)) FILTER (WHERE h0.status IN (''cleared'', ''endorsed'')',
       NULL, NULL),
      ('app.vat_settled_summary_range(date,date)',
       'min(h.on_day) FROM public.payment_status_history h', 'min(app._ledger_vat_hday(h.payment_id, h.on_day, h.status::text)) FROM public.payment_status_history h',
       'h.status = ''cleared''', 'h.status::text IN (''cleared'', ''endorsed'')'),
      ('app.vat_settled_opening_range(date,date)',
       'min(h.on_day) FROM public.payment_status_history h', 'min(app._ledger_vat_hday(h.payment_id, h.on_day, h.status::text)) FROM public.payment_status_history h',
       'h.status = ''cleared''', 'h.status::text IN (''cleared'', ''endorsed'')'),
      ('app._ledger_vat_historical_state(uuid,date,timestamptz,uuid[])',
       'min(s.on_day) FILTER (WHERE s.status = ''cleared''', 'min(app._ledger_vat_hday(s.payment_id, s.on_day, s.status::text)) FILTER (WHERE s.status::text IN (''cleared'', ''endorsed'')',
       NULL, NULL)
    ) AS x (sig, o1, n1, o2, n2) LOOP
    -- a partial schema (an upgrade test that holds migrations back) may not have the function yet: it is created later
    CONTINUE WHEN to_regprocedure(r.sig) IS NULL;
    v_def := pg_get_functiondef(r.sig::regprocedure);
    v_new := v_def;
    FOR k IN 1 .. 2 LOOP
      DECLARE
        o text := CASE k WHEN 1 THEN r.o1 ELSE r.o2 END;
        n text := CASE k WHEN 1 THEN r.n1 ELSE r.n2 END;
      BEGIN
        CONTINUE WHEN o IS NULL;
        -- an older body (an upgrade test holding migrations back: 1182 is applied later and replaces it) has none of the phrase
        IF (length(v_new) - length(replace(v_new, o, ''))) / length(o) = 0 THEN
          v_new := NULL;
          EXIT;
        END IF;
        IF (length(v_new) - length(replace(v_new, o, ''))) / length(o) <> 1 THEN
          RAISE EXCEPTION '1485: unexpected VAT reader body % (%)', r.sig, o;
        END IF;
        v_new := replace(v_new, o, n);
      END;
    END LOOP;
    IF v_new IS NOT NULL THEN
      EXECUTE v_new;
    END IF;
  END LOOP;
END
$patch$;

-- ---------------------------------------------------------------------------------------------
-- 7. The existing bounce path takes a returned endorsement; bank matching never offers an endorsed paper
-- ---------------------------------------------------------------------------------------------
-- app.set_payment_status (1320): 'endorsed' -> 'bounced' becomes a legal source move. The payments guard trigger still refuses it
-- unless a return row exists (so payments.set_status cannot bounce an endorsed paper on its own).
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('app.set_payment_status(uuid,app.payment_status,date,text,text)'::regprocedure);
  c_old constant text := 'WHEN p.method IN (''cheque'', ''lcn'') AND p.status = ''cleared'' THEN p_status = ''bounced''';
  c_new constant text := c_old || E'\n      WHEN p.method IN (''cheque'', ''lcn'') AND p.status::text = ''endorsed'' THEN p_status = ''bounced''';
BEGIN
  -- an older body (an upgrade test holding migrations back; the later migration replaces it) has no such phrase: nothing to patch
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) = 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION '1485: unexpected body of app.set_payment_status';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$patch$;

-- app.bank_proposals (1189): the payments offered to a bank line leave out 'endorsed' like bounced / cancelled ones.
DO $patch$
DECLARE
  v_def text := pg_get_functiondef('app.bank_proposals(uuid)'::regprocedure);
  c_old constant text := 'p.method <> ''cash'' AND p.status NOT IN (''bounced'', ''cancelled'')';
  c_new constant text := 'p.method <> ''cash'' AND p.status::text NOT IN (''bounced'', ''cancelled'', ''endorsed'')';
BEGIN
  -- an older body (an upgrade test holding migrations back; the later migration replaces it) has no such phrase: nothing to patch
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) = 0 THEN
    RETURN;
  END IF;
  IF (length(v_def) - length(replace(v_def, c_old, ''))) / length(c_old) <> 1 THEN
    RAISE EXCEPTION '1485: unexpected body of app.bank_proposals';
  END IF;
  EXECUTE replace(v_def, c_old, c_new);
END
$patch$;
