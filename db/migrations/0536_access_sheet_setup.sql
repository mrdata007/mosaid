-- A checked access sheet can prepare first sign-in without spending the sheet or making a device.
-- The existing finish_password_login checks the exact hash and expiry again under its credential lock.
CREATE FUNCTION auth.access_sheet_context(p_login text, p_hash text)
  RETURNS TABLE (display_name text, phone_e164 text, company_name text)
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    WITH person AS MATERIALIZED (SELECT * FROM auth._password_person(p_login)),
    matched AS (
      UPDATE auth.credentials c SET pw_failed_count = 1, pw_lock_count = 0
        FROM person p
       WHERE c.user_id = p.user_id AND c.pw_temporary AND c.pw_hash = p_hash
         AND c.pw_expires_at > now() AND c.pw_locked_until IS NULL AND c.pw_failed_count >= 1
       RETURNING c.user_id, c.phone_e164, p.company_id
    )
    SELECT u.display_name, m.phone_e164, co.name
      FROM matched m JOIN public.users u ON u.id = m.user_id
      JOIN public.companies co ON co.id = m.company_id;
  $$;
ALTER FUNCTION auth.access_sheet_context(text,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth.access_sheet_context(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.access_sheet_context(text,text) TO app_auth;
