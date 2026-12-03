-- Restated from 0676_po_bill_minus_supplier_returns.sql:72; only the VAT rate
-- carried to bill lines from an exactly reconstructible typed purchase order line is new.

CREATE OR REPLACE FUNCTION app._po_bill_lines(p_po_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_incl boolean;
    pl record;
    a record;
    i integer;
    v_ids uuid[];
    v_qtys numeric[];
    v_out jsonb := '[]'::jsonb;
    v_left numeric;
    v_billed_qty numeric;
    v_billed_ttc bigint;
    v_billed_vat bigint;
    v_total_qty numeric;
    v_target_ttc bigint;
    v_target_vat bigint;
    v_ttc bigint;
    v_vat bigint;
    v_cum numeric;
    v_prev_ttc bigint;
    v_prev_vat bigint;
    v_cum_ttc bigint;
    v_cum_vat bigint;
    v_price numeric;
    v_rate integer;
  BEGIN
    SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id;
    FOR pl IN
      SELECT l.id, l.item_id, l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.price_source,
             l.line_total_centimes, l.vat_centimes, i.base_unit_id, i.name AS item_name
        FROM public.purchase_order_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
       WHERE l.company_id = c AND l.purchase_order_id = p_po_id
       ORDER BY l.position
    LOOP
      SELECT coalesce(array_agg(x.id ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - (x.billed - x.credited) > 0), '{}'),
             coalesce(array_agg(x.received - (x.billed - x.credited) ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - (x.billed - x.credited) > 0), '{}'),
             coalesce(sum(x.received - (x.billed - x.credited)) FILTER (WHERE x.received - (x.billed - x.credited) > 0), 0),
             coalesce(sum(x.billed), 0),
             coalesce(sum(x.billed_ttc), 0)::bigint,
             coalesce(sum(x.billed_vat), 0)::bigint
        INTO v_ids, v_qtys, v_left, v_billed_qty, v_billed_ttc, v_billed_vat
        FROM (
          -- STK-04.3: what was received and NOT sent back (posted supplier returns, stock-moving credit notes)
          SELECT rl.id, rc.receipt_date, rc.number, rl.position, m.qty_base - app._receipt_line_returned(rl.id, NULL) AS received,
                 coalesce(b.qty, 0) AS billed,
                 app._receipt_line_credited(rl.id) AS credited,
                 coalesce(b.ttc, 0) AS billed_ttc,
                 coalesce(b.vat, 0) AS billed_vat
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id
            JOIN public.stock_movements m ON m.id = rl.stock_movement_id
            LEFT JOIN LATERAL (
              SELECT sum(q.qty) AS qty,
                     sum(coalesce(q.line_total_centimes,
                                  round(pl.line_total_centimes::numeric * q.qty / pl.qty_base)::bigint)) AS ttc,
                     sum(coalesce(q.vat_centimes,
                                  least(coalesce(q.line_total_centimes, pl.line_total_centimes),
                                        round(pl.vat_centimes::numeric * q.qty / pl.qty_base)::bigint))) AS vat
                FROM (
                  SELECT CASE WHEN si.status = 'confirmed' THEN coalesce(il.matched_qty_base, m.qty_base)
                              ELSE app.to_base_qty(il.item_id, coalesce(il.unit_id, pl.base_unit_id), il.qty) END AS qty,
                         il.line_total_centimes, il.vat_centimes
                    FROM public.supplier_invoice_lines il
                    JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
                   WHERE il.company_id = c AND il.receipt_line_id = rl.id AND si.kind = 'invoice'
                     AND (si.status = 'confirmed' OR (si.status IN ('proposed', 'needs_check') AND il.qty IS NOT NULL))
                ) q
            ) b ON true
           WHERE rl.company_id = c AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) x;
      CONTINUE WHEN v_left <= 0;

      v_total_qty := v_billed_qty + v_left;
      IF v_total_qty = pl.qty_base THEN
        v_target_ttc := pl.line_total_centimes;
        v_target_vat := pl.vat_centimes;
      ELSIF pl.price_source = 'unit_price' THEN
        SELECT * INTO a FROM app._line_amounts(v_total_qty * pl.qty / pl.qty_base, pl.unit_price_centimes, pl.vat_rate_bp, v_incl);
        v_target_ttc := a.ttc;
        v_target_vat := a.vat;
      ELSE
        v_target_ttc := round(pl.line_total_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
        v_target_vat := round(pl.vat_centimes::numeric * v_total_qty / pl.qty_base)::bigint;
      END IF;

      v_ttc := greatest(0::bigint, v_target_ttc - v_billed_ttc);
      v_vat := least(v_ttc, greatest(0::bigint, v_target_vat - v_billed_vat));

      -- Reuse the exact reconstruction from 0099 on the whole typed line.
      -- Receipt slices may distribute rounding cents differently from the source.
      v_rate := pl.vat_rate_bp;
      IF pl.price_source = 'typed_total' AND pl.vat_centimes > 0 THEN
        v_price := round((CASE WHEN v_incl THEN pl.line_total_centimes
                               ELSE pl.line_total_centimes - pl.vat_centimes END)::numeric / pl.qty);
        -- Legacy typed amounts are bigint. Check the priced-line bounds before casting.
        IF v_price <= 1000000000000 AND v_price * pl.qty <= 1000000000000 THEN
          SELECT CASE WHEN count(*) = 1 THEN min(r.rate_bp) END INTO v_rate
            FROM public.vat_rates r
            CROSS JOIN LATERAL app._line_amounts(pl.qty, v_price::bigint, r.rate_bp, v_incl) fit
           WHERE r.company_id = c AND fit.ttc = pl.line_total_centimes AND fit.vat = pl.vat_centimes;
        END IF;
      END IF;

      v_cum := 0;
      v_prev_ttc := 0;
      v_prev_vat := 0;
      FOR i IN 1 .. cardinality(v_ids) LOOP
        v_cum := v_cum + v_qtys[i];
        v_cum_ttc := round(v_ttc::numeric * v_cum / v_left)::bigint;
        v_cum_vat := round(v_vat::numeric * v_cum / v_left)::bigint;
        v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'item_id', pl.item_id, 'description', pl.item_name, 'unit_id', pl.base_unit_id, 'qty', v_qtys[i],
          'line_total_centimes', v_cum_ttc - v_prev_ttc, 'vat_centimes', v_cum_vat - v_prev_vat,
          'vat_rate_bp', v_rate, 'receipt_line_id', v_ids[i])));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    RETURN v_out;
  END
  $$;

ALTER FUNCTION app._po_bill_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._po_bill_lines(uuid) FROM PUBLIC;
