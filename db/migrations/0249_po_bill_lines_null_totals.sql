-- 0249: partial PO bills - an earlier bill line with no total (X2-003 follow-up, checker review of 0248).
--
-- Restates app._po_bill_lines from 0248_po_bill_lines_cumulative_rounding.sql (only change: the
-- "already billed" sums of the LATERAL).
--
-- supplier_invoice_lines.line_total_centimes (and vat_centimes) are nullable. In 0248 a bill line
-- with a quantity but a NULL total counted as quantity billed but 0 centimes, so the next bill was
-- given the whole remaining target and the PO line was overbilled. Now (lead decision):
--   * a NULL line total counts as billed at its proportional share of the PO line:
--     round(PO line TTC * line qty (base) / PO line qty (base)), never 0;
--   * a NULL VAT counts likewise as round(PO line VAT * qty / PO qty), capped at the line's own
--     total when that total is known;
--   * unchanged: if earlier bills already exceed the target, the next bill gets TTC = 0 and
--     VAT = 0 (greatest(0, ...)), never negative.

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
  BEGIN
    SELECT o.prices_include_vat INTO v_incl FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id;
    FOR pl IN
      SELECT l.id, l.item_id, l.qty, l.qty_base, l.unit_price_centimes, l.vat_rate_bp, l.price_source,
             l.line_total_centimes, l.vat_centimes, i.base_unit_id
        FROM public.purchase_order_lines l
        JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
       WHERE l.company_id = c AND l.purchase_order_id = p_po_id
       ORDER BY l.position
    LOOP
      -- Receipt lines of this order line with what each has left to bill, oldest first,
      -- plus cumulative qty/TTC/VAT already billed on non-rejected invoices for this PO line.
      SELECT coalesce(array_agg(x.id ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - x.billed > 0), '{}'),
             coalesce(array_agg(x.received - x.billed ORDER BY x.receipt_date, x.number, x.position, x.id) FILTER (WHERE x.received - x.billed > 0), '{}'),
             coalesce(sum(x.received - x.billed) FILTER (WHERE x.received - x.billed > 0), 0),
             coalesce(sum(x.billed), 0),
             coalesce(sum(x.billed_ttc), 0)::bigint,
             coalesce(sum(x.billed_vat), 0)::bigint
        INTO v_ids, v_qtys, v_left, v_billed_qty, v_billed_ttc, v_billed_vat
        FROM (
          SELECT rl.id, rc.receipt_date, rc.number, rl.position, m.qty_base AS received,
                 coalesce(b.qty, 0) AS billed,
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

      v_cum := 0;
      v_prev_ttc := 0;
      v_prev_vat := 0;
      FOR i IN 1 .. cardinality(v_ids) LOOP
        v_cum := v_cum + v_qtys[i];
        v_cum_ttc := round(v_ttc::numeric * v_cum / v_left)::bigint;
        v_cum_vat := round(v_vat::numeric * v_cum / v_left)::bigint;
        v_out := v_out || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
          'item_id', pl.item_id, 'unit_id', pl.base_unit_id, 'qty', v_qtys[i],
          'line_total_centimes', v_cum_ttc - v_prev_ttc, 'vat_centimes', v_cum_vat - v_prev_vat,
          'vat_rate_bp', pl.vat_rate_bp, 'receipt_line_id', v_ids[i])));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    RETURN v_out;
  END
  $$;

ALTER FUNCTION app._po_bill_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._po_bill_lines(uuid) FROM PUBLIC;
