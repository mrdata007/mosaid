-- 1584: WhatsApp self-service link listing and self-revoke.
-- Builds on 1581_capture_whatsapp.sql (tables, RLS, audit trigger, and auth.* webhook functions unchanged).
--
-- Changes:
--   1. app.whatsapp_sender_link_revoke(p_user_id, p_phone_e164):
--      Allows self-revoke when p_user_id = app.current_user_id() (even without inbox.manage)
--      OR manager revoke (owner OR inbox.manage). Refuses revoking another member without manager rights
--      ('forbidden_role'). Strictly scoped to app.current_company_id().
--   2. app.whatsapp_my_links():
--      STABLE SECURITY DEFINER returning only the calling member's own rows for the current company.
--      Never returns verify_code_hash.
--   3. app.whatsapp_status():
--      STABLE SECURITY DEFINER gate for server WhatsApp availability/display number op (whatsapp.status).
--   4. public.whatsapp_pending_media + auth.* queue helpers:
--      Durable pending media queue persisted BEFORE returning 200 OK to Meta, with retry/backoff.
--   5. auth.whatsapp_has_any_link(p_phone_e164):
--      Blocks sales bot replies to ANY phone that has a pending, verified, or revoked link row.

CREATE OR REPLACE FUNCTION app.whatsapp_sender_link_revoke(p_user_id uuid, p_phone_e164 text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_actor uuid;
    v_phone text := btrim(p_phone_e164);
    v_exists boolean;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_actor := app.current_user_id();

    IF p_user_id IS NULL OR v_phone IS NULL OR v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    IF p_user_id <> v_actor THEN
      PERFORM app._wa_require_manager();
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

CREATE FUNCTION app.whatsapp_my_links() RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_actor uuid;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    v_company := app.current_company_id();
    v_actor := app.current_user_id();

    RETURN QUERY
      SELECT jsonb_build_object(
        'userId', l.user_id,
        'phoneE164', l.phone_e164,
        'status', l.status,
        'active', l.active,
        'verifyExpiresAt', l.verify_expires_at,
        'verifiedAt', l.verified_at,
        'createdAt', l.created_at
      )
        FROM public.whatsapp_sender_links l
       WHERE l.company_id = v_company
         AND l.user_id = v_actor
       ORDER BY CASE l.status WHEN 'verified' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                l.created_at DESC,
                l.phone_e164;
  END
  $$;

CREATE FUNCTION app.whatsapp_status() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_member();
    RETURN true;
  END
  $$;

-- Durable queue of inbound WhatsApp media persisted BEFORE 200 OK is returned to Meta.
CREATE TABLE public.whatsapp_pending_media (
  provider_message_id text PRIMARY KEY
    CHECK (provider_message_id = btrim(provider_message_id) AND length(provider_message_id) BETWEEN 1 AND 256),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  user_id             uuid NOT NULL,
  media_id            text NOT NULL CHECK (length(media_id) BETWEEN 1 AND 256),
  caption             text,
  mode                text NOT NULL CHECK (mode IN ('invoice', 'receipt', 'handwritten', 'stock_photo')),
  attempts            integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_retry_at       timestamptz NOT NULL DEFAULT now(),
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE INDEX whatsapp_pending_media_due_idx
  ON public.whatsapp_pending_media (next_retry_at, created_at)
  WHERE attempts < 5;

ALTER TABLE public.whatsapp_pending_media OWNER TO app_owner;
ALTER TABLE public.whatsapp_pending_media ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_pending_media FROM PUBLIC, app_user, app_auth;
CREATE POLICY whatsapp_pending_media_no_app_user ON public.whatsapp_pending_media
  FOR ALL TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND false)
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND false);

CREATE FUNCTION auth.whatsapp_enqueue_media(
  p_provider_message_id text,
  p_sender_phone_e164   text,
  p_media_id            text,
  p_caption             text,
  p_mode                text
) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text := btrim(p_provider_message_id);
    v_media_id text := btrim(p_media_id);
    v_company uuid;
    v_user uuid;
    v_capture_on boolean;
  BEGIN
    IF v_msg_id IS NULL OR length(v_msg_id) < 1 OR length(v_msg_id) > 256
       OR v_media_id IS NULL OR length(v_media_id) < 1 OR length(v_media_id) > 256
       OR p_mode IS NULL OR p_mode NOT IN ('invoice', 'receipt', 'handwritten', 'stock_photo') THEN
      RETURN false;
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.whatsapp_inbound_messages m
       WHERE m.provider_message_id = v_msg_id
    ) THEN
      RETURN false;
    END IF;

    SELECT r.company_id, r.user_id, r.capture_on
      INTO v_company, v_user, v_capture_on
      FROM auth.whatsapp_resolve_sender(p_sender_phone_e164) r
     LIMIT 1;
    IF NOT FOUND OR NOT coalesce(v_capture_on, false) THEN
      RETURN false;
    END IF;

    INSERT INTO public.whatsapp_pending_media (
      provider_message_id, company_id, user_id, media_id, caption, mode
    )
    VALUES (
      v_msg_id, v_company, v_user, v_media_id, nullif(left(btrim(p_caption), 2000), ''), p_mode
    )
    ON CONFLICT (provider_message_id) DO NOTHING;

    RETURN FOUND;
  END
  $$;

CREATE FUNCTION auth.whatsapp_claim_pending_media(p_limit integer DEFAULT 10)
  RETURNS TABLE (
    provider_message_id text,
    company_id          uuid,
    user_id             uuid,
    media_id            text,
    caption             text,
    mode                text,
    attempts            integer
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_lim integer := greatest(1, least(coalesce(p_limit, 10), 50));
  BEGIN
    RETURN QUERY
      WITH picked AS (
        SELECT m.provider_message_id
          FROM public.whatsapp_pending_media m
         WHERE m.next_retry_at <= now()
           AND m.attempts < 5
         ORDER BY m.next_retry_at, m.created_at
         LIMIT v_lim
           FOR UPDATE SKIP LOCKED
      )
      UPDATE public.whatsapp_pending_media m
         SET attempts = m.attempts + 1,
             next_retry_at = now() + (m.attempts + 1) * interval '30 seconds'
        FROM picked p
       WHERE m.provider_message_id = p.provider_message_id
       RETURNING m.provider_message_id,
                 m.company_id,
                 m.user_id,
                 m.media_id,
                 m.caption,
                 m.mode,
                 m.attempts;
  END
  $$;

CREATE FUNCTION auth.whatsapp_complete_pending_media(p_provider_message_id text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    DELETE FROM public.whatsapp_pending_media
     WHERE provider_message_id = btrim(p_provider_message_id);
  $$;

CREATE FUNCTION auth.whatsapp_fail_pending_media(
  p_provider_message_id text,
  p_error               text,
  p_permanent           boolean DEFAULT false
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text := btrim(p_provider_message_id);
  BEGIN
    IF v_msg_id IS NULL OR length(v_msg_id) = 0 THEN
      RETURN;
    END IF;
    IF coalesce(p_permanent, false) THEN
      DELETE FROM public.whatsapp_pending_media
       WHERE provider_message_id = v_msg_id;
      RETURN;
    END IF;
    DELETE FROM public.whatsapp_pending_media
     WHERE provider_message_id = v_msg_id
       AND attempts >= 5;
    IF FOUND THEN
      RETURN;
    END IF;
    UPDATE public.whatsapp_pending_media
       SET last_error = left(coalesce(nullif(btrim(p_error), ''), 'error'), 120)
     WHERE provider_message_id = v_msg_id;
  END
  $$;

CREATE FUNCTION auth.whatsapp_has_any_link(p_phone_e164 text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN p_phone_e164 IS NULL OR btrim(p_phone_e164) = '' THEN false
      ELSE EXISTS (
        SELECT 1
          FROM public.whatsapp_sender_links l
         WHERE l.phone_e164 = btrim(p_phone_e164)
      )
    END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.whatsapp_sender_link_revoke(uuid,text)',
    'app.whatsapp_my_links()',
    'app.whatsapp_status()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_auth', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'auth.whatsapp_enqueue_media(text,text,text,text,text)',
    'auth.whatsapp_claim_pending_media(integer)',
    'auth.whatsapp_complete_pending_media(text)',
    'auth.whatsapp_fail_pending_media(text,text,boolean)',
    'auth.whatsapp_has_any_link(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
