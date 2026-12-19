-- 1584: WhatsApp self-service link listing and self-revoke.
-- Builds on 1581_capture_whatsapp.sql (tables, RLS, audit trigger, and auth.* webhook functions unchanged).
--
-- Changes:
--   1. app.whatsapp_sender_link_revoke(p_user_id, p_phone_e164):
--      Allows self-revoke when p_user_id = app.current_user_id() (even without inbox.manage)
--      OR manager revoke (owner OR inbox.manage). Refuses revoking another member without manager rights
--      ('forbidden_role'). Strictly scoped to app.current_company_id().
--   2. app.whatsapp_my_links():
--      STABLE SECURITY DEFINER returning only the calling member's own rows for the current company.
--      Never returns verify_code_hash.

CREATE OR REPLACE FUNCTION app.whatsapp_sender_link_revoke(p_user_id uuid, p_phone_e164 text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_actor uuid;
    v_phone text := btrim(p_phone_e164);
    v_exists boolean;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_actor := app.current_user_id();

    IF p_user_id IS NULL OR v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_user_id <> v_actor THEN
      PERFORM app._wa_require_manager();
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.whatsapp_sender_links l
       WHERE l.company_id = v_company
         AND l.user_id = p_user_id
         AND l.phone_e164 = v_phone
    ) INTO v_exists;
    IF NOT v_exists THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    UPDATE public.whatsapp_sender_links
       SET status = 'revoked',
           active = false,
           verify_code_hash = NULL,
           verify_expires_at = NULL
     WHERE company_id = v_company
       AND user_id = p_user_id
       AND phone_e164 = v_phone
       AND status <> 'revoked';
  END
  $$;

CREATE FUNCTION app.whatsapp_my_links() RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_actor uuid;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_actor := app.current_user_id();

    RETURN QUERY
      SELECT jsonb_build_object(
        'userId', l.user_id,
        'phoneE164', l.phone_e164,
        'status', l.status,
        'active', l.active,
        'verifyExpiresAt', l.verify_expires_at,
        'verifiedAt', l.verified_at,
        'createdAt', l.created_at
      )
        FROM public.whatsapp_sender_links l
       WHERE l.company_id = v_company
         AND l.user_id = v_actor
       ORDER BY CASE l.status WHEN 'verified' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                l.created_at DESC,
                l.phone_e164;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.whatsapp_sender_link_revoke(uuid,text)',
    'app.whatsapp_my_links()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_auth', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
