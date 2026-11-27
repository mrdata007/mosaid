-- 0676: "Créer une facture" on a purchase order bills what was received minus what was sent back (STK-04.3,
-- Atelier Bois swarm 2026-11-26).
--
-- The swarm received 15 MDF panels on BCF-2026-0003, posted supplier return RTF-2026-0001 for 2 of them (13 kept),
-- then "Créer une facture": the bill took all 15 (2 700,00 DH HT). app._po_bill_lines (0564) counted a receipt
-- line's received quantity from its stock movement only.
--
-- Restated from 0564. Left to bill on a receipt line (PR #63 review S2):
--   (received - returned) - (billed - credited back), floored at 0, where
--   returned  = app._receipt_line_returned(line, NULL) (0592: posted supplier returns + confirmed credit notes
--               that moved the stock out themselves),
--   credited  = app._receipt_line_credited(line) (below): the returned quantity of CONFIRMED supplier credit notes
--               attributed to that receipt line (through their supplier return line, else through the corrected
--               bill line, the 0592 attribution).
-- Cases: receive 15, return 2, bill -> 13. Bill 15, then return 2 (with or without its credit note) -> 0.
-- Receive 15, bill 10 confirmed, a credit note returns 2 of those 10 -> (15 - 2) - (10 - 2) = 5.
-- Amounts keep the 0248 / 0249 cumulative rule on the GROSS billed quantity (the credit note carries its own
-- amounts): the last bill of a line takes what is left of the order line's total, as before.
-- app.receipt_line_backs(line) (granted, purchases.view) gives returned / credited to the purchase order reads, so
-- "à facturer" and "Créer une facture" follow the same rule (PR #63 review S1).
-- (Edited in place before merge, PR #63 review: 0676 was never on main.)

-- Base quantity of a receipt line credited back by confirmed supplier credit notes (their return_qty).
CREATE FUNCTION app._receipt_line_credited(p_receipt_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (
      -- linked to a supplier return of this receipt line
      coalesce((SELECT sum(app.to_base_qty(cl.item_id, cl.unit_id, cl.return_qty))
                  FROM public.supplier_invoice_lines cl
                  JOIN public.supplier_invoices cn ON cn.company_id = cl.company_id AND cn.id = cl.supplier_invoice_id
                  JOIN public.supplier_return_lines srl ON srl.company_id = cl.company_id AND srl.id = cl.supplier_return_line_id
                 WHERE cl.company_id = app.current_company_id() AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
                   AND cl.return_qty IS NOT NULL AND cl.unit_id IS NOT NULL AND srl.receipt_line_id = p_receipt_line_id), 0)
      -- not linked to a return: through the corrected bill line (explicit, else the 0316 rule; ambiguous -> none)
      + coalesce((SELECT sum(app.to_base_qty(cl.item_id, cl.unit_id, cl.return_qty))
                    FROM public.supplier_invoice_lines cl
                    JOIN public.supplier_invoices cn ON cn.company_id = cl.company_id AND cn.id = cl.supplier_invoice_id
                    JOIN public.supplier_invoice_lines ol
                      ON ol.company_id = cl.company_id
                     AND ol.id = coalesce(cl.original_line_id, app._sr_original_line(cn.corrects_id, cl.id))
                   WHERE cl.company_id = app.current_company_id() AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
                     AND cl.return_qty IS NOT NULL AND cl.unit_id IS NOT NULL AND cl.supplier_return_line_id IS NULL
                     AND ol.receipt_line_id = p_receipt_line_id
                     AND cn.corrects_id IN (SELECT x.supplier_invoice_id FROM public.supplier_invoice_lines x
                                             WHERE x.company_id = app.current_company_id() AND x.receipt_line_id = p_receipt_line_id)), 0)
    )::numeric(14,3)
  $$;
ALTER FUNCTION app._receipt_line_credited(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._receipt_line_credited(uuid) FROM PUBLIC;

-- For the purchase order reads (registry/purchasing.ts): returned / credited of one receipt line of the caller's
-- company. purchases.view (the reads' own right); quantities only.
CREATE FUNCTION app.receipt_line_backs(p_receipt_line_id uuid, OUT returned numeric, OUT credited numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.has_permission('purchases.view') THEN
      returned := 0; credited := 0;
      RETURN;
    END IF;
    returned := app._receipt_line_returned(p_receipt_line_id, NULL);
    credited := app._receipt_line_credited(p_receipt_line_id);
  END
  $$;
ALTER FUNCTION app.receipt_line_backs(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.receipt_line_backs(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_line_backs(uuid) TO app_user;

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
