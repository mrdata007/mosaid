-- 0022: FEFO batch split on usage confirm, undoing a confirmed usage (Plan 3 Task 4), and system
-- source types kept off the public posting function (review fix).
--
-- 1. app._system_source_types(): the one list of source_type values owned by the system
--    (documents, production, corrections, transfers). The public app.post_stock_movement refuses
--    them (invalid_movement, compared trimmed and lower-case), so a user with stock.post cannot
--    label a manual row 'receipt_line' (or any document type) and make it unreversible by hand.
--    They are written only by the functions that own them, through app._post_stock_movement.
--    app.reverse_stock_movement reads the same list (it refused the six document types of 0020;
--    'transfer' and 'stock_correction' rows were already refused by their type).
--    LATER PLANS THAT ADD A DOCUMENT SOURCE TYPE MUST ADD IT HERE.
--
-- 2. app.confirm_material_usage restated (0011 body, 0013 guard):
--    - posts through app._post_stock_movement (its source type 'material_usage' is a system type);
--    - a 'used' line of a batch-tracked item with no batch on the draft is split by
--      app.suggest_batches (FEFO: earliest expiry first): one movement per batch, all with
--      source_id = the usage; stock_movement_id = the first. Not enough in the location ->
--      needs_check / insufficient_stock, nothing posted (a level that drops during the posting also
--      ends there: the whole posting is one sub-transaction).
--    - a 'returned' line of a batch-tracked item still needs a batch (invalid_movement, as before):
--      FEFO says where to take from, not where a return goes.
--
-- 3. app.reverse_material_usage(p_usage_id, p_reason): production.confirm. The run must be open
--    (run_closed); the line must be confirmed (invalid_transition); blank reason -> invalid_event.
--    Every movement of the line is mirrored by app._reverse_stock_movement (source 'material_usage',
--    source_id = the usage, so the reversal follows the run in assign_run_to_project and in the
--    close's net materials). The line becomes 'rejected' with qty_base and stock_movement_id
--    cleared; the audit row keeps what it was. The AI proposal of the line is left as it was.
--    A reversal of a 'returned' line whose stock is gone -> insufficient_stock (accepted by the lead).

-- ---------------------------------------------------------------------------------------------
-- 1. System source types
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._system_source_types() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT ARRAY['material_usage', 'production_run', 'stock_correction', 'transfer',
                 'receipt_line', 'delivery_note_line', 'invoice_line', 'supplier_invoice_line']::text[]
  $$;
ALTER FUNCTION app._system_source_types() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._system_source_types() FROM PUBLIC;

-- Same as 0020, plus the source type check.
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
    IF lower(btrim(p_source_type)) = ANY (app._system_source_types()) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._post_stock_movement(
      p_item_id, p_location_id, p_batch_id, p_type, p_qty_base, p_total_value_centimes,
      p_source_type, p_source_id, p_project_id, p_occurred_at, p_vat_centimes);
  END
  $$;

-- Same as 0020, the list read from app._system_source_types().
CREATE OR REPLACE FUNCTION app.reverse_stock_movement(p_movement_id uuid, p_reason text) RETURNS uuid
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
    IF lower(btrim(v_source)) = ANY (app._system_source_types()) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN app._reverse_stock_movement(p_movement_id, p_reason, 'stock_correction', NULL);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Confirm: FEFO split for batch-tracked items
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.confirm_material_usage(p_usage_id uuid, p_qty_base numeric DEFAULT NULL) RETURNS app.usage_status
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    u public.material_usages%ROWTYPE;
    r public.production_runs%ROWTYPE;
    v_qty numeric(14,3);
    v_type app.movement_type;
    v_tracks boolean;
    v_move uuid;
    v_first uuid;
    v_posted numeric(14,3);
    b record;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();

    SELECT mu.run_id INTO v_run FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Lock order: run (share), then the usage line, then stock (inside _post_stock_movement).
    SELECT * INTO r FROM public.production_runs pr WHERE pr.company_id = v_company AND pr.id = v_run FOR SHARE;
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;

    IF u.status IN ('confirmed', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status <> 'open' THEN
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'run_closed' WHERE id = u.id;
      RETURN 'needs_check';
    END IF;

    IF p_qty_base IS NOT NULL AND (p_qty_base <= 0 OR p_qty_base >= 100000000000) THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_qty := coalesce(p_qty_base, u.proposed_qty_base)::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_type := CASE u.direction WHEN 'used' THEN 'issue_production' ELSE 'return_production' END::app.movement_type;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = u.item_id;

    BEGIN
      IF v_tracks AND u.batch_id IS NULL AND u.direction = 'used' THEN
        -- One read of the FEFO plan; each batch posted from it. A batch that drops meanwhile makes
        -- its posting raise insufficient_stock; a plan short of the quantity raises it below.
        v_posted := 0;
        FOR b IN SELECT s.batch_id, s.qty_base FROM app.suggest_batches(u.item_id, u.location_id, v_qty) s LOOP
          v_move := app._post_stock_movement(
            u.item_id, u.location_id, b.batch_id, v_type, b.qty_base, NULL,
            'material_usage', u.id, r.project_id, now(), 0);
          v_first := coalesce(v_first, v_move);
          v_posted := v_posted + b.qty_base;
        END LOOP;
        IF v_posted < v_qty THEN
          RAISE EXCEPTION 'insufficient_stock';
        END IF;
      ELSE
        v_first := app._post_stock_movement(
          u.item_id, u.location_id, u.batch_id, v_type, v_qty, NULL,
          'material_usage', u.id, r.project_id, now(), 0);
      END IF;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'insufficient_stock' THEN
        RAISE;
      END IF;
      UPDATE public.material_usages SET status = 'needs_check', check_reason = 'insufficient_stock' WHERE id = u.id;
      RETURN 'needs_check';
    END;

    UPDATE public.material_usages
       SET status = 'confirmed', check_reason = NULL, qty_base = v_qty, stock_movement_id = v_first,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
    IF u.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = u.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN 'confirmed';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Undo a confirmed usage
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.reverse_material_usage(p_usage_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_run uuid;
    u public.material_usages%ROWTYPE;
    r public.production_runs%ROWTYPE;
    m record;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();

    SELECT mu.run_id INTO v_run FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id;
    IF v_run IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Same lock order as confirm: run (share), usage line, then stock (inside _reverse_stock_movement).
    SELECT * INTO r FROM public.production_runs pr WHERE pr.company_id = v_company AND pr.id = v_run FOR SHARE;
    SELECT * INTO u FROM public.material_usages mu WHERE mu.company_id = v_company AND mu.id = p_usage_id FOR UPDATE;

    IF r.status <> 'open' THEN
      RAISE EXCEPTION 'run_closed';
    END IF;
    IF u.status <> 'confirmed' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;

    FOR m IN
      SELECT sm.id
        FROM public.stock_movements sm
       WHERE sm.company_id = v_company
         AND sm.source_type = 'material_usage'
         AND sm.source_id = u.id
         AND sm.movement_type <> 'reversal'
         AND NOT EXISTS (SELECT 1 FROM public.stock_movements rv WHERE rv.reverses_id = sm.id)
       ORDER BY sm.seq
    LOOP
      PERFORM app._reverse_stock_movement(m.id, p_reason, 'material_usage', u.id);
    END LOOP;

    UPDATE public.material_usages
       SET status = 'rejected', check_reason = NULL, qty_base = NULL, stock_movement_id = NULL,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = u.id;
  END
  $$;

ALTER FUNCTION app.reverse_material_usage(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.reverse_material_usage(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.reverse_material_usage(uuid, text) TO app_user;
