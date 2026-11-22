-- 0400: replay-safe cash register creation (T03-001).
-- Wraps app.create_cash_register (0032) with client_events idempotency (kind 'cash_register_create').
-- Requires cash.manage; name must be non-empty and <= 120 chars after trim (else invalid_event).
-- Same client_event_id + same trimmed (name, photo_path) -> returns the first register id;
-- same client_event_id + different payload -> invalid_event.

CREATE FUNCTION app.create_cash_register_once(p_event uuid, p_name text, p_photo_path text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_name text;
    v_photo text;
    h text;
    v uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_name := btrim(p_name);
    v_photo := nullif(btrim(p_photo_path), '');
    IF v_name IS NULL OR char_length(v_name) NOT BETWEEN 1 AND 120 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := encode(sha256(convert_to(jsonb_build_array(v_name, v_photo)::text, 'UTF8')), 'hex');
    v := app._event_begin(p_event, 'cash_register_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.create_cash_register(v_name, v_photo);
    RETURN app._event_end(p_event, 'cash_register_create', h, v);
  END
  $$;

ALTER FUNCTION app.create_cash_register_once(uuid, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.create_cash_register_once(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_cash_register_once(uuid, text, text) TO app_user;
