-- 0202: automatic e-mails, part 2 (design docs/superpowers/specs/2026-11-20-email-notifications-design.md
-- §5). REVIEW STOP: a new role, per-person rows, a log of e-mails sent to customers.
--
-- 1. Role app_mailer (NOLOGIN, NOBYPASSRLS): the send-notifications job's role. It gets EXECUTE on the
--    definer functions of 0203 / 0204 and nothing else (no table privilege). Its login erp_mailer is made
--    by hand with deploy/mailer-login.sql when Ali switches the e-mails on.
-- 2. mail_settings (one row per company, made on the first change): master switch, one switch per e-mail,
--    daily cap (1 … 5000, default 200). Everything off by default. Owner only (read and write). Audited.
-- 3. mail_member_prefs (one row per member, made on the first change): the person's Marchés digest and
--    owner summary (both off by default) and the time of their last Marchés digest (the M1 cursor, moved
--    by the job only). Each person reads and writes their own. Audited.
-- 4. mail_outbox: one row per e-mail per period. UNIQUE (company, kind, recipient, period_key) is what
--    makes "once only" true. It never stores an e-mail address or a text: the address is read when the
--    e-mail is sent. Written only by the job's functions (0203); read by the owner through
--    app.mail_outbox_list. Not audited row by row (it IS the log).
-- Reads / writes through the functions below; app_user has SELECT only, under RLS.
--
-- Error codes: forbidden_role, not_member, invalid_input.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_mailer') THEN
    CREATE ROLE app_mailer NOLOGIN NOBYPASSRLS;
  END IF;
END $$;
GRANT USAGE ON SCHEMA app TO app_mailer;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.mail_settings (
  company_id  uuid PRIMARY KEY REFERENCES public.companies (id),
  master_on   boolean NOT NULL DEFAULT false,
  c1_on       boolean NOT NULL DEFAULT false,
  c2_on       boolean NOT NULL DEFAULT false,
  c3_on       boolean NOT NULL DEFAULT false,
  i1_on       boolean NOT NULL DEFAULT false,
  m1_on       boolean NOT NULL DEFAULT false,
  m2_on       boolean NOT NULL DEFAULT false,
  daily_cap   integer NOT NULL DEFAULT 200 CHECK (daily_cap BETWEEN 1 AND 5000),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  uuid
);

CREATE TABLE public.mail_member_prefs (
  company_id     uuid NOT NULL,
  user_id        uuid NOT NULL,
  marches_digest boolean NOT NULL DEFAULT false,
  owner_summary  boolean NOT NULL DEFAULT false,
  last_m1_at     timestamptz,
  PRIMARY KEY (company_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.mail_outbox (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  kind           text NOT NULL CHECK (kind IN ('c1_reminder', 'c2_quote', 'c3_statement', 'i1_owner', 'm1_new', 'm2_deadlines')),
  recipient_kind text NOT NULL CHECK (recipient_kind IN ('customer', 'member')),
  recipient_id   uuid NOT NULL,
  period_key     text NOT NULL CHECK (length(period_key) BETWEEN 1 AND 80),
  status         text NOT NULL CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'unknown', 'skipped_optout', 'skipped_max', 'preview')),
  attempts       integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  error_code     text CHECK (error_code IS NULL OR length(error_code) <= 80),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz,
  UNIQUE (company_id, kind, recipient_id, period_key)
);
CREATE INDEX mail_outbox_company_created_idx ON public.mail_outbox (company_id, created_at DESC);
CREATE INDEX mail_outbox_company_sent_idx ON public.mail_outbox (company_id, sent_at) WHERE sent_at IS NOT NULL;
CREATE INDEX mail_outbox_recipient_idx ON public.mail_outbox (company_id, recipient_id, kind);

ALTER TABLE public.mail_settings OWNER TO app_owner;
ALTER TABLE public.mail_member_prefs OWNER TO app_owner;
ALTER TABLE public.mail_outbox OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.mail_settings
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.mail_member_prefs
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id', 'user_id');

ALTER TABLE public.mail_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_member_prefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mail_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY mail_settings_select ON public.mail_settings FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));
CREATE POLICY mail_member_prefs_select ON public.mail_member_prefs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
CREATE POLICY mail_outbox_select ON public.mail_outbox FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));

REVOKE ALL ON public.mail_settings, public.mail_member_prefs, public.mail_outbox FROM PUBLIC;
GRANT SELECT ON public.mail_settings, public.mail_member_prefs, public.mail_outbox TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Company switches (owner only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_settings_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    s public.mail_settings%ROWTYPE;
  BEGIN
    SELECT * INTO s FROM public.mail_settings WHERE company_id = c;
    RETURN jsonb_build_object(
      'masterOn', coalesce(s.master_on, false), 'c1On', coalesce(s.c1_on, false), 'c2On', coalesce(s.c2_on, false),
      'c3On', coalesce(s.c3_on, false), 'i1On', coalesce(s.i1_on, false), 'm1On', coalesce(s.m1_on, false),
      'm2On', coalesce(s.m2_on, false), 'dailyCap', coalesce(s.daily_cap, 200));
  END
  $$;

CREATE FUNCTION app.mail_settings_set(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.require_owner();
    k text;
    v_cap integer;
  BEGIN
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k = 'dailyCap' THEN
        IF jsonb_typeof(p_fields -> k) <> 'number' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
        v_cap := (p_fields ->> k)::numeric;
        IF v_cap::numeric <> (p_fields ->> k)::numeric OR v_cap NOT BETWEEN 1 AND 5000 THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSIF k IN ('masterOn', 'c1On', 'c2On', 'c3On', 'i1On', 'm1On', 'm2On') THEN
        IF jsonb_typeof(p_fields -> k) <> 'boolean' THEN
          RAISE EXCEPTION 'invalid_input';
        END IF;
      ELSE
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;
    INSERT INTO public.mail_settings (company_id) VALUES (c) ON CONFLICT (company_id) DO NOTHING;
    UPDATE public.mail_settings s
       SET master_on = coalesce((p_fields ->> 'masterOn')::boolean, s.master_on),
           c1_on = coalesce((p_fields ->> 'c1On')::boolean, s.c1_on),
           c2_on = coalesce((p_fields ->> 'c2On')::boolean, s.c2_on),
           c3_on = coalesce((p_fields ->> 'c3On')::boolean, s.c3_on),
           i1_on = coalesce((p_fields ->> 'i1On')::boolean, s.i1_on),
           m1_on = coalesce((p_fields ->> 'm1On')::boolean, s.m1_on),
           m2_on = coalesce((p_fields ->> 'm2On')::boolean, s.m2_on),
           daily_cap = coalesce(v_cap, s.daily_cap),
           updated_at = now(),
           updated_by = app.current_user_id()
     WHERE s.company_id = c;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. A member's own digests
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_prefs_get() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    p public.mail_member_prefs%ROWTYPE;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    SELECT * INTO p FROM public.mail_member_prefs WHERE company_id = c AND user_id = app.current_user_id();
    RETURN jsonb_build_object(
      'marchesDigest', coalesce(p.marches_digest, false), 'ownerSummary', coalesce(p.owner_summary, false),
      'canMarches', app.has_permission('tenders.view'), 'isOwner', app.is_owner());
  END
  $$;

CREATE FUNCTION app.mail_prefs_set(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    k text;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR k IN SELECT jsonb_object_keys(p_fields) LOOP
      IF k NOT IN ('marchesDigest', 'ownerSummary') OR jsonb_typeof(p_fields -> k) <> 'boolean' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;
    IF (p_fields ->> 'marchesDigest')::boolean AND NOT app.has_permission('tenders.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF (p_fields ->> 'ownerSummary')::boolean AND NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO public.mail_member_prefs (company_id, user_id) VALUES (c, u) ON CONFLICT (company_id, user_id) DO NOTHING;
    UPDATE public.mail_member_prefs p
       SET marches_digest = coalesce((p_fields ->> 'marchesDigest')::boolean, p.marches_digest),
           owner_summary = coalesce((p_fields ->> 'ownerSummary')::boolean, p.owner_summary)
     WHERE p.company_id = c AND p.user_id = u;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The outbox log (owner only; never an address; times also as Casablanca local text: the web never converts)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.mail_outbox_list(p_limit integer)
  RETURNS TABLE (id uuid, created_at timestamptz, kind text, recipient_kind text, recipient_name text, period_key text,
                 status text, attempts integer, error_code text, sent_at timestamptz, created_local text, sent_local text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.require_owner();
  BEGIN
    RETURN QUERY
      SELECT o.id, o.created_at, o.kind, o.recipient_kind,
             CASE o.recipient_kind WHEN 'customer' THEN cu.name ELSE us.display_name END,
             o.period_key, o.status, o.attempts, o.error_code, o.sent_at,
             app.casablanca_local(o.created_at), CASE WHEN o.sent_at IS NOT NULL THEN app.casablanca_local(o.sent_at) END
        FROM public.mail_outbox o
        LEFT JOIN public.customers cu ON o.recipient_kind = 'customer' AND cu.company_id = o.company_id AND cu.id = o.recipient_id
        LEFT JOIN public.users us ON o.recipient_kind = 'member' AND us.id = o.recipient_id
       WHERE o.company_id = c
       ORDER BY o.created_at DESC, o.id
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
  END
  $$;

ALTER FUNCTION app.mail_settings_get() OWNER TO app_owner;
ALTER FUNCTION app.mail_settings_set(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.mail_prefs_get() OWNER TO app_owner;
ALTER FUNCTION app.mail_prefs_set(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.mail_outbox_list(integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.mail_settings_get(), app.mail_settings_set(jsonb), app.mail_prefs_get(), app.mail_prefs_set(jsonb),
  app.mail_outbox_list(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mail_settings_get(), app.mail_settings_set(jsonb), app.mail_prefs_get(), app.mail_prefs_set(jsonb),
  app.mail_outbox_list(integer) TO app_user;
