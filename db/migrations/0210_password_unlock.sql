-- 0210: two follow-ups to credential onboarding (0193-0194), approved by Ali on 2026-11-20.
--
-- 1. "Débloquer le mot de passe": the owner or a users.manage holder ends a running password lock early
--    (a stranger who knows an employee's number can keep his access sheet / password locked with wrong
--    tries; until now only a new sheet ended it). Same shape as 0156 app.unlock_member_now for the PIN:
--      app.unlock_password_now(user) -> true = a password lock was running and is ended; false = nothing.
--    Same limits as people.unlock (app._require_user_admin, app._guard_person: own company, a role the
--    caller covers) + app._refuse_other_company (0193, as issue_credentials: a person who is also in
--    another company is Mosaid support's). The counter restarts (pw_failed_count 0); the scale
--    pw_lock_count is kept (the next lock is longer), a right password resets it (0193). Nothing else
--    changes: password, PIN, devices, sessions. Event 'password_unlocked' (by the caller).
--    app.list_members + pw_lock_minutes_left: a password lock still running, whole minutes rounded up;
--    NULL otherwise. The web shows the button only then.
-- 2. The company code cap (0194 auth._company_code_cap, 30 codes a day for password reset + e-mail
--    checks) could be used up by a stranger asking reset codes for the company's confirmed e-mails. Now
--    it never blocks a person's FIRST code of the last 24 h: auth._company_code_cap(company, user) is
--    true only when the company is at its cap AND that person already had a code (reset row or e-mail
--    check) in the last 24 h. Worst case a day: 30 + one per person. The per-person limits (3 an hour,
--    6 a day, none after 10 wrong) are unchanged. The API adds RESET_IP_MAX_PER_HOUR on top.
--    Known limit (accepted, Sonnet review 2026-11-20): a patient stranger with several IPs who also asks
--    each person's first code uses that person's exemption too, so the real person is then capped until
--    the 24 h pass. It costs him far more than before (one request per person, per day, from limited
--    IPs) and the cost bound stays 30 + N. An admin's new access sheet is always a way back.
--
-- Restated (latest bodies):
--   auth.events kind CHECK      from 0194: + password_unlocked.
--   app.list_members()          from 0193: + pw_lock_minutes_left (DROP + CREATE: new column).
--   auth.start_email_check      from 0194: the cap call gets the person (s.user_id).
--   auth.start_password_reset   from 0194: the cap call gets the person (p.user_id).
-- New: app.unlock_password_now(uuid), auth._company_code_cap(uuid, uuid). 0194's auth._company_code_cap(uuid)
-- stays (called by the new one; owner app_owner, granted to nobody).

ALTER TABLE auth.events DROP CONSTRAINT events_kind_check;
ALTER TABLE auth.events ADD CONSTRAINT events_kind_check CHECK (kind IN (
  'enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked', 'device_revoked',
  'member_created', 'shop_account_created', 'member_deactivated', 'member_reactivated', 'pin_reset', 'role_assigned',
  'member_renamed', 'face_changed', 'enrolment_cancelled',
  'recovery_requested', 'recovered', 'recovery_email_set', 'recovery_email_code', 'recovery_email_verified',
  'recovery_channel_set',
  'credentials_issued', 'account_activated', 'password_set', 'password_locked', 'web_device_by_password',
  'email_set', 'email_cleared', 'password_changed', 'password_reset_requested', 'password_reset',
  'password_unlocked'));

-- ---------------------------------------------------------------------------------------------
-- 1. Débloquer le mot de passe
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.unlock_password_now(p_user_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    PERFORM app._refuse_other_company(v_company, p_user_id);
    UPDATE auth.credentials c SET pw_locked_until = NULL, pw_failed_count = 0
     WHERE c.user_id = p_user_id AND c.pw_locked_until > now();
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, NULL, 'password_unlocked', NULL);
    RETURN true;
  END
  $$;

-- 0193's list + pw_lock_minutes_left.
DROP FUNCTION app.list_members();
CREATE FUNCTION app.list_members()
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text, is_shop_account boolean, role_id uuid,
                 role_name text, is_owner boolean, active boolean, has_pin boolean, locked boolean, phone_tail text,
                 manageable boolean, lock_minutes_left integer, has_password boolean, invited_until timestamptz,
                 pw_lock_minutes_left integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path, u.is_shop_account, r.id, r.name, r.is_owner,
             m.active AND u.active, c.pin_hash IS NOT NULL,
             c.locked_at IS NOT NULL AND (c.locked_until IS NULL OR c.locked_until > now()),
             right(c.phone_e164, 4),
             app._covers_role(v_company, r.id),
             CASE WHEN c.locked_until > now()
                  THEN ceil(extract(epoch FROM (c.locked_until - now())) / 60)::integer END,
             coalesce(c.pw_hash IS NOT NULL AND NOT c.pw_temporary, false),
             CASE WHEN c.pw_temporary AND c.pw_expires_at > now() THEN c.pw_expires_at END,
             CASE WHEN c.pw_locked_until > now()
                  THEN ceil(extract(epoch FROM (c.pw_locked_until - now())) / 60)::integer END
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        LEFT JOIN auth.credentials c ON c.user_id = u.id
       WHERE m.company_id = v_company
       ORDER BY r.is_owner DESC, u.display_name, u.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The company cap never blocks a person's first code of the day
-- ---------------------------------------------------------------------------------------------

-- 0194's count (password reset rows + e-mail check events of the company, last 24 h, >= 30), now only
-- when that person already had one of those codes in the last 24 h.
CREATE FUNCTION auth._company_code_cap(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT auth._company_code_cap(p_company)
       AND (EXISTS (SELECT 1 FROM auth.recoveries r WHERE r.user_id = p_user AND r.purpose = 'password'
                      AND r.created_at > now() - interval '1 day')
            OR EXISTS (SELECT 1 FROM auth.events e WHERE e.user_id = p_user AND e.kind = 'recovery_email_code'
                         AND e.at > now() - interval '1 day'))
  $$;

-- 0194's body; the cap call gets the person.
CREATE OR REPLACE FUNCTION auth.start_email_check(p_token_hash text, p_code_hash text) RETURNS TABLE (destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s record;
    c auth.credentials;
  BEGIN
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM auth.session_context(p_token_hash);
    IF NOT FOUND OR s.is_shop THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = s.user_id FOR UPDATE;
    IF NOT FOUND OR (c.email_claim IS NULL AND (c.email IS NULL OR c.email_verified_at IS NOT NULL)) THEN
      RETURN;
    END IF;
    IF (SELECT count(*) FROM auth.events e WHERE e.user_id = s.user_id AND e.kind = 'recovery_email_code'
          AND e.at > now() - interval '1 hour') >= 3
       OR auth._company_code_cap(s.company_id, s.user_id) THEN
      RETURN;
    END IF;
    UPDATE auth.credentials cr SET email_code_hash = p_code_hash, email_code_until = now() + interval '10 minutes', email_code_tries = 0
     WHERE cr.user_id = s.user_id;
    PERFORM auth._event(s.company_id, s.user_id, s.device_id, 'recovery_email_code', NULL);
    RETURN QUERY SELECT coalesce(c.email_claim, c.email);
  END
  $$;

-- 0194's body; the cap call gets the person.
CREATE OR REPLACE FUNCTION auth.start_password_reset(p_contact text, p_request_hash text, p_code_hash text)
  RETURNS TABLE (destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    p record;
  BEGIN
    IF p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT x.user_id, x.company_id, c.email INTO p
      FROM auth._password_person(p_contact) x
      JOIN auth.credentials c ON c.user_id = x.user_id
     WHERE c.email = p_contact AND c.email_verified_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.credentials c WHERE c.user_id = p.user_id FOR UPDATE;
    IF (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 hour') >= 3
       OR (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 day') >= 6
       OR (SELECT coalesce(sum(CASE WHEN r.used_at IS NULL OR r.purpose = 'password' THEN r.attempts ELSE r.attempts - 1 END), 0)
             FROM auth.recoveries r WHERE r.user_id = p.user_id AND r.created_at > now() - interval '1 day') >= 10
       OR auth._company_code_cap(p.company_id, p.user_id) THEN
      RETURN;
    END IF;
    INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at, purpose)
      VALUES (p.company_id, p.user_id, 'email', p_request_hash, p_code_hash, now() + interval '10 minutes', 'password');
    PERFORM auth._event(p.company_id, p.user_id, NULL, 'password_reset_requested', NULL);
    RETURN QUERY SELECT p.email;
  END
  $$;

ALTER FUNCTION app.unlock_password_now(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_members() OWNER TO app_owner;
ALTER FUNCTION auth._company_code_cap(uuid, uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.unlock_password_now(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_members() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._company_code_cap(uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.unlock_password_now(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_members() TO app_user;
