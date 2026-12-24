-- 1617 Known bugs of the health check of 2026-12-24 (REVIEW STOP: money, part 1; permanent deletion, part 3).
--
-- 1. app.bank_confirm_once (#99): a deposit slip of 51 to 500 cheques can be matched to its bank line. save_bank_deposit
--    allows 500 papers, the confirmation stopped at 50. A request still names 1 to 50 targets; all other checks unchanged.
-- 2. app.add_material_usage (#155): refuses an archived employee (not_found, as the pickers never offer one) and a damaged
--    or site store (invalid_movement, the rule of create_production_run_once, 0680). A replay of a line already recorded
--    still answers that line, whatever happened to the employee since.
-- 3. app.drive_delete_permanently and app.drive_lock_document (#117): a locked document is never deleted for good, and a
--    document in the bin cannot be locked (both invalid_transition, as the other writes on a locked or binned document).
--
-- Restated from: bank_confirm_once 1180, add_material_usage 0681, drive_delete_permanently 0242, drive_lock_document 0064.
-- Same signatures: owners and grants stay as they are.

CREATE OR REPLACE FUNCTION app.bank_confirm_once(p_event uuid,p_line uuid,p_items jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := encode(sha256(convert_to(jsonb_build_array(p_line,p_items)::text,'UTF8')),'hex');
  result uuid;
  l public.bank_statement_lines;
  s public.bank_statements;
  remaining numeric;
  item jsonb;
  amount bigint;
  target uuid;
  d public.bank_deposits;
  member record;
  n integer := 0;
  slip_total numeric;
  offered text[];
  manual boolean;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  result := app._event_begin(p_event,'bank_confirm',h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
  -- Serializes competing lines using the same target, including a payment
  -- reached through a slip. External payment operations use _payment_for.
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO l FROM public.bank_statement_lines x WHERE x.company_id=c AND x.id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO s FROM public.bank_statements x WHERE x.company_id=c AND x.id=l.statement_id FOR UPDATE;
  IF s.status<>'balanced' OR l.accountant_review THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  remaining := app._bank_line_remaining(c, l.id);
  -- Snapshot once, before a split or slip changes the remaining balances.
  SELECT ARRAY(SELECT x.target_kind || ':' || x.target_id FROM app.bank_line_choices(p_line) x) INTO offered;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR coalesce(item->>'amount','') !~ '^[1-9][0-9]{0,18}$'
       OR (item->>'id') IS NULL OR (item->>'action') IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
    target := (item->>'id')::uuid; amount := (item->>'amount')::bigint;
    IF amount>remaining THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    remaining := remaining-amount;
    manual := NOT ((item->>'kind') || ':' || target = ANY(offered));
    IF item->>'kind'='deposit' THEN
      SELECT * INTO d FROM public.bank_deposits x WHERE x.company_id=c AND x.id=target AND x.status='done';
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      IF d.bank_account_id IS NOT NULL AND d.bank_account_id IS DISTINCT FROM s.account_id THEN RAISE EXCEPTION 'invalid_input'; END IF;
      IF item->>'action'<>'clear' OR amount<>d.total_centimes THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      slip_total:=0;
      FOR member IN SELECT dl.payment_id,dl.amount_centimes FROM public.bank_deposit_lines dl
        WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND NOT dl.released ORDER BY dl.payment_id LOOP
        n:=n+1;
        -- 1617: a slip holds up to 500 papers (save_bank_deposit), so a confirmation takes as many.
        IF n>500 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        slip_total:=slip_total+member.amount_centimes;
        PERFORM app._bank_apply_item(l,'payment',member.payment_id,member.amount_centimes,'clear',d.id,manual);
      END LOOP;
      IF slip_total<>amount THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    ELSE
      n:=n+1;
      IF n>500 THEN RAISE EXCEPTION 'invalid_input'; END IF;
      PERFORM app._bank_apply_item(l,item->>'kind',target,amount,item->>'action',NULL,manual);
    END IF;
  END LOOP;
  IF remaining=0 AND NOT EXISTS (SELECT FROM public.bank_statement_lines x WHERE x.company_id=c AND x.statement_id=s.id
    AND app._bank_line_remaining(c, x.id)<>0) THEN
    UPDATE public.bank_statements SET status='reconciled' WHERE company_id=c AND id=s.id;
  END IF;
  RETURN app._event_end(p_event,'bank_confirm',h,l.id);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
END $$;

CREATE OR REPLACE FUNCTION app.add_material_usage(
  p_client_event_id uuid,
  p_run_id uuid,
  p_item_id uuid,
  p_unit_id uuid,
  p_qty numeric,
  p_direction app.usage_direction,
  p_employee_id uuid,
  p_location_id uuid DEFAULT NULL,
  p_batch_id uuid DEFAULT NULL
) RETURNS TABLE (usage_id uuid, usage_status app.usage_status)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_id uuid;
    v_status app.run_status;
    v_run_location uuid;
    v_location uuid;
    v_tracks boolean;
    v_qty numeric(14,3);
    v_result app.usage_status;
    x public.material_usages%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('production.confirm');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL OR p_direction IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- One caller per event id at a time (a retried request waits for the first one).
    PERFORM pg_advisory_xact_lock(hashtextextended(v_company::text || ':' || p_client_event_id::text, 681));

    -- Replay: the same event id and content -> the same line, as it stands now; other content -> invalid_event.
    SELECT * INTO x FROM public.material_usages u
     WHERE u.company_id = v_company AND u.client_event_id = p_client_event_id;
    IF x.id IS NOT NULL THEN
      RETURN QUERY SELECT y.usage_id, y.usage_status FROM app._usage_add_replay(x, p_run_id, p_item_id, p_unit_id, p_qty, p_direction, p_employee_id, p_location_id, p_batch_id) y;
      RETURN;
    END IF;

    SELECT r.status, r.location_id INTO v_status, v_run_location FROM public.production_runs r
     WHERE r.company_id = v_company AND r.id = p_run_id FOR SHARE;
    SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id;
    IF v_status IS NULL OR v_tracks IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = v_company AND e.id = p_employee_id AND e.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'open' THEN
      RAISE EXCEPTION 'run_closed';
    END IF;
    IF p_batch_id IS NOT NULL THEN
      IF NOT v_tracks THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.batches bt
                      WHERE bt.company_id = v_company AND bt.id = p_batch_id AND bt.item_id = p_item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    v_location := coalesce(p_location_id, v_run_location);
    IF v_location IS NULL THEN
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.is_default;
    ELSE
      SELECT l.id INTO v_location FROM public.locations l WHERE l.company_id = v_company AND l.id = v_location;
    END IF;
    IF v_location IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1617: the stores a run may have (0680): never the damaged store, never a site store.
    IF EXISTS (SELECT 1 FROM public.locations l
                WHERE l.company_id = v_company AND l.id = v_location AND l.kind IN ('damaged', 'site')) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    BEGIN
      v_qty := app.to_base_qty(p_item_id, p_unit_id, p_qty);
    EXCEPTION WHEN numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_quantity';
    END;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;

    INSERT INTO public.material_usages (
      company_id, client_event_id, run_id, item_id, location_id, batch_id, direction, proposed_qty_base, sent_qty, sent_unit_id,
      source, employee_id, device_id, status, created_by
    ) VALUES (
      v_company, p_client_event_id, p_run_id, p_item_id, v_location, p_batch_id, p_direction, v_qty, p_qty, p_unit_id,
      'tap_count', p_employee_id, app.current_device_id(), 'proposed', app.current_user_id()
    )
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      -- The id was taken meanwhile (outside this lock: a shop line): compared like a replay.
      SELECT * INTO x FROM public.material_usages u
       WHERE u.company_id = v_company AND u.client_event_id = p_client_event_id;
      RETURN QUERY SELECT y.usage_id, y.usage_status FROM app._usage_add_replay(x, p_run_id, p_item_id, p_unit_id, p_qty, p_direction, p_employee_id, p_location_id, p_batch_id) y;
      RETURN;
    END IF;

    v_result := app.confirm_material_usage_lot(v_id, NULL, NULL, true);
    RETURN QUERY SELECT v_id, v_result;
  END
  $$;

CREATE OR REPLACE FUNCTION app.drive_delete_permanently(p_document uuid, p_confirm boolean, p_event uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
    v_files uuid[];
    v_bytes bigint;
    h text;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    IF p_confirm IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array('drive_delete', p_document)::text);
    IF p_event IS NOT NULL AND app._event_begin(p_event, 'drive_delete', h) IS NOT NULL THEN
      RETURN;
    END IF;
    d := app._drive_doc_for_manage(p_document);
    IF (d.linked_type IS NULL AND d.linked_id IS NULL AND d.trashed_at IS NULL)
       OR NOT app.drive_doc_deletable(d.company_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    -- 1617: a lock protects from the permanent delete as it does from the bin (0064 drive_trash_document).
    IF d.locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    SELECT coalesce(array_agg(DISTINCT v.file_id), '{}') INTO v_files
      FROM public.drive_document_versions v
     WHERE v.company_id = d.company_id AND v.document_id = d.id;
    -- One file can back several versions (restore): count its bytes once.
    SELECT coalesce(sum(f.bytes), 0) INTO v_bytes FROM public.files f WHERE f.company_id = d.company_id AND f.id = ANY (v_files);
    PERFORM set_config('app.drive_delete_doc', d.id::text, true);
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, detail)
    VALUES (d.company_id, app.current_user_id(), 'purge', d.id, d.folder_id,
            jsonb_build_object('by', 'permanent_delete', 'files', cardinality(v_files), 'linked_type', d.linked_type));
    DELETE FROM public.drive_document_tags x WHERE x.company_id = d.company_id AND x.document_id = d.id;
    DELETE FROM public.drive_document_versions x WHERE x.company_id = d.company_id AND x.document_id = d.id;
    DELETE FROM public.files x
     WHERE x.company_id = d.company_id AND x.id = ANY (v_files)
       AND NOT EXISTS (SELECT 1 FROM public.drive_document_versions v WHERE v.company_id = x.company_id AND v.file_id = x.id);
    UPDATE public.company_storage s SET bytes_used = greatest(0, s.bytes_used - v_bytes) WHERE s.company_id = d.company_id;
    INSERT INTO public.drive_purge_queue (company_id, file_id, reason)
    SELECT d.company_id, u, 'deleted' FROM unnest(v_files) AS u
    ON CONFLICT DO NOTHING;
    BEGIN
      DELETE FROM public.drive_documents x WHERE x.company_id = d.company_id AND x.id = d.id;
    EXCEPTION WHEN foreign_key_violation THEN
      UPDATE public.drive_documents x
         SET purged_at = now(), trashed_at = coalesce(x.trashed_at, now()), trashed_by = coalesce(x.trashed_by, app.current_user_id()),
             updated_at = now()
       WHERE x.company_id = d.company_id AND x.id = d.id;
    END;
    PERFORM set_config('app.drive_delete_doc', '', true);
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'drive_delete', h, d.id);
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app.drive_lock_document(p_document uuid, p_locked boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_manage(p_document);
    IF p_locked IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF d.locked = p_locked THEN
      RETURN;
    END IF;
    -- 1617: nothing in the bin is locked (unlocking an old one stays possible).
    IF p_locked AND d.trashed_at IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.drive_documents SET locked = p_locked, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log(CASE WHEN p_locked THEN 'lock' ELSE 'unlock' END, d.id, d.folder_id, NULL, NULL);
  END
  $$;
