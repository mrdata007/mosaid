-- 0031: review fixes for Plan 3 Block 3 (0028_sales_documents, 0029_invoices) [lead decisions
-- 2026-11-17]. Not a plan task: Block 4 (Tasks 11-13) moves to 0032-0034 (db/README.md).
--
-- 1. app.update_invoice: payment_terms_text is part of the text the Checker approves (it is in the
--    snapshot of app.request_invoice_check), so changing it bumps text_rev like a description, rate
--    or exemption note change, and a waiting invoice check becomes superseded. Several changes in one
--    call bump once. Before 0031 the approved terms could be changed and the first invoice posted
--    without a new approval.
-- 2. app.create_credit_note: a part of a line is priced as
--      app._line_amounts(already credited qty + this qty) - amounts already credited
--    (posted and draft credit notes), so rounding never makes the pieces add up to more than the line
--    (before: each piece rounded on its own, e.g. 4 x 0.001 of a 0.004 line at 500 = 4 x 1 > 2 ->
--    a false over_credit). All that is left of a line still takes its remaining amounts. A piece may
--    be 0. A negative difference (a piece credited before 0031) -> over_credit, as before.
-- 3. app.quote_margin returns the REAL margin of the quote, from its rounded HT:
--      round((ht - estimate cost) x 10000 / ht)   (NULL for a quote by hand or an HT of 0)
--    not the margin asked (quotes.margin_bp keeps what was asked; still not granted). It may differ
--    from the margin asked for small quantities, and may be negative.
-- 4. Kept as is [lead]: post_credit_note still needs company and customer legal details approved
--    (check_required while a change waits for the Checker). Documented by a test only.

-- ---------------------------------------------------------------------------------------------
-- 1. Payment terms bump the text revision
-- ---------------------------------------------------------------------------------------------

-- sales.manage. A draft invoice (kind invoice; a credit note -> invalid_event; not a draft ->
-- already_decided). Header keys: invoice_date, due_date, payment_terms_text (a key given with null
-- clears it). p_lines NULL keeps the lines; an array replaces them (not on an invoice made from
-- delivery notes -> document_linked). A changed payment_terms_text, description, rate or exemption
-- note bumps text_rev once and supersedes the waiting invoice check.
CREATE OR REPLACE FUNCTION app.update_invoice(p_invoice_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    v_before jsonb;
    v_terms_before text;
    v_text_changed boolean := false;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF i.kind <> 'invoice' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    p_header := coalesce(p_header, '{}'::jsonb);
    PERFORM app._json_keys(p_header, ARRAY['invoice_date', 'due_date', 'payment_terms_text']);
    v_terms_before := i.payment_terms_text;
    IF p_header ? 'invoice_date' THEN
      i.invoice_date := app._j_date(p_header, 'invoice_date');
    END IF;
    IF p_header ? 'due_date' THEN
      i.due_date := app._j_date(p_header, 'due_date');
    END IF;
    IF p_header ? 'payment_terms_text' THEN
      i.payment_terms_text := app._j_text(p_header, 'payment_terms_text');
    END IF;
    IF i.due_date IS NOT NULL AND i.invoice_date IS NOT NULL AND i.due_date < i.invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF i.payment_terms_text IS DISTINCT FROM v_terms_before THEN
      v_text_changed := true;
    END IF;

    IF p_lines IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM public.invoice_lines l
                  WHERE l.company_id = v_company AND l.invoice_id = i.id AND l.delivery_note_line_id IS NOT NULL) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      v_before := app._invoice_text(i.id);
      PERFORM app._write_invoice_lines(i.id, i.prices_include_vat, i.sales_order_id, p_lines);
      IF app._invoice_text(i.id) IS DISTINCT FROM v_before THEN
        v_text_changed := true;
      END IF;
    END IF;

    IF v_text_changed THEN
      i.text_rev := i.text_rev + 1;
      UPDATE public.text_checks SET status = 'superseded'
       WHERE company_id = v_company AND subject_type = 'invoice' AND subject_id = i.id AND status = 'waiting';
    END IF;

    UPDATE public.invoices
       SET invoice_date = i.invoice_date, due_date = i.due_date, payment_terms_text = i.payment_terms_text, text_rev = i.text_rev
     WHERE id = i.id
       AND (invoice_date, due_date, payment_terms_text, text_rev) IS DISTINCT FROM (i.invoice_date, i.due_date, i.payment_terms_text, i.text_rev);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Partial credit notes: cumulative pricing
-- ---------------------------------------------------------------------------------------------

-- sales.manage. A draft credit note on a posted invoice. Line keys invoice_line_id, qty, return_to.
-- Invoice not posted -> invalid_transition; no line -> empty_document; a line of another invoice,
-- twice the same line, return_to not 'stock' / 'damaged', or return_to on a line without an item
-- -> invalid_event; qty <= 0 -> invalid_quantity; above what is left (posted and draft credit notes
-- counted) -> over_credit. All that is left of a line -> its remaining amounts; a part ->
-- app._line_amounts(credited qty + qty) minus the amounts already credited. p_date NULL -> the
-- posting day.
CREATE OR REPLACE FUNCTION app.create_credit_note(p_invoice_id uuid, p_lines jsonb, p_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    il public.invoice_lines%ROWTYPE;
    l jsonb;
    pos integer := 0;
    v_line uuid;
    v_qty numeric;
    v_ret text;
    v_seen uuid[] := '{}';
    cr record;
    a record;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    SELECT * INTO i FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.kind <> 'invoice' OR i.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, corrects_invoice_id, invoice_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'credit_note', i.customer_id, i.project_id, i.sales_order_id, i.id, p_date, i.prices_include_vat,
            app.current_user_id())
    RETURNING id INTO v_id;

    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['invoice_line_id', 'qty', 'return_to']);
      v_line := app._j_uuid(l, 'invoice_line_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_text(l, 'return_to');
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = v_line AND x.invoice_id = i.id;
      IF NOT FOUND OR v_line = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_line;
      IF v_ret IS NOT NULL AND (v_ret NOT IN ('stock', 'damaged') OR il.item_id IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty := v_qty::numeric(14,3);
      SELECT * INTO cr FROM app._credited(il.id, ARRAY['draft', 'posted']::app.invoice_status[]);
      IF cr.qty + v_qty > il.qty THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      IF cr.qty + v_qty = il.qty THEN
        v_ht := il.ht_centimes - cr.ht;
        v_vat := il.vat_centimes - cr.vat;
        v_ttc := il.ttc_centimes - cr.ttc;
      ELSE
        -- Cumulative: what (credited + this) is worth, minus what was already credited.
        SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat);
        v_ht := a.ht - cr.ht;
        v_vat := a.vat - cr.vat;
        v_ttc := a.ttc - cr.ttc;
      END IF;
      IF v_ht < 0 OR v_vat < 0 OR v_ttc < 0 THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note);
    END LOOP;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Real margin of a quote
-- ---------------------------------------------------------------------------------------------

-- costs.view. The estimate cost a quote was made with and the margin it REALLY has:
-- round((ht - cost) x 10000 / ht) from the quote's rounded HT. Both NULL for a quote by hand; margin
-- NULL when HT is 0.
CREATE OR REPLACE FUNCTION app.quote_margin(p_quote_id uuid) RETURNS TABLE (estimate_cost_centimes bigint, margin_bp integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT EXISTS (SELECT 1 FROM public.quotes q WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT q.estimate_cost_centimes,
             CASE WHEN q.estimate_cost_centimes IS NOT NULL AND q.ht_centimes > 0
                  THEN round((q.ht_centimes - q.estimate_cost_centimes)::numeric * 10000 / q.ht_centimes)::integer
             END
        FROM public.quotes q
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote_id;
  END
  $$;
