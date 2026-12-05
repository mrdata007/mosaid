-- 1390: paid subscriptions, part 1: the access rule (ships AFTER the release; Ali's rules of 2026-12-05).
--
-- Rules:
--   * A company pays quarterly in advance by bank transfer to RISMA (yearly = 10 months paid for 12).
--   * companies.paid_until = the LAST DAY paid (inclusive), a Casablanca date. NULL = no subscription: the old
--     behaviour, nothing changes for a company that is 'active' by hand (pilots, free accounts).
--   * companies.grace_until = the LAST DAY OF FULL ACCESS = paid_until + 10 days of grace (staff may push it
--     later: « Prolonger la grâce »). Both are NULL together (CHECK).
--   * After grace_until: READ-ONLY for 30 days, exactly like a trial that has ended, then BLOCKED, exactly like a
--     trial after its read-only window. Data is always kept; nothing is deleted.
--     Timeline for paid_until = D: D (paid) -> D+1..D+10 grace (full) -> D+11..D+40 read-only -> D+41 blocked.
--   * ONE access function: app._plan_access(state, trial_ends_on, today, grace_until). Trial rule is unchanged
--     (1350: trial_ends_on is the first read-only day, 30 days read-only, then blocked). A fourth argument is now
--     required (no default): every caller was restated below so none can silently ignore a paid company.
--
-- Callers restated here (each from its latest definition, only the extra argument changes):
--   app.plan_status (0060), app._job_access_ok (1351), finance._as_owner (0708), auth.inbox_public_link_get and
--   auth.inbox_public_submit (1221), portal._verify_session (1252), portal.enabled (1250),
--   staff._company_status (0206), staff.companies_list (0423) and staff.company_get (1370).

ALTER TABLE public.companies ADD COLUMN paid_until date;
ALTER TABLE public.companies ADD COLUMN grace_until date;
ALTER TABLE public.companies ADD CONSTRAINT companies_paid_dates
  CHECK ((paid_until IS NULL) = (grace_until IS NULL) AND (grace_until IS NULL OR grace_until >= paid_until));
-- No grant to app_user: the dates are read through app.plan_status / app.subscription_status (definer functions).

-- The one access rule. Pure.
DROP FUNCTION app._plan_access(app.plan_state, date, date);
CREATE FUNCTION app._plan_access(p_state app.plan_state, p_trial_ends_on date, p_today date, p_grace_until date) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE
             -- subscription: no dates = as before (full); else full to the last day of grace, 30 days read-only, then blocked
             WHEN p_state = 'active' AND p_grace_until IS NULL THEN 'full'
             WHEN p_state = 'active' AND p_today <= p_grace_until THEN 'full'
             WHEN p_state = 'active' AND p_today <= p_grace_until + 30 THEN 'read_only'
             -- trial (unchanged, 1350)
             WHEN p_state = 'trial' AND p_today < p_trial_ends_on THEN 'full'
             WHEN p_state = 'trial' AND p_today < p_trial_ends_on + 30 THEN 'read_only'
             ELSE 'blocked' END
  $$;
ALTER FUNCTION app._plan_access(app.plan_state, date, date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._plan_access(app.plan_state, date, date, date) FROM PUBLIC;

-- Restated from 0060 (plan_status): the access now sees grace_until.
CREATE OR REPLACE FUNCTION app.plan_status()
  RETURNS TABLE (state text, access text, is_owner boolean, trial_ends_on date, days_left integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_state app.plan_state;
    v_end date;
    v_grace date;
    v_today date := app._casablanca_day(now());
    v_owner boolean;
  BEGIN
    PERFORM app.require_member();
    SELECT c.plan_state, c.trial_ends_on, c.grace_until INTO v_state, v_end, v_grace FROM public.companies c WHERE c.id = app.current_company_id();
    IF v_state IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    v_owner := app.is_owner();
    RETURN QUERY SELECT v_state::text,
                        app._plan_access(v_state, v_end, v_today, v_grace),
                        v_owner,
                        CASE WHEN v_owner THEN v_end END,
                        CASE WHEN v_owner AND v_state = 'trial' THEN (v_end - v_today) END;
  END
  $$;

-- Restated from 1351 (_job_access_ok).
CREATE OR REPLACE FUNCTION app._job_access_ok(p_company uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, app AS $$
    SELECT coalesce((SELECT app._plan_access(c.plan_state, c.trial_ends_on, app._casablanca_day(now()), c.grace_until) = 'full'
                       FROM public.companies c WHERE c.id = p_company), false)
  $$;


-- Restated from 0708_finance_letter_engine.sql
CREATE OR REPLACE FUNCTION finance._as_owner(p_company uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = finance, app, public, pg_temp
  AS $$
  DECLARE
    v_s      public.finance_agent_settings%ROWTYPE;
    v_c      public.companies%ROWTYPE;
    v_access text;
    v_reason text;
  BEGIN
    SELECT * INTO v_s FROM public.finance_agent_settings s WHERE s.company_id = p_company FOR UPDATE;
    IF NOT FOUND OR NOT v_s.enabled OR v_s.enabled_by IS NULL OR v_s.paused_at IS NOT NULL THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_c FROM public.companies c WHERE c.id = p_company;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_access := app._plan_access(v_c.plan_state, v_c.trial_ends_on, app.today(), v_c.grace_until);
    IF v_access <> 'full' THEN
      v_reason := CASE WHEN v_access = 'read_only' THEN 'plan_read_only' ELSE 'plan_blocked' END;
    ELSIF NOT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company AND m.user_id = v_s.enabled_by
         AND m.active AND u.active AND NOT u.is_shop_account AND r.active AND r.is_owner
    ) THEN
      v_reason := 'owner_lost_rights';
    END IF;

    PERFORM set_config('app.company_id', p_company::text, true),
            set_config('app.user_id', v_s.enabled_by::text, true),
            set_config('app.device_id', '', true),
            set_config('app.finance_acting_for', v_s.enabled_by::text, true);

    IF v_reason IS NOT NULL THEN
      UPDATE public.finance_agent_settings
         SET paused_at = coalesce(paused_at, now()),
             paused_reason = v_reason,
             updated_at = now()
       WHERE company_id = p_company;
      RETURN NULL;
    END IF;

    RETURN v_s.enabled_by;
  END
  $$;

-- Restated from 1221_inbox_upload_links.sql
CREATE OR REPLACE FUNCTION auth.inbox_public_link_get(p_link_id uuid)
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
             (app._plan_access(c.plan_state, c.trial_ends_on, app._casablanca_day(now()), c.grace_until) = 'full')
        FROM public.inbox_upload_links l
        JOIN public.companies c ON c.id = l.company_id
       WHERE l.id = p_link_id;
  END
  $$;

-- Restated from 1221_inbox_upload_links.sql
CREATE OR REPLACE FUNCTION auth.inbox_public_submit(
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
    IF app._plan_access(co.plan_state, co.trial_ends_on, app._casablanca_day(now()), co.grace_until) = 'blocked' THEN
      RAISE EXCEPTION 'account_blocked';
    END IF;
    IF app._plan_access(co.plan_state, co.trial_ends_on, app._casablanca_day(now()), co.grace_until) <> 'full' THEN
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

-- Restated from 1252_portal_auth.sql
CREATE OR REPLACE FUNCTION portal._verify_session(p_token_hash text)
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
           co.grace_until,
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
       OR app._plan_access(v_rec.plan_state, v_rec.trial_ends_on, app._casablanca_day(now()), v_rec.grace_until) = 'blocked' THEN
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

-- Restated from 1250_portal_schema_and_role.sql
CREATE OR REPLACE FUNCTION portal.enabled(p_company_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v_on boolean;
    v_state app.plan_state;
    v_end date;
    v_grace date;
  BEGIN
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_company_id IS NULL THEN
      RETURN false;
    END IF;
    SELECT (c.customer_portal AND t.customer_portal), c.plan_state, c.trial_ends_on, c.grace_until
      INTO v_on, v_state, v_end, v_grace
      FROM public.companies c
      JOIN public.plan_tiers t ON t.code = c.plan_tier
     WHERE c.id = p_company_id;
    IF NOT FOUND OR NOT coalesce(v_on, false) THEN
      RETURN false;
    END IF;
    -- read_only stays readable; blocked makes the portal unavailable.
    RETURN app._plan_access(v_state, v_end, app._casablanca_day(now()), v_grace) <> 'blocked';
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- Staff side: status mapping, companies list and company page (restated from 0206 / 0423).
-- ---------------------------------------------------------------------------------------------

-- Restated from 0206 with the grace date. active + full = 'active'; an active company past its grace shows
-- 'read_only' / 'blocked' like a trial that ended; locked stays 'locked'.
DROP FUNCTION staff._company_status(app.plan_state, date);
CREATE FUNCTION staff._company_status(p_state app.plan_state, p_trial_ends_on date, p_grace_until date) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE
             WHEN p_state = 'locked' THEN 'locked'
             ELSE CASE app._plan_access(p_state, p_trial_ends_on, app._casablanca_day(now()), p_grace_until)
                    WHEN 'full' THEN CASE WHEN p_state = 'active' THEN 'active' ELSE 'trial' END
                    WHEN 'read_only' THEN 'read_only'
                    ELSE 'blocked'
                  END
           END
  $$;
ALTER FUNCTION staff._company_status(app.plan_state, date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._company_status(app.plan_state, date, date) FROM PUBLIC;

-- Billing flag of a paid company, from its paid_until: 'overdue' = paid_until is past; 'due_soon' = ends in 10 days
-- or less; else null. Only an active company with a subscription (paid_until) has one.
CREATE FUNCTION staff._billing(p_state app.plan_state, p_paid_until date, p_today date) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog
  AS $$
    SELECT CASE
             WHEN p_state <> 'active' OR p_paid_until IS NULL THEN NULL
             WHEN p_today > p_paid_until THEN 'overdue'
             WHEN p_paid_until - p_today <= 10 THEN 'due_soon'
             ELSE NULL
           END
  $$;
ALTER FUNCTION staff._billing(app.plan_state, date, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff._billing(app.plan_state, date, date) FROM PUBLIC;

-- Restated from 0423: + paid_until, grace_until, billing; the status filter also takes 'overdue' and 'due_soon'.
DROP FUNCTION staff.companies_list(text, text, text, integer);
CREATE FUNCTION staff.companies_list(p_token_hash text, p_search text, p_status text, p_page integer)
  RETURNS TABLE (id uuid, name text, plan_state text, plan_tier text, access text, status text, trial_ends_on date, sectors text[],
                 construction_pack boolean, created_at timestamptz, active_users integer, max_logins integer, active_logins integer,
                 monthly_ai_docs integer, extra_ai_docs integer, used_ai_docs integer, last_activity_day date,
                 bytes_used bigint, quota_bytes bigint, paid_until date, grace_until date, billing text, total bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    pg integer := coalesce(p_page, 1);
    q text := nullif(btrim(coalesce(p_search, '')), '');
    today date := app._casablanca_day(now());
  BEGIN
    IF pg < 1 OR pg > 10000 OR length(coalesce(q, '')) > 100
       OR (p_status IS NOT NULL AND p_status NOT IN ('trial', 'read_only', 'blocked', 'active', 'locked', 'overdue', 'due_soon')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      WITH base AS (
        SELECT c.id, c.name, c.plan_state, c.plan_tier, t.max_logins, t.monthly_ai_docs, t.extra_pack_docs, c.trial_ends_on, c.construction_pack, c.created_at,
               c.paid_until, c.grace_until,
               staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until) AS status,
               staff._billing(c.plan_state, c.paid_until, today) AS billing
          FROM public.companies c
          JOIN public.plan_tiers t ON t.code = c.plan_tier
         WHERE (q IS NULL OR strpos(lower(c.name), lower(q)) > 0)
      )
      SELECT b.id, b.name, b.plan_state::text, b.plan_tier, app._plan_access(b.plan_state, b.trial_ends_on, today, b.grace_until), b.status, b.trial_ends_on,
             coalesce((SELECT array_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = b.id), ARRAY[]::text[]),
             b.construction_pack, b.created_at,
             (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
               WHERE m.company_id = b.id AND m.active AND u.active),
             b.max_logins,
             app._plan_active_logins(b.id),
             b.monthly_ai_docs,
             (app._plan_extra_ai_packs(b.id) * b.extra_pack_docs)::integer,
             app._plan_used_ai_docs(b.id),
             (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = b.id),
             coalesce(st.bytes_used, 0)::bigint, coalesce(st.quota_bytes, 1073741824)::bigint,
             b.paid_until, b.grace_until, b.billing,
             count(*) OVER ()
        FROM base b
        LEFT JOIN public.company_storage st ON st.company_id = b.id
       WHERE p_status IS NULL
          OR (p_status IN ('overdue', 'due_soon') AND b.billing = p_status)
          OR (p_status NOT IN ('overdue', 'due_soon') AND b.status = p_status)
       ORDER BY b.created_at DESC, b.id
       LIMIT 50 OFFSET (pg - 1) * 50;
  END
  $$;
ALTER FUNCTION staff.companies_list(text, text, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.companies_list(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.companies_list(text, text, text, integer) TO app_staff;

-- Restated from 1370 (itself 0423 + industries): + paidUntil, graceUntil, billing.
CREATE OR REPLACE FUNCTION staff.company_get(p_token_hash text, p_company uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
    c public.companies;
    t public.plan_tiers;
    v_extra_packs integer;
    today date := app._casablanca_day(now());
  BEGIN
    SELECT * INTO c FROM public.companies x WHERE x.id = p_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO t FROM public.plan_tiers x WHERE x.code = c.plan_tier;
    v_extra_packs := app._plan_extra_ai_packs(c.id);
    RETURN jsonb_build_object(
      'id', c.id,
      'name', c.name,
      'planState', c.plan_state::text,
      'planTier', c.plan_tier,
      'maxLogins', t.max_logins,
      'activeLogins', app._plan_active_logins(c.id),
      'monthlyAiDocs', t.monthly_ai_docs,
      'extraAiDocs', v_extra_packs * t.extra_pack_docs,
      'usedAiDocs', app._plan_used_ai_docs(c.id),
      'access', app._plan_access(c.plan_state, c.trial_ends_on, today, c.grace_until),
      'status', staff._company_status(c.plan_state, c.trial_ends_on, c.grace_until),
      'trialEndsOn', c.trial_ends_on,
      'paidUntil', c.paid_until,
      'graceUntil', c.grace_until,
      'billing', staff._billing(c.plan_state, c.paid_until, today),
      'sectors', coalesce((SELECT jsonb_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = c.id), '[]'::jsonb),
      -- 1370: what the owner said the company does (read only; codes only, never the free text), next to the staff sectors.
      'industries', coalesce((SELECT jsonb_agg(jsonb_build_object('industry', x.industry, 'primary', x.is_primary)
                                               ORDER BY x.is_primary DESC, x.industry)
                                FROM public.company_industries x WHERE x.company_id = c.id), '[]'::jsonb),
      'constructionPack', c.construction_pack,
      'createdAt', c.created_at,
      'activeUsers', (SELECT count(*)::integer FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                       WHERE m.company_id = c.id AND m.active AND u.active),
      'lastActivityDay', (SELECT app._casablanca_day(max(x.created_at)) FROM auth.sessions x WHERE x.company_id = c.id),
      'bytesUsed', coalesce((SELECT st.bytes_used FROM public.company_storage st WHERE st.company_id = c.id), 0),
      'quotaBytes', coalesce((SELECT st.quota_bytes FROM public.company_storage st WHERE st.company_id = c.id), 1073741824),
      'planEvents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('at', e.at, 'fromState', e.from_state::text, 'toState', e.to_state::text,
                                            'trialEndsOn', e.trial_ends_on, 'note', e.note) ORDER BY e.at DESC, e.id)
          FROM (SELECT * FROM public.company_plan_events y WHERE y.company_id = c.id ORDER BY y.at DESC, y.id LIMIT 50) e), '[]'::jsonb),
      'people', coalesce((
        SELECT jsonb_agg(jsonb_build_object('userId', p.user_id, 'kind', p.kind, 'name', p.display_name,
                                            'phoneMasked', staff._mask_phone(p.phone)))
          FROM staff._company_people(c.id) p), '[]'::jsonb),
      'aiSwitches', coalesce((
        SELECT jsonb_agg(jsonb_build_object('docType', a.doc_type, 'sector', a.sector, 'enabled', a.enabled, 'model', a.model,
                                            'packVersion', a.pack_version, 'setAt', a.set_at) ORDER BY a.doc_type)
          FROM public.ai_doc_switches a WHERE a.company_id = c.id), '[]'::jsonb),
      'aiBudget', jsonb_build_object('limitMicroUsd', app._ai_limit(c.id), 'monthSpentMicroUsd', app._ai_spent(c.id))
    );
  END
  $$;
