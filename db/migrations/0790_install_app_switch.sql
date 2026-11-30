-- 0790: company switch for the installable web app (PWA).
--
-- 1. companies.install_app boolean NOT NULL DEFAULT false.
-- 2. app.set_company_install_app(boolean): owner only (modelled on app.set_company_voice in 0501).
-- 3. app.install_app_status(): any member (shop device included); returns ("on", is_owner).
-- 4. auth.device_install_app(secret_hash): for GET /v1/web/session?app=1 (app_auth only).

ALTER TABLE public.companies ADD COLUMN install_app boolean NOT NULL DEFAULT false;

-- Owner only. NULL -> invalid_input. Same value again -> ok (no row updated).
CREATE FUNCTION app.set_company_install_app(p_on boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies SET install_app = p_on
     WHERE id = v_company AND install_app IS DISTINCT FROM p_on;
  END
  $$;

-- Any member (shop device included). Raises not_member outside an active company context.
CREATE FUNCTION app.install_app_status()
  RETURNS TABLE ("on" boolean, is_owner boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT c.install_app, app.is_owner()
        FROM public.companies c
       WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

-- Active unrevoked device (personal or shared) -> whether its company has install_app on.
CREATE FUNCTION auth.device_install_app(p_secret_hash text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT c.install_app
         FROM (SELECT d.company_id FROM auth._personal_device(p_secret_hash) d
               UNION ALL
               SELECT d.company_id FROM auth._shared_device(p_secret_hash) d) dev
         JOIN public.companies c ON c.id = dev.company_id
        LIMIT 1),
      false
    )
  $$;

ALTER FUNCTION app.set_company_install_app(boolean) OWNER TO app_owner;
ALTER FUNCTION app.install_app_status() OWNER TO app_owner;
ALTER FUNCTION auth.device_install_app(text) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app.set_company_install_app(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.install_app_status() FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.device_install_app(text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_company_install_app(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.install_app_status() TO app_user;
GRANT EXECUTE ON FUNCTION auth.device_install_app(text) TO app_auth;
