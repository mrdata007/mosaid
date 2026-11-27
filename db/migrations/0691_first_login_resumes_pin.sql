-- 0691 GA-02 (Gemini trade swarm, live 2026-11-27): first sign-in resumes the PIN step (W3-B).
-- Before: an access sheet's browser saved the person's own password (step 2, the sheet consumed), then the
-- browser or its cookie was lost before the PIN (step 3). Signing in again with the new password hit
-- finish_password_login's 'no_pin' (a permanent password and no PIN): "ask your administrator for a new
-- sheet". An owner has nobody to ask.
--
-- Now a right password on such an account makes this browser a device in a SHORT "PIN set-up" state, after
-- every check a password login does (counted before compared, lock scale, shared-device refusal, at most 3
-- unconfirmed devices): may_set_pin for 15 minutes, unconfirmed for 15 minutes, no session. next_step =
-- 'setup_pin'. That device can do one thing: choose the PIN (auth.set_pin), then type it (auth.finish_login
-- gives the session and confirms the device, as for any password browser). No PIN, no session: begin_login
-- returns nothing while the person has no PIN (_count_attempt needs pin_hash), so every op stays 401.
--
-- "Still in first activation" is read from auth.events (immutable: events_immutable trigger; every event
-- below is written under the person's auth.credentials row lock, so id order = commit order):
--   the person has no PIN and no temporary password, AND after his LATEST 'credentials_issued' (the sheet)
--   there is an 'account_activated' (the sheet's first use) less than 7 days old (a sheet's own life) and a
--   'password_set' (step 2 done), AND no 'pin_set' and no 'pin_reset' since that sheet.
-- An admin who removed the PIN (app._forget_pin / unlock with reset: event 'pin_reset') keeps today's answer
-- 'no_pin' (the admin opened the PIN right on one chosen phone; the password never overrides that). So does a
-- person who never had a sheet (no 'credentials_issued'), and one who already chose a PIN after the sheet
-- ('pin_set'): his PIN is the way in. Past 7 days the sheet's window is over: a new sheet (an owner: Mosaid
-- staff, app.admin_issue_credentials).
--
-- Restated (from its latest CREATE OR REPLACE, 0193; body identical except the lines marked GA-02):
--   auth.finish_password_login  + v_resume: 'no_pin' only when not resuming; the PIN right of the new device
--                               for 15 minutes when resuming; next_step 'setup_pin'.
-- New: auth._pin_setup_pending(user, company) (internal, no EXECUTE for anyone but its owner), and an index
-- on auth.events (user_id, kind, id) for its look-ups.
-- Migration range of this work: 0691-0694.

CREATE INDEX events_user_kind_idx ON auth.events (user_id, kind, id);

-- True while the person's first activation (the latest access sheet) still waits for its PIN: see the header.
CREATE FUNCTION auth._pin_setup_pending(p_user uuid, p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    WITH sheet AS (
      SELECT max(e.id) AS id FROM auth.events e
       WHERE e.user_id = p_user AND e.company_id = p_company AND e.kind = 'credentials_issued'
    )
    SELECT EXISTS (
      SELECT 1
        FROM sheet s
        JOIN auth.events a ON a.user_id = p_user AND a.company_id = p_company AND a.kind = 'account_activated'
                          AND a.id > s.id AND a.at > now() - interval '7 days'
        JOIN auth.events w ON w.user_id = p_user AND w.company_id = p_company AND w.kind = 'password_set'
                          AND w.id > a.id
       WHERE s.id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM auth.events x
                          WHERE x.user_id = p_user AND x.kind IN ('pin_set', 'pin_reset') AND x.id > s.id)
    )
  $$;
ALTER FUNCTION auth._pin_setup_pending(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION auth._pin_setup_pending(uuid, uuid) FROM PUBLIC;

-- 0193's body + GA-02 (resume the PIN step of a first activation).
CREATE OR REPLACE FUNCTION auth.finish_password_login(p_login text, p_ok boolean, p_pw_hash text, p_secret_hash text)
  RETURNS TABLE (next_step text, device_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    p record;
    c auth.credentials;
    v_enrol text;
    v_dev uuid;
    v_pin_right boolean;
    v_resume boolean; -- GA-02
  BEGIN
    SELECT * INTO p FROM auth._password_person(p_login);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = p.user_id AND cr.pw_hash IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF p_ok IS NOT TRUE THEN
      IF c.pw_locked_until IS NULL AND c.pw_failed_count >= 5 THEN
        c := auth._apply_pw_lock(c, p.company_id);
        UPDATE auth.credentials cr SET pw_locked_until = c.pw_locked_until, pw_lock_count = c.pw_lock_count
         WHERE cr.user_id = p.user_id;
      END IF;
      RETURN;
    END IF;
    IF c.pw_locked_until IS NOT NULL OR c.pw_failed_count < 1
       OR p_pw_hash IS DISTINCT FROM c.pw_hash
       OR (c.pw_temporary AND c.pw_expires_at <= now()) THEN
      RETURN;
    END IF;
    IF p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.credentials cr SET pw_failed_count = 0, pw_lock_count = 0 WHERE cr.user_id = p.user_id;
    -- GA-02: a permanent password and no PIN resumes the PIN step only inside a first activation.
    v_resume := NOT c.pw_temporary AND c.pin_hash IS NULL AND auth._pin_setup_pending(p.user_id, p.company_id);
    IF NOT c.pw_temporary AND c.pin_hash IS NULL AND NOT v_resume THEN
      RETURN QUERY SELECT 'no_pin'::text, NULL::uuid;
      RETURN;
    END IF;
    IF (SELECT count(*) FROM public.enrolled_devices d JOIN auth.device_secrets ds ON ds.device_id = d.id
         WHERE d.user_id = p.user_id AND d.revoked_at IS NULL AND ds.confirm_until > now()) >= 3 THEN
      RETURN QUERY SELECT 'too_many'::text, NULL::uuid;
      RETURN;
    END IF;
    -- A one-time enrolment made and redeemed here (never shown to anyone), as 0156's recovery.
    v_enrol := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (p.company_id, v_enrol, p.user_id, false, 'Navigateur', p.user_id, now() + interval '1 minute');
    SELECT x.device_id INTO v_dev FROM auth.redeem_web_enrolment(v_enrol, p_secret_hash) x;
    IF v_dev IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- The PIN right of the enrolment stays only for a sheet given to someone with no PIN yet, or (GA-02) for
    -- the resumed first activation, then for 15 minutes only (as long as the unconfirmed device lives).
    v_pin_right := (c.pw_temporary AND c.pin_hash IS NULL) OR v_resume;
    UPDATE auth.device_secrets ds
       SET must_setup = c.pw_temporary,
           confirm_until = now() + CASE WHEN c.pw_temporary THEN interval '24 hours' ELSE interval '15 minutes' END,
           may_set_pin = v_pin_right,
           may_set_pin_until = CASE WHEN v_resume THEN now() + interval '15 minutes'
                                    WHEN v_pin_right THEN ds.may_set_pin_until END
     WHERE ds.device_id = v_dev;
    PERFORM auth._event(p.company_id, p.user_id, v_dev, 'web_device_by_password', NULL);
    IF c.pw_temporary THEN
      -- Works once.
      UPDATE auth.credentials cr SET pw_expires_at = now() WHERE cr.user_id = p.user_id;
      PERFORM auth._event(p.company_id, p.user_id, v_dev, 'account_activated', NULL);
      PERFORM auth._notify_admins(p.company_id, p.user_id, 'account_activated', NULL);
      RETURN QUERY SELECT 'setup'::text, v_dev;
    ELSIF v_resume THEN
      RETURN QUERY SELECT 'setup_pin'::text, v_dev;
    ELSE
      RETURN QUERY SELECT 'pin'::text, v_dev;
    END IF;
  END
  $$;
