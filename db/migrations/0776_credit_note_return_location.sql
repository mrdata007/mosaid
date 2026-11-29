-- 0776: Block C3 — credit note "Retour en stock" returns goods to the store the original delivery took
-- them from (falling back to the default store only when there is no active non-damaged delivery store).
-- 'damaged' keeps today's rule.
-- Source definition copied from db/migrations/0737_credit_note_per_rate.sql:454-648.

-- Active non-damaged location from which the original invoice line / sales order line was delivered.
CREATE FUNCTION app._credit_return_location(
  p_company uuid,
  p_corrects_line_id uuid,
  p_sales_order_line_id uuid,
  p_item_id uuid,
  p_batch_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH il AS (
      SELECT x.id, x.delivery_note_line_id, x.sales_order_line_id
        FROM public.invoice_lines x
       WHERE x.company_id = p_company AND x.id = p_corrects_line_id
    ),
    dnl AS (
      SELECT dl.id
        FROM public.delivery_note_lines dl
       WHERE dl.company_id = p_company
         AND (dl.id IN (SELECT il.delivery_note_line_id FROM il WHERE il.delivery_note_line_id IS NOT NULL)
              OR (NOT EXISTS (SELECT 1 FROM il WHERE il.delivery_note_line_id IS NOT NULL)
                  AND dl.sales_order_line_id = coalesce((SELECT il.sales_order_line_id FROM il), p_sales_order_line_id)))
    )
    SELECT m.location_id
      FROM public.stock_movements m
      JOIN public.locations loc ON loc.company_id = m.company_id AND loc.id = m.location_id
     WHERE m.company_id = p_company
       AND m.item_id = p_item_id
       AND loc.active
       AND loc.kind <> 'damaged'
       AND m.movement_type IN ('delivery', 'reversal')
       AND (p_batch_id IS NULL OR m.batch_id = p_batch_id)
       AND ((m.source_type = 'delivery_note_line' AND m.source_id IN (SELECT id FROM dnl))
            OR (m.source_type = 'invoice_line' AND m.source_id IN (SELECT id FROM il)))
     GROUP BY m.location_id
    HAVING -sum(m.qty_base) > 0
     ORDER BY max(m.seq) DESC, m.location_id
     LIMIT 1
  $$;

-- Copied from 0737_credit_note_per_rate.sql:454-648; changed only return_to='stock' location resolution.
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

ALTER FUNCTION app._credit_return_location(uuid, uuid, uuid, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_return_location(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC;

ALTER FUNCTION app.post_credit_note(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_credit_note(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_credit_note(uuid) TO app_user;
