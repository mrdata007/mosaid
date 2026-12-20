-- 1581: Capture Slice 2 — WhatsApp Business Cloud API sender links, inbound dedup, and ingest.
-- REVIEW STOP: SECURITY - second review (external webhook ingest, phone identity binding, RLS, RH wall).
--
-- Integration with 1579_capture.sql:
--   - Does NOT duplicate companies.capture_on, inbox_items.capture_mode, or public.capture_results.
--   - Reads companies.capture_on directly (defaults to false, fail-closed).
--   - Writes inbox_items.capture_mode directly at INSERT time.
--
-- Security invariants:
--   - Strictly self-service proof of phone ownership: app.whatsapp_sender_link_set(p_user_id, p_phone_e164)
--     requires p_user_id = app.current_user_id() AND app.require_permission('inbox.submit'). No manager
--     can ever create/rotate a link or receive a verification code for another member.
--   - Calling app.whatsapp_sender_link_set on an already-'verified' link is refused ('already_verified');
--     it must be revoked explicitly first so a new code can never silently disable a live verified link.
--   - The link starts 'pending' (active=false) with a 15-minute one-time CSPRNG verification code (stored
--     only as SHA-256 hex). Only when that exact WhatsApp phone sends the code back via POST /webhooks/whatsapp
--     does auth.whatsapp_verify_link flip the link to status='verified', active=true.
--   - One verified active WhatsApp E.164 phone maps to AT MOST ONE active member in ONE company globally
--     (partial unique index whatsapp_sender_links_active_phone_uidx WHERE status = 'verified' AND active).
--     Pending links are NEVER globally unique and NEVER receive documents (prevents phone hijacking).
--   - Disabling a membership (memberships.active -> false) auto-revokes that member's WhatsApp links via
--     trigger so a disabled member never holds a phone number hostage across companies.
--   - Both new tables have RLS enabled, a deny-all app_user policy carrying the company term in both
--     USING and WITH CHECK, and zero grants to PUBLIC, app_user, or app_auth. All reads/writes go
--     through SECURITY DEFINER functions owned by app_owner.
--   - Management functions (app.whatsapp_sender_link_revoke / app.whatsapp_sender_links_list) enforce
--     app._payroll_wall() and owner OR inbox.manage permission.
--   - Audit log rows for whatsapp_sender_links mask phone_e164 (last 4 digits + domain/company/user-salted
--     SHA-256 prefix) and never store raw phone numbers or verify_code_hash. (Pure SQL triggers do not have
--     pgcrypto or an external HMAC secret; API logs use keyed HMAC-SHA256 via keyedPhoneHash.)
--   - Inbound items enter with channel = 'whatsapp', external = false, hr_gate = 'pending'.
--     No AI read can happen until the RH gatekeeper clears the item or a human calls
--     app.inbox_confirm_not_hr (all 3 locks of 1222_inbox_hr_gatekeeper.sql remain intact).

-- ---------------------------------------------------------------------------------------------
-- 1. Tables: public.whatsapp_sender_links and public.whatsapp_inbound_messages
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.whatsapp_sender_links (
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  user_id           uuid NOT NULL,
  phone_e164        text NOT NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'revoked')),
  active            boolean NOT NULL DEFAULT false,
  verify_code_hash  text CHECK (verify_code_hash IS NULL OR verify_code_hash ~ '^[0-9a-f]{64}$'),
  verify_expires_at timestamptz,
  verified_by       uuid NOT NULL,
  verified_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, phone_e164),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, verified_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (
    (status = 'pending'  AND active = false AND verified_at IS NULL     AND verify_code_hash IS NOT NULL AND verify_expires_at IS NOT NULL)
    OR (status = 'verified' AND active = true  AND verified_at IS NOT NULL AND verify_code_hash IS NULL     AND verify_expires_at IS NULL)
    OR (status = 'revoked'  AND active = false AND verify_code_hash IS NULL AND verify_expires_at IS NULL)
  )
);

-- Global verified+active uniqueness: one WhatsApp number -> at most one verified active member in one company.
-- Pending links are intentionally excluded so no manager can lock or hijack another person's phone number.
CREATE UNIQUE INDEX whatsapp_sender_links_active_phone_uidx
  ON public.whatsapp_sender_links (phone_e164)
  WHERE status = 'verified' AND active;

CREATE INDEX whatsapp_sender_links_company_idx
  ON public.whatsapp_sender_links (company_id, status, active, created_at DESC);

ALTER TABLE public.whatsapp_sender_links OWNER TO app_owner;
ALTER TABLE public.whatsapp_sender_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_sender_links FROM PUBLIC, app_user, app_auth;
CREATE POLICY whatsapp_sender_links_no_app_user ON public.whatsapp_sender_links
  FOR ALL TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND false)
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND false);

CREATE TABLE public.whatsapp_inbound_messages (
  provider_message_id text PRIMARY KEY
    CHECK (provider_message_id = btrim(provider_message_id) AND length(provider_message_id) BETWEEN 1 AND 256),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  inbox_item_id       uuid,
  received_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, inbox_item_id) REFERENCES public.inbox_items (company_id, id) ON DELETE SET NULL (inbox_item_id)
);

CREATE INDEX whatsapp_inbound_messages_company_idx
  ON public.whatsapp_inbound_messages (company_id, received_at DESC);

ALTER TABLE public.whatsapp_inbound_messages OWNER TO app_owner;
ALTER TABLE public.whatsapp_inbound_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_inbound_messages FROM PUBLIC, app_user, app_auth;
CREATE POLICY whatsapp_inbound_messages_no_app_user ON public.whatsapp_inbound_messages
  FOR ALL TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND false)
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND false);

-- ---------------------------------------------------------------------------------------------
-- 2. Masked audit helper & trigger for whatsapp_sender_links (never logs raw phone numbers)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._wa_mask_phone(p_phone text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN p_phone IS NULL OR length(p_phone) < 4 THEN '[masqué]'
      ELSE '***' || right(p_phone, 4)
    END
  $$;

-- Domain-, company-, and user-salted SHA-256 prefix for audit correlation without storing raw E.164.
-- Note: pgcrypto and external HMAC secrets are unavailable inside PostgreSQL triggers; API-layer logs
-- use keyed HMAC-SHA256 (keyedPhoneHash with WHATSAPP_PHONE_HASH_KEY / WHATSAPP_APP_SECRET).
CREATE FUNCTION app._wa_phone_audit_hash(p_company_id uuid, p_user_id uuid, p_phone text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT left(
      encode(
        sha256(
          convert_to(
            'mosaid-wa-phone-audit-v1|' || p_company_id::text || '|' || p_user_id::text || '|' || p_phone,
            'UTF8'
          )
        ),
        'hex'
      ),
      12
    )
  $$;

CREATE FUNCTION app._wa_link_audit_json(r public.whatsapp_sender_links) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'company_id', r.company_id,
      'user_id', r.user_id,
      'phone_masked', app._wa_mask_phone(r.phone_e164),
      'phone_sha256_prefix', app._wa_phone_audit_hash(r.company_id, r.user_id, r.phone_e164),
      'status', r.status,
      'active', r.active,
      'verify_expires_at', r.verify_expires_at,
      'verified_by', r.verified_by,
      'verified_at', r.verified_at,
      'created_at', r.created_at
    )
  $$;

CREATE FUNCTION app.tg_whatsapp_sender_links_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
    v_ref public.whatsapp_sender_links%ROWTYPE;
    v_key text;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := app._wa_link_audit_json(OLD);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := app._wa_link_audit_json(NEW);
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;
    v_ref := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
    v_key := v_ref.user_id::text || ':' || app._wa_phone_audit_hash(v_ref.company_id, v_ref.user_id, v_ref.phone_e164);
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES (
      v_ref.company_id,
      'whatsapp_sender_links',
      v_key,
      lower(TG_OP),
      v_old,
      v_new,
      app.current_user_id(),
      app.current_device_id()
    );
    RETURN NULL;
  END
  $$;

CREATE TRIGGER audit_whatsapp_sender_links
  AFTER INSERT OR UPDATE OR DELETE ON public.whatsapp_sender_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_whatsapp_sender_links_audit();

-- Auto-revoke all non-revoked WhatsApp links when a membership is disabled so a disabled member
-- never holds a phone number hostage across companies.
CREATE FUNCTION app.tg_memberships_revoke_whatsapp_links() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.whatsapp_sender_links
       SET status = 'revoked',
           active = false,
           verify_code_hash = NULL,
           verify_expires_at = NULL
     WHERE company_id = NEW.company_id
       AND user_id = NEW.user_id
       AND status <> 'revoked';
    RETURN NULL;
  END
  $$;

CREATE TRIGGER memberships_revoke_whatsapp_links
  AFTER UPDATE OF active ON public.memberships
  FOR EACH ROW
  WHEN (OLD.active AND NOT NEW.active)
  EXECUTE FUNCTION app.tg_memberships_revoke_whatsapp_links();

-- ---------------------------------------------------------------------------------------------
-- 3. Company management functions (app_user; owner OR inbox.manage; payroll wall; audited)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._wa_require_manager() RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    IF NOT (app.is_owner() OR app.has_permission('inbox.manage')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN app.current_company_id();
  END
  $$;

-- Strictly self-service: creates (or rotates a pending/revoked) sender link with a 15-minute
-- one-time verification code for the CALLING member ONLY.
--   - Refuses p_user_id <> app.current_user_id() ('forbidden_role') so no manager can impersonate
--     another member (e.g. the owner) or receive their verification code.
--   - Requires app.require_permission('inbox.submit').
--   - Refuses overwriting an already-'verified' link ('already_verified') — must be explicitly
--     revoked first so a new code can never silently disable a live verified link.
--   - Pending links are NOT globally unique, preventing anyone from locking another person's phone
--     or enumerating whether a phone is linked in another company.
CREATE FUNCTION app.whatsapp_sender_link_set(p_user_id uuid, p_phone_e164 text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_actor uuid;
    v_phone text := btrim(p_phone_e164);
    v_code text;
    v_code_hash text;
    v_expires_at timestamptz;
    r public.whatsapp_sender_links%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_actor := app.current_user_id();

    IF p_user_id IS NULL OR v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_user_id <> v_actor THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app.require_permission('inbox.submit');

    IF NOT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = v_company
         AND m.user_id = p_user_id
         AND m.active
         AND u.active
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    -- First 8 hex chars of a v4 UUID (gen_random_uuid uses PostgreSQL CSPRNG; no pgcrypto needed)
    -- sit entirely before the version nibble, giving 32 uniform random bits (2^32 space, 15 min TTL, one-time).
    v_code := 'MOSAID-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    v_code_hash := encode(sha256(convert_to(v_code, 'UTF8')), 'hex');
    v_expires_at := now() + interval '15 minutes';

    INSERT INTO public.whatsapp_sender_links (
      company_id, user_id, phone_e164, status, active,
      verify_code_hash, verify_expires_at, verified_by, verified_at
    )
    VALUES (
      v_company, p_user_id, v_phone, 'pending', false,
      v_code_hash, v_expires_at, v_actor, NULL
    )
    ON CONFLICT (company_id, user_id, phone_e164) DO UPDATE
      SET status = 'pending',
          active = false,
          verify_code_hash = v_code_hash,
          verify_expires_at = v_expires_at,
          verified_by = v_actor,
          verified_at = NULL
    WHERE public.whatsapp_sender_links.status <> 'verified'
    RETURNING * INTO r;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'already_verified';
    END IF;

    RETURN jsonb_build_object(
      'userId', r.user_id,
      'phoneE164', r.phone_e164,
      'status', r.status,
      'active', r.active,
      'verifyCode', v_code,
      'verifyExpiresAt', r.verify_expires_at,
      'verifiedBy', r.verified_by,
      'verifiedAt', r.verified_at,
      'createdAt', r.created_at
    );
  END
  $$;

CREATE FUNCTION app.whatsapp_sender_link_revoke(p_user_id uuid, p_phone_e164 text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_phone text := btrim(p_phone_e164);
    v_exists boolean;
  BEGIN
    v_company := app._wa_require_manager();
    IF p_user_id IS NULL OR v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT EXISTS (
      SELECT 1
        FROM public.whatsapp_sender_links l
       WHERE l.company_id = v_company
         AND l.user_id = p_user_id
         AND l.phone_e164 = v_phone
    ) INTO v_exists;
    IF NOT v_exists THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.whatsapp_sender_links
       SET status = 'revoked',
           active = false,
           verify_code_hash = NULL,
           verify_expires_at = NULL
     WHERE company_id = v_company
       AND user_id = p_user_id
       AND phone_e164 = v_phone
       AND status <> 'revoked';
  END
  $$;

CREATE FUNCTION app.whatsapp_sender_links_list() RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    v_company := app._wa_require_manager();
    RETURN QUERY
      SELECT jsonb_build_object(
        'userId', l.user_id,
        'displayName', u.display_name,
        'phoneE164', l.phone_e164,
        'status', l.status,
        'active', l.active,
        'verifyExpiresAt', l.verify_expires_at,
        'verifiedBy', l.verified_by,
        'verifiedAt', l.verified_at,
        'createdAt', l.created_at
      )
        FROM public.whatsapp_sender_links l
        JOIN public.users u ON u.id = l.user_id
       WHERE l.company_id = v_company
       ORDER BY CASE l.status WHEN 'verified' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                l.created_at DESC,
                l.user_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Webhook / server-side functions (schema auth: app_auth ONLY; never app_user or PUBLIC)
-- ---------------------------------------------------------------------------------------------

-- Verifies proof of phone ownership when a member sends their one-time MOSAID-... code from WhatsApp.
-- Flips the matching unexpired 'pending' row to 'verified' + active=true, clearing the code hash.
CREATE FUNCTION auth.whatsapp_verify_link(p_phone_e164 text, p_code_hash text)
  RETURNS TABLE (outcome text, company_id uuid, user_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text := btrim(p_phone_e164);
    v_hash text := lower(btrim(p_code_hash));
    v_link public.whatsapp_sender_links%ROWTYPE;
    v_member_ok boolean;
  BEGIN
    IF v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$'
       OR v_hash IS NULL OR v_hash !~ '^[0-9a-f]{64}$' THEN
      RETURN QUERY SELECT 'invalid_input'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    SELECT l.* INTO v_link
      FROM public.whatsapp_sender_links l
     WHERE l.phone_e164 = v_phone
       AND l.status = 'pending'
       AND l.verify_code_hash = v_hash
     ORDER BY l.verify_expires_at DESC
     LIMIT 1
       FOR UPDATE OF l;

    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    IF v_link.verify_expires_at IS NULL OR v_link.verify_expires_at <= now() THEN
      RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = v_link.company_id
         AND m.user_id = v_link.user_id
         AND m.active
         AND u.active
    ) INTO v_member_ok;

    IF NOT v_member_ok THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    BEGIN
      UPDATE public.whatsapp_sender_links
         SET status = 'verified',
             active = true,
             verified_at = now(),
             verify_code_hash = NULL,
             verify_expires_at = NULL
       WHERE company_id = v_link.company_id
         AND user_id = v_link.user_id
         AND phone_e164 = v_link.phone_e164
         AND status = 'pending';
    EXCEPTION WHEN unique_violation THEN
      RETURN QUERY SELECT 'already_verified_elsewhere'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END;

    RETURN QUERY SELECT 'verified'::text, v_link.company_id, v_link.user_id;
  END
  $$;

-- Resolves an E.164 phone number to its single verified, active (company_id, user_id, capture_on).
-- Unknown, pending, revoked, inactive link, inactive membership, or inactive user -> empty set.
CREATE FUNCTION auth.whatsapp_resolve_sender(p_phone_e164 text)
  RETURNS TABLE (company_id uuid, user_id uuid, capture_on boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text := btrim(p_phone_e164);
  BEGIN
    IF v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT l.company_id,
             l.user_id,
             c.capture_on
        FROM public.whatsapp_sender_links l
        JOIN public.memberships m ON m.company_id = l.company_id AND m.user_id = l.user_id
        JOIN public.users u ON u.id = l.user_id
        JOIN public.companies c ON c.id = l.company_id
       WHERE l.phone_e164 = v_phone
         AND l.status = 'verified'
         AND l.active
         AND m.active
         AND u.active;
  END
  $$;

-- Pre-download rate-limit check so Meta media is never downloaded once quota is exhausted.
-- Returns 'ok', 'user_hour_limit', 'company_day_limit', or 'invalid_input'.
CREATE FUNCTION auth.whatsapp_check_quota(p_company_id uuid, p_user_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_user_hour integer;
    v_co_day integer;
  BEGIN
    IF p_company_id IS NULL OR p_user_id IS NULL THEN
      RETURN 'invalid_input';
    END IF;
    SELECT count(*)::integer INTO v_user_hour
      FROM public.inbox_items i
     WHERE i.company_id = p_company_id
       AND i.sender_user_id = p_user_id
       AND i.received_at > now() - interval '1 hour';
    IF v_user_hour >= 30 THEN
      RETURN 'user_hour_limit';
    END IF;
    SELECT count(*)::integer INTO v_co_day
      FROM public.inbox_items i
     WHERE i.company_id = p_company_id
       AND i.received_at > now() - interval '24 hours';
    IF v_co_day >= 300 THEN
      RETURN 'company_day_limit';
    END IF;
    RETURN 'ok';
  END
  $$;

-- Records a dropped inbound message ID (no PII, inbox_item_id = NULL) so Meta retries stay idempotent.
CREATE FUNCTION auth.whatsapp_record_drop(p_provider_message_id text, p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text := btrim(p_provider_message_id);
  BEGIN
    IF v_msg_id IS NULL OR length(v_msg_id) < 1 OR length(v_msg_id) > 256 OR p_company_id IS NULL THEN
      RETURN;
    END IF;
    INSERT INTO public.whatsapp_inbound_messages (provider_message_id, company_id, inbox_item_id)
      VALUES (v_msg_id, p_company_id, NULL)
      ON CONFLICT (provider_message_id) DO NOTHING;
  END
  $$;

-- Fast pre-download dedup check so Meta retries skip downloading/scanning media again.
CREATE FUNCTION auth.whatsapp_message_seen(p_provider_message_id text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT CASE
      WHEN p_provider_message_id IS NULL OR length(btrim(p_provider_message_id)) = 0 THEN false
      ELSE EXISTS (
        SELECT 1
          FROM public.whatsapp_inbound_messages m
         WHERE m.provider_message_id = btrim(p_provider_message_id)
      )
    END
  $$;

-- Active company encryption data key for a verified WhatsApp sender (inserts candidate if none).
CREATE FUNCTION auth.whatsapp_upload_key(p_company_id uuid, p_user_id uuid, p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_capture_on boolean;
  BEGIN
    IF p_company_id IS NULL OR p_user_id IS NULL OR p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT c.capture_on INTO v_capture_on
      FROM public.companies c
     WHERE c.id = p_company_id;
    IF NOT coalesce(v_capture_on, false) THEN
      RAISE EXCEPTION 'capture_off';
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM public.whatsapp_sender_links l
        JOIN public.memberships m ON m.company_id = l.company_id AND m.user_id = l.user_id
        JOIN public.users u ON u.id = l.user_id
       WHERE l.company_id = p_company_id
         AND l.user_id = p_user_id
         AND l.status = 'verified'
         AND l.active
         AND m.active
         AND u.active
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM set_config('app.company_id', p_company_id::text, true),
            set_config('app.user_id', p_user_id::text, true),
            set_config('app.device_id', '', true);
    IF NOT app.has_permission('inbox.submit') THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key)
      VALUES (p_candidate_id, p_company_id, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY
      SELECT k.id, k.wrapped_key, k.company_id
        FROM public.company_file_keys k
       WHERE k.company_id = p_company_id AND k.retired_at IS NULL;
    PERFORM set_config('app.user_id', '', true);
  END
  $$;

-- Registers an encrypted kind='inbox' file row for a verified WhatsApp sender under daily file caps.
CREATE FUNCTION auth.whatsapp_register_file(
  p_company_id uuid,
  p_user_id uuid,
  p_file_id uuid,
  p_mime text,
  p_bytes integer,
  p_sha256 text,
  p_key_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_capture_on boolean;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
  BEGIN
    IF p_company_id IS NULL OR p_user_id IS NULL OR p_file_id IS NULL
       OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_key_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT c.capture_on INTO v_capture_on
      FROM public.companies c
     WHERE c.id = p_company_id;
    IF NOT coalesce(v_capture_on, false) THEN
      RAISE EXCEPTION 'capture_off';
    END IF;
    IF NOT EXISTS (
      SELECT 1
        FROM public.whatsapp_sender_links l
        JOIN public.memberships m ON m.company_id = l.company_id AND m.user_id = l.user_id
        JOIN public.users u ON u.id = l.user_id
       WHERE l.company_id = p_company_id
         AND l.user_id = p_user_id
         AND l.status = 'verified'
         AND l.active
         AND m.active
         AND u.active
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM set_config('app.company_id', p_company_id::text, true),
            set_config('app.user_id', p_user_id::text, true),
            set_config('app.device_id', '', true);
    IF NOT app.has_permission('inbox.submit') THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- company_file_keys has FORCE ROW LEVEL SECURITY scoped to app.current_company_id().
    IF NOT EXISTS (
      SELECT 1
        FROM public.company_file_keys k
       WHERE k.company_id = p_company_id
         AND k.id = p_key_id
         AND k.retired_at IS NULL
    ) THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(p_company_id::text));
    SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
      FROM public.files x
     WHERE x.company_id = p_company_id AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
    IF v_n >= 500 OR v_total + p_bytes > 1073741824 THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
      FROM public.files x
     WHERE x.company_id = p_company_id AND x.created_by = p_user_id
       AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
    IF v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'quota_exceeded';
    END IF;
    INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
      VALUES (p_file_id, p_company_id, 'inbox', p_mime, p_bytes, p_sha256, p_user_id, 'aesgcm-v1', p_key_id);
    PERFORM set_config('app.user_id', '', true);
    RETURN p_file_id;
  END
  $$;

-- Atomically ingests one WhatsApp media message:
--   - idempotent on provider_message_id (public.whatsapp_inbound_messages)
--   - requires companies.capture_on = true
--   - requires writable company plan
--   - requires active sender link, active membership/user, and inbox.submit
--   - enforces capture rate limits (30/hr per user, 300/day per company)
--   - inserts inbox_items with channel = 'whatsapp', external = false, hr_gate = 'pending', capture_mode = p_mode
CREATE FUNCTION auth.whatsapp_ingest_once(
  p_provider_message_id text,
  p_company_id uuid,
  p_user_id uuid,
  p_file_id uuid,
  p_mode text,
  p_note text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text := btrim(p_provider_message_id);
    v_note text := nullif(btrim(p_note), '');
    v_existing public.whatsapp_inbound_messages%ROWTYPE;
    v_company public.companies%ROWTYPE;
    v_user_hour integer;
    v_co_day integer;
    v_dup uuid;
    v_item uuid;
    v_status text;
    v_reason text;
    v_next timestamptz;
  BEGIN
    IF v_msg_id IS NULL OR length(v_msg_id) < 1 OR length(v_msg_id) > 256
       OR p_company_id IS NULL OR p_user_id IS NULL OR p_file_id IS NULL
       OR (p_mode IS NOT NULL AND p_mode NOT IN ('invoice', 'receipt', 'handwritten', 'stock_photo'))
       OR (v_note IS NOT NULL AND (length(v_note) > 2000 OR v_note ~ '[\x01-\x08\x0b\x0c\x0e-\x1f]')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    -- Serialize concurrent retries of the exact same provider_message_id.
    PERFORM pg_advisory_xact_lock(hashtext('wa_msg'), hashtext(v_msg_id));

    SELECT * INTO v_existing
      FROM public.whatsapp_inbound_messages m
     WHERE m.provider_message_id = v_msg_id;
    IF FOUND THEN
      -- Replay: return item id only if it belongs to the same company; never leak across tenants.
      IF v_existing.company_id = p_company_id THEN
        RETURN v_existing.inbox_item_id;
      END IF;
      RETURN NULL;
    END IF;

    SELECT * INTO v_company
      FROM public.companies c
     WHERE c.id = p_company_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF NOT v_company.capture_on THEN
      RAISE EXCEPTION 'capture_off';
    END IF;

    IF app._plan_access(v_company.plan_state, v_company.trial_ends_on, app._casablanca_day(now()), v_company.grace_until) <> 'full' THEN
      RAISE EXCEPTION 'account_read_only';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM public.whatsapp_sender_links l
        JOIN public.memberships m ON m.company_id = l.company_id AND m.user_id = l.user_id
        JOIN public.users u ON u.id = l.user_id
       WHERE l.company_id = p_company_id
         AND l.user_id = p_user_id
         AND l.status = 'verified'
         AND l.active
         AND m.active
         AND u.active
    ) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    PERFORM set_config('app.company_id', p_company_id::text, true),
            set_config('app.user_id', p_user_id::text, true),
            set_config('app.device_id', '', true);

    IF NOT app.has_permission('inbox.submit') THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    -- Rate limits serialized per company: 30 captures/hour per user, 300 captures/day per company.
    PERFORM pg_advisory_xact_lock(hashtext('capture_quota'), hashtext(p_company_id::text));
    SELECT count(*)::integer INTO v_user_hour
      FROM public.inbox_items i
     WHERE i.company_id = p_company_id
       AND i.sender_user_id = p_user_id
       AND i.received_at > now() - interval '1 hour';
    IF v_user_hour >= 30 THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    SELECT count(*)::integer INTO v_co_day
      FROM public.inbox_items i
     WHERE i.company_id = p_company_id
       AND i.received_at > now() - interval '24 hours';
    IF v_co_day >= 300 THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    -- Verify file belongs to this company and sender, is encrypted inbox kind, and is unused.
    IF NOT EXISTS (
      SELECT 1
        FROM public.files f
       WHERE f.company_id = p_company_id
         AND f.id = p_file_id
         AND f.kind = 'inbox'
         AND f.enc = 'aesgcm-v1'
         AND f.created_by = p_user_id
    ) THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'not_found';
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.inbox_item_files x
       WHERE x.company_id = p_company_id
         AND x.file_id = p_file_id
    ) THEN
      PERFORM set_config('app.user_id', '', true);
      RAISE EXCEPTION 'file_in_use';
    END IF;

    -- SHA-256 duplicate check against open non-rejected, non-binned items of this company.
    SELECT i2.id INTO v_dup
      FROM public.files f1
      JOIN public.files f2 ON f2.company_id = f1.company_id AND f2.sha256 = f1.sha256 AND f2.kind = 'inbox' AND f2.id <> f1.id
      JOIN public.inbox_item_files x ON x.company_id = f2.company_id AND x.file_id = f2.id
      JOIN public.inbox_items i2 ON i2.company_id = x.company_id AND i2.id = x.item_id
     WHERE f1.company_id = p_company_id
       AND f1.id = p_file_id
       AND i2.status <> 'rejected'
       AND i2.binned_at IS NULL
     ORDER BY i2.received_at
     LIMIT 1;

    v_status := CASE WHEN v_dup IS NULL THEN 'received' ELSE 'needs_check' END;
    v_reason := CASE WHEN v_dup IS NULL THEN NULL ELSE 'duplicate' END;
    v_next := CASE WHEN v_dup IS NULL THEN now() ELSE NULL END;

    INSERT INTO public.inbox_items (
      company_id, channel, sender_user_id, external, external_sender,
      note, client_event_id, status, check_reason, duplicate_of, next_attempt_at,
      hr_gate, capture_mode
    ) VALUES (
      p_company_id, 'whatsapp', p_user_id, false, NULL,
      v_note, gen_random_uuid(), v_status, v_reason, v_dup, v_next,
      'pending', p_mode
    )
    RETURNING id INTO v_item;

    INSERT INTO public.inbox_item_files (company_id, item_id, file_id, page_no)
      VALUES (p_company_id, v_item, p_file_id, 1);

    INSERT INTO public.whatsapp_inbound_messages (provider_message_id, company_id, inbox_item_id)
      VALUES (v_msg_id, p_company_id, v_item);

    PERFORM set_config('app.user_id', '', true);
    RETURN v_item;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._wa_mask_phone(text)',
    'app._wa_phone_audit_hash(uuid,uuid,text)',
    'app._wa_link_audit_json(public.whatsapp_sender_links)',
    'app.tg_whatsapp_sender_links_audit()',
    'app.tg_memberships_revoke_whatsapp_links()',
    'app._wa_require_manager()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user, app_auth', f);
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'app.whatsapp_sender_link_set(uuid,text)',
    'app.whatsapp_sender_link_revoke(uuid,text)',
    'app.whatsapp_sender_links_list()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_auth', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'auth.whatsapp_verify_link(text,text)',
    'auth.whatsapp_resolve_sender(text)',
    'auth.whatsapp_check_quota(uuid,uuid)',
    'auth.whatsapp_record_drop(text,uuid)',
    'auth.whatsapp_message_seen(text)',
    'auth.whatsapp_upload_key(uuid,uuid,uuid,text)',
    'auth.whatsapp_register_file(uuid,uuid,uuid,text,integer,text,uuid)',
    'auth.whatsapp_ingest_once(text,uuid,uuid,uuid,text,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
