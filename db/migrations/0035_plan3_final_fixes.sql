-- 0035: Plan 3 final review fixes (Sonnet Block 4 review + Fable final review) [lead decisions
-- 2026-11-17]. One file, seven fixes:
--
-- 1. ADVANCE PAYMENTS. Allocating a payment to a document dated after the payment stays allowed (an
--    advance is normal). In the aging an allocation counts only from max(payment date, document
--    date); before that the amount shows as the payment's unallocated advance.
-- 2. AGING AT A PAST DATE uses what was true THAT day:
--    * payment_status_history (append-only, immutable_row for every role): one row per status a
--      payment took and the day it took it. Written by a trigger on payments (recording -> the first
--      status on paid_on; every status change by app.set_payment_status -> status, status_changed_on).
--      Existing payments are back-filled (first status, plus the current one when it differs; an
--      intermediate 'deposited' of an older payment is not known). SELECT: payments.view ('in') /
--      supplier_payments.view ('out').
--    * payment_allocations.released_on: the day a bounce / cancel released the allocation (= the
--      status date). An allocation released by hand (app.release_allocation: "allocated by mistake")
--      keeps released_on NULL and counts at NO date. Existing released rows of bounced / cancelled
--      payments are back-filled with the payment's status_changed_on.
--    An allocation counts at p_as_of when: its payment's status that day is not bounced / cancelled,
--    it was not released by then (released_at NULL, or released_on > p_as_of), and its payment and
--    document are both dated on or before p_as_of.
--    Not changed: app.instruments_due and app.vat_settled_summary still read today's statuses.
-- 3. app.cancel_expense(expense_id, reason) (expenses.confirm): a confirmed expense -> 'cancelled'
--    (new value of app.proposal_doc_status), cancelled_by / cancelled_at / cancel_reason set, its
--    number kept (gap-free series). Cash expense -> a 'reversal' row (+total, source 'expense',
--    dated today) in the cash ledger through app._post_cash (register lock; insufficient_cash is
--    checked there, but a reversal of an expense puts cash BACK, so it cannot fire). Expenses post no
--    stock. Project costs: project_actuals and both TVA summaries count confirmed expenses only, so
--    the expense drops out of them. Errors: forbidden_role, not_found, invalid_event (reason NULL /
--    blank), already_decided (already cancelled), invalid_transition (proposed / needs_check /
--    rejected), project_closed (its project closed or cancelled), invalid_event (register inactive).
--    Guard trigger: confirmed -> cancelled only with the three cancel columns; nothing changes after.
-- 4. A cleared cheque / LCN may later bounce (the bank reverses it): cleared -> bounced, date not
--    before the clearing day. Allocations are released (released_on = bounce day): the document is
--    owed again.
-- 5. A credit note on a paid document never gives negative debt: per document, open = TTC - credit
--    notes - allocations; a positive open goes to the buckets, a negative one to a separate figure:
--    receivables_aging.customer_credit_centimes (we owe the customer) and
--    payables_aging.supplier_credit_centimes (the supplier owes us). Both functions are re-created
--    (new column at the end).
-- 6. PILOT SAFETY SWITCH. companies.invoicing_live boolean NOT NULL DEFAULT false. app.post_invoice
--    and app.post_credit_note raise not_live while it is false (right after the draft check), and a
--    trigger on invoices refuses any draft -> posted of an invoice / credit note while it is false
--    (backstop). app.set_invoicing_live(p_live): owner only (forbidden_role); NULL -> invalid_event;
--    switching ON needs every required row of invoice_mention_rules verified = true
--    (mentions_unverified). Switching off is always allowed. Members read the flag (column grant).
--    TEST FIXTURES set it directly as the admin (db/README.md).
-- 7. PRINTED NUMBER. invoices.display_number, built at posting from companies.invoice_number_format
--    (default '{kind_prefix}-{year}-{number:0000}'; kind_prefix FA for an invoice, AV for a credit
--    note) [Verify: format and prefixes with Ali / the accountant]. Tokens: {kind_prefix}, {year},
--    {number} or {number:0…0} (left-padded with zeros to that width; a wider number is printed
--    whole). app.set_invoice_number_format (owner only): all three tokens required, no other '{' /
--    '}', at most 64 characters (invalid_event). Frozen: posted rows are immutable (0029 trigger);
--    CHECK display_number set <=> posted invoice / credit note; unique per company. A format change
--    applies to later postings only. Existing posted rows are back-filled with the default format.
--
-- New error codes: not_live, mentions_unverified.
-- Lock order unchanged (payment row -> documents -> counter -> cash register; expense row -> project
-- (share) -> cash register).

-- ---------------------------------------------------------------------------------------------
-- 0. Enum value (used only inside function bodies and triggers, never in this transaction)
-- ---------------------------------------------------------------------------------------------

ALTER TYPE app.proposal_doc_status ADD VALUE IF NOT EXISTS 'cancelled';

-- ---------------------------------------------------------------------------------------------
-- 1. Companies: invoicing_live, invoice_number_format (fixes 6, 7)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies
  ADD COLUMN invoicing_live boolean NOT NULL DEFAULT false,
  ADD COLUMN invoice_number_format text NOT NULL DEFAULT '{kind_prefix}-{year}-{number:0000}';
GRANT SELECT (invoicing_live, invoice_number_format) ON public.companies TO app_user;

-- Is the format usable? All three tokens, nothing else in braces, 1..64 characters.
CREATE FUNCTION app._number_format_ok(p_format text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_format IS NOT NULL AND btrim(p_format) <> '' AND length(p_format) <= 64
           AND strpos(p_format, '{kind_prefix}') > 0 AND strpos(p_format, '{year}') > 0
           AND p_format ~ '\{number(:0+)?\}'
           AND regexp_replace(p_format, '\{kind_prefix\}|\{year\}|\{number(:0+)?\}', '', 'g') !~ '[{}]'
  $$;

-- The printed number. Pure: the format, the kind, the year and the number.
CREATE FUNCTION app._display_number(p_format text, p_kind app.receivable_kind, p_year integer, p_number integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := p_format;
    v_num text := p_number::text;
    v_pad text;
  BEGIN
    v := replace(v, '{kind_prefix}', CASE p_kind WHEN 'credit_note' THEN 'AV' ELSE 'FA' END);
    v := replace(v, '{year}', p_year::text);
    LOOP
      v_pad := substring(v from '\{number:(0+)\}');
      EXIT WHEN v_pad IS NULL;
      v := regexp_replace(v, '\{number:0+\}', lpad(v_num, greatest(length(v_pad), length(v_num)), '0'));
    END LOOP;
    RETURN replace(v, '{number}', v_num);
  END
  $$;

-- The current company's printed number for a posting.
CREATE FUNCTION app._company_display_number(p_kind app.receivable_kind, p_year integer, p_number integer) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app._display_number(c.invoice_number_format, p_kind, p_year, p_number)
      FROM public.companies c WHERE c.id = app.current_company_id()
  $$;

-- not_live while the current company's invoicing is off.
CREATE FUNCTION app._require_invoicing_live() RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT coalesce((SELECT c.invoicing_live FROM public.companies c WHERE c.id = app.current_company_id()), false) THEN
      RAISE EXCEPTION 'not_live';
    END IF;
  END
  $$;

-- Owner only. See the header (6).
CREATE FUNCTION app.set_invoicing_live(p_live boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_live IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_live AND EXISTS (SELECT 1 FROM public.invoice_mention_rules r WHERE r.required AND NOT r.verified) THEN
      RAISE EXCEPTION 'mentions_unverified';
    END IF;
    UPDATE public.companies SET invoicing_live = p_live WHERE id = app.current_company_id();
  END
  $$;

-- Owner only. See the header (7).
CREATE FUNCTION app.set_invoice_number_format(p_format text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT coalesce(app._number_format_ok(p_format), false) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET invoice_number_format = p_format WHERE id = app.current_company_id();
  END
  $$;

ALTER TABLE public.companies ADD CONSTRAINT companies_invoice_number_format_ok CHECK (app._number_format_ok(invoice_number_format));

-- ---------------------------------------------------------------------------------------------
-- 2. Invoices: display_number, live gate (fixes 6, 7)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.invoices ADD COLUMN display_number text;

-- Back-fill posted invoices / credit notes (none before the pilot; the 0029 immutability trigger is
-- set aside for this one statement).
ALTER TABLE public.invoices DISABLE TRIGGER invoices_immutable;
UPDATE public.invoices i
   SET display_number = app._display_number(c.invoice_number_format, i.kind, i.year, i.number)
  FROM public.companies c
 WHERE c.id = i.company_id AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note');
ALTER TABLE public.invoices ENABLE TRIGGER invoices_immutable;

ALTER TABLE public.invoices ADD CONSTRAINT invoices_display_number_posted
  CHECK ((display_number IS NOT NULL) = (status = 'posted' AND kind IN ('invoice', 'credit_note')));
CREATE UNIQUE INDEX invoices_display_number_uq ON public.invoices (company_id, display_number) WHERE display_number IS NOT NULL;

-- Backstop: no invoice / credit note becomes posted while the company is not live.
CREATE FUNCTION app.tg_invoice_live_gate() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status = 'draft' AND NEW.status = 'posted' AND NEW.kind IN ('invoice', 'credit_note')
       AND NOT (SELECT c.invoicing_live FROM public.companies c WHERE c.id = NEW.company_id) THEN
      RAISE EXCEPTION 'not_live';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER invoices_live_gate BEFORE UPDATE ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoice_live_gate();

-- sales.post. Body of 0029 + not_live after the draft check + display_number.
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_n integer;
    v_date date;
    v_due date;
    v_seller jsonb;
    v_buyer jsonb;
    v_rev integer;
    v_location uuid;
    v_spot jsonb := '[]'::jsonb;
    v_spot_ids uuid[] := '{}';
    v_dn uuid;
    v_year integer;
    v_number integer;
    v_delivery date;
    k integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();

    -- Lines and arithmetic.
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
      SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat);
      IF (a.ht, a.vat, a.ttc) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    END LOOP;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (i.ht_centimes::numeric, i.vat_centimes::numeric, i.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.invoice_lines x
                WHERE x.company_id = v_company AND x.invoice_id = i.id AND NOT app._rate_active(x.vat_rate_bp)) THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;

    -- Date, project, mentions, Checker.
    v_date := coalesce(i.invoice_date, app.today());
    IF v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_due := app._resolved_due(i.due_date, v_date, i.customer_id);
    IF v_due IS NOT NULL AND v_due < v_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._require_open_project(i.project_id);
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(i.customer_id);
    IF cardinality(app._missing_mentions('invoice', v_seller, v_buyer, jsonb_build_object('due_date', v_due))) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(i.customer_id);
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        RAISE EXCEPTION 'check_required';
      END IF;
    END IF;

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location.
    IF EXISTS (
         SELECT 1 FROM public.invoice_lines x
           JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
           JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
          WHERE x.company_id = v_company AND x.invoice_id = i.id
            AND (d.status <> 'posted' OR app._dn_line_invoiced(dl.id, i.id))) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = i.id AND x.item_id IS NOT NULL AND x.delivery_note_line_id IS NULL
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      IF p_deliver_location_id IS NULL THEN
        RAISE EXCEPTION 'delivery_required';
      END IF;
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_deliver_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Date guard, then the number (year of the invoice date).
    PERFORM app._date_guard('sales_invoice', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_invoice', v_year);

    -- Goods delivered with the invoice: a delivery note, posted now (stock locks come last).
    IF cardinality(v_spot_ids) > 0 THEN
      v_dn := app._create_delivery_note(i.customer_id, v_spot, i.sales_order_id, i.project_id, v_location);
      PERFORM app._post_delivery_note(v_dn);
      FOR k IN 1 .. cardinality(v_spot_ids) LOOP
        UPDATE public.invoice_lines x
           SET delivery_note_line_id = (SELECT dl.id FROM public.delivery_note_lines dl
                                         WHERE dl.delivery_note_id = v_dn AND dl.position = k)
         WHERE x.id = v_spot_ids[k];
      END LOOP;
    END IF;
    SELECT max(d.delivery_date) INTO v_delivery
      FROM public.invoice_lines x
      JOIN public.delivery_note_lines dl ON dl.id = x.delivery_note_line_id
      JOIN public.delivery_notes d ON d.id = dl.delivery_note_id
     WHERE x.company_id = v_company AND x.invoice_id = i.id;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('invoice', v_year, v_number), invoice_date = v_date, due_date = v_due,
           delivery_date = coalesce(v_delivery, delivery_date), seller_legal = v_seller, buyer_legal = v_buyer,
           posted_by = app.current_user_id(), posted_at = now()
     WHERE id = i.id;
    RETURN v_number;
  END
  $$;

-- sales.post. Body of 0029 + not_live after the draft check + display_number.
CREATE OR REPLACE FUNCTION app.post_credit_note(p_credit_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    inv public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    cr record;
    v_n integer;
    v_date date;
    v_seller jsonb;
    v_buyer jsonb;
    v_stock uuid;
    v_damaged uuid;
    v_loc uuid;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cn.kind <> 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF cn.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._require_invoicing_live();
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF EXISTS (
         SELECT 1 FROM (SELECT sum(x.ht_centimes) AS ht, sum(x.vat_centimes) AS vat, sum(x.ttc_centimes) AS ttc
                          FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id) s
          WHERE (s.ht, s.vat, s.ttc) IS DISTINCT FROM (cn.ht_centimes::numeric, cn.vat_centimes::numeric, cn.ttc_centimes::numeric)) THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;

    -- The corrected invoice, locked: credit notes on one invoice post one at a time.
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = cn.corrects_invoice_id FOR UPDATE;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
      IF cr.qty + l.qty > il.qty OR cr.ht + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
         OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END LOOP;

    v_date := coalesce(cn.invoice_date, app.today());
    IF v_date > app.today() OR v_date < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    v_seller := app._seller_legal();
    v_buyer := app._buyer_legal(cn.customer_id);
    IF cardinality(app._missing_mentions('credit_note', v_seller, v_buyer, '{}'::jsonb)) > 0 THEN
      RAISE EXCEPTION 'missing_mentions';
    END IF;
    PERFORM app._require_legal_approved(cn.customer_id);

    IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL) THEN
      SELECT x.id INTO v_stock FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    AND ((x.return_to = 'stock' AND v_stock IS NULL) OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN v_stock ELSE v_damaged END;
      PERFORM app._post_stock_movement(
        l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
        CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('credit_note', v_year, v_number), invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Payment status history and release day (fixes 2, 4)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.payment_status_history (
  seq        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  payment_id uuid NOT NULL,
  direction  text NOT NULL CHECK (direction IN ('in', 'out')),
  status     app.payment_status NOT NULL,
  on_day     date NOT NULL,
  changed_by uuid,
  changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, changed_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX payment_status_history_idx ON public.payment_status_history (company_id, payment_id, on_day, seq);
ALTER TABLE public.payment_status_history OWNER TO app_owner;
CREATE TRIGGER payment_status_history_immutable BEFORE UPDATE OR DELETE ON public.payment_status_history
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER payment_status_history_no_truncate BEFORE TRUNCATE ON public.payment_status_history
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
ALTER TABLE public.payment_status_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_status_history_select ON public.payment_status_history FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND ((direction = 'in' AND (SELECT app.has_permission('payments.view')))
              OR (direction = 'out' AND (SELECT app.has_permission('supplier_payments.view')))));
GRANT SELECT ON public.payment_status_history TO app_user;

-- Back-fill: the first status on paid_on, then today's when it differs.
INSERT INTO public.payment_status_history (company_id, payment_id, direction, status, on_day, changed_by, changed_at)
SELECT p.company_id, p.id, p.direction,
       CASE WHEN p.method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END::app.payment_status,
       p.paid_on, p.created_by, p.created_at
  FROM public.payments p
 ORDER BY p.created_at, p.id;
INSERT INTO public.payment_status_history (company_id, payment_id, direction, status, on_day, changed_by)
SELECT p.company_id, p.id, p.direction, p.status, p.status_changed_on, NULL
  FROM public.payments p
 WHERE p.status <> CASE WHEN p.method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END::app.payment_status
 ORDER BY p.created_at, p.id;

-- Every new payment and every status change writes its row.
CREATE FUNCTION app.tg_payment_status_history() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      INSERT INTO public.payment_status_history (company_id, payment_id, direction, status, on_day, changed_by)
      VALUES (NEW.company_id, NEW.id, NEW.direction, NEW.status, NEW.status_changed_on, app.current_user_id());
    ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
      INSERT INTO public.payment_status_history (company_id, payment_id, direction, status, on_day, changed_by)
      VALUES (NEW.company_id, NEW.id, NEW.direction, NEW.status, NEW.status_changed_on, app.current_user_id());
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER payments_status_history AFTER INSERT OR UPDATE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_payment_status_history();

-- Release day of an allocation released by a bounce / cancel.
ALTER TABLE public.payment_allocations ADD COLUMN released_on date;
ALTER TABLE public.payment_allocations ADD CONSTRAINT payment_allocations_released_on
  CHECK (released_on IS NULL OR released_at IS NOT NULL);

-- Back-fill (set the append-only guards aside for this one statement).
ALTER TABLE public.payment_allocations DISABLE TRIGGER payment_allocations_immutable;
ALTER TABLE public.payment_allocations DISABLE TRIGGER payment_allocations_release_once;
UPDATE public.payment_allocations a
   SET released_on = p.status_changed_on
  FROM public.payments p
 WHERE p.id = a.payment_id AND a.released_at IS NOT NULL AND p.status IN ('bounced', 'cancelled');
ALTER TABLE public.payment_allocations ENABLE TRIGGER payment_allocations_immutable;
ALTER TABLE public.payment_allocations ENABLE TRIGGER payment_allocations_release_once;

-- released_on joins the columns the one release may set.
DROP TRIGGER payment_allocations_immutable ON public.payment_allocations;
CREATE TRIGGER payment_allocations_immutable BEFORE UPDATE OR DELETE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('released_at', 'released_by', 'released_on');

-- Permission of the payment's direction. 0033 + cleared -> bounced for cheque / LCN (fix 4); the
-- release day is stored (fix 2).
CREATE OR REPLACE FUNCTION app.set_payment_status(p_payment_id uuid, p_status app.payment_status, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_ok boolean;
  BEGIN
    p := app._payment_for(p_payment_id);
    IF p_status IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_ok := CASE
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'recorded' THEN p_status IN ('deposited', 'cleared', 'bounced', 'cancelled')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'deposited' THEN p_status IN ('cleared', 'bounced')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'cleared' THEN p_status = 'bounced'
      WHEN p.method IN ('cash', 'transfer') AND p.status = 'cleared' THEN p_status = 'cancelled'
      ELSE false
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < p.status_changed_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.payments SET status = p_status, status_changed_on = p_on WHERE id = p.id;
    IF p_status IN ('bounced', 'cancelled') THEN
      UPDATE public.payment_allocations
         SET released_at = now(), released_by = app.current_user_id(), released_on = p_on
       WHERE company_id = p.company_id AND payment_id = p.id AND released_at IS NULL;
    END IF;
    IF p_status = 'cancelled' AND p.method = 'cash' THEN
      PERFORM app._post_cash(p.cash_register_id, 'reversal',
                             CASE p.direction WHEN 'in' THEN -p.amount_centimes ELSE p.amount_centimes END,
                             p_on, 'payment', p.id);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Aging (fixes 1, 2, 5)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.receivables_aging(date);
DROP FUNCTION app.payables_aging(date);
DROP FUNCTION app._aging(text, date);

-- Both directions; the permission is checked by the wrappers. See the header (1, 2, 5).
CREATE FUNCTION app._aging(p_direction text, p_as_of date)
  RETURNS TABLE (partner_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint, credit_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    -- Payments dated on or before p_as_of, with their status THAT day (fix 2).
    pays AS (
      SELECT p.id, p.amount_centimes, coalesce(p.customer_id, p.supplier_id) AS partner, h.status
        FROM public.payments p
        CROSS JOIN co
        CROSS JOIN LATERAL (
          SELECT x.status FROM public.payment_status_history x
           WHERE x.company_id = p.company_id AND x.payment_id = p.id AND x.on_day <= p_as_of
           ORDER BY x.on_day DESC, x.seq DESC LIMIT 1) h
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND h.status NOT IN ('bounced', 'cancelled')
    ),
    -- Allocations live that day, on a document already dated (fix 1: from max(payment, document date)).
    allocs AS (
      SELECT d.id AS doc, a.payment_id, a.amount_centimes, p.status, p.partner
        FROM public.payment_allocations a
        JOIN pays p ON p.id = a.payment_id
        JOIN docs d ON d.id = coalesce(a.invoice_id, a.supplier_invoice_id)
       WHERE a.released_at IS NULL OR a.released_on > p_as_of
    ),
    open_docs AS (
      SELECT d.partner, d.due,
             d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                   - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.doc = d.id), 0) AS open
        FROM docs d
    ),
    lines AS (
      SELECT o.partner, greatest(o.open, 0) AS total,
             CASE WHEN p_as_of - o.due <= 0 THEN greatest(o.open, 0) ELSE 0 END AS nd,
             CASE WHEN p_as_of - o.due BETWEEN 1 AND 30 THEN greatest(o.open, 0) ELSE 0 END AS b1,
             CASE WHEN p_as_of - o.due BETWEEN 31 AND 60 THEN greatest(o.open, 0) ELSE 0 END AS b2,
             CASE WHEN p_as_of - o.due BETWEEN 61 AND 90 THEN greatest(o.open, 0) ELSE 0 END AS b3,
             CASE WHEN p_as_of - o.due > 90 THEN greatest(o.open, 0) ELSE 0 END AS b4,
             0::bigint AS pending, 0::bigint AS unalloc, greatest(-o.open, 0) AS credit
        FROM open_docs o
      UNION ALL
      SELECT a.partner, 0, 0, 0, 0, 0, 0, a.amount_centimes, 0, 0
        FROM allocs a WHERE a.status IN ('recorded', 'deposited')
      UNION ALL
      SELECT p.partner, 0, 0, 0, 0, 0, 0, 0,
             p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.payment_id = p.id), 0), 0
        FROM pays p
      UNION ALL
      SELECT s.supplier_id, 0, 0, 0, 0, 0, 0, 0, s.total_centimes, 0
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NULL AND s.invoice_date <= p_as_of
    )
    SELECT l.partner, sum(l.total)::bigint, sum(l.nd)::bigint, sum(l.b1)::bigint, sum(l.b2)::bigint, sum(l.b3)::bigint,
           sum(l.b4)::bigint, sum(l.pending)::bigint, sum(l.unalloc)::bigint, sum(l.credit)::bigint
      FROM lines l
     GROUP BY l.partner
    HAVING sum(l.total) <> 0 OR sum(l.pending) <> 0 OR sum(l.unalloc) <> 0 OR sum(l.credit) <> 0
     ORDER BY l.partner
  $$;

-- payments.view. Who owes us, by age, at p_as_of (NULL -> invalid_date). customer_credit_centimes =
-- what we owe customers (credit notes on paid invoices).
CREATE FUNCTION app.receivables_aging(p_as_of date)
  RETURNS TABLE (customer_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint, customer_credit_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN QUERY SELECT * FROM app._aging('in', p_as_of);
  END
  $$;

-- supplier_payments.view. Who we owe, by age, at p_as_of. supplier_credit_centimes = what suppliers
-- owe us (supplier credit notes on paid invoices).
CREATE FUNCTION app.payables_aging(p_as_of date)
  RETURNS TABLE (supplier_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint, supplier_credit_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN QUERY SELECT * FROM app._aging('out', p_as_of);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Expense cancellation (fix 3)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.expenses
  ADD COLUMN cancelled_by  uuid,
  ADD COLUMN cancelled_at  timestamptz,
  ADD COLUMN cancel_reason text CHECK (cancel_reason IS NULL OR btrim(cancel_reason) <> ''),
  ADD FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id);

-- The 0034 CHECKs "decided <=> confirmed / rejected" and "number <=> confirmed" are restated so a
-- cancelled expense keeps who confirmed it and its number. Written without the new enum value (it
-- cannot be used in the transaction that adds it): cancelled = none of the four older statuses.
DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname, pg_get_constraintdef(c.oid) AS def FROM pg_constraint c
            WHERE c.conrelid = 'public.expenses'::regclass AND c.contype = 'c' LOOP
    IF (r.def LIKE '%decided_by IS NOT NULL%' AND r.def LIKE '%rejected%')
       OR (r.def LIKE '%number IS NOT NULL%' AND r.def LIKE '%confirmed%' AND r.def NOT LIKE '%total_centimes%') THEN
      EXECUTE format('ALTER TABLE public.expenses DROP CONSTRAINT %I', r.conname);
      v_dropped := v_dropped + 1;
    END IF;
  END LOOP;
  IF v_dropped <> 2 THEN
    RAISE EXCEPTION '0035: expected 2 expense CHECKs to restate, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.expenses
  ADD CONSTRAINT expenses_decided CHECK ((status IN ('proposed', 'needs_check')) = (decided_by IS NULL OR decided_at IS NULL)),
  ADD CONSTRAINT expenses_numbered CHECK ((status IN ('proposed', 'needs_check', 'rejected')) = (number IS NULL)),
  ADD CONSTRAINT expenses_cancelled CHECK (
    (cancelled_at IS NULL) = (status IN ('proposed', 'needs_check', 'confirmed', 'rejected'))
    AND (cancelled_at IS NULL) = (cancelled_by IS NULL)
    AND (cancelled_at IS NULL) = (cancel_reason IS NULL));

-- The 0034 guard plus the cancel columns; tg_expense_cancel_guard limits status changes to
-- confirmed -> cancelled.
DROP TRIGGER expenses_immutable ON public.expenses;
CREATE TRIGGER expenses_immutable BEFORE UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check', 'project_id', 'status', 'cancelled_by',
                                                         'cancelled_at', 'cancel_reason');

CREATE FUNCTION app.tg_expense_cancel_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.status::text IN ('proposed', 'needs_check') THEN
      IF NEW.status::text = 'cancelled' OR NEW.cancelled_at IS NOT NULL OR NEW.cancelled_by IS NOT NULL
         OR NEW.cancel_reason IS NOT NULL THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.status::text = 'confirmed' AND NEW.status::text = 'cancelled' THEN
      IF NEW.cancelled_at IS NULL OR NEW.cancelled_by IS NULL OR NEW.cancel_reason IS NULL
         OR NEW.project_id IS DISTINCT FROM OLD.project_id THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
       OR NEW.cancelled_by IS DISTINCT FROM OLD.cancelled_by OR NEW.cancel_reason IS DISTINCT FROM OLD.cancel_reason
       OR (OLD.status::text <> 'confirmed' AND NEW.project_id IS DISTINCT FROM OLD.project_id) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER expenses_cancel_guard BEFORE UPDATE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.tg_expense_cancel_guard();

-- expenses.confirm. See the header (3).
CREATE FUNCTION app.cancel_expense(p_expense_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    e public.expenses%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    v_company := app.current_company_id();
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO e FROM public.expenses x WHERE x.company_id = v_company AND x.id = p_expense_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.status::text = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF e.status::text <> 'confirmed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._require_open_project(e.project_id);
    UPDATE public.expenses
       SET status = 'cancelled', cancelled_by = app.current_user_id(), cancelled_at = now(), cancel_reason = btrim(p_reason)
     WHERE id = e.id;
    IF e.paid_from = 'cash' THEN
      PERFORM app._post_cash(e.cash_register_id, 'reversal', e.total_centimes, app.today(), 'expense', e.id);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._number_format_ok(text) OWNER TO app_owner;
ALTER FUNCTION app._display_number(text, app.receivable_kind, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._company_display_number(app.receivable_kind, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app._require_invoicing_live() OWNER TO app_owner;
ALTER FUNCTION app.set_invoicing_live(boolean) OWNER TO app_owner;
ALTER FUNCTION app.set_invoice_number_format(text) OWNER TO app_owner;
ALTER FUNCTION app.tg_invoice_live_gate() OWNER TO app_owner;
ALTER FUNCTION app.tg_payment_status_history() OWNER TO app_owner;
ALTER FUNCTION app._aging(text, date) OWNER TO app_owner;
ALTER FUNCTION app.receivables_aging(date) OWNER TO app_owner;
ALTER FUNCTION app.payables_aging(date) OWNER TO app_owner;
ALTER FUNCTION app.tg_expense_cancel_guard() OWNER TO app_owner;
ALTER FUNCTION app.cancel_expense(uuid, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._number_format_ok(text) FROM PUBLIC;
-- The companies CHECK calls it, also when a member updates an allowed column.
GRANT EXECUTE ON FUNCTION app._number_format_ok(text) TO app_user;
REVOKE EXECUTE ON FUNCTION app._display_number(text, app.receivable_kind, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._company_display_number(app.receivable_kind, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._require_invoicing_live() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_invoicing_live(boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_invoice_number_format(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_invoice_live_gate() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_payment_status_history() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._aging(text, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.receivables_aging(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.payables_aging(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_expense_cancel_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.cancel_expense(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_invoicing_live(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_invoice_number_format(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.receivables_aging(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.payables_aging(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.cancel_expense(uuid, text) TO app_user;
