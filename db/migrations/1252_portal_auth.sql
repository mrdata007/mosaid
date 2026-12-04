-- 1252 (W5-7a): Portal login codes (10 min, 5 tries, 5 codes/hr/contact, HMAC-SHA256 hashes) and
-- portal sessions (30 days absolute, 7 days idle). All tables in schema `portal` with forced RLS and
-- zero table grants to app_portal / app_user / PUBLIC.

CREATE TABLE portal.login_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  contact_id  uuid NOT NULL,
  code_hash   text NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  kind        text NOT NULL CHECK (kind IN ('code', 'link')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  attempts    integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  used_at     timestamptz,
  FOREIGN KEY (company_id, contact_id) REFERENCES public.portal_contacts (company_id, id),
  CHECK (expires_at > created_at)
);

CREATE INDEX portal_login_codes_contact_idx
  ON portal.login_codes (contact_id, kind, created_at DESC);
CREATE INDEX portal_login_codes_hash_idx
  ON portal.login_codes (code_hash) WHERE used_at IS NULL;

ALTER TABLE portal.login_codes OWNER TO app_owner;
ALTER TABLE portal.login_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal.login_codes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON portal.login_codes FROM PUBLIC, app_user, app_auth, app_portal;
CREATE POLICY portal_login_codes_owner ON portal.login_codes FOR ALL TO app_owner USING (true) WITH CHECK (true);

CREATE TABLE portal.sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  contact_id   uuid NOT NULL,
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  customer_id  uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  FOREIGN KEY (company_id, contact_id) REFERENCES public.portal_contacts (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  CHECK (expires_at > created_at)
);

CREATE INDEX portal_sessions_contact_idx ON portal.sessions (contact_id) WHERE revoked_at IS NULL;
CREATE INDEX portal_sessions_company_customer_idx ON portal.sessions (company_id, customer_id) WHERE revoked_at IS NULL;

ALTER TABLE portal.sessions OWNER TO app_owner;
ALTER TABLE portal.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE portal.sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON portal.sessions FROM PUBLIC, app_user, app_auth, app_portal;
CREATE POLICY portal_sessions_owner ON portal.sessions FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- Revoking a portal contact immediately revokes all active sessions and burns unused login codes.
CREATE FUNCTION portal._tg_contact_revoked() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  BEGIN
    IF (NOT NEW.active OR NEW.revoked_at IS NOT NULL) AND (OLD.active OR OLD.revoked_at IS NULL) THEN
      UPDATE portal.sessions
         SET revoked_at = now()
       WHERE company_id = NEW.company_id AND contact_id = NEW.id AND revoked_at IS NULL;
      UPDATE portal.login_codes
         SET used_at = now()
       WHERE company_id = NEW.company_id AND contact_id = NEW.id AND used_at IS NULL;
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION portal._tg_contact_revoked() OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal._tg_contact_revoked() FROM PUBLIC, app_user, app_portal;

CREATE TRIGGER portal_contacts_revoke_sessions
  AFTER UPDATE ON public.portal_contacts
  FOR EACH ROW EXECUTE FUNCTION portal._tg_contact_revoked();

-- ---------------------------------------------------------------------------------------------
-- Internal session verifier (called by every authenticated portal.* function; NOT granted to app_portal).
-- Derives (company_id, customer_id, contact_id) ONLY from the verified session hash.
-- Enforces AI wall, 30-day absolute expiry, 7-day idle expiry, active contact, and non-blocked company.
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION portal._verify_session(p_token_hash text)
  RETURNS TABLE (
    session_id    uuid,
    company_id    uuid,
    customer_id   uuid,
    contact_id    uuid,
    contact_name  text,
    contact_email text,
    language      text,
    company_name  text,
    portal_code   text,
    customer_name text
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_rec record;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'no_session';
    END IF;

    SELECT s.id AS session_id,
           s.company_id,
           s.customer_id,
           s.contact_id,
           ct.name AS contact_name,
           ct.email AS contact_email,
           ct.language,
           co.name AS company_name,
           co.portal_code,
           cu.name AS customer_name,
           co.customer_portal AS company_on,
           pt.customer_portal AS plan_on,
           co.plan_state,
           co.trial_ends_on,
           ct.active AS contact_active,
           ct.revoked_at AS contact_revoked,
           cu.active AS customer_active
      INTO v_rec
      FROM portal.sessions s
      JOIN public.portal_contacts ct ON ct.company_id = s.company_id AND ct.id = s.contact_id
      JOIN public.companies co ON co.id = s.company_id
      JOIN public.plan_tiers pt ON pt.code = co.plan_tier
      JOIN public.customers cu ON cu.company_id = s.company_id AND cu.id = s.customer_id
     WHERE s.token_hash = p_token_hash
       AND s.revoked_at IS NULL
       AND s.expires_at > now()
       AND s.last_seen_at >= now() - interval '7 days';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    IF NOT v_rec.contact_active OR v_rec.contact_revoked IS NOT NULL OR NOT v_rec.customer_active THEN
      RAISE EXCEPTION 'no_session';
    END IF;
    IF NOT (v_rec.company_on AND v_rec.plan_on)
       OR app._plan_access(v_rec.plan_state, v_rec.trial_ends_on, app._casablanca_day(now())) = 'blocked' THEN
      RAISE EXCEPTION 'portal_unavailable';
    END IF;

    RETURN QUERY SELECT
      v_rec.session_id,
      v_rec.company_id,
      v_rec.customer_id,
      v_rec.contact_id,
      v_rec.contact_name,
      v_rec.contact_email,
      v_rec.language,
      v_rec.company_name,
      v_rec.portal_code,
      v_rec.customer_name;
  END
  $$;
ALTER FUNCTION portal._verify_session(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal._verify_session(text) FROM PUBLIC, app_user, app_portal;

-- ---------------------------------------------------------------------------------------------
-- Auth functions granted to app_portal
-- ---------------------------------------------------------------------------------------------

-- Request a 6-digit email code + one-time link hash.
-- Always returns a fixed jsonb shape; unknown email / disabled portal / rate-limited contact
-- all return send=false so the API answers uniformly (no email enumeration).
CREATE FUNCTION portal.request_code(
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
CREATE FUNCTION portal.verify_code(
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

-- Redeem a one-time link token (called ONLY from POST "Continuer", never from GET).
CREATE FUNCTION portal.redeem_link(
  p_portal_code text,
  p_link_hash text,
  p_session_hash text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_code text := lower(btrim(coalesce(p_portal_code, '')));
    v_company uuid;
    v_company_name text;
    v_lc portal.login_codes%ROWTYPE;
    v_contact public.portal_contacts%ROWTYPE;
    v_customer_name text;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_link_hash IS NULL OR p_link_hash !~ '^[0-9a-f]{64}$'
       OR p_session_hash IS NULL OR p_session_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_code !~ '^[a-z0-9]{6,24}$' THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    SELECT c.id, c.name INTO v_company, v_company_name
      FROM public.companies c
     WHERE c.portal_code = v_code;
    IF NOT FOUND OR NOT portal.enabled(v_company) THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', true);
    END IF;

    SELECT * INTO v_lc
      FROM portal.login_codes lc
     WHERE lc.company_id = v_company
       AND lc.kind = 'link'
       AND lc.code_hash = p_link_hash
       AND lc.used_at IS NULL
       AND lc.expires_at > now()
     FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'unavailable', false);
    END IF;

    SELECT pc.* INTO v_contact
      FROM public.portal_contacts pc
      JOIN public.customers cu ON cu.company_id = pc.company_id AND cu.id = pc.customer_id
     WHERE pc.company_id = v_company
       AND pc.id = v_lc.contact_id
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
ALTER FUNCTION portal.redeem_link(text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.redeem_link(text, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.redeem_link(text, text, text) TO app_portal;

-- Sign-out: revokes the current portal session immediately.
CREATE FUNCTION portal.logout(p_token_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RETURN true;
    END IF;
    UPDATE portal.sessions
       SET revoked_at = now()
     WHERE token_hash = p_token_hash AND revoked_at IS NULL;
    RETURN true;
  END
  $$;
ALTER FUNCTION portal.logout(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.logout(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.logout(text) TO app_portal;
