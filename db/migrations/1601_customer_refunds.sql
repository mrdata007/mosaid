-- 1601 (MONEY): customer refunds, « Remboursements clients »: money given back to a customer (owner, 2026-12-22).
--
-- Before this file a credit note on a paid invoice, or an overpayment, left a credit in the customer's favour and nothing
-- could record the money going back: a payment out must belong to a supplier (payments_check1, 0033).
--
-- 1. What is new
--    * public.customer_refunds: one row per refund, by cash or bank transfer. A cheque is left out on purpose: it would have
--      to go through the issued-cheque register (0991), which knows suppliers, bills and categories, not customers.
--    * public.customer_refund_lines: the credit a refund used, line by line: an invoice its posted credit notes left
--      overpaid, or the part of a received payment that was never used on an invoice.
--    * app.record_customer_refund_once, app.cancel_customer_refund_once (client event id; PIN family 'customer_refund',
--      5 000 DH, stricter than the 10 000 DH of a supplier payment) and the reads app.customer_refund_options and
--      app.customer_refunds_rows.
--    Both writes need payments.record AND supplier_payments.record (money out), like handing a received cheque on (1485).
-- 2. Rules, held by the database
--    * never more than the unused credit, computed again after locking the payments and invoices it rests on;
--    * only money really received: a cheque not cashed yet, or the tax a customer withheld (RAS), cannot be paid back here;
--    * dated from the day the credit existed to today (Morocco); a cash box never goes negative (app._post_cash);
--    * the same credit is never used twice: a refunded part counts as used in every open amount (section 6), a payment
--      cannot be allocated beyond what is left of it, and neither a payment nor an allocation a refund rests on can be
--      cancelled or released first (refund_linked): what stays on the invoice must be money really received, at least as
--      much as was given back. A cheque the bank returns is a fact and stays recordable: the customer then owes the
--      refunded money again (balance, aging and statement say so);
--    * never deleted: cancelled with a reason, which gives the credit and the cash back; refused while a bank statement
--      line is matched to it (refund_matched).
-- 3. Books, when the ledger is live, posted by the table's own trigger and refused in a locked month or closed year:
--        Dr customers (3421, the customer)   Cr the cash box (5161, journal CS) or the bank (5141x, journal BQ / BQn)
--    and the mirror entry on the day it is cancelled. Activation, resume and carry-in replay it like any other source.
-- 4. VAT: none on the refund of a credited invoice. The credit note already gave the VAT back on its own day in every
--    regime (0036 / 0311); the refund only moves money. Refunding an overpayment lowers the untaxed-invoice advance
--    (« encaissement » with the books on) on the refund day, because that advance is no longer held. Books off: nothing.
-- 5. The books' tables keep the company wall of public.payments (RLS for app_user, payments.view): NOT forced for the owner,
--    because the customer portal and the mail jobs read open amounts without a signed-in member.
-- 6. Existing functions are PATCHED IN PLACE, as in 1485 / 1515: the installed body, an exact text, counted; the migration
--    stops when a body is not the one that was read (after 1600). So the latest definition is always the starting point and no
--    earlier fix is reverted. Owners and grants are kept.
--    No amount of a company without refunds changes.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.customer_refunds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  year             integer NOT NULL,
  number           integer NOT NULL CHECK (number > 0),
  customer_id      uuid NOT NULL,
  credit_note_id   uuid,                 -- the credit note it was started from (for reading back; nothing is computed from it)
  method           app.payment_method NOT NULL CHECK (method IN ('cash', 'transfer')),
  amount_centimes  bigint NOT NULL CHECK (amount_centimes > 0),
  refunded_on      date NOT NULL,
  cash_register_id uuid,
  bank_account_id  uuid,                 -- NULL only for a company with no bank account in the product
  note             text CHECK (note IS NULL OR (btrim(note) <> '' AND char_length(note) <= 500)),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_on     date,
  cancelled_at     timestamptz,
  cancelled_by     uuid,
  cancel_reason    text CHECK (cancel_reason IS NULL OR (btrim(cancel_reason) <> '' AND char_length(cancel_reason) <= 300)),
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  CHECK (year = extract(year FROM refunded_on)),
  CHECK ((method = 'cash') = (cash_register_id IS NOT NULL)),
  CHECK (method = 'transfer' OR bank_account_id IS NULL),
  CHECK (num_nonnulls(cancelled_on, cancelled_at, cancelled_by, cancel_reason) IN (0, 4)),
  CHECK (cancelled_on IS NULL OR cancelled_on >= refunded_on),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, credit_note_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX customer_refunds_customer_idx ON public.customer_refunds (company_id, customer_id, refunded_on);

CREATE TABLE public.customer_refund_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  refund_id       uuid NOT NULL,
  invoice_id      uuid,                  -- an invoice its posted credit notes left overpaid, or
  payment_id      uuid,                  -- a received payment not used on any invoice
  amount_centimes bigint NOT NULL CHECK (amount_centimes > 0),
  UNIQUE (company_id, id),
  CHECK (num_nonnulls(invoice_id, payment_id) = 1),
  FOREIGN KEY (company_id, refund_id) REFERENCES public.customer_refunds (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id)
);
CREATE INDEX customer_refund_lines_refund_idx ON public.customer_refund_lines (company_id, refund_id);
CREATE INDEX customer_refund_lines_invoice_idx ON public.customer_refund_lines (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX customer_refund_lines_payment_idx ON public.customer_refund_lines (company_id, payment_id) WHERE payment_id IS NOT NULL;

DO $tables$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['customer_refunds', 'customer_refund_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', tb);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id())
                      AND (SELECT app.has_permission(''payments.view'')))', tb || '_select', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES (%L, %L)', tb, 'payments.view');
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
    EXECUTE format('CREATE TRIGGER immutable_truncate BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only()', tb);
  END LOOP;
END $tables$;
-- Append-only: only the four cancellation columns are ever set, once, by app.cancel_customer_refund_once.
CREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE ON public.customer_refunds
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('cancelled_on', 'cancelled_at', 'cancelled_by', 'cancel_reason');
CREATE TRIGGER immutable_row BEFORE UPDATE OR DELETE ON public.customer_refund_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();

-- A refund is its own kind of cash movement (money out); its cancellation is a 'reversal' with source_type 'customer_refund'.
ALTER TABLE public.cash_movements
  DROP CONSTRAINT cash_movements_kind_check,
  ADD CONSTRAINT cash_movements_kind_check CHECK (kind IN ('opening', 'payment_in', 'payment_out', 'expense', 'to_bank', 'from_bank',
    'count_adjustment', 'reversal', 'payroll_advance', 'payroll_wage', 'customer_refund')),
  DROP CONSTRAINT cash_movements_direction_check,
  ADD CONSTRAINT cash_movements_direction_check CHECK (
    CASE kind
      WHEN 'opening' THEN amount_centimes > 0
      WHEN 'payment_in' THEN amount_centimes > 0
      WHEN 'from_bank' THEN amount_centimes > 0
      WHEN 'payment_out' THEN amount_centimes < 0
      WHEN 'expense' THEN amount_centimes < 0
      WHEN 'to_bank' THEN amount_centimes < 0
      WHEN 'payroll_advance' THEN amount_centimes < 0
      WHEN 'payroll_wage' THEN amount_centimes < 0
      WHEN 'customer_refund' THEN amount_centimes < 0
      ELSE true
    END);

ALTER TABLE public.pin_free_totals
  DROP CONSTRAINT pin_free_totals_family_check,
  ADD CONSTRAINT pin_free_totals_family_check CHECK (family IN ('supplier_payment', 'cash_move', 'expense', 'staff_advance', 'cash_count',
    'scrap', 'credit_note', 'customer_payment_undo', 'stock_adjust', 'customer_refund'));

-- ---------------------------------------------------------------------------------------------
-- 2. What was given back, and what may still be
-- ---------------------------------------------------------------------------------------------

-- Refund lines live on a day: made on or before it, not cancelled on or before it.
CREATE FUNCTION app._refund_lines_on(p_company uuid, p_as_of date)
  RETURNS TABLE (customer_id uuid, invoice_id uuid, payment_id uuid, refunded_on date, amount_centimes bigint)
  LANGUAGE sql STABLE ROWS 20
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r.customer_id, l.invoice_id, l.payment_id, r.refunded_on, l.amount_centimes
      FROM public.customer_refunds r
      JOIN public.customer_refund_lines l ON l.company_id = r.company_id AND l.refund_id = r.id
     WHERE r.company_id = p_company AND r.refunded_on <= p_as_of AND (r.cancelled_on IS NULL OR r.cancelled_on > p_as_of)
  $$;

-- Live refunds (not cancelled) resting on one invoice, or on one received payment.
CREATE FUNCTION app._refunded_live(p_company uuid, p_invoice uuid, p_payment uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(l.amount_centimes), 0)::bigint
      FROM public.customer_refund_lines l
      JOIN public.customer_refunds r ON r.company_id = l.company_id AND r.id = l.refund_id AND r.cancelled_at IS NULL
     WHERE l.company_id = p_company AND (l.invoice_id = p_invoice OR l.payment_id = p_payment)
  $$;

-- The credits of a customer (of one invoice when p_invoice is given), as they stood on p_on, less every live refund:
--   invoice  its posted credit notes + the money counted on it - its total, when that is above zero;
--   payment  the part of a received payment no invoice uses.
-- credit = the unused credit; refundable = what may really be paid back: never more than the money received (cleared or
-- endorsed on p_on, net of the tax the customer withheld). since = the day that credit was complete.
-- A past day never sees money that was elsewhere that day: a payment moved from another invoice counts from the day it was
-- released (app._alloc_hold_day, as in the other as-of reports), a cancelled refund gives its credit back on its own day.
-- Its body is not checked at CREATE time (nor are those of section 7; this transaction only, as 0906 and 1202): the CGI
-- upgrade tests (cgi-arf-history, cgi-no-rewrite, ras-checkpoint-upgrade) apply every file >= 0400 BEFORE 0328, which adds
-- payment_allocations.fiscal_evidence. Applied in order (every real database) the bodies are valid, planned at the first call.
SET LOCAL check_function_bodies = off;
CREATE FUNCTION app._refund_sources(p_company uuid, p_customer uuid, p_invoice uuid, p_on date)
  RETURNS TABLE (kind text, id uuid, since date, credit_centimes bigint, refundable_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH docs AS (
      SELECT i.id, i.ttc_centimes AS ttc, sum(k.ttc_centimes) AS credited, max(k.invoice_date) AS last_on
        FROM public.invoices i
        JOIN public.invoices k ON k.company_id = i.company_id AND k.corrects_invoice_id = i.id AND k.kind = 'credit_note'
                              AND k.status = 'posted' AND k.invoice_date <= p_on
       WHERE i.company_id = p_company AND i.customer_id = p_customer AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND (p_invoice IS NULL OR i.id = p_invoice)
       GROUP BY i.id, i.ttc_centimes
    ), money AS (
      SELECT a.invoice_id, sum(coalesce((a.fiscal_evidence ->> 'gross')::bigint, a.amount_centimes)) AS gross,
             coalesce(sum(a.amount_centimes) FILTER (WHERE p.status::text IN ('cleared', 'endorsed') AND p.status_changed_on <= p_on), 0) AS received,
             max(greatest(p.paid_on, p.status_changed_on, h.day)) AS last_on
        FROM docs d
        JOIN public.payment_allocations a ON a.company_id = p_company AND a.invoice_id = d.id AND a.released_at IS NULL
        JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
        CROSS JOIN LATERAL (SELECT app._alloc_hold_day(p_company, a.id, a.payment_id, a.invoice_id, NULL, a.created_at) AS day) h
       WHERE greatest(p.paid_on, h.day) <= p_on
       GROUP BY a.invoice_id
    ), given AS (
      SELECT l.invoice_id, l.payment_id, max(r.cancelled_on) AS undone,
             coalesce(sum(l.amount_centimes) FILTER (WHERE r.cancelled_on IS NULL OR r.cancelled_on > p_on), 0) AS amt
        FROM public.customer_refunds r
        JOIN public.customer_refund_lines l ON l.company_id = r.company_id AND l.refund_id = r.id
       WHERE r.company_id = p_company AND r.customer_id = p_customer
       GROUP BY l.invoice_id, l.payment_id
    ), inv AS (
      SELECT d.id, greatest(d.last_on, m.last_on, g.undone) AS since,
             d.credited + coalesce(m.gross, 0) - d.ttc - coalesce(g.amt, 0) AS credit, coalesce(m.received, 0) - coalesce(g.amt, 0) AS received
        FROM docs d
        LEFT JOIN money m ON m.invoice_id = d.id
        LEFT JOIN given g ON g.invoice_id = d.id
    ), pay AS (
      SELECT p.id, greatest(p.status_changed_on, u.released, g.undone) AS since,
             p.status::text IN ('cleared', 'endorsed') AND p.status_changed_on <= p_on AS received,
             p.amount_centimes - u.used - coalesce(g.amt, 0) AS credit
        FROM public.payments p
        LEFT JOIN given g ON g.payment_id = p.id
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(x.amt) FILTER (WHERE x.day IS NULL OR x.day > p_on), 0) AS used, max(x.day) AS released
            FROM (SELECT a.amount_centimes AS amt, coalesce(a.released_on, app._casablanca_day(a.released_at)) AS day
                    FROM public.payment_allocations a WHERE a.company_id = p.company_id AND a.payment_id = p.id) x) u
       WHERE p_invoice IS NULL AND p.company_id = p_company AND p.direction = 'in' AND p.customer_id = p_customer
         AND p.status NOT IN ('bounced', 'cancelled') AND p.paid_on <= p_on
    )
    SELECT 'invoice'::text, inv.id, inv.since, inv.credit::bigint, greatest(least(inv.credit, inv.received), 0)::bigint
      FROM inv WHERE inv.credit > 0
    UNION ALL
    SELECT 'payment', pay.id, pay.since, pay.credit::bigint, CASE WHEN pay.received THEN pay.credit ELSE 0 END::bigint
      FROM pay WHERE pay.credit > 0
  $$;
SET LOCAL check_function_bodies = on;

-- Money given back on a payment the bank returned since: the customer owes it again, so it comes off what may be refunded.
CREATE FUNCTION app._refund_owed(p_company uuid, p_customer uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(l.amount_centimes), 0)::bigint
      FROM public.customer_refunds r
      JOIN public.customer_refund_lines l ON l.company_id = r.company_id AND l.refund_id = r.id
      JOIN public.payments p ON p.company_id = l.company_id AND p.id = l.payment_id
     WHERE r.company_id = p_company AND r.customer_id = p_customer AND r.cancelled_at IS NULL AND p.status IN ('bounced', 'cancelled')
  $$;

-- The invoice a refund is limited to: the one the posted credit note corrects, NULL when no credit note is given.
CREATE FUNCTION app._refund_invoice(p_company uuid, p_customer uuid, p_credit_note uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    PERFORM 1 FROM public.customers c WHERE c.company_id = p_company AND c.id = p_customer;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_credit_note IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT k.corrects_invoice_id INTO v FROM public.invoices k
     WHERE k.company_id = p_company AND k.id = p_credit_note AND k.customer_id = p_customer
       AND k.kind = 'credit_note' AND k.status = 'posted' AND k.corrects_invoice_id IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Record and cancel
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.record_customer_refund_once(p_event uuid, p_customer_id uuid, p_credit_note_id uuid, p_method app.payment_method,
    p_amount_centimes bigint, p_refunded_on date, p_cash_register_id uuid, p_bank_account_id uuid, p_note text DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c         uuid;
    v         uuid;
    h         text;
    v_note    text := nullif(btrim(p_note), '');
    v_invoice uuid;
    v_today   date := app.today();
    v_pays    uuid[];
    v_docs    uuid[];
    v_owed    bigint;
    v_max     bigint := 0;
    v_left    bigint := p_amount_centimes;
    v_lines   jsonb := '[]'::jsonb;
    s         record;
  BEGIN
    PERFORM app.require_permission('payments.record');
    PERFORM app.require_permission('supplier_payments.record');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_customer_id, p_credit_note_id, p_method, p_amount_centimes, p_refunded_on, p_cash_register_id,
                               p_bank_account_id, v_note)::text);
    v := app._event_begin(p_event, 'customer_refund', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.pin_gate_amount('customer_refund', p_amount_centimes);

    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_refunded_on IS NULL OR p_refunded_on > v_today THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF char_length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_invoice := app._refund_invoice(c, p_customer_id, p_credit_note_id);
    -- Where the money leaves from is always said by the person: no default box, no default bank.
    IF p_method = 'cash' THEN
      IF p_cash_register_id IS NULL OR p_bank_account_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      ELSIF NOT EXISTS (SELECT 1 FROM public.cash_registers g WHERE g.company_id = c AND g.id = p_cash_register_id AND g.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSIF p_method = 'transfer' THEN
      IF p_cash_register_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF p_bank_account_id IS NULL THEN
        IF EXISTS (SELECT 1 FROM public.bank_accounts b WHERE b.company_id = c AND b.active) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      ELSIF NOT EXISTS (SELECT 1 FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account_id AND b.active) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      RAISE EXCEPTION 'invalid_event';   -- cheque, LCN: not through this door (header)
    END IF;

    -- Locks, in the order every payment write takes them: the payments, the invoices, the number, the cash box. Two refunds, a
    -- release, an allocation or a cancelled payment on the same money wait for each other, and only locked money is used.
    v_pays := ARRAY(
      SELECT p.id FROM public.payments p
       WHERE p.company_id = c AND p.id IN (
               SELECT x.id FROM app._refund_sources(c, p_customer_id, v_invoice, v_today) x WHERE x.kind = 'payment'
               UNION ALL
               SELECT a.payment_id FROM app._refund_sources(c, p_customer_id, v_invoice, v_today) x
                 JOIN public.payment_allocations a ON a.company_id = c AND a.invoice_id = x.id AND a.released_at IS NULL
                WHERE x.kind = 'invoice')
       ORDER BY p.id FOR UPDATE);
    v_docs := ARRAY(
      SELECT i.id FROM public.invoices i
       WHERE i.company_id = c AND i.id IN (SELECT x.id FROM app._refund_sources(c, p_customer_id, v_invoice, v_today) x WHERE x.kind = 'invoice')
       ORDER BY i.id FOR UPDATE);
    -- An invoice that received another payment in between is left out (that payment is not locked): the person tries again.
    v_docs := ARRAY(
      SELECT d.id FROM unnest(v_docs) AS d (id)
       WHERE NOT EXISTS (SELECT 1 FROM public.payment_allocations a
                          WHERE a.company_id = c AND a.invoice_id = d.id AND a.released_at IS NULL AND a.payment_id <> ALL (v_pays)));

    -- The credits as they stood on the refund day: credited invoices first, then unused payments, oldest first.
    v_owed := app._refund_owed(c, p_customer_id);
    FOR s IN
      SELECT x.kind, x.id, x.refundable_centimes AS amt FROM app._refund_sources(c, p_customer_id, v_invoice, p_refunded_on) x
       WHERE x.refundable_centimes > 0 AND x.id = ANY (v_pays || v_docs)
       ORDER BY x.kind, x.since, x.id
    LOOP
      v_max := v_max + s.amt;
      IF v_left > 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('kind', s.kind, 'id', s.id, 'amount', least(v_left, s.amt)));
        v_left := v_left - least(v_left, s.amt);
      END IF;
    END LOOP;
    IF p_amount_centimes > v_max - v_owed THEN
      IF p_amount_centimes <= (SELECT coalesce(sum(x.refundable_centimes), 0) - v_owed
                                 FROM app._refund_sources(c, p_customer_id, v_invoice, v_today) x) THEN
        RAISE EXCEPTION 'refund_before_credit';   -- the credit is there today, it was not on that day
      END IF;
      RAISE EXCEPTION 'refund_above_credit';
    END IF;

    INSERT INTO public.customer_refunds (company_id, year, number, customer_id, credit_note_id, method, amount_centimes, refunded_on,
                                         cash_register_id, bank_account_id, note, created_by)
    VALUES (c, extract(year FROM p_refunded_on)::integer,
            app.next_document_number(c, 'customer_refund', extract(year FROM p_refunded_on)::integer),
            p_customer_id, p_credit_note_id, p_method, p_amount_centimes, p_refunded_on, p_cash_register_id, p_bank_account_id,
            v_note, app.current_user_id())
    RETURNING id INTO v;
    INSERT INTO public.customer_refund_lines (company_id, refund_id, invoice_id, payment_id, amount_centimes)
    SELECT c, v, CASE WHEN x.kind = 'invoice' THEN x.id END, CASE WHEN x.kind = 'payment' THEN x.id END, x.amount
      FROM jsonb_to_recordset(v_lines) AS x (kind text, id uuid, amount bigint);
    IF p_method = 'cash' THEN
      PERFORM app._post_cash(p_cash_register_id, 'customer_refund', -p_amount_centimes, p_refunded_on, 'customer_refund', v);
    END IF;
    RETURN app._event_end(p_event, 'customer_refund', h, v);
  END
  $$;

CREATE FUNCTION app.cancel_customer_refund_once(p_event uuid, p_refund_id uuid, p_on date, p_reason text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c        uuid;
    v        uuid;
    h        text;
    v_reason text := nullif(btrim(p_reason), '');
    r        public.customer_refunds;
  BEGIN
    PERFORM app.require_permission('payments.record');
    PERFORM app.require_permission('supplier_payments.record');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_refund_id, p_on, v_reason)::text);
    v := app._event_begin(p_event, 'customer_refund_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO r FROM public.customer_refunds x WHERE x.company_id = c AND x.id = p_refund_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.cancelled_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app.pin_gate_amount('customer_refund', r.amount_centimes);
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'reason_required';
    END IF;
    IF char_length(v_reason) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_on IS NULL OR p_on < r.refunded_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF EXISTS (SELECT 1 FROM public.bank_matches m WHERE m.company_id = c AND m.customer_refund_id = r.id AND m.undone_at IS NULL) THEN
      RAISE EXCEPTION 'refund_matched';   -- the bank says the money left: undo that match first
    END IF;
    UPDATE public.customer_refunds x
       SET cancelled_on = p_on, cancelled_at = now(), cancelled_by = app.current_user_id(), cancel_reason = v_reason
     WHERE x.company_id = c AND x.id = r.id;
    IF r.method = 'cash' THEN
      PERFORM app._post_cash(r.cash_register_id, 'reversal', r.amount_centimes, p_on, 'customer_refund', r.id, v_reason);
    END IF;
    RETURN app._event_end(p_event, 'customer_refund_cancel', h, r.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The money a refund rests on cannot be taken away or used again (whoever writes)
-- ---------------------------------------------------------------------------------------------

-- payment_allocations. INSERT: allocations + refunds never above the payment. Release (cancelling a payment releases too):
-- without that money the refunded invoice must stay covered, AND what is left on it must be money really received (cleared or
-- endorsed, net of the tax the customer withheld), at least as much as was given back. A cheque not cashed yet or tax withheld
-- is no cover: the cash beside it would be free again, and could be given back a second time. The invoice is already locked
-- here (app._cgi_lock_document_months, before any release): two payments freed at the same moment wait for each other.
-- A payment the bank returned (bounced) releases its allocations whatever was refunded.
CREATE FUNCTION app.tg_refund_allocation_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_refunded bigint;
    v_amount   bigint;
    v_gross    bigint;
    v_received bigint;
  BEGIN
    IF NEW.direction <> 'in' THEN
      RETURN NULL;
    END IF;
    IF TG_OP = 'INSERT' THEN
      v_refunded := app._refunded_live(NEW.company_id, NULL, NEW.payment_id);
      IF v_refunded > 0 THEN
        SELECT p.amount_centimes - coalesce(sum(a.amount_centimes), 0) INTO v_amount
          FROM public.payments p
          LEFT JOIN public.payment_allocations a ON a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL
         WHERE p.company_id = NEW.company_id AND p.id = NEW.payment_id
         GROUP BY p.amount_centimes;
        IF v_amount < v_refunded THEN
          RAISE EXCEPTION 'over_allocated';
        END IF;
      END IF;
      RETURN NULL;
    END IF;
    v_refunded := app._refunded_live(NEW.company_id, NEW.invoice_id, NULL);
    IF v_refunded = 0 OR EXISTS (SELECT 1 FROM public.payments p
                                  WHERE p.company_id = NEW.company_id AND p.id = NEW.payment_id AND p.status = 'bounced') THEN
      RETURN NULL;
    END IF;
    SELECT coalesce(sum(coalesce((a.fiscal_evidence ->> 'gross')::bigint, a.amount_centimes)), 0),
           coalesce(sum(a.amount_centimes) FILTER (WHERE p.status::text IN ('cleared', 'endorsed')), 0)   -- as app._refund_sources
      INTO v_gross, v_received
      FROM public.payment_allocations a
      JOIN public.payments p ON p.company_id = a.company_id AND p.id = a.payment_id
     WHERE a.company_id = NEW.company_id AND a.invoice_id = NEW.invoice_id AND a.released_at IS NULL;
    IF v_refunded > v_received OR EXISTS (
         SELECT 1 FROM public.invoices i
          WHERE i.company_id = NEW.company_id AND i.id = NEW.invoice_id
            AND i.ttc_centimes + v_refunded
                > v_gross + coalesce((SELECT sum(k.ttc_centimes) FROM public.invoices k
                                       WHERE k.company_id = i.company_id AND k.corrects_invoice_id = i.id AND k.kind = 'credit_note' AND k.status = 'posted'), 0)) THEN
      RAISE EXCEPTION 'refund_linked';
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER refund_guard AFTER INSERT ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.tg_refund_allocation_guard();
CREATE TRIGGER refund_guard_release AFTER UPDATE OF released_at ON public.payment_allocations
  FOR EACH ROW WHEN (OLD.released_at IS NULL AND NEW.released_at IS NOT NULL) EXECUTE FUNCTION app.tg_refund_allocation_guard();

-- payments: one that was (partly) paid back cannot be cancelled before the refund is.
CREATE FUNCTION app.tg_refund_payment_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app._refunded_live(NEW.company_id, NULL, NEW.id) > 0 THEN
      RAISE EXCEPTION 'refund_linked';
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER refund_guard AFTER UPDATE OF status ON public.payments
  FOR EACH ROW WHEN (NEW.direction = 'in' AND NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION app.tg_refund_payment_guard();

-- ---------------------------------------------------------------------------------------------
-- 5. Books
-- ---------------------------------------------------------------------------------------------

-- Builder (writes nothing). 'cancel' takes the accounts and the journal of the entry really posted, so a rule pointed elsewhere
-- in between cannot leave the money on two accounts; today's rules when the refund was before the books.
CREATE FUNCTION app._ledger_lines_customer_refund(p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r         public.customer_refunds;
    v_cust    uuid;
    v_from    uuid;
    v_journal text;
    v_day     date;
    v_lab     text;
    v_target  record;
    e         record;
    v_line    jsonb;
  BEGIN
    IF p_event NOT IN ('record', 'cancel') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO r FROM public.customer_refunds x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_event = 'cancel' AND r.cancelled_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_event = 'cancel' THEN
      SELECT j.code AS journal, d.account_id AS customers, k.account_id AS paid_from INTO e
        FROM public.ledger_entries x
        JOIN public.ledger_journals j ON j.company_id = x.company_id AND j.id = x.journal_id
        JOIN public.ledger_lines d ON d.company_id = x.company_id AND d.entry_id = x.id AND d.debit_centimes > 0
        JOIN public.ledger_lines k ON k.company_id = x.company_id AND k.entry_id = x.id AND k.credit_centimes > 0
       WHERE x.company_id = r.company_id AND x.source_type = 'customer_refund' AND x.source_id = r.id AND x.source_event = 'record';
      IF FOUND THEN
        v_cust := e.customers;
        v_from := e.paid_from;
        v_journal := e.journal;
      END IF;
    END IF;
    IF v_cust IS NULL THEN
      v_cust := (app._ledger_rule(r.company_id, 'customers')).account_id;
      IF r.method = 'cash' THEN
        v_from := (app._ledger_rule(r.company_id, 'cash', 'cash_register', r.cash_register_id)).account_id;
        v_journal := 'CS';
      ELSE
        SELECT * INTO v_target FROM app._ledger_bank_target(r.company_id, r.bank_account_id);
        v_from := v_target.account_id;
        v_journal := v_target.journal_code;
      END IF;
    END IF;
    v_day := CASE p_event WHEN 'record' THEN r.refunded_on ELSE r.cancelled_on END;
    v_lab := CASE p_event WHEN 'record' THEN 'Remboursement client ' ELSE 'Annulation remboursement client ' END
             || r.year::text || '/' || lpad(r.number::text, greatest(4, length(r.number::text)), '0');
    v_line := jsonb_build_object('account_id', v_from, CASE p_event WHEN 'record' THEN 'credit' ELSE 'debit' END, r.amount_centimes, 'label', v_lab);
    IF r.cash_register_id IS NOT NULL THEN
      v_line := v_line || jsonb_build_object('cash_register_id', r.cash_register_id);
    END IF;
    RETURN jsonb_build_object('journal', v_journal, 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'refuse', 'label', v_lab,
      'lines', jsonb_build_array(
        jsonb_build_object('account_id', v_cust, CASE p_event WHEN 'record' THEN 'debit' ELSE 'credit' END, r.amount_centimes,
                           'customer_id', r.customer_id, 'label', v_lab),
        v_line));
  END
  $$;

CREATE FUNCTION app._ledger_from_customer_refund(p_id uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT r.company_id INTO v_company FROM public.customer_refunds r WHERE r.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_customer_refund(p_id, p_event);
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'customer_refund', p_id, p_event, v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_customer_refunds_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      PERFORM app._ledger_from_customer_refund(NEW.id, CASE TG_OP WHEN 'INSERT' THEN 'record' ELSE 'cancel' END);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT ON public.customer_refunds
  FOR EACH ROW EXECUTE FUNCTION app.tg_customer_refunds_ledger_post();
CREATE TRIGGER ledger_post_cancel AFTER UPDATE OF cancelled_at ON public.customer_refunds
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL) EXECUTE FUNCTION app.tg_customer_refunds_ledger_post();
CREATE TRIGGER ledger_pause_guard BEFORE INSERT OR UPDATE OF cancelled_at ON public.customer_refunds
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_pause_past_guard();

-- ---------------------------------------------------------------------------------------------
-- 6. Bank matching: a refund paid by transfer is one more thing a bank statement line can be
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.bank_matches
  ADD COLUMN customer_refund_id uuid,
  ADD CONSTRAINT bank_matches_company_id_customer_refund_id_fkey
    FOREIGN KEY (company_id, customer_refund_id) REFERENCES public.customer_refunds (company_id, id),
  DROP CONSTRAINT bank_matches_check,
  ADD CONSTRAINT bank_matches_check CHECK (num_nonnulls(payment_id, expense_id, movement_id, customer_refund_id) = 1);
CREATE INDEX bank_matches_customer_refund ON public.bank_matches (company_id, customer_refund_id) WHERE undone_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- 7. The existing functions that must see a refund (exact text, counted: see 6 of the header)
-- ---------------------------------------------------------------------------------------------
-- The replacements of one function follow each other; it is created again once, with all of them.
SET LOCAL check_function_bodies = off;  -- see app._refund_sources
DO $patch$
DECLARE
  r    record;
  cur  text;
  body text;
  n    integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- Open amounts: what was given back is no longer paid. ------------------------------------
    ('app._document_open(text,uuid)', 1,
     $o$a.invoice_id = i.id AND a.released_at IS NULL), 0)$o$,
     $n$a.invoice_id = i.id AND a.released_at IS NULL), 0)
               + app._refunded_live(i.company_id, i.id, NULL)  -- 1601$n$),

    ('app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 1,
     $o$       GROUP BY al.doc
    )
$o$,
     $n$       GROUP BY al.doc
    ),
    -- 1601: given back on a credited invoice, so no longer paid on it.
    refunds AS (
      SELECT f.invoice_id AS doc, sum(f.amount_centimes) AS amt
        FROM co CROSS JOIN LATERAL app._refund_lines_on(co.id, p_as_of) f
       WHERE p_direction = 'in' AND f.invoice_id IS NOT NULL
       GROUP BY f.invoice_id
    )
$n$),
    ('app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 1,
     $o$coalesce(s.paid, 0)::bigint,$o$, $n$(coalesce(s.paid, 0) - coalesce(rf.amt, 0))::bigint,$n$),
    ('app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 1,
     $o$(d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0))::bigint$o$,
     $n$(d.ttc - coalesce(c.amt, 0) - coalesce(s.paid, 0) + coalesce(rf.amt, 0))::bigint$n$),
    ('app._document_open_rows_for(uuid,text,uuid,uuid[],date)', 1,
     $o$LEFT JOIN sums s ON s.doc = d.id$o$, $n$LEFT JOIN sums s ON s.doc = d.id
      LEFT JOIN refunds rf ON rf.doc = d.id$n$),

    -- Aging and customer balance: also what was given back on a payment returned since. -------
    ('app._aging(text,date)', 1,
     $o$    open_docs AS (
$o$,
     $n$    -- 1601: refunds live that day, on a credited invoice or on the unused part of a payment.
    refunds AS MATERIALIZED (
      SELECT f.* FROM co CROSS JOIN LATERAL app._refund_lines_on(co.id, p_as_of) f WHERE p_direction = 'in'
    ),
    open_docs AS (
$n$),
    ('app._aging(text,date)', 1,
     $o$- coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0) AS open$o$,
     $n$- coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)
                   + coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.invoice_id = d.id), 0) AS open$n$),
    ('app._aging(text,date)', 1,
     $o$p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0
        FROM pays p
$o$,
     $n$p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0)
                               - coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.payment_id = p.id), 0), 0
        FROM pays p
      UNION ALL
      -- 1601: given back on a payment the bank returned since: owed again, from the refund day.
      SELECT f.customer_id, f.amount_centimes,
             CASE WHEN p_as_of - f.refunded_on <= 0 THEN f.amount_centimes ELSE 0 END,
             CASE WHEN p_as_of - f.refunded_on BETWEEN 1 AND 30 THEN f.amount_centimes ELSE 0 END,
             CASE WHEN p_as_of - f.refunded_on BETWEEN 31 AND 60 THEN f.amount_centimes ELSE 0 END,
             CASE WHEN p_as_of - f.refunded_on BETWEEN 61 AND 90 THEN f.amount_centimes ELSE 0 END,
             CASE WHEN p_as_of - f.refunded_on > 90 THEN f.amount_centimes ELSE 0 END,
             0, 0, 0
        FROM refunds f WHERE f.payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pays p WHERE p.id = f.payment_id)
$n$),

    ('app._credit_rows(uuid[],uuid)', 1,
     $o$coalesce(sum(pay.amount_centimes - coalesce(al.amt, 0)) FILTER (WHERE pay.status NOT IN ('bounced', 'cancelled')), 0) AS unalloc,$o$,
     $n$coalesce(sum(pay.amount_centimes - coalesce(al.amt, 0)) FILTER (WHERE pay.status NOT IN ('bounced', 'cancelled')), 0)
               - coalesce(sum(rf.amt), 0) AS unalloc,  -- 1601: on a returned payment too, the money is owed again$n$),
    ('app._credit_rows(uuid[],uuid)', 1,
     $o$FROM pay LEFT JOIN al ON al.payment_id = pay.id
$o$,
     $n$FROM pay LEFT JOIN al ON al.payment_id = pay.id
        LEFT JOIN (SELECT f.payment_id, sum(f.amount_centimes) AS amt FROM co CROSS JOIN LATERAL app._refund_lines_on(co.id, co.d) f
                    WHERE f.payment_id IS NOT NULL GROUP BY f.payment_id) rf ON rf.payment_id = pay.id
$n$),

    ('app._collection_on_account(uuid,uuid[],date)', 1,
     $o$    over_credit AS (
$o$,
     $n$    -- 1601
    refunds AS MATERIALIZED (
      SELECT f.* FROM app._refund_lines_on(p_company, p_as_of) f WHERE p_customers IS NULL OR f.customer_id = ANY (p_customers)
    ),
    over_credit AS (
$n$),
    ('app._collection_on_account(uuid,uuid[],date)', 1,
     $o$- coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)),$o$,
     $n$- coalesce((SELECT sum(a.gross) FROM allocs a WHERE a.doc = d.id), 0)
                       + coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.invoice_id = d.id), 0)),$n$),
    ('app._collection_on_account(uuid,uuid[],date)', 1,
     $o$coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0)::bigint AS amt$o$,
     $n$coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0)
                        - coalesce((SELECT sum(f.amount_centimes) FROM refunds f WHERE f.payment_id = p.id), 0), 0)::bigint AS amt$n$),
    ('app._collection_on_account(uuid,uuid[],date)', 1,
     $o$      SELECT cid, amt FROM unalloc WHERE amt > 0
$o$,
     $n$      SELECT cid, amt FROM unalloc WHERE amt > 0
      UNION ALL
      SELECT f.customer_id, -f.amount_centimes FROM refunds f
       WHERE f.payment_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM pays p WHERE p.id = f.payment_id)
$n$),

    ('app._customer_statement_for(uuid,uuid,date,date)', 1,
     $o$       WHERE r.released_day <= p_to
$o$,
     $n$       WHERE r.released_day <= p_to
      UNION ALL
      -- 1601: money given back to the customer (a debit), and a refund that was cancelled.
      SELECT z.on_day, z.ord, z.kind, f.id, f.year::text || '/' || lpad(f.number::text, greatest(4, length(f.number::text)), '0'), f.method,
             NULL::text, NULL::app.payment_status, NULL::date, z.debit, z.credit, f.year, f.number, z.at, 0, NULL::uuid
        FROM public.customer_refunds f
        CROSS JOIN LATERAL (VALUES (f.refunded_on, 5, 'refund', f.amount_centimes, 0::bigint, f.created_at),
                                   (f.cancelled_on, 6, 'refund_cancelled', 0::bigint, f.amount_centimes, f.cancelled_at))
                     AS z (on_day, ord, kind, debit, credit, at)
       WHERE f.company_id = v_company AND f.customer_id = p_customer_id AND z.on_day <= p_to
$n$),

    -- PIN --------------------------------------------------------------------------------------
    ('app.pin_threshold(text)', 1,
     $o$      WHEN 'customer_credit' THEN$o$,
     $n$      WHEN 'customer_refund' THEN 500000            --  5 000 DH: customer_refunds.record / cancel (1601)
      WHEN 'customer_credit' THEN$n$),

    -- Books: activation, resume and carry-in replay refunds; the cash leg is the refund's own. -
    ('app._ledger_pending_events(uuid)', 1,
     $o$        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
$o$,
     $n$        -- 1601: a customer refund and its cancellation.
        SELECT 'customer_refund', cr.id, z.event, z.day, z.rank, z.at, 0
          FROM public.customer_refunds cr
          CROSS JOIN LATERAL (VALUES ('record', cr.refunded_on, 0, cr.created_at), ('cancel', cr.cancelled_on, 1, cr.cancelled_at))
                       AS z (event, day, rank, at)
         WHERE cr.company_id = p_company AND z.day IS NOT NULL
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
$n$),
    ('app._ledger_event_lines(text,uuid,text)', 1,
     $o$    ELSIF p_type = 'vat_withholding' THEN
$o$,
     $n$    ELSIF p_type = 'customer_refund' THEN  -- 1601
      RETURN app._ledger_lines_customer_refund(p_id, p_event);
    ELSIF p_type = 'vat_withholding' THEN
$n$),
    ('app._ledger_event_post(text,uuid,text)', 1,
     $o$    ELSIF p_type = 'vat_withholding' THEN
$o$,
     $n$    ELSIF p_type = 'customer_refund' THEN  -- 1601
      PERFORM app._ledger_from_customer_refund(p_id, p_event);
    ELSIF p_type = 'vat_withholding' THEN
$n$),
    ('app._ledger_carry_in(uuid,date)', 1,
     $o$'payment', 'vat_withholding', 'fiscal_allocation')$o$, $n$'payment', 'vat_withholding', 'fiscal_allocation', 'customer_refund')$n$),
    ('app._ledger_lines_cash_movement(uuid)', 1,
     $o$    IF m.kind IN ('expense', 'reversal') THEN
$o$,
     $n$    IF m.source_type = 'customer_refund' THEN  -- 1601
      RETURN jsonb_build_object('skip', 'covered_by_refund');
    END IF;
    IF m.kind IN ('expense', 'reversal') THEN
$n$),
    ('app.tg_ledger_pause_past_guard()', 1,
     $o$    ELSIF TG_TABLE_NAME = 'supplier_invoices' THEN
$o$,
     $n$    ELSIF TG_TABLE_NAME = 'customer_refunds' THEN  -- 1601
      v_date := CASE WHEN TG_OP = 'INSERT' THEN NEW.refunded_on ELSE NEW.cancelled_on END;
    ELSIF TG_TABLE_NAME = 'supplier_invoices' THEN
$n$),
    ('app._ledger_checks_sales(date)', 1,
     $o$      + v_manual
      INTO v_exp;$o$,
     $n$      -- 1601: given back to customers and not cancelled on p_as_of (the mirror entry is dated cancelled_on).
      + coalesce((SELECT sum(f.amount_centimes) FROM app._refund_lines_on(v_company, coalesce(p_as_of, 'infinity'::date)) f), 0)
      + v_manual
      INTO v_exp;$n$),
    ('app.ledger_checks_by_partner(text,date)', 1,
     $o$          SELECT l.customer_id, sum(l.debit_centimes - l.credit_centimes)::bigint
$o$,
     $n$          SELECT f.customer_id, sum(f.amount_centimes)::bigint  -- 1601
            FROM app._refund_lines_on(v_company, coalesce(p_as_of, 'infinity'::date)) f
           GROUP BY 1
          UNION ALL
          SELECT l.customer_id, sum(l.debit_centimes - l.credit_centimes)::bigint
$n$),

    -- VAT on collection: an advance given back is no longer held. A credited invoice is untouched.
    ('app._ledger_vat_sales(uuid,date)', 1,
     $o$    adv2 AS (
$o$,
     $n$    -- 1601: the part of an advance given back on p_as_of.
    rfd AS MATERIALIZED (
      SELECT f.payment_id AS id, sum(f.amount_centimes)::bigint AS s FROM app._refund_lines_on(p_company, p_as_of) f
       WHERE f.payment_id IS NOT NULL GROUP BY f.payment_id
    ),
    adv2 AS (
$n$),
    ('app._ledger_vat_sales(uuid,date)', 1,
     $o$a.amt - coalesce(g.s, 0) AS un,$o$, $n$a.amt - coalesce(g.s, 0) - coalesce(rfd.s, 0) AS un,$n$),
    ('app._ledger_vat_sales(uuid,date)', 1,
     $o$                LEFT JOIN aal g ON g.id = a.id
$o$,
     $n$                LEFT JOIN aal g ON g.id = a.id
                LEFT JOIN rfd ON rfd.id = a.id
$n$),
    ('app._ledger_post_advances_month(uuid,uuid,uuid)', 1,
     $o$    WITH q AS (
$o$,
     $n$    WITH rfd AS MATERIALIZED (  -- 1601: given back, so no longer an advance
      SELECT f.payment_id AS id, sum(f.amount_centimes) AS amt FROM app._refund_lines_on(p_company, v_per.end_date) f
       WHERE f.payment_id IS NOT NULL GROUP BY f.payment_id
    ), q AS (
$n$),
    ('app._ledger_post_advances_month(uuid,uuid,uuid)', 2,
     $o$sum(p.amount_centimes - coalesce(a.alloc, 0))$o$, $n$sum(p.amount_centimes - coalesce(a.alloc, 0) - coalesce(rfd.amt, 0))$n$),
    ('app._ledger_post_advances_month(uuid,uuid,uuid)', 1,
     $o$ > v_per.end_date)) a ON true
$o$,
     $n$ > v_per.end_date)) a ON true
        LEFT JOIN rfd ON rfd.id = p.id
$n$),

    -- Reports that add up payments themselves -------------------------------------------------
    ('app.money_bank_gaps(text,integer,text)', 1,
     $o$x.payment_id = p.id AND x.released_at IS NULL),0) END AS unallocated$o$,
     $n$x.payment_id = p.id AND x.released_at IS NULL),0) - app._refunded_live(c, NULL, p.id) END AS unallocated$n$),
    ('app.contract_dossier(uuid)', 1,
     $o$al.invoice_id = inv.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint AS paid$o$,
     $n$al.invoice_id = inv.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint
               - app._refunded_live(c, inv.id, NULL) AS paid$n$),
    ('app.contract_dossier(uuid)', 1,
     $o$al.invoice_id = i.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint AS paid$o$,
     $n$al.invoice_id = i.id AND al.released_at IS NULL AND p.status NOT IN ('bounced', 'cancelled')), 0)::bigint
                   - app._refunded_live(c, i.id, NULL) AS paid$n$),
    ('finance._run_alert_rules(uuid,date,timestamptz)', 1,
     $o$             ), 0))::bigint AS unalloc
        FROM public.payments p
        LEFT JOIN public.customers c$o$,
     $n$             ), 0) - app._refunded_live(p.company_id, NULL, p.id))::bigint AS unalloc
        FROM public.payments p
        LEFT JOIN public.customers c$n$),
    ('finance._run_alert_rules(uuid,date,timestamptz)', 1,
     $o$             ), 0)) > 0
       ORDER BY unalloc DESC, p.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A5_customer'$o$,
     $n$             ), 0) - app._refunded_live(p.company_id, NULL, p.id)) > 0
       ORDER BY unalloc DESC, p.id
    LOOP
      v_res := finance._record_alert(
        p_company, p_day, 'A5_customer'$n$),

    -- The weekly finance letter: what was given back to customers that week is money out, beside suppliers and expenses.
    ('finance._compute_letter_sections(uuid,date,date,public.finance_agent_settings)', 1,
     $o$v_out_sup_cash + v_out_sup_bank + v_out_exp_cash + v_out_exp_bank,$o$,
     $n$v_out_sup_cash + v_out_sup_bank + v_out_exp_cash + v_out_exp_bank
          + (SELECT coalesce(sum(f.amount_centimes), 0)::bigint FROM app._refund_lines_on(p_company, p_week_end) f WHERE f.refunded_on >= p_week_start),  -- 1601$n$),

    -- Bank matching ---------------------------------------------------------------------------
    ('app.bank_proposals(uuid)', 1,
     $o$    SELECT 'issued_instrument', i.id, i.amount_centimes::numeric,
$o$,
     $n$    -- 1601: a customer refund paid by transfer.
    SELECT 'customer_refund', cr.id, cr.amount_centimes - coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id = c AND m.customer_refund_id = cr.id AND m.undone_at IS NULL), 0),
      cr.refunded_on, NULL, cu.name, false
      FROM public.customer_refunds cr JOIN public.customers cu ON (cu.company_id, cu.id) = (c, cr.customer_id)
      WHERE cr.company_id = c AND cr.method = 'transfer' AND cr.cancelled_at IS NULL
        AND (cr.bank_account_id IS NULL OR cr.bank_account_id = v_bank) AND l.amount_centimes < 0
    UNION ALL
    SELECT 'issued_instrument', i.id, i.amount_centimes::numeric,
$n$),
    ('app.bank_line_choices(uuid)', 1,
     $o$m.seq::text, lf.number, ii.payee_name)$o$,
     $n$m.seq::text, lf.number, ii.payee_name, cr.year::text || '/' || lpad(cr.number::text, greatest(4, length(cr.number::text)), '0'))$n$),
    ('app.bank_line_choices(uuid)', 1,
     $o$    LEFT JOIN public.instrument_leaves lf ON lf.company_id = c AND lf.id = ii.leaf_id
$o$,
     $n$    LEFT JOIN public.instrument_leaves lf ON lf.company_id = c AND lf.id = ii.leaf_id
    LEFT JOIN public.customer_refunds cr ON cr.company_id = c AND x.target_kind = 'customer_refund' AND cr.id = x.target_id  -- 1601
$n$),
    ('app.bank_line_matches(uuid)', 1,
     $o$                    WHEN m.expense_id IS NOT NULL THEN 'expense'
$o$,
     $n$                    WHEN m.expense_id IS NOT NULL THEN 'expense'
                    WHEN m.customer_refund_id IS NOT NULL THEN 'customer_refund'  -- 1601
$n$),
    ('app.bank_line_matches(uuid)', 1,
     $o$coalesce(m.payment_id, m.expense_id, m.movement_id)$o$, $n$coalesce(m.payment_id, m.expense_id, m.movement_id, m.customer_refund_id)$n$),
    ('app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$  WHEN 'expense' THEN
$o$,
     $n$  WHEN 'customer_refund' THEN  -- 1601: locked, so it cannot be cancelled while it is matched
    SELECT x.amount_centimes,false,x.bank_account_id INTO face,incoming,v_doc_bank FROM public.customer_refunds x
      WHERE x.company_id=c AND x.id=p_id AND x.method='transfer' AND x.cancelled_at IS NULL FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF v_doc_bank IS NOT NULL AND v_doc_bank IS DISTINCT FROM v_stmt_bank THEN RAISE EXCEPTION 'invalid_input'; END IF;
  WHEN 'expense' THEN
$n$),
    ('app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$OR (p_kind='cash_movement' AND m.movement_id=p_id));$o$,
     $n$OR (p_kind='cash_movement' AND m.movement_id=p_id) OR (p_kind='customer_refund' AND m.customer_refund_id=p_id));$n$),
    ('app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$(company_id,line_id,payment_id,expense_id,movement_id,deposit_id,$o$,
     $n$(company_id,line_id,payment_id,expense_id,movement_id,customer_refund_id,deposit_id,$n$),
    ('app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)', 1,
     $o$CASE WHEN p_kind='cash_movement' THEN p_id END,p_deposit,$o$,
     $n$CASE WHEN p_kind='cash_movement' THEN p_id END,CASE WHEN p_kind='customer_refund' THEN p_id END,p_deposit,$n$)
  ) AS x (fn, times, old, new) LOOP
    IF r.fn IS DISTINCT FROM cur THEN
      IF cur IS NOT NULL THEN
        EXECUTE body;
      END IF;
      cur := r.fn;
      body := pg_get_functiondef(cur::regprocedure);
    END IF;
    n := (length(body) - length(replace(body, r.old, ''))) / length(r.old);
    IF n <> r.times THEN
      RAISE EXCEPTION '1601: the text to replace in % is there % times, not %: %', r.fn, n, r.times, r.old;
    END IF;
    body := replace(body, r.old, r.new);
  END LOOP;
  EXECUTE body;
END
$patch$;
SET LOCAL check_function_bodies = on;

-- ---------------------------------------------------------------------------------------------
-- 8. Reads (payments.view)
-- ---------------------------------------------------------------------------------------------

-- What the refund screen shows before anything is written: the credit, how much of it can be paid back today, since when,
-- the customer's other unpaid invoices, and the places the money can leave from (a box balance only with cash.view).
CREATE FUNCTION app.customer_refund_options(p_customer_id uuid, p_credit_note_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c         uuid;
    v_invoice uuid;
    v_today   date := app.today();
    v_cash    boolean;
  BEGIN
    PERFORM app.require_permission('payments.view');
    c := app.current_company_id();
    v_invoice := app._refund_invoice(c, p_customer_id, p_credit_note_id);
    v_cash := app.has_permission('cash.view');
    RETURN (
      SELECT jsonb_build_object(
        'customerId', p_customer_id,
        'customerName', (SELECT cu.name FROM public.customers cu WHERE cu.company_id = c AND cu.id = p_customer_id),
        'creditCentimes', t.credit,
        'refundableCentimes', greatest(t.refundable - t.owed, 0),
        'waitingCentimes', t.credit - t.refundable,
        'owedCentimes', t.owed,
        'since', t.since,
        'openCentimes', (SELECT coalesce(sum(o.open_centimes), 0)::bigint
                           FROM app._document_open_rows_for(c, 'in', p_customer_id, NULL, v_today) o WHERE o.open_centimes > 0),
        'cashRegisters', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'name', r.name, 'balanceCentimes',
                                   CASE WHEN v_cash THEN (SELECT coalesce(sum(m.amount_centimes), 0)::bigint FROM public.cash_movements m
                                                           WHERE m.company_id = c AND m.register_id = r.id) END) ORDER BY lower(r.name), r.id), '[]'::jsonb)
                            FROM public.cash_registers r WHERE r.company_id = c AND r.active),
        'bankAccounts', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'label', b.label) ORDER BY lower(b.label), b.id), '[]'::jsonb)
                           FROM public.bank_accounts b WHERE b.company_id = c AND b.active))
        FROM (SELECT coalesce(sum(x.credit_centimes), 0)::bigint AS credit, coalesce(sum(x.refundable_centimes), 0)::bigint AS refundable,
                     max(x.since) FILTER (WHERE x.refundable_centimes > 0) AS since, app._refund_owed(c, p_customer_id) AS owed
                FROM app._refund_sources(c, p_customer_id, v_invoice, v_today) x) t);
  END
  $$;

-- The refunds, newest first: of a customer, of a credit note (every refund of the invoice it corrects), or of a period.
CREATE FUNCTION app.customer_refunds_rows(p_customer_id uuid, p_credit_note_id uuid, p_from date, p_to date, p_limit integer, p_offset integer)
  RETURNS TABLE (id uuid, number text, customer_id uuid, customer_name text, credit_note_id uuid, credit_note_number text, method text,
                 amount_centimes bigint, refunded_on date, cash_register_name text, bank_account_label text, note text,
                 cancelled_on date, cancel_reason text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('payments.view');
    c := app.current_company_id();
    RETURN QUERY
      SELECT r.id, r.year::text || '/' || lpad(r.number::text, greatest(4, length(r.number::text)), '0'), r.customer_id, cu.name,
             r.credit_note_id, k.display_number, r.method::text, r.amount_centimes, r.refunded_on, g.name, b.label, r.note, r.cancelled_on, r.cancel_reason
        FROM public.customer_refunds r
        JOIN public.customers cu ON cu.company_id = c AND cu.id = r.customer_id
        LEFT JOIN public.invoices k ON k.company_id = c AND k.id = r.credit_note_id
        LEFT JOIN public.cash_registers g ON g.company_id = c AND g.id = r.cash_register_id
        LEFT JOIN public.bank_accounts b ON b.company_id = c AND b.id = r.bank_account_id
       WHERE r.company_id = c
         AND (p_customer_id IS NULL OR r.customer_id = p_customer_id)
         -- of a period: the refunds made in it, and those cancelled in it (the money came back that day)
         AND (r.refunded_on BETWEEN coalesce(p_from, '-infinity'::date) AND coalesce(p_to, 'infinity'::date)
              OR r.cancelled_on BETWEEN coalesce(p_from, '-infinity'::date) AND coalesce(p_to, 'infinity'::date))
         AND (p_credit_note_id IS NULL OR r.credit_note_id = p_credit_note_id
              OR EXISTS (SELECT 1 FROM public.customer_refund_lines l
                          JOIN public.invoices n ON n.company_id = c AND n.id = p_credit_note_id AND n.corrects_invoice_id = l.invoice_id
                         WHERE l.company_id = c AND l.refund_id = r.id))
       ORDER BY r.refunded_on DESC, r.year DESC, r.number DESC
       LIMIT p_limit OFFSET p_offset;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------
DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._refund_lines_on(uuid,date)', 'app._refunded_live(uuid,uuid,uuid)', 'app._refund_sources(uuid,uuid,uuid,date)',
    'app._refund_owed(uuid,uuid)', 'app._refund_invoice(uuid,uuid,uuid)',
    'app.tg_refund_allocation_guard()', 'app.tg_refund_payment_guard()',
    'app._ledger_lines_customer_refund(uuid,text)', 'app._ledger_from_customer_refund(uuid,text)', 'app.tg_customer_refunds_ledger_post()',
    'app.record_customer_refund_once(uuid,uuid,uuid,app.payment_method,bigint,date,uuid,uuid,text)',
    'app.cancel_customer_refund_once(uuid,uuid,date,text)',
    'app.customer_refund_options(uuid,uuid)', 'app.customer_refunds_rows(uuid,uuid,date,date,integer,integer)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END
$grants$;
GRANT EXECUTE ON FUNCTION app.record_customer_refund_once(uuid, uuid, uuid, app.payment_method, bigint, date, uuid, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_customer_refund_once(uuid, uuid, date, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_refund_options(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_refunds_rows(uuid, uuid, date, date, integer, integer) TO app_user;
