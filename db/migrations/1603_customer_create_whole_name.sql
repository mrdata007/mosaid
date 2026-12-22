-- 1603: Mosaid IA can create a customer whose name is only a part of another one: "Omar" beside "Omar Tazi"
-- (midscene test, 2026-12-22).
--
-- Why. The keyed create (1540) answered duplicate_partner as soon as an existing name CONTAINED the new one, so a first name or a
-- short name already inside a longer one could never be created. Suppliers (1549) compare the whole name.
--
-- Now: the whole name, exactly as for suppliers. Case, accents, outer spaces and the Unicode form are ignored; an archived customer
-- still counts.
--
-- Restated from its latest definition, 1540_customer_create_once.sql (the only one). Only the name test changed. Kept as they were:
--   * the replay: the same event id answers the same customer, never a second one;
--   * the company lock: two approvals of the same name at the same moment, the second is refused;
--   * the callers without an event id (web form, imports), who may create a namesake;
--   * the ICE check inside app.create_customer, the rights, the owner and the grants.
--
-- No row is written or changed. Rollback: a new migration that restates 1540.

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
               AND app.search_fold(normalize(btrim(c.name), NFC)) = app.search_fold(normalize(btrim(p_name), NFC))) THEN
    RAISE EXCEPTION 'duplicate_partner';
  END IF;
  v := app.create_customer(p_name, p_photo_path, p_legal);
  RETURN app._event_end(p_event, 'customer_create', h, v);
END
$$;

ALTER FUNCTION app.create_customer_once(uuid,text,text,jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.create_customer_once(uuid,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_customer_once(uuid,text,text,jsonb) TO app_user;
