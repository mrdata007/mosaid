-- 0792: self-declared "installed app" stamp on enrolled devices (display only, never a security decision).
--
-- 1. public.enrolled_devices.app_seen_at timestamptz.
-- 2. auth.mark_installed_app(secret_hash): stamps app_seen_at = now() for an active unrevoked device
--    (personal via auth._personal_device_any from 0193, or shared via auth._shared_device from 0155).
-- 3. app.list_devices() restated from 0112_connector_rules.sql, adding app_seen_at.

ALTER TABLE public.enrolled_devices ADD COLUMN app_seen_at timestamptz;

CREATE FUNCTION auth.mark_installed_app(p_secret_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_device_id uuid;
  BEGIN
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RETURN false;
    END IF;
    SELECT p.device_id INTO v_device_id FROM auth._personal_device_any(p_secret_hash) p;
    IF NOT FOUND THEN
      SELECT s.device_id INTO v_device_id FROM auth._shared_device(p_secret_hash) s;
      IF NOT FOUND THEN
        RETURN false;
      END IF;
    END IF;
    UPDATE public.enrolled_devices SET app_seen_at = now()
     WHERE id = v_device_id AND revoked_at IS NULL;
    RETURN FOUND;
  END
  $$;

-- 0112's list_devices body, plus app_seen_at.
DROP FUNCTION app.list_devices();
CREATE FUNCTION app.list_devices()
  RETURNS TABLE (id uuid, label text, user_id uuid, display_name text, is_shop boolean, kind text,
                 enrolled_at timestamptz, revoked_at timestamptz, last_session_at timestamptz,
                 app_seen_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT d.id, d.label, d.user_id, u.display_name, coalesce(ds.is_shop, u.is_shop_account) AND d.kind <> 'connector', d.kind,
             d.enrolled_at, d.revoked_at,
             CASE WHEN d.kind = 'connector' THEN (SELECT cn.last_used_at FROM auth.connectors cn WHERE cn.device_id = d.id)
                  ELSE (SELECT max(s.created_at) FROM auth.sessions s WHERE s.device_id = d.id) END,
             d.app_seen_at
        FROM public.enrolled_devices d
        LEFT JOIN public.users u ON u.id = d.user_id
        LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
       WHERE d.company_id = v_company
       ORDER BY d.enrolled_at DESC, d.id;
  END
  $$;

ALTER FUNCTION auth.mark_installed_app(text) OWNER TO app_owner;
ALTER FUNCTION app.list_devices() OWNER TO app_owner;

REVOKE ALL ON FUNCTION auth.mark_installed_app(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.list_devices() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.mark_installed_app(text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.list_devices() TO app_user;
