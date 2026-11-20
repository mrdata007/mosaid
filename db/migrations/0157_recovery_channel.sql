-- 0157: the owner picks where his recovery code goes, SMS or e-mail (Ali, 2026-11-20: "email or sms";
-- the SIM-swap risk of SMS is accepted, the screen says the e-mail is safer).
-- auth.credentials.recovery_channel: 'sms' (default: every owner has a phone from the start) or 'email'.
-- Only the chosen channel's contact starts a recovery (auth._owner_by_contact). E-mail can be chosen
-- only once verified (0156 check), so the owner always keeps one working route; a new or cleared
-- e-mail puts the choice back on SMS. Each change of the choice is an event and a notice to the
-- other owners and admins, and the owner himself. An owner with no phone is never put on SMS: a
-- verified e-mail becomes his route at once (QA 2026-11-20). E-mail addresses: letters, digits and
-- ._%+- only (no display-name characters a provider could read as another address).
-- Migration range of this work: 0155-0159.

ALTER TABLE auth.credentials ADD COLUMN recovery_channel text NOT NULL DEFAULT 'sms' CHECK (recovery_channel IN ('sms', 'email'));
-- E-mail chosen = a verified e-mail is there.
ALTER TABLE auth.credentials ADD CONSTRAINT credentials_recovery_channel_ready_check
  CHECK (recovery_channel = 'sms' OR (email IS NOT NULL AND email_verified_at IS NOT NULL));

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified',
  'recovery_channel_set'));

ALTER TABLE auth.account_notices DROP CONSTRAINT account_notices_kind_check;
ALTER TABLE auth.account_notices ADD CONSTRAINT account_notices_kind_check
  CHECK (kind IN ('member_locked', 'owner_recovered', 'recovery_email_set', 'recovery_channel_set'));

-- 0156's body: only the contact of the chosen channel.
CREATE OR REPLACE FUNCTION auth._owner_by_contact(p_contact text) RETURNS TABLE (user_id uuid, company_id uuid, channel text, destination text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id, c.recovery_channel,
           CASE WHEN c.recovery_channel = 'sms' THEN c.phone_e164 ELSE c.email END
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = u.id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE ((c.recovery_channel = 'sms' AND c.phone_e164 = p_contact)
            OR (c.recovery_channel = 'email' AND c.email = p_contact AND c.email_verified_at IS NOT NULL))
       AND u.active AND NOT u.is_shop_account
       AND m.active AND r.active AND r.is_owner
     ORDER BY m.created_at, m.company_id
     LIMIT 1
  $$;

-- 0156's body; a new or cleared e-mail also puts the choice back on SMS when he has a phone (never a
-- dead route); a plain address only.
CREATE OR REPLACE FUNCTION app.set_recovery_email(p_email text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := app.current_user_id();
    v_company uuid := app.current_company_id();
    v_email text := nullif(lower(btrim(p_email)), '');
  BEGIN
    IF v_user IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_email IS NOT NULL AND v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_email IS NOT NULL AND EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = v_email AND c.user_id <> v_user) THEN
      RAISE EXCEPTION 'email_taken';
    END IF;
    INSERT INTO auth.credentials (user_id) VALUES (v_user) ON CONFLICT (user_id) DO NOTHING;
    BEGIN
      -- Unverified now: e-mail can no longer be the route; SMS it is (CHECK ..._ready_check).
      UPDATE auth.credentials c
         SET email = v_email, email_verified_at = NULL, email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
             recovery_channel = 'sms'
       WHERE c.user_id = v_user AND c.email IS DISTINCT FROM v_email;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'email_taken';
    END;
    IF FOUND THEN
      PERFORM auth._event_by(v_company, v_user, NULL, 'recovery_email_set', NULL);
      PERFORM auth._notify_admins(v_company, v_user, 'recovery_email_set', NULL);
    END IF;
  END
  $$;

-- The owner picks 'sms' or 'email'. 'email' needs a verified e-mail (email_unverified); 'sms' needs
-- the phone of the account (phone_missing). Same choice again = nothing.
CREATE FUNCTION app.set_recovery_channel(p_channel text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_user uuid := app.current_user_id();
    v_company uuid := app.current_company_id();
    c auth.credentials;
  BEGIN
    IF v_user IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_channel IS NULL OR p_channel NOT IN ('sms', 'email') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = v_user FOR UPDATE;
    IF NOT FOUND OR (p_channel = 'sms' AND c.phone_e164 IS NULL) THEN
      RAISE EXCEPTION 'phone_missing';
    END IF;
    IF p_channel = 'email' AND (c.email IS NULL OR c.email_verified_at IS NULL) THEN
      RAISE EXCEPTION 'email_unverified';
    END IF;
    IF c.recovery_channel = p_channel THEN
      RETURN;
    END IF;
    UPDATE auth.credentials cr SET recovery_channel = p_channel WHERE cr.user_id = v_user;
    PERFORM auth._event_by(v_company, v_user, NULL, 'recovery_channel_set', NULL);
    PERFORM auth._notify_admins(v_company, v_user, 'recovery_channel_set', NULL);
    -- The owner himself too (someone else holding his session would be seen).
    INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES (v_company, v_user, 'recovery_channel_set', v_user);
  END
  $$;

-- 0156's body; an owner with no phone gets the e-mail as his route as soon as it is verified.
CREATE OR REPLACE FUNCTION auth.finish_email_check(p_token_hash text, p_code_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN false;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR c.email_code_hash IS NULL OR c.email_code_until <= now() OR c.email_code_tries >= 5 THEN
      RETURN false;
    END IF;
    UPDATE auth.credentials cr SET email_code_tries = cr.email_code_tries + 1 WHERE cr.user_id = s.user_id;
    IF p_code_hash IS DISTINCT FROM c.email_code_hash THEN
      RETURN false;
    END IF;
    UPDATE auth.credentials cr
       SET email_verified_at = now(), email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
           recovery_channel = CASE WHEN cr.phone_e164 IS NULL THEN 'email' ELSE cr.recovery_channel END
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_verified', NULL);
    RETURN true;
  END
  $$;

-- 0156's answer + the chosen channel.
DROP FUNCTION app.my_recovery();
CREATE FUNCTION app.my_recovery() RETURNS TABLE (phone_tail text, email text, email_verified boolean, channel text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_user_id() IS NULL OR NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT right(c.phone_e164, 4), c.email, c.email_verified_at IS NOT NULL, coalesce(c.recovery_channel, 'sms')
        FROM (SELECT app.current_user_id() AS id) me
        LEFT JOIN auth.credentials c ON c.user_id = me.id;
  END
  $$;

ALTER FUNCTION auth._owner_by_contact(text) OWNER TO app_owner;
ALTER FUNCTION auth.finish_email_check(text, text) OWNER TO app_owner;
ALTER FUNCTION app.set_recovery_email(text) OWNER TO app_owner;
ALTER FUNCTION app.set_recovery_channel(text) OWNER TO app_owner;
ALTER FUNCTION app.my_recovery() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_recovery_channel(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.my_recovery() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_recovery_channel(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.my_recovery() TO app_user;
