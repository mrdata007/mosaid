-- Two people on the same draft: a save based on an older copy is refused (draft_changed), nothing is written.
-- Drafts of customer invoices, supplier bills, purchase orders, quotes and receipts.
--
-- 1. app._draft_revision(kind, id): what the person sees on the draft (header and lines), as one sha256. The pattern and
--    the quote's value are those of app.quote_confirm_revision (1541), restated below to read it here: one hash per quote.
--    A line's id is part of it: saving lines writes new ones, so a second save is never taken for the first. System
--    columns (check reasons, allocation counters, print and e-mail dates, files) are left out: they lose nobody's work.
--    A customer's invoice and a supplier's bill also carry the kind of operation (0328) and the reason of a credit note (0303).
-- 2. app._draft_expect(kind, id, expected, event): takes the row lock the write itself takes, then compares. The write runs
--    in the same transaction, so of two saves at once the second one reads what the first one left.
--      expected NULL -> nothing is checked (a caller that sends no revision works as before);
--      the event was already recorded -> nothing is checked: a repeated request gets its first answer;
--      not found, or no longer a draft -> nothing is said here: the write refuses in its own words.
-- 3. One wrapper per save, per posting / sending. The functions that write are unchanged and none is restated. The
--    permission is asked first, so a person without it learns nothing about the draft.
--    The saves answer the new revision. It is kept with the event (client_events.result_revision): a repeated request gets
--    the revision its own save left, never the current one, so a change made by someone else since then is still refused.
--    New event kinds for the three saves that had none: quote_update, invoice_update, bill_update (db/README.md).

-- The revision a draft save left, for the same request sent again. NULL for every other kind of event.
ALTER TABLE public.client_events ADD COLUMN result_revision text;

CREATE FUNCTION app._draft_revision(p_kind text, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v jsonb;
  BEGIN
    IF p_kind = 'quote' THEN
      -- 1541, unchanged
      SELECT jsonb_build_array(
          q.id, q.customer_id, c2.name, q.status, q.year, q.number, q.quote_date, q.valid_until,
          q.project_id, q.prices_include_vat, q.ht_centimes, q.vat_centimes, q.ttc_centimes,
          q.salesperson_user_id, q.source, q.submitted_at,
          (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.description, l.unit_id,
             l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.ht_centimes, l.vat_centimes,
             l.ttc_centimes, l.list_price_centimes, l.discount_bp, l.price_rule_id, l.price_source)
             ORDER BY l.position)
           FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id))
        INTO v
        FROM public.quotes q JOIN public.customers c2 ON c2.company_id = q.company_id AND c2.id = q.customer_id
       WHERE q.company_id = c AND q.id = p_id;
    ELSIF p_kind = 'invoice' THEN
      SELECT jsonb_build_array(
          i.id, i.kind, i.customer_id, i.project_id, i.sales_order_id, i.invoice_date, i.due_date, i.payment_terms_text,
          i.prices_include_vat, i.ht_centimes, i.vat_centimes, i.ttc_centimes, i.cgi_operation,
          (SELECT o.credit_note_reason FROM public.ledger_document_options o
            WHERE o.company_id = i.company_id AND o.target_type = 'invoice' AND o.target_id = i.id),
          (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.description, l.unit_id, l.qty,
             l.unit_price_centimes, l.vat_rate_bp, l.ht_centimes, l.vat_centimes, l.ttc_centimes, l.list_price_centimes,
             l.discount_bp, l.sales_order_line_id, l.delivery_note_line_id, l.deducts_invoice_id, l.vat_exemption_note,
             l.vat_exemption_article, l.vat_exemption_reference, l.vat_out_of_scope) ORDER BY l.position)
           FROM public.invoice_lines l WHERE l.company_id = i.company_id AND l.invoice_id = i.id))
        INTO v
        FROM public.invoices i WHERE i.company_id = c AND i.id = p_id;
    ELSIF p_kind = 'bill' THEN
      SELECT jsonb_build_array(
          s.id, s.kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.due_date, s.total_centimes, s.vat_centimes, s.corrects_id, s.cgi_operation,
          (SELECT o.credit_note_reason FROM public.ledger_document_options o
            WHERE o.company_id = s.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = s.id),
          (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.description, l.unit_id, l.qty, l.return_qty,
             l.line_total_centimes, l.vat_centimes, l.vat_rate_bp, l.receipt_line_id, l.matched_qty_base, l.project_id,
             l.cost_kind, l.original_line_id, l.supplier_return_line_id, l.po_service_line_id) ORDER BY l.position)
           FROM public.supplier_invoice_lines l WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id))
        INTO v
        FROM public.supplier_invoices s WHERE s.company_id = c AND s.id = p_id;
    ELSIF p_kind = 'purchase_order' THEN
      SELECT jsonb_build_array(
          o.id, o.supplier_id, o.expected_date, o.supplier_ref, o.note, o.project_id, o.prices_include_vat,
          (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.service_label, l.service_unit, l.unit_id, l.qty,
             l.unit_price_centimes, l.vat_rate_bp, l.price_source, l.line_total_centimes, l.vat_centimes) ORDER BY l.position)
           FROM public.purchase_order_lines l WHERE l.company_id = o.company_id AND l.purchase_order_id = o.id))
        INTO v
        FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_id;
    ELSIF p_kind = 'receipt' THEN
      SELECT jsonb_build_array(
          r.id, r.supplier_id, r.purchase_order_id, r.receipt_date, r.location_id, r.supplier_ref,
          (SELECT jsonb_agg(jsonb_build_array(l.id, l.position, l.item_id, l.description, l.unit_id, l.qty, l.batch_number,
             l.expiry_date, l.line_total_centimes, l.vat_centimes, l.po_line_id) ORDER BY l.position)
           FROM public.receipt_lines l WHERE l.company_id = r.company_id AND l.receipt_id = r.id))
        INTO v
        FROM public.receipts r WHERE r.company_id = c AND r.id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN encode(sha256(convert_to(v::text, 'UTF8')), 'hex');
  END
  $$;

-- Restated from 1541: the same rights and the same value, read in one place.
CREATE OR REPLACE FUNCTION app.quote_confirm_revision(p_quote uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.view');
    RETURN app._draft_revision('quote', p_quote);
  END
  $$;

-- What the *.get answers give with the draft they read (same statement, same snapshot). NULL once it can no longer be saved
-- or confirmed. A sales rep reads the quotes of the rep's own customers only, as app.rep_quote.
CREATE FUNCTION app.draft_revision(p_kind text, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_open boolean;
  BEGIN
    IF p_kind = 'rep_quote' THEN
      PERFORM app.require_permission('sales.own');
      SELECT q.status = 'draft' INTO v_open FROM public.quotes q
       WHERE q.company_id = c AND q.id = p_id AND app._rep_customer_ok(q.customer_id);
      p_kind := 'quote';
    ELSIF p_kind = 'quote' THEN
      PERFORM app.require_permission('sales.view');
      SELECT q.status IN ('draft', 'sent') INTO v_open FROM public.quotes q WHERE q.company_id = c AND q.id = p_id;
    ELSIF p_kind = 'invoice' THEN
      PERFORM app.require_permission('sales.view');
      SELECT i.status = 'draft' INTO v_open FROM public.invoices i WHERE i.company_id = c AND i.id = p_id;
    ELSIF p_kind = 'bill' THEN
      PERFORM app.require_permission('purchases.view');
      SELECT s.status IN ('proposed', 'needs_check') INTO v_open FROM public.supplier_invoices s WHERE s.company_id = c AND s.id = p_id;
    ELSIF p_kind = 'purchase_order' THEN
      PERFORM app.require_permission('purchases.view');
      SELECT o.status = 'draft' INTO v_open FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_id;
    ELSIF p_kind = 'receipt' THEN
      PERFORM app.require_permission('purchases.view');
      SELECT r.status = 'draft' INTO v_open FROM public.receipts r WHERE r.company_id = c AND r.id = p_id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN CASE WHEN v_open THEN app._draft_revision(p_kind, p_id) END;
  END
  $$;

-- True: the event was already recorded (the caller repeats a request). p_sent: a sent quote is checked too (Confirmer).
CREATE FUNCTION app._draft_expect(p_kind text, p_id uuid, p_expected text, p_event uuid, p_sent boolean DEFAULT false) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_open boolean;
  BEGIN
    IF p_event IS NOT NULL THEN
      -- app._event_begin's own lock (held once more, not twice): the same request sent twice at once waits for its first answer
      PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':' || p_event::text, 47));
      IF EXISTS (SELECT 1 FROM public.client_events e WHERE e.company_id = c AND e.client_event_id = p_event) THEN
        RETURN true;
      END IF;
    END IF;
    IF p_expected IS NULL THEN
      RETURN false;
    END IF;
    IF p_expected !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'quote' THEN
      SELECT q.status = 'draft' OR (p_sent AND q.status = 'sent') INTO v_open FROM public.quotes q
       WHERE q.company_id = c AND q.id = p_id FOR UPDATE;
    ELSIF p_kind = 'invoice' THEN
      SELECT i.status = 'draft' INTO v_open FROM public.invoices i WHERE i.company_id = c AND i.id = p_id FOR UPDATE;
    ELSIF p_kind = 'bill' THEN
      SELECT s.status IN ('proposed', 'needs_check') INTO v_open FROM public.supplier_invoices s
       WHERE s.company_id = c AND s.id = p_id FOR UPDATE;
    ELSIF p_kind = 'purchase_order' THEN
      SELECT o.status = 'draft' INTO v_open FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_id FOR UPDATE;
    ELSIF p_kind = 'receipt' THEN
      SELECT r.status = 'draft' INTO v_open FROM public.receipts r WHERE r.company_id = c AND r.id = p_id FOR UPDATE;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- a statement of its own: it reads what the transaction we waited for has committed
    IF v_open AND app._draft_revision(p_kind, p_id) IS DISTINCT FROM p_expected THEN
      RAISE EXCEPTION 'draft_changed';
    END IF;
    RETURN false;
  END
  $$;

-- The answer of a save: the revision it left, kept with its event the first time and read there on a repeat. NULL to a caller that
-- sent no revision.
CREATE FUNCTION app._draft_saved(p_kind text, p_id uuid, p_expected text, p_event uuid, p_repeat boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    IF p_expected IS NULL THEN
      RETURN NULL;
    END IF;
    IF p_repeat THEN
      SELECT e.result_revision INTO v FROM public.client_events e
       WHERE e.company_id = app.current_company_id() AND e.client_event_id = p_event;
      RETURN v;
    END IF;
    v := app._draft_revision(p_kind, p_id);
    UPDATE public.client_events e SET result_revision = v
     WHERE e.company_id = app.current_company_id() AND e.client_event_id = p_event;
    RETURN v;
  END
  $$;

-- ---- the five saves -------------------------------------------------------------------------------------------------

CREATE FUNCTION app.save_quote_draft(p_event uuid, p_id uuid, p_lines jsonb, p_valid_until date, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text := md5(jsonb_build_array(p_id, p_lines, p_valid_until, p_expected)::text);
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF app._draft_expect('quote', p_id, p_expected, p_event) THEN
      PERFORM app._event_begin(p_event, 'quote_update', h);
      RETURN app._draft_saved('quote', p_id, p_expected, p_event, true);
    END IF;
    PERFORM app.update_quote(p_id, p_lines, p_valid_until);
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'quote_update', h, p_id);
    END IF;
    RETURN app._draft_saved('quote', p_id, p_expected, p_event, false);
  END
  $$;

-- Another rep's quote: not_found, as the write itself says, before anything about its content.
CREATE FUNCTION app._rep_draft_known(p_id uuid, p_expected text) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_expected IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.quotes q WHERE q.company_id = app.current_company_id() AND q.id = p_id AND app._rep_customer_ok(q.customer_id)
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

CREATE FUNCTION app.save_rep_quote_draft(p_event uuid, p_id uuid, p_lines jsonb, p_device_at timestamptz, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_repeat boolean;
  BEGIN
    PERFORM app.require_permission('sales.own');
    PERFORM app._rep_draft_known(p_id, p_expected);
    v_repeat := app._draft_expect('quote', p_id, p_expected, p_event);
    PERFORM app.rep_update_quote_once(p_event, p_id, p_lines, p_device_at);
    RETURN app._draft_saved('quote', p_id, p_expected, p_event, v_repeat);
  END
  $$;

CREATE FUNCTION app.save_invoice_draft(p_event uuid, p_id uuid, p_header jsonb, p_lines jsonb, p_exemptions jsonb, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text := md5(jsonb_build_array(p_id, p_header, p_lines, p_exemptions, p_expected)::text);
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF app._draft_expect('invoice', p_id, p_expected, p_event) THEN
      PERFORM app._event_begin(p_event, 'invoice_update', h);
      RETURN app._draft_saved('invoice', p_id, p_expected, p_event, true);
    END IF;
    PERFORM app.update_invoice_draft(p_id, p_header, p_lines, p_exemptions);
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'invoice_update', h, p_id);
    END IF;
    RETURN app._draft_saved('invoice', p_id, p_expected, p_event, false);
  END
  $$;

CREATE FUNCTION app.save_bill_draft(p_event uuid, p_id uuid, p_header jsonb, p_lines jsonb, p_links jsonb, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text := md5(jsonb_build_array(p_id, p_header, p_lines, p_links, p_expected)::text);
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    IF app._draft_expect('bill', p_id, p_expected, p_event) THEN
      PERFORM app._event_begin(p_event, 'bill_update', h);
      RETURN app._draft_saved('bill', p_id, p_expected, p_event, true);
    END IF;
    PERFORM app.update_supplier_invoice(p_id, p_header, p_lines, p_links);
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'bill_update', h, p_id);
    END IF;
    RETURN app._draft_saved('bill', p_id, p_expected, p_event, false);
  END
  $$;

CREATE FUNCTION app.save_purchase_order_draft(p_event uuid, p_id uuid, p_lines jsonb, p_expected_date date, p_supplier_ref text, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_repeat boolean;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_repeat := app._draft_expect('purchase_order', p_id, p_expected, p_event);
    PERFORM app.update_purchase_order_once(p_event, p_id, p_lines, p_expected_date, p_supplier_ref);
    RETURN app._draft_saved('purchase_order', p_id, p_expected, p_event, v_repeat);
  END
  $$;

CREATE FUNCTION app.save_receipt_draft(p_event uuid, p_id uuid, p_header jsonb, p_lines jsonb, p_expected text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_repeat boolean;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_repeat := app._draft_expect('receipt', p_id, p_expected, p_event);
    PERFORM app.update_receipt_draft_once(p_event, p_id, p_header, p_lines);
    RETURN app._draft_saved('receipt', p_id, p_expected, p_event, v_repeat);
  END
  $$;

-- ---- sending, confirming, posting what the person has read ----------------------------------------------------------

CREATE FUNCTION app.send_quote_checked(p_id uuid, p_expected text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.manage');
    PERFORM app._draft_expect('quote', p_id, p_expected, NULL);
    RETURN app.send_quote(p_id);
  END
  $$;

-- With an event: app.confirm_quote_once as it is (Mosaid IA; value_changed). Without: the screen's Confirmer.
CREATE FUNCTION app.confirm_quote_checked_once(p_event uuid, p_id uuid, p_expected text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_event IS NOT NULL THEN
      RETURN app.confirm_quote_once(p_event, p_id, p_expected);
    END IF;
    PERFORM app._draft_expect('quote', p_id, p_expected, NULL, true);
    RETURN app.confirm_quote(p_id);
  END
  $$;

-- « Envoyer au bureau »: the rep's own draft, as the phone shows it.
CREATE FUNCTION app.rep_submit_quote_checked_once(p_event uuid, p_quote uuid, p_device_at timestamptz, p_expected text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    PERFORM app._rep_draft_known(p_quote, p_expected);
    PERFORM app._draft_expect('quote', p_quote, p_expected, p_event);
    RETURN app.rep_submit_quote_once(p_event, p_quote, p_device_at);
  END
  $$;

CREATE FUNCTION app.post_invoice_checked(p_id uuid, p_deliver_location_id uuid, p_exemptions jsonb, p_expected text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.post');
    PERFORM app._draft_expect('invoice', p_id, p_expected, NULL);
    RETURN app.post_invoice(p_id, p_deliver_location_id, p_exemptions);
  END
  $$;

CREATE FUNCTION app.confirm_bill_checked_once(p_event uuid, p_id uuid, p_receive_location_id uuid, p_expected text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.post');
    PERFORM app._draft_expect('bill', p_id, p_expected, p_event);
    RETURN app.confirm_supplier_invoice_once(p_event, p_id, p_receive_location_id);
  END
  $$;

CREATE FUNCTION app.send_purchase_order_checked_once(p_event uuid, p_id uuid, p_expected text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    PERFORM app._draft_expect('purchase_order', p_id, p_expected, p_event);
    RETURN app.send_purchase_order_once(p_event, p_id);
  END
  $$;

CREATE FUNCTION app.post_receipt_checked_once(p_event uuid, p_id uuid, p_confirm_over boolean, p_expected text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('purchases.post');
    PERFORM app._draft_expect('receipt', p_id, p_expected, p_event);
    RETURN app.post_receipt_once(p_event, p_id, p_confirm_over);
  END
  $$;

-- ---- owners and grants ----------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._draft_revision(text,uuid)',
    'app._draft_expect(text,uuid,text,uuid,boolean)',
    'app._draft_saved(text,uuid,text,uuid,boolean)',
    'app._rep_draft_known(uuid,text)',
    'app.draft_revision(text,uuid)',
    'app.save_quote_draft(uuid,uuid,jsonb,date,text)',
    'app.save_rep_quote_draft(uuid,uuid,jsonb,timestamptz,text)',
    'app.save_invoice_draft(uuid,uuid,jsonb,jsonb,jsonb,text)',
    'app.save_bill_draft(uuid,uuid,jsonb,jsonb,jsonb,text)',
    'app.save_purchase_order_draft(uuid,uuid,jsonb,date,text,text)',
    'app.save_receipt_draft(uuid,uuid,jsonb,jsonb,text)',
    'app.send_quote_checked(uuid,text)',
    'app.confirm_quote_checked_once(uuid,uuid,text)',
    'app.rep_submit_quote_checked_once(uuid,uuid,timestamptz,text)',
    'app.post_invoice_checked(uuid,uuid,jsonb,text)',
    'app.confirm_bill_checked_once(uuid,uuid,uuid,text)',
    'app.send_purchase_order_checked_once(uuid,uuid,text)',
    'app.post_receipt_checked_once(uuid,uuid,boolean,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    IF f NOT LIKE 'app.\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
END
$$;
