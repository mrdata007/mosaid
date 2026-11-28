-- 0736 W3-A4 (spec specs/w3a-money-2026-11-27.md Addendum A):
-- app.post_invoice arithmetic verification for vat_rounding = 'rate' documents.
--
-- Restated from 0717:369 (latest 2-input body; the 3-input overload in 0543 delegates here):
--   - For vat_rounding = 'rate' (and no décompte):
--       * Per line: primary amount matches _line_amounts (ht in HT mode, ttc in TTC mode),
--         ht + vat = ttc, and |line vat - round(line)| <= 1 centime.
--       * Per rate: sum(line vat) = round(sum(line ht) x rate / 10000) in HT mode, or
--         round(sum(line ttc) x rate / (10000 + rate)) in TTC mode.
--   - For vat_rounding = 'line' or décompte invoices: exact 0717 checks, unchanged.
--   - Header = sums check: unchanged.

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

    IF i.vat_rounding = 'rate' AND v_dec_rates IS NULL THEN
      -- 0736: per-rate VAT rounding. Each line keeps its primary amount (HT or TTC) and a VAT
      -- allocation within 1 centime of its own rounded VAT; per rate, line VATs sum to the rule.
      FOR l IN SELECT * FROM public.invoice_lines x WHERE x.company_id = v_company AND x.invoice_id = i.id ORDER BY x.position LOOP
        SELECT * INTO a FROM app._line_amounts(l.qty, l.unit_price_centimes, l.vat_rate_bp, i.prices_include_vat,
                                               l.list_price_centimes, l.discount_bp);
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
