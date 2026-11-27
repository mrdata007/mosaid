-- 0666: W2-C, a credit note's "Retour en stock" for a lot-tracked item (trade swarm EPI-004, 2026-11-26).
-- REVIEW STOP: stock moves on a money document.
--
-- Before: app.post_credit_note refused every return to stock of a lot-tracked item (batch_required) and the
-- delivery-note return refuses an invoiced line ("Déjà facturé : faites un avoir"): no way back to stock.
-- That refusal of the delivery-note return STAYS (an invoiced line is corrected by a credit note only).
--
-- 1. invoice_lines.return_batch_id (nullable): the lot a credit note line puts back into stock. Only on a
--    line that returns to stock (CHECK), of that line's item (FK company, item, batch).
-- 2. app._credit_delivered_batches(original invoice line) (internal): per lot, what that invoice line
--    delivered and is not back yet = delivery movements (minus their reversals) of the line itself
--    (a counter sale, source invoice_line), of its delivery-note line, or else of every delivery-note
--    line of its order line; minus what came back by delivery-note returns (BL returns) of those note
--    lines; minus the customer returns already posted by credit notes of that line. (Review S1: the BL
--    returns were not subtracted; edited in place, 0666 is not merged yet.)
-- 3. Read app.credit_return_lots(invoice) (sales.manage or sales.post, the Avoir dialog): per lot-tracked
--    line of a posted invoice, the lots it delivered (with that quantity) first, then the item's other
--    lots (at most 30), newest expiry first.
-- 4. app.set_credit_return_batches(credit note, [{invoice_line_id (the ORIGINAL line), batch_id}])
--    (sales.manage; credit_notes.create calls it in the same statement as app.create_credit_note_once):
--    a draft only (the same value again on a posted note is a no-op, so a replayed create answers the
--    same id); a line that does not return to stock, a lot of another item, or an item without lot
--    tracking -> invalid_event. Returns the credit note id.
-- 5. app.post_credit_note (0403 body, the latest): a lot-tracked return line goes into its chosen lot;
--    without one, into the lots its invoice line delivered (newest expiry first, each up to what it
--    delivered and is not back yet); when those do not cover it -> batch_required, as before. Several
--    movements may then carry the same credit note line (as a delivery-note line over several lots).
--    Nothing else changes (ceilings, dates, mentions, numbering, locations).
-- Lane note: W2-D (0675-0679) may restate post_credit_note for the HT / VAT rounding fix; whoever merges
-- second restates THIS body (or theirs) so both changes stay.

ALTER TABLE public.invoice_lines ADD COLUMN return_batch_id uuid;
ALTER TABLE public.invoice_lines
  ADD CONSTRAINT invoice_lines_return_batch_fk FOREIGN KEY (company_id, item_id, return_batch_id)
    REFERENCES public.batches (company_id, item_id, id),
  ADD CONSTRAINT invoice_lines_return_batch_check CHECK (return_batch_id IS NULL OR return_to IS NOT NULL);

CREATE FUNCTION app._credit_delivered_batches(p_line_id uuid)
  RETURNS TABLE (batch_id uuid, batch_number text, expiry_date date, qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH il AS (
      SELECT x.* FROM public.invoice_lines x WHERE x.company_id = app.current_company_id() AND x.id = p_line_id
    ),
    -- the delivery-note lines this invoice line stands on: its own, else every note line of its order line
    dnl AS (
      SELECT dl.id
        FROM il, public.delivery_note_lines dl
       WHERE dl.company_id = il.company_id
         AND ((il.delivery_note_line_id IS NOT NULL AND dl.id = il.delivery_note_line_id)
              OR (il.delivery_note_line_id IS NULL AND il.sales_order_line_id IS NOT NULL AND dl.sales_order_line_id = il.sales_order_line_id))
    ),
    -- out per lot: deliveries (minus their reversals), minus what came back by a delivery-note return (BL return,
    -- source delivery_return_line, minus a cancelled return's reversal), per note line or per order line
    out AS (
      SELECT m.batch_id, -sum(m.qty_base) AS q
        FROM il, public.stock_movements m
       WHERE m.company_id = il.company_id AND m.item_id = il.item_id AND m.batch_id IS NOT NULL
         AND ((m.movement_type IN ('delivery', 'reversal') AND m.source_type = 'invoice_line' AND m.source_id = il.id)
              OR (m.movement_type IN ('delivery', 'reversal') AND m.source_type = 'delivery_note_line' AND m.source_id IN (SELECT id FROM dnl))
              OR (m.movement_type IN ('customer_return', 'reversal') AND m.source_type = 'delivery_return_line'
                  AND m.source_id IN (SELECT rl.id FROM public.delivery_return_lines rl
                                       WHERE rl.company_id = il.company_id AND rl.delivery_note_line_id IN (SELECT id FROM dnl))))
       GROUP BY m.batch_id
    ),
    back AS (
      SELECT m.batch_id, sum(m.qty_base) AS q
        FROM il, public.invoice_lines cl
        JOIN public.stock_movements m ON m.company_id = cl.company_id AND m.source_type = 'invoice_line' AND m.source_id = cl.id
       WHERE cl.company_id = il.company_id AND cl.corrects_line_id = il.id
         AND m.movement_type IN ('customer_return', 'reversal') AND m.batch_id IS NOT NULL
       GROUP BY m.batch_id
    )
    SELECT o.batch_id, b.batch_number, b.expiry_date, (o.q - coalesce(k.q, 0))::numeric(14,3)
      FROM out o
      JOIN public.batches b ON b.company_id = app.current_company_id() AND b.id = o.batch_id
      LEFT JOIN back k ON k.batch_id = o.batch_id
     WHERE o.q - coalesce(k.q, 0) > 0
  $$;

CREATE FUNCTION app.credit_return_lots(p_invoice_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_any_permission(ARRAY['sales.manage', 'sales.post']);
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_invoice_id AND i.kind = 'invoice') THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object('invoiceLineId', l.id, 'itemId', l.item_id, 'lots', l.lots) ORDER BY l.position)
        FROM (
          SELECT il.id, il.item_id, il.position,
                 coalesce((
                   SELECT jsonb_agg(jsonb_build_object('batchId', z.batch_id, 'batchNumber', z.batch_number, 'expiryDate', z.expiry_date,
                                                       'deliveredQtyBase', z.delivered::text)
                                    ORDER BY z.delivered IS NULL, z.expiry_date DESC NULLS FIRST, z.batch_number)
                     FROM (
                       SELECT d.batch_id, d.batch_number, d.expiry_date, d.qty_base AS delivered
                         FROM app._credit_delivered_batches(il.id) d
                       UNION ALL
                       SELECT o.batch_id, o.batch_number, o.expiry_date, NULL
                         FROM (SELECT b.id AS batch_id, b.batch_number, b.expiry_date
                                 FROM public.batches b
                                WHERE b.company_id = v_company AND b.item_id = il.item_id
                                  AND NOT EXISTS (SELECT 1 FROM app._credit_delivered_batches(il.id) d2 WHERE d2.batch_id = b.id)
                                ORDER BY b.expiry_date DESC NULLS FIRST, b.batch_number
                                LIMIT 30) o
                     ) z), '[]'::jsonb) AS lots
            FROM public.invoice_lines il
            JOIN public.items it ON it.company_id = il.company_id AND it.id = il.item_id
           WHERE il.company_id = v_company AND il.invoice_id = p_invoice_id AND it.tracks_batches
        ) l), '[]'::jsonb);
  END
  $$;

CREATE FUNCTION app.set_credit_return_batches(p_credit_note_id uuid, p_batches jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    cn public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    e jsonb;
    v_line uuid;
    v_batch uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF p_batches IS NULL OR jsonb_typeof(p_batches) = 'null' THEN
      RETURN p_credit_note_id;
    END IF;
    PERFORM app._json_array(p_batches);
    IF jsonb_array_length(p_batches) = 0 THEN
      RETURN p_credit_note_id;
    END IF;
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id AND x.kind = 'credit_note' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_batches) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['invoice_line_id', 'batch_id']);
      v_line := app._j_uuid(e, 'invoice_line_id');
      v_batch := app._j_uuid(e, 'batch_id');
      SELECT * INTO l FROM public.invoice_lines x
       WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.corrects_line_id = v_line;
      IF NOT FOUND OR v_batch IS NULL OR l.return_to IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.items it WHERE it.company_id = v_company AND it.id = l.item_id AND it.tracks_batches)
         OR NOT EXISTS (SELECT 1 FROM public.batches b WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.id = v_batch) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      CONTINUE WHEN l.return_batch_id IS NOT DISTINCT FROM v_batch;
      IF cn.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      UPDATE public.invoice_lines SET return_batch_id = v_batch WHERE id = l.id;
    END LOOP;
    RETURN cn.id;
  END
  $$;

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
      v_loc := CASE l.return_to WHEN 'stock' THEN v_stock ELSE v_damaged END;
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

DO $$
DECLARE
  f text;
BEGIN
  EXECUTE 'ALTER FUNCTION app._credit_delivered_batches(uuid) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._credit_delivered_batches(uuid) FROM PUBLIC';
  FOREACH f IN ARRAY ARRAY['app.credit_return_lots(uuid)', 'app.set_credit_return_batches(uuid,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
