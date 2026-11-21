-- 0233: sales post themselves (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 4; REVIEW STOP: money).
--
-- Invoices, credit notes, customer opening balances and the holdbacks of marché invoices write their ledger entry
-- inside the business transaction (AFTER trigger `ledger_post`, plan D2). Pattern from this task on: a PURE builder
-- app._ledger_lines_<source>(id) returns the entry as jsonb (journal, date, doc_date, origin, late, label, lines) and
-- writes no ledger row; a thin poster app._ledger_from_<source>(id) hands it to app._ledger_post. The trigger calls
-- the poster; the activation replay will call the poster, the carry-in the pure part (Task 8). None is granted.
--
-- LOCK RULE (plan): the trigger reads ledger_settings FOR SHARE first (off -> nothing, no source-event row); any
-- function that locks ledger_settings or a fiscal period FOR UPDATE takes no other business lock after it. Nothing
-- here locks either FOR UPDATE; release_holdback_once locks its holdback row (business lock) BEFORE the trigger
-- takes the ledger's share locks.
--
-- What posts (D4, sales). Source type `invoice`, event `post`, journal VT, date = invoice_date, late = refuse:
--   invoice      Dr customers (3421, customer on the line) = ttc; Cr one line per sales account + VAT rate + project
--                (revenue = ht, the line's rate as tag); Cr vat_collected per rate found on the document (vat, tagged
--                with the rate and its base). 0 % lines: revenue only. Account = rule sales_finished for an item that
--                is a product's stock item (frozen nature `finished`), sales_goods for any other item, sales_no_item
--                for a line without item (rules narrowed by item scope are honoured).
--   credit note  reason `return` (the default): the invoice's accounts, sides swapped. Reason `discount` (ledger_document_
--                options): sales_discount_goods for an item that is not a finished product, sales_discount_other else.
--   opening      journal AN, origin `opening`: Dr customers / Cr opening_balance (8900).
--   holdbacks    (invoice from a décompte, same entry, one pair per holdback; a negative amount swaps sides):
--                retenue_garantie Dr customer_holdbacks (customer) / Cr customers; penalite Dr contract_penalties / Cr
--                customers; autre Dr holdback_other / Cr customers; avance_remboursement and retenue_source: nothing.
--   release      source type `invoice_holdback`, event `release`, date = released_on: Dr customers / Cr customer_holdbacks.
-- Amounts are the stored ones; nothing is recomputed or rounded here.
-- Revenue lines carry the rate and NO base; VAT lines carry the rate AND the base (the checks tell them apart so).
--
-- Also: ledger_document_options + app.set_ledger_document_option_once; app.release_holdback_once (contracts-lane
-- table invoice_holdbacks has no guard, so nothing to widen); app._ledger_checks_sales(p_as_of) (rows receivables,
-- sales_ht:<month>, vat_collected:<month>:<rate>; same columns as app.ledger_checks, which the lead unions later).
--
-- TODO(lead-merge): union app._ledger_checks_sales into app.ledger_checks.
-- TODO(Task 13): set_ledger_document_option_once(advance_vat_rate_bp) must refuse with document_linked once a declared
--   VAT return has counted the payment (vat_returns does not exist yet).

-- ---------------------------------------------------------------------------------------------
-- 1. ledger_document_options
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_document_options (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  target_type          text NOT NULL CHECK (target_type IN ('invoice', 'invoice_line', 'payment')),
  target_id            uuid NOT NULL,
  credit_note_reason   text CHECK (credit_note_reason IN ('return', 'discount')),
  exemption_kind       text CHECK (exemption_kind IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope')),
  advance_vat_rate_bp  integer CHECK (advance_vat_rate_bp BETWEEN 0 AND 10000),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, target_type, target_id),
  CHECK (CASE target_type
           WHEN 'invoice' THEN credit_note_reason IS NOT NULL AND exemption_kind IS NULL AND advance_vat_rate_bp IS NULL
           WHEN 'invoice_line' THEN exemption_kind IS NOT NULL AND credit_note_reason IS NULL AND advance_vat_rate_bp IS NULL
           ELSE advance_vat_rate_bp IS NOT NULL AND credit_note_reason IS NULL AND exemption_kind IS NULL
         END)
);
CREATE INDEX ledger_document_options_target_idx ON public.ledger_document_options (company_id, target_type, target_id);
ALTER TABLE public.ledger_document_options OWNER TO app_owner;
ALTER TABLE public.ledger_document_options ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_document_options_select ON public.ledger_document_options FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_document_options TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_document_options
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. Builders: invoices, credit notes, openings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_lines_invoice(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    i         public.invoices;
    v_cust    uuid;
    v_open    uuid;
    v_reason  text;
    v_swap    boolean;
    v_dr      text;
    v_cr      text;
    v_lines   jsonb := '[]'::jsonb;
    l         record;
    h         record;
    v_nature  text;
    v_key     text;
    v_acc     uuid;
    v_hacc    uuid;
    v_label   text;
  BEGIN
    SELECT * INTO i FROM public.invoices x WHERE x.id = p_invoice_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cust := (app._ledger_rule(i.company_id, 'customers')).account_id;

    IF i.kind = 'opening' THEN
      v_open := (app._ledger_rule(i.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde client d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_cust, 'debit', i.ttc_centimes, 'customer_id', i.customer_id, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_open, 'credit', i.ttc_centimes, 'label', 'Solde d''ouverture')));
    END IF;

    v_swap := i.kind = 'credit_note';
    v_dr := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;   -- side of the customer line
    v_cr := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;   -- side of revenue and VAT lines
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = i.company_id AND o.target_type = 'invoice' AND o.target_id = i.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir' ELSE 'Facture' END
               || CASE WHEN i.number IS NOT NULL THEN ' ' || i.year::text || '/' || i.number::text ELSE '' END;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_cust, v_dr, i.ttc_centimes, 'customer_id', i.customer_id, 'label', v_label));

    FOR l IN SELECT x.item_id, x.vat_rate_bp, x.ht_centimes FROM public.invoice_lines x WHERE x.invoice_id = i.id ORDER BY x.position LOOP
      v_nature := NULL;
      IF l.item_id IS NOT NULL THEN
        v_nature := (app._item_nature(l.item_id)).nature;
      END IF;
      IF v_swap AND v_reason = 'discount' THEN
        v_key := CASE WHEN l.item_id IS NOT NULL AND v_nature <> 'finished' THEN 'sales_discount_goods' ELSE 'sales_discount_other' END;
      ELSIF l.item_id IS NULL THEN
        v_key := 'sales_no_item';
      ELSIF v_nature = 'finished' THEN
        v_key := 'sales_finished';
      ELSE
        v_key := 'sales_goods';
      END IF;
      v_acc := (CASE WHEN l.item_id IS NULL OR v_key LIKE 'sales\_discount%' THEN app._ledger_rule(i.company_id, v_key, NULL, NULL, l.vat_rate_bp)
                     ELSE app._ledger_rule(i.company_id, v_key, 'item', l.item_id, l.vat_rate_bp) END).account_id;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.ht_centimes, 'project_id', i.project_id,
                                                                  'vat_rate_bp', l.vat_rate_bp, 'label', v_label));
    END LOOP;

    FOR l IN SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS base, sum(x.vat_centimes)::bigint AS vat
               FROM public.invoice_lines x WHERE x.invoice_id = i.id GROUP BY x.vat_rate_bp HAVING sum(x.vat_centimes) > 0 ORDER BY x.vat_rate_bp LOOP
      v_acc := (app._ledger_rule(i.company_id, 'vat_collected', NULL, NULL, l.vat_rate_bp)).account_id;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_acc, v_cr, l.vat, 'vat_rate_bp', l.vat_rate_bp,
                                                                  'vat_base', l.base, 'label', 'TVA facturée'));
    END LOOP;

    IF i.kind = 'invoice' THEN
      FOR h IN SELECT x.kind, x.amount_centimes FROM public.invoice_holdbacks x
                WHERE x.invoice_id = i.id AND x.kind IN ('retenue_garantie', 'penalite', 'autre') ORDER BY x.kind LOOP
        v_hacc := (app._ledger_rule(i.company_id,
                                    CASE h.kind WHEN 'retenue_garantie' THEN 'customer_holdbacks' WHEN 'penalite' THEN 'contract_penalties' ELSE 'holdback_other' END)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_hacc, 'debit', greatest(h.amount_centimes, 0), 'credit', greatest(-h.amount_centimes, 0),
                             'customer_id', CASE WHEN h.kind = 'retenue_garantie' THEN i.customer_id END, 'label', v_label),
          jsonb_build_object('account_id', v_cust, 'credit', greatest(h.amount_centimes, 0), 'debit', greatest(-h.amount_centimes, 0),
                             'customer_id', i.customer_id, 'label', v_label));
      END LOOP;
    END IF;

    RETURN jsonb_build_object('journal', 'VT', 'date', i.invoice_date, 'doc_date', i.invoice_date, 'origin', 'auto', 'late', 'refuse',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

CREATE FUNCTION app._ledger_from_invoice(p_invoice_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT i.company_id INTO v_company FROM public.invoices i WHERE i.id = p_invoice_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_invoice(p_invoice_id);
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'invoice', p_invoice_id, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_invoices_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    IF NEW.status = 'posted' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'posted') THEN
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF coalesce(v_live, false) THEN
        PERFORM app._ledger_from_invoice(NEW.id);
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT OR UPDATE OF status ON public.invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_invoices_ledger_post();

-- ---------------------------------------------------------------------------------------------
-- 3. Retenue de garantie released
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_lines_holdback_release(p_holdback_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h      public.invoice_holdbacks;
    i      public.invoices;
    v_cust uuid;
    v_hold uuid;
  BEGIN
    SELECT * INTO h FROM public.invoice_holdbacks x WHERE x.id = p_holdback_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = h.company_id AND x.id = h.invoice_id;
    v_cust := (app._ledger_rule(h.company_id, 'customers')).account_id;
    v_hold := (app._ledger_rule(h.company_id, 'customer_holdbacks')).account_id;
    RETURN jsonb_build_object(
      'journal', 'VT', 'date', h.released_on, 'doc_date', h.released_on, 'origin', 'auto', 'late', 'refuse',
      'label', 'Libération de retenue de garantie',
      'lines', jsonb_build_array(
        jsonb_build_object('account_id', v_cust, 'debit', greatest(h.amount_centimes, 0), 'credit', greatest(-h.amount_centimes, 0),
                           'customer_id', i.customer_id, 'label', 'Libération de retenue de garantie'),
        jsonb_build_object('account_id', v_hold, 'credit', greatest(h.amount_centimes, 0), 'debit', greatest(-h.amount_centimes, 0),
                           'customer_id', i.customer_id, 'label', 'Libération de retenue de garantie')));
  END
  $$;

CREATE FUNCTION app._ledger_from_holdback_release(p_holdback_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT h.company_id INTO v_company FROM public.invoice_holdbacks h WHERE h.id = p_holdback_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_holdback_release(p_holdback_id);
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'invoice_holdback', p_holdback_id, 'release', v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_holdbacks_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      PERFORM app._ledger_from_holdback_release(NEW.id);
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER UPDATE OF released_on ON public.invoice_holdbacks
  FOR EACH ROW WHEN (OLD.released_on IS NULL AND NEW.released_on IS NOT NULL AND NEW.kind = 'retenue_garantie')
  EXECUTE FUNCTION app.tg_holdbacks_ledger_post();

-- The contracts lane's posting right (0133). Nothing on main set released_on before this function.
CREATE FUNCTION app.release_holdback_once(p_event uuid, p_holdback_id uuid, p_released_on date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    hb        public.invoice_holdbacks;
    inv       public.invoices;
  BEGIN
    PERFORM app.require_permission('contracts.post');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_holdback_id, p_released_on)::text);
    v := app._event_begin(p_event, 'holdback_release', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO hb FROM public.invoice_holdbacks x WHERE x.company_id = v_company AND x.id = p_holdback_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF hb.kind <> 'retenue_garantie' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = hb.invoice_id;
    IF inv.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF hb.released_on IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_released_on IS NULL OR p_released_on > app.today() OR p_released_on < inv.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.invoice_holdbacks x SET released_on = p_released_on WHERE x.id = hb.id;
    RETURN app._event_end(p_event, 'holdback_release', h, hb.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Document options (credit-note reason, exemption kind of a 0 % line, advance rate of a payment)
-- ---------------------------------------------------------------------------------------------

-- p_option: 'credit_note_reason' (target_type invoice, a draft credit note; return | discount),
-- 'exemption_kind' (target_type invoice_line, a 0 % line of a draft document) or 'advance_vat_rate_bp'
-- (target_type payment, a customer payment; an active company rate). ledger.setup OR the document's own write
-- right (sales.manage for invoices and lines, payments.record for a payment).
CREATE FUNCTION app.set_ledger_document_option_once(p_event uuid, p_target_type text, p_target_id uuid, p_option text, p_value text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_right   text;
    inv       public.invoices;
    ln        public.invoice_lines;
    pay       public.payments;
    v_rate    integer;
    v_id      uuid;
  BEGIN
    IF p_target_type IS NULL OR p_option IS NULL OR p_value IS NULL
       OR NOT ((p_target_type = 'invoice' AND p_option = 'credit_note_reason')
            OR (p_target_type = 'invoice_line' AND p_option = 'exemption_kind')
            OR (p_target_type = 'payment' AND p_option = 'advance_vat_rate_bp')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_right := CASE p_target_type WHEN 'payment' THEN 'payments.record' ELSE 'sales.manage' END;
    IF NOT (app.has_permission('ledger.setup') OR app.has_permission(v_right)) THEN
      PERFORM app.require_permission('ledger.setup');
    END IF;
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_target_type, p_target_id, p_option, p_value)::text);
    v := app._event_begin(p_event, 'ledger_document_option', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    IF p_target_type = 'invoice' THEN
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF inv.kind <> 'credit_note' OR p_value NOT IN ('return', 'discount') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF inv.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, credit_note_reason)
      VALUES (v_company, 'invoice', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'invoice_line' THEN
      SELECT * INTO ln FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_value NOT IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope') OR ln.vat_rate_bp <> 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = ln.invoice_id;
      IF inv.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, exemption_kind)
      VALUES (v_company, 'invoice_line', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET exemption_kind = EXCLUDED.exemption_kind
      RETURNING id INTO v_id;
    ELSE
      SELECT * INTO pay FROM public.payments x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF pay.direction <> 'in' OR p_value !~ '^[0-9]{1,5}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Security read M1: the rate is frozen once the payment is bounced / cancelled or the books hold anything of it
      -- (any ledger entry or source-event row naming this payment id, whatever its source type: Task 6 will post payments).
      IF pay.status IN ('bounced', 'cancelled') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF EXISTS (SELECT 1 FROM public.ledger_source_events e WHERE e.company_id = v_company AND e.source_id = p_target_id)
         OR EXISTS (SELECT 1 FROM public.ledger_entries e WHERE e.company_id = v_company AND e.source_id = p_target_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      v_rate := p_value::integer;
      IF NOT EXISTS (SELECT 1 FROM public.vat_rates r WHERE r.company_id = v_company AND r.rate_bp = v_rate AND r.active) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
      -- TODO(Task 13): document_linked once a declared VAT return has counted this payment.
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, advance_vat_rate_bp)
      VALUES (v_company, 'payment', p_target_id, v_rate)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET advance_vat_rate_bp = EXCLUDED.advance_vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_document_option', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Checks of this area (the lead unions this into app.ledger_checks)
-- ---------------------------------------------------------------------------------------------

-- Same columns as app.ledger_checks. diff = actual - expected. Nothing for a company whose ledger is off.
-- Sales and VAT rows count only entries made by invoices (origin auto, source invoice), from books_start.
CREATE FUNCTION app._ledger_checks_sales(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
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
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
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
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                   WHERE p.company_id = v_company AND p.direction = 'in' AND p.status NOT IN ('bounced', 'cancelled')
                     AND (p_as_of IS NULL OR p.paid_on <= p_as_of)), 0)
      -- TODO(lead-merge): minus recorded VAT withholdings (Task 6)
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

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_lines_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_invoices_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_holdback_release(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_holdback_release(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_holdbacks_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app.release_holdback_once(uuid, uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_sales(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_lines_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_invoices_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_holdback_release(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_holdback_release(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_holdbacks_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.release_holdback_once(uuid, uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_sales(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.release_holdback_once(uuid, uuid, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_sales(date) TO app_user;
