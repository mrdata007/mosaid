-- 1618: a count written without internet arrives late. It must never wipe out what happened in between.
--
-- 1. site_stock.count posts (counted - level at arrival). Written at 9:00 without internet and sent at 11:00, it would
--    undo a delivery of 10:00. The phone now sends the quantity it showed when the person counted: another level at
--    arrival -> 'stale', nothing posted, the person counts again. Absent (NULL) = the old behaviour (a count typed
--    while connected).
-- 2. stock_counts.save_lines had no guard: two people counting the same line, the last one to arrive won in silence.
--    A line may now carry seen_counted_qty_base (the count the phone showed; null = "not counted"). The line's count
--    is neither that value nor the new one -> 'value_changed', nothing saved.
-- Both quantities are only compared, never stored: the server stays the only authority on the stock.

-- Restated from 1320_pin_reduction.sql:899 (the latest definition); only p_seen and its check are new. The seen quantity
-- is not part of the event's hash: a repeat of an accepted count answers the first result, whatever was seen.
CREATE FUNCTION app.site_stock_count_once(p_event uuid, p_project uuid, p_item uuid, p_batch uuid, p_counted numeric, p_seen numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_store uuid;
    v_level numeric;
    v_diff numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_item, p_batch, p_counted::numeric(14,3))::text);
    v := app._event_begin(p_event, 'site_stock_count', h);
    IF v IS NOT NULL THEN
      -- A count that moved nothing is stored with the store's id (result_id is NOT NULL): NULL again.
      RETURN CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = v) THEN v END;
    END IF;
    v_store := app._site_store(p_project);
    IF p_counted IS NULL OR p_counted < 0 OR p_counted >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._check_item_batch(c, p_item, p_batch);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_item_costs(c, p_item);
    v_level := app._lock_level(c, p_item, v_store, p_batch);
    v_diff := (p_counted::numeric(14,3) - v_level)::numeric(14,3);
    -- 1618: the stock moved since the person counted. A count equal to the level changes nothing: accepted.
    IF p_seen IS NOT NULL AND v_diff <> 0 AND p_seen::numeric(14,3) <> v_level THEN
      RAISE EXCEPTION 'stale';
    END IF;
    IF v_diff <> 0 THEN
      -- 1320 (PIN reduction): the adjustment's value at cost above 5 000 DH asks the PIN (item costs locked above).
      PERFORM app.pin_gate_amount('stock_adjust', app._pin_stock_value(p_item, v_diff));
      v := app.post_stock_movement(p_item, v_store, p_batch, 'adjustment', v_diff, NULL, 'site_count', NULL, p_project);
    END IF;
    PERFORM app._event_end(p_event, 'site_stock_count', h, coalesce(v, v_store));
    RETURN v;
  END
  $$;

ALTER FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric, numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric, numeric) TO app_user;

-- The five-argument call (the version still running during a deploy) is the same count without a seen quantity.
CREATE OR REPLACE FUNCTION app.site_stock_count_once(p_event uuid, p_project uuid, p_item uuid, p_batch uuid, p_counted numeric) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app.site_stock_count_once(p_event, p_project, p_item, p_batch, p_counted, NULL::numeric) $$;

CREATE FUNCTION app.stock_count_save_lines_seen(p_count_id uuid, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    s public.stock_counts;
    v_loc uuid;
    v_seen numeric;
    v_new numeric;
    v_now numeric;
    e jsonb;
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) > 5000 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE x.value ? 'seen_counted_qty_base') THEN
      -- The lock order of stock_count_save_lines (company, place, sheet), held until its own work is done.
      PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
      SELECT x.location_id INTO v_loc FROM public.stock_counts x WHERE x.company_id = c AND x.id = p_count_id;
      IF v_loc IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtext('stock_count_location'), hashtext(c::text || ':' || v_loc::text));
      END IF;
      s := app._stock_count_lock(p_count_id);
      IF s.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      FOR e IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
        CONTINUE WHEN NOT e ? 'seen_counted_qty_base';
        -- Only a line of the sheet has a count that was seen, and only a new count can wipe it.
        IF app._j_uuid(e, 'line_id') IS NULL OR NOT e ? 'counted_qty_base' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT x.counted_qty_base INTO v_now FROM public.stock_count_lines x
         WHERE x.count_id = p_count_id AND x.id = app._j_uuid(e, 'line_id');
        CONTINUE WHEN NOT FOUND; -- the save below answers it
        v_seen := app._j_num(e, 'seen_counted_qty_base');
        v_new := app._j_num(e, 'counted_qty_base');
        IF v_now IS DISTINCT FROM v_seen::numeric(14,3) AND v_now IS DISTINCT FROM v_new::numeric(14,3) THEN
          RAISE EXCEPTION 'value_changed';
        END IF;
      END LOOP;
    END IF;
    PERFORM app.stock_count_save_lines(p_count_id, (SELECT coalesce(jsonb_agg(x.value - 'seen_counted_qty_base' ORDER BY x.ord), '[]'::jsonb)
                                                      FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS x(value, ord)));
  END
  $$;

ALTER FUNCTION app.stock_count_save_lines_seen(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.stock_count_save_lines_seen(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.stock_count_save_lines_seen(uuid, jsonb) TO app_user;
