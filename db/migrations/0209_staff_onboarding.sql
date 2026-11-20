-- 0209: Mosaid staff back office — create a company with its two seats, give a person a new access sheet,
-- convert a demo request, list the owners who never activated their seat.
-- Plan: docs/superpowers/plans/2026-11-20-admin-dashboard.md §3 D1-bis / D6, §4 0209, §6 A8, §7
-- (REVIEW STOP 5: temporary passwords never stored, logged or replayed). Needs the credential plan's
-- 0193 / 0194 (on main).
--
-- Thin definer wrappers over the credential plan's session-free functions; NO rule is copied:
--   create_company_once(token, event, name, owner jsonb {name, phone}, admin jsonb {name, phone},
--                       pw_hash, days, demo_request_id | NULL, reason)            admin
--       -> app.admin_create_company_with_seats (0194): the company (30-day trial, template roles), the
--          owner's seat (asleep: no device, no password) and the set-up person as ADMIN with his access
--          sheet. With demo_request_id: that request becomes 'converted' + company_id in the SAME
--          transaction (a request already linked to a company -> already_converted).
--   issue_sheet_once(token, event, company, user, pw_hash, days, reason)         admin
--       -> app.admin_issue_credentials (0193): any person of the company, the OWNER seat included. The
--          call-back on the owner's known number is the caller's job (the screen says so, the reason
--          must say so). The person's previous sheet stops working.
--   owners_not_activated(token, days)                                            lecture
--       -> app.admin_owners_not_activated (0194), the phone MASKED (staff._mask_phone, 0206).
--
-- Each write: staff._require first -> _event_begin -> the app.admin_* function -> _audit -> _event_done,
-- in one transaction (any refusal leaves nothing).
--
-- Passwords: the admin program makes the temporary password and hashes it (argon2id, PIN_PEPPER, the
-- customer API's pepper); only the HASH comes here, and it is handed straight to the app.admin_* function
-- (which stores it in auth.credentials, as the CLI does). The hash is NOT part of the replay hash (a retry
-- makes a new password, so a new hash) and is never written to staff.audit_log or staff.admin_events. The
-- clear password never reaches the database.
-- Replay (same event + same content): the first result WITHOUT the identifier and with "replay": true; the
-- password is not stored anywhere, so it cannot be shown again (the screen: "déjà créé — réimprimer une
-- fiche" = a new, separately journalled sheet).
-- Journal and admin_events: ids, dates and the company name only — never a phone, a person's name, a
-- password or a hash.
--
-- Codes of the app.* functions are kept (invalid_phone, same_phone, phone_taken, phone_missing,
-- not_found), except their 'invalid_event' (a bad name / hash / days) which becomes 'invalid_input'
-- here: in the staff API 'invalid_event' means "this event id was used for something else".
-- No table, no column, no grant on a table is added.

-- ---------------------------------------------------------------------------------------------
-- 1. Create a company with its two seats (optionally from a demo request)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.create_company_once(p_token_hash text, p_event uuid, p_name text, p_owner jsonb, p_admin jsonb,
                                          p_pw_hash text, p_days integer, p_demo_request uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    -- the content of the request WITHOUT the password hash (a retry makes a new password)
    h text := staff._sha256(jsonb_build_object('name', p_name, 'owner', p_owner, 'admin', p_admin, 'days', p_days,
                                               'demoRequest', p_demo_request, 'reason', p_reason)::text);
    r jsonb;
    x record;
    d_status text;
    d_company uuid;
    v_at timestamptz;
  BEGIN
    r := staff._event_begin(p_event, 'create_company', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF jsonb_typeof(p_owner) IS DISTINCT FROM 'object' OR jsonb_typeof(p_admin) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_owner->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_owner->'phone') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_admin->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_admin->'phone') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- QA STOP 5 N5-1: no invisible company or person name, no direction override in a name
    IF NOT (staff._name_ok(p_name) AND staff._name_ok(p_owner->>'name') AND staff._name_ok(p_admin->>'name')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_demo_request IS NOT NULL THEN
      SELECT d.status, d.company_id INTO d_status, d_company FROM public.demo_requests d WHERE d.id = p_demo_request FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF d_company IS NOT NULL THEN
        RAISE EXCEPTION 'already_converted';
      END IF;
    END IF;
    BEGIN
      SELECT * INTO x FROM app.admin_create_company_with_seats(p_name, p_owner->>'name', p_owner->>'phone',
                                                               p_admin->>'name', p_admin->>'phone', p_pw_hash, p_days);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM = 'invalid_event' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      RAISE;
    END;
    IF p_demo_request IS NOT NULL THEN
      v_at := clock_timestamp();
      UPDATE public.demo_requests d
         SET status = 'converted', status_at = v_at, status_by = v, company_id = x.company_id,
             status_note = left(coalesce(staff._clean_reason(p_reason), ''), 300)
       WHERE d.id = p_demo_request;
    END IF;
    PERFORM staff._audit('staff', v, 'company.create', x.company_id, p_demo_request::text, p_reason,
                         CASE WHEN p_demo_request IS NOT NULL THEN jsonb_build_object('demoStatus', d_status) END,
                         jsonb_build_object('companyId', x.company_id, 'name', btrim(p_name), 'ownerUserId', x.owner_user_id,
                                            'adminUserId', x.admin_user_id, 'trialEndsOn', x.trial_ends_on,
                                            'sheetExpiresAt', x.expires_at, 'demoRequestId', p_demo_request),
                         p_event);
    r := jsonb_build_object('companyId', x.company_id, 'ownerUserId', x.owner_user_id, 'adminUserId', x.admin_user_id,
                            'trialEndsOn', x.trial_ends_on, 'demoRequestId', p_demo_request);
    PERFORM staff._event_done(p_event, 'create_company', h, v, r);
    -- the identifier and the sheet's end: this answer only (never stored in admin_events)
    RETURN r || jsonb_build_object('login', x.admin_login, 'expiresAt', x.expires_at, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. A new access sheet for one person (the owner seat included, after a call-back)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.issue_sheet_once(p_token_hash text, p_event uuid, p_company uuid, p_user uuid, p_pw_hash text,
                                       p_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'user', p_user, 'days', p_days, 'reason', p_reason)::text);
    r jsonb;
    x record;
    v_owner boolean;
  BEGIN
    r := staff._event_begin(p_event, 'issue_sheet', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_company IS NULL OR p_user IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- for the journal only (owner seat or not); the rules are app.admin_issue_credentials'
    SELECT ro.is_owner INTO v_owner
      FROM public.memberships m JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
     WHERE m.company_id = p_company AND m.user_id = p_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      SELECT * INTO x FROM app.admin_issue_credentials(p_company, p_user, p_pw_hash, p_days);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM = 'invalid_event' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      RAISE;
    END;
    IF x.phone_e164 IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM staff._audit('staff', v, 'company.issue_sheet', p_company, p_user::text, p_reason, NULL,
                         jsonb_build_object('userId', p_user, 'seat', CASE WHEN v_owner THEN 'owner' ELSE 'member' END,
                                            'sheetExpiresAt', x.expires_at),
                         p_event);
    r := jsonb_build_object('companyId', p_company, 'userId', p_user, 'expiresAt', x.expires_at);
    PERFORM staff._event_done(p_event, 'issue_sheet', h, v, r);
    RETURN r || jsonb_build_object('login', x.phone_e164, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Owners still asleep (to call back)
-- ---------------------------------------------------------------------------------------------

-- p_days: 0-365 (NULL = 30), the app function's meaning. The phone masked (reveal_phone_once shows it).
CREATE FUNCTION staff.owners_not_activated(p_token_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, company_name text, owner_user_id uuid, owner_name text, owner_phone_masked text,
                 member_since timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    IF p_days IS NOT NULL AND (p_days < 0 OR p_days > 365) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT o.company_id, o.company_name, o.owner_user_id, o.owner_name, staff._mask_phone(o.owner_phone), o.member_since
        FROM app.admin_owners_not_activated(coalesce(p_days, 30)) o
       LIMIT 200;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'staff' LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.issue_sheet_once(text, uuid, uuid, uuid, text, integer, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.owners_not_activated(text, integer) TO app_staff;
