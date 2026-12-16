-- Keyed creates are replayable and reject a matching customer even if two
-- approvals with different event ids pass their initial checks together.
-- Legacy callers keep the existing namesake and Checker rules.
CREATE OR REPLACE FUNCTION app.create_customer_once(p_event uuid, p_name text, p_photo_path text, p_legal jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  h text;
  v uuid;
BEGIN
  PERFORM app.require_permission('partners.edit');
  IF p_event IS NOT NULL THEN
    PERFORM app.require_permission('partners.view');
    h := md5(jsonb_build_array(app.current_user_id(), p_name, p_photo_path, p_legal)::text);
    v := app._event_begin(p_event, 'customer_create', h);
    IF v IS NOT NULL THEN RETURN v; END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(app.current_company_id()::text, 1540));
  IF p_event IS NULL THEN
    RETURN app.create_customer(p_name, p_photo_path, p_legal);
  END IF;
  IF EXISTS (SELECT 1 FROM public.customers c
             WHERE c.company_id = app.current_company_id()
               AND strpos(app.search_fold(normalize(c.name, NFC)), app.search_fold(normalize(btrim(p_name), NFC))) > 0) THEN
    RAISE EXCEPTION 'duplicate_partner';
  END IF;
  v := app.create_customer(p_name, p_photo_path, p_legal);
  RETURN app._event_end(p_event, 'customer_create', h, v);
END
$$;

ALTER FUNCTION app.create_customer_once(uuid,text,text,jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.create_customer_once(uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_customer_once(uuid,text,text,jsonb) TO app_user;
