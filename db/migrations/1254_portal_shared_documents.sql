-- 1254 (W5-7f): Shared Drive documents on the customer portal + DB-enforced RH/identity block.
--
-- SECURITY:
--   * Nothing in the Drive is visible on the portal unless explicitly shared via public.portal_shared_documents.
--   * THREE-LAYER RH / IDENTITY BLOCK:
--       1. app.portal_share_document refuses any document in the RH folder tree (or unresolved ancestry),
--          linked to employee / attendance_sheet, or with identity doc_type (cin/cni/carte_sejour/passeport).
--       2. BEFORE INSERT OR UPDATE trigger on public.portal_shared_documents enforces the same rule even
--          against direct app_owner writes.
--       3. portal.documents_list and portal.file_open re-check the rule on read (so a document later moved
--          into RH, linked to an employee, or trashed disappears immediately).

CREATE TABLE public.portal_shared_documents (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  customer_id       uuid NOT NULL,
  drive_document_id uuid NOT NULL,
  shared_by         uuid,
  shared_at         timestamptz NOT NULL DEFAULT now(),
  revoked_at        timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, drive_document_id) REFERENCES public.drive_documents (company_id, id),
  FOREIGN KEY (company_id, shared_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE UNIQUE INDEX portal_shared_documents_active_uq
  ON public.portal_shared_documents (company_id, customer_id, drive_document_id)
  WHERE revoked_at IS NULL;
CREATE INDEX portal_shared_documents_doc_idx
  ON public.portal_shared_documents (company_id, drive_document_id)
  WHERE revoked_at IS NULL;

ALTER TABLE public.portal_shared_documents OWNER TO app_owner;
ALTER TABLE public.portal_shared_documents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_shared_documents FROM PUBLIC, app_user, app_portal;
GRANT SELECT ON public.portal_shared_documents TO app_user;

CREATE POLICY portal_shared_documents_select ON public.portal_shared_documents
  FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('portal.manage'))
         AND NOT (SELECT app._payroll_ai_channel()));

CREATE TRIGGER portal_shared_documents_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.portal_shared_documents
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 1. RH / identity document classifier (private to app_owner)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._drive_doc_is_rh_or_identity(
  p_company_id uuid,
  p_folder_id uuid,
  p_linked_type app.chatter_record_type,
  p_doc_type text
) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_root_key text;
  BEGIN
    IF p_company_id IS NULL OR p_folder_id IS NULL THEN
      RETURN true;
    END IF;
    -- Linked to an HR record anywhere in the Drive.
    IF p_linked_type IN ('employee', 'attendance_sheet') THEN
      RETURN true;
    END IF;
    -- Identity paper anywhere in the Drive (matches 1137).
    IF lower(coalesce(p_doc_type, '')) IN ('cin', 'cni', 'carte_sejour', 'passeport') THEN
      RETURN true;
    END IF;
    -- Walk up folder tree (depth bound 64): fail closed if unresolved or root is 'rh'.
    WITH RECURSIVE up (id, parent_id, system_key, depth) AS (
      SELECT f.id, f.parent_id, f.system_key, 0
        FROM public.drive_folders f
       WHERE f.company_id = p_company_id AND f.id = p_folder_id
      UNION ALL
      SELECT f.id, f.parent_id, f.system_key, u.depth + 1
        FROM public.drive_folders f
        JOIN up u ON f.company_id = p_company_id AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT up.system_key INTO v_root_key FROM up WHERE up.parent_id IS NULL;
    IF NOT FOUND OR v_root_key = 'rh' THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;
ALTER FUNCTION app._drive_doc_is_rh_or_identity(uuid, uuid, app.chatter_record_type, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._drive_doc_is_rh_or_identity(uuid, uuid, app.chatter_record_type, text) FROM PUBLIC, app_user, app_portal;

-- Defense-in-depth trigger: no RH or identity document can ever be inserted/activated in portal_shared_documents.
CREATE FUNCTION app._tg_portal_share_no_rh() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    IF NEW.revoked_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    SELECT * INTO d
      FROM public.drive_documents x
     WHERE x.company_id = NEW.company_id AND x.id = NEW.drive_document_id;
    IF NOT FOUND OR d.purged_at IS NOT NULL OR d.trashed_at IS NOT NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._drive_doc_is_rh_or_identity(d.company_id, d.folder_id, d.linked_type, d.doc_type) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app._tg_portal_share_no_rh() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._tg_portal_share_no_rh() FROM PUBLIC, app_user, app_portal;

CREATE TRIGGER portal_shared_documents_no_rh
  BEFORE INSERT OR UPDATE ON public.portal_shared_documents
  FOR EACH ROW EXECUTE FUNCTION app._tg_portal_share_no_rh();

-- ---------------------------------------------------------------------------------------------
-- 2. Company-side share / unshare / list functions
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.portal_share_document(p_customer_id uuid, p_drive_document_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    d public.drive_documents%ROWTYPE;
    v_id uuid;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    IF NOT app.customer_portal_enabled() THEN
      RAISE EXCEPTION 'portal_disabled';
    END IF;
    IF p_customer_id IS NULL OR p_drive_document_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id AND c.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO d
      FROM public.drive_documents x
     WHERE x.company_id = v_company AND x.id = p_drive_document_id AND x.purged_at IS NULL AND x.trashed_at IS NULL;
    IF NOT FOUND OR NOT app.drive_can_read(d.id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._drive_doc_is_rh_or_identity(v_company, d.folder_id, d.linked_type, d.doc_type) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    SELECT s.id INTO v_id
      FROM public.portal_shared_documents s
     WHERE s.company_id = v_company
       AND s.customer_id = p_customer_id
       AND s.drive_document_id = p_drive_document_id
       AND s.revoked_at IS NULL;
    IF FOUND THEN
      RETURN v_id;
    END IF;

    INSERT INTO public.portal_shared_documents (company_id, customer_id, drive_document_id, shared_by)
    VALUES (v_company, p_customer_id, p_drive_document_id, v_user)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.portal_share_document(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_share_document(uuid, uuid) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_share_document(uuid, uuid) TO app_user;

CREATE FUNCTION app.portal_unshare_document(p_share_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    IF p_share_id IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.portal_shared_documents
       SET revoked_at = coalesce(revoked_at, now())
     WHERE company_id = v_company AND id = p_share_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN true;
  END
  $$;
ALTER FUNCTION app.portal_unshare_document(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_unshare_document(uuid) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_unshare_document(uuid) TO app_user;

CREATE FUNCTION app.portal_shared_documents_list(
  p_customer_id uuid DEFAULT NULL,
  p_drive_document_id uuid DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('portal.manage');
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', s.id,
               'customerId', s.customer_id,
               'customerName', c.name,
               'driveDocumentId', s.drive_document_id,
               'documentName', d.name,
               'sharedAt', s.shared_at)
             ORDER BY s.shared_at DESC, s.id)
        FROM public.portal_shared_documents s
        JOIN public.customers c ON c.company_id = s.company_id AND c.id = s.customer_id
        JOIN public.drive_documents d ON d.company_id = s.company_id AND d.id = s.drive_document_id
       WHERE s.company_id = v_company
         AND s.revoked_at IS NULL
         AND d.purged_at IS NULL
         AND d.trashed_at IS NULL
         AND NOT app._drive_doc_is_rh_or_identity(d.company_id, d.folder_id, d.linked_type, d.doc_type)
         AND (p_customer_id IS NULL OR s.customer_id = p_customer_id)
         AND (p_drive_document_id IS NULL OR s.drive_document_id = p_drive_document_id)
    ), '[]'::jsonb);
  END
  $$;
ALTER FUNCTION app.portal_shared_documents_list(uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.portal_shared_documents_list(uuid, uuid) FROM PUBLIC, app_portal;
GRANT EXECUTE ON FUNCTION app.portal_shared_documents_list(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Portal read functions for shared documents (granted ONLY to app_portal)
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION portal.documents_list(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_items jsonb;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', d.id,
      'name', d.name,
      'mime', f.mime,
      'bytes', f.bytes,
      'sharedAt', s.shared_at
    ) ORDER BY s.shared_at DESC, d.id), '[]'::jsonb)
      INTO v_items
      FROM public.portal_shared_documents s
      JOIN public.drive_documents d ON d.company_id = s.company_id AND d.id = s.drive_document_id
      JOIN LATERAL (
        SELECT dv.file_id
          FROM public.drive_document_versions dv
         WHERE dv.company_id = d.company_id AND dv.document_id = d.id
         ORDER BY dv.version_no DESC, dv.created_at DESC
         LIMIT 1
      ) latest ON true
      JOIN public.files f ON f.company_id = d.company_id AND f.id = latest.file_id AND f.kind = 'drive'
     WHERE s.company_id = v.company_id
       AND s.customer_id = v.customer_id
       AND s.revoked_at IS NULL
       AND d.purged_at IS NULL
       AND d.trashed_at IS NULL
       AND NOT app._drive_doc_is_rh_or_identity(d.company_id, d.folder_id, d.linked_type, d.doc_type);

    RETURN jsonb_build_object('items', v_items);
  END
  $$;
ALTER FUNCTION portal.documents_list(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.documents_list(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.documents_list(text) TO app_portal;

-- portal.file_open: returns decryption metadata for ONE explicitly shared non-RH Drive document.
-- Note: public.company_file_keys has FORCE RLS on app.current_company_id(), so we set_config
-- transaction-locally to the verified session's company_id and clear it right after.
CREATE FUNCTION portal.file_open(p_token_hash text, p_document_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_doc record;
    v_wrapped text;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);
    IF p_document_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT d.id AS document_id, d.name, f.id AS file_id, f.mime, f.bytes, f.enc, f.key_id
      INTO v_doc
      FROM public.portal_shared_documents s
      JOIN public.drive_documents d ON d.company_id = s.company_id AND d.id = s.drive_document_id
      JOIN LATERAL (
        SELECT dv.file_id
          FROM public.drive_document_versions dv
         WHERE dv.company_id = d.company_id AND dv.document_id = d.id
         ORDER BY dv.version_no DESC, dv.created_at DESC
         LIMIT 1
      ) latest ON true
      JOIN public.files f ON f.company_id = d.company_id AND f.id = latest.file_id AND f.kind = 'drive'
     WHERE s.company_id = v.company_id
       AND s.customer_id = v.customer_id
       AND s.drive_document_id = p_document_id
       AND s.revoked_at IS NULL
       AND d.purged_at IS NULL
       AND d.trashed_at IS NULL
       AND NOT app._drive_doc_is_rh_or_identity(d.company_id, d.folder_id, d.linked_type, d.doc_type);

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF v_doc.enc = 'aesgcm-v1' THEN
      PERFORM set_config('portal.company_id', v.company_id::text, true);
      SELECT k.wrapped_key INTO v_wrapped
        FROM public.company_file_keys k
       WHERE k.company_id = v.company_id AND k.id = v_doc.key_id;
      PERFORM set_config('portal.company_id', '', true);
      IF v_wrapped IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    RETURN jsonb_build_object(
      'companyId', v.company_id,
      'documentId', v_doc.document_id,
      'fileId', v_doc.file_id,
      'keyId', v_doc.key_id,
      'wrappedKey', v_wrapped,
      'enc', v_doc.enc,
      'mime', v_doc.mime,
      'bytes', v_doc.bytes,
      'name', v_doc.name
    );
  END
  $$;
ALTER FUNCTION portal.file_open(text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.file_open(text, uuid) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.file_open(text, uuid) TO app_portal;

-- Allow portal.file_open (running as app_owner with verified portal session) to read the company's
-- wrapped Drive file key for the exact verified company. Same pattern as 0064:71 (app.key_probe);
-- WITH CHECK remains strictly app.current_company_id() and policy stays TO app_owner only.
ALTER POLICY company_file_keys_company ON public.company_file_keys
  USING (
    company_id = (SELECT app.current_company_id())
    OR current_setting('app.key_probe', true) = 'on'
    OR (
      nullif(current_setting('app.user_id', true), '') IS NULL
      AND nullif(current_setting('portal.company_id', true), '') IS NOT NULL
      AND company_id = nullif(current_setting('portal.company_id', true), '')::uuid
    )
  );

-- Restate portal.me from 1253_portal_reads.sql to return live documentsCount (same exact keys).
CREATE OR REPLACE FUNCTION portal.me(p_token_hash text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = portal, app, public, pg_temp
  AS $$
  DECLARE
    v record;
    v_today date := app._casablanca_day(now());
    v_has_logo boolean := false;
    v_total_open bigint := 0;
    v_overdue bigint := 0;
    v_credit bigint := 0;
    v_open_cnt integer := 0;
    v_overdue_cnt integer := 0;
    v_inv_cnt integer := 0;
    v_doc_cnt integer := 0;
  BEGIN
    SELECT * INTO v FROM portal._verify_session(p_token_hash);

    UPDATE portal.sessions
       SET last_seen_at = now()
     WHERE id = v.session_id
       AND last_seen_at < now() - interval '1 minute';

    PERFORM set_config('portal.company_id', v.company_id::text, true);
    SELECT EXISTS (
      SELECT 1 FROM public.company_onboarding_metadata m
       WHERE m.company_id = v.company_id AND m.logo_file_id IS NOT NULL
    ) INTO v_has_logo;
    PERFORM set_config('portal.company_id', '', true);

    SELECT coalesce(sum(o.open_centimes), 0)::bigint,
           coalesce(sum(o.open_centimes) FILTER (WHERE o.overdue_days > 0), 0)::bigint,
           coalesce(sum(o.credit_centimes), 0)::bigint,
           count(*) FILTER (WHERE o.open_centimes > 0)::int,
           count(*) FILTER (WHERE o.overdue_days > 0)::int
      INTO v_total_open, v_overdue, v_credit, v_open_cnt, v_overdue_cnt
      FROM app._document_open_for(v.company_id, 'in', v.customer_id, NULL, v_today) o;

    SELECT count(*)::int INTO v_inv_cnt
      FROM public.invoices i
     WHERE i.company_id = v.company_id
       AND i.customer_id = v.customer_id
       AND i.status = 'posted'
       AND i.kind IN ('invoice', 'opening', 'credit_note');

    SELECT count(*)::int INTO v_doc_cnt
      FROM public.portal_shared_documents s
      JOIN public.drive_documents d ON d.company_id = s.company_id AND d.id = s.drive_document_id
     WHERE s.company_id = v.company_id
       AND s.customer_id = v.customer_id
       AND s.revoked_at IS NULL
       AND d.purged_at IS NULL
       AND d.trashed_at IS NULL
       AND NOT app._drive_doc_is_rh_or_identity(d.company_id, d.folder_id, d.linked_type, d.doc_type);

    RETURN jsonb_build_object(
      'companyName', v.company_name,
      'portalCode', v.portal_code,
      'hasLogo', v_has_logo,
      'customerName', v.customer_name,
      'contactName', v.contact_name,
      'contactEmail', v.contact_email,
      'language', v.language,
      'totalOpenCentimes', v_total_open,
      'overdueCentimes', v_overdue,
      'creditCentimes', v_credit,
      'openInvoicesCount', v_open_cnt,
      'overdueInvoicesCount', v_overdue_cnt,
      'invoicesCount', v_inv_cnt,
      'documentsCount', v_doc_cnt
    );
  END
  $$;
ALTER FUNCTION portal.me(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION portal.me(text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION portal.me(text) TO app_portal;
