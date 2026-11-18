-- 0064: Drive ("Documents"), slice D1 of docs/superpowers/plans/2026-11-18-plan-new-apps.md §3.
-- REVIEW STOP: files, keys, rights.
--
-- 1. Permissions drive.view (open the app), drive.upload (+ drive.view), drive.manage (+ drive.view:
--    folders, rights, tags, bin, lock). Templates of NEW companies: admin all three; achats, ventes,
--    finance, rh, production view + upload; checker view; worker, magasin, rep, driver (and the shop
--    phone) none. Existing companies: owners only until the CEO ticks the codes (rule of 0012).
-- 2. files: kind 'drive' (pdf, jpeg, png, webp, docx, xlsx, text/plain; up to 25 MB), columns enc
--    ('none' | 'aesgcm-v1') and key_id. Existing rows stay 'none' and readable. A drive file is ALWAYS
--    encrypted (CHECK). app.register_file gains (p_enc, p_key_id); the 5-argument form is unchanged
--    for the other kinds. A drive file row is visible only when a visible document version points to
--    it (files_select restated).
-- 3. company_file_keys: one data key per company, wrapped by the server's master key (the bytes of
--    the master key never reach the database). RLS FORCED, policy for the definer owner only, no
--    privilege for app_user: read and written only through app.drive_upload_key /
--    app.drive_open_file (internal API ops, never /v1/op).
-- 4. company_storage: bytes used / quota per company (default 1 GiB, the trial proposal), updated by
--    register_file in the same transaction as the file row (row lock: two uploads at the limit, one
--    wins). Drive files count; photos and documents keep their daily caps only.
-- 5. drive_folders (+ system folders made with every company: societe, ventes, achats, rh, projets,
--    marches, inbox_classes; never deleted, moved or archived), drive_folder_access (role -> read |
--    write), drive_documents, drive_document_versions (immutable), drive_tag_categories, drive_tags,
--    drive_document_tags, drive_events (append-only, immutable).
-- 6. Rights (D-5): app.drive_level(folder) = 'none' | 'read' | 'write':
--      owner -> write. Without drive.view -> none. The nearest folder (itself, then its parents) that
--      has at least one rule decides: the caller's role row there (none if absent). No rule anywhere
--      -> write. 'write' needs drive.upload too (else read).
--    app.drive_doc_visible(folder, linked type, linked id): level read or write AND, when linked, the
--    caller passes the record's own See check (app._chatter_visible): deny wins.
-- 7. Writes are app.* definer functions; those that create rows take a client event id
--    (app._event_begin / _event_end, 0047): same event + same content -> the first result.
-- 8. app.chatter_require restated: 'drive_document' = drive.view + app.drive_can_read; the other new
--    types (0063) -> not_found until their table exists.
-- Not here (later, own review): purge of the bin (bytes removal), public share links, key rotation.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('drive.view', '{}', false),
  ('drive.upload', '{drive.view}', false),
  ('drive.manage', '{drive.view}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, 'drive.view' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'rh', 'production', 'checker']) AS k
UNION ALL
SELECT k, 'drive.upload' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'rh', 'production']) AS k
UNION ALL
SELECT 'admin', 'drive.manage';

-- ---------------------------------------------------------------------------------------------
-- 2. Keys and storage
-- ---------------------------------------------------------------------------------------------

-- wrapped_key = '<master key id>:<base64 of iv(12) | ciphertext(32) | tag(16)>' (api/src/files/crypto.ts).
CREATE TABLE public.company_file_keys (
  id          uuid PRIMARY KEY,
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  wrapped_key text NOT NULL CHECK (wrapped_key ~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  retired_at  timestamptz,
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX company_file_keys_active_uq ON public.company_file_keys (company_id) WHERE retired_at IS NULL;
ALTER TABLE public.company_file_keys OWNER TO app_owner;
ALTER TABLE public.company_file_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_file_keys FORCE ROW LEVEL SECURITY;
-- Reads: the caller's company, or the start-up probe (auth.file_key_probe sets app.key_probe for its
-- own call only; it returns one wrapped key so the server can prove its master key opens it).
-- app_user has no privilege on the table; every other definer function filters the company itself.
CREATE POLICY company_file_keys_company ON public.company_file_keys FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) OR current_setting('app.key_probe', true) = 'on')
  WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.company_file_keys FROM PUBLIC;

-- A key is never changed or deleted (files depend on it); retiring it once is the only update.
CREATE FUNCTION app.tg_file_key_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'UPDATE' AND OLD.id = NEW.id AND OLD.company_id = NEW.company_id AND OLD.wrapped_key = NEW.wrapped_key
       AND OLD.created_at = NEW.created_at AND OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER company_file_keys_guard BEFORE UPDATE OR DELETE ON public.company_file_keys
  FOR EACH ROW EXECUTE FUNCTION app.tg_file_key_guard();

CREATE TABLE public.company_storage (
  company_id  uuid PRIMARY KEY REFERENCES public.companies (id),
  bytes_used  bigint NOT NULL DEFAULT 0 CHECK (bytes_used >= 0),
  quota_bytes bigint NOT NULL DEFAULT 1073741824 CHECK (quota_bytes >= 0)
);
ALTER TABLE public.company_storage OWNER TO app_owner;
ALTER TABLE public.company_storage ENABLE ROW LEVEL SECURITY;
-- No grant to app_user (read through app.drive_usage); the policy keeps the RLS meta-test rule.
CREATE POLICY company_storage_select ON public.company_storage FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view')));

-- ---------------------------------------------------------------------------------------------
-- 3. files: kind drive, encryption columns
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files ADD COLUMN enc text NOT NULL DEFAULT 'none' CHECK (enc IN ('none', 'aesgcm-v1'));
ALTER TABLE public.files ADD COLUMN key_id uuid;
ALTER TABLE public.files DROP CONSTRAINT files_kind_check;
ALTER TABLE public.files DROP CONSTRAINT files_mime_check;
ALTER TABLE public.files DROP CONSTRAINT files_bytes_check;
ALTER TABLE public.files DROP CONSTRAINT files_check;
ALTER TABLE public.files ADD CONSTRAINT files_kind_check CHECK (kind IN ('catalog', 'material', 'document', 'drive'));
ALTER TABLE public.files ADD CONSTRAINT files_mime_check CHECK (mime IN (
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain'));
ALTER TABLE public.files ADD CONSTRAINT files_bytes_check
  CHECK (bytes >= 1 AND bytes <= CASE WHEN kind = 'drive' THEN 26214400 ELSE 5242880 END);
ALTER TABLE public.files ADD CONSTRAINT files_check CHECK (mime <> 'application/pdf' OR kind IN ('document', 'drive'));
ALTER TABLE public.files ADD CONSTRAINT files_office_text_drive_only
  CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') OR kind = 'drive');
ALTER TABLE public.files ADD CONSTRAINT files_enc_key CHECK ((enc = 'none') = (key_id IS NULL));
ALTER TABLE public.files ADD CONSTRAINT files_drive_encrypted CHECK (kind <> 'drive' OR enc = 'aesgcm-v1');
ALTER TABLE public.files ADD CONSTRAINT files_key_fk FOREIGN KEY (company_id, key_id) REFERENCES public.company_file_keys (company_id, id);

-- ---------------------------------------------------------------------------------------------
-- 4. Drive tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.drive_folders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  parent_id   uuid,
  name        text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  position    integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  system_key  text CHECK (system_key IN ('societe', 'ventes', 'achats', 'rh', 'projets', 'marches', 'inbox_classes')),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  archived    boolean NOT NULL DEFAULT false,
  created_by  uuid,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, parent_id) REFERENCES public.drive_folders (company_id, id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (system_key IS NULL OR (parent_id IS NULL AND NOT archived))
);
CREATE UNIQUE INDEX drive_folders_system_uq ON public.drive_folders (company_id, system_key) WHERE system_key IS NOT NULL;
CREATE UNIQUE INDEX drive_folders_name_uq ON public.drive_folders
  (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived;
CREATE INDEX drive_folders_parent_idx ON public.drive_folders (company_id, parent_id);
ALTER TABLE public.drive_folders OWNER TO app_owner;

CREATE TABLE public.drive_folder_access (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  folder_id  uuid NOT NULL,
  role_id    uuid NOT NULL,
  level      text NOT NULL CHECK (level IN ('read', 'write')),
  PRIMARY KEY (folder_id, role_id),
  FOREIGN KEY (company_id, folder_id) REFERENCES public.drive_folders (company_id, id),
  FOREIGN KEY (company_id, role_id) REFERENCES public.company_roles (company_id, id)
);
CREATE INDEX drive_folder_access_company_idx ON public.drive_folder_access (company_id, folder_id);
ALTER TABLE public.drive_folder_access OWNER TO app_owner;

CREATE TABLE public.drive_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  folder_id       uuid NOT NULL,
  name            text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 200),
  current_version integer NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  owner_id        uuid NOT NULL,
  linked_type     app.chatter_record_type,
  linked_id       uuid,
  source          text NOT NULL DEFAULT 'upload' CHECK (source IN ('upload', 'inbox', 'generated')),
  doc_type        text CHECK (doc_type ~ '^[a-z][a-z0-9_]{0,39}$'),
  issued_on       date,
  expires_on      date,
  locked          boolean NOT NULL DEFAULT false,
  trashed_at      timestamptz,
  trashed_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, folder_id) REFERENCES public.drive_folders (company_id, id),
  FOREIGN KEY (company_id, owner_id) REFERENCES public.memberships (company_id, user_id),
  CHECK ((linked_type IS NULL) = (linked_id IS NULL)),
  CHECK ((trashed_at IS NULL) = (trashed_by IS NULL)),
  CHECK (expires_on IS NULL OR issued_on IS NULL OR expires_on >= issued_on)
);
CREATE INDEX drive_documents_folder_idx ON public.drive_documents (company_id, folder_id);
CREATE INDEX drive_documents_linked_idx ON public.drive_documents (company_id, linked_type, linked_id) WHERE linked_id IS NOT NULL;
ALTER TABLE public.drive_documents OWNER TO app_owner;

CREATE TABLE public.drive_document_versions (
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  document_id   uuid NOT NULL,
  version_no    integer NOT NULL CHECK (version_no >= 1),
  file_id       uuid NOT NULL,
  bytes         integer NOT NULL CHECK (bytes >= 1),
  sha256        text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  note          text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  restored_from integer,
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, version_no),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, file_id) REFERENCES public.files (company_id, id),
  CHECK (restored_from IS NULL OR restored_from < version_no)
);
CREATE INDEX drive_document_versions_file_idx ON public.drive_document_versions (company_id, file_id);
ALTER TABLE public.drive_document_versions OWNER TO app_owner;

-- Facets of the reference (category > tag). folder_id NULL = offered in every folder.
CREATE TABLE public.drive_tag_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  folder_id  uuid,
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  position   integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, folder_id) REFERENCES public.drive_folders (company_id, id)
);
CREATE UNIQUE INDEX drive_tag_categories_name_uq ON public.drive_tag_categories (company_id, lower(name));
ALTER TABLE public.drive_tag_categories OWNER TO app_owner;

CREATE TABLE public.drive_tags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  category_id uuid NOT NULL,
  name        text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  color       integer NOT NULL DEFAULT 0 CHECK (color BETWEEN 0 AND 11),
  position    integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, category_id) REFERENCES public.drive_tag_categories (company_id, id)
);
CREATE UNIQUE INDEX drive_tags_name_uq ON public.drive_tags (category_id, lower(name));
ALTER TABLE public.drive_tags OWNER TO app_owner;

CREATE TABLE public.drive_document_tags (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  document_id uuid NOT NULL,
  tag_id      uuid NOT NULL,
  PRIMARY KEY (document_id, tag_id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, tag_id) REFERENCES public.drive_tags (company_id, id)
);
CREATE INDEX drive_document_tags_tag_idx ON public.drive_document_tags (company_id, tag_id);
ALTER TABLE public.drive_document_tags OWNER TO app_owner;

-- D-7 log. Ids only (no FK to documents: a later purge keeps its log lines).
CREATE TABLE public.drive_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Write order (log lines of one transaction can share a timestamp); also the paging key.
  seq         bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id     uuid NOT NULL,
  action      text NOT NULL CHECK (action IN (
                'view', 'download', 'upload', 'new_version', 'version_restore', 'rename', 'details', 'move', 'tag',
                'link', 'unlink', 'lock', 'unlock', 'trash', 'restore', 'purge',
                'folder_create', 'folder_update', 'folder_move', 'folder_archive', 'folder_unarchive', 'rights')),
  document_id uuid,
  folder_id   uuid,
  version_no  integer,
  detail      jsonb CHECK (detail IS NULL OR pg_column_size(detail) <= 4000)
);
CREATE INDEX drive_events_company_idx ON public.drive_events (company_id, seq DESC);
CREATE INDEX drive_events_document_idx ON public.drive_events (company_id, document_id, seq DESC);
ALTER TABLE public.drive_events OWNER TO app_owner;

-- Versions and log lines: never changed, never deleted, for every role (the definer owner too).
CREATE FUNCTION app.tg_drive_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER drive_document_versions_immutable BEFORE UPDATE OR DELETE ON public.drive_document_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_immutable();
CREATE TRIGGER drive_document_versions_no_truncate BEFORE TRUNCATE ON public.drive_document_versions
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_drive_immutable();
CREATE TRIGGER drive_events_immutable BEFORE UPDATE OR DELETE ON public.drive_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_immutable();
CREATE TRIGGER drive_events_no_truncate BEFORE TRUNCATE ON public.drive_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_drive_immutable();

-- System folders: never deleted, moved, archived or turned into ordinary folders.
CREATE FUNCTION app.tg_drive_system_folder() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.system_key IS NOT NULL THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN OLD;
    END IF;
    IF OLD.system_key IS DISTINCT FROM NEW.system_key OR OLD.company_id <> NEW.company_id
       OR (OLD.system_key IS NOT NULL AND (NEW.parent_id IS NOT NULL OR NEW.archived)) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER drive_folders_system_guard BEFORE UPDATE OR DELETE ON public.drive_folders
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_system_folder();

ALTER FUNCTION app.tg_file_key_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_drive_immutable() OWNER TO app_owner;
ALTER FUNCTION app.tg_drive_system_folder() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_file_key_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_drive_immutable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_drive_system_folder() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5. Every company gets its storage row and its system folders (new ones by trigger, old ones now)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._drive_setup_company(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.company_storage (company_id) VALUES (p_company) ON CONFLICT (company_id) DO NOTHING;
    INSERT INTO public.drive_folders (company_id, name, position, system_key)
    SELECT p_company, s.name, s.pos, s.key
      FROM (VALUES ('societe', 'Société', 10), ('ventes', 'Ventes', 20), ('achats', 'Achats', 30), ('rh', 'RH', 40),
                   ('projets', 'Projets', 50), ('marches', 'Marchés publics', 60), ('inbox_classes', 'Boîte de réception', 70))
           AS s (key, name, pos)
     WHERE NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = p_company AND f.system_key = s.key);
  $$;

CREATE FUNCTION app.tg_company_drive_setup() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._drive_setup_company(NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER companies_drive_setup AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_drive_setup();

ALTER FUNCTION app._drive_setup_company(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_company_drive_setup() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_setup_company(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_company_drive_setup() FROM PUBLIC;

SELECT app._drive_setup_company(c.id) FROM public.companies c;

-- ---------------------------------------------------------------------------------------------
-- 6. Rights
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
  BEGIN
    IF c IS NULL OR p_folder IS NULL THEN
      RETURN 'none';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RETURN 'none';
    END IF;
    SELECT r.id, r.is_owner INTO v_role, v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RETURN 'none';
    END IF;
    IF v_owner THEN
      RETURN 'write';
    END IF;
    IF NOT app.has_permission('drive.view') THEN
      RETURN 'none';
    END IF;
    -- The nearest folder with a rule: the folder itself, then its parents (depth bound: moves refuse cycles).
    WITH RECURSIVE up (id, parent_id, depth) AS (
      SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT u.id INTO v_rule_folder
      FROM up u
     WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
     ORDER BY u.depth
     LIMIT 1;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
      -- Verdict D1 F2: the RH system root without any rule is closed to whoever lacks employees.view.
      IF EXISTS (
        WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
          SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
          UNION ALL
          SELECT f.id, f.parent_id, f.system_key, u.depth + 1
            FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
           WHERE u.depth < 64
        )
        SELECT 1 FROM up2 WHERE up2.parent_id IS NULL AND up2.system_key = 'rh'
      ) AND NOT app.has_permission('employees.view') THEN
        RETURN 'none';
      END IF;
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level = 'write' AND NOT app.has_permission('drive.upload') THEN
      v_level := 'read';
    END IF;
    RETURN v_level;
  END
  $$;

-- Folder rule AND record rule (deny wins).
CREATE FUNCTION app.drive_doc_visible(p_folder uuid, p_linked_type app.chatter_record_type, p_linked_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.drive_level(p_folder) NOT IN ('read', 'write') THEN
      RETURN false;
    END IF;
    IF p_linked_type IS NULL THEN
      RETURN true;
    END IF;
    -- A document is never linked to a document (link refuses it): no recursion through chatter_require.
    IF p_linked_type = 'drive_document' THEN
      RETURN false;
    END IF;
    RETURN app._chatter_visible(p_linked_type, p_linked_id);
  END
  $$;

CREATE FUNCTION app.drive_can_read(p_document uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    RETURN app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id);
  END
  $$;

ALTER FUNCTION app.drive_level(uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_can_read(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_level(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_can_read(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_level(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_can_read(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. Row security
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.drive_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_folder_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_document_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_tag_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_document_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drive_events ENABLE ROW LEVEL SECURITY;

-- A folder shows when the caller may read it, or manages the Drive (to fix its rights).
CREATE POLICY drive_folders_select ON public.drive_folders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (app.drive_level(id) <> 'none' OR (SELECT app.has_permission('drive.manage'))));
CREATE POLICY drive_folder_access_select ON public.drive_folder_access FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.manage')));
CREATE POLICY drive_documents_select ON public.drive_documents FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.drive_doc_visible(folder_id, linked_type, linked_id));
-- Through the documents policy (EXISTS runs under RLS as app_user).
CREATE POLICY drive_document_versions_select ON public.drive_document_versions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.drive_documents d WHERE d.company_id = drive_document_versions.company_id AND d.id = drive_document_versions.document_id));
CREATE POLICY drive_tag_categories_select ON public.drive_tag_categories FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view')));
CREATE POLICY drive_tags_select ON public.drive_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view')));
CREATE POLICY drive_document_tags_select ON public.drive_document_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.drive_documents d WHERE d.company_id = drive_document_tags.company_id AND d.id = drive_document_tags.document_id));
-- The log: owners (they hold every code) and audit.view.
CREATE POLICY drive_events_select ON public.drive_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('audit.view')));

GRANT SELECT ON public.drive_folders, public.drive_folder_access, public.drive_documents, public.drive_document_versions,
  public.drive_tag_categories, public.drive_tags, public.drive_document_tags, public.drive_events TO app_user;

-- files: a drive file only when a visible version points to it (D-5); the rest as 0040.
DROP POLICY files_select ON public.files;
CREATE POLICY files_select ON public.files FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (
      kind IN ('catalog', 'material')
      OR (kind = 'document' AND ((SELECT app.has_permission('purchases.view'))
                                 OR (SELECT app.has_permission('sales.view'))
                                 OR (SELECT app.has_permission('expenses.view'))))
      OR (kind = 'drive' AND EXISTS (SELECT 1 FROM public.drive_document_versions v
                                      WHERE v.company_id = files.company_id AND v.file_id = files.id))
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 8. Chatter wall restated (0046 + drive_document; the 0063 types without a table -> not_found)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_found boolean;
    v_code text;
    v_dir text;
    v_extra boolean := true;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    CASE p_type
      WHEN 'quote' THEN v_found := EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'sales_order' THEN v_found := EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'delivery_note' THEN v_found := EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'invoice' THEN v_found := EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'customer' THEN v_found := EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'supplier' THEN v_found := EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'purchase_order' THEN v_found := EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'receipt' THEN v_found := EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'supplier_invoice' THEN v_found := EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'payment' THEN
        SELECT x.direction::text INTO v_dir FROM public.payments x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_dir IS NOT NULL;
        v_code := CASE WHEN v_dir = 'in' THEN 'payments.view' ELSE 'supplier_payments.view' END;
      WHEN 'expense' THEN v_found := EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = p_id); v_code := 'expenses.view';
      WHEN 'product' THEN v_found := EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'item' THEN v_found := EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'production_run' THEN v_found := EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'project' THEN v_found := EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_id); v_code := 'projects.manage';
      WHEN 'employee' THEN v_found := EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = p_id); v_code := 'employees.view';
      WHEN 'drive_document' THEN
        v_found := EXISTS (SELECT 1 FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_id);
        v_code := 'drive.view';
        v_extra := v_found AND app.drive_can_read(p_id);
      ELSE
        -- 0063 values whose table does not exist yet.
        v_found := false;
    END CASE;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (v_code IS NOT NULL AND NOT app.has_permission(v_code)) OR NOT v_extra THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Files: keys, register_file restated, open for download
-- ---------------------------------------------------------------------------------------------

-- The company's active data key. Inserts the server's candidate when the company has none (an
-- INSERT is always attempted, so a read-only company is refused here, before any upload byte).
CREATE FUNCTION app.drive_upload_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    c := app.current_company_id();
    IF p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES (p_candidate_id, c, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY SELECT k.id, k.wrapped_key, k.company_id FROM public.company_file_keys k WHERE k.company_id = c AND k.retired_at IS NULL;
  END
  $$;

CREATE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text, p_enc text, p_key_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    f public.files%ROWTYPE;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
    v_used bigint;
    v_quota bigint;
    v_drive boolean := p_kind = 'drive';
  BEGIN
    PERFORM app.require_member();
    v_company := app.current_company_id();
    IF p_id IS NULL
       OR p_kind IS NULL OR p_kind NOT IN ('catalog', 'material', 'document', 'drive')
       OR p_mime IS NULL
       OR p_bytes IS NULL OR p_bytes < 1 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_enc IS NULL OR p_enc NOT IN ('none', 'aesgcm-v1') OR (p_enc = 'none') <> (p_key_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_drive THEN
      IF p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf',
                        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/plain')
         OR p_bytes > 26214400 OR p_enc <> 'aesgcm-v1' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM app.require_permission('drive.upload');
      IF NOT EXISTS (SELECT 1 FROM public.company_file_keys k WHERE k.company_id = v_company AND k.id = p_key_id AND k.retired_at IS NULL) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    ELSIF p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR (p_mime = 'application/pdf' AND p_kind <> 'document')
       OR p_bytes > 5242880 OR p_enc <> 'none' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      -- A new file: within the company's cap over the last 24 hours (serialised per company, so
      -- parallel uploads cannot all pass the same count). Drive bytes are bounded by the quota below.
      -- Counted apart (verdict D1 F4): photos / documents 500 a day per company, 100 per person, plus
      -- their byte caps; Drive 1 000 per company, 300 per person, no daily byte cap (the quota is its limit).
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours'
         AND (x.kind = 'drive') = v_drive;
      IF v_n >= (CASE WHEN v_drive THEN 1000 ELSE 500 END) OR (NOT v_drive AND v_total + p_bytes > 1073741824) THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      -- And per person (one member or a stolen shop phone cannot use up the company's window).
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_by = app.current_user_id()
         AND x.created_at > now() - interval '24 hours'
         AND (x.kind = 'drive') = v_drive;
      IF v_un >= (CASE WHEN v_drive THEN 300 ELSE 100 END) OR (NOT v_drive AND v_utotal + p_bytes > 209715200) THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      IF v_drive THEN
        INSERT INTO public.company_storage (company_id) VALUES (v_company) ON CONFLICT (company_id) DO NOTHING;
        SELECT s.bytes_used, s.quota_bytes INTO v_used, v_quota FROM public.company_storage s WHERE s.company_id = v_company FOR UPDATE;
        IF v_used + p_bytes > v_quota THEN
          RAISE EXCEPTION 'quota_exceeded';
        END IF;
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
        VALUES (p_id, v_company, p_kind, p_mime, p_bytes, p_sha256, app.current_user_id(), p_enc, p_key_id)
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        IF v_drive THEN
          UPDATE public.company_storage SET bytes_used = bytes_used + p_bytes WHERE company_id = v_company;
        END IF;
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    -- Already there (a retry, or a clash): the very same file of the same person, or refused. A drive
    -- retry may come with another key only if... it cannot: one active key per company, never changed.
    IF f.company_id <> v_company OR f.created_by <> app.current_user_id()
       OR f.kind <> p_kind OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256
       OR f.enc <> p_enc OR f.key_id IS DISTINCT FROM p_key_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

-- The 0048 form: the same rules for photos and documents (never encrypted, never drive).
CREATE OR REPLACE FUNCTION app.register_file(p_id uuid, p_kind text, p_mime text, p_bytes integer, p_sha256 text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_kind = 'drive' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN app.register_file(p_id, p_kind, p_mime, p_bytes, p_sha256, 'none', NULL);
  END
  $$;

-- One download of a drive file: the newest visible version pointing to it (else not_found), one
-- 'download' log line, and the wrapped key the server needs to decrypt it. Run by the file route
-- with writes allowed in read-only (the log line), never when blocked.
CREATE FUNCTION app.drive_open_file(p_file uuid)
  RETURNS TABLE (key_id uuid, wrapped_key text, document_id uuid, version_no integer, name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    f public.files%ROWTYPE;
    v_doc uuid;
    v_ver integer;
    v_name text;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = p_file AND x.kind = 'drive';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT v.document_id, v.version_no, d.name INTO v_doc, v_ver, v_name
      FROM public.drive_document_versions v
      JOIN public.drive_documents d ON d.company_id = v.company_id AND d.id = v.document_id
     WHERE v.company_id = c AND v.file_id = p_file AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id)
     ORDER BY v.created_at DESC, v.version_no DESC
     LIMIT 1;
    IF v_doc IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, version_no)
    VALUES (c, app.current_user_id(), 'download', v_doc, v_ver);
    RETURN QUERY SELECT k.id, k.wrapped_key, v_doc, v_ver, v_name
                   FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;

ALTER FUNCTION app.drive_upload_key(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.register_file(uuid, text, text, integer, text, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_open_file(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_upload_key(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_open_file(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_upload_key(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.register_file(uuid, text, text, integer, text, text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_open_file(uuid) TO app_user;

-- Start-up check (verdict D1 F3): the oldest wrapped key, for the API (role app_auth, no user) to
-- prove its master key opens it before it serves anything. A wrapped key is useless without the
-- master key, which never enters the database.
CREATE FUNCTION auth.file_key_probe() RETURNS TABLE (company_id uuid, key_id uuid, wrapped_key text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  SET app.key_probe = 'on'
  AS $$
    SELECT k.company_id, k.id, k.wrapped_key FROM public.company_file_keys k ORDER BY k.created_at, k.id LIMIT 1
  $$;
ALTER FUNCTION auth.file_key_probe() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.file_key_probe() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.file_key_probe() TO app_auth;

-- ---------------------------------------------------------------------------------------------
-- 10. Internal helpers of the write functions
-- ---------------------------------------------------------------------------------------------

-- client_events kinds: no list in the database any more (rule of 2026-11-18: two branches rewriting
-- one list would wipe each other's kinds depending on merge order). The kinds are documented in
-- db/README.md "client_events kinds"; Drive adds drive_create, drive_version, drive_version_restore,
-- drive_folder. The kind still separates writes: app._event_begin refuses an event replayed with
-- another kind (invalid_event).
ALTER TABLE public.client_events DROP CONSTRAINT IF EXISTS client_events_kind_check;

CREATE FUNCTION app._drive_log(p_action text, p_document uuid, p_folder uuid, p_version integer, p_detail jsonb) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, version_no, detail)
    VALUES (app.current_company_id(), app.current_user_id(), p_action, p_document, p_folder, p_version, p_detail)
  $$;

-- Write level on a folder: drive.upload first (forbidden_role), then the folder (another company,
-- unknown or not even readable -> not_found; read only -> forbidden_role; archived -> invalid_transition).
CREATE FUNCTION app._drive_require_write(p_folder uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_level text;
    v_archived boolean;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    SELECT f.archived INTO v_archived FROM public.drive_folders f WHERE f.company_id = app.current_company_id() AND f.id = p_folder;
    v_level := app.drive_level(p_folder);
    IF v_archived IS NULL OR v_level = 'none' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_level <> 'write' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF v_archived THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
  END
  $$;

-- A document the caller may change: visible (else not_found), its folder writable, not in the bin
-- and not locked (invalid_transition). Locked FOR UPDATE.
CREATE FUNCTION app._drive_doc_for_write(p_document uuid) RETURNS public.drive_documents
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document FOR UPDATE;
    IF NOT FOUND OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._drive_require_write(d.folder_id);
    IF d.trashed_at IS NOT NULL OR d.locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN d;
  END
  $$;

-- A document drive.manage acts on (lock, bin): visible, else not_found.
CREATE FUNCTION app._drive_doc_for_manage(p_document uuid) RETURNS public.drive_documents
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document FOR UPDATE;
    IF NOT FOUND OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN d;
  END
  $$;

-- A freshly uploaded drive file of the caller, not used by any version yet (else invalid_event).
CREATE FUNCTION app._drive_fresh_file(p_file uuid) RETURNS public.files
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    f public.files%ROWTYPE;
  BEGIN
    SELECT * INTO f FROM public.files x WHERE x.company_id = app.current_company_id() AND x.id = p_file;
    IF NOT FOUND OR f.kind <> 'drive' OR f.created_by <> app.current_user_id()
       OR EXISTS (SELECT 1 FROM public.drive_document_versions v WHERE v.company_id = f.company_id AND v.file_id = f.id) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN f;
  END
  $$;

-- A record a document may be linked to: one of the 16 chatter types of 0045 the caller may see.
CREATE FUNCTION app._drive_check_link(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (p_type IS NULL) <> (p_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_type IS NULL THEN
      RETURN;
    END IF;
    IF p_type IN ('drive_document', 'project_task', 'opportunity', 'tender', 'public_contract', 'guarantee', 'decompte', 'inbox_item') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app.chatter_require(p_type, p_id, false);
  END
  $$;

CREATE FUNCTION app._drive_clean_name(p_name text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g'));
  BEGIN
    IF length(v) < 1 OR length(v) > p_max THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

ALTER FUNCTION app._drive_log(text, uuid, uuid, integer, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._drive_require_write(uuid) OWNER TO app_owner;
ALTER FUNCTION app._drive_doc_for_write(uuid) OWNER TO app_owner;
ALTER FUNCTION app._drive_doc_for_manage(uuid) OWNER TO app_owner;
ALTER FUNCTION app._drive_fresh_file(uuid) OWNER TO app_owner;
ALTER FUNCTION app._drive_check_link(app.chatter_record_type, uuid) OWNER TO app_owner;
ALTER FUNCTION app._drive_clean_name(text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_log(text, uuid, uuid, integer, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_require_write(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_doc_for_write(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_doc_for_manage(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_fresh_file(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_check_link(app.chatter_record_type, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._drive_clean_name(text, integer) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 11. Documents
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.drive_create_document_once(p_event uuid, p_folder uuid, p_name text, p_file uuid,
                                               p_linked_type app.chatter_record_type, p_linked_id uuid,
                                               p_doc_type text, p_issued_on date, p_expires_on date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    f public.files%ROWTYPE;
    v_name text;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    h := md5(jsonb_build_array(p_folder, p_name, p_file, p_linked_type, p_linked_id, p_doc_type, p_issued_on, p_expires_on)::text);
    v := app._event_begin(p_event, 'drive_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._drive_require_write(p_folder);
    v_name := app._drive_clean_name(p_name, 200);
    f := app._drive_fresh_file(p_file);
    PERFORM app._drive_check_link(p_linked_type, p_linked_id);
    IF (p_doc_type IS NOT NULL AND p_doc_type !~ '^[a-z][a-z0-9_]{0,39}$')
       OR (p_expires_on IS NOT NULL AND p_issued_on IS NOT NULL AND p_expires_on < p_issued_on) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.drive_documents (company_id, folder_id, name, owner_id, linked_type, linked_id, doc_type, issued_on, expires_on)
    VALUES (f.company_id, p_folder, v_name, app.current_user_id(), p_linked_type, p_linked_id, p_doc_type, p_issued_on, p_expires_on)
    RETURNING id INTO v;
    INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, created_by)
    VALUES (f.company_id, v, 1, f.id, f.bytes, f.sha256, app.current_user_id());
    PERFORM app._drive_log('upload', v, p_folder, 1, NULL);
    IF p_linked_type IS NOT NULL THEN
      PERFORM app._drive_log('link', v, p_folder, NULL, jsonb_build_object('type', p_linked_type, 'id', p_linked_id));
    END IF;
    RETURN app._event_end(p_event, 'drive_create', h, v);
  END
  $$;

CREATE FUNCTION app.drive_new_version_once(p_event uuid, p_document uuid, p_file uuid, p_note text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d public.drive_documents%ROWTYPE;
    f public.files%ROWTYPE;
    v_no integer;
    v_note text := btrim(coalesce(p_note, ''));
  BEGIN
    PERFORM app.require_permission('drive.upload');
    h := md5(jsonb_build_array(p_document, p_file, p_note)::text);
    v := app._event_begin(p_event, 'drive_version', h);
    IF v IS NOT NULL THEN
      RETURN (SELECT x.version_no FROM public.drive_document_versions x WHERE x.document_id = p_document AND x.file_id = p_file
               ORDER BY x.version_no LIMIT 1);
    END IF;
    IF length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    d := app._drive_doc_for_write(p_document);
    f := app._drive_fresh_file(p_file);
    v_no := d.current_version + 1;
    INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, note, created_by)
    VALUES (d.company_id, d.id, v_no, f.id, f.bytes, f.sha256, v_note, app.current_user_id());
    UPDATE public.drive_documents SET current_version = v_no, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('new_version', d.id, d.folder_id, v_no, NULL);
    PERFORM app._event_end(p_event, 'drive_version', h, d.id);
    RETURN v_no;
  END
  $$;

-- Restore = a new version pointing to the old version's file (nothing is overwritten).
CREATE FUNCTION app.drive_restore_version_once(p_event uuid, p_document uuid, p_version integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    d public.drive_documents%ROWTYPE;
    o public.drive_document_versions%ROWTYPE;
    v_no integer;
  BEGIN
    PERFORM app.require_permission('drive.upload');
    h := md5(jsonb_build_array(p_document, p_version)::text);
    v := app._event_begin(p_event, 'drive_version_restore', h);
    IF v IS NOT NULL THEN
      RETURN (SELECT max(x.version_no) FROM public.drive_document_versions x WHERE x.document_id = p_document AND x.restored_from = p_version);
    END IF;
    d := app._drive_doc_for_write(p_document);
    SELECT * INTO o FROM public.drive_document_versions x WHERE x.company_id = d.company_id AND x.document_id = d.id AND x.version_no = p_version;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_version = d.current_version THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_no := d.current_version + 1;
    INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, note, restored_from, created_by)
    VALUES (d.company_id, d.id, v_no, o.file_id, o.bytes, o.sha256, '', o.version_no, app.current_user_id());
    UPDATE public.drive_documents SET current_version = v_no, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('version_restore', d.id, d.folder_id, v_no, jsonb_build_object('from', o.version_no));
    PERFORM app._event_end(p_event, 'drive_version_restore', h, d.id);
    RETURN v_no;
  END
  $$;

CREATE FUNCTION app.drive_rename_document(p_document uuid, p_name text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
    v_name text;
  BEGIN
    d := app._drive_doc_for_write(p_document);
    v_name := app._drive_clean_name(p_name, 200);
    IF v_name = d.name THEN
      RETURN;
    END IF;
    UPDATE public.drive_documents SET name = v_name, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('rename', d.id, d.folder_id, NULL, jsonb_build_object('from', d.name, 'to', v_name));
  END
  $$;

-- Type and dates of a paper (M-DO-31 "Pièces de la société"). NULL clears.
CREATE FUNCTION app.drive_set_document_details(p_document uuid, p_doc_type text, p_issued_on date, p_expires_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_write(p_document);
    IF (p_doc_type IS NOT NULL AND p_doc_type !~ '^[a-z][a-z0-9_]{0,39}$')
       OR (p_expires_on IS NOT NULL AND p_issued_on IS NOT NULL AND p_expires_on < p_issued_on) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.drive_documents SET doc_type = p_doc_type, issued_on = p_issued_on, expires_on = p_expires_on, updated_at = now()
     WHERE id = d.id;
    PERFORM app._drive_log('details', d.id, d.folder_id, NULL,
      jsonb_build_object('docType', p_doc_type, 'issuedOn', p_issued_on, 'expiresOn', p_expires_on));
  END
  $$;

CREATE FUNCTION app.drive_move_document(p_document uuid, p_folder uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_write(p_document);
    PERFORM app._drive_require_write(p_folder);
    IF p_folder = d.folder_id THEN
      RETURN;
    END IF;
    UPDATE public.drive_documents SET folder_id = p_folder, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('move', d.id, p_folder, NULL, jsonb_build_object('from', d.folder_id, 'to', p_folder));
  END
  $$;

-- Replaces the document's tags (every tag of the caller's company, else not_found).
CREATE FUNCTION app.drive_set_document_tags(p_document uuid, p_tags uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
    v_tags uuid[] := ARRAY(SELECT DISTINCT t FROM unnest(coalesce(p_tags, '{}'::uuid[])) t WHERE t IS NOT NULL ORDER BY 1);
  BEGIN
    d := app._drive_doc_for_write(p_document);
    IF cardinality(v_tags) > 50 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF (SELECT count(*) FROM public.drive_tags g WHERE g.company_id = d.company_id AND g.id = ANY (v_tags)) <> cardinality(v_tags) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    DELETE FROM public.drive_document_tags x WHERE x.document_id = d.id AND NOT (x.tag_id = ANY (v_tags));
    INSERT INTO public.drive_document_tags (company_id, document_id, tag_id)
    SELECT d.company_id, d.id, t FROM unnest(v_tags) t
    ON CONFLICT (document_id, tag_id) DO NOTHING;
    UPDATE public.drive_documents SET updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('tag', d.id, d.folder_id, NULL, jsonb_build_object('tags', to_jsonb(v_tags)));
  END
  $$;

CREATE FUNCTION app.drive_link_document(p_document uuid, p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_write(p_document);
    IF p_type IS NULL OR p_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._drive_check_link(p_type, p_id);
    UPDATE public.drive_documents SET linked_type = p_type, linked_id = p_id, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('link', d.id, d.folder_id, NULL, jsonb_build_object('type', p_type, 'id', p_id));
  END
  $$;

CREATE FUNCTION app.drive_unlink_document(p_document uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_write(p_document);
    IF d.linked_type IS NULL THEN
      RETURN;
    END IF;
    UPDATE public.drive_documents SET linked_type = NULL, linked_id = NULL, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('unlink', d.id, d.folder_id, NULL, jsonb_build_object('type', d.linked_type, 'id', d.linked_id));
  END
  $$;

CREATE FUNCTION app.drive_lock_document(p_document uuid, p_locked boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_manage(p_document);
    IF p_locked IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF d.locked = p_locked THEN
      RETURN;
    END IF;
    UPDATE public.drive_documents SET locked = p_locked, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log(CASE WHEN p_locked THEN 'lock' ELSE 'unlock' END, d.id, d.folder_id, NULL, NULL);
  END
  $$;

-- To the bin (D-6): never a locked document, nor one linked to a posted invoice, a payment or a
-- Marchés record (document_linked).
CREATE FUNCTION app.drive_trash_document(p_document uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_manage(p_document);
    IF d.trashed_at IS NOT NULL THEN
      RETURN;
    END IF;
    IF d.locked THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF d.linked_type IN ('payment', 'tender', 'public_contract', 'guarantee', 'decompte')
       OR (d.linked_type = 'invoice' AND EXISTS (SELECT 1 FROM public.invoices i
                                                 WHERE i.company_id = d.company_id AND i.id = d.linked_id AND i.status = 'posted')) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    UPDATE public.drive_documents SET trashed_at = now(), trashed_by = app.current_user_id(), updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('trash', d.id, d.folder_id, NULL, NULL);
  END
  $$;

CREATE FUNCTION app.drive_restore_document(p_document uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    d := app._drive_doc_for_manage(p_document);
    IF d.trashed_at IS NULL THEN
      RETURN;
    END IF;
    UPDATE public.drive_documents SET trashed_at = NULL, trashed_by = NULL, updated_at = now() WHERE id = d.id;
    PERFORM app._drive_log('restore', d.id, d.folder_id, NULL, NULL);
  END
  $$;

ALTER FUNCTION app.drive_create_document_once(uuid, uuid, text, uuid, app.chatter_record_type, uuid, text, date, date) OWNER TO app_owner;
ALTER FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.drive_restore_version_once(uuid, uuid, integer) OWNER TO app_owner;
ALTER FUNCTION app.drive_rename_document(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.drive_set_document_details(uuid, text, date, date) OWNER TO app_owner;
ALTER FUNCTION app.drive_move_document(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_set_document_tags(uuid, uuid[]) OWNER TO app_owner;
ALTER FUNCTION app.drive_link_document(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_unlink_document(uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_lock_document(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.drive_trash_document(uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_restore_document(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_create_document_once(uuid, uuid, text, uuid, app.chatter_record_type, uuid, text, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_restore_version_once(uuid, uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_rename_document(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_set_document_details(uuid, text, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_move_document(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_set_document_tags(uuid, uuid[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_link_document(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_unlink_document(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_lock_document(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_trash_document(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_restore_document(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_create_document_once(uuid, uuid, text, uuid, app.chatter_record_type, uuid, text, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_new_version_once(uuid, uuid, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_restore_version_once(uuid, uuid, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_rename_document(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_set_document_details(uuid, text, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_move_document(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_set_document_tags(uuid, uuid[]) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_link_document(uuid, app.chatter_record_type, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_unlink_document(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_lock_document(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_trash_document(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_restore_document(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 12. Folders (drive.manage)
-- ---------------------------------------------------------------------------------------------

-- Create (p_id NULL) or update name / description / position. A new folder sits under p_parent
-- (NULL = top level; a folder of the company that is not archived). Same name among its
-- siblings -> code_taken.
CREATE FUNCTION app.drive_save_folder_once(p_event uuid, p_id uuid, p_parent uuid, p_name text, p_description text, p_position integer)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    o public.drive_folders%ROWTYPE;
    v_name text;
    v_desc text := btrim(coalesce(p_description, ''));
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_parent, p_name, p_description, p_position)::text);
    v := app._event_begin(p_event, 'drive_folder', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v_name := app._drive_clean_name(p_name, 120);
    IF length(v_desc) > 2000 OR (p_position IS NOT NULL AND (p_position < 0 OR p_position > 100000)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        IF p_parent IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent AND NOT f.archived) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        INSERT INTO public.drive_folders (company_id, parent_id, name, description, position, created_by)
        VALUES (c, p_parent, v_name, v_desc, coalesce(p_position, 0), app.current_user_id())
        RETURNING id INTO v;
        PERFORM app._drive_log('folder_create', NULL, v, NULL, jsonb_build_object('name', v_name, 'parent', p_parent));
      ELSE
        SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_id FOR UPDATE;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
        UPDATE public.drive_folders SET name = v_name, description = v_desc, position = coalesce(p_position, o.position) WHERE id = o.id;
        v := o.id;
        PERFORM app._drive_log('folder_update', NULL, v, NULL, jsonb_build_object('from', o.name, 'to', v_name));
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN app._event_end(p_event, 'drive_folder', h, v);
  END
  $$;

-- Move under another parent (NULL = top level). Never a system folder, never under itself or one
-- of its own children.
CREATE FUNCTION app.drive_move_folder(p_id uuid, p_parent uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    o public.drive_folders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF o.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_parent IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent AND NOT f.archived) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- p_parent must not be p_id or below it.
      IF EXISTS (
        WITH RECURSIVE up (id, parent_id, depth) AS (
          SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_parent
          UNION ALL
          SELECT f.id, f.parent_id, u.depth + 1 FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
           WHERE u.depth < 64
        )
        SELECT 1 FROM up WHERE up.id = p_id
      ) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
    END IF;
    IF o.parent_id IS NOT DISTINCT FROM p_parent THEN
      RETURN;
    END IF;
    BEGIN
      UPDATE public.drive_folders SET parent_id = p_parent WHERE id = o.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    PERFORM app._drive_log('folder_move', NULL, o.id, NULL, jsonb_build_object('from', o.parent_id, 'to', p_parent));
  END
  $$;

CREATE FUNCTION app.drive_archive_folder(p_id uuid, p_archived boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.drive_folders%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    SELECT * INTO o FROM public.drive_folders f WHERE f.company_id = app.current_company_id() AND f.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_archived IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF o.system_key IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF o.archived = p_archived THEN
      RETURN;
    END IF;
    BEGIN
      UPDATE public.drive_folders SET archived = p_archived WHERE id = o.id;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    PERFORM app._drive_log(CASE WHEN p_archived THEN 'folder_archive' ELSE 'folder_unarchive' END, NULL, o.id, NULL, NULL);
  END
  $$;

-- Replaces the folder's rules: p_rules = [{"role_id": uuid, "level": "read" | "write"}, ...]. An
-- empty list = the folder takes its parent's rules again. Roles of the company only (else
-- not_found); the owner role is never listed (owners always pass) -> invalid_event.
CREATE FUNCTION app.drive_set_folder_access(p_folder uuid, p_rules jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r jsonb;
    v_role uuid;
    v_level text;
    v_seen uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_rules IS NULL OR jsonb_typeof(p_rules) <> 'array' OR jsonb_array_length(p_rules) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder FOR UPDATE;
    DELETE FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = p_folder;
    FOR r IN SELECT x FROM jsonb_array_elements(p_rules) x LOOP
      IF jsonb_typeof(r) <> 'object' OR jsonb_typeof(r -> 'role_id') <> 'string' OR jsonb_typeof(r -> 'level') <> 'string' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_role := (r ->> 'role_id')::uuid;
      v_level := r ->> 'level';
      IF v_level NOT IN ('read', 'write') OR v_role = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.company_roles x WHERE x.company_id = c AND x.id = v_role AND x.is_owner) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || v_role;
      INSERT INTO public.drive_folder_access (company_id, folder_id, role_id, level) VALUES (c, p_folder, v_role, v_level);
    END LOOP;
    PERFORM app._drive_log('rights', NULL, p_folder, NULL, jsonb_build_object('rules', p_rules));
  END
  $$;

ALTER FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) OWNER TO app_owner;
ALTER FUNCTION app.drive_move_folder(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.drive_archive_folder(uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.drive_set_folder_access(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_move_folder(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_archive_folder(uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_set_folder_access(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_save_folder_once(uuid, uuid, uuid, text, text, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_move_folder(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_archive_folder(uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_set_folder_access(uuid, jsonb) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 13. Tags (drive.manage), usage (drive.view), storage quota (admin login only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.drive_save_tag_category(p_id uuid, p_name text, p_folder uuid, p_position integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    v_name text;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    v_name := app._drive_clean_name(p_name, 60);
    IF p_position IS NOT NULL AND (p_position < 0 OR p_position > 100000) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_folder IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.drive_tag_categories (company_id, folder_id, name, position)
        VALUES (c, p_folder, v_name, coalesce(p_position, 0)) RETURNING id INTO v;
      ELSE
        UPDATE public.drive_tag_categories SET name = v_name, folder_id = p_folder, position = coalesce(p_position, position)
         WHERE company_id = c AND id = p_id RETURNING id INTO v;
        IF v IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.drive_save_tag(p_id uuid, p_category uuid, p_name text, p_color integer, p_position integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    v_name text;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    c := app.current_company_id();
    v_name := app._drive_clean_name(p_name, 60);
    IF (p_color IS NOT NULL AND (p_color < 0 OR p_color > 11)) OR (p_position IS NOT NULL AND (p_position < 0 OR p_position > 100000)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_tag_categories g WHERE g.company_id = c AND g.id = p_category) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.drive_tags (company_id, category_id, name, color, position)
        VALUES (c, p_category, v_name, coalesce(p_color, 0), coalesce(p_position, 0)) RETURNING id INTO v;
      ELSE
        UPDATE public.drive_tags SET category_id = p_category, name = v_name, color = coalesce(p_color, color), position = coalesce(p_position, position)
         WHERE company_id = c AND id = p_id RETURNING id INTO v;
        IF v IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.drive_usage() RETURNS TABLE (bytes_used bigint, quota_bytes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('drive.view');
    RETURN QUERY SELECT coalesce(s.bytes_used, 0)::bigint, coalesce(s.quota_bytes, 1073741824)::bigint
                   FROM (SELECT 1) one
                   LEFT JOIN public.company_storage s ON s.company_id = app.current_company_id();
  END
  $$;

-- Admin login only (never granted to app_user): set a company's quota in bytes.
CREATE FUNCTION app.admin_set_storage_quota(p_company_id uuid, p_quota_bytes bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_quota_bytes IS NULL OR p_quota_bytes < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.companies c WHERE c.id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.company_storage (company_id, quota_bytes) VALUES (p_company_id, p_quota_bytes)
      ON CONFLICT (company_id) DO UPDATE SET quota_bytes = EXCLUDED.quota_bytes;
  END
  $$;

ALTER FUNCTION app.drive_save_tag_category(uuid, text, uuid, integer) OWNER TO app_owner;
ALTER FUNCTION app.drive_save_tag(uuid, uuid, text, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.drive_usage() OWNER TO app_owner;
ALTER FUNCTION app.admin_set_storage_quota(uuid, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_save_tag_category(uuid, text, uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_save_tag(uuid, uuid, text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_usage() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.admin_set_storage_quota(uuid, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_save_tag_category(uuid, text, uuid, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_save_tag(uuid, uuid, text, integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.drive_usage() TO app_user;
