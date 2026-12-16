-- Only the phone is mutable. Check the identity and old value shown at
-- preview time under the same row lock used for the ordinary partner edit.
CREATE OR REPLACE FUNCTION app.contact_phone_once(
  p_event uuid, p_kind text, p_partner uuid, p_name text, p_previous text, p_phone text
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  h text;
  v uuid;
  old_phone text;
  old_name text;
BEGIN
  PERFORM app.require_permission('partners.view');
  PERFORM app.require_permission('partners.edit');
  IF p_kind IS NULL OR p_kind NOT IN ('customer','supplier') OR p_partner IS NULL
     OR p_phone IS NULL OR p_phone !~ '^(0|([+]|00)212)[567][0-9]{8}$' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  h := md5(jsonb_build_array(app.current_user_id(), p_kind, p_partner, p_name, p_previous, p_phone)::text);
  v := app._event_begin(p_event, 'contact_phone', h);
  IF v IS NOT NULL THEN RETURN v; END IF;

  IF p_kind = 'customer' THEN
    SELECT name, phone INTO old_name, old_phone FROM public.customers
      WHERE company_id = c AND id = p_partner AND active FOR UPDATE;
  ELSE
    SELECT name, phone INTO old_name, old_phone FROM public.suppliers
      WHERE company_id = c AND id = p_partner AND active FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF old_name IS DISTINCT FROM p_name OR old_phone IS DISTINCT FROM p_previous OR old_phone = p_phone THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;

  IF p_kind = 'customer' THEN
    PERFORM app.update_customer(p_partner, jsonb_build_object('phone', p_phone));
  ELSE
    PERFORM app.update_supplier(p_partner, jsonb_build_object('phone', p_phone));
  END IF;
  RETURN app._event_end(p_event, 'contact_phone', h, p_partner);
END
$$;
ALTER FUNCTION app.contact_phone_once(uuid,text,uuid,text,text,text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.contact_phone_once(uuid,text,uuid,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contact_phone_once(uuid,text,uuid,text,text,text) TO app_user;
