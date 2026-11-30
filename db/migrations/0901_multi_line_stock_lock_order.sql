-- 0901 (issue #152, MONEY - Fable review): one global lock order for the five multi-line stock posts / cancels
-- that still locked item_costs (and receipt_lines) in document line order.
--
-- 0756 made app._post_delivery_note, app._post_receipt and app.transfer_stock_batch_once take every item's
-- item_costs row in item_id order before any stock write. These five did not, so two of them (or one of them and
-- a transfer batch) on overlapping items listed in opposite orders could abort one with 40P01:
--   app.post_credit_note          (from 0776_credit_note_return_location.sql:48)    item_costs
--   app.confirm_supplier_invoice  (from 0729_bill_confirm_basis_at_receipt.sql:11)  item_costs + receipt_lines
--   app.post_delivery_return      (from 0800_delivery_return_invoiced_dn.sql:14)    item_costs
--   app.cancel_delivery_note      (from 0028_sales_documents.sql:1208)              item_costs
--   app.cancel_receipt            (from 0025_purchasing.sql:903)                    item_costs
--
-- Each body is restated verbatim from the migration named above; the ONLY change is a block marked "0901" that
-- takes, before the first stock write, the company row FOR SHARE and then every touched item's item_costs row in
-- item_id order (app._lock_item_costs, the 0756 helper and order). The company row comes first because every stock
-- write takes it before item_costs (app._post_stock_movement, app._reverse_stock_movement, app._post_revaluation)
-- and the cost-basis switch holds it before locking item_costs in item_id order. The writes that follow re-take
-- the same rows (already held: no wait, no new order). In app.confirm_supplier_invoice the matched receipts
-- (FOR SHARE) and receipt lines (FOR UPDATE) are also taken in id order before the line checks, and the 'receipt'
-- counter row is taken before the item_costs rows when the bill makes a receipt (order: document rows -> counters
-- -> company -> item_costs, as app._post_receipt). No other change: same checks, same errors, same postings.

-- The company row (share), then the item_costs row of every given item in item_id order (app._lock_item_costs,
-- 0006: creates a missing row as the stock write after it would). Nothing to lock (empty / only NULLs) -> no lock.
CREATE FUNCTION app._lock_stock_items(p_company uuid, p_items uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_item uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM unnest(p_items) x WHERE x IS NOT NULL) THEN
      RETURN;
    END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = p_company FOR SHARE;
    FOR v_item IN SELECT DISTINCT x FROM unnest(p_items) x WHERE x IS NOT NULL ORDER BY 1 LOOP
      PERFORM app._lock_item_costs(p_company, v_item);
    END LOOP;
  END
  $$;
ALTER FUNCTION app._lock_stock_items(uuid, uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._lock_stock_items(uuid, uuid[]) FROM PUBLIC;

-- Copied from 0776_credit_note_return_location.sql:48-257; changed only the 0901 lock block.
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
    v_tracks boolean;
    v_left numeric(14,3);
    v_take numeric(14,3);
    db record;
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
    IF inv.vat_rounding = 'rate' THEN
      -- 0737: per-line qty + primary amount (HT in HT mode, TTC in TTC mode).
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF cr.qty + l.qty > il.qty
           OR (NOT inv.prices_include_vat AND cr.ht + l.ht_centimes > il.ht_centimes)
           OR (inv.prices_include_vat AND cr.ttc + l.ttc_centimes > il.ttc_centimes) THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
      -- 0737: per-rate ceiling across all posted credit notes + this note against the invoice.
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id
                    GROUP BY x.vat_rate_bp) c
             JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = inv.id
                    GROUP BY x.vat_rate_bp) iv ON iv.vat_rate_bp = c.vat_rate_bp
             LEFT JOIN (SELECT x.vat_rate_bp, sum(x.ht_centimes)::bigint AS ht, sum(x.vat_centimes)::bigint AS vat,
                               sum(x.ttc_centimes)::bigint AS ttc
                          FROM public.invoice_lines x
                          JOIN public.invoices p ON p.company_id = x.company_id AND p.id = x.invoice_id
                         WHERE x.company_id = v_company AND p.corrects_invoice_id = inv.id
                           AND p.kind = 'credit_note' AND p.status = 'posted'
                         GROUP BY x.vat_rate_bp) pr ON pr.vat_rate_bp = c.vat_rate_bp
            WHERE coalesce(pr.ht, 0) + c.ht > iv.ht
               OR coalesce(pr.vat, 0) + c.vat > iv.vat
               OR coalesce(pr.ttc, 0) + c.ttc > iv.ttc) THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = cn.id ORDER BY x.position LOOP
        SELECT * INTO il FROM public.invoice_lines x WHERE x.id = l.corrects_line_id;
        SELECT * INTO cr FROM app._credited(il.id, ARRAY['posted']::app.invoice_status[]);
        IF cr.qty + l.qty > il.qty OR cr.ht + l.ht_centimes > il.ht_centimes OR cr.vat + l.vat_centimes > il.vat_centimes
           OR cr.ttc + l.ttc_centimes > il.ttc_centimes THEN
          RAISE EXCEPTION 'over_credit';
        END IF;
      END LOOP;
    END IF;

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
                    AND ((x.return_to = 'stock'
                          AND coalesce(app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, x.return_batch_id),
                                       app._credit_return_location(v_company, x.corrects_line_id, x.sales_order_line_id, x.item_id, NULL),
                                       v_stock) IS NULL)
                         OR (x.return_to = 'damaged' AND v_damaged IS NULL))) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0666: a lot-tracked line goes back into its chosen lot (return_batch_id), else into the lots this
      -- invoice line delivered (what is left of them after earlier returns); nothing to cover it -> batch_required.
      IF EXISTS (SELECT 1 FROM public.invoice_lines x JOIN public.items it ON it.company_id = x.company_id AND it.id = x.item_id
                  WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL AND it.tracks_batches
                    AND x.return_batch_id IS NULL
                    AND coalesce((SELECT sum(d.qty_base) FROM app._credit_delivered_batches(x.corrects_line_id) d), 0) < x.qty_base) THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
    END IF;

    PERFORM app._date_guard('sales_credit_note', v_date);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(v_company, 'sales_credit_note', v_year);

    -- 0901: company row (share), then the item_costs row of every returned item in item_id order, before any
    -- stock write (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL));

    FOR l IN SELECT * FROM public.invoice_lines x
              WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.position LOOP
      v_loc := CASE l.return_to
        WHEN 'stock' THEN coalesce(
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, l.return_batch_id),
          app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
          v_stock)
        ELSE v_damaged END;
      SELECT it.tracks_batches INTO v_tracks FROM public.items it WHERE it.company_id = v_company AND it.id = l.item_id;
      IF NOT v_tracks THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSIF l.return_batch_id IS NOT NULL THEN
        PERFORM app._post_stock_movement(
          l.item_id, v_loc, l.return_batch_id, 'customer_return', l.qty_base, NULL, 'invoice_line', l.id,
          CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
      ELSE
        v_left := l.qty_base;
        FOR db IN SELECT * FROM app._credit_delivered_batches(l.corrects_line_id) d
                   ORDER BY d.expiry_date DESC NULLS FIRST, d.batch_number, d.batch_id LOOP
          EXIT WHEN v_left <= 0;
          v_take := least(v_left, db.qty_base);
          v_loc := CASE l.return_to
            WHEN 'stock' THEN coalesce(
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, db.batch_id),
              app._credit_return_location(v_company, l.corrects_line_id, l.sales_order_line_id, l.item_id, NULL),
              v_stock)
            ELSE v_damaged END;
          PERFORM app._post_stock_movement(
            l.item_id, v_loc, db.batch_id, 'customer_return', v_take, NULL, 'invoice_line', l.id,
            CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE cn.project_id END, now(), 0);
          v_left := v_left - v_take;
        END LOOP;
        IF v_left > 0 THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
      END IF;
    END LOOP;

    UPDATE public.invoices
       SET status = 'posted', number = v_number, year = v_year,
           display_number = app._company_display_number('credit_note', v_year, v_number), invoice_date = v_date,
           seller_legal = v_seller, buyer_legal = v_buyer, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = cn.id;
    RETURN v_number;
  END
  $$;

-- Copied from 0729_bill_confirm_basis_at_receipt.sql:11-367; changed only the 0901 lock blocks.
CREATE OR REPLACE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_now_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_credited bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_received numeric;
    v_this numeric;
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_rvalue bigint;
    v_rvat bigint;
    v_rmove_seq bigint;
    v_rmove_at timestamptz;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_posted bigint;
    v_unposted bigint;
    v_unposted_reason text;
    v_onhand numeric;
    v_item_value bigint;
    v_move uuid;
    v_matched uuid[];
    v_rline_returned numeric;
    v_rline_received numeric;
    v_orig uuid;
    v_orig_rl uuid;
    v_cands uuid[];
    v_link record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- 0099: the orders behind its receipt lines, the lock app._po_bill_lines' callers take (ids in order).
    PERFORM app._lock_bill_orders(s.id, NULL);
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- 0593 (review fix): no double exit. A credit-note return line not linked to a supplier return is linked
    -- here when exactly ONE posted return line of the same supplier and item (on the original invoice line's
    -- receipt line when there is one) still has quantity no confirmed credit note covers; several -> refused with
    -- supplier_return_link_required (the user picks); none -> the line moves stock as before. Then per return line:
    -- what confirmed notes and this note's linked lines credit <= what the return took (partial credits allowed;
    -- else supplier_return_link_invalid). Locks: the receipt lines of the original bill, then the candidate return
    -- lines, each set in id order (as app.supplier_return_post_once and app.supplier_return_cancel_once).
    IF s.kind = 'credit_note' THEN
      PERFORM 1 FROM public.receipt_lines x
       WHERE x.company_id = v_company AND x.id IN (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                                                    WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id)
       ORDER BY x.id FOR UPDATE;
      PERFORM 1 FROM public.supplier_return_lines x
        JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
       WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id
         AND x.item_id IN (SELECT o.item_id FROM public.supplier_invoice_lines o
                            WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.return_qty IS NOT NULL)
       ORDER BY x.id FOR UPDATE OF x;
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL
                ORDER BY x.position LOOP
        v_orig_rl := NULL;
        IF s.corrects_id IS NOT NULL THEN
          SELECT o.receipt_line_id INTO v_orig_rl FROM public.supplier_invoice_lines o
           WHERE o.company_id = v_company AND o.supplier_invoice_id = s.corrects_id
             AND o.id = coalesce(l.original_line_id, app._sr_original_line(s.corrects_id, l.id));
        END IF;
        SELECT coalesce(array_agg(x.id ORDER BY x.id), '{}') INTO v_cands
          FROM public.supplier_return_lines x
          JOIN public.supplier_returns r ON r.company_id = x.company_id AND r.id = x.supplier_return_id
         WHERE x.company_id = v_company AND r.status = 'posted' AND r.supplier_id = s.supplier_id AND x.item_id = l.item_id
           AND (v_orig_rl IS NULL OR x.receipt_line_id = v_orig_rl)
           AND x.qty_base > app._sr_line_credited(x.id, s.id);
        IF cardinality(v_cands) > 1 THEN
          RAISE EXCEPTION 'supplier_return_link_required' USING DETAIL = format('Line %s', l.position);
        ELSIF cardinality(v_cands) = 1 THEN
          UPDATE public.supplier_invoice_lines x SET supplier_return_line_id = v_cands[1] WHERE x.id = l.id;
        END IF;
      END LOOP;
      v_orig_rl := NULL;
      FOR v_link IN SELECT DISTINCT o.supplier_return_line_id AS id FROM public.supplier_invoice_lines o
                     WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.supplier_return_line_id IS NOT NULL LOOP
        IF app._sr_line_credited(v_link.id, s.id) >
           (SELECT x.qty_base FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = v_link.id) THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
      END LOOP;
    END IF;

    -- 0901: the receipts (share) and receipt lines (update) this bill matches, each set in id order, before the
    -- line checks below re-take them one line at a time (two bills matching [rlB, rlA] and [rlA, rlB] no longer
    -- deadlock). Receipt before receipt line, as in those checks.
    IF s.kind = 'invoice' THEN
      PERFORM 1 FROM public.receipts rc
       WHERE rc.company_id = v_company
         AND rc.id IN (SELECT x.receipt_id FROM public.receipt_lines x
                        JOIN public.supplier_invoice_lines o ON o.company_id = x.company_id AND o.receipt_line_id = x.id
                       WHERE x.company_id = v_company AND o.supplier_invoice_id = s.id AND o.item_id IS NOT NULL)
       ORDER BY rc.id FOR SHARE;
      PERFORM 1 FROM public.receipt_lines x
       WHERE x.company_id = v_company
         AND x.id IN (SELECT o.receipt_line_id FROM public.supplier_invoice_lines o
                       WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.item_id IS NOT NULL)
       ORDER BY x.id FOR UPDATE;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        IF l.supplier_return_line_id IS NOT NULL THEN
          RAISE EXCEPTION 'supplier_return_link_invalid';
        END IF;
        CONTINUE;
      END IF;
      -- 0593: a credit-note line linked to a posted supplier return (its goods already left): checked again under
      -- the return line's lock (app.supplier_return_cancel_once takes the same lock), no second movement below.
      IF l.supplier_return_line_id IS NOT NULL THEN
        PERFORM 1 FROM public.supplier_return_lines x WHERE x.company_id = v_company AND x.id = l.supplier_return_line_id FOR UPDATE;
        PERFORM app._sr_link_check(s, l, l.supplier_return_line_id);
        CONTINUE;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           FOR SHARE;
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id
           OR rl.stock_movement_id IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Serialises two invoices matching the same receipt line.
        PERFORM 1 FROM public.receipt_lines x WHERE x.id = rl.id FOR UPDATE;
        IF l.qty IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        SELECT m.qty_base INTO v_received FROM public.stock_movements m WHERE m.id = rl.stock_movement_id;
        SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.qty)), 0) INTO v_this
          FROM public.supplier_invoice_lines o
         WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.receipt_line_id = rl.id
           AND o.qty IS NOT NULL AND o.unit_id IS NOT NULL;
        IF app._receipt_line_invoiced_qty(rl.id) + v_this > v_received THEN
          RAISE EXCEPTION 'over_invoiced';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, coalesce(l.return_qty, l.qty));
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- 0593: a credit note sending back goods of a receipt line (through its original invoice line) never
        -- takes more than received minus what returns and other credit notes already took (over_returned),
        -- under the receipt line's lock (app.supplier_return_post_once takes the same lock).
        IF s.kind = 'credit_note' AND s.corrects_id IS NOT NULL THEN
          v_orig := coalesce(l.original_line_id, app._sr_original_line(s.corrects_id, l.id));
          SELECT o.receipt_line_id INTO v_orig_rl FROM public.supplier_invoice_lines o
           WHERE o.company_id = v_company AND o.id = v_orig AND o.supplier_invoice_id = s.corrects_id;
          IF v_orig_rl IS NOT NULL THEN
            PERFORM 1 FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = v_orig_rl FOR UPDATE;
            v_rline_received := app._receipt_line_received(v_orig_rl);
            v_rline_returned := app._receipt_line_returned(v_orig_rl, NULL);
            SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.return_qty)), 0) INTO v_this
              FROM public.supplier_invoice_lines o
             WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.return_qty IS NOT NULL
               AND o.supplier_return_line_id IS NULL
               AND o.item_id IS NOT NULL AND o.unit_id IS NOT NULL
               AND (SELECT p.receipt_line_id FROM public.supplier_invoice_lines p
                     WHERE p.company_id = v_company AND p.supplier_invoice_id = s.corrects_id
                       AND p.id = coalesce(o.original_line_id, app._sr_original_line(s.corrects_id, o.id))) = v_orig_rl;
            IF v_rline_received IS NOT NULL AND v_rline_returned + v_this > v_rline_received THEN
              RAISE EXCEPTION 'over_returned';
            END IF;
          END IF;
          v_orig_rl := NULL;
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- 0901: one order for every stock row this bill touches. When it makes a receipt (goods received now), that
    -- receipt's 'receipt' counter row first (app._post_receipt takes counter -> item_costs and re-takes it below,
    -- already held), then the company row (share) and the item_costs rows in item_id order: the items received now,
    -- the matched items (price difference), the items sent back.
    IF s.kind = 'invoice' AND EXISTS (SELECT 1 FROM public.supplier_invoice_lines x
                                       WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id
                                         AND x.item_id IS NOT NULL AND x.receipt_line_id IS NULL) THEN
      PERFORM 1 FROM public.document_counters dc
       WHERE dc.company_id = v_company AND dc.doc_type = 'receipt'
         AND dc.year = extract(year FROM s.invoice_date)::integer
         FOR UPDATE;
    END IF;
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.supplier_invoice_lines x
       WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
         AND (s.kind = 'invoice' OR (x.return_qty IS NOT NULL AND x.supplier_return_line_id IS NULL))));

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_matched
      FROM public.supplier_invoice_lines x
     WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.receipt_line_id IS NOT NULL;

    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = m.qty_base
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      IF s.kind = 'invoice' AND l.id = ANY (v_matched) THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        SELECT m.value_centimes, m.vat_centimes, m.qty_base, m.seq, m.created_at
          INTO v_rvalue, v_rvat, v_received, v_rmove_seq, v_rmove_at
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT c.cost_basis INTO v_now_basis FROM public.companies c WHERE c.id = v_company;
        -- 0729 (W3-A5): compare on the cost basis in force when the matched receipt movement was written.
        v_basis := app._cost_basis_at_movement(v_company, v_rmove_seq, v_rmove_at);
        -- The receipt's value of the quantity invoiced: receipt unit price x invoiced qty.
        v_receipt_value := round(v_rvalue::numeric * v_qty_base / v_received)::bigint;
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        -- 0729 (Fable fix #5): when the receipt was TTC before a switch and the company is now HT,
        -- scale a real price difference by HT/TTC (receipt 1200 TTC, bill 1320 TTC -> +100 HT, not +120 TTC).
        IF v_diff <> 0 AND v_basis = 'ttc' AND v_now_basis = 'ht' THEN
          IF l.line_total_centimes > 0 THEN
            v_diff := round(v_diff::numeric * (l.line_total_centimes - l.vat_centimes) / l.line_total_centimes)::bigint;
          ELSIF v_rvalue > 0 THEN
            v_diff := round(v_diff::numeric * (v_rvalue - v_rvat) / v_rvalue)::bigint;
          END IF;
        END IF;
        v_move := NULL;
        v_unposted := NULL;
        v_unposted_reason := NULL;
        IF v_diff <> 0 THEN
          -- Same order as app._post_revaluation: company row (share) -> item_costs.
          PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
          SELECT o_qty, o_value INTO v_onhand, v_item_value FROM app._lock_item_costs(v_company, l.item_id);
          v_posted := round(v_diff::numeric * least(greatest(v_onhand, 0), v_qty_base) / v_qty_base)::bigint;
          IF v_posted <> 0 THEN
            v_move := app._post_revaluation(l.item_id, v_posted, 'supplier_invoice_line', l.id, 'supplier_invoice');
          END IF;
          IF v_move IS NOT NULL THEN
            v_unposted := v_diff - v_posted;
            v_unposted_reason := CASE WHEN v_unposted <> 0 THEN 'consumed' END;
          ELSE
            v_unposted := v_diff;
            v_unposted_reason := CASE WHEN v_posted <> 0 THEN 'negative_value' ELSE 'consumed' END;
          END IF;
        END IF;
        UPDATE public.supplier_invoice_lines
           SET matched_qty_base = v_qty_base,
               price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               price_diff_unposted_centimes = v_unposted,
               price_diff_unposted_reason = v_unposted_reason,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL AND l.supplier_return_line_id IS NULL THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.return_qty);
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- Copied from 0800_delivery_return_invoiced_dn.sql:14-150; changed only the 0901 lock block.
CREATE OR REPLACE FUNCTION app.post_delivery_return(p_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.delivery_returns%ROWTYPE;
    d public.delivery_notes%ROWTYPE;
    l record;
    b record;
    v_damaged uuid;
    v_loc uuid;
    v_project uuid;
    v_left numeric(14,3);
    v_take numeric(14,3);
    v_avail numeric(14,3);
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.delivery_returns x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = r.delivery_note_id FOR NO KEY UPDATE;
    IF d.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_return_lines x WHERE x.company_id = v_company AND x.delivery_return_id = r.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF r.return_date > app.today() OR r.return_date < d.delivery_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT dl.sales_order_line_id
                       FROM public.delivery_return_lines rl
                       JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                      WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id)
     ORDER BY ol.id FOR NO KEY UPDATE;

    IF EXISTS (SELECT 1
                 FROM (SELECT rl.delivery_note_line_id AS dnl, sum(rl.qty_base) AS q
                         FROM public.delivery_return_lines rl
                        WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                        GROUP BY rl.delivery_note_line_id) t
                 JOIN public.delivery_note_lines dl ON dl.company_id = v_company AND dl.id = t.dnl
                WHERE t.q + app._dn_line_returned(dl.id) > dl.qty_base) THEN
      RAISE EXCEPTION 'over_returned';
    END IF;
    FOR l IN
      SELECT dl.sales_order_line_id AS ol, sum(rl.qty_base) AS q
        FROM public.delivery_return_lines rl
        JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id AND dl.sales_order_line_id IS NOT NULL
       GROUP BY dl.sales_order_line_id
    LOOP
      IF l.q + app._order_line_returned(l.ol) + app._order_line_on_documents(l.ol, 'credit_note', false)
         > app._order_line_delivered(l.ol) THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
      IF app._order_line_on_documents(l.ol, 'invoice', false) > app._order_line_delivered(l.ol) - app._order_line_returned(l.ol) - l.q THEN
        RAISE EXCEPTION 'return_invoiced';
      END IF;
    END LOOP;
    IF EXISTS (SELECT 1
                 FROM public.delivery_return_lines rl
                 JOIN public.delivery_note_lines dl ON dl.company_id = rl.company_id AND dl.id = rl.delivery_note_line_id
                WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
                  AND app._dn_line_invoiced(dl.id)) THEN
      RAISE EXCEPTION 'return_invoiced';
    END IF;

    IF EXISTS (SELECT 1 FROM public.delivery_return_lines x
                WHERE x.company_id = v_company AND x.delivery_return_id = r.id AND x.return_to = 'damaged') THEN
      SELECT x.id INTO v_damaged FROM public.locations x WHERE x.company_id = v_company AND x.kind = 'damaged' AND x.active
       ORDER BY x.created_at LIMIT 1;
      IF v_damaged IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;

    v_year := extract(year FROM r.return_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_return', v_year);

    -- 0901: company row (share), then the item_costs row of every returned item in item_id order, before any
    -- stock write (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
    PERFORM app._lock_stock_items(v_company, ARRAY(
      SELECT x.item_id FROM public.delivery_return_lines x
       WHERE x.company_id = v_company AND x.delivery_return_id = r.id));

    FOR l IN
      SELECT rl.*, it.tracks_batches
        FROM public.delivery_return_lines rl
        JOIN public.items it ON it.company_id = rl.company_id AND it.id = rl.item_id
       WHERE rl.company_id = v_company AND rl.delivery_return_id = r.id
       ORDER BY rl.position
    LOOP
      v_loc := CASE l.return_to WHEN 'stock' THEN r.location_id ELSE v_damaged END;
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      IF NOT l.tracks_batches THEN
        PERFORM app._post_stock_movement(l.item_id, v_loc, NULL, 'customer_return', l.qty_base, NULL,
                                         'delivery_return_line', l.id, v_project, now(), 0);
        CONTINUE;
      END IF;
      v_left := l.qty_base;
      FOR b IN
        SELECT m.batch_id, -sum(m.qty_base) AS out_q
          FROM public.stock_movements m
         WHERE m.company_id = v_company AND m.source_type = 'delivery_note_line' AND m.source_id = l.delivery_note_line_id
           AND m.movement_type = 'delivery' AND (l.batch_id IS NULL OR m.batch_id = l.batch_id)
         GROUP BY m.batch_id
         ORDER BY min(m.seq)
      LOOP
        EXIT WHEN v_left <= 0;
        SELECT b.out_q - coalesce(sum(m.qty_base), 0) INTO v_avail
          FROM public.stock_movements m
          JOIN public.delivery_return_lines x ON x.company_id = m.company_id AND x.id = m.source_id
         WHERE m.company_id = v_company AND m.source_type = 'delivery_return_line' AND m.movement_type = 'customer_return'
           AND x.delivery_note_line_id = l.delivery_note_line_id AND m.batch_id = b.batch_id;
        v_take := least(v_left, v_avail);
        IF v_take > 0 THEN
          PERFORM app._post_stock_movement(l.item_id, v_loc, b.batch_id, 'customer_return', v_take, NULL,
                                           'delivery_return_line', l.id, v_project, now(), 0);
          v_left := v_left - v_take;
        END IF;
      END LOOP;
      IF v_left > 0 THEN
        RAISE EXCEPTION 'over_returned';
      END IF;
    END LOOP;

    UPDATE public.delivery_returns
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = r.id;
    RETURN v_number;
  END
  $$;

-- Copied from 0028_sales_documents.sql:1208-1248; changed only the 0901 lock block.
CREATE OR REPLACE FUNCTION app.cancel_delivery_note(p_delivery_note_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    d public.delivery_notes%ROWTYPE;
    m record;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF d.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF d.status = 'posted' THEN
      IF app._delivery_note_linked(d.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      PERFORM app._require_open_project(d.project_id);
      -- 0901: company row (share), then the item_costs row of every item to mirror in item_id order, before the
      -- first reversal (the 0756 order of app._post_delivery_note / app.transfer_stock_batch_once).
      PERFORM app._lock_stock_items(v_company, ARRAY(
        SELECT sm.item_id
          FROM public.stock_movements sm
         WHERE sm.company_id = v_company AND sm.source_type = 'delivery_note_line' AND sm.movement_type = 'delivery'
           AND sm.source_id IN (SELECT x.id FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id)));
      FOR m IN
        SELECT sm.id, sm.source_id
          FROM public.stock_movements sm
         WHERE sm.company_id = v_company AND sm.source_type = 'delivery_note_line' AND sm.movement_type = 'delivery'
           AND sm.source_id IN (SELECT x.id FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id)
         ORDER BY sm.seq
      LOOP
        PERFORM app._reverse_stock_movement(m.id, p_reason, 'delivery_note_line', m.source_id);
      END LOOP;
    END IF;
    UPDATE public.delivery_notes
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = d.id;
  END
  $$;

-- Copied from 0025_purchasing.sql:903-944; changed only the 0901 lock block.
CREATE OR REPLACE FUNCTION app.cancel_receipt(p_receipt_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    l record;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status = 'posted' THEN
      IF app._receipt_linked(r.id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      -- 0901: company row (share), then the item_costs row of every item to mirror in item_id order, before the
      -- first reversal (the 0756 order of app._post_receipt / app.transfer_stock_batch_once).
      PERFORM app._lock_stock_items(v_company, ARRAY(
        SELECT sm.item_id
          FROM public.receipt_lines x
          JOIN public.stock_movements sm ON sm.company_id = x.company_id AND sm.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.receipt_id = r.id));
      FOR l IN
        SELECT x.id, x.stock_movement_id FROM public.receipt_lines x
         WHERE x.company_id = v_company AND x.receipt_id = r.id AND x.stock_movement_id IS NOT NULL
         ORDER BY x.position
      LOOP
        PERFORM app._reverse_stock_movement(l.stock_movement_id, p_reason, 'receipt_line', l.id);
      END LOOP;
    ELSIF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    UPDATE public.receipts
       SET status = 'cancelled', cancel_reason = btrim(p_reason), cancelled_by = app.current_user_id(), cancelled_at = now()
     WHERE id = r.id;
  END
  $$;

ALTER FUNCTION app.post_credit_note(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_credit_note(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_credit_note(uuid) TO app_user;
ALTER FUNCTION app.confirm_supplier_invoice(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) TO app_user;
ALTER FUNCTION app.post_delivery_return(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_delivery_return(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_delivery_return(uuid) TO app_user;
ALTER FUNCTION app.cancel_delivery_note(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cancel_delivery_note(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_delivery_note(uuid, text) TO app_user;
ALTER FUNCTION app.cancel_receipt(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.cancel_receipt(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.cancel_receipt(uuid, text) TO app_user;
