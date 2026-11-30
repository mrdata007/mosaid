-- 0904 (Issue #157): OAuth 2.1 refresh-token rotation without parallel chains (RFC 9700 §4.14.2).
--
-- Root cause: auth.oauth_refresh (0098) let a rotated refresh token be used again within 30 s; that
-- reuse minted a SECOND new pair and revoked only the direct children of the reused token. After
-- R0 -> R1 -> R2, replaying R0 within 30 s revoked (A1, R1) but left (A2, R2) alive and added (A3, R3):
-- two live chains, and replay detection (auth._kill_connection) never fired for either.
--
-- Fix: auth.oauth_refresh restated from db/migrations/0098_ai_connectors.sql (highest migration
-- defining it; helpers auth._live_connection, auth._kill_connection, auth._log are 0098 and were never
-- redefined). A refresh token is single use:
--   - first use: unchanged (rotation: the token is marked rotated, ONE child pair is stored);
--   - reuse within 30 s (the client lost the answer, or two parallel calls): the API derives the new
--     pair deterministically from the presented refresh token (HMAC with a server key, api/src/oauth/
--     store.ts), so an honest retry presents the SAME two hashes. If they are exactly the stored child
--     pair and that child refresh token was never used itself, the same pair is answered again (no
--     row written, no second chain). Anything else (other hashes = a second distinct use, or the child
--     already rotated = the chain moved on) is a replay: the whole token family dies
--     (auth._kill_connection: device revoked, every token of the connection revoked);
--   - reuse after 30 s: replay, the family dies (as 0098).
-- The row lock (FOR UPDATE on the presented token) serialises parallel calls: the second waits, then
-- sees the token rotated and takes the idempotent path.
-- Owner / grants restated as 0098 (OWNER app_owner, no PUBLIC, app_auth may execute).

CREATE OR REPLACE FUNCTION auth.oauth_refresh(p_refresh_hash text, p_client_id text, p_resource text, p_access_hash text, p_new_refresh_hash text)
  RETURNS TABLE (scopes text[], access_expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    t auth.connector_tokens;
    ca auth.connector_tokens;
    cr auth.connector_tokens;
    l record;
    v_access timestamptz := now() + interval '30 minutes';
  BEGIN
    SELECT * INTO t FROM auth.connector_tokens x WHERE x.token_hash = p_refresh_hash AND x.kind = 'refresh' FOR UPDATE;
    IF NOT FOUND OR t.revoked_at IS NOT NULL THEN
      RETURN;
    END IF;
    IF t.rotated_at IS NOT NULL THEN
      IF t.rotated_at < now() - interval '30 seconds' THEN
        PERFORM auth._kill_connection(t.device_id, 'replay');
        RETURN;
      END IF;
      -- 0904 (#157): within the grace only the exact pair already issued from this token, and only
      -- while its refresh token is unused; never a second pair.
      SELECT * INTO cr FROM auth.connector_tokens x
       WHERE x.parent_id = t.id AND x.kind = 'refresh' AND x.token_hash = p_new_refresh_hash;
      SELECT * INTO ca FROM auth.connector_tokens x
       WHERE x.parent_id = t.id AND x.kind = 'access' AND x.token_hash = p_access_hash;
      IF cr.id IS NULL OR ca.id IS NULL OR cr.rotated_at IS NOT NULL
         OR EXISTS (SELECT 1 FROM auth.connector_tokens x
                     WHERE x.parent_id = t.id AND x.kind = 'refresh' AND x.id <> cr.id) THEN
        PERFORM auth._kill_connection(t.device_id, 'replay');
        RETURN;
      END IF;
      IF cr.revoked_at IS NOT NULL OR ca.revoked_at IS NOT NULL OR ca.expires_at <= now() THEN
        RETURN;
      END IF;
      SELECT * INTO l FROM auth._live_connection(t.device_id);
      IF NOT FOUND OR l.client_id IS DISTINCT FROM p_client_id OR (p_resource IS NOT NULL AND p_resource IS DISTINCT FROM l.resource) THEN
        RETURN;
      END IF;
      scopes := l.scopes;
      access_expires_at := ca.expires_at;
      RETURN NEXT;
      RETURN;
    END IF;
    IF t.expires_at <= now() THEN
      RETURN;
    END IF;
    SELECT * INTO l FROM auth._live_connection(t.device_id);
    IF NOT FOUND OR l.client_id IS DISTINCT FROM p_client_id OR (p_resource IS NOT NULL AND p_resource IS DISTINCT FROM l.resource) THEN
      RETURN;
    END IF;
    IF p_access_hash !~ '^[0-9a-f]{64}$' OR p_new_refresh_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.connector_tokens x SET rotated_at = now() WHERE x.id = t.id;
    INSERT INTO auth.connector_tokens (device_id, kind, token_hash, parent_id, expires_at)
      VALUES (t.device_id, 'access', p_access_hash, t.id, least(v_access, l.expires_at)),
             (t.device_id, 'refresh', p_new_refresh_hash, t.id, least(now() + interval '30 days', l.expires_at));
    scopes := l.scopes;
    access_expires_at := least(v_access, l.expires_at);
    RETURN NEXT;
  END
  $$;

ALTER FUNCTION auth.oauth_refresh(text, text, text, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.oauth_refresh(text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.oauth_refresh(text, text, text, text, text) TO app_auth;
