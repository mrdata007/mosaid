-- 0030: review fixes for Plan 3 Block 2 (0024-0026: purchasing, supplier invoices).
--
-- 1. Partial invoices [lead decision 2026-11-17]. The price difference of an invoice line matched to
--    a receipt line is (invoice unit price - receipt unit price) x invoiced qty, never total vs
--    total: diff = invoice value - round(receipt ledger value x invoiced base qty / received base
--    qty). The base quantity matched is stored on the invoice line (matched_qty_base, set at
--    confirmation, also for goods received by the invoice itself). Several invoices (or several
--    lines of one invoice) can match one receipt line until its received quantity is used up;
--    matching more than remains -> over_invoiced (replaces the old "one invoice line per receipt
--    line" document_linked). Lines confirmed before 0030 have matched_qty_base NULL and count as the
--    whole receipt line. app.receipt_line_open_qty (purchases.view) gives what is left to invoice.
--    A matched line needs a quantity at confirmation (invalid_quantity).
-- 2. Stock partly consumed: only the share for the quantity still on hand is posted as a
--    revaluation: posted = round(diff x min(on hand, invoiced qty) / invoiced qty), on hand = the
--    item's company-wide quantity (item_costs) at confirmation. The rest is stored on the line:
--    price_diff_unposted_centimes, price_diff_unposted_reason 'consumed' (stock gone) or
--    'negative_value' (the change would make the item's value negative: nothing posted at all).
--    price_diff_posted = true when a revaluation was posted (its value = diff - unposted).
-- 3. An item line of an invoice without a quantity -> needs_check 'no_quantity' (a line problem
--    found at insertion, e.g. invalid_qty, is reported first).
-- 4. Revaluation rows of stock_movements are visible only with purchase_prices.view (on top of
--    stock.view_movements): a role without purchase prices must not learn that a price changed.
-- 5. set_supplier_opening_balance: due date before the as-of date -> invalid_event.
--    A supplier invoice / credit note with total 0 -> needs_check 'zero_total' (a flag for the
--    person; confirmation is not blocked: free goods exist).
--    One AI proposal feeds one document: propose_supplier_invoice with an ai_proposal_id already
--    used by a supplier document or a material usage -> document_linked (unique index backstop on
--    supplier_invoices).
--
-- Lock order unchanged: invoice row -> corrected invoice / matched receipts (FOR SHARE) then their
-- receipt lines (FOR UPDATE, serialises two invoices on one receipt line) -> counters ->
-- item_costs -> stock_levels.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns, index
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.supplier_invoice_lines
  ADD COLUMN matched_qty_base numeric(14,3) CHECK (matched_qty_base > 0),
  ADD COLUMN price_diff_unposted_centimes bigint,
  ADD COLUMN price_diff_unposted_reason text CHECK (price_diff_unposted_reason IN ('consumed', 'negative_value')),
  ADD CONSTRAINT supplier_invoice_lines_unposted_check
    CHECK ((price_diff_unposted_reason IS NULL) = (coalesce(price_diff_unposted_centimes, 0) = 0)),
  ADD CONSTRAINT supplier_invoice_lines_matched_check
    CHECK (matched_qty_base IS NULL OR receipt_line_id IS NOT NULL);

CREATE UNIQUE INDEX supplier_invoices_ai_proposal_uq ON public.supplier_invoices (company_id, ai_proposal_id)
  WHERE ai_proposal_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 2. Revaluations hidden without purchase prices
-- ---------------------------------------------------------------------------------------------

ALTER POLICY stock_movements_select ON public.stock_movements
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('stock.view_movements'))
         AND (movement_type <> 'revaluation' OR (SELECT app.has_permission('purchase_prices.view'))));

-- ---------------------------------------------------------------------------------------------
-- 3. Invoiced quantity per receipt line
-- ---------------------------------------------------------------------------------------------

-- Base quantity of a receipt line already matched by CONFIRMED supplier invoice lines (internal).
CREATE FUNCTION app._receipt_line_invoiced_qty(p_receipt_line_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(coalesce(il.matched_qty_base, m.qty_base)), 0)
      FROM public.supplier_invoice_lines il
      JOIN public.supplier_invoices si ON si.id = il.supplier_invoice_id
      JOIN public.receipt_lines rl ON rl.id = il.receipt_line_id
      LEFT JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE il.company_id = app.current_company_id() AND il.receipt_line_id = p_receipt_line_id
       AND si.status = 'confirmed'
  $$;

-- purchases.view. Received base quantity of a posted receipt line not yet matched by a confirmed
-- supplier invoice. NULL while the receipt is not posted. Another company's line -> not_found.
CREATE FUNCTION app.receipt_line_open_qty(p_receipt_line_id uuid) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_received numeric;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = p_receipt_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT m.qty_base INTO v_received
      FROM public.receipt_lines rl JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = v_company AND rl.id = p_receipt_line_id;
    IF v_received IS NULL THEN
      RETURN NULL;
    END IF;
    RETURN v_received - app._receipt_line_invoiced_qty(p_receipt_line_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Machine checks: zero_total, no_quantity
-- ---------------------------------------------------------------------------------------------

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
    RETURN NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Proposal: one AI proposal, one document; line reasons before no_quantity
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.propose_supplier_invoice(
  p_client_event_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_header jsonb,
  p_lines jsonb,
  p_kind app.payable_kind DEFAULT 'invoice'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_corrects uuid;
    v_total bigint;
    v_vat bigint;
    v_reason text;
    v_doc_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT s.id INTO v_id FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    IF p_photo_path IS NULL OR btrim(p_photo_path) = '' OR p_kind IS NULL OR p_kind = 'opening' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_header, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                           'vat_centimes', 'corrects_id']);
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id)
         OR EXISTS (SELECT 1 FROM public.material_usages u WHERE u.company_id = v_company AND u.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = app._j_uuid(p_header, 'supplier_id');
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    END IF;
    IF app._j_uuid(p_header, 'corrects_id') IS NOT NULL THEN
      SELECT s.id INTO v_corrects FROM public.supplier_invoices s
       WHERE s.company_id = v_company AND s.id = app._j_uuid(p_header, 'corrects_id') AND s.kind = 'invoice' AND p_kind = 'credit_note';
      IF v_corrects IS NULL THEN
        v_reason := coalesce(v_reason, 'unknown_invoice');
      END IF;
    END IF;
    v_total := app._j_bigint(p_header, 'total_centimes');
    v_vat := app._j_bigint(p_header, 'vat_centimes');
    IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
       OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
      v_total := NULL;
      v_vat := NULL;
    END IF;

    INSERT INTO public.supplier_invoices (company_id, kind, supplier_id, supplier_ref, invoice_date, due_date, total_centimes,
                                          vat_centimes, photo_path, ai_proposal_id, client_event_id, corrects_id, proposed_by)
    VALUES (v_company, p_kind, v_supplier, app._j_text(p_header, 'supplier_ref'), app._j_date(p_header, 'invoice_date'),
            app._j_date(p_header, 'due_date'), v_total, v_vat, btrim(p_photo_path), p_ai_proposal_id, p_client_event_id,
            v_corrects, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT s.id INTO v_id FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_supplier_invoice_lines(v_id, p_kind, p_lines, false);
    v_doc_reason := app._supplier_invoice_reason(v_id);
    -- A quantity removed at insertion (invalid_qty) is the better explanation than no_quantity.
    IF v_doc_reason = 'no_quantity' AND v_line_reason IS NOT NULL THEN
      v_doc_reason := NULL;
    END IF;
    v_reason := coalesce(v_reason, v_doc_reason, v_line_reason);
    IF v_reason IS NOT NULL THEN
      UPDATE public.supplier_invoices SET status = 'needs_check', check_reason = v_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Confirmation: per-unit price difference, partial invoices, prorated revaluation
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_credited bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_received numeric;
    v_this numeric;
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_rvalue bigint;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_posted bigint;
    v_unposted bigint;
    v_unposted_reason text;
    v_onhand numeric;
    v_item_value bigint;
    v_move uuid;
    v_matched uuid[];
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        CONTINUE;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           FOR SHARE;
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id
           OR rl.stock_movement_id IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        -- Serialises two invoices matching the same receipt line.
        PERFORM 1 FROM public.receipt_lines x WHERE x.id = rl.id FOR UPDATE;
        IF l.qty IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        SELECT m.qty_base INTO v_received FROM public.stock_movements m WHERE m.id = rl.stock_movement_id;
        SELECT coalesce(sum(app.to_base_qty(o.item_id, o.unit_id, o.qty)), 0) INTO v_this
          FROM public.supplier_invoice_lines o
         WHERE o.company_id = v_company AND o.supplier_invoice_id = s.id AND o.receipt_line_id = rl.id
           AND o.qty IS NOT NULL AND o.unit_id IS NOT NULL;
        IF app._receipt_line_invoiced_qty(rl.id) + v_this > v_received THEN
          RAISE EXCEPTION 'over_invoiced';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, coalesce(l.return_qty, l.qty));
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_matched
      FROM public.supplier_invoice_lines x
     WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.receipt_line_id IS NOT NULL;

    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id, matched_qty_base = m.qty_base
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      IF s.kind = 'invoice' AND l.id = ANY (v_matched) THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
        SELECT m.value_centimes, m.qty_base INTO v_rvalue, v_received
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        -- The receipt's value of the quantity invoiced: receipt unit price x invoiced qty.
        v_receipt_value := round(v_rvalue::numeric * v_qty_base / v_received)::bigint;
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        v_move := NULL;
        v_unposted := NULL;
        v_unposted_reason := NULL;
        IF v_diff <> 0 THEN
          -- Same order as app._post_revaluation: company row (share) -> item_costs.
          PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
          SELECT o_qty, o_value INTO v_onhand, v_item_value FROM app._lock_item_costs(v_company, l.item_id);
          v_posted := round(v_diff::numeric * least(greatest(v_onhand, 0), v_qty_base) / v_qty_base)::bigint;
          IF v_posted <> 0 THEN
            v_move := app._post_revaluation(l.item_id, v_posted, 'supplier_invoice_line', l.id, 'supplier_invoice');
          END IF;
          IF v_move IS NOT NULL THEN
            v_unposted := v_diff - v_posted;
            v_unposted_reason := CASE WHEN v_unposted <> 0 THEN 'consumed' END;
          ELSE
            v_unposted := v_diff;
            v_unposted_reason := CASE WHEN v_posted <> 0 THEN 'negative_value' ELSE 'consumed' END;
          END IF;
        END IF;
        UPDATE public.supplier_invoice_lines
           SET matched_qty_base = v_qty_base,
               price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               price_diff_unposted_centimes = v_unposted,
               price_diff_unposted_reason = v_unposted_reason,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.return_qty);
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Opening balance: due date not before the as-of date
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.set_supplier_opening_balance(p_supplier_id uuid, p_amount_centimes bigint, p_as_of date, p_due_date date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_as_of IS NULL OR p_as_of > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_due_date IS NOT NULL AND p_due_date < p_as_of THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices x
                WHERE x.company_id = v_company AND x.supplier_id = p_supplier_id AND x.kind = 'opening') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    INSERT INTO public.supplier_invoices (company_id, kind, supplier_id, invoice_date, due_date, total_centimes, vat_centimes,
                                          status, proposed_by, decided_by, decided_at)
    VALUES (v_company, 'opening', p_supplier_id, p_as_of, p_due_date, p_amount_centimes, 0,
            'confirmed', app.current_user_id(), app.current_user_id(), now())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._receipt_line_invoiced_qty(uuid) OWNER TO app_owner;
ALTER FUNCTION app.receipt_line_open_qty(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._receipt_line_invoiced_qty(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.receipt_line_open_qty(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_line_open_qty(uuid) TO app_user;
