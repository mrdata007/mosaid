-- 0407: Reject inactive locations inside app._post_stock_movement (R2-T05-001).
--
-- Migration 0236 (T05-002) checked locations.active in the four direct stock operations
-- (post_stock_movement, _transfer_stock, scrap_stock_once, count_stock_once) but not in the
-- shared internal helper app._post_stock_movement, leaving document-posting flows
-- (confirm_supplier_invoice, post_invoice, post_receipt, post_delivery_note,
-- post_delivery_return, confirm_material_usage, close_production_run) able to move stock into
-- or out of archived/inactive locations.
--
-- Reversals of historical movements on now-inactive locations go through
-- app._reverse_stock_movement -> app._lock_level (not app._post_stock_movement) and therefore
-- continue to succeed.

-- Restated from 0023_project_lifecycle.sql + active location check (matching 0236 error code).
CREATE OR REPLACE FUNCTION app._post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
  BEGIN
    v_company := app.current_company_id();
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;

    IF p_type IS NULL OR p_qty_base IS NULL OR p_location_id IS NULL
       OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged', 'revaluation', 'reversal') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      -- p_total_value_centimes is the TTC line total; the VAT inside it is 0 .. total.
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0
         OR p_vat_centimes IS NULL OR p_vat_centimes < 0 OR p_vat_centimes > p_total_value_centimes THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_type = 'production_output' THEN
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 OR p_vat_centimes IS DISTINCT FROM 0 THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL OR p_vat_centimes IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    IF NOT EXISTS (
      SELECT 1 FROM public.locations l
       WHERE l.company_id = v_company
         AND l.id = p_location_id
         AND l.active
    ) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_open_project(p_project_id);

    -- Share lock: a concurrent set_company_cost_basis waits for this movement (then basis_locked).
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR SHARE;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      IF v_basis = 'ht' THEN
        v_value := p_total_value_centimes - p_vat_centimes;
      ELSE
        v_value := p_total_value_centimes;
      END IF;
    ELSIF p_type = 'production_output' THEN
      v_qty := v_abs;
      v_value := p_total_value_centimes;
    ELSIF p_type IN ('return_production', 'customer_return') OR (p_type = 'adjustment' AND p_qty_base > 0) THEN
      v_qty := v_abs;
      IF v_total_qty > 0 THEN
        v_value := round(v_abs * v_total_value / v_total_qty)::bigint;
      ELSE
        v_price := app._last_purchase_price(v_company, p_item_id);
        v_value := coalesce(round(v_abs * v_price)::bigint, 0);
      END IF;
    ELSE -- issue_production, delivery, supplier_return, negative adjustment
      IF v_level < v_abs THEN
        RAISE EXCEPTION 'insufficient_stock';
      END IF;
      v_qty := -v_abs;
      v_value := -app._outbound_value(v_abs, v_total_qty, v_total_value);
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base + v_qty,
           total_value_centimes = total_value_centimes + v_value
     WHERE company_id = v_company AND item_id = p_item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value, coalesce(p_vat_centimes, 0),
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app._post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)
  OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)
  FROM PUBLIC;
