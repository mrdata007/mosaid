-- 0043: browser login (Plan 4b, W-D3, task W4). Two read / redeem helpers for the cookie routes of
-- the API (POST /v1/web/*, GET /v1/web/session). Same schema, owner and grants as 0038: SECURITY
-- DEFINER, owned by app_owner, EXECUTE for app_auth only. No table changes.
--
-- 1. auth.web_state(device_secret_hash, session_token_hash) -> (state, display_name). What
--    GET /v1/web/session tells the holder of the two cookies about HIMSELF. No row = 'no_device'
--    (unknown secret, revoked browser, inactive person or membership, shop device). Then:
--      needs_pin  -> the browser may choose the PIN now (open, unexpired right of 0041);
--      signed_in  -> the session token is live (auth.session_context) AND belongs to this browser;
--      signed_out -> otherwise (no session, expired, revoked, locked person, another device's token).
--    It counts no attempt and changes nothing (STABLE): begin_login cannot be used for a read.
--    Locked is not told apart from signed_out (the login answers the same invalid_login).
-- 2. auth.redeem_web_enrolment(code_hash, secret_hash): a browser redeems a PERSONAL code only.
--    A shop-phone code answers nothing and stays unused (the admin's shop phone still works with
--    it). Otherwise exactly auth.redeem_enrolment (0041): single use, 10 minutes, 24 h PIN right.

CREATE FUNCTION auth.web_state(p_secret_hash text, p_token_hash text)
  RETURNS TABLE (state text, display_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT CASE
             WHEN ds.may_set_pin AND ds.may_set_pin_until > now() THEN 'needs_pin'
             WHEN EXISTS (SELECT 1 FROM auth.session_context(p_token_hash) s WHERE s.device_id = d.device_id) THEN 'signed_in'
             ELSE 'signed_out'
           END,
           u.display_name
      FROM auth._personal_device(p_secret_hash) d
      JOIN auth.device_secrets ds ON ds.device_id = d.device_id
      JOIN public.users u ON u.id = d.user_id
  $$;

CREATE FUNCTION auth.redeem_web_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    -- is_shop never changes on an enrolment row, so checking first is race-free.
    IF EXISTS (SELECT 1 FROM auth.enrolments en WHERE en.code_hash = p_code_hash AND en.is_shop) THEN
      RETURN;
    END IF;
    RETURN QUERY SELECT r.device_id, r.needs_pin FROM auth.redeem_enrolment(p_code_hash, p_secret_hash) r;
  END
  $$;

ALTER FUNCTION auth.web_state(text, text) OWNER TO app_owner;
ALTER FUNCTION auth.redeem_web_enrolment(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.web_state(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.web_state(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) TO app_auth;
