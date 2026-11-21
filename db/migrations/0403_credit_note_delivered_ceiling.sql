-- 0403: cap credit note stock returns at delivered quantity on order-linked invoices (R2-T02-001).
--
-- 1. app.tg_credit_after_return (0168 body, minus `v_ret > 0 AND`):
--    Previously the delivered-quantity ceiling was only checked when a posted bon de retour
--    already existed (v_ret > 0), allowing credit notes with return_to IN ('stock', 'damaged')
--    on undelivered or partially-delivered order-linked invoices (invoice_policy = 'order') to
--    mint phantom stock. Always enforce:
--      returned + credited_with_return (draft + posted) + NEW <= delivered
--    for order-linked credit note lines with return_to IN ('stock', 'damaged').
--    Billing-only credit notes (return_to IS NULL) and counter-sale invoices
--    (sales_order_line_id IS NULL) are unaffected.
-- 2. app.post_credit_note (0035 body + delivered-quantity ceiling re-check at post time):
--    Locks the affected sales_order_lines (ORDER BY ol.id FOR NO KEY UPDATE) and verifies
--    returned + posted_credited_with_return + this_cn <= delivered before posting stock movements,
--    preventing concurrent posting or a delivery note cancelled while the credit note was draft
--    from minting phantom stock.

CREATE OR REPLACE FUNCTION app.tg_credit_after_return() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ret numeric;
  BEGIN
    IF NEW.return_to IS NULL OR NEW.return_to NOT IN ('stock', 'damaged')
       OR NEW.corrects_line_id IS NULL OR NEW.sales_order_line_id IS NULL THEN
      RETURN NEW;
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = NEW.company_id AND ol.id = NEW.sales_order_line_id FOR NO KEY UPDATE;
    v_ret := app._order_line_returned(NEW.sales_order_line_id);
    IF v_ret + app._order_line_on_documents(NEW.sales_order_line_id, 'credit_note', true)
             + coalesce(NEW.qty_base, NEW.qty) > app._order_line_delivered(NEW.sales_order_line_id) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;
    RETURN NEW;
  END
  $$;

-- sales.post. Body of 0035 + delivered-quantity ceiling check for order-linked return_to lines.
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
    ol_ret record;
    v_posted_ret numeric;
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

    -- Lock order lines touched by stock-returning lines and enforce delivered ceiling at post time.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT x.sales_order_line_id
                       FROM public.invoice_lines x
                      WHERE x.company_id = v_company AND x.invoice_id = cn.id
                        AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged'))
     ORDER BY ol.id FOR NO KEY UPDATE;
    FOR ol_ret IN
      SELECT x.sales_order_line_id AS ol_id, sum(coalesce(x.qty_base, x.qty)) AS q
        FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id
         AND x.sales_order_line_id IS NOT NULL AND x.return_to IN ('stock', 'damaged')
       GROUP BY x.sales_order_line_id
       ORDER BY x.sales_order_line_id
    LOOP
      SELECT coalesce(sum(coalesce(x.qty_base, x.qty)), 0) INTO v_posted_ret
        FROM public.invoice_lines x
        JOIN public.invoices i ON i.company_id = x.company_id AND i.id = x.invoice_id
       WHERE x.company_id = v_company AND x.sales_order_line_id = ol_ret.ol_id
         AND i.kind = 'credit_note' AND i.status = 'posted' AND x.return_to IN ('stock', 'damaged');
      IF app._order_line_returned(ol_ret.ol_id) + v_posted_ret + ol_ret.q
         > app._order_line_delivered(ol_ret.ol_id) THEN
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
