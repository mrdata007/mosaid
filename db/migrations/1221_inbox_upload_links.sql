-- 1221: W5-5c — Per-company public upload links for the Boîte de réception.
-- REVIEW STOP: SECURITY - second review (public unauthenticated upload entry, HMAC tokens, daily caps).
--
-- 1. Permission inbox.manage (requires inbox.view; template: admin; owner has all via is_owner).
-- 2. companies.inbox_public boolean NOT NULL DEFAULT false + owner switch app.set_company_inbox_public
--    and status reader app.inbox_public_status (pattern of 0790_install_app_switch.sql).
-- 3. public.inbox_upload_links: id, company_id, label, partner_type, partner_id, version, expires_at
--    (+30 days default), revoked_at, max_files_per_day (30), max_bytes_per_day (50 MB), use_count,
--    last_used_at, created_by, created_at. Audited (audit_row trigger), RLS enabled.
--    No secret is stored: token = base64url(id) + '.' + HMAC-SHA256(INBOX_LINK_SECRET, id | version).
--    Rotate increments version (invalidating prior tokens).
-- 4. FK from inbox_items (company_id, upload_link_id) -> inbox_upload_links (company_id, id).
-- 5. Company-side functions (app_user, inbox.manage, AI wall):
--    app.inbox_links_list, app.inbox_links_create, app.inbox_links_rotate, app.inbox_links_revoke.
-- 6. Public upload route functions (schema auth, app_auth only, never app_user):
--    auth.inbox_public_link_get, auth.inbox_public_upload_key, auth.inbox_public_submit.

-- ---------------------------------------------------------------------------------------------
-- 1. Permission and per-company switch
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('inbox.manage', '{inbox.view}', false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'inbox.manage')
ON CONFLICT DO NOTHING;

ALTER TABLE public.companies ADD COLUMN inbox_public boolean NOT NULL DEFAULT false;
GRANT SELECT (inbox_public) ON public.companies TO app_user;

CREATE FUNCTION app.set_company_inbox_public(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app._payroll_wall();
    v_company := app.require_owner();
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies
       SET inbox_public = p_on
     WHERE id = v_company AND inbox_public IS DISTINCT FROM p_on;
    RETURN p_on;
  END
  $$;

CREATE FUNCTION app.inbox_public_status()
  RETURNS TABLE ("on" boolean, is_owner boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT c.inbox_public, app.is_owner()
        FROM public.companies c
       WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Table: public.inbox_upload_links
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.inbox_upload_links (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  label             text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 120),
  partner_type      text CHECK (partner_type IN ('supplier', 'customer')),
  partner_id        uuid,
  version           integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  expires_at        timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  revoked_at        timestamptz,
  max_files_per_day integer NOT NULL DEFAULT 30 CHECK (max_files_per_day BETWEEN 1 AND 500),
  max_bytes_per_day bigint NOT NULL DEFAULT 52428800 CHECK (max_bytes_per_day BETWEEN 1048576 AND 1073741824),
  use_count         integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  last_used_at      timestamptz,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id),
  CHECK ((partner_type IS NULL) = (partner_id IS NULL))
);

CREATE INDEX inbox_upload_links_company_idx ON public.inbox_upload_links (company_id, created_at DESC);
ALTER TABLE public.inbox_upload_links OWNER TO app_owner;
ALTER TABLE public.inbox_upload_links ENABLE ROW LEVEL SECURITY;

CREATE POLICY inbox_upload_links_select ON public.inbox_upload_links FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('inbox.manage'))
         AND NOT (SELECT app._payroll_ai_channel()));
GRANT SELECT ON public.inbox_upload_links TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.inbox_upload_links
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_upload_link_fk
  FOREIGN KEY (company_id, upload_link_id) REFERENCES public.inbox_upload_links (company_id, id);

-- ---------------------------------------------------------------------------------------------
-- 3. Company-side link management (inbox.manage, no AI channel)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._inbox_link_json(l public.inbox_upload_links) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', l.id,
      'label', l.label,
      'partnerType', l.partner_type,
      'partnerId', l.partner_id,
      'partnerName', CASE
        WHEN l.partner_type = 'supplier' THEN (SELECT s.name FROM public.suppliers s WHERE s.company_id = l.company_id AND s.id = l.partner_id)
        WHEN l.partner_type = 'customer' THEN (SELECT c.name FROM public.customers c WHERE c.company_id = l.company_id AND c.id = l.partner_id)
        ELSE NULL END,
      'version', l.version,
      'expiresAt', l.expires_at,
      'expiresAtLocal', app.casablanca_local(l.expires_at),
      'revokedAt', l.revoked_at,
      'revokedAtLocal', CASE WHEN l.revoked_at IS NULL THEN NULL ELSE app.casablanca_local(l.revoked_at) END,
      'maxFilesPerDay', l.max_files_per_day,
      'maxBytesPerDay', l.max_bytes_per_day,
      'useCount', l.use_count,
      'lastUsedAtLocal', CASE WHEN l.last_used_at IS NULL THEN NULL ELSE app.casablanca_local(l.last_used_at) END,
      'createdAtLocal', app.casablanca_local(l.created_at),
      'active', (l.revoked_at IS NULL AND l.expires_at > now())
    )
  $$;

CREATE FUNCTION app.inbox_links_list() RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.manage');
    RETURN QUERY
      SELECT app._inbox_link_json(l)
        FROM public.inbox_upload_links l
       WHERE l.company_id = app.current_company_id()
       ORDER BY (l.revoked_at IS NULL AND l.expires_at > now()) DESC, l.created_at DESC, l.id
       LIMIT 200;
  END
  $$;

CREATE FUNCTION app.inbox_links_create(
  p_label text,
  p_partner_type text,
  p_partner_id uuid,
  p_expires_days integer,
  p_max_files_per_day integer,
  p_max_bytes_per_day bigint
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_label text := btrim(coalesce(p_label, ''));
    v_days integer := coalesce(p_expires_days, 30);
    v_max_files integer := coalesce(p_max_files_per_day, 30);
    v_max_bytes bigint := coalesce(p_max_bytes_per_day, 52428800);
    r public.inbox_upload_links%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.manage');
    c := app.current_company_id();
    IF length(v_label) < 1 OR length(v_label) > 120 OR v_label ~ '[\x00-\x1f]'
       OR v_days < 1 OR v_days > 365
       OR v_max_files < 1 OR v_max_files > 500
       OR v_max_bytes < 1048576 OR v_max_bytes > 1073741824
       OR ((p_partner_type IS NULL) <> (p_partner_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_partner_type IS NOT NULL THEN
      IF p_partner_type = 'supplier' THEN
        IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = c AND s.id = p_partner_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      ELSIF p_partner_type = 'customer' THEN
        IF NOT EXISTS (SELECT 1 FROM public.customers cu WHERE cu.company_id = c AND cu.id = p_partner_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END IF;
    -- Limit active links per company to prevent abuse.
    IF (SELECT count(*) FROM public.inbox_upload_links l WHERE l.company_id = c AND l.revoked_at IS NULL AND l.expires_at > now()) >= 50 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    INSERT INTO public.inbox_upload_links (
      company_id, label, partner_type, partner_id, version, expires_at,
      max_files_per_day, max_bytes_per_day, created_by
    ) VALUES (
      c, v_label, p_partner_type, p_partner_id, 1, now() + make_interval(days => v_days),
      v_max_files, v_max_bytes, app.current_user_id()
    )
    RETURNING * INTO r;
    RETURN app._inbox_link_json(r);
  END
  $$;

CREATE FUNCTION app.inbox_links_rotate(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_upload_links%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.manage');
    IF p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_upload_links l
     WHERE l.company_id = app.current_company_id() AND l.id = p_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.inbox_upload_links
       SET version = version + 1,
           expires_at = greatest(expires_at, now() + interval '30 days')
     WHERE id = r.id
     RETURNING * INTO r;
    RETURN app._inbox_link_json(r);
  END
  $$;

CREATE FUNCTION app.inbox_links_revoke(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_upload_links%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.manage');
    IF p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_upload_links l
     WHERE l.company_id = app.current_company_id() AND l.id = p_id
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.revoked_at IS NULL THEN
      UPDATE public.inbox_upload_links SET revoked_at = now() WHERE id = r.id;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Public endpoint helpers (schema auth: app_auth only, never app_user)
-- ---------------------------------------------------------------------------------------------

-- Returns minimal public metadata for GET /v1/public/inbox-upload/:token (display name + label only).
CREATE FUNCTION auth.inbox_public_link_get(p_link_id uuid)
  RETURNS TABLE (
    company_id uuid,
    company_name text,
    link_id uuid,
    label text,
    version integer,
    expires_at timestamptz,
    revoked_at timestamptz,
    max_files_per_day integer,
    max_bytes_per_day bigint,
    inbox_public boolean,
    plan_writable boolean
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    IF p_link_id IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT l.company_id,
             c.name,
             l.id,
             l.label,
             l.version,
             l.expires_at,
             l.revoked_at,
             l.max_files_per_day,
             l.max_bytes_per_day,
             c.inbox_public,
             (app._plan_access(c.plan_state, c.trial_ends_on, app._casablanca_day(now())) = 'full')
        FROM public.inbox_upload_links l
        JOIN public.companies c ON c.id = l.company_id
       WHERE l.id = p_link_id;
  END
  $$;

-- Active data key for encrypting a public inbox file (inserts candidate if company has none).
CREATE FUNCTION auth.inbox_public_upload_key(p_company_id uuid, p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_actor uuid;
  BEGIN
    IF p_company_id IS NULL OR p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id AND c.inbox_public) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT m.user_id INTO v_actor
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = p_company_id AND m.active AND u.active
     ORDER BY m.user_id
     LIMIT 1;
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- company_file_keys has FORCE ROW LEVEL SECURITY scoped to app.current_company_id().
    PERFORM set_config('app.company_id', p_company_id::text, true),
            set_config('app.user_id', v_actor::text, true),
            set_config('app.device_id', '', true);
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

-- Atomically validates link, checks per-link & per-company daily caps, registers encrypted file,
-- checks SHA-256 duplicate, creates external inbox_items row, and updates link usage counters.
CREATE FUNCTION auth.inbox_public_submit(
  p_link_id uuid,
  p_link_version integer,
  p_file_id uuid,
  p_mime text,
  p_bytes integer,
  p_sha256 text,
  p_key_id uuid,
  p_note text,
  p_external_sender jsonb
) RETURNS TABLE (item_id uuid, company_id uuid, duplicate_of uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    l public.inbox_upload_links%ROWTYPE;
    co public.companies%ROWTYPE;
    v_note text := nullif(btrim(p_note), '');
    v_link_n integer;
    v_link_bytes bigint;
    v_co_n integer;
    v_co_bytes bigint;
    v_dup uuid;
    v_item uuid;
    v_actor uuid;
  BEGIN
    IF p_link_id IS NULL OR p_link_version IS NULL OR p_file_id IS NULL
       OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880
       OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_key_id IS NULL
       OR p_external_sender IS NULL OR jsonb_typeof(p_external_sender) <> 'object'
       OR (v_note IS NOT NULL AND (length(v_note) > 2000 OR v_note ~ '[\x01-\x08\x0b\x0c\x0e-\x1f]')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    SELECT * INTO l FROM public.inbox_upload_links x WHERE x.id = p_link_id FOR UPDATE;
    IF NOT FOUND OR l.version <> p_link_version OR l.revoked_at IS NOT NULL OR l.expires_at <= now() THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT * INTO co FROM public.companies x WHERE x.id = l.company_id;
    IF NOT FOUND OR NOT co.inbox_public THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._plan_access(co.plan_state, co.trial_ends_on, app._casablanca_day(now())) = 'blocked' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;
    IF app._plan_access(co.plan_state, co.trial_ends_on, app._casablanca_day(now())) <> 'full' THEN
      RAISE EXCEPTION 'account_read_only';
    END IF;

    SELECT m.user_id INTO v_actor
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = l.company_id AND m.active AND u.active
     ORDER BY m.user_id
     LIMIT 1;
    IF v_actor IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    PERFORM set_config('app.company_id', l.company_id::text, true),
            set_config('app.user_id', v_actor::text, true),
            set_config('app.device_id', '', true);
    IF NOT EXISTS (SELECT 1 FROM public.company_file_keys k WHERE k.company_id = l.company_id AND k.id = p_key_id AND k.retired_at IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Clear user_id so audit rows for the external submission carry NULL user_id (never attributed to an owner).
    PERFORM set_config('app.user_id', '', true);

    -- Per-company quota lock (shared with register_file / register_inbox_file).
    PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(l.company_id::text));

    -- Per-link daily caps (files and bytes in the last 24 hours).
    SELECT count(*)::integer, coalesce(sum(fl.bytes), 0)::bigint
      INTO v_link_n, v_link_bytes
      FROM public.inbox_items i
      JOIN public.inbox_item_files x ON x.company_id = i.company_id AND x.item_id = i.id
      JOIN public.files fl ON fl.company_id = x.company_id AND fl.id = x.file_id
     WHERE i.company_id = l.company_id
       AND i.upload_link_id = l.id
       AND i.received_at > now() - interval '24 hours';
    IF v_link_n >= l.max_files_per_day OR v_link_bytes + p_bytes > l.max_bytes_per_day THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    -- Per-company daily caps (500 non-Drive files, 1 GiB / 24h).
    SELECT count(*)::integer, coalesce(sum(fl.bytes), 0)::bigint
      INTO v_co_n, v_co_bytes
      FROM public.files fl
     WHERE fl.company_id = l.company_id
       AND fl.created_at > now() - interval '24 hours'
       AND fl.kind <> 'drive';
    IF v_co_n >= 500 OR v_co_bytes + p_bytes > 1073741824 THEN
      RAISE EXCEPTION 'quota_exceeded';
    END IF;

    INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
      VALUES (p_file_id, l.company_id, 'inbox', p_mime, p_bytes, p_sha256, NULL, 'aesgcm-v1', p_key_id);

    -- SHA-256 duplicate check against open non-rejected, non-binned items of this company.
    SELECT i2.id INTO v_dup
      FROM public.files f2
      JOIN public.inbox_item_files x ON x.company_id = f2.company_id AND x.file_id = f2.id
      JOIN public.inbox_items i2 ON i2.company_id = x.company_id AND i2.id = x.item_id
     WHERE f2.company_id = l.company_id
       AND f2.sha256 = p_sha256
       AND f2.kind = 'inbox'
       AND f2.id <> p_file_id
       AND i2.status <> 'rejected'
       AND i2.binned_at IS NULL
     ORDER BY i2.received_at
     LIMIT 1;

    INSERT INTO public.inbox_items (
      company_id, channel, sender_user_id, external, external_sender, upload_link_id,
      note, client_event_id, status, check_reason, duplicate_of, next_attempt_at
    ) VALUES (
      l.company_id, 'upload_link', NULL, true, p_external_sender, l.id,
      v_note, gen_random_uuid(),
      CASE WHEN v_dup IS NULL THEN 'received' ELSE 'needs_check' END,
      CASE WHEN v_dup IS NULL THEN NULL ELSE 'duplicate' END,
      v_dup,
      CASE WHEN v_dup IS NULL THEN now() ELSE NULL END
    )
    RETURNING id INTO v_item;

    INSERT INTO public.inbox_item_files (company_id, item_id, file_id, page_no)
      VALUES (l.company_id, v_item, p_file_id, 1);

    UPDATE public.inbox_upload_links
       SET use_count = use_count + 1,
           last_used_at = now()
     WHERE id = l.id;

    RETURN QUERY SELECT v_item, l.company_id, v_dup;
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
    'app._inbox_link_json(public.inbox_upload_links)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.set_company_inbox_public(boolean)',
    'app.inbox_public_status()',
    'app.inbox_links_list()',
    'app.inbox_links_create(text,text,uuid,integer,integer,bigint)',
    'app.inbox_links_rotate(uuid)',
    'app.inbox_links_revoke(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'auth.inbox_public_link_get(uuid)',
    'auth.inbox_public_upload_key(uuid,uuid,text)',
    'auth.inbox_public_submit(uuid,integer,uuid,text,integer,text,uuid,text,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
