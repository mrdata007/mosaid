-- 0120: Gemini money / stock review, group A (sales side). Review:
-- docs/reviews/feature-plan-4b-web-2026-11-18-gemini-money-stock.md. REVIEW STOP: money and stock.
-- Every function below is the live body (file named in its section) plus the marked 0120 lines;
-- CREATE OR REPLACE keeps owners, grants, SECURITY DEFINER and search_path.
--
-- H1  Credit notes with return_to brought goods back that were never delivered (an 'order' invoice
--     posts no stock) and could be repeated. New app._credit_return_over: per corrected invoice line,
--     returns (this note + posted ones, + drafts at create) may not exceed what was delivered: the
--     delivery note line's qty_base (posted note) for a line made from a note, and / or the order
--     line's delivered qty_base (posted notes) minus every return on that order line. A line with
--     neither (nothing delivered) cannot be returned. create_credit_note and post_credit_note ->
--     over_credit; post locks the order lines first (same order as the ceiling).
-- H1d app._delivery_note_linked (so app.cancel_delivery_note -> document_linked): cancelling a posted
--     note is refused when POSTED returns on one of its order lines would then exceed what stays delivered.
-- H2  An item line of an order invoice (app._write_invoice_lines) or order delivery note
--     (app._insert_delivery_lines) without sales_order_line_id takes the order's only line of that
--     item; none or several -> invalid_event. app.post_invoice no longer delivers an unlinked item
--     line on an order (invalid_event; only old drafts can still hold one).
-- H10 app.create_invoice locks the order FOR SHARE; app.post_invoice locks it FOR SHARE and refuses a
--     cancelled order (invalid_transition); app.close_sales_order locks the order lines (id order,
--     FOR NO KEY UPDATE, as app._invoice_over_order) and refuses while an item line is invoiced
--     (invoices incl. drafts, minus posted credit notes, by qty_base) above delivered -> over_invoiced.
--     app.cancel_sales_order is unchanged: it locks the order FOR UPDATE, so it now waits for a
--     create_invoice in progress and then sees its draft (document_linked).
-- H11 Lock order: app._post_delivery_note, app.cancel_delivery_note and app.post_credit_note take the
--     company row (share) and every item_costs row in item_id order before any stock move;
--     app.post_credit_note locks the credit note and its invoice together in id order;
--     app._record_payment refuses a credit note before any lock and pre-locks invoices only.
-- M1a app._write_quote_lines: a stored approved line excuses ONE identical new line from the discount
--     limit (consumed), not every copy.
-- M2  (delivery part) app._post_delivery_note: suggest_batches runs after the item_costs lock (H11 pre-lock).
-- M3  app.create_invoice_from_delivery_notes locks the notes FOR NO KEY UPDATE (was FOR SHARE).
-- M9a app.create_credit_note: qty_base of a credit line = the rest of the invoice line's qty_base when
--     all that is left is credited, else pro rata (round 3); no longer to_base_qty of a rounded qty.
--     A delivery whose order-unit quantity rounds to 0.000 is still refused (invalid_quantity) by
--     app.create_invoice_from_delivery_notes: unchanged, it needs a pricing decision.
--     A base quantity that rounds to 0 is refused (invalid_quantity) only on a return line (return_to
--     set); a money-only credit keeps the smallest step 0.001 (QA-M4: it passed before 0120).
--
-- Error codes: over_credit, document_linked, invalid_event, invalid_transition, over_invoiced,
-- invalid_quantity, discount_over_limit, and those of the functions called.

-- ---------------------------------------------------------------------------------------------
-- 1. H1: the return cap (new internal helper)
-- ---------------------------------------------------------------------------------------------

-- Internal: true when the return lines (return_to set) of credit note p_credit_note_id would bring
-- back more than was delivered. Per corrected invoice line:
--   * made from a delivery note line: that note line's qty_base when the note is posted (else 0),
--     minus every return on invoice lines of that note line;
--   * naming an order line: the order line's delivered qty_base (posted notes), minus every return
--     on invoice lines of that order line;
--   * both: both caps; neither (nothing was ever delivered for it): any return is over.
-- Returns counted: this credit note, posted credit notes, and draft ones when p_with_drafts.
CREATE FUNCTION app._credit_return_over(p_credit_note_id uuid, p_with_drafts boolean) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    mine AS MATERIALIZED (
      SELECT il.delivery_note_line_id AS dnl, il.sales_order_line_id AS ol
        FROM public.invoice_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.invoice_lines il ON il.company_id = x.company_id AND il.id = x.corrects_line_id
       WHERE x.invoice_id = p_credit_note_id AND x.return_to IS NOT NULL
    ),
    back AS MATERIALIZED (
      SELECT x.qty_base AS q, il.delivery_note_line_id AS dnl, il.sales_order_line_id AS ol
        FROM public.invoice_lines x
        JOIN co ON x.company_id = co.id
        JOIN public.invoices cn ON cn.company_id = x.company_id AND cn.id = x.invoice_id
        JOIN public.invoice_lines il ON il.company_id = x.company_id AND il.id = x.corrects_line_id
       WHERE x.return_to IS NOT NULL AND cn.kind = 'credit_note'
         AND (cn.id = p_credit_note_id OR cn.status = 'posted' OR (p_with_drafts AND cn.status = 'draft'))
         AND (il.delivery_note_line_id IN (SELECT mine.dnl FROM mine) OR il.sales_order_line_id IN (SELECT mine.ol FROM mine))
    )
    SELECT EXISTS (SELECT 1 FROM mine WHERE mine.dnl IS NULL AND mine.ol IS NULL)
        OR EXISTS (
             SELECT 1 FROM (SELECT DISTINCT mine.dnl FROM mine WHERE mine.dnl IS NOT NULL) m
              WHERE (SELECT coalesce(sum(b.q), 0) FROM back b WHERE b.dnl = m.dnl)
                  > (SELECT coalesce(sum(dl.qty_base), 0)
                       FROM public.delivery_note_lines dl
                       JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                      WHERE dl.company_id = (SELECT co.id FROM co) AND dl.id = m.dnl AND d.status = 'posted'))
        OR EXISTS (
             SELECT 1 FROM (SELECT DISTINCT mine.ol FROM mine WHERE mine.ol IS NOT NULL) m
              WHERE (SELECT coalesce(sum(b.q), 0) FROM back b WHERE b.ol = m.ol)
                  > (SELECT coalesce(sum(dl.qty_base), 0)
                       FROM public.delivery_note_lines dl
                       JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                      WHERE dl.company_id = (SELECT co.id FROM co) AND dl.sales_order_line_id = m.ol AND d.status = 'posted'))
  $$;
ALTER FUNCTION app._credit_return_over(uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._credit_return_over(uuid, boolean) FROM PUBLIC;


-- ---------------------------------------------------------------------------------------------
-- 2. create_credit_note (0031 body + H1 return cap + M9a qty_base)
-- ---------------------------------------------------------------------------------------------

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
    v_qb numeric(14,3);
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
      -- 0120 (M9a): qty_base follows the invoice line's own qty_base (a line made from a delivery in
      -- another unit keeps the delivered base quantity): all that is left -> the rest of its qty_base,
      -- a part -> pro rata. No longer to_base_qty of the rounded quantity.
      v_qb := NULL;
      IF il.item_id IS NOT NULL THEN
        IF cr.qty + v_qty = il.qty THEN
          v_qb := il.qty_base - (SELECT coalesce(sum(x.qty_base), 0)
                                   FROM public.invoice_lines x
                                   JOIN public.invoices ci ON ci.company_id = x.company_id AND ci.id = x.invoice_id
                                  WHERE x.company_id = v_company AND x.corrects_line_id = il.id AND ci.kind = 'credit_note'
                                    AND ci.status IN ('draft', 'posted'));
        ELSE
          v_qb := round(il.qty_base * v_qty / il.qty, 3);
        END IF;
        -- 0120 (QA-M4): a return needs a real base quantity; a money-only credit (no return_to) whose
        -- share rounds to 0 keeps the smallest step 0.001 (invoice_lines needs qty_base > 0).
        IF v_qb <= 0 THEN
          IF v_ret IS NOT NULL THEN
            RAISE EXCEPTION 'invalid_quantity';
          END IF;
          v_qb := 0.001;
        END IF;
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              v_qb,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note);
    END LOOP;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    -- 0120 (H1): goods come back only up to what was delivered minus what already came back (draft
    -- and posted returns counted here; post checks again with posted ones, lines locked).
    IF app._credit_return_over(v_id, true) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;
    RETURN v_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 3. post_credit_note (0035 body + H1 cap at post + H11 lock order)
-- ---------------------------------------------------------------------------------------------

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
    v_inv uuid;
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('sales.post');
    v_company := app.current_company_id();
    -- 0120 (H11): the credit note and its invoice locked together in id order (as _record_payment
    -- locks invoices), not credit note first then invoice.
    SELECT x.corrects_invoice_id INTO v_inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id;
    PERFORM 1 FROM public.invoices x
     WHERE x.company_id = v_company AND x.id IN (p_credit_note_id, v_inv)
     ORDER BY x.id FOR UPDATE;
    SELECT * INTO cn FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_credit_note_id;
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
    -- 0120 (H1): the return cap, the order lines of the return lines locked first (id order, as
    -- app._invoice_over_order and app._delivery_note_linked) so a note cancel waits for us or we see it.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company
       AND ol.id IN (SELECT il2.sales_order_line_id
                       FROM public.invoice_lines x JOIN public.invoice_lines il2 ON il2.id = x.corrects_line_id
                      WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL)
     ORDER BY ol.id FOR NO KEY UPDATE;
    IF app._credit_return_over(cn.id, false) THEN
      RAISE EXCEPTION 'over_credit';
    END IF;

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

    -- 0120 (H11, M2): the company (share) then every item's cost row in item_id order, before any
    -- stock move or batch plan, so two documents with the same items in another order cannot deadlock.
    PERFORM 1 FROM public.companies co WHERE co.id = v_company FOR SHARE;
    FOR v_item IN SELECT DISTINCT x.item_id FROM public.invoice_lines x
                    WHERE x.company_id = v_company AND x.invoice_id = cn.id AND x.return_to IS NOT NULL ORDER BY x.item_id LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;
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
-- 4. _delivery_note_linked (0077 body + H1d returned goods)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._delivery_note_linked(p_delivery_note_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = app.current_company_id()
       AND ol.id IN (SELECT x.sales_order_line_id FROM public.delivery_note_lines x
                      WHERE x.company_id = app.current_company_id() AND x.delivery_note_id = p_delivery_note_id)
     ORDER BY ol.id FOR NO KEY UPDATE;
    RETURN EXISTS (SELECT 1 FROM public.delivery_note_lines dl
                    WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                      AND app._dn_line_invoiced(dl.id))
        OR EXISTS (
             SELECT 1
               FROM (SELECT dl.sales_order_line_id AS ol, sum(dl.qty_base) AS q
                       FROM public.delivery_note_lines dl
                       JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                      WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                        AND d.status = 'posted' AND dl.sales_order_line_id IS NOT NULL
                      GROUP BY dl.sales_order_line_id) n
               JOIN app.order_line_invoicing(ARRAY(SELECT x.sales_order_line_id FROM public.delivery_note_lines x
                                                    WHERE x.company_id = app.current_company_id()
                                                      AND x.delivery_note_id = p_delivery_note_id
                                                      AND x.sales_order_line_id IS NOT NULL)) f ON f.order_line_id = n.ol
               JOIN public.sales_orders o ON o.company_id = app.current_company_id() AND o.id = f.sales_order_id
              WHERE f.delivered IS NOT NULL AND (f.invoice_policy = 'delivery' OR o.status = 'closed')
                AND (SELECT coalesce(sum(CASE WHEN i.kind = 'invoice' THEN 1 ELSE -1 END * coalesce(il.qty_base, il.qty)), 0)
                       FROM public.invoice_lines il
                       JOIN public.invoices i ON i.company_id = il.company_id AND i.id = il.invoice_id
                      WHERE il.company_id = app.current_company_id() AND il.sales_order_line_id = n.ol
                        AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note'))
                    > f.delivered - n.q)
        -- 0120 (H1d): goods of an order line came back on POSTED credit notes; the cancel would leave
        -- more returned than delivered on that line.
        OR EXISTS (
             SELECT 1
               FROM (SELECT dl.sales_order_line_id AS ol, sum(dl.qty_base) AS q
                       FROM public.delivery_note_lines dl
                       JOIN public.delivery_notes d ON d.company_id = dl.company_id AND d.id = dl.delivery_note_id
                      WHERE dl.company_id = app.current_company_id() AND dl.delivery_note_id = p_delivery_note_id
                        AND d.status = 'posted' AND dl.sales_order_line_id IS NOT NULL
                      GROUP BY dl.sales_order_line_id) n
              WHERE (SELECT coalesce(sum(x.qty_base), 0)
                       FROM public.invoice_lines x
                       JOIN public.invoices cn ON cn.company_id = x.company_id AND cn.id = x.invoice_id
                       JOIN public.invoice_lines il ON il.company_id = x.company_id AND il.id = x.corrects_line_id
                      WHERE x.company_id = app.current_company_id() AND x.return_to IS NOT NULL
                        AND cn.kind = 'credit_note' AND cn.status = 'posted' AND il.sales_order_line_id = n.ol)
                  > (SELECT coalesce(sum(dl2.qty_base), 0)
                       FROM public.delivery_note_lines dl2
                       JOIN public.delivery_notes d2 ON d2.company_id = dl2.company_id AND d2.id = dl2.delivery_note_id
                      WHERE dl2.company_id = app.current_company_id() AND dl2.sales_order_line_id = n.ol AND d2.status = 'posted')
                    - n.q);
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 5. cancel_delivery_note (0028 body + H11 item_costs pre-lock)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.cancel_delivery_note(p_delivery_note_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    d public.delivery_notes%ROWTYPE;
    m record;
    v_item uuid;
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
      -- 0120 (H11, M2): the company (share) then every item's cost row in item_id order, before any
      -- stock move or batch plan, so two documents with the same items in another order cannot deadlock.
      PERFORM 1 FROM public.companies co WHERE co.id = v_company FOR SHARE;
      FOR v_item IN SELECT DISTINCT x.item_id FROM public.delivery_note_lines x
                      WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.item_id LOOP
        PERFORM app._lock_item_costs(v_company, v_item);
      END LOOP;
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


-- ---------------------------------------------------------------------------------------------
-- 6. _write_invoice_lines (0029 body + H2)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
  BEGIN
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat, ARRAY['sales_order_line_id', 'vat_exemption_note']) x);
    DELETE FROM public.invoice_lines WHERE company_id = v_company AND invoice_id = p_invoice_id;
    FOREACH u IN ARRAY v_lines LOOP
      v_ol := app._j_uuid(u.extra, 'sales_order_line_id');
      IF v_ol IS NOT NULL AND (p_order_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM public.sales_order_lines ol
            WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id
              AND ol.item_id IS NOT DISTINCT FROM u.item_id)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- 0120 (H2): on an order, an item line without an order line takes the order's only line of
      -- that item; none or several -> invalid_event (so it always counts in the ceiling).
      IF v_ol IS NULL AND p_order_id IS NOT NULL AND u.item_id IS NOT NULL THEN
        SELECT min(ol.id::text)::uuid INTO v_ol
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.sales_order_id = p_order_id AND ol.item_id = u.item_id
        HAVING count(*) = 1;
        IF v_ol IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'));
    END LOOP;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(x.ht_centimes), 0)::bigint AS ht, coalesce(sum(x.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(x.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) x) s
     WHERE i.id = p_invoice_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 7. _insert_delivery_lines (0028 body + H2)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._insert_delivery_lines(p_dn_id uuid, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_desc text;
    v_name text;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_ol uuid;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'sales_order_line_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_desc := app._j_text(l, 'description');
      v_qty := app._j_num(l, 'qty');
      v_ol := app._j_uuid(l, 'sales_order_line_id');
      IF v_item IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT i.name, coalesce(v_unit, i.base_unit_id) INTO v_name, v_unit
        FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(v_item, v_unit, v_qty::numeric(14,3));
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_ol IS NOT NULL THEN
        IF p_order_id IS NULL OR NOT EXISTS (
             SELECT 1 FROM public.sales_order_lines ol
              WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.sales_order_id = p_order_id AND ol.item_id = v_item) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      ELSIF p_order_id IS NOT NULL THEN
        -- The order's only line of this item, if there is exactly one.
        SELECT min(ol.id::text)::uuid INTO v_ol
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.sales_order_id = p_order_id AND ol.item_id = v_item
        HAVING count(*) = 1;
        -- 0120 (H2): none or several -> invalid_event (the line would escape over_delivered).
        IF v_ol IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
      INSERT INTO public.delivery_note_lines (company_id, delivery_note_id, position, item_id, description, unit_id, qty, qty_base,
                                              sales_order_line_id)
      VALUES (v_company, p_dn_id, pos, v_item, coalesce(v_desc, v_name), v_unit, v_qty::numeric(14,3), v_qty_base, v_ol);
    END LOOP;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 8. _post_delivery_note (0028 body + H11 / M2 item_costs pre-lock before suggest_batches)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._post_delivery_note(p_delivery_note_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    d public.delivery_notes%ROWTYPE;
    l public.delivery_note_lines%ROWTYPE;
    v_order_status app.sales_order_status;
    v_tracks boolean;
    v_project uuid;
    v_posted numeric(14,3);
    v_year integer;
    v_number integer;
    b record;
    v_item uuid;
  BEGIN
    SELECT * INTO d FROM public.delivery_notes x WHERE x.company_id = v_company AND x.id = p_delivery_note_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF d.delivery_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF d.sales_order_id IS NOT NULL THEN
      -- Lock order: document row -> its order (serialises two notes on one order).
      SELECT o.status INTO v_order_status FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = d.sales_order_id FOR UPDATE;
      IF v_order_status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.sales_order_line_id AS ol, sum(x.qty_base) AS q
                     FROM public.delivery_note_lines x
                    WHERE x.company_id = v_company AND x.delivery_note_id = d.id AND x.sales_order_line_id IS NOT NULL
                    GROUP BY x.sales_order_line_id) t
             JOIN public.sales_order_lines s ON s.id = t.ol
            WHERE t.q + app._order_line_delivered(t.ol) > s.qty_base) THEN
        RAISE EXCEPTION 'over_delivered';
      END IF;
    END IF;
    PERFORM app._require_open_project(d.project_id);

    v_year := extract(year FROM d.delivery_date)::integer;
    v_number := app.next_document_number(v_company, 'delivery_note', v_year);

    -- 0120 (H11, M2): the company (share) then every item's cost row in item_id order, before any
    -- stock move or batch plan, so two documents with the same items in another order cannot deadlock.
    PERFORM 1 FROM public.companies co WHERE co.id = v_company FOR SHARE;
    FOR v_item IN SELECT DISTINCT x.item_id FROM public.delivery_note_lines x
                    WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.item_id LOOP
      PERFORM app._lock_item_costs(v_company, v_item);
    END LOOP;

    FOR l IN SELECT * FROM public.delivery_note_lines x WHERE x.company_id = v_company AND x.delivery_note_id = d.id ORDER BY x.position LOOP
      v_project := CASE WHEN app._is_made_item(l.item_id) THEN NULL ELSE d.project_id END;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks THEN
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(l.item_id, d.location_id, l.qty_base) s LOOP
          PERFORM app._post_stock_movement(
            l.item_id, d.location_id, b.batch_id, 'delivery', b.qty_base, NULL,
            'delivery_note_line', l.id, v_project, now(), 0);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < l.qty_base THEN
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        PERFORM app._post_stock_movement(
          l.item_id, d.location_id, NULL, 'delivery', l.qty_base, NULL,
          'delivery_note_line', l.id, v_project, now(), 0);
      END IF;
    END LOOP;

    UPDATE public.delivery_notes
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now()
     WHERE id = d.id;
    RETURN v_number;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 9. create_invoice (0077 body + H10 order lock)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.create_invoice(
  p_customer_id uuid,
  p_lines jsonb,
  p_invoice_date date DEFAULT NULL,
  p_due_date date DEFAULT NULL,
  p_sales_order_id uuid DEFAULT NULL,
  p_project_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    o public.sales_orders%ROWTYPE;
    v_project uuid := p_project_id;
    v_incl boolean;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.prices_include_vat INTO v_incl FROM public.companies c WHERE c.id = v_company;
    IF p_sales_order_id IS NOT NULL THEN
      -- 0120 (H10): FOR SHARE, so orders.cancel / orders.close wait for this draft (and we see theirs).
      SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_sales_order_id FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF o.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
      IF o.status = 'cancelled' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_project := coalesce(v_project, o.project_id);
      v_incl := o.prices_include_vat;
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_due_date IS NOT NULL AND p_invoice_date IS NOT NULL AND p_due_date < p_invoice_date THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, due_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'invoice', p_customer_id, v_project, p_sales_order_id, p_invoice_date, p_due_date, v_incl,
            app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._write_invoice_lines(v_id, v_incl, p_sales_order_id, p_lines);
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 10. post_invoice (0077 body + H10 order lock / cancelled + H2 no counter sale on an order)
-- ---------------------------------------------------------------------------------------------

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
    v_order_status app.sales_order_status;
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
    -- 0120 (H10): the order locked FOR SHARE (orders.close / orders.cancel wait for us); a cancelled
    -- order -> invalid_transition.
    IF i.sales_order_id IS NOT NULL THEN
      SELECT o.status INTO v_order_status FROM public.sales_orders o
       WHERE o.company_id = v_company AND o.id = i.sales_order_id FOR SHARE;
      IF v_order_status = 'cancelled' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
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

    -- 0077: the order lines' ceiling (by item invoice policy), lines locked.
    PERFORM app._invoice_over_order(i.id);

    -- Stock: lines already delivered must still be on posted notes and on no other live invoice;
    -- item lines not delivered yet need a location. 0077 (Verdict 0077, FIX FIRST 1): only a counter
    -- sale line (item, no delivery note line AND no order line) is delivered with the invoice; a line
    -- that names an order line never moves stock here (order goods leave by a delivery note only).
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
                AND x.sales_order_line_id IS NULL
              ORDER BY x.position LOOP
      v_spot := v_spot || jsonb_build_array(jsonb_build_object(
        'item_id', l.item_id, 'description', l.description, 'unit_id', l.unit_id, 'qty', l.qty,
        'sales_order_line_id', l.sales_order_line_id));
      v_spot_ids := v_spot_ids || l.id;
    END LOOP;
    IF cardinality(v_spot_ids) > 0 THEN
      -- 0120 (H2): an item line of an order invoice without its order line is never delivered on the order.
      IF i.sales_order_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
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


-- ---------------------------------------------------------------------------------------------
-- 11. create_invoice_from_delivery_notes (0077 body + M3 lock)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.create_invoice_from_delivery_notes(p_delivery_note_ids uuid[], p_invoice_date date DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_customer uuid;
    v_n integer;
    v_found integer;
    v_modes integer;
    v_incl boolean;
    v_orders integer;
    v_order uuid;
    v_projects integer;
    v_project uuid;
    v_delivery date;
    v_id uuid;
    r record;
    a record;
    pos integer := 0;
    v_qty numeric(14,3);
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Lock order: the notes before anything else. 0120 (M3): FOR NO KEY UPDATE (was FOR SHARE, which
    -- let two callers both pass the "already invoiced" test and make two drafts).
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids)
     ORDER BY d.id FOR NO KEY UPDATE;
    SELECT count(*), count(DISTINCT d.customer_id), min(d.customer_id::text)::uuid,
           count(DISTINCT d.sales_order_id), min(d.sales_order_id::text)::uuid,
           count(DISTINCT coalesce(d.project_id::text, '-')), min(d.project_id::text)::uuid, max(d.delivery_date)
      INTO v_found, v_n, v_customer, v_orders, v_order, v_projects, v_project, v_delivery
      FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids);
    IF v_found <> (SELECT count(DISTINCT x) FROM unnest(p_delivery_note_ids) x) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_notes d
                WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids) AND d.status <> 'posted') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids) AND l.sales_order_line_id IS NULL) THEN
      RAISE EXCEPTION 'price_required';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_note_lines l
                WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
                  AND app._dn_line_invoiced(l.id)) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    SELECT count(DISTINCT o.prices_include_vat), bool_and(o.prices_include_vat) INTO v_modes, v_incl
      FROM public.delivery_note_lines l
      JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
      JOIN public.sales_orders o ON o.id = ol.sales_order_id
     WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids);
    IF v_modes <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(CASE WHEN v_projects = 1 THEN v_project END);

    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, delivery_date,
                                 prices_include_vat, created_by)
    VALUES (v_company, 'invoice', v_customer, CASE WHEN v_projects = 1 THEN v_project END,
            CASE WHEN v_orders = 1 THEN v_order END, p_invoice_date, v_delivery, v_incl, app.current_user_id())
    RETURNING id INTO v_id;

    FOR r IN
      SELECT l.id AS dnl, l.item_id, l.unit_id AS dn_unit, l.qty AS dn_qty, l.qty_base AS dn_qty_base,
             ol.id AS ol, ol.description, ol.unit_id, ol.qty AS ol_qty, ol.qty_base AS ol_qty_base,
             ol.unit_price_centimes, ol.vat_rate_bp
        FROM public.delivery_note_lines l
        JOIN public.delivery_notes d ON d.id = l.delivery_note_id
        JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
       WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
       ORDER BY d.delivery_date, d.number, l.position
    LOOP
      pos := pos + 1;
      v_qty := CASE WHEN r.dn_unit = r.unit_id THEN r.dn_qty
                    ELSE round(r.dn_qty_base * r.ol_qty / r.ol_qty_base, 3) END;
      SELECT * INTO a FROM app._line_amounts(v_qty, r.unit_price_centimes, r.vat_rate_bp, v_incl);
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id)
      VALUES (v_company, v_id, pos, r.item_id, r.description, r.unit_id, v_qty, r.dn_qty_base,
              r.unit_price_centimes, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol);
    END LOOP;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l WHERE l.invoice_id = v_id) s
     WHERE i.id = v_id;
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 12. close_sales_order (0059 body + H10)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.close_sales_order(p_order_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.sales_order_status;
    v_locked boolean;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.sales_order_id = p_order_id AND d.status = 'draft'
     ORDER BY d.id FOR UPDATE;
    SELECT o.status, o.locked INTO v_status, v_locked FROM public.sales_orders o
     WHERE o.company_id = v_company AND o.id = p_order_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' OR v_locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- 0120 (H10): the order lines locked as app._invoice_over_order does (id order, FOR NO KEY UPDATE),
    -- then refused while an item line is invoiced (invoices incl. drafts, minus posted credit notes,
    -- by qty_base: app.order_line_invoicing) above what was delivered: closing would leave it above
    -- its new basis. So an order invoiced above delivered closes only after a credit note.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company AND ol.sales_order_id = p_order_id
     ORDER BY ol.id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM app.order_line_invoicing(ARRAY(SELECT ol.id FROM public.sales_order_lines ol
                                                              WHERE ol.company_id = v_company AND ol.sales_order_id = p_order_id)) f
                WHERE f.delivered IS NOT NULL AND f.invoiced > f.delivered) THEN
      RAISE EXCEPTION 'over_invoiced';
    END IF;
    PERFORM app._cancel_order_draft_notes(p_order_id, 'commande clôturée');
    UPDATE public.sales_orders SET status = 'closed' WHERE id = p_order_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 13. _record_payment (0033 body + H11)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._record_payment(
  p_direction text,
  p_partner_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_photo_path text,
  p_ai_proposal_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_number text;
    v_bank text;
    v_drawer text;
    v_due date;
    v_docs uuid[] := '{}';
    v_amounts bigint[] := '{}';
    e jsonb;
    v_status app.payment_status;
    v_seq integer;
    v_id uuid;
    k integer;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_partner_id;
    ELSE
      PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_partner_id;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_method IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Instrument (fixed keys).
    p_instrument := coalesce(p_instrument, '{}'::jsonb);
    PERFORM app._json_keys(p_instrument, ARRAY['number', 'bank_name', 'drawer_name', 'due_date']);
    v_number := app._j_text(p_instrument, 'number');
    v_bank := app._j_text(p_instrument, 'bank_name');
    v_drawer := app._j_text(p_instrument, 'drawer_name');
    v_due := app._j_date(p_instrument, 'due_date');
    IF p_method IN ('cheque', 'lcn') AND v_number IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_method = 'lcn' AND v_due IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_due IS NOT NULL AND v_due < p_paid_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Cash <=> a register (active, of the company).
    IF (p_method = 'cash') <> (p_cash_register_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_cash_register_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_cash_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- AI proposal: of the company, not already used by a payment.
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.payments x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;

    -- Allocations (fixed keys), then the documents locked in id order before the counter.
    PERFORM app._json_array(coalesce(p_allocations, '[]'::jsonb));
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['document_id', 'amount_centimes']);
      IF app._j_uuid(e, 'document_id') IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_docs := v_docs || app._j_uuid(e, 'document_id');
      v_amounts := v_amounts || app._j_bigint(e, 'amount_centimes');
    END LOOP;
    IF p_direction = 'in' THEN
      -- 0120 (H11): a credit note is refused BEFORE any lock (app._allocate refuses it anyway), and
      -- only invoices are locked, so a payment never holds a credit note post_credit_note waits for.
      IF EXISTS (SELECT 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = ANY (v_docs) AND i.kind = 'credit_note') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM 1 FROM public.invoices i
       WHERE i.company_id = v_company AND i.id = ANY (v_docs) AND i.kind = 'invoice' ORDER BY i.id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = ANY (v_docs) ORDER BY s.id FOR UPDATE;
    END IF;

    v_status := CASE WHEN p_method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END;
    v_seq := app.next_document_number(v_company, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                                      extract(year FROM p_paid_on)::integer);
    INSERT INTO public.payments (company_id, direction, number, year, customer_id, supplier_id, method, amount_centimes, paid_on,
                                 status, status_changed_on, instrument_number, bank_name, drawer_name, due_date, photo_path,
                                 ai_proposal_id, cash_register_id, created_by)
    VALUES (v_company, p_direction, v_seq, extract(year FROM p_paid_on)::integer,
            CASE WHEN p_direction = 'in' THEN p_partner_id END, CASE WHEN p_direction = 'out' THEN p_partner_id END,
            p_method, p_amount_centimes, p_paid_on, v_status, p_paid_on, v_number, v_bank, v_drawer, v_due,
            nullif(btrim(p_photo_path), ''), p_ai_proposal_id, p_cash_register_id, app.current_user_id())
    RETURNING id INTO v_id;

    FOR k IN 1 .. coalesce(cardinality(v_docs), 0) LOOP
      PERFORM app._allocate(v_id, v_docs[k], v_amounts[k]);
    END LOOP;

    IF p_method = 'cash' THEN
      PERFORM app._post_cash(p_cash_register_id, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                             CASE p_direction WHEN 'in' THEN p_amount_centimes ELSE -p_amount_centimes END,
                             p_paid_on, 'payment', v_id);
    END IF;

    IF p_ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = p_ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_id;
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 14. _write_quote_lines (0089 body + M1a)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._write_quote_lines(p_quote_id uuid, p_include_vat boolean, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    v_customer uuid;
    v_same_basis boolean;
    ln app.sales_line;
    v_used uuid[] := '{}';
    v_match uuid;
  BEGIN
    -- list_price_centimes / price_rule_id are accepted and ignored (the server recomputes them);
    -- discount_bp is a hint (header 4).
    v_lines := ARRAY(SELECT x FROM app._sales_lines(p_lines, p_include_vat,
                                                    ARRAY['list_price_centimes', 'discount_bp', 'price_rule_id']) x);
    -- v_same_basis: the stored lines were judged for this same customer and VAT mode (the quote's
    -- limit_customer_id / limit_prices_include_vat, set below at every write).
    SELECT q.customer_id,
           q.limit_customer_id IS NOT DISTINCT FROM q.customer_id AND q.limit_prices_include_vat IS NOT DISTINCT FROM p_include_vat
      INTO v_customer, v_same_basis
      FROM public.quotes q WHERE q.company_id = v_company AND q.id = p_quote_id;
    -- The limit (header 5): a line identical to a stored line of this quote (item, unit, qty, net) is not
    -- judged again (Verdict F4) — only while the customer and the VAT mode are the ones it was judged
    -- for; if either changed, every line is judged against the new proposal.
    FOREACH ln IN ARRAY v_lines LOOP
      CONTINUE WHEN ln.item_id IS NULL;
      -- 0120 (M1a): each stored line excuses ONE identical new line (consumed), not every copy.
      IF v_same_basis THEN
        SELECT l.id INTO v_match FROM public.quote_lines l
         WHERE l.company_id = v_company AND l.quote_id = p_quote_id AND l.item_id = ln.item_id
           AND l.unit_id IS NOT DISTINCT FROM ln.unit_id AND l.qty = ln.qty
           AND l.unit_price_centimes = ln.unit_price_centimes AND l.id <> ALL (v_used)
         ORDER BY l.position LIMIT 1;
        IF v_match IS NOT NULL THEN
          v_used := v_used || v_match;
          CONTINUE;
        END IF;
      END IF;
      PERFORM app._check_line_limit(v_customer, p_include_vat, ln.item_id, ln.unit_id, ln.qty, ln.unit_price_centimes);
    END LOOP;
    DELETE FROM public.quote_lines WHERE company_id = v_company AND quote_id = p_quote_id;
    INSERT INTO public.quote_lines (company_id, quote_id, position, item_id, description, unit_id, qty, qty_base,
                                    unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                    list_price_centimes, discount_bp, price_rule_id)
    SELECT v_company, p_quote_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
           u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
           f.list_price_centimes, f.discount_bp, f.price_rule_id
      FROM unnest(v_lines) u
      CROSS JOIN LATERAL app._line_price_fields(v_customer, p_include_vat, u.item_id, u.unit_id, u.qty, u.unit_price_centimes,
                                                app._j_int(u.extra, 'discount_bp')) f;
    UPDATE public.quotes q
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc,
           limit_customer_id = v_customer, limit_prices_include_vat = p_include_vat
      FROM (SELECT coalesce(sum(u.ht_centimes), 0)::bigint AS ht, coalesce(sum(u.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(u.ttc_centimes), 0)::bigint AS ttc
              FROM unnest(v_lines) u) s
     WHERE q.id = p_quote_id;
  END
  $$;
