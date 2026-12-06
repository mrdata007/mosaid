-- Native non-stock subcontract lines for purchasing and billing.

-- Restated from 0099_achats_a3d.sql.
CREATE OR REPLACE FUNCTION app._insert_po_lines(p_po_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_price bigint;
    v_rate integer;
    v_priced boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'unit_id', 'service_label', 'service_unit', 'qty', 'unit_price_centimes', 'vat_rate_bp', 'line_total_centimes', 'vat_centimes']);
      v_priced := l ? 'unit_price_centimes' OR l ? 'vat_rate_bp';
      IF v_priced = (l ? 'line_total_centimes' OR l ? 'vat_centimes') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_price := app._j_bigint(l, 'unit_price_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      IF (v_item IS NULL AND (nullif(btrim(l->>'service_label'),'') IS NULL OR v_unit IS NOT NULL OR NOT v_priced))
         OR (v_item IS NOT NULL AND (v_unit IS NULL OR l ? 'service_label' OR l ? 'service_unit')) OR v_qty IS NULL
         OR (v_priced AND (v_price IS NULL OR v_rate IS NULL))
         OR (NOT v_priced AND (v_total IS NULL OR v_vat IS NULL)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF (v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item))
         OR (v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := CASE WHEN v_item IS NULL THEN v_qty ELSE app.to_base_qty(v_item, v_unit, v_qty) END;
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF v_priced THEN
        IF v_price < 0 OR v_price > 1000000000000 OR v_price::numeric * v_qty::numeric(14,3) > 1000000000000 THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        IF NOT app._rate_active(v_rate) THEN
          RAISE EXCEPTION 'invalid_rate';
        END IF;
        -- line_total_centimes / vat_centimes: filled by purchase_order_lines_amounts (app._line_amounts).
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 unit_price_centimes, vat_rate_bp, price_source, service_label, service_unit)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_price, v_rate, 'unit_price', btrim(l->>'service_label'), l->>'service_unit');
      ELSE
        IF v_total < 0 OR v_vat < 0 OR v_vat > v_total THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        INSERT INTO public.purchase_order_lines (company_id, purchase_order_id, position, item_id, unit_id, qty, qty_base,
                                                 line_total_centimes, vat_centimes, price_source)
        VALUES (v_company, p_po_id, pos, v_item, v_unit, v_qty, v_qty_base, v_total, v_vat, 'typed_total');
      END IF;
    END LOOP;
  END
  $$;

-- Restated from 0907_po_remaining_returns.sql.
CREATE OR REPLACE FUNCTION app.po_remaining(p_po_id uuid)
  RETURNS TABLE (po_line_id uuid, item_id uuid, ordered_qty_base numeric, received_qty_base numeric, remaining_qty_base numeric)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_po_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT pl.id, pl.item_id, pl.qty_base::numeric, (coalesce(r.qty, 0) - coalesce(r.reopened, 0))::numeric(14,3)::numeric,
             (pl.qty_base - (coalesce(r.qty, 0) - coalesce(r.reopened, 0)))::numeric(14,3)::numeric
        FROM public.purchase_order_lines pl
        LEFT JOIN LATERAL (
          SELECT sum(rl.qty_base) AS qty,
                 sum(greatest(app._receipt_line_returned(rl.id, NULL) - app._receipt_line_credited(rl.id), 0)) AS reopened
            FROM public.receipt_lines rl
            JOIN public.receipts rc ON rc.id = rl.receipt_id
           WHERE rl.company_id = v_company AND rl.po_line_id = pl.id AND rc.status = 'posted'
        ) r ON true
       WHERE pl.company_id = v_company AND pl.purchase_order_id = p_po_id AND pl.item_id IS NOT NULL
       ORDER BY pl.position;
  END
  $$;

-- Restated from 1265_po_bill_vat_to_check.sql.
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
    v_unver boolean;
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
      v_unver := false;
      IF pl.price_source = 'typed_total' AND pl.vat_centimes > 0 THEN
        v_unver := true;
        v_price := round((CASE WHEN v_incl THEN pl.line_total_centimes
                               ELSE pl.line_total_centimes - pl.vat_centimes END)::numeric / pl.qty);
        -- Legacy typed amounts are bigint. Check the priced-line bounds before casting.
        IF v_price <= 1000000000000 AND v_price * pl.qty <= 1000000000000 THEN
          SELECT CASE WHEN count(*) = 1 THEN min(r.rate_bp) END INTO v_rate
            FROM public.vat_rates r
            CROSS JOIN LATERAL app._line_amounts(pl.qty, v_price::bigint, r.rate_bp, v_incl) fit
           WHERE r.company_id = c AND fit.ttc = pl.line_total_centimes AND fit.vat = pl.vat_centimes;
        END IF;
        -- P1-16 residual: a rate that is not found (none or several fit, or the line is out of bounds) marks the line "to check".
        -- The VAT stays as typed.
        v_unver := v_rate IS NULL;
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
          'vat_rate_bp', v_rate, 'receipt_line_id', v_ids[i],
          'vat_unverified', CASE WHEN v_unver THEN true END)));
        v_prev_ttc := v_cum_ttc;
        v_prev_vat := v_cum_vat;
      END LOOP;
    END LOOP;
    -- A proposed or confirmed bill covers the service. A refusal releases it.
    SELECT v_out || coalesce(jsonb_agg(jsonb_build_object(
             'description', svc.service_label, 'qty', svc.qty, 'line_total_centimes', svc.line_total_centimes,
             'vat_centimes', svc.vat_centimes, 'vat_rate_bp', svc.vat_rate_bp, 'project_id', o.project_id,
             'po_service_line_id', svc.id) ORDER BY svc.position),'[]'::jsonb)
      INTO v_out FROM public.purchase_order_lines svc JOIN public.purchase_orders o ON o.company_id=svc.company_id AND o.id=svc.purchase_order_id
     WHERE svc.company_id=c AND svc.purchase_order_id=p_po_id AND svc.service_label IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.supplier_invoice_lines il JOIN public.supplier_invoices si ON si.id=il.supplier_invoice_id
        WHERE il.company_id=c AND il.po_service_line_id=svc.id AND si.status IN ('proposed','needs_check','confirmed'));
    RETURN v_out;
  END
  $$;

-- Restated from 1265_po_bill_vat_to_check.sql.
CREATE OR REPLACE FUNCTION app._insert_supplier_invoice_lines(p_invoice_id uuid, p_kind app.payable_kind, p_lines jsonb, p_strict boolean)
  RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_note text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_ret numeric;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_rline uuid;
    v_project uuid;
    v_service_project uuid;
    v_unver boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes',
                                      'vat_rate_bp', 'receipt_line_id', 'return_qty', 'project_id', 'vat_unverified', 'po_service_line_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_num(l, 'return_qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      v_rline := app._j_uuid(l, 'receipt_line_id');
      v_project := app._j_uuid(l, 'project_id');
      v_unver := coalesce(app._j_bool(l, 'vat_unverified'), false);

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      IF v_ret IS NOT NULL AND (v_ret <= 0 OR v_ret >= 100000000000 OR v_item IS NULL OR p_kind <> 'credit_note') THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_ret <= 0 OR v_ret >= 100000000000 THEN 'invalid_quantity' ELSE 'invalid_event' END;
        END IF;
        v_ret := NULL;
        v_note := coalesce(v_note, 'invalid_line');
      END IF;
      IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
         OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_amount'; END IF;
        v_total := NULL;
        v_vat := NULL;
        v_note := coalesce(v_note, 'invalid_amount');
      END IF;
      IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 10000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_rate'; END IF;
        v_rate := NULL;
        v_note := coalesce(v_note, 'invalid_rate');
      END IF;
      IF v_rline IS NOT NULL AND (
           p_kind <> 'invoice' OR v_item IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = v_rline)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN p_kind <> 'invoice' OR v_item IS NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_rline := NULL;
        v_note := coalesce(v_note, 'unknown_receipt_line');
      END IF;
      IF v_project IS NOT NULL AND (
           v_item IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = v_project)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_item IS NOT NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_project := NULL;
        v_note := coalesce(v_note, 'invalid_project');
      END IF;
      IF l ? 'po_service_line_id' THEN
        SELECT o.project_id INTO v_service_project FROM public.purchase_order_lines pl
          JOIN public.purchase_orders o ON o.company_id = pl.company_id AND o.id = pl.purchase_order_id
          JOIN public.supplier_invoices si ON si.company_id = o.company_id AND si.id = p_invoice_id
         WHERE pl.company_id = v_company AND pl.id = app._j_uuid(l,'po_service_line_id') AND pl.service_label IS NOT NULL
           AND v_item IS NULL AND p_kind='invoice' AND o.status IN ('sent','closed') AND si.supplier_id=o.supplier_id
           AND pl.qty = v_qty AND v_rline IS NULL AND v_ret IS NULL FOR UPDATE OF o;
        IF NOT FOUND OR (v_project IS NOT NULL AND v_project IS DISTINCT FROM v_service_project) THEN RAISE EXCEPTION 'invalid_event'; END IF;
        v_project := v_service_project;
        IF EXISTS (SELECT 1 FROM public.supplier_invoice_lines b JOIN public.supplier_invoices si ON si.id=b.supplier_invoice_id
                    WHERE b.company_id=v_company AND b.po_service_line_id=app._j_uuid(l,'po_service_line_id')
                      AND si.status IN ('proposed','needs_check','confirmed')) THEN RAISE EXCEPTION 'already_decided'; END IF;
      END IF;
      IF v_unver THEN
        v_note := coalesce(v_note, 'vat_unverified');
      END IF;

      INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty,
                                                 line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id, return_qty, project_id,
                                                 vat_unverified, po_service_line_id, cost_kind)
      VALUES (v_company, p_invoice_id, pos, v_item, app._j_text(l, 'description'), v_unit, v_qty,
              v_total, v_vat, v_rate, v_rline, v_ret, v_project, v_unver, app._j_uuid(l,'po_service_line_id'), CASE WHEN l ? 'po_service_line_id' THEN 'subcontracting' END);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

CREATE FUNCTION app.tg_receipt_stock_lines_only() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.purchase_order_lines p WHERE p.company_id=NEW.company_id AND p.id=NEW.po_line_id AND p.item_id IS NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  RETURN NEW;
END $$;
ALTER FUNCTION app.tg_receipt_stock_lines_only() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_receipt_stock_lines_only() FROM PUBLIC;
CREATE TRIGGER receipt_stock_lines_only BEFORE INSERT OR UPDATE OF po_line_id ON public.receipt_lines
 FOR EACH ROW WHEN (NEW.po_line_id IS NOT NULL) EXECUTE FUNCTION app.tg_receipt_stock_lines_only();

-- Ordered services are billed directly. Caller RLS controls which invoices contribute.
CREATE FUNCTION app.po_service_billing() RETURNS TABLE(po_service_line_id uuid, billed numeric)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = app,public,pg_temp AS $$
  SELECT il.po_service_line_id,
    coalesce(sum(il.qty) FILTER (WHERE si.status = 'confirmed'), 0) AS billed
  FROM public.supplier_invoice_lines il JOIN public.supplier_invoices si ON si.company_id = il.company_id AND si.id = il.supplier_invoice_id
 WHERE il.company_id = app.current_company_id() AND il.po_service_line_id IS NOT NULL AND si.status IN ('proposed','needs_check','confirmed')
 GROUP BY il.po_service_line_id
$$;
ALTER FUNCTION app.po_service_billing() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.po_service_billing() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.po_service_billing() TO app_user;
