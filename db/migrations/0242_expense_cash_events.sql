-- 0242: replay-safe writes for expenses and cash (ledger plan Task 16, REVIEW STOP: money). The
-- existing functions (confirm_expense 0034, cancel_expense 0035, create_cash_register /
-- post_cash_movement / count_cash / set_bank_balance 0032) take no client event id, so the API had
-- no op for them. These wrappers add one WITHOUT changing a rule (0047 / 0052 / 0054 / 0074
-- pattern): same permission first, then app._event_begin (per-event lock; the same event with the
-- same content -> the first result; another kind or other content -> invalid_event), then the
-- original function, then app._event_end. The original functions are not touched.
--
--   app.confirm_expense_once(event, expense, fields)            kind 'expense_confirm'       expenses.confirm  result = the expense id
--   app.cancel_expense_once(event, expense, reason)             kind 'expense_cancel'        expenses.confirm  result = the expense id
--   app.create_cash_register_once(event, name, photo)           kind 'cash_register_create'  cash.manage       result = the register id
--   app.post_cash_movement_once(event, register, kind, amount,
--                               date, note)                     kind 'cash_move'             cash.manage       result = the cash movement id
--   app.count_cash_once(event, register, counted)               kind 'cash_count'            cash.manage       result = the count_adjustment movement id,
--                                                               or the REGISTER id when counted = balance (no row is written)
--   app.set_bank_balance_once(event, as_of, amount)             kind 'bank_balance_set'      cash.manage       result = the bank balance entry id
--
-- Rejecting a proposed expense (reject_expense, 0034) needs no wrapper: a second call answers
-- already_decided (like reject_supplier_invoice). client_events has no kind CHECK list since 0064;
-- the kinds above go in db/README.md, "client_events kinds".

CREATE FUNCTION app.confirm_expense_once(p_event uuid, p_expense_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    h := md5(jsonb_build_array(p_expense_id, coalesce(p_fields, '{}'::jsonb))::text);
    v := app._event_begin(p_event, 'expense_confirm', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.confirm_expense(p_expense_id, coalesce(p_fields, '{}'::jsonb));
    RETURN app._event_end(p_event, 'expense_confirm', h, p_expense_id);
  END
  $$;

CREATE FUNCTION app.cancel_expense_once(p_event uuid, p_expense_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    h := md5(jsonb_build_array(p_expense_id, p_reason)::text);
    v := app._event_begin(p_event, 'expense_cancel', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.cancel_expense(p_expense_id, p_reason);
    RETURN app._event_end(p_event, 'expense_cancel', h, p_expense_id);
  END
  $$;

CREATE FUNCTION app.create_cash_register_once(p_event uuid, p_name text, p_photo_path text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_name, p_photo_path)::text);
    v := app._event_begin(p_event, 'cash_register_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_cash_register(p_name, p_photo_path);
    RETURN app._event_end(p_event, 'cash_register_create', h, v);
  END
  $$;

CREATE FUNCTION app.post_cash_movement_once(p_event uuid, p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date,
                                            p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_register_id, p_kind, p_amount_centimes, p_occurred_on, p_note)::text);
    v := app._event_begin(p_event, 'cash_move', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.post_cash_movement(p_register_id, p_kind, p_amount_centimes, p_occurred_on, p_note);
    RETURN app._event_end(p_event, 'cash_move', h, v);
  END
  $$;

-- A count with a difference stores the id of the count_adjustment row it wrote; a count without
-- difference writes no row and stores the register id. count_cash holds the register lock, so the
-- latest adjustment read here is the one just written.
CREATE FUNCTION app.count_cash_once(p_event uuid, p_register_id uuid, p_counted_centimes bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d bigint;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_register_id, p_counted_centimes)::text);
    v := app._event_begin(p_event, 'cash_count', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    d := app.count_cash(p_register_id, p_counted_centimes);
    IF d <> 0 THEN
      SELECT m.id INTO v FROM public.cash_movements m
       WHERE m.company_id = app.current_company_id() AND m.register_id = p_register_id AND m.kind = 'count_adjustment'
       ORDER BY m.seq DESC LIMIT 1;
    ELSE
      v := p_register_id;
    END IF;
    RETURN app._event_end(p_event, 'cash_count', h, v);
  END
  $$;

CREATE FUNCTION app.set_bank_balance_once(p_event uuid, p_as_of date, p_amount_centimes bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_as_of, p_amount_centimes)::text);
    v := app._event_begin(p_event, 'bank_balance_set', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.set_bank_balance(p_as_of, p_amount_centimes);
    RETURN app._event_end(p_event, 'bank_balance_set', h, v);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.confirm_expense_once(uuid,uuid,jsonb)',
    'app.cancel_expense_once(uuid,uuid,text)',
    'app.create_cash_register_once(uuid,text,text)',
    'app.post_cash_movement_once(uuid,uuid,text,bigint,date,text)',
    'app.count_cash_once(uuid,uuid,bigint)',
    'app.set_bank_balance_once(uuid,date,bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
