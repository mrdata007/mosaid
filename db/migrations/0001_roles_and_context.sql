-- 0001: runtime roles, the `app` schema, and session-context readers.
-- app_owner owns every object and is never used at runtime.
-- app_user is what the server switches to per transaction (SET LOCAL ROLE app_user).
-- Roles are cluster-wide, so creation is guarded for re-use on a shared Postgres server.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') THEN
    CREATE ROLE app_owner NOLOGIN NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA app AUTHORIZATION app_owner;

GRANT USAGE ON SCHEMA app TO app_user;
GRANT USAGE ON SCHEMA public TO app_user;

-- Who is asking. Empty or missing setting -> NULL.
CREATE FUNCTION app.current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

CREATE FUNCTION app.current_device_id() RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT nullif(current_setting('app.device_id', true), '')::uuid $$;

ALTER FUNCTION app.current_user_id() OWNER TO app_owner;
ALTER FUNCTION app.current_device_id() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.current_user_id() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.current_device_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.current_user_id() TO app_user;
GRANT EXECUTE ON FUNCTION app.current_device_id() TO app_user;
