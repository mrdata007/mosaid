-- 0020: stock corrections — value-only revaluation and reversal (Plan 3 Task 2, design D1).
--
-- The ledger stays append-only; a correction is a new row:
--   revaluation  qty 0, no location, value = the change of the item's total value
--                (app.revalue_item, stock.correct).
--   reversal     exact mirror of ONE earlier row: -qty, -value, same item / location / batch /
--                project, reverses_id -> the original, at most one reversal per row
--                (app.reverse_stock_movement, stock.correct; app._reverse_stock_movement for the
--                document cancel functions of later tasks). VAT 0 (the VAT part belongs to the
--                original document). A mirror that would leave the item with a negative value, or
--                with zero quantity and a value, is refused (reversal_not_possible): the fix is then
--                an adjustment plus a revaluation, never a silent re-pricing. A mirror that takes out
--                more than the location holds -> insufficient_stock.
--
-- app.post_stock_movement is split in two:
--   app._post_stock_movement  internal, NOT granted: the 0016 body without the permission guard,
--                             plus the document-owned types (production_output, delivery,
--                             customer_return, supplier_return).
--   app.post_stock_movement   public: stock.post, then only the five manual types (opening,
--                             receipt, issue_production, return_production, adjustment), so nobody
--                             can fake a delivery or a finished product with stock.post.
--
-- app._last_purchase_price ignores receipts / openings that were reversed.
--
-- Permission stock.correct (requires stock.post, stock_value.view; no template: owner only until
-- the CEO ticks it).

-- ---------------------------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('stock.correct', '{stock.post,stock_value.view}', false);

-- ---------------------------------------------------------------------------------------------
-- 2. Ledger columns and checks
-- ---------------------------------------------------------------------------------------------

-- Old checks (names looked up in pg_constraint, from 0006):
--   stock_movements_qty_base_check  CHECK (qty_base <> 0)
--   stock_movements_check           CHECK ((qty_base > 0 AND value_centimes >= 0) OR (qty_base < 0 AND value_centimes <= 0))
-- replaced by stock_movements_kind_check (same rule for every type but revaluation).
ALTER TABLE public.stock_movements
  ALTER COLUMN location_id DROP NOT NULL,
  ADD COLUMN reverses_id uuid REFERENCES public.stock_movements (id),
  ADD COLUMN reason text,
  DROP CONSTRAINT stock_movements_qty_base_check,
  DROP CONSTRAINT stock_movements_check,
  ADD CONSTRAINT stock_movements_kind_check CHECK (
    CASE WHEN movement_type = 'revaluation'
         THEN qty_base = 0 AND location_id IS NULL AND value_centimes <> 0
         ELSE qty_base <> 0 AND location_id IS NOT NULL
              AND ((qty_base > 0 AND value_centimes >= 0) OR (qty_base < 0 AND value_centimes <= 0))
    END),
  ADD CONSTRAINT stock_movements_reversal_check CHECK ((movement_type = 'reversal') = (reverses_id IS NOT NULL)),
  ADD CONSTRAINT stock_movements_reason_check CHECK (
    (reason IS NULL OR btrim(reason) <> '')
    AND (movement_type NOT IN ('revaluation', 'reversal') OR reason IS NOT NULL));

-- One reversal per row.
CREATE UNIQUE INDEX stock_movements_reverses_uq ON public.stock_movements (reverses_id) WHERE reverses_id IS NOT NULL;

-- Readable like the quantity columns (stock.view_movements policy of 0013).
GRANT SELECT (reverses_id, reason) ON public.stock_movements TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Last purchase price: reversed receipts / openings do not count
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._last_purchase_price(p_company_id uuid, p_item_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.value_centimes::numeric / m.qty_base
      FROM public.stock_movements m
     WHERE m.company_id = p_company_id
       AND m.item_id = p_item_id
       AND m.movement_type IN ('receipt', 'opening')
       AND NOT EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_id = m.id)
     ORDER BY (m.movement_type = 'receipt') DESC, m.seq DESC
     LIMIT 1
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Internal posting function (not granted)
-- ---------------------------------------------------------------------------------------------

-- Body = app.post_stock_movement of 0016 without its permission guard (the callers check), plus:
--   production_output  inbound, p_total_value_centimes required (>= 0, already on the company
--                      basis: materials + labour), VAT 0
--   customer_return    inbound, valued like return_production (CMUP, else last purchase price, else 0)
--   delivery, supplier_return  outbound at CMUP, like issue_production
--   revaluation, reversal, transfer types -> invalid_movement (they have their own functions)
--   a NULL location -> invalid_movement (the column is nullable now, for revaluations only)
-- Lock order: company row (share) -> item_costs -> stock_levels.
CREATE FUNCTION app._post_stock_movement(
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
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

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

-- ---------------------------------------------------------------------------------------------
-- 5. Public posting function: stock.post, the five manual types only
-- ---------------------------------------------------------------------------------------------

-- Same signature as 0016 (CREATE OR REPLACE keeps owner and grants). Callers inside other functions
-- (confirm_material_usage: issue_production / return_production) are unchanged.
CREATE OR REPLACE FUNCTION app.post_stock_movement(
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
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('stock.post');
    IF p_type IS NULL OR p_type NOT IN ('opening', 'receipt', 'issue_production', 'return_production', 'adjustment') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reversal
-- ---------------------------------------------------------------------------------------------

-- Internal (not granted): used by app.reverse_stock_movement and by the document cancel functions
-- of later tasks, which name their own source. Refuses reversals, revaluations and transfer legs
-- (invalid_movement); a row already reversed -> already_reversed (checked after the item_costs
-- lock, so two concurrent reversals of one row cannot both pass; the unique index is the backstop).
CREATE FUNCTION app._reverse_stock_movement(p_movement_id uuid, p_reason text, p_source_type text, p_source_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    m public.stock_movements%ROWTYPE;
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_new_qty numeric;
    v_new_value bigint;
    v_id uuid;
  BEGIN
    v_company := app.current_company_id();
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' OR p_source_type IS NULL OR btrim(p_source_type) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO m FROM public.stock_movements sm WHERE sm.company_id = v_company AND sm.id = p_movement_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.movement_type IN ('reversal', 'revaluation', 'transfer_out', 'transfer_in', 'to_damaged')
       OR m.transfer_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, m.item_id);
    IF EXISTS (SELECT 1 FROM public.stock_movements r WHERE r.reverses_id = m.id) THEN
      RAISE EXCEPTION 'already_reversed';
    END IF;
    v_level := app._lock_level(v_company, m.item_id, m.location_id, m.batch_id);

    v_new_qty := v_total_qty - m.qty_base;
    v_new_value := v_total_value - m.value_centimes;
    IF v_new_value < 0 OR (v_new_qty = 0 AND v_new_value <> 0) THEN
      RAISE EXCEPTION 'reversal_not_possible';
    END IF;
    IF m.qty_base > 0 AND v_level < m.qty_base THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base - m.qty_base
     WHERE company_id = v_company AND item_id = m.item_id AND location_id = m.location_id
       AND batch_id IS NOT DISTINCT FROM m.batch_id;
    UPDATE public.item_costs
       SET total_qty_base = v_new_qty,
           total_value_centimes = v_new_value
     WHERE company_id = v_company AND item_id = m.item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, reverses_id, reason, created_by
    ) VALUES (
      v_company, m.item_id, m.location_id, m.batch_id, 'reversal', -m.qty_base, -m.value_centimes, 0,
      p_source_type, p_source_id, m.project_id, m.id, btrim(p_reason), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app._reverse_stock_movement(uuid, text, text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._reverse_stock_movement(uuid, text, text, uuid) FROM PUBLIC;

-- stock.correct. Manual reversal of a manual movement: rows owned by a document are reversed only
-- by that document's own cancel function (invalid_movement here).
CREATE FUNCTION app.reverse_stock_movement(p_movement_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_source text;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    SELECT m.source_type INTO v_source
      FROM public.stock_movements m
     WHERE m.company_id = app.current_company_id() AND m.id = p_movement_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_source IN ('material_usage', 'receipt_line', 'delivery_note_line', 'invoice_line',
                    'supplier_invoice_line', 'production_run') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._reverse_stock_movement(p_movement_id, p_reason, 'stock_correction', NULL);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Revaluation
-- ---------------------------------------------------------------------------------------------

-- stock.correct. Sets the item's total value (all locations) to p_new_total_value_centimes with one
-- revaluation row carrying the difference. Item of another company -> not_found; blank reason ->
-- invalid_event; quantity 0, a value NULL or < 0, or no change -> invalid_movement.
CREATE FUNCTION app.revalue_item(p_item_id uuid, p_new_total_value_centimes bigint, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_qty numeric;
    v_value bigint;
    v_delta bigint;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_new_total_value_centimes IS NULL OR p_new_total_value_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
    SELECT o_qty, o_value INTO v_qty, v_value FROM app._lock_item_costs(v_company, p_item_id);
    IF v_qty = 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_delta := p_new_total_value_centimes - v_value;
    IF v_delta = 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    UPDATE public.item_costs
       SET total_value_centimes = p_new_total_value_centimes
     WHERE company_id = v_company AND item_id = p_item_id;
    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, reason, created_by
    ) VALUES (
      v_company, p_item_id, NULL, NULL, 'revaluation', 0, v_delta, 0,
      'stock_correction', NULL, NULL, btrim(p_reason), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.reverse_stock_movement(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.revalue_item(uuid, bigint, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.reverse_stock_movement(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.revalue_item(uuid, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reverse_stock_movement(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.revalue_item(uuid, bigint, text) TO app_user;
