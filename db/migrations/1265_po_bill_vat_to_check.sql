-- P1-16 residual. A typed-total purchase order line (TTC + VAT typed, no rate) keeps its typed VAT. Migration 1261 gives the line the
-- one company rate that reproduces it to the centime; when NO single rate fits, the line used to fall back silently. Now such a line is
-- marked "vat_unverified" (a to-check mark on the bill line): its VAT stays exactly as typed (nothing added, nothing claimed), the bill
-- waits as needs_check with check_reason 'vat_unverified' (so it is in the bills "à vérifier" list), and its row on the VAT relevé
-- (ledger.vat_deductions) carries the flag 'vat_unverified'.
-- Restated: app._supplier_invoice_reason (from 0030), app._po_bill_lines (from 1261), app._insert_supplier_invoice_lines (from 0026), app._ledger_vat_deduction_items (from 0311).

ALTER TABLE public.supplier_invoice_lines ADD COLUMN vat_unverified boolean NOT NULL DEFAULT false;

-- Restated from 0026_supplier_invoices.sql:206; only the optional key vat_unverified is new (stored; the line note is 'vat_unverified').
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
    v_unver boolean;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes',
                                      'vat_rate_bp', 'receipt_line_id', 'return_qty', 'project_id', 'vat_unverified']);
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
      IF v_unver THEN
        v_note := coalesce(v_note, 'vat_unverified');
      END IF;

      INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty,
                                                 line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id, return_qty, project_id,
                                                 vat_unverified)
      VALUES (v_company, p_invoice_id, pos, v_item, app._j_text(l, 'description'), v_unit, v_qty,
              v_total, v_vat, v_rate, v_rline, v_ret, v_project, v_unver);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

ALTER FUNCTION app._insert_supplier_invoice_lines(uuid, app.payable_kind, jsonb, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._insert_supplier_invoice_lines(uuid, app.payable_kind, jsonb, boolean) FROM PUBLIC;

-- Restated from 0030_block2_review_fixes.sql:107 (latest); only the last check is new: a line marked vat_unverified keeps the bill
-- in needs_check (so a header edit does not drop it back to proposed).
CREATE OR REPLACE FUNCTION app._supplier_invoice_reason(p_invoice_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    s public.supplier_invoices%ROWTYPE;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
  BEGIN
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id;
    IF s.supplier_id IS NULL THEN
      RETURN 'no_supplier';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RETURN 'invalid_date';
    END IF;
    IF s.supplier_ref IS NULL THEN
      RETURN 'no_reference';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RETURN 'duplicate_document';
    END IF;
    SELECT sum(l.line_total_centimes), sum(l.vat_centimes),
           count(*) FILTER (WHERE l.line_total_centimes IS NULL OR l.vat_centimes IS NULL)
      INTO v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines l WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR coalesce(v_sum, 0) <> s.total_centimes OR coalesce(v_vat, 0) <> s.vat_centimes THEN
      RETURN 'totals_mismatch';
    END IF;
    IF s.total_centimes = 0 THEN
      RETURN 'zero_total';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoice_lines l JOIN public.projects p ON p.id = l.project_id
          WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id AND p.status IN ('closed', 'cancelled')) THEN
      RETURN 'project_closed';
    END IF;
    IF s.kind = 'invoice' AND EXISTS (
         SELECT 1 FROM public.supplier_invoice_lines l
          WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id AND l.item_id IS NOT NULL AND l.qty IS NULL) THEN
      RETURN 'no_quantity';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoice_lines l
          WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id AND l.vat_unverified) THEN
      RETURN 'vat_unverified';
    END IF;
    RETURN NULL;
  END
  $$;

ALTER FUNCTION app._supplier_invoice_reason(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._supplier_invoice_reason(uuid) FROM PUBLIC;

-- Restated from 1261_po_bill_typed_vat_rate.sql:4; new: a typed line with VAT whose rate is not reconstructed uniquely is
-- returned with "vat_unverified": true. Its amounts are unchanged (the VAT stays as typed).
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
    RETURN v_out;
  END
  $$;

ALTER FUNCTION app._po_bill_lines(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._po_bill_lines(uuid) FROM PUBLIC;

-- Restated from 0311_ledger_vat.sql:1230; only the flag column is new: a bill row whose bill has a line marked vat_unverified
-- carries the flag 'vat_unverified' (added to any flag already there). Nothing else changes.
CREATE OR REPLACE FUNCTION app._ledger_vat_deduction_items(p_company uuid, p_year integer, p_period integer, p_kind text DEFAULT NULL)
  RETURNS TABLE (order_no integer, status text, missing text, kind text, invoice_no text, invoice_no_internal boolean, description text, ht_centimes bigint,
                 vat_centimes bigint, lost_centimes bigint, ttc_centimes bigint, supplier_if text, supplier_ice text, supplier_name text,
                 vat_rate_bp integer, payment_mode text, payment_date date, invoice_date date, flag text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s       public.ledger_settings;
    v_kind  text;
    v_start date;
    v_end   date;
    v_ret   public.vat_returns;
    v_items jsonb;
  BEGIN
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = p_company;
    IF NOT FOUND OR NOT s.live THEN
      RETURN;
    END IF;
    v_kind := coalesce(p_kind, s.vat_period);
    IF v_kind NOT IN ('monthly', 'quarterly') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_start := app._ledger_vat_pstart(v_kind, p_year, p_period);
    v_end := app._ledger_vat_pend(v_kind, p_year, p_period);
    IF v_end < s.books_start THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT * INTO v_ret FROM public.vat_returns r
     WHERE r.company_id = p_company AND r.year = p_year AND r.period_no = p_period AND r.period_kind = v_kind;
    IF FOUND THEN
      v_items := v_ret.deductions;
    ELSE
      v_items := app._ledger_vat_ded_period(p_company, v_start, v_end);
    END IF;
    RETURN QUERY
      SELECT (row_number() OVER (ORDER BY y.eff, y.doc, y.rate))::integer,
             CASE WHEN y.excluded IS NULL THEN 'deducted' ELSE 'excluded' END,
             y.excluded, y.kind,
             CASE WHEN y.kind = 'expense' THEN coalesce(ox.supplier_doc_ref, e.year::text || '/' || e.number::text) ELSE sv.supplier_ref END,
             (y.kind = 'expense' AND ox.supplier_doc_ref IS NULL),
             CASE WHEN y.kind = 'expense' THEN coalesce(ec.name, 'Dépense')
                  ELSE coalesce((SELECT l.description FROM public.supplier_invoice_lines l
                                  WHERE l.company_id = p_company AND l.supplier_invoice_id = sv.id AND l.description IS NOT NULL
                                  ORDER BY l.position LIMIT 1), 'Facture fournisseur') END,
             y.base, y.vat - y.lost, y.lost, y.base + y.vat,
             sp.tax_id, sp.ice, sp.name, y.rate,
             CASE WHEN y.kind = 'expense' THEN CASE WHEN e.paid_from = 'cash' THEN '1' ELSE '4' END
                  ELSE app._ledger_vat_mode_code(pm.method::text) END,
             y.eff,
             CASE WHEN y.kind = 'expense' THEN e.expense_date ELSE sv.invoice_date END,
             nullif(concat_ws(',', y.flag,
                              CASE WHEN y.kind IN ('bill', 'old_bill') AND EXISTS (
                                     SELECT 1 FROM public.supplier_invoice_lines vl
                                      WHERE vl.company_id = p_company AND vl.supplier_invoice_id = sv.id AND vl.vat_unverified)
                                   THEN 'vat_unverified' END), '')
        FROM jsonb_to_recordset(v_items) AS y (kind text, doc uuid, pay uuid, eff date, rate integer, assets boolean, base bigint, vat bigint,
                                                lost bigint, excluded text, flag text)
        LEFT JOIN public.supplier_invoices sv ON y.kind IN ('bill', 'old_bill') AND sv.company_id = p_company AND sv.id = y.doc
        LEFT JOIN public.expenses e ON y.kind = 'expense' AND e.company_id = p_company AND e.id = y.doc
        LEFT JOIN public.ledger_document_options ox ON ox.company_id = p_company AND ox.target_type = 'expense' AND ox.target_id = e.id
        LEFT JOIN public.expense_categories ec ON ec.company_id = p_company AND ec.id = e.category_id
        LEFT JOIN public.suppliers sp ON sp.company_id = p_company AND sp.id = coalesce(sv.supplier_id, e.supplier_id)
        LEFT JOIN public.payments pm ON pm.company_id = p_company AND pm.id = y.pay
       ORDER BY 1;
  END
  $$;

ALTER FUNCTION app._ledger_vat_deduction_items(uuid, integer, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_vat_deduction_items(uuid, integer, integer, text) FROM PUBLIC;
