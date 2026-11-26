-- 0625 BUG-001 (retest 2026-11-26): a re-issued access sheet resets the PIN.
-- Before: app._issue_credentials (0193) kept pin_hash, so auth.finish_password_login saw
-- v_pin_right = pw_temporary AND pin_hash IS NULL = false: after the new password the screen asked for the
-- OLD PIN, and a holder who never knew it was locked out. Now the sheet clears pin_hash AND pin_salt together
-- and the PIN lock counters, so the first sign-in asks for a new PIN (step 3). Same body as 0193 otherwise
-- (both paths use it: app.admin_issue_credentials and the people.issue_credentials op). Owner and grants stay.

CREATE OR REPLACE FUNCTION app._issue_credentials(p_company uuid, p_user_id uuid, p_pw_hash text, p_days integer, p_by uuid)
  RETURNS TABLE (phone_e164 text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text;
    v_until timestamptz;
  BEGIN
    IF p_company IS NULL OR p_user_id IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = p_company AND m.user_id = p_user_id AND m.active AND u.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._refuse_other_company(p_company, p_user_id);
    SELECT c.phone_e164 INTO v_phone FROM auth.credentials c WHERE c.user_id = p_user_id FOR UPDATE;
    IF v_phone IS NULL THEN
      RAISE EXCEPTION 'phone_missing';
    END IF;
    v_until := now() + make_interval(days => p_days);
    UPDATE auth.credentials c
       SET pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = true, pw_expires_at = v_until,
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0,
           -- BUG-001 (retest 2026-11-26): the new holder chooses his own PIN at first sign-in. The PIN and its
           -- salt go together (CHECK (pin_hash IS NULL) = (pin_salt IS NULL)); its lock counters go with it.
           pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL,
           failed_count = 0, locked_at = NULL, locked_until = NULL, lock_count = 0
     WHERE c.user_id = p_user_id;
    -- A new sheet means a possible new holder (Ali 2026-11-26): every session of this person ends now,
    -- PIN-confirmed phones included (as _forget_pin does, 0041). Their enrolled devices stay and unlock
    -- again once the new PIN is chosen.
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = p_user_id AND s.revoked_at IS NULL;
    -- Browsers of an earlier sheet or password, not confirmed by a PIN yet, are revoked too.
    UPDATE public.enrolled_devices d SET revoked_at = now()
      FROM auth.device_secrets ds
     WHERE ds.device_id = d.id AND d.user_id = p_user_id AND d.revoked_at IS NULL AND ds.confirm_until IS NOT NULL;
    PERFORM auth._event(p_company, p_user_id, NULL, 'credentials_issued', p_by);
    RETURN QUERY SELECT v_phone, v_until;
  END
  $$;
