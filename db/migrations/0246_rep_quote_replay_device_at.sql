-- 0246: exclude informational device_at from rep quote idempotency payload hashes (T21-001).
-- Mobile retries of rep.quote_create / rep.quote_update / rep.quote_submit reuse the same
-- clientEventId while calling deviceNow() fresh on each attempt. Because device_at is client
-- clock metadata (0166), hashing it caused valid retries after a dropped response to fail
-- with 400 invalid_event.

CREATE OR REPLACE FUNCTION app.rep_create_quote_once(p_event uuid, p_customer uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_customer, p_lines)::text);
    v := app._event_begin(p_event, 'rep_quote_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_create_quote(p_customer, p_lines, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_create', h, v);
  END
  $$;

CREATE OR REPLACE FUNCTION app.rep_update_quote_once(p_event uuid, p_quote uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_quote, p_lines)::text);
    v := app._event_begin(p_event, 'rep_quote_update', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_update_quote(p_quote, p_lines, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_update', h, v);
  END
  $$;

CREATE OR REPLACE FUNCTION app.rep_submit_quote_once(p_event uuid, p_quote uuid, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_quote)::text);
    v := app._event_begin(p_event, 'rep_quote_submit', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_submit_quote(p_quote, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_submit', h, v);
  END
  $$;

ALTER FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) TO app_user;
