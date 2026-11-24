-- 0561: Default stock locations (Entrepôt principal + Rebut), honest missing-location errors,
-- and receipt-specific draft access (Wave 1 Group B: BUG-011, BUG-013, BUG-014,
-- BUG-015, BUG-036).
--
-- 1. Every new company gets a default warehouse ("Entrepôt principal", is_default = true) and a
--    scrap location ("Rebut", kind = 'damaged') via an AFTER INSERT trigger on public.companies
--    (same pattern as 0217_vat_rates_seed.sql). Backfills existing companies that have none,
--    idempotently (ON CONFLICT DO NOTHING; companies that already have them are untouched).
-- 2. app._create_delivery_note, app.draft_receipt, app.update_receipt_draft, and app._post_receipt:
--    resolve the active default warehouse; if none exists, raise 'no_default_location' instead of
--    'invalid_event'; update_receipt_draft with location_id = null keeps/resolves the active default
--    warehouse instead of clearing location_id to NULL.
-- 3. A receipt can be drafted with purchases.draft or purchases.manage.

CREATE FUNCTION app._seed_default_locations(p_company uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    -- An archived warehouse cannot be used for new stock. Keep its stock history.
    UPDATE public.locations SET is_default = false
     WHERE company_id = p_company AND is_default AND NOT active;
    IF NOT EXISTS (SELECT 1 FROM public.locations WHERE company_id = p_company AND is_default) THEN
      UPDATE public.locations SET is_default = true
       WHERE id = (SELECT l.id FROM public.locations l
                    WHERE l.company_id = p_company AND l.kind = 'warehouse' AND l.active
                    ORDER BY EXISTS (SELECT 1 FROM public.stock_levels s WHERE s.company_id = p_company
                                       AND s.location_id = l.id AND s.qty_base > 0) DESC, l.created_at, l.id
                    LIMIT 1);
      IF NOT FOUND THEN
        INSERT INTO public.locations (company_id, kind, name, is_default)
        VALUES (p_company, 'warehouse', 'Entrepôt principal', true);
      END IF;
    END IF;

    -- There is one scrap identity per company, including its historical movements.
    INSERT INTO public.locations (company_id, kind, name, is_default)
    VALUES (p_company, 'damaged', 'Rebut', false)
    ON CONFLICT (company_id) WHERE kind = 'damaged' DO UPDATE SET active = true
      WHERE NOT locations.active;
  END
  $$;

CREATE FUNCTION app._seed_default_locations_on_company() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_default_locations(NEW.id);
    RETURN NULL;
  END
  $$;

CREATE TRIGGER seed_default_locations AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app._seed_default_locations_on_company();

-- Backfill existing companies that have no default warehouse or no scrap location.
SELECT app._seed_default_locations(c.id)
  FROM public.companies c;

-- Restated from 0028: require an active default warehouse and raise no_default_location when absent.
CREATE OR REPLACE FUNCTION app._create_delivery_note(
  p_customer_id uuid,
  p_lines jsonb,
  p_sales_order_id uuid,
  p_project_id uuid,
  p_location_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    o public.sales_orders%ROWTYPE;
    v_project uuid := p_project_id;
    v_location uuid;
    v_id uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_sales_order_id IS NOT NULL THEN
      SELECT * INTO o FROM public.sales_orders x WHERE x.company_id = v_company AND x.id = p_sales_order_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF o.customer_id <> p_customer_id THEN
        RAISE EXCEPTION 'partner_mismatch';
      END IF;
      IF o.status <> 'open' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_project := coalesce(v_project, o.project_id);
    END IF;
    PERFORM app._require_open_project(v_project);
    IF p_location_id IS NOT NULL THEN
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.id = p_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
    END IF;
    PERFORM app._json_array(p_lines);
    INSERT INTO public.delivery_notes (company_id, customer_id, sales_order_id, project_id, delivery_date, location_id, created_by)
    VALUES (v_company, p_customer_id, p_sales_order_id, v_project, app.today(), v_location, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._insert_delivery_lines(v_id, p_sales_order_id, p_lines);
    RETURN v_id;
  END
  $$;

-- Restated from 0025: pick active default warehouse on draft_receipt.
CREATE OR REPLACE FUNCTION app.draft_receipt(
  p_client_event_id uuid,
  p_supplier_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_lines jsonb,
  p_purchase_order_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_po uuid;
    v_po_supplier uuid;
    v_location uuid;
    v_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_any_permission(ARRAY['purchases.draft', 'purchases.manage']);
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id;
    IF p_purchase_order_id IS NOT NULL THEN
      SELECT p.id, p.supplier_id INTO v_po, v_po_supplier
        FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = p_purchase_order_id;
    END IF;
    IF v_supplier IS NULL AND p_supplier_id IS NULL AND v_po IS NOT NULL THEN
      v_supplier := v_po_supplier;
    END IF;
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    ELSIF p_purchase_order_id IS NOT NULL AND v_po IS NULL THEN
      v_reason := 'unknown_po';
    ELSIF v_po IS NOT NULL AND v_po_supplier <> v_supplier THEN
      v_reason := 'partner_mismatch';
    END IF;
    SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;

    INSERT INTO public.receipts (company_id, supplier_id, purchase_order_id, receipt_date, location_id, photo_path,
                                 ai_proposal_id, client_event_id, needs_check, check_reason, drafted_by)
    VALUES (v_company, v_supplier, v_po, app.today(), v_location, nullif(btrim(p_photo_path), ''),
            p_ai_proposal_id, p_client_event_id, v_reason IS NOT NULL, v_reason, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT r.id INTO v_id FROM public.receipts r WHERE r.company_id = v_company AND r.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_receipt_lines(v_id, v_po, p_lines, false);
    IF v_reason IS NULL AND v_line_reason IS NOT NULL THEN
      UPDATE public.receipts SET needs_check = true, check_reason = v_line_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- Restated from 0025: location_id = null resolves to active default warehouse instead of clearing to NULL.
CREATE OR REPLACE FUNCTION app.update_receipt_draft(p_receipt_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    r public.receipts%ROWTYPE;
    v_date date;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    PERFORM app._json_keys(coalesce(p_header, '{}'::jsonb),
      ARRAY['supplier_id', 'receipt_date', 'location_id', 'supplier_ref', 'purchase_order_id']);
    p_header := coalesce(p_header, '{}'::jsonb);

    IF p_header ? 'supplier_id' THEN
      v_id := app._j_uuid(p_header, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.supplier_id := v_id;
    END IF;
    IF p_header ? 'receipt_date' THEN
      v_date := app._j_date(p_header, 'receipt_date');
      IF v_date IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_date > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      r.receipt_date := v_date;
    END IF;
    IF p_header ? 'location_id' THEN
      v_id := app._j_uuid(p_header, 'location_id');
      IF v_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM public.locations l WHERE l.company_id = v_company AND l.id = v_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      ELSE
        SELECT l.id INTO v_id FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
      END IF;
      r.location_id := v_id;
    ELSIF r.location_id IS NULL THEN
      SELECT l.id INTO r.location_id FROM public.locations l WHERE l.company_id = v_company AND l.is_default AND l.active;
    END IF;
    IF p_header ? 'supplier_ref' THEN
      r.supplier_ref := app._j_text(p_header, 'supplier_ref');
    END IF;
    IF p_header ? 'purchase_order_id' THEN
      v_id := app._j_uuid(p_header, 'purchase_order_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      r.purchase_order_id := v_id;
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      DELETE FROM public.receipt_lines WHERE company_id = v_company AND receipt_id = p_receipt_id;
      PERFORM app._insert_receipt_lines(p_receipt_id, r.purchase_order_id, p_lines, true);
    END IF;

    UPDATE public.receipts
       SET supplier_id = r.supplier_id, receipt_date = r.receipt_date, location_id = r.location_id,
           supplier_ref = r.supplier_ref, purchase_order_id = r.purchase_order_id,
           needs_check = false, check_reason = NULL
     WHERE id = p_receipt_id;
  END
  $$;

-- Restated from 0025: resolve active default warehouse when r.location_id IS NULL; raise no_default_location if absent.
CREATE OR REPLACE FUNCTION app._post_receipt(p_receipt_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    l public.receipt_lines%ROWTYPE;
    pl public.purchase_order_lines%ROWTYPE;
    v_po_status app.po_status;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_total bigint;
    v_vat bigint;
    v_year integer;
    v_number integer;
    v_batch uuid;
    v_move uuid;
    v_n integer := 0;
  BEGIN
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.supplier_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.location_id IS NULL THEN
      SELECT loc.id INTO r.location_id FROM public.locations loc WHERE loc.company_id = v_company AND loc.is_default AND loc.active;
      IF r.location_id IS NULL THEN
        RAISE EXCEPTION 'no_default_location';
      END IF;
      UPDATE public.receipts SET location_id = r.location_id WHERE id = r.id;
    END IF;
    IF r.receipt_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF r.purchase_order_id IS NOT NULL THEN
      SELECT p.status INTO v_po_status FROM public.purchase_orders p WHERE p.company_id = v_company AND p.id = r.purchase_order_id;
      IF v_po_status NOT IN ('sent', 'closed') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;

    -- Pass 1: check every line, fill in its base quantity and its price.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_n := v_n + 1;
      IF l.item_id IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.qty IS NULL OR l.qty <= 0 OR l.unit_id IS NULL THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.qty);
      IF v_qty_base <= 0 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      v_total := l.line_total_centimes;
      v_vat := l.vat_centimes;
      IF v_total IS NULL THEN
        IF l.po_line_id IS NULL THEN
          RAISE EXCEPTION 'price_required';
        END IF;
        SELECT * INTO pl FROM public.purchase_order_lines x WHERE x.company_id = v_company AND x.id = l.po_line_id;
        IF pl.purchase_order_id IS DISTINCT FROM r.purchase_order_id OR pl.item_id <> l.item_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_total := round(pl.line_total_centimes * v_qty_base / pl.qty_base)::bigint;
        v_vat := round(pl.vat_centimes * v_qty_base / pl.qty_base)::bigint;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF v_tracks AND l.batch_number IS NULL THEN
        RAISE EXCEPTION 'batch_required';
      END IF;
      IF NOT v_tracks AND l.batch_number IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      UPDATE public.receipt_lines
         SET qty_base = v_qty_base, line_total_centimes = v_total, vat_centimes = v_vat
       WHERE id = l.id;
    END LOOP;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;

    -- Number (lock order: document row -> counter -> item_costs).
    v_year := extract(year FROM r.receipt_date)::integer;
    v_number := app.next_document_number(v_company, 'receipt', v_year);

    -- Pass 2: post.
    FOR l IN SELECT * FROM public.receipt_lines x WHERE x.company_id = v_company AND x.receipt_id = r.id ORDER BY x.position LOOP
      v_batch := NULL;
      IF l.batch_number IS NOT NULL THEN
        INSERT INTO public.batches (company_id, item_id, batch_number, expiry_date)
        VALUES (v_company, l.item_id, l.batch_number, l.expiry_date)
        ON CONFLICT (company_id, item_id, batch_number) DO NOTHING;
        SELECT b.id INTO v_batch FROM public.batches b
         WHERE b.company_id = v_company AND b.item_id = l.item_id AND b.batch_number = l.batch_number;
      END IF;
      v_move := app._post_stock_movement(
        l.item_id, r.location_id, v_batch, 'receipt', l.qty_base, l.line_total_centimes,
        'receipt_line', l.id, NULL, now(), l.vat_centimes);
      UPDATE public.receipt_lines SET batch_id = v_batch, stock_movement_id = v_move WHERE id = l.id;
    END LOOP;

    UPDATE public.receipts
       SET status = 'posted', number = v_number, year = v_year, posted_by = app.current_user_id(), posted_at = now(),
           needs_check = false, check_reason = NULL
     WHERE id = r.id;
    IF r.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = r.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

ALTER FUNCTION app._seed_default_locations(uuid) OWNER TO app_owner;
ALTER FUNCTION app._seed_default_locations_on_company() OWNER TO app_owner;
ALTER FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._post_receipt(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._seed_default_locations(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seed_default_locations_on_company() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._create_delivery_note(uuid, jsonb, uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._post_receipt(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.draft_receipt(uuid, uuid, text, uuid, jsonb, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_receipt_draft(uuid, jsonb, jsonb) TO app_user;
