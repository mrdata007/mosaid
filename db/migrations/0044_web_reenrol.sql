-- 0044: review fix on browser login (Plan 4b W4, Sonnet L5). When a browser that already holds a
-- device cookie redeems a new link, the API calls auth.revoke_web_device(old_secret_hash) in the same
-- transaction as the redeem: the old device row is revoked (with its sessions), so a re-enrolled
-- browser never leaves a live device behind that the admin cannot see is unused.
-- Only a personal, unrevoked device with that exact secret hash; anything else: false, no change.
-- Recorded as device_revoked, by the person himself. SECURITY DEFINER, app_auth only.

CREATE FUNCTION auth.revoke_web_device(p_secret_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    d record;
  BEGIN
    SELECT * INTO d FROM auth._personal_device(p_secret_hash);
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    UPDATE public.enrolled_devices SET revoked_at = now() WHERE id = d.device_id AND revoked_at IS NULL;
    UPDATE auth.sessions SET revoked_at = now() WHERE device_id = d.device_id AND revoked_at IS NULL;
    PERFORM auth._event(d.company_id, d.user_id, d.device_id, 'device_revoked', d.user_id);
    RETURN true;
  END
  $$;

ALTER FUNCTION auth.revoke_web_device(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.revoke_web_device(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.revoke_web_device(text) TO app_auth;
