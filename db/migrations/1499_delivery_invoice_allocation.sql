-- A non-null offset records an allocation against the locked order line.
-- Older invoices keep their original units and validation. No history is repriced.
ALTER TABLE public.invoice_lines
  ADD COLUMN delivery_prior_centimes bigint CHECK (delivery_prior_centimes >= 0),
  ADD COLUMN delivery_offset_base numeric(14,3)
  CHECK (delivery_offset_base IS NULL OR (delivery_offset_base >= 0 AND delivery_note_line_id IS NOT NULL
    AND sales_order_line_id IS NOT NULL AND qty_base IS NOT NULL));

-- Allocate the already discounted order amount in base units, carrying residual
-- centimes forward. The invoice's own VAT mode still applies (0735/0736).
CREATE FUNCTION app._delivery_amounts(p_line uuid, p_offset numeric, p_base numeric, p_incl boolean, p_prior bigint,
                                      OUT ht bigint, OUT vat bigint, OUT ttc bigint)
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.sales_order_lines%ROWTYPE;
    amount bigint;
  BEGIN
    SELECT * INTO STRICT o FROM public.sales_order_lines
     WHERE company_id = app.current_company_id() AND id = p_line;
    amount := CASE WHEN p_incl THEN o.ttc_centimes ELSE o.ht_centimes END;
    -- If a prior draft was cancelled out of order, the surviving allocations
    -- can differ from the prefix by a centime. Never reprice historical lines.
    amount := greatest(0, round(amount * (p_offset + p_base) / o.qty_base)
                          - coalesce(p_prior, round(amount * p_offset / o.qty_base)));
    SELECT a.ht, a.vat, a.ttc INTO ht, vat, ttc
      FROM app._line_amounts(1, amount, o.vat_rate_bp, p_incl) a;
  END
  $$;
ALTER FUNCTION app._delivery_amounts(uuid,numeric,numeric,boolean,bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._delivery_amounts(uuid,numeric,numeric,boolean,bigint) FROM PUBLIC, app_user;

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
    v_roundings integer; -- 0735
    v_rounding text; -- 0735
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
    v_offset numeric;
    v_prior bigint;
    v_unit uuid;
    v_price bigint;
    v_list bigint;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    v_n := coalesce(cardinality(p_delivery_note_ids), 0);
    IF v_n = 0 OR EXISTS (SELECT 1 FROM unnest(p_delivery_note_ids) x WHERE x IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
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
    -- Serialize under the same sorted locks as _invoice_over_order, before
    -- taking the allocation snapshot. Delivery rows are locked first as for returns.
    PERFORM 1 FROM public.sales_order_lines ol
     WHERE ol.company_id = v_company AND ol.id IN (
       SELECT dl.sales_order_line_id FROM public.delivery_note_lines dl
        WHERE dl.company_id = v_company AND dl.delivery_note_id = ANY (p_delivery_note_ids))
     ORDER BY ol.id FOR NO KEY UPDATE;
    IF EXISTS (
      SELECT 1 FROM public.delivery_note_lines dl
      JOIN public.delivery_notes dn ON dn.company_id = dl.company_id AND dn.id = dl.delivery_note_id
      JOIN public.sales_order_lines ol ON ol.company_id = dl.company_id AND ol.id = dl.sales_order_line_id
      JOIN public.sales_orders so ON so.company_id = ol.company_id AND so.id = ol.sales_order_id
      WHERE dl.company_id = v_company AND dl.delivery_note_id = ANY (p_delivery_note_ids)
        AND (ol.item_id IS DISTINCT FROM dl.item_id OR so.customer_id IS DISTINCT FROM dn.customer_id
          OR (dn.sales_order_id IS NOT NULL AND so.id <> dn.sales_order_id))
    ) THEN RAISE EXCEPTION 'invalid_event'; END IF;
    SELECT count(DISTINCT o.prices_include_vat), bool_and(o.prices_include_vat),
           count(DISTINCT o.vat_rounding), min(o.vat_rounding)
      INTO v_modes, v_incl, v_roundings, v_rounding
      FROM public.delivery_note_lines l
      JOIN public.sales_order_lines ol ON ol.id = l.sales_order_line_id
      JOIN public.sales_orders o ON o.id = ol.sales_order_id
     WHERE l.company_id = v_company AND l.delivery_note_id = ANY (p_delivery_note_ids);
    IF v_modes <> 1 OR v_roundings <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._require_open_project(CASE WHEN v_projects = 1 THEN v_project END);

    INSERT INTO public.invoices (company_id, kind, customer_id, project_id, sales_order_id, invoice_date, delivery_date,
                                 prices_include_vat, vat_rounding, created_by)
    VALUES (v_company, 'invoice', v_customer, CASE WHEN v_projects = 1 THEN v_project END,
            CASE WHEN v_orders = 1 THEN v_order END, p_invoice_date, v_delivery, v_incl, v_rounding, app.current_user_id()) -- 0735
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
       ORDER BY d.delivery_date, d.number, d.id, l.position
    LOOP
      v_dn_qty := r.dn_qty - r.ret_qty;
      v_dn_base := r.dn_qty_base - r.ret_base;
      CONTINUE WHEN v_dn_base <= 0 OR v_dn_qty <= 0;
      pos := pos + 1;
      -- Show actual pieces when a fraction of a selling unit cannot be
      -- represented at scale 3. Credits then also return the exact stock quantity.
      v_qty := v_dn_qty;
      v_unit := r.unit_id;
      v_price := r.unit_price_centimes;
      v_list := r.list_price_centimes;
      v_offset := NULL;
      v_prior := NULL;
      IF r.dn_unit <> r.unit_id THEN
        SELECT it.base_unit_id INTO v_unit FROM public.items it
         WHERE it.company_id = v_company AND it.id = r.item_id;
        v_qty := v_dn_base;
        v_price := round(v_price * r.ol_qty / r.ol_qty_base);
        v_list := round(v_list * r.ol_qty / r.ol_qty_base);
        SELECT coalesce(sum(x.qty_base), 0),
               CASE WHEN bool_and(x.delivery_offset_base IS NOT NULL)
                    THEN sum(CASE WHEN v_incl THEN x.ttc_centimes ELSE x.ht_centimes END) END
          INTO v_offset, v_prior
          FROM public.invoice_lines x JOIN public.invoices inv ON inv.company_id = x.company_id AND inv.id = x.invoice_id
         WHERE x.company_id = v_company AND x.sales_order_line_id = r.ol
           AND inv.kind = 'invoice' AND inv.status IN ('draft','posted');
        SELECT * INTO a FROM app._delivery_amounts(r.ol, v_offset, v_dn_base, v_incl, v_prior);
      ELSE
        SELECT * INTO a FROM app._line_amounts(v_qty, v_price, r.vat_rate_bp, v_incl, v_list, r.discount_bp);
      END IF;
      INSERT INTO public.invoice_lines (company_id, invoice_id, position, item_id, description, unit_id, qty, qty_base,
                                        unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes,
                                        delivery_note_line_id, sales_order_line_id, list_price_centimes, discount_bp, delivery_offset_base, delivery_prior_centimes)
      VALUES (v_company, v_id, pos, r.item_id, r.description, v_unit, v_qty, v_dn_base,
              v_price, r.vat_rate_bp, a.ht, a.vat, a.ttc, r.dnl, r.ol, v_list, r.discount_bp, v_offset, v_prior);
    END LOOP;
    IF pos = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    -- 0735: allocate per-rate VAT and update header totals from stored lines.
    PERFORM app._doc_vat_allocate('invoice', v_id);
    PERFORM app._invoice_over_order(v_id);
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.post_invoice(p_invoice_id uuid, p_deliver_location_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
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
    v_missing_checks text[] := '{}';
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

    IF i.vat_rounding = 'rate' AND v_dec_rates IS NULL THEN
      -- 0736: per-rate VAT rounding. Each line keeps its primary amount (HT or TTC) and a VAT
      -- allocation within 1 centime of its own rounded VAT; per rate, line VATs sum to the rule.
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
        IF l.ht_centimes + l.vat_centimes IS DISTINCT FROM l.ttc_centimes
           OR abs(l.vat_centimes - a.vat) > 1
           OR (NOT i.prices_include_vat AND l.ht_centimes IS DISTINCT FROM a.ht)
           OR (i.prices_include_vat AND l.ttc_centimes IS DISTINCT FROM a.ttc) THEN
          RAISE EXCEPTION 'totals_mismatch';
        END IF;
      END LOOP;
      IF EXISTS (
           SELECT 1
             FROM (SELECT x.vat_rate_bp,
                          sum(x.ht_centimes)::bigint AS ht,
                          sum(x.vat_centimes)::bigint AS vat,
                          sum(x.ttc_centimes)::bigint AS ttc
                     FROM public.invoice_lines x
                    WHERE x.company_id = v_company AND x.invoice_id = i.id
                    GROUP BY x.vat_rate_bp) r
            WHERE r.vat IS DISTINCT FROM (
              CASE WHEN i.prices_include_vat
                   THEN round(r.ttc::numeric * r.vat_rate_bp / (10000 + r.vat_rate_bp))::bigint
                   ELSE round(r.ht::numeric * r.vat_rate_bp / 10000)::bigint END)) THEN
        RAISE EXCEPTION 'totals_mismatch';
      END IF;
    ELSE
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
        -- 0717: a discounted line is checked on the 0716 rule (its own list price / discount; NULL = the old rule).
        IF l.delivery_offset_base IS NOT NULL THEN
          SELECT * INTO a FROM app._delivery_amounts(l.sales_order_line_id, l.delivery_offset_base, l.qty_base, i.prices_include_vat, l.delivery_prior_centimes);
        ELSE
          SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
        END IF;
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
    END IF;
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

    -- 0773: collect all missing checks (company_legal, customer, first invoice) and report them in DETAIL.
    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NULL OR v_rev < 1 OR NOT app._text_approved('company_legal', v_company, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'company_legal');
    END IF;
    SELECT c.legal_rev INTO v_rev FROM public.customers c WHERE c.company_id = v_company AND c.id = i.customer_id;
    IF v_rev IS NULL OR NOT app._text_approved('customer', i.customer_id, v_rev) THEN
      v_missing_checks := array_append(v_missing_checks, 'customer');
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.invoices x
                    WHERE x.company_id = v_company AND x.customer_id = i.customer_id AND x.kind = 'invoice'
                      AND x.status = 'posted') THEN
      IF NOT app._text_approved('invoice', i.id, i.text_rev) THEN
        v_missing_checks := array_append(v_missing_checks, 'invoice');
      END IF;
    END IF;
    IF cardinality(v_missing_checks) > 0 THEN
      RAISE EXCEPTION 'check_required' USING DETAIL = array_to_string(v_missing_checks, ',');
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
