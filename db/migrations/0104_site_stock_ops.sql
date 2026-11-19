-- 0104: site store ops asked by the Chantiers screens (gaps file M-CW-00, items 2 and 3).
-- REVIEW STOP: stock moves. No rule of an existing function changed; no table changed.
--
-- 1. app.cancel_direct_receipt_once(event, receipt, reason)   stock.correct AND purchases.post
--    'site_receipt_cancel'. Verdict C1 ruling 2 in ONE transaction (both steps or none): every
--    'site_direct' use row of the receipt is reversed (the material comes back into the site store,
--    the project's materials go back down), then the receipt is cancelled by app.cancel_receipt
--    (unchanged: its own checks, document_linked when a confirmed supplier invoice is matched, the
--    receipt rows mirrored, status cancelled, audited by the receipts trigger of 0025). Refused:
--      blank reason                                   invalid_event
--      unknown / other company's receipt              not_found
--      a site the caller may not see (row rule)       not_found
--      draft receipt                                  invalid_transition (receipts.cancel drops a draft)
--      cancelled receipt                              already_decided
--      not received into a 'direct' site store        invalid_movement (use receipts.cancel)
--      closed / cancelled project                     project_closed
--      the store moved after the receipt              stock_moved_after: any row on the same item in
--        the same site store after the receipt's own rows other than another receipt, its automatic
--        use and the mirrors of a cancelled receipt (a use, a count, a transfer, a hand reversal of
--        one of the uses, ...). The
--        stock never goes negative (no policy allows it in this database); nothing is guessed.
--    Locks: the receipt row (FOR UPDATE), then the company (share) and the receipt's items' cost rows
--    in item id order (the order every posting takes), THEN the "moved after" check, so a use posted
--    concurrently either waits for the cancel or is seen by the check.
--    Reversal rows of the uses: source 'receipt_line' -> the receipt line (a system source: never
--    reversed by hand), reason = the cancel reason. Replay: same event + same content -> the receipt
--    id; other content -> invalid_event.
-- 2. app.require_stock_location(location) for the locationId filter of stock.on_hand / stock.moves:
--    NULL -> true; a location of another company or unknown -> not_found; a site store of a site the
--    caller may not see (app.can_see_site) -> not_found. Only a filter guard: the unfiltered lists
--    are unchanged (verdict C1 ruling 1: quantities of other sites stay readable, known issue).
--
-- New client_events kind (db/README.md): site_receipt_cancel. New error code: stock_moved_after (409).

-- ---------------------------------------------------------------------------------------------
-- 1. Cancel a receipt received into a direct site store
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._cancel_direct_receipt(p_receipt_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.receipts%ROWTYPE;
    v_project uuid;
    v_location uuid;
    v_rows uuid[];
    v_first bigint;
    x record;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_reason IS NULL OR btrim(p_reason) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO r FROM public.receipts rc WHERE rc.company_id = c AND rc.id = p_receipt_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- The store of the receipt's rows (one location per receipt); a direct site store only.
    SELECT DISTINCT m.location_id INTO v_location
      FROM public.receipt_lines l
      JOIN public.stock_movements m ON m.company_id = l.company_id AND m.id = l.stock_movement_id
     WHERE l.company_id = c AND l.receipt_id = r.id
     LIMIT 1;
    SELECT lo.project_id INTO v_project
      FROM public.locations lo
     WHERE lo.company_id = c AND lo.id = coalesce(v_location, r.location_id) AND lo.kind = 'site';
    IF v_project IS NOT NULL AND NOT app.can_see_site(v_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status = 'cancelled' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.status <> 'posted' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_project IS NULL OR v_location IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.receipt_lines l
           JOIN public.stock_movements u ON u.company_id = l.company_id AND u.source_type = 'site_direct'
                                        AND u.source_id = l.stock_movement_id
          WHERE l.company_id = c AND l.receipt_id = r.id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._require_open_project(v_project);

    -- Locks in the posting order: company (share), then each item's cost row (item id order).
    PERFORM 1 FROM public.companies co WHERE co.id = c FOR SHARE;
    FOR x IN
      SELECT DISTINCT m.item_id
        FROM public.receipt_lines l
        JOIN public.stock_movements m ON m.company_id = l.company_id AND m.id = l.stock_movement_id
       WHERE l.company_id = c AND l.receipt_id = r.id
       ORDER BY m.item_id
    LOOP
      PERFORM app._lock_item_costs(c, x.item_id);
    END LOOP;

    -- The receipt's own rows: its receipt rows and their automatic uses.
    SELECT array_agg(z.id), min(z.seq) INTO v_rows, v_first
      FROM (
        SELECT m.id, m.seq FROM public.receipt_lines l
          JOIN public.stock_movements m ON m.company_id = l.company_id AND m.id = l.stock_movement_id
         WHERE l.company_id = c AND l.receipt_id = r.id
        UNION ALL
        SELECT u.id, u.seq FROM public.receipt_lines l
          JOIN public.stock_movements u ON u.company_id = l.company_id AND u.source_type = 'site_direct'
                                       AND u.source_id = l.stock_movement_id
         WHERE l.company_id = c AND l.receipt_id = r.id
      ) z;
    -- Anything else on those items in that store since the receipt, except another receipt row and
    -- its automatic use, and the mirrors written when another receipt was cancelled (source
    -- 'receipt_line': each pair nets to zero and does not depend on this receipt).
    IF EXISTS (
         SELECT 1 FROM public.stock_movements o
          WHERE o.company_id = c AND o.location_id = v_location AND o.seq > v_first
            AND o.id <> ALL (v_rows)
            AND o.item_id IN (SELECT m.item_id FROM public.receipt_lines l
                                JOIN public.stock_movements m ON m.company_id = l.company_id AND m.id = l.stock_movement_id
                               WHERE l.company_id = c AND l.receipt_id = r.id)
            AND o.movement_type <> 'receipt'
            AND o.source_type <> 'site_direct'
            AND NOT (o.movement_type = 'reversal' AND o.source_type = 'receipt_line')) THEN
      RAISE EXCEPTION 'stock_moved_after';
    END IF;

    FOR x IN
      SELECT u.id AS use_id, l.id AS line_id
        FROM public.receipt_lines l
        JOIN public.stock_movements u ON u.company_id = l.company_id AND u.source_type = 'site_direct'
                                     AND u.source_id = l.stock_movement_id
       WHERE l.company_id = c AND l.receipt_id = r.id
       ORDER BY l.position, u.seq
    LOOP
      PERFORM app._reverse_stock_movement(x.use_id, p_reason, 'receipt_line', x.line_id);
    END LOOP;
    PERFORM app.cancel_receipt(r.id, p_reason);
  END
  $$;

CREATE FUNCTION app.cancel_direct_receipt_once(p_event uuid, p_receipt_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('stock.correct');
    PERFORM app.require_permission('purchases.post');
    h := md5(jsonb_build_array(p_receipt_id, p_reason)::text);
    v := app._event_begin(p_event, 'site_receipt_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._cancel_direct_receipt(p_receipt_id, p_reason);
    RETURN app._event_end(p_event, 'site_receipt_cancel', h, p_receipt_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The locationId filter of stock.on_hand / stock.moves
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.require_stock_location(p_location_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_kind text;
    v_project uuid;
  BEGIN
    IF p_location_id IS NULL THEN
      RETURN true;
    END IF;
    SELECT lo.kind::text, lo.project_id INTO v_kind, v_project
      FROM public.locations lo WHERE c IS NOT NULL AND lo.company_id = c AND lo.id = p_location_id;
    IF NOT FOUND OR (v_kind = 'site' AND NOT app.can_see_site(v_project)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._cancel_direct_receipt(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._cancel_direct_receipt(uuid, text) FROM PUBLIC;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.cancel_direct_receipt_once(uuid,uuid,text)',
    'app.require_stock_location(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
