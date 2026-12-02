-- 1130: in-app acceptance of Mosaid's documents (CGU, privacy, AI data, staff guidelines).
-- SECURITY / personal data - second review.
--
-- 1. terms_documents: the published texts. One row per (kind, version, language fr / ar): title (the block heading
--    and the full text's title), summary (2-3 lines on the acceptance screen), checkbox_label (the box the person
--    ticks), popup (ai_data only: the "Activer l'assistant IA ?" text), body (markdown), sha256 of everything shown
--    (title, summary, checkbox label, pop-up, body, joined by blank lines, UTF-8), who must accept it (required_for: 'owner' =
--    the company's owner only, 'member' = every person of the company), draft flag, published_at. Global (no
--    company): RLS on, no policy, no grant; read through the definer functions below. Immutable for every role
--    (the migration login included): a new text is a new version, never an edit. Published only by the migration
--    login (app.admin_publish_terms, the CLI api/src/cli/publish-terms.ts), both languages in one call.
--    Kinds: 'cgu', 'privacy', 'ai_data' (data sent outside Morocco for voice and AI; always owner-only),
--    'guidelines' (rules of use for the staff).
-- 2. terms_acceptances: append-only (no update, no delete, no truncate, for every role). One row per (company,
--    person, kind, version): the language read, the text's sha256, the device, a keyed hash of the IP (computed
--    by the API, never the IP itself), accepted_at. Company RLS: a person reads their own rows, the owner reads the
--    company's. Written only by app.terms_accept. Audited, IP hash and device masked.
-- 3. app._terms_ai_data_ok(company): the company's AI / voice wall (1131 wires it): true only when a current owner
--    of the company accepted the LATEST 'ai_data' version. No 'ai_data' text published yet -> false (AI, voice
--    names and connectors off for every company until one is published with the CLI). A new version turns AI and
--    voice off again until the owner accepts it. When the owner accepts and the wall opens, the company's inbox
--    items set aside as not_read 'ai_data_off' go back to the reading queue (app.terms_accept).
-- 4. Reads: app.terms_pending() (the sign-in gate: the latest version of each kind this person still has to
--    accept, both languages), app.terms_text(kind, version, lang), app.terms_overview() (Paramètres >
--    Documents acceptés). Write: app.terms_accept(kind, version, lang, sha256, ip_hash).
--    Nobody through an AI channel or a connector; the shop account (a device, not a person) has nothing to accept.
--
-- Error codes: invalid_input, not_found, not_member, forbidden_role, terms_outdated.

-- ---------------------------------------------------------------------------------------------
-- 1. The published texts
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.terms_documents (
  kind         text NOT NULL CHECK (kind IN ('cgu', 'privacy', 'ai_data', 'guidelines')),
  version      integer NOT NULL CHECK (version BETWEEN 1 AND 9999),
  lang         text NOT NULL CHECK (lang IN ('fr', 'ar')),
  title        text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  summary      text NOT NULL CHECK (length(btrim(summary)) BETWEEN 1 AND 600),
  checkbox_label text NOT NULL CHECK (length(btrim(checkbox_label)) BETWEEN 1 AND 300),
  popup        text CHECK (popup IS NULL OR length(btrim(popup)) BETWEEN 1 AND 400),
  body         text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 200000),
  body_sha256  text NOT NULL CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  required_for text NOT NULL CHECK (required_for IN ('owner', 'member')),
  draft        boolean NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, version, lang),
  CHECK (kind <> 'ai_data' OR required_for = 'owner'),
  CHECK ((kind = 'ai_data') = (popup IS NOT NULL))
);
ALTER TABLE public.terms_documents OWNER TO app_owner;
ALTER TABLE public.terms_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.terms_documents FROM PUBLIC, app_user;

-- The hash of everything a person is shown for one document in one language: title, summary, checkbox label,
-- pop-up (ai_data only), body; joined by blank lines.
CREATE FUNCTION app._terms_sha256(p_title text, p_summary text, p_checkbox text, p_popup text, p_body text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT encode(sha256(convert_to(p_title || E'\n\n' || p_summary || E'\n\n' || p_checkbox
                                    || coalesce(E'\n\n' || p_popup, '') || E'\n\n' || p_body, 'UTF8')), 'hex')
  $$;
ALTER FUNCTION app._terms_sha256(text, text, text, text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._terms_sha256(text, text, text, text, text) FROM PUBLIC;

-- The hash is always the database's own (whatever the insert says), and published_at is the insert's time.
CREATE FUNCTION app.tg_terms_documents_hash() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    NEW.body_sha256 := app._terms_sha256(NEW.title, NEW.summary, NEW.checkbox_label, NEW.popup, NEW.body);
    NEW.published_at := now();
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_terms_documents_hash() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_terms_documents_hash() FROM PUBLIC;

CREATE TRIGGER terms_documents_hash BEFORE INSERT ON public.terms_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_terms_documents_hash();
CREATE TRIGGER terms_documents_immutable BEFORE UPDATE OR DELETE ON public.terms_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER terms_documents_no_truncate BEFORE TRUNCATE ON public.terms_documents
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- ---------------------------------------------------------------------------------------------
-- 2. The acceptances
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.terms_acceptances (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL,
  kind        text NOT NULL,
  version     integer NOT NULL,
  lang        text NOT NULL,
  text_sha256 text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  device_id   uuid,
  ip_hash     text CHECK (ip_hash IS NULL OR ip_hash ~ '^[0-9a-f]{64}$'),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, id),
  UNIQUE (company_id, user_id, kind, version),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (kind, version, lang) REFERENCES public.terms_documents (kind, version, lang)
);
CREATE INDEX terms_acceptances_kind ON public.terms_acceptances (company_id, kind, version);
ALTER TABLE public.terms_acceptances OWNER TO app_owner;
ALTER TABLE public.terms_acceptances ENABLE ROW LEVEL SECURITY;
CREATE POLICY terms_acceptances_select ON public.terms_acceptances FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (user_id = (SELECT app.current_user_id()) OR (SELECT app.is_owner())));
REVOKE ALL ON public.terms_acceptances FROM PUBLIC, app_user;
-- Read through the definer functions; a direct SELECT (RLS above) sees no device and no IP hash.
GRANT SELECT (company_id, id, user_id, kind, version, lang, text_sha256, accepted_at) ON public.terms_acceptances TO app_user;

CREATE TRIGGER terms_acceptances_immutable BEFORE UPDATE OR DELETE ON public.terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER terms_acceptances_no_truncate BEFORE TRUNCATE ON public.terms_acceptances
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.terms_acceptances
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('ip_hash', 'device_id');

-- ---------------------------------------------------------------------------------------------
-- 3. Helpers
-- ---------------------------------------------------------------------------------------------

-- The latest published version of each kind.
CREATE FUNCTION app._terms_latest(p_kind text) RETURNS integer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN (SELECT max(d.version) FROM public.terms_documents d WHERE d.kind = p_kind);
  END
  $$;
ALTER FUNCTION app._terms_latest(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._terms_latest(text) FROM PUBLIC;

-- The AI / voice wall of a company (header 3). NULL company -> false.
CREATE FUNCTION app._terms_ai_data_ok(p_company uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_latest integer := app._terms_latest('ai_data');
  BEGIN
    IF p_company IS NULL THEN
      RETURN false;
    END IF;
    IF v_latest IS NULL THEN
      RETURN false;
    END IF;
    RETURN EXISTS (
      SELECT 1
        FROM public.terms_acceptances a
        JOIN public.memberships m ON m.company_id = a.company_id AND m.user_id = a.user_id AND m.active
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id AND r.active AND r.is_owner
        JOIN public.users u ON u.id = a.user_id AND u.active
       WHERE a.company_id = p_company AND a.kind = 'ai_data' AND a.version = v_latest);
  END
  $$;
ALTER FUNCTION app._terms_ai_data_ok(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._terms_ai_data_ok(uuid) FROM PUBLIC;

-- The caller is a person who accepts documents: a member, not through an AI channel or a connector, not the shop
-- account. 'none' = nothing to accept (the shop account), else 'person'.
CREATE FUNCTION app._terms_caller() RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RETURN 'none';
    END IF;
    RETURN 'person';
  END
  $$;
ALTER FUNCTION app._terms_caller() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._terms_caller() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Publishing (migration login only)
-- ---------------------------------------------------------------------------------------------

-- A new version of one kind, both languages at once. p_version must be the next number (1 for a new kind): a text
-- is never replaced, only followed. ai_data is always owner-only and has a pop-up text; the others have none.
-- p_fr / p_ar: {"title", "summary", "checkbox", "popup" (ai_data only), "body"}.
CREATE FUNCTION app.admin_publish_terms(p_kind text, p_version integer, p_required_for text, p_draft boolean,
                                        p_fr jsonb, p_ar jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t jsonb;
  BEGIN
    IF p_kind IS NULL OR p_kind NOT IN ('cgu', 'privacy', 'ai_data', 'guidelines')
       OR p_required_for IS NULL OR p_required_for NOT IN ('owner', 'member')
       OR (p_kind = 'ai_data' AND p_required_for <> 'owner')
       OR p_draft IS NULL OR p_version IS NULL OR p_fr IS NULL OR p_ar IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOREACH t IN ARRAY ARRAY[p_fr, p_ar] LOOP
      IF jsonb_typeof(t) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(t) k WHERE k NOT IN ('title', 'summary', 'checkbox', 'popup', 'body'))
         OR coalesce(btrim(t ->> 'title'), '') = '' OR coalesce(btrim(t ->> 'summary'), '') = ''
         OR coalesce(btrim(t ->> 'checkbox'), '') = '' OR coalesce(btrim(t ->> 'body'), '') = ''
         OR (p_kind = 'ai_data') <> (coalesce(btrim(t ->> 'popup'), '') <> '') THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
    END LOOP;
    -- One publisher at a time per kind: two runs cannot both take the same next number.
    PERFORM pg_advisory_xact_lock(hashtextextended('terms_publish:' || p_kind, 0));
    IF p_version <> coalesce((SELECT max(d.version) FROM public.terms_documents d WHERE d.kind = p_kind), 0) + 1 THEN
      RAISE EXCEPTION 'terms_outdated';
    END IF;
    INSERT INTO public.terms_documents (kind, version, lang, title, summary, checkbox_label, popup, body, body_sha256, required_for, draft)
    VALUES (p_kind, p_version, 'fr', p_fr ->> 'title', p_fr ->> 'summary', p_fr ->> 'checkbox', p_fr ->> 'popup', p_fr ->> 'body',
            repeat('0', 64), p_required_for, p_draft),
           (p_kind, p_version, 'ar', p_ar ->> 'title', p_ar ->> 'summary', p_ar ->> 'checkbox', p_ar ->> 'popup', p_ar ->> 'body',
            repeat('0', 64), p_required_for, p_draft);
  END
  $$;
ALTER FUNCTION app.admin_publish_terms(text, integer, text, boolean, jsonb, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.admin_publish_terms(text, integer, text, boolean, jsonb, jsonb) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.admin_publish_terms(text, integer, text, boolean, jsonb, jsonb) TO CURRENT_USER;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads and the one write (app_user)
-- ---------------------------------------------------------------------------------------------

-- The sign-in gate: for each kind, its latest version when this person must accept it (owner-only kinds for the
-- owner only) and has not yet; both languages (two rows per document). Empty for the shop account.
CREATE FUNCTION app.terms_pending()
  RETURNS TABLE (kind text, version integer, lang text, required_for text, draft boolean, title text, summary text,
                 checkbox_label text, popup text, body text, body_sha256 text, published_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    v_owner boolean;
  BEGIN
    IF app._terms_caller() = 'none' THEN
      RETURN;
    END IF;
    v_company := app.current_company_id();
    v_owner := app.is_owner();
    RETURN QUERY
      SELECT d.kind, d.version, d.lang, d.required_for, d.draft, d.title, d.summary, d.checkbox_label, d.popup, d.body,
             d.body_sha256, d.published_at
        FROM public.terms_documents d
       WHERE d.version = app._terms_latest(d.kind)
         AND (d.required_for = 'member' OR v_owner)
         AND NOT EXISTS (SELECT 1 FROM public.terms_acceptances a
                          WHERE a.company_id = v_company AND a.user_id = v_user AND a.kind = d.kind AND a.version = d.version)
       ORDER BY array_position(ARRAY['cgu', 'privacy', 'guidelines', 'ai_data'], d.kind), d.lang;
  END
  $$;

-- The gate's and the AI pop-up's context: the company's name, whether the caller is its owner, whether the AI /
-- voice wall is open. Any session (the shop account too).
CREATE FUNCTION app.terms_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app._terms_caller();
    v_company := app.current_company_id();
    RETURN jsonb_build_object(
      'company', (SELECT c.name FROM public.companies c WHERE c.id = v_company),
      'is_owner', app.is_owner(),
      'ai_data_on', app._terms_ai_data_ok(v_company));
  END
  $$;

-- One published text (any member: these texts are not secret). Unknown -> not_found.
CREATE FUNCTION app.terms_text(p_kind text, p_version integer, p_lang text)
  RETURNS TABLE (kind text, version integer, lang text, required_for text, draft boolean, title text, summary text,
                 checkbox_label text, popup text, body text, body_sha256 text, published_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app._terms_caller();
    IF NOT EXISTS (SELECT 1 FROM public.terms_documents d WHERE d.kind = p_kind AND d.version = p_version AND d.lang = p_lang) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT d.kind, d.version, d.lang, d.required_for, d.draft, d.title, d.summary, d.checkbox_label, d.popup, d.body,
             d.body_sha256, d.published_at
        FROM public.terms_documents d
       WHERE d.kind = p_kind AND d.version = p_version AND d.lang = p_lang;
  END
  $$;

-- Paramètres > Documents acceptés: the AI wall of the company, every published document (no body), and the
-- acceptances the caller may see (the owner: the whole company's; anyone else: their own). Never the IP hash or
-- the device.
CREATE FUNCTION app.terms_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    v_owner boolean;
  BEGIN
    PERFORM app._terms_caller();
    v_company := app.current_company_id();
    v_owner := app.is_owner();
    RETURN jsonb_build_object(
      'ai_data_on', app._terms_ai_data_ok(v_company),
      'is_owner', v_owner,
      'documents', coalesce((
        SELECT jsonb_agg(jsonb_build_object('kind', d.kind, 'version', d.version, 'lang', d.lang, 'title', d.title,
                                            'required_for', d.required_for, 'draft', d.draft,
                                            'latest', d.version = app._terms_latest(d.kind),
                                            'published_at', d.published_at)
                         ORDER BY array_position(ARRAY['cgu', 'privacy', 'guidelines', 'ai_data'], d.kind), d.version DESC, d.lang)
          FROM public.terms_documents d), '[]'::jsonb),
      'acceptances', coalesce((
        SELECT jsonb_agg(jsonb_build_object('user_id', a.user_id, 'name', u.display_name, 'kind', a.kind,
                                            'version', a.version, 'lang', a.lang, 'accepted_at', a.accepted_at)
                         ORDER BY a.accepted_at DESC, a.id)
          FROM public.terms_acceptances a JOIN public.users u ON u.id = a.user_id
         WHERE a.company_id = v_company AND (v_owner OR a.user_id = v_user)), '[]'::jsonb));
  END
  $$;

-- Accept one document: the latest version of its kind (else terms_outdated), the exact text shown (its sha256,
-- else terms_outdated), owner-only kinds by the owner only (forbidden_role). Already accepted -> false, nothing
-- written; else true. The device comes from the session; the IP hash from the API (64 hex or NULL).
CREATE FUNCTION app.terms_accept(p_kind text, p_version integer, p_lang text, p_sha256 text, p_ip_hash text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_user uuid := app.current_user_id();
    d public.terms_documents%ROWTYPE;
  BEGIN
    IF app._terms_caller() = 'none' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    v_company := app.current_company_id();
    IF p_kind IS NULL OR p_version IS NULL OR p_lang IS NULL OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR (p_ip_hash IS NOT NULL AND p_ip_hash !~ '^[0-9a-f]{64}$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO d FROM public.terms_documents t WHERE t.kind = p_kind AND t.version = p_version AND t.lang = p_lang;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF d.required_for = 'owner' AND NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF d.version <> app._terms_latest(d.kind) OR d.body_sha256 <> p_sha256 THEN
      RAISE EXCEPTION 'terms_outdated';
    END IF;
    INSERT INTO public.terms_acceptances (company_id, user_id, kind, version, lang, text_sha256, device_id, ip_hash)
    VALUES (v_company, v_user, d.kind, d.version, d.lang, d.body_sha256, app.current_device_id(), p_ip_hash)
    ON CONFLICT (company_id, user_id, kind, version) DO NOTHING;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    -- The wall just opened: the inbox items set aside while it was closed are read now (attempts start again;
    -- the budget and the monthly quota still apply when the reader takes them).
    IF d.kind = 'ai_data' AND app._terms_ai_data_ok(v_company) THEN
      UPDATE public.inbox_items
         SET status = 'received', check_reason = NULL, attempts = 0, next_attempt_at = now()
       WHERE company_id = v_company AND status = 'not_read' AND check_reason = 'ai_data_off'
         AND linked_id IS NULL AND duplicate_of IS NULL AND binned_at IS NULL;
    END IF;
    RETURN true;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.terms_pending()',
    'app.terms_status()',
    'app.terms_text(text, integer, text)',
    'app.terms_overview()',
    'app.terms_accept(text, integer, text, text, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
