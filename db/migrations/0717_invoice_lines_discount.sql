-- 0717 GA-09 (spec specs/w3a-money-2026-11-27.md section 3, second half): the discount travels to the invoice
-- and the credit note, and they total it by the 0716 rule (app._line_amounts 6-input overload).
--
-- Every body below is restated from its latest CREATE OR REPLACE (checked by grep: no later file redefines
-- it), identical except the lines marked "0717":
--   1. app.create_invoice_from_delivery_notes (0168): reads the order line's list price and discount, totals
--      the line with the overload, inserts both columns. A partial delivery (2 of 4) is rounded on its own
--      quantity: round(2 x 4,20 x 0,94) = 7,90.
--   2. app._write_invoice_lines (0029; callers app.create_invoice 0077, app.update_invoice 0031, the decompte
--      invoice 0133): a line naming an order line (sales_order_line_id) whose unit price AND unit equal the
--      order line's takes that order line's list price and discount and the new amounts. A price typed
--      differently on the invoice is a plain price (no discount), as today. Header = sum of the stored lines.
--   3. app.create_credit_note (0031): the cumulative formula is kept (amounts(credited + qty) minus what is
--      already credited; the note that completes the line takes what remains), with the corrected invoice
--      line's OWN list price / discount passed to the overload (NULL on an old line = the old rule, so a
--      credit on an invoice posted before 0716 still nets to it to the centime). The credit line copies both.
--   4. app.tg_credit_note_cancel_reprice (0675): the same overload with the corrected line's two columns.
--   5. app.post_invoice(uuid, uuid) (0133): its line check ('totals_mismatch') calls the overload with the
--      line's own two columns. Without this a discounted invoice could never post. NULL = the old check.
-- Checked, not changed: app.post_invoice(uuid, uuid, jsonb) (0543, calls the 2-input one);
-- app.post_credit_note (0666: header = sum of lines only, no line recompute); app._invoice_over_order (0077:
-- quantities); app._create_invoice_from_decompte (0133: no order line, so no discount).
-- Posted documents are never re-priced: invoice_lines are immutable once posted (0029 invoice_lines_immutable)
-- and every line written before 0716 has discount_bp NULL.

-- 1. Invoice from delivery notes (restated from 0168, latest).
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
    v_dn_qty numeric(14,3);
    v_dn_base numeric(14,3);
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.delivery_notes d
     WHERE d.company_id = v_company AND d.id = ANY (p_delivery_note_ids)
     ORDER BY d.id FOR SHARE;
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
             ol.unit_price_centimes, ol.vat_rate_bp,
             ol.list_price_centimes, ol.discount_bp, -- 0717
             coalesce(rt.qty, 0) AS ret_qty, coalesce(rt.qty_base, 0) AS ret_base
        FROM public.delivery_note_lines l
        JOIN public.delivery_notes d ON d.id = l.delivery_note_id
        JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty) AS qty, sum(rl.qty_base) AS qty_base
            FROM public.delivery_return_lines rl
            JOIN public.delivery_returns dr ON dr.company_id = rl.company_id AND dr.id = rl.delivery_return_id
           WHERE rl.company_id = l.company_id AND rl.delivery_note_line_id = l.id AND dr.status = 'posted') rt ON true
       WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids)
       ORDER BY d.delivery_date, d.number, l.position
    LOOP
      v_dn_qty := r.dn_qty - r.ret_qty;
      v_dn_base := r.dn_qty_base - r.ret_base;
      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
      pos := pos + 1;
      v_qty := CASE WHEN r.dn_unit = r.unit_id THEN v_dn_qty
                    ELSE round(v_dn_base * r.ol_qty / r.ol_qty_base, 3) END;
      -- 0717: the order line's discount, rounded once on this line's quantity.
      SELECT * INTO a FROM app._line_amounts(v_qty, r.unit_price_centimes, r.vat_rate_bp, v_incl, r.list_price_centimes, r.discount_bp);
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id, list_price_centimes, discount_bp)
      VALUES (v_company, v_id, pos, r.item_id, r.description, r.unit_id, v_qty, v_dn_base,
              r.unit_price_centimes, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol, r.list_price_centimes, r.discount_bp);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l WHERE l.invoice_id = v_id) s
     WHERE i.id = v_id;
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

-- 2. Invoice lines typed or from an order (restated from 0029, its only definition).
CREATE OR REPLACE FUNCTION app._write_invoice_lines(p_invoice_id uuid, p_include_vat boolean, p_order_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_lines app.sales_line[];
    u app.sales_line;
    v_ol uuid;
    v_list bigint; -- 0717
    v_discount integer; -- 0717
    a record; -- 0717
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
      -- 0717: the order line's discount when the invoice keeps its price and unit; otherwise a plain price.
      v_list := NULL;
      v_discount := NULL;
      IF v_ol IS NOT NULL THEN
        SELECT ol.list_price_centimes, ol.discount_bp INTO v_list, v_discount
          FROM public.sales_order_lines ol
         WHERE ol.company_id = v_company AND ol.id = v_ol AND ol.discount_bp IS NOT NULL
           AND ol.unit_price_centimes = u.unit_price_centimes AND ol.unit_id IS NOT DISTINCT FROM u.unit_id;
        IF v_discount IS NOT NULL THEN
          SELECT * INTO a FROM app._line_amounts(u.qty, u.unit_price_centimes, u.vat_rate_bp, p_include_vat, v_list, v_discount);
          u.ht_centimes := a.ht;
          u.vat_centimes := a.vat;
          u.ttc_centimes := a.ttc;
        END IF;
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, vat_exemption_note, list_price_centimes, discount_bp)
      VALUES (v_company, p_invoice_id, u.position, u.item_id, u.description, u.unit_id, u.qty, u.qty_base,
              u.unit_price_centimes, u.vat_rate_bp, u.ht_centimes, u.vat_centimes, u.ttc_centimes,
              v_ol, app._j_text(u.extra, 'vat_exemption_note'), v_list, v_discount);
    END LOOP;
    -- 0717: the header is the sum of the stored lines.
    UPDATE public.invoices i
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT coalesce(sum(x.ht_centimes), 0)::bigint AS ht, coalesce(sum(x.vat_centimes), 0)::bigint AS vat,
                   coalesce(sum(x.ttc_centimes), 0)::bigint AS ttc
              FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = p_invoice_id) s
     WHERE i.id = p_invoice_id;
  END
  $$;

-- 3. Credit note (restated from 0031, latest).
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
        -- 0717: with the corrected line's own list price / discount (NULL on an old line = the old rule).
        SELECT * INTO a FROM app._line_amounts(cr.qty + v_qty, il.unit_price_centimes, il.vat_rate_bp, i.prices_include_vat,
                                               il.list_price_centimes, il.discount_bp);
        v_ht := a.ht - cr.ht;
        v_vat := a.vat - cr.vat;
        v_ttc := a.ttc - cr.ttc;
      END IF;
      IF v_ht < 0 OR v_vat < 0 OR v_ttc < 0 THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        sales_order_line_id, corrects_line_id, return_to, vat_exemption_note,
                                        list_price_centimes, discount_bp)
      VALUES (v_company, v_id, pos, il.item_id, il.description, il.unit_id, v_qty,
              CASE WHEN il.item_id IS NOT NULL THEN app.to_base_qty(il.item_id, il.unit_id, v_qty) END,
              il.unit_price_centimes, il.vat_rate_bp, v_ht, v_vat, v_ttc,
              il.sales_order_line_id, il.id, v_ret, il.vat_exemption_note,
              il.list_price_centimes, il.discount_bp); -- 0717
    END LOOP;
    UPDATE public.invoices x
       SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
      FROM (SELECT sum(l2.ht_centimes)::bigint AS ht, sum(l2.vat_centimes)::bigint AS vat, sum(l2.ttc_centimes)::bigint AS ttc
              FROM public.invoice_lines l2 WHERE l2.invoice_id = v_id) s
     WHERE x.id = v_id;
    RETURN v_id;
  END
  $$;

-- 4. Credit-note draft cancelled: the other drafts re-priced (restated from 0675, its only definition).
CREATE OR REPLACE FUNCTION app.tg_credit_note_cancel_reprice() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d record;
    il public.invoice_lines%ROWTYPE;
    prev record;
    a record;
    v_incl boolean;
    v_ht bigint;
    v_vat bigint;
    v_ttc bigint;
    v_touched uuid[] := '{}';
  BEGIN
    FOR d IN
      SELECT l.id, l.invoice_id, l.corrects_line_id, l.qty, l.ht_centimes, l.vat_centimes, l.ttc_centimes, i.created_at
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND i.kind = 'credit_note' AND i.status = 'draft' AND i.id <> NEW.id
         AND l.corrects_line_id IN (SELECT x.corrects_line_id FROM public.invoice_lines x
                                     WHERE x.company_id = NEW.company_id AND x.invoice_id = NEW.id AND x.corrects_line_id IS NOT NULL)
       ORDER BY i.created_at, i.id, l.position
    LOOP
      SELECT * INTO il FROM public.invoice_lines x WHERE x.company_id = NEW.company_id AND x.id = d.corrects_line_id;
      SELECT x.prices_include_vat INTO v_incl FROM public.invoices x WHERE x.company_id = NEW.company_id AND x.id = il.invoice_id;
      -- What create_credit_note counted for this draft, without the cancelled ones (values already re-priced above).
      SELECT coalesce(sum(l.qty), 0) AS qty, coalesce(sum(l.ht_centimes), 0)::bigint AS ht,
             coalesce(sum(l.vat_centimes), 0)::bigint AS vat, coalesce(sum(l.ttc_centimes), 0)::bigint AS ttc
        INTO prev
        FROM public.invoice_lines l
        JOIN public.invoices i ON i.company_id = l.company_id AND i.id = l.invoice_id
       WHERE l.company_id = NEW.company_id AND l.corrects_line_id = d.corrects_line_id
         AND i.kind = 'credit_note' AND i.status IN ('draft', 'posted')
         AND (i.created_at, i.id) < (d.created_at, d.invoice_id);
      IF prev.qty + d.qty = il.qty THEN
        v_ht := il.ht_centimes - prev.ht;
        v_vat := il.vat_centimes - prev.vat;
        v_ttc := il.ttc_centimes - prev.ttc;
      ELSE
        -- 0717: with the corrected line's own list price / discount (NULL = the old rule).
        SELECT * INTO a FROM app._line_amounts(prev.qty + d.qty, il.unit_price_centimes, il.vat_rate_bp, v_incl,
                                               il.list_price_centimes, il.discount_bp);
        v_ht := a.ht - prev.ht;
        v_vat := a.vat - prev.vat;
        v_ttc := a.ttc - prev.ttc;
      END IF;
      -- Never below zero (cannot happen: the amounts grow with the quantity); then the draft is kept as it was.
      IF v_ht >= 0 AND v_vat >= 0 AND v_ttc >= 0
         AND (v_ht, v_vat, v_ttc) IS DISTINCT FROM (d.ht_centimes, d.vat_centimes, d.ttc_centimes) THEN
        UPDATE public.invoice_lines SET ht_centimes = v_ht, vat_centimes = v_vat, ttc_centimes = v_ttc
         WHERE company_id = NEW.company_id AND id = d.id;
        v_touched := v_touched || d.invoice_id;
      END IF;
    END LOOP;
    IF cardinality(v_touched) > 0 THEN
      UPDATE public.invoices x
         SET ht_centimes = s.ht, vat_centimes = s.vat, ttc_centimes = s.ttc
        FROM (SELECT l.invoice_id, sum(l.ht_centimes)::bigint AS ht, sum(l.vat_centimes)::bigint AS vat, sum(l.ttc_centimes)::bigint AS ttc
                FROM public.invoice_lines l
               WHERE l.company_id = NEW.company_id AND l.invoice_id = ANY (v_touched)
               GROUP BY l.invoice_id) s
       WHERE x.company_id = NEW.company_id AND x.id = s.invoice_id;
    END IF;
    RETURN NULL;
  END
  $$;

-- 5. Posting an invoice: the line check (restated from 0133, latest 2-input body).
CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    i public.invoices%ROWTYPE;
    l public.invoice_lines%ROWTYPE;
    a record;
    v_dec_rates jsonb;
    v_line_vat bigint;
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
    SELECT app._decompte_compute(d.id, 'buyer') -> 'period' -> 'rates' INTO v_dec_rates
      FROM public.decomptes d WHERE d.company_id = v_company AND d.invoice_id = i.id;
    SELECT count(*) INTO v_n FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
      -- 0717: a discounted line is checked on the 0716 rule (its own list price / discount; NULL = the old rule).
      SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                             l.list_price_centimes, l.discount_bp);
      -- MP3 (0133): a line of an invoice made from a décompte carries the décompte's period VAT of its
      -- rate (VAT on the running total), which may differ by a centime from round(HT x rate).
      v_line_vat := a.vat;
      IF v_dec_rates IS NOT NULL THEN
        v_line_vat := coalesce((SELECT (e ->> 'vat')::bigint FROM jsonb_array_elements(v_dec_rates) e
                                 WHERE (e ->> 'rate_bp')::int = l.vat_rate_bp), a.vat);
      END IF;
      IF (a.ht, v_line_vat, a.ht + v_line_vat) IS DISTINCT FROM (l.ht_centimes, l.vat_centimes, l.ttc_centimes)
         OR (v_dec_rates IS NULL AND a.ttc IS DISTINCT FROM l.ttc_centimes) THEN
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
