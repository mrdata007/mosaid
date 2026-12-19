-- 1580: three LOW security findings (security review 2026-12-19).
--
-- 1. app.unlock_member_now ("Débloquer maintenant": early end of a worker's timed PIN lock) had no other-company check and
--    no limit: an admin could clear a colleague's lock again and again, so 5 wrong PINs per round never stopped anyone.
--    Now: the same app._refuse_other_company check as app.unlock_password_now (0210) — one login serves every company of
--    the person, one company may not lift it — and at most 3 such unlocks per person in 24 hours (rolling), counted on
--    auth.events (kind 'unlocked' written by this function: device_id NULL, by_user_id set; no other path writes that
--    pair since 0041 dropped app.unlock_member(uuid)). The 4th raises quota_exceeded (409, existing code; the
--    Utilisateurs screen shows its own FR/AR message). The credentials row is locked first so two admins at once cannot
--    both pass under the cap. Nothing locked = false, as before, and is never counted nor refused.
--    Restated from 0156_lockout_and_recovery.sql:307-323 (the latest definition); owner and rights restated as in 0156.
--
-- 2. Customer portal codes (portal.request_code / portal.verify_code): 5 tries per code and 5 codes per hour, forever
--    (120 codes = 600 guesses a day on one contact, every day). Now also, per contact:
--      * at most 10 codes in 24 hours (rolling);
--      * a pause: 10 wrong codes in the last hour (counted on that contact's codes of the last hour) -> no new code and
--        no code accepted (even the right one) until those tries are more than an hour old. The one-time link (32 random
--        bytes, portal.redeem_link) is not paused: it cannot be guessed, and it lets the real customer in.
--    Both count only the codes issued since the contact's latest invitation (portal_contacts.invited_at, set by
--    app.portal_contact_invite on every invite, re-invite after a revoke, or invitation sent again): so when a stranger
--    who knows the e-mail has paused or capped a customer, the company unblocks him by sending the invitation again
--    (or revoking and re-inviting). The hourly limit of 1252 is unchanged.
--    Every refusal returns exactly the shapes of today (request: send=false, unavailable=false, rateLimited=true, the
--    same as the hourly limit; verify: ok=false, unavailable=false), and the API answers them like an unknown e-mail
--    (uniform 200 / 401 invalid_code): nothing tells whether an e-mail exists.
--    Restated from 1252_portal_auth.sql:171-257 and :260-358 (the latest definitions); only the lines marked "1580" are new.
--
-- 3. app.add_customer_open_item, app.add_supplier_open_item, app.cancel_delivery_note, app.cancel_receipt: app_user could
--    call them directly and so skip the PIN gate their wrappers apply (app.add_customer_open_item_once /
--    app.add_supplier_open_item_once -> app.pin_gate_once('opening'),
--    app.cancel_delivery_note_once / app.cancel_receipt_once -> app.pin_gate on a posted document). EXECUTE is revoked
--    from app_user. Every caller left is a SECURITY DEFINER function owned by app_owner (the _once wrappers of 1320,
--    app._cancel_direct_receipt reached only from app.cancel_direct_receipt_once), so they keep working. The API calls
--    only the _once wrappers; tools/odoo-import now calls the two open-item _once wrappers on the operator login
--    (app.pin_operator: a superuser or BYPASSRLS login only).
--
-- No row is written, rewritten or deleted. Safe to run twice. Rollback: a new migration restating 0156:307-323,
-- 1252:171-358, and GRANT EXECUTE on the four functions to app_user.

-- ---------------------------------------------------------------------------------------------
-- 1. Débloquer maintenant: other company refused, 3 per person per 24 h
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.unlock_member_now(p_user_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    PERFORM app._guard_person(v_company, p_user_id);
    -- 1580: as app.unlock_password_now (0210): a person of two companies is Mosaid support's.
    PERFORM app._refuse_other_company(v_company, p_user_id);
    -- 1580: the row first (two admins at once wait for each other), then the cap, only when a timed lock is running.
    PERFORM 1 FROM auth.credentials c
     WHERE c.user_id = p_user_id AND c.locked_at IS NOT NULL AND c.locked_until > now()
       FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF (SELECT count(*) FROM auth.events e
         WHERE e.company_id = v_company AND e.user_id = p_user_id AND e.kind = 'unlocked'
           AND e.device_id IS NULL AND e.by_user_id IS NOT NULL
           AND e.at > now() - interval '24 hours') >= 3 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    UPDATE auth.credentials c SET locked_at = NULL, locked_until = NULL, failed_count = 0
     WHERE c.user_id = p_user_id AND c.locked_at IS NOT NULL AND c.locked_until > now();
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    PERFORM auth._event_by(v_company, p_user_id, NULL, 'unlocked', NULL);
    RETURN true;
  END
  $$;

ALTER FUNCTION app.unlock_member_now(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.unlock_member_now(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.unlock_member_now(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Portal codes: 10 per contact per 24 h; a pause after 10 wrong codes in an hour
-- ---------------------------------------------------------------------------------------------

-- Request a 6-digit email code + one-time link hash.
-- Always returns a fixed jsonb shape; unknown email / disabled portal / rate-limited contact
-- all return send=false so the API answers uniformly (no email enumeration).
CREATE OR REPLACE FUNCTION portal.request_code(
  p_portal_code text,
  p_email text,
  p_code_hash text,
  p_link_hash text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_code text := lower(btrim(coalesce(p_portal_code, '')));
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_company uuid;
    v_company_name text;
    v_contact public.portal_contacts%ROWTYPE;
    v_recent integer;
    v_exp timestamptz := now() + interval '10 minutes';
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
       OR p_link_hash IS NULL OR p_link_hash !~ '^[0-9a-f]{64}$'
       OR p_code_hash = p_link_hash THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_code !~ '^[a-z0-9]{6,24}$' OR char_length(v_email) NOT BETWEEN 3 AND 254 THEN
      RETURN jsonb_build_object('send', false, 'unavailable', false);
    END IF;

    SELECT c.id, c.name INTO v_company, v_company_name
      FROM public.companies c
     WHERE c.portal_code = v_code;
    IF NOT FOUND OR NOT portal.enabled(v_company) THEN
      RETURN jsonb_build_object('send', false, 'unavailable', true);
    END IF;

    SELECT pc.* INTO v_contact
      FROM public.portal_contacts pc
      JOIN public.customers cu ON cu.company_id = pc.company_id AND cu.id = pc.customer_id
     WHERE pc.company_id = v_company
       AND lower(btrim(pc.email)) = v_email
       AND pc.active
       AND pc.revoked_at IS NULL
       AND cu.active
     FOR UPDATE OF pc;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('send', false, 'unavailable', false);
    END IF;

    -- Rate limit: max 5 code requests per contact per hour.
    SELECT count(*)::int INTO v_recent
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.contact_id = v_contact.id
       AND lc.kind = 'code'
       AND lc.created_at >= now() - interval '1 hour';
    IF v_recent >= 5 THEN
      RETURN jsonb_build_object('send', false, 'unavailable', false, 'rateLimited', true);
    END IF;

    -- 1580: max 10 codes per contact in 24 hours (same answer as the hourly limit).
    SELECT count(*)::int INTO v_recent
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.contact_id = v_contact.id
       AND lc.kind = 'code'
       AND lc.created_at >= now() - interval '24 hours'
       AND lc.created_at >= v_contact.invited_at;   -- 1580: a new invitation starts afresh
    IF v_recent >= 10 THEN
      RETURN jsonb_build_object('send', false, 'unavailable', false, 'rateLimited', true);
    END IF;

    -- 1580: paused after 10 wrong codes in the last hour (same answer as the hourly limit); a new invitation starts afresh.
    SELECT coalesce(sum(lc.attempts), 0)::int INTO v_recent
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.contact_id = v_contact.id
       AND lc.kind = 'code'
       AND lc.created_at >= now() - interval '1 hour'
       AND lc.created_at >= v_contact.invited_at;
    IF v_recent >= 10 THEN
      RETURN jsonb_build_object('send', false, 'unavailable', false, 'rateLimited', true);
    END IF;

    -- Invalidate any earlier unused codes/links for this contact before issuing a fresh pair.
    UPDATE portal.login_codes
       SET used_at = now()
     WHERE company_id = v_company
       AND contact_id = v_contact.id
       AND used_at IS NULL;

    INSERT INTO portal.login_codes (company_id, contact_id, code_hash, kind, expires_at)
    VALUES
      (v_company, v_contact.id, p_code_hash, 'code', v_exp),
      (v_company, v_contact.id, p_link_hash, 'link', v_exp);

    RETURN jsonb_build_object(
      'send', true,
      'unavailable', false,
      'email', v_contact.email,
      'name', v_contact.name,
      'language', v_contact.language,
      'companyName', v_company_name,
      'portalCode', v_code
    );
  END
  $$;
ALTER FUNCTION portal.request_code(text, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.request_code(text, text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.request_code(text, text, text, text) TO app_portal;

-- Verify a 6-digit code. Returns { ok: false } on wrong code so the incremented attempts counter commits!
CREATE OR REPLACE FUNCTION portal.verify_code(
  p_portal_code text,
  p_email text,
  p_code_hash text,
  p_session_hash text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_code text := lower(btrim(coalesce(p_portal_code, '')));
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_company uuid;
    v_company_name text;
    v_contact public.portal_contacts%ROWTYPE;
    v_customer_name text;
    v_lc portal.login_codes%ROWTYPE;
    v_failed integer;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
       OR p_session_hash IS NULL OR p_session_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_code !~ '^[a-z0-9]{6,24}$' OR char_length(v_email) NOT BETWEEN 3 AND 254 THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    SELECT c.id, c.name INTO v_company, v_company_name
      FROM public.companies c
     WHERE c.portal_code = v_code;
    IF NOT FOUND OR NOT portal.enabled(v_company) THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', true);
    END IF;

    SELECT pc.* INTO v_contact
      FROM public.portal_contacts pc
      JOIN public.customers cu ON cu.company_id = pc.company_id AND cu.id = pc.customer_id
     WHERE pc.company_id = v_company
       AND lower(btrim(pc.email)) = v_email
       AND pc.active
       AND pc.revoked_at IS NULL
       AND cu.active
     FOR UPDATE OF pc;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    SELECT cu.name INTO v_customer_name
      FROM public.customers cu
     WHERE cu.company_id = v_company AND cu.id = v_contact.customer_id;

    -- 1580: paused after 10 wrong codes in the last hour: no code is checked, not even the right one (same answer as a
    -- wrong code; the contact row lock above serializes two tries of the same contact).
    SELECT coalesce(sum(lc.attempts), 0)::int INTO v_failed
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.contact_id = v_contact.id
       AND lc.kind = 'code'
       AND lc.created_at >= now() - interval '1 hour'
       AND lc.created_at >= v_contact.invited_at;   -- 1580: a new invitation starts afresh
    IF v_failed >= 10 THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    SELECT * INTO v_lc
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.contact_id = v_contact.id
       AND lc.kind = 'code'
       AND lc.used_at IS NULL
       AND lc.expires_at > now()
     ORDER BY lc.created_at DESC
     LIMIT 1
     FOR UPDATE;
    IF NOT FOUND OR v_lc.attempts >= 5 THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    IF v_lc.code_hash <> p_code_hash THEN
      UPDATE portal.login_codes
         SET attempts = attempts + 1,
             used_at = CASE WHEN attempts + 1 >= 5 THEN now() ELSE used_at END
       WHERE id = v_lc.id;
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    -- Valid code: burn all unused codes/links for this contact and open a 30-day session.
    UPDATE portal.login_codes
       SET used_at = now()
     WHERE company_id = v_company AND contact_id = v_contact.id AND used_at IS NULL;

    UPDATE public.portal_contacts
       SET last_login_at = now()
     WHERE company_id = v_company AND id = v_contact.id;

    INSERT INTO portal.sessions (token_hash, contact_id, company_id, customer_id, expires_at)
    VALUES (p_session_hash, v_contact.id, v_company, v_contact.customer_id, now() + interval '30 days');

    RETURN jsonb_build_object(
      'ok', true,
      'unavailable', false,
      'language', v_contact.language,
      'companyName', v_company_name,
      'customerName', v_customer_name
    );
  END
  $$;
ALTER FUNCTION portal.verify_code(text, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.verify_code(text, text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.verify_code(text, text, text, text) TO app_portal;

-- ---------------------------------------------------------------------------------------------
-- 3. The PIN-gated bodies: only through their _once wrappers
-- ---------------------------------------------------------------------------------------------

REVOKE EXECUTE ON FUNCTION app.add_customer_open_item(uuid, text, bigint, date, date) FROM app_user;
REVOKE EXECUTE ON FUNCTION app.add_supplier_open_item(uuid, text, text, bigint, date, date) FROM app_user;
REVOKE EXECUTE ON FUNCTION app.cancel_delivery_note(uuid, text) FROM app_user;
REVOKE EXECUTE ON FUNCTION app.cancel_receipt(uuid, text) FROM app_user;
