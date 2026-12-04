-- 1222: W5-5b — RH gatekeeper BEFORE any AI, enforced in the database (three locks).
-- REVIEW STOP: SECURITY - second review (RH privacy wall, AI channel enforcement, DB triggers).
--
-- 1. inbox_items.hr_gate ('pending', 'clear', 'hr', 'unknown') default 'pending', hr_gate_reason,
--    hr_drive_document_id (FK to drive_documents).
-- 2. Platform table public.inbox_hr_terms (term, lang 'fr'|'ar', strength 'strong'|'weak') seeded
--    with FR + AR strong and weak terms per W5 spec §5.2. RLS enabled, no app_user write grant.
-- 3. app.inbox_hr_route(p_item): files an HR-flagged inbox item's pages under the walled RH Drive
--    tree (drive_folders.system_key = 'rh', walled by 0950 / 1135 / 1137), switching files.kind
--    to 'drive' and updating company_storage.
-- 4. app.inbox_release_from_rh(p_id): requires BOTH inbox.process AND employees.edit (RH rights),
--    refuses AI channel, restores files to kind 'inbox', trashes RH drive doc, audited.
-- 5. app.inbox_confirm_not_hr(p_id): requires inbox.process, refuses AI channel, clears 'unknown' /
--    'pending' items after human inspection ("Ce n'est pas un document RH").
-- 6. auth.inbox_apply_hr_gate(p_item, p_gate, p_reason) + auth.inbox_hr_terms_list() (app_auth only):
--    server-side gatekeeper writes result immediately after upload and routes 'hr' items to RH.
-- 7. THREE MANDATORY DATABASE LOCKS:
--    (a) intake.next_jobs (restated from APPLIED LAST: db/migrations/0200_inbox_reader.sql) returns
--        ONLY hr_gate = 'clear' (and accepted if external).
--    (b) Trigger inbox_items_hr_gate_lock (BEFORE INSERT OR UPDATE) refuses status IN ('reading',
--        'proposed') for any hr_gate <> 'clear' (or unaccepted external item).
--    (c) inbox_items_select, files_select, audit_log_select, app._inbox_access(4-arg),
--        app._inbox_file_visible, app.inbox_open_file, app.inbox_list, app.inbox_counts,
--        app.inbox_get, app.inbox_bin_once, app.inbox_restore_once, app.inbox_bin_list
--        hide hr_gate IN ('hr', 'unknown', 'pending') when app._payroll_ai_channel() is true
--        (even for owner!). Non-RH humans also cannot read hr_gate = 'hr' items/files/audit rows.
-- 8. Restated from APPLIED LAST:
--    - intake.next_jobs (0200_inbox_reader.sql)
--    - audit_log_select (1188_cheque_payroll_wall_hardening.sql:76, from 0959_payslips.sql:347)
--    - app._inbox_audit_mask, app._inbox_file_visible, app._inbox_lock, app.inbox_list,
--      app.inbox_counts, app.inbox_get, app.inbox_bin_once, app.inbox_restore_once,
--      app.inbox_bin_list, app._inbox_may_bin, app._inbox_json (0116_inbox_bin.sql / 1220)
--    - app.inbox_reclassify, app.inbox_create_draft, app.inbox_retry, app.inbox_open_file (0115 / 1220)
--    - app.inbox_accept_external (1220)
--    - app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb) (0075_bill_without_file.sql)
--      and app._propose_supplier_bill_with_order(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid)
--      (0099_achats_a3d.sql:492 renamed by 0564_supplier_bill_fixes.sql:150): allow attaching an
--      accepted, hr_gate='clear' inbox file directly via bills.propose (with or without a PO).
--    - Legacy 3-arg app._inbox_access(uuid,uuid,text) dropped once all callers use 4-arg.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns on inbox_items + backfill pre-W5-5 rows + platform table public.inbox_hr_terms
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.inbox_items
  ADD COLUMN hr_gate text NOT NULL DEFAULT 'pending'
    CHECK (hr_gate IN ('pending', 'clear', 'hr', 'unknown'));
ALTER TABLE public.inbox_items
  ADD COLUMN hr_gate_reason text
    CHECK (hr_gate_reason IS NULL OR length(hr_gate_reason) BETWEEN 1 AND 200);
ALTER TABLE public.inbox_items
  ADD COLUMN hr_drive_document_id uuid;
-- Gate back-off (Fable S3): failed gate rounds for a still-pending item, and when it may be tried again.
ALTER TABLE public.inbox_items
  ADD COLUMN hr_gate_failures integer NOT NULL DEFAULT 0 CHECK (hr_gate_failures BETWEEN 0 AND 100);
ALTER TABLE public.inbox_items
  ADD COLUMN hr_gate_next_at timestamptz;
ALTER TABLE public.inbox_items
  ADD CONSTRAINT inbox_items_hr_drive_doc_fk
    FOREIGN KEY (company_id, hr_drive_document_id) REFERENCES public.drive_documents (company_id, id);

-- Backfill items already read/decided before W5-5 landed; leave 'received', 'reading', 'failed', 'not_read'
-- at 'pending' for the gatekeeper pre-pass, and reset any in-flight 'reading' row back to 'received'.
ALTER TABLE public.inbox_items DISABLE TRIGGER inbox_items_frozen;
UPDATE public.inbox_items
   SET hr_gate = 'clear',
       hr_gate_reason = 'pre_w5_5'
 WHERE status IN ('proposed', 'needs_check', 'drafted', 'done', 'rejected')
   AND hr_gate = 'pending';
UPDATE public.inbox_items
   SET status = 'received',
       next_attempt_at = coalesce(next_attempt_at, now())
 WHERE status = 'reading'
   AND hr_gate = 'pending';
ALTER TABLE public.inbox_items ENABLE TRIGGER inbox_items_frozen;

CREATE INDEX inbox_items_hr_gate_idx ON public.inbox_items (company_id, hr_gate) WHERE binned_at IS NULL;

-- Platform reference table (global, no company_id; allowlisted in db/test/rls-meta.test.ts).
CREATE TABLE public.inbox_hr_terms (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  term     text NOT NULL CHECK (term = btrim(term) AND length(term) BETWEEN 2 AND 120),
  lang     text NOT NULL CHECK (lang IN ('fr', 'ar')),
  strength text NOT NULL CHECK (strength IN ('strong', 'weak')),
  UNIQUE (lang, term)
);
ALTER TABLE public.inbox_hr_terms OWNER TO app_owner;
ALTER TABLE public.inbox_hr_terms ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inbox_hr_terms FROM PUBLIC, app_user, app_auth;

-- Seeded with FR + AR strong and weak terms per W5 architecture spec §5.2.
-- French terms are stored lowercased and unaccented (the matcher normalizes accents/punctuation).
INSERT INTO public.inbox_hr_terms (term, lang, strength) VALUES
  -- French strong (1 hit -> hr)
  ('bulletin de paie', 'fr', 'strong'),
  ('bulletin de salaire', 'fr', 'strong'),
  ('fiche de paie', 'fr', 'strong'),
  ('contrat de travail', 'fr', 'strong'),
  ('carte de sejour', 'fr', 'strong'),
  ('carte nationale d identite', 'fr', 'strong'),
  ('attestation de salaire', 'fr', 'strong'),
  ('attestation de travail', 'fr', 'strong'),
  ('bordereau de declaration des salaires', 'fr', 'strong'),
  ('certificat medical', 'fr', 'strong'),
  -- Arabic strong (1 hit -> hr)
  ('ورقة الأداء', 'ar', 'strong'),
  ('كشف الراتب', 'ar', 'strong'),
  ('بيان الراتب', 'ar', 'strong'),
  ('عقد العمل', 'ar', 'strong'),
  ('عقد الشغل', 'ar', 'strong'),
  ('بطاقة الإقامة', 'ar', 'strong'),
  ('البطاقة الوطنية للتعريف', 'ar', 'strong'),
  ('بطاقة التعريف الوطنية', 'ar', 'strong'),
  ('شهادة الأجر', 'ar', 'strong'),
  ('شهادة العمل', 'ar', 'strong'),
  ('بيان التصريح بالأجور', 'ar', 'strong'),
  ('جدول التصريح بالأجور', 'ar', 'strong'),
  ('شهادة طبية', 'ar', 'strong'),
  -- French weak (2 hits, or 1 hit + CIN pattern -> hr; single CNSS footer on supplier invoice stays clear)
  ('cnss', 'fr', 'weak'),
  ('cin', 'fr', 'weak'),
  ('cnie', 'fr', 'weak'),
  ('salaire', 'fr', 'weak'),
  ('amo', 'fr', 'weak'),
  ('cimr', 'fr', 'weak'),
  -- Arabic weak
  ('الصندوق الوطني للضمان الاجتماعي', 'ar', 'weak'),
  ('الضمان الاجتماعي', 'ar', 'weak'),
  ('ب ت و', 'ar', 'weak'),
  ('الأجر', 'ar', 'weak'),
  ('الراتب', 'ar', 'weak'),
  ('التأمين الإجباري عن المرض', 'ar', 'weak'),
  ('التقاعد التكميلي', 'ar', 'weak');

CREATE FUNCTION auth.inbox_hr_terms_list()
  RETURNS TABLE (term text, lang text, strength text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT t.term, t.lang, t.strength FROM public.inbox_hr_terms t ORDER BY t.strength, t.lang, t.term
  $$;

CREATE FUNCTION app.inbox_hr_terms_list()
  RETURNS TABLE (term text, lang text, strength text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN QUERY
      SELECT t.term, t.lang, t.strength FROM public.inbox_hr_terms t ORDER BY t.strength, t.lang, t.term;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. LOCK (b): Trigger refusing 'reading' / 'proposed' for any hr_gate <> 'clear'
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_inbox_hr_gate_lock() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.status IN ('reading', 'proposed') THEN
      IF NEW.hr_gate IS DISTINCT FROM 'clear' THEN
        RAISE EXCEPTION 'hr_gate_blocked';
      END IF;
      IF NEW.external AND NEW.accepted_at IS NULL THEN
        RAISE EXCEPTION 'hr_gate_blocked';
      END IF;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER inbox_items_hr_gate_lock
  BEFORE INSERT OR UPDATE ON public.inbox_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_hr_gate_lock();

-- ---------------------------------------------------------------------------------------------
-- 3. LOCK (c): AI channel privacy wall on inbox_items and inbox files (even for owner!)
-- ---------------------------------------------------------------------------------------------

-- 4-arg access helper: enforces AI channel wall for hr_gate <> 'clear' (even owner!),
-- and hides hr_gate = 'hr' from non-RH humans (requires employees.edit).
CREATE FUNCTION app._inbox_access(p_company uuid, p_sender uuid, p_class text, p_hr_gate text) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_company IS DISTINCT FROM app.current_company_id() OR app.current_user_id() IS NULL THEN
      RETURN 'none';
    END IF;
    -- Lock (c): on an AI channel (voice, text chat, MCP), non-clear rows are invisible even to owners.
    IF app._payroll_ai_channel() AND coalesce(p_hr_gate, 'pending') <> 'clear' THEN
      RETURN 'none';
    END IF;
    -- An HR-routed item is restricted to RH-entitled humans (employees.edit + inbox.view).
    IF p_hr_gate = 'hr' THEN
      IF app.has_permission('employees.edit') AND app.has_permission('inbox.view') THEN
        RETURN 'full';
      END IF;
      RETURN 'none';
    END IF;
    IF app.has_permission('inbox.view') AND (
         CASE
           WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN app.has_permission('purchases.view')
           WHEN p_class = 'payment_proof' THEN app.has_permission('payments.view') OR app.has_permission('supplier_payments.view')
           WHEN p_class = 'customer_order' THEN app.has_permission('sales.view')
           ELSE true
         END) THEN
      RETURN 'full';
    END IF;
    IF p_sender IS NOT NULL AND p_sender = app.current_user_id() THEN
      RETURN 'own';
    END IF;
    RETURN 'none';
  END
  $$;

-- Restated policy from 1220 / 0116_inbox_bin.sql with Lock (c) explicit in the policy qual.
DROP POLICY inbox_items_select ON public.inbox_items;
CREATE POLICY inbox_items_select ON public.inbox_items FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND binned_at IS NULL
    AND (NOT (SELECT app._payroll_ai_channel()) OR hr_gate = 'clear')
    AND app._inbox_access(company_id, sender_user_id, class, hr_gate) <> 'none'
  );

-- Restated from 1220 / 0116_inbox_bin.sql (lines 377-390): enforces Lock (c) on inbox files.
CREATE OR REPLACE FUNCTION app._inbox_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ai boolean := app._payroll_ai_channel();
  BEGIN
    IF EXISTS (SELECT 1 FROM public.inbox_item_files f
                 JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
                WHERE f.company_id = app.current_company_id()
                  AND f.file_id = p_file
                  AND i.binned_at IS NULL
                  AND (NOT v_ai OR i.hr_gate = 'clear')
                  AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none') THEN
      RETURN true;
    END IF;
    IF app.has_permission('purchases.view') AND EXISTS (
         SELECT 1 FROM public.inbox_item_files f
           JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
          WHERE f.company_id = app.current_company_id()
            AND f.file_id = p_file
            AND i.linked_type IN ('supplier_invoice', 'receipt')
            AND i.linked_id IS NOT NULL
            AND i.binned_at IS NULL
            AND i.hr_gate <> 'hr'
            AND (NOT v_ai OR i.hr_gate = 'clear')) THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- Restated from 1220 / 0116_inbox_bin.sql (lines 114-129): loose inbox files hidden on AI channel too.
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
      OR (kind = 'face' AND app._face_file_visible(id))
      OR (kind = 'inbox' AND (app._inbox_file_visible(id)
                              OR (NOT (SELECT app._payroll_ai_channel())
                                  AND created_by IS NOT NULL
                                  AND created_by = app.current_user_id()
                                  AND app._inbox_file_loose(id))))
    )
  );

-- Restated from 1220 / 0115_inbox.sql (lines 332-350): loose inbox files refused on AI channel.
CREATE OR REPLACE FUNCTION app.inbox_open_file(p_file uuid) RETURNS TABLE (key_id uuid, wrapped_key text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    f public.files%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    c := app.current_company_id();
    SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = p_file AND x.kind = 'inbox';
    IF NOT FOUND OR NOT (app._inbox_file_visible(p_file)
                         OR (NOT app._payroll_ai_channel()
                             AND f.created_by IS NOT NULL
                             AND f.created_by = app.current_user_id()
                             AND app._inbox_file_loose(p_file))) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY SELECT k.id, k.wrapped_key FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;

-- Restated from 1220 / 0116_inbox_bin.sql (lines 135-144): also masks hr_gate_reason and hr_drive_document_id.
CREATE OR REPLACE FUNCTION app._inbox_audit_mask(p jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL ELSE
      p || jsonb_build_object(
        'note', CASE WHEN p -> 'note' IS NULL OR jsonb_typeof(p -> 'note') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'extracted', CASE WHEN p -> 'extracted' IS NULL OR jsonb_typeof(p -> 'extracted') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'external_sender', CASE WHEN p -> 'external_sender' IS NULL OR jsonb_typeof(p -> 'external_sender') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'hr_gate_reason', CASE WHEN p -> 'hr_gate_reason' IS NULL OR jsonb_typeof(p -> 'hr_gate_reason') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'hr_drive_document_id', CASE WHEN p -> 'hr_drive_document_id' IS NULL OR jsonb_typeof(p -> 'hr_drive_document_id') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END)
    END
  $$;

-- Restated from APPLIED LAST db/migrations/1188_cheque_payroll_wall_hardening.sql (lines 76-83; itself from
-- 0959_payslips.sql:347), keeping its cheque payroll-wall term (app._audit_row_payroll_cheque_visible):
-- hides non-clear inbox_items audit rows on AI channel (even for owner) and hides hr_gate = 'hr'
-- inbox_items audit rows from audit.view holders without employees.edit.
ALTER POLICY audit_log_select ON public.audit_log
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.has_permission('audit.view'))
    AND NOT (table_name = ANY ((SELECT app._audit_hidden_tables())::text[]))
    AND NOT (table_name = ANY ((SELECT app._audit_payroll_walled_tables())::text[]))
    AND app._audit_row_payroll_cheque_visible(table_name, old_row, new_row)
    AND (
      table_name <> 'inbox_items'
      OR (
        NOT ((SELECT app._payroll_ai_channel())
             AND (coalesce(new_row ->> 'hr_gate', old_row ->> 'hr_gate', 'pending') <> 'clear'
                  OR coalesce(old_row ->> 'hr_gate', 'clear') = 'hr'))
        AND NOT ((coalesce(new_row ->> 'hr_gate', '') = 'hr' OR coalesce(old_row ->> 'hr_gate', '') = 'hr')
                 AND NOT (SELECT app.has_permission('employees.edit')))
      )
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 4. RH routing, gatekeeper application, confirmation & release
-- ---------------------------------------------------------------------------------------------

-- Private helper (owned by app_owner; REVOKED from PUBLIC, app_user, app_auth — never callable directly
-- and relies on zero session GUCs). Files an inbox item's pages under drive_folders.system_key = 'rh'.
CREATE FUNCTION app._inbox_hr_route_internal(p_item uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_rh_folder uuid;
    v_owner uuid;
    v_doc uuid;
    v_name text;
    v_total_bytes bigint := 0;
    v_page record;
  BEGIN
    PERFORM app._payroll_wall();
    IF p_item IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF r.hr_drive_document_id IS NOT NULL THEN
      RETURN r.hr_drive_document_id;
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    SELECT f.id INTO v_rh_folder
      FROM public.drive_folders f
     WHERE f.company_id = r.company_id AND f.system_key = 'rh';
    IF v_rh_folder IS NULL THEN
      INSERT INTO public.drive_folders (company_id, name, system_key, position)
        VALUES (r.company_id, 'RH', 'rh', 40)
        ON CONFLICT (company_id, system_key) WHERE system_key IS NOT NULL DO NOTHING;
      SELECT f.id INTO v_rh_folder
        FROM public.drive_folders f
       WHERE f.company_id = r.company_id AND f.system_key = 'rh';
    END IF;

    -- Resolve valid actor owner for drive_documents (must exist in app.company_record_actors).
    v_owner := r.sender_user_id;
    IF v_owner IS NULL AND r.upload_link_id IS NOT NULL THEN
      SELECT l.created_by INTO v_owner
        FROM public.inbox_upload_links l
       WHERE l.company_id = r.company_id AND l.id = r.upload_link_id;
    END IF;
    IF v_owner IS NULL THEN
      SELECT m.user_id INTO v_owner
        FROM public.memberships m
        JOIN public.company_roles cr ON cr.company_id = m.company_id AND cr.id = m.role_id
       WHERE m.company_id = r.company_id AND m.active AND cr.is_owner
       ORDER BY m.created_at
       LIMIT 1;
    END IF;
    IF v_owner IS NULL THEN
      SELECT a.user_id INTO v_owner
        FROM app.company_record_actors a
       WHERE a.company_id = r.company_id
       LIMIT 1;
    END IF;
    IF v_owner IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    v_name := 'RH-' || left(replace(app.casablanca_local(r.received_at), ':', 'h'), 16) || '-' || left(r.id::text, 8);

    INSERT INTO public.drive_documents (company_id, folder_id, name, current_version, owner_id, source, doc_type)
    VALUES (
      r.company_id,
      v_rh_folder,
      v_name,
      greatest(1, (SELECT count(*)::integer FROM public.inbox_item_files x WHERE x.company_id = r.company_id AND x.item_id = r.id)),
      v_owner,
      'inbox',
      'rh_inbox'
    )
    RETURNING id INTO v_doc;

    FOR v_page IN
      SELECT x.page_no, fl.id AS file_id, fl.bytes, fl.sha256, fl.kind
        FROM public.inbox_item_files x
        JOIN public.files fl ON fl.company_id = x.company_id AND fl.id = x.file_id
       WHERE x.company_id = r.company_id AND x.item_id = r.id
       ORDER BY x.page_no
    LOOP
      IF v_page.kind <> 'drive' THEN
        UPDATE public.files
           SET kind = 'drive',
               created_by = coalesce(created_by, v_owner)
         WHERE company_id = r.company_id AND id = v_page.file_id;
        v_total_bytes := v_total_bytes + v_page.bytes;
      END IF;
      INSERT INTO public.drive_document_versions (company_id, document_id, version_no, file_id, bytes, sha256, note, created_by)
      VALUES (r.company_id, v_doc, v_page.page_no, v_page.file_id, v_page.bytes, v_page.sha256, 'Routed by inbox RH gatekeeper', v_owner);
    END LOOP;

    IF v_total_bytes > 0 THEN
      INSERT INTO public.company_storage (company_id, bytes_used)
        VALUES (r.company_id, v_total_bytes)
        ON CONFLICT (company_id) DO UPDATE SET bytes_used = public.company_storage.bytes_used + EXCLUDED.bytes_used;
    END IF;

    INSERT INTO public.drive_events (company_id, user_id, action, document_id, version_no, detail)
    VALUES (r.company_id, v_owner, 'upload', v_doc, 1, jsonb_build_object('via', 'inbox_hr_gate', 'itemId', r.id));

    UPDATE public.inbox_items
       SET hr_gate = 'hr',
           hr_gate_reason = coalesce(hr_gate_reason, 'hr_routed'),
           hr_drive_document_id = v_doc,
           status = 'not_read',
           check_reason = 'hr_routed',
           next_attempt_at = NULL
     WHERE id = r.id;

    RETURN v_doc;
  END
  $$;

-- User-facing RH routing: ALWAYS enforces AI wall, inbox.process, current_company_id(), and full access.
-- Idempotent: returns existing hr_drive_document_id if already filed.
CREATE FUNCTION app.inbox_hr_route(p_item uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    IF p_item IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_items i
     WHERE i.company_id = app.current_company_id() AND i.id = p_item AND i.binned_at IS NULL
     FOR UPDATE;
    IF NOT FOUND OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) <> 'full' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._inbox_hr_route_internal(r.id);
  END
  $$;

-- Server-side gatekeeper page loader (app_auth only): returns pages + wrapped company key ONLY
-- while hr_gate = 'pending' and not binned, so member uploads can be gated locally without AI.
-- Fable re-check (head 34df49d3): also returns the public-link sender's type tile and file name
-- (external_sender), so the gate timer judges a public item on the same inputs as the inline gate.
CREATE FUNCTION auth.inbox_item_gate_pages(p_item uuid)
  RETURNS TABLE (
    company_id uuid,
    file_id uuid,
    page_no integer,
    mime text,
    key_id uuid,
    wrapped_key text,
    note text,
    type_tile text,
    filename text
  )
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_actor uuid;
  BEGIN
    IF p_item IS NULL THEN
      RETURN;
    END IF;
    SELECT * INTO r FROM public.inbox_items i
     WHERE i.id = p_item AND i.hr_gate = 'pending' AND i.binned_at IS NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT m.user_id INTO v_actor
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = r.company_id AND m.active AND u.active
     ORDER BY m.user_id
     LIMIT 1;
    IF v_actor IS NULL THEN
      RETURN;
    END IF;
    PERFORM set_config('app.company_id', r.company_id::text, true),
            set_config('app.user_id', v_actor::text, true),
            set_config('app.device_id', '', true);
    RETURN QUERY
      SELECT f.company_id, f.file_id, f.page_no, fl.mime, k.id, k.wrapped_key, r.note,
             r.external_sender ->> 'typeTile', r.external_sender ->> 'filename'
        FROM public.inbox_item_files f
        JOIN public.files fl ON fl.company_id = f.company_id AND fl.id = f.file_id
        JOIN public.company_file_keys k ON k.company_id = fl.company_id AND k.id = fl.key_id
       WHERE f.company_id = r.company_id AND f.item_id = r.id
       ORDER BY f.page_no;
    PERFORM set_config('app.user_id', '', true);
  END
  $$;

-- Server-side worker pre-pass queue (app_auth only): returns inbox items still waiting at hr_gate = 'pending'
-- (e.g. pre-W5-5 received/failed/not_read items or any item whose inline upload gate failed transiently).
CREATE FUNCTION auth.inbox_pending_gate_ids(p_limit integer DEFAULT 20)
  RETURNS TABLE (item_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT i.id AS item_id
      FROM public.inbox_items i
     WHERE i.hr_gate = 'pending'
       AND i.binned_at IS NULL
       AND i.status NOT IN ('drafted', 'done', 'rejected')
       -- Back-off (Fable S3): an item whose gate round failed waits until hr_gate_next_at, so it can never
       -- hold the head of the queue and block later items.
       AND (i.hr_gate_next_at IS NULL OR i.hr_gate_next_at <= now())
     ORDER BY coalesce(i.hr_gate_next_at, i.received_at) ASC, i.id
     LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
  $$;

-- Gate back-off (app_auth only; Fable S3): called by the gate worker when a round for a pending item gives
-- no verdict (no page rows, no active member, a page or key that cannot be read, any error). The item stays
-- 'pending' (never read: next_jobs only takes 'clear') and is tried again after 1, 2, 4, 8, 16 minutes; the
-- 6th failure sets it 'unknown' / 'gate_error' (needs a human "not RH", never 'clear'). Returns 'pending',
-- 'unknown' or 'skipped' (no longer pending: decided meanwhile, binned, or not found).
CREATE FUNCTION auth.inbox_gate_failed(p_item uuid)
  RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_failures integer;
  BEGIN
    IF p_item IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item FOR UPDATE;
    IF NOT FOUND OR r.hr_gate <> 'pending' OR r.binned_at IS NOT NULL OR r.status IN ('drafted', 'done', 'rejected') THEN
      RETURN 'skipped';
    END IF;
    v_failures := least(r.hr_gate_failures + 1, 100);
    IF v_failures >= 6 THEN
      UPDATE public.inbox_items SET hr_gate_failures = v_failures, hr_gate_next_at = NULL WHERE id = r.id;
      PERFORM auth.inbox_apply_hr_gate(r.id, 'unknown', 'gate_error');
      RETURN 'unknown';
    END IF;
    UPDATE public.inbox_items
       SET hr_gate_failures = v_failures,
           hr_gate_next_at = now() + least(interval '1 minute' * power(2, v_failures - 1), interval '1 hour')
     WHERE id = r.id;
    RETURN 'pending';
  END
  $$;

-- Server-side gatekeeper persistence (app_auth only): one-way transition from 'pending' -> 'clear'|'hr'|'unknown'.
-- Idempotent when re-applied with the same verdict; raises already_decided if attempting to flip an existing verdict.
CREATE FUNCTION auth.inbox_apply_hr_gate(p_item uuid, p_gate text, p_reason text)
  RETURNS TABLE (hr_gate text, drive_document_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 200), '');
    v_doc uuid;
  BEGIN
    IF p_item IS NULL OR p_gate IS NULL OR p_gate NOT IN ('clear', 'hr', 'unknown') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.hr_gate <> 'pending' THEN
      IF r.hr_gate = p_gate THEN
        RETURN QUERY SELECT r.hr_gate, r.hr_drive_document_id;
        RETURN;
      END IF;
      RAISE EXCEPTION 'already_decided';
    END IF;

    IF p_gate = 'hr' THEN
      UPDATE public.inbox_items
         SET hr_gate = 'hr',
             hr_gate_reason = coalesce(v_reason, 'hr_keyword')
       WHERE id = r.id;
      v_doc := app._inbox_hr_route_internal(r.id);
      RETURN QUERY SELECT 'hr'::text, v_doc;
      RETURN;
    ELSIF p_gate = 'unknown' THEN
      UPDATE public.inbox_items
         SET hr_gate = 'unknown',
             hr_gate_reason = coalesce(v_reason, 'no_readable_text'),
             status = CASE WHEN status = 'received' THEN 'needs_check' ELSE status END,
             check_reason = CASE WHEN status = 'received' THEN 'hr_gate_unknown' ELSE check_reason END,
             next_attempt_at = NULL
       WHERE id = r.id;
      RETURN QUERY SELECT 'unknown'::text, NULL::uuid;
      RETURN;
    ELSE
      UPDATE public.inbox_items
         SET hr_gate = 'clear',
             hr_gate_reason = coalesce(v_reason, 'clear')
       WHERE id = r.id;
      RETURN QUERY SELECT 'clear'::text, NULL::uuid;
      RETURN;
    END IF;
  END
  $$;

-- Human confirmation for 'unknown' / 'pending' items ("Ce n'est pas un document RH").
-- Requires inbox.process; refuses 'hr' items (those require inbox.release_from_rh + RH rights) and AI channel.
CREATE FUNCTION app.inbox_confirm_not_hr(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.hr_gate = 'clear' THEN
      RETURN;
    END IF;
    IF r.hr_gate = 'hr' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected', 'reading') THEN
      RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
    END IF;
    UPDATE public.inbox_items
       SET hr_gate = 'clear',
           hr_gate_reason = 'confirmed_not_hr',
           status = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN 'received' ELSE status END,
           check_reason = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN NULL ELSE check_reason END,
           next_attempt_at = CASE WHEN status = 'needs_check' AND check_reason = 'hr_gate_unknown' THEN now() ELSE next_attempt_at END
     WHERE id = r.id;
  END
  $$;

-- False-positive release from RH ("Renvoyer vers la boîte"): requires BOTH inbox.process AND employees.edit (RH rights).
-- Refuses AI channel. Audited on inbox_items (audit_masked) and drive_events.
CREATE FUNCTION app.inbox_release_from_rh(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_bytes bigint := 0;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    PERFORM app.require_permission('employees.edit');
    r := app._inbox_lock(p_id);
    IF r.hr_gate <> 'hr' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected', 'reading') THEN
      RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
    END IF;

    SELECT coalesce(sum(fl.bytes), 0)::bigint INTO v_bytes
      FROM public.inbox_item_files x
      JOIN public.files fl ON fl.company_id = x.company_id AND fl.id = x.file_id
     WHERE x.company_id = r.company_id AND x.item_id = r.id AND fl.kind = 'drive';

    UPDATE public.files fl
       SET kind = 'inbox',
           created_by = CASE WHEN r.external THEN NULL ELSE fl.created_by END
      FROM public.inbox_item_files x
     WHERE x.company_id = r.company_id AND x.item_id = r.id
       AND fl.company_id = x.company_id AND fl.id = x.file_id AND fl.kind = 'drive';

    IF v_bytes > 0 THEN
      UPDATE public.company_storage
         SET bytes_used = greatest(0, bytes_used - v_bytes)
       WHERE company_id = r.company_id;
    END IF;

    IF r.hr_drive_document_id IS NOT NULL THEN
      UPDATE public.drive_documents
         SET trashed_at = now(), trashed_by = app.current_user_id()
       WHERE company_id = r.company_id AND id = r.hr_drive_document_id AND trashed_at IS NULL;
      INSERT INTO public.drive_events (company_id, user_id, action, document_id, detail)
      VALUES (r.company_id, app.current_user_id(), 'trash', r.hr_drive_document_id,
              jsonb_build_object('via', 'inbox_release_from_rh', 'itemId', r.id));
    END IF;

    UPDATE public.inbox_items
       SET hr_gate = 'clear',
           hr_gate_reason = 'released_from_rh',
           hr_drive_document_id = NULL,
           status = 'received',
           check_reason = NULL,
           next_attempt_at = now()
     WHERE id = r.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. LOCK (a): intake.next_jobs restated from APPLIED LAST (0200_inbox_reader.sql)
-- ---------------------------------------------------------------------------------------------

-- Restated from db/migrations/0200_inbox_reader.sql (lines 114-143).
-- Returns ONLY hr_gate = 'clear' (and accepted if external).
CREATE OR REPLACE FUNCTION intake.next_jobs(p_limit integer) RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
  BEGIN
    FOR v IN SELECT i.id FROM public.inbox_items i
              WHERE i.ai_reserve_id IS NOT NULL AND (i.status <> 'reading' OR i.next_attempt_at <= now())
              FOR UPDATE SKIP LOCKED LOOP
      PERFORM intake._read_dead(v);
    END LOOP;
    UPDATE public.inbox_items i SET status = 'failed', check_reason = 'too_many_attempts', next_attempt_at = NULL
     WHERE i.status = 'reading' AND i.next_attempt_at <= now() AND i.attempts >= 5;
    RETURN QUERY
      WITH due AS (
        SELECT i.id FROM public.inbox_items i
         WHERE i.status IN ('received', 'reading')
           AND i.next_attempt_at <= now()
           AND i.attempts < 5
           AND i.binned_at IS NULL
           AND i.hr_gate = 'clear'
           AND (NOT i.external OR i.accepted_at IS NOT NULL)
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Restated inbox read/write functions with 4-arg _inbox_access, hr_gate, and AI wall
-- ---------------------------------------------------------------------------------------------

-- Restated from db/migrations/0116_inbox_bin.sql (lines 459-472).
CREATE OR REPLACE FUNCTION app._inbox_lock(p_id uuid) RETURNS public.inbox_items
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id FOR UPDATE;
    IF NOT FOUND OR r.binned_at IS NOT NULL
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) <> 'full' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- Restated from 1220 / db/migrations/0116_inbox_bin.sql (lines 192-201).
CREATE OR REPLACE FUNCTION app._inbox_may_bin(r public.inbox_items) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    IF app._payroll_ai_channel() AND r.hr_gate <> 'clear' THEN
      RETURN false;
    END IF;
    IF app.has_permission('inbox.process')
       AND app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) = 'full'
       AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected') THEN
      RETURN true;
    END IF;
    IF r.hr_gate <> 'hr'
       AND r.sender_user_id IS NOT NULL
       AND r.sender_user_id = app.current_user_id()
       AND app.has_permission('inbox.submit')
       AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read') THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- Restated from 1220 / db/migrations/0116_inbox_bin.sql (lines 579-611): adds hrGate, hrGateReason, hrDriveDocumentId.
CREATE OR REPLACE FUNCTION app._inbox_json(r public.inbox_items) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH a AS (SELECT app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) AS lvl)
    SELECT jsonb_build_object(
      'id', r.id,
      'channel', r.channel,
      'senderId', r.sender_user_id,
      'senderName', CASE WHEN r.external THEN coalesce(r.external_sender ->> 'name', r.external_sender ->> 'phone')
                         ELSE (SELECT u.display_name FROM public.users u WHERE u.id = r.sender_user_id) END,
      'external', r.external,
      'externalSender', CASE WHEN a.lvl = 'full' THEN r.external_sender END,
      'acceptedAtLocal', CASE WHEN r.accepted_at IS NULL THEN NULL ELSE app.casablanca_local(r.accepted_at) END,
      'acceptedByName', CASE WHEN r.accepted_by IS NULL THEN NULL
                             ELSE (SELECT u.display_name FROM public.users u WHERE u.id = r.accepted_by) END,
      'hrGate', r.hr_gate,
      'hrGateReason', CASE WHEN a.lvl = 'full' THEN r.hr_gate_reason END,
      'hrDriveDocumentId', CASE WHEN a.lvl = 'full' THEN r.hr_drive_document_id END,
      'receivedAtLocal', app.casablanca_local(r.received_at),
      'note', r.note,
      'class', r.class,
      'status', r.status,
      'checkReason', r.check_reason,
      'pages', (SELECT count(*) FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id),
      'firstFileId', (SELECT f.file_id FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id ORDER BY f.page_no LIMIT 1),
      'duplicateOf', r.duplicate_of,
      'linkedType', r.linked_type,
      'linkedId', r.linked_id,
      'full', a.lvl = 'full',
      'mine', coalesce(r.sender_user_id = app.current_user_id(), false),
      'partnerId', CASE WHEN a.lvl = 'full' THEN r.partner_id END,
      'partnerName', CASE WHEN a.lvl = 'full' AND r.partner_type = 'supplier'
                          THEN (SELECT s.name FROM public.suppliers s WHERE s.company_id = r.company_id AND s.id = r.partner_id) END,
      'matchBasis', CASE WHEN a.lvl = 'full' THEN r.match_basis END,
      'readPartnerName', CASE WHEN a.lvl = 'full' THEN r.extracted ->> 'partnerName' END,
      'reference', CASE WHEN a.lvl = 'full' THEN r.extracted ->> 'reference' END,
      'totalCentimes', CASE WHEN a.lvl = 'full' THEN (r.extracted -> 'totalCentimes') END
    )
    FROM a
  $$;

-- Restated from 1220: enforces 4-arg _inbox_access and AI wall.
CREATE OR REPLACE FUNCTION app.inbox_list(p_status text, p_class text, p_mine boolean, p_limit integer, p_offset integer, p_external boolean)
  RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ai boolean := app._payroll_ai_channel();
  BEGIN
    IF NOT (app.has_permission('inbox.view') OR app.has_permission('inbox.submit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT app._inbox_json(i)
        FROM public.inbox_items i
       WHERE i.company_id = app.current_company_id() AND i.binned_at IS NULL
         AND (NOT v_ai OR i.hr_gate = 'clear')
         AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none'
         AND (p_status IS NULL OR i.status = p_status)
         AND (p_class IS NULL OR (p_class = 'unread' AND i.class IS NULL) OR i.class = p_class)
         AND (NOT coalesce(p_mine, false) OR i.sender_user_id = app.current_user_id())
         AND (p_external IS NULL
              OR (p_external AND i.external)
              OR (NOT p_external AND (NOT i.external OR i.accepted_at IS NOT NULL)))
       ORDER BY i.received_at DESC, i.id
       LIMIT greatest(1, least(coalesce(p_limit, 80), 200)) OFFSET greatest(0, coalesce(p_offset, 0));
  END
  $$;

-- Restated from 1220 / 0116_inbox_bin.sql (lines 499-516): enforces AI wall and excludes hr-routed items from normal buckets.
CREATE OR REPLACE FUNCTION app.inbox_counts() RETURNS TABLE (bucket text, n integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ai boolean := app._payroll_ai_channel();
  BEGIN
    IF NOT (app.has_permission('inbox.view') OR app.has_permission('inbox.submit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      WITH v AS (
        SELECT i.class, i.status, i.external, i.accepted_at, i.hr_gate FROM public.inbox_items i
         WHERE i.company_id = app.current_company_id() AND i.binned_at IS NULL AND i.status NOT IN ('rejected', 'done')
           AND (NOT v_ai OR i.hr_gate = 'clear')
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class, i.hr_gate) <> 'none')
      SELECT coalesce(v.class, 'unread'), count(*)::integer FROM v WHERE (NOT v.external OR v.accepted_at IS NOT NULL) GROUP BY 1
      UNION ALL
      SELECT 'needs_check', count(*)::integer FROM v WHERE v.status = 'needs_check' AND (NOT v.external OR v.accepted_at IS NOT NULL)
      UNION ALL
      SELECT 'external', count(*)::integer FROM v WHERE v.external AND v.accepted_at IS NULL AND v.hr_gate <> 'hr';
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 519-552): enforces 4-arg _inbox_access & AI wall.
CREATE OR REPLACE FUNCTION app.inbox_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    lvl text;
    x jsonb;
  BEGIN
    IF NOT (app.has_permission('inbox.view') OR app.has_permission('inbox.submit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id AND i.binned_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF app._payroll_ai_channel() AND r.hr_gate <> 'clear' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    lvl := app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate);
    IF lvl = 'none' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    x := coalesce(r.extracted, '{}'::jsonb);
    RETURN app._inbox_json(r) || jsonb_build_object(
      'files', (SELECT coalesce(jsonb_agg(jsonb_build_object('fileId', f.file_id, 'page', f.page_no, 'mime', fl.mime) ORDER BY f.page_no), '[]'::jsonb)
                  FROM public.inbox_item_files f JOIN public.files fl ON fl.company_id = f.company_id AND fl.id = f.file_id
                 WHERE f.company_id = r.company_id AND f.item_id = r.id),
      'decidedAtLocal', CASE WHEN r.decided_at IS NULL THEN NULL ELSE app.casablanca_local(r.decided_at) END,
      'fields', CASE WHEN lvl = 'full' THEN jsonb_build_object(
                  'partnerName', x ->> 'partnerName', 'partnerIce', x ->> 'partnerIce', 'reference', x ->> 'reference',
                  'documentDate', x ->> 'documentDate', 'dueDate', x ->> 'dueDate',
                  'totalCentimes', x -> 'totalCentimes', 'vatCentimes', x -> 'vatCentimes',
                  'lowConfidence', coalesce(x -> 'lowConfidence', '[]'::jsonb),
                  'lines', coalesce(x -> 'lines', '[]'::jsonb)) END);
  END
  $$;

-- Restated from 1220: refuses accepting an HR-routed item (must release_from_rh first) and AI channel.
CREATE OR REPLACE FUNCTION app.inbox_accept_external(p_id uuid, p_accept boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app.require_permission('inbox.process');
    IF p_id IS NULL OR p_accept IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    r := app._inbox_lock(p_id);
    IF NOT r.external THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_accept THEN
      IF r.hr_gate = 'hr' THEN
        RAISE EXCEPTION 'hr_gate_blocked';
      END IF;
      IF r.accepted_at IS NOT NULL THEN
        RETURN;
      END IF;
      IF r.status IN ('drafted', 'done', 'rejected', 'reading') THEN
        RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
      END IF;
      UPDATE public.inbox_items
         SET accepted_by = app.current_user_id(),
             accepted_at = now()
       WHERE id = r.id;
    ELSE
      IF r.status = 'rejected' THEN
        RETURN;
      END IF;
      IF r.accepted_at IS NOT NULL OR r.status IN ('drafted', 'done', 'reading') THEN
        RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
      END IF;
      UPDATE public.inbox_items
         SET status = 'rejected',
             decided_by = app.current_user_id(),
             decided_at = now(),
             next_attempt_at = NULL
       WHERE id = r.id;
    END IF;
  END
  $$;

-- Restated from db/migrations/0115_inbox.sql (lines 440-467): checks 4-arg _inbox_access & hr_gate = 'clear'.
CREATE OR REPLACE FUNCTION app.inbox_reclassify(p_id uuid, p_class text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    IF p_class IS NULL OR p_class NOT IN ('supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    r := app._inbox_lock(p_id);
    IF r.hr_gate <> 'clear' THEN
      RAISE EXCEPTION 'hr_gate_blocked';
    END IF;
    IF r.status IN ('received', 'reading') THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF app._inbox_access(r.company_id, r.sender_user_id, p_class, r.hr_gate) <> 'full' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.inbox_items
       SET class = p_class,
           status = CASE WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN 'needs_check' ELSE 'proposed' END,
           check_reason = CASE WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN coalesce(check_reason, 'reclassified') ELSE NULL END
     WHERE id = r.id;
  END
  $$;

-- Restated from 1220 / db/migrations/0115_inbox.sql (lines 537-568): refuses non-clear hr_gate.
CREATE OR REPLACE FUNCTION app.inbox_create_draft(p_id uuid, p_supplier_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_supplier uuid;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.linked_id IS NOT NULL THEN
      RETURN r.linked_id;
    END IF;
    IF r.hr_gate <> 'clear' THEN
      RAISE EXCEPTION 'hr_gate_blocked';
    END IF;
    IF r.external AND r.accepted_at IS NULL THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF r.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION '%', CASE WHEN r.status IN ('received', 'reading') THEN 'not_ready' ELSE 'already_decided' END;
    END IF;
    IF r.class IS NULL OR r.class NOT IN ('supplier_invoice', 'delivery_slip') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_supplier_id IS NOT NULL THEN
      SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = r.company_id AND s.id = p_supplier_id;
      IF v_supplier IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      UPDATE public.inbox_items SET partner_type = 'supplier', partner_id = v_supplier, match_basis = 'manual' WHERE id = r.id;
    ELSIF r.partner_type = 'supplier' THEN
      v_supplier := r.partner_id;
    END IF;
    RETURN app._inbox_make_draft(r, v_supplier);
  END
  $$;

-- Restated from 1220 / db/migrations/0115_inbox.sql (lines 572-592): refuses non-clear hr_gate.
CREATE OR REPLACE FUNCTION app.inbox_retry(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.hr_gate <> 'clear' THEN
      RAISE EXCEPTION 'hr_gate_blocked';
    END IF;
    IF r.external AND r.accepted_at IS NULL THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF r.status IN ('received', 'reading') THEN
      RETURN;
    END IF;
    IF r.status NOT IN ('failed', 'not_read', 'needs_check', 'proposed') OR r.linked_id IS NOT NULL OR r.duplicate_of IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    -- Fable S2 (2026-12-04, P1-7): every retry gets a FRESH local RH verdict before a new read (the gate
    -- worker sets it; intake.next_jobs only takes 'clear'). Only a human "not RH" decision is kept. This
    -- also re-screens pre-W5-5 rows backfilled as 'clear' / 'pre_w5_5' without ever being gated.
    UPDATE public.inbox_items
       SET status = 'received', check_reason = NULL, attempts = 0, next_attempt_at = now(), class = NULL, extracted = NULL,
           partner_type = NULL, partner_id = NULL, match_basis = NULL,
           hr_gate = CASE WHEN hr_gate_reason IN ('confirmed_not_hr', 'released_from_rh') THEN hr_gate ELSE 'pending' END,
           hr_gate_reason = CASE WHEN hr_gate_reason IN ('confirmed_not_hr', 'released_from_rh') THEN hr_gate_reason ELSE NULL END,
           hr_gate_failures = 0, hr_gate_next_at = NULL
     WHERE id = r.id;
  END
  $$;

-- Restated from db/migrations/0075_bill_without_file.sql (lines 406-437, verified APPLIED LAST for 5-arg overload).
-- Allows attaching an accepted, hr_gate = 'clear' inbox file directly via bills.propose.
CREATE OR REPLACE FUNCTION app.propose_supplier_bill_once(p_event uuid, p_file_id uuid, p_kind app.payable_kind, p_header jsonb, p_lines jsonb)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
    c uuid;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_file_id, p_kind, p_header, p_lines)::text);
    v := app._event_begin(p_event, 'bill_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_file_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.files f
          WHERE f.company_id = c AND f.id = p_file_id
            AND (f.kind = 'document'
                 OR (f.kind = 'inbox'
                     AND app._inbox_file_visible(f.id)
                     AND EXISTS (SELECT 1 FROM public.inbox_item_files x
                                   JOIN public.inbox_items i ON i.company_id = x.company_id AND i.id = x.item_id
                                  WHERE x.company_id = c AND x.file_id = f.id
                                    AND i.binned_at IS NULL
                                    AND i.hr_gate = 'clear'
                                    AND (NOT i.external OR i.accepted_at IS NOT NULL))))) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NOT NULL AND app._file_in_use(c, 'file:' || p_file_id::text, NULL) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = c AND s.client_event_id = p_event) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app.propose_supplier_invoice(p_event, CASE WHEN p_file_id IS NULL THEN NULL ELSE 'file:' || p_file_id::text END, NULL,
                                      p_header, p_lines, p_kind);
    RETURN app._event_end(p_event, 'bill_propose', h, v);
  END
  $$;

-- Restated from APPLIED LAST db/migrations/0099_achats_a3d.sql (lines 492-557), renamed to
-- app._propose_supplier_bill_with_order by db/migrations/0564_supplier_bill_fixes.sql (line 150).
-- Allows attaching an accepted, hr_gate = 'clear' inbox file directly via 6-arg bills.propose (with a PO).
CREATE OR REPLACE FUNCTION app._propose_supplier_bill_with_order(p_event uuid, p_file_id uuid, p_kind app.payable_kind,
                                                                 p_header jsonb, p_lines jsonb, p_po_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    po public.purchase_orders;
    v_lines jsonb;
    v_header jsonb;
  BEGIN
    IF p_po_id IS NULL THEN
      RETURN app.propose_supplier_bill_once(p_event, p_file_id, p_kind, p_header, p_lines);
    END IF;
    PERFORM app.require_permission('purchases.draft');
    PERFORM app.require_permission('purchases.view');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_file_id, p_kind, p_header, p_lines, p_po_id)::text);
    v := app._event_begin(p_event, 'bill_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_kind IS DISTINCT FROM 'invoice' OR p_header IS NULL OR jsonb_typeof(p_header) <> 'object'
       OR p_lines IS NULL OR p_lines <> '[]'::jsonb THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_header, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                           'vat_centimes', 'corrects_id']);
    IF p_file_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.files f
          WHERE f.company_id = c AND f.id = p_file_id
            AND (f.kind = 'document'
                 OR (f.kind = 'inbox'
                     AND app._inbox_file_visible(f.id)
                     AND EXISTS (SELECT 1 FROM public.inbox_item_files x
                                   JOIN public.inbox_items i ON i.company_id = x.company_id AND i.id = x.item_id
                                  WHERE x.company_id = c AND x.file_id = f.id
                                    AND i.binned_at IS NULL
                                    AND i.hr_gate = 'clear'
                                    AND (NOT i.external OR i.accepted_at IS NOT NULL))))) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NOT NULL AND app._file_in_use(c, 'file:' || p_file_id::text, NULL) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = c AND s.client_event_id = p_event) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO po FROM public.purchase_orders o WHERE o.company_id = c AND o.id = p_po_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF po.status = 'draft' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF app._j_uuid(p_header, 'supplier_id') IS DISTINCT FROM po.supplier_id OR app._j_uuid(p_header, 'corrects_id') IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_lines := app._po_bill_lines(p_po_id);
    IF jsonb_array_length(v_lines) = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    v_header := p_header;
    IF app._j_bigint(p_header, 'total_centimes') IS NULL AND app._j_bigint(p_header, 'vat_centimes') IS NULL THEN
      v_header := v_header || jsonb_build_object(
        'total_centimes', (SELECT sum((e ->> 'line_total_centimes')::bigint) FROM jsonb_array_elements(v_lines) e),
        'vat_centimes', (SELECT sum((e ->> 'vat_centimes')::bigint) FROM jsonb_array_elements(v_lines) e));
    END IF;
    v := app.propose_supplier_invoice(p_event, CASE WHEN p_file_id IS NULL THEN NULL ELSE 'file:' || p_file_id::text END, NULL,
                                      v_header, v_lines, 'invoice');
    RETURN app._event_end(p_event, 'bill_propose', h, v);
  END
  $$;

-- Restated from APPLIED LAST db/migrations/0116_inbox_bin.sql (lines 204-301):
-- uses 4-arg app._inbox_access and rejects non-clear items on AI channel with not_found (no existence oracle).
CREATE OR REPLACE FUNCTION app.inbox_bin_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.inbox_items%ROWTYPE;
  BEGIN
    IF NOT (app.has_permission('inbox.submit') OR app.has_permission('inbox.process')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id)::text);
    v := app._event_begin(p_event, 'inbox_bin', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = c AND i.id = p_id FOR UPDATE;
    IF NOT FOUND
       OR (app._payroll_ai_channel() AND r.hr_gate <> 'clear')
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) = 'none' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.binned_at IS NULL THEN
      IF r.status = 'reading' THEN
        RAISE EXCEPTION 'not_ready';
      END IF;
      IF r.status IN ('drafted', 'done') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      IF NOT app._inbox_may_bin(r) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      UPDATE public.inbox_items SET binned_at = now(), binned_by = app.current_user_id() WHERE id = r.id;
    END IF;
    RETURN app._event_end(p_event, 'inbox_bin', h, r.id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.inbox_restore_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.inbox_items%ROWTYPE;
  BEGIN
    IF NOT (app.has_permission('inbox.submit') OR app.has_permission('inbox.process')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id)::text);
    v := app._event_begin(p_event, 'inbox_restore', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = c AND i.id = p_id FOR UPDATE;
    IF NOT FOUND
       OR (app._payroll_ai_channel() AND r.hr_gate <> 'clear')
       OR app._inbox_access(r.company_id, r.sender_user_id, r.class, r.hr_gate) = 'none'
       OR (r.binned_at IS NOT NULL AND r.binned_at <= now() - make_interval(days => app.inbox_bin_days())) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.binned_at IS NOT NULL THEN
      IF NOT app._inbox_may_bin(r) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      UPDATE public.inbox_items SET binned_at = NULL, binned_by = NULL WHERE id = r.id;
    END IF;
    RETURN app._event_end(p_event, 'inbox_restore', h, r.id);
  END
  $$;

CREATE OR REPLACE FUNCTION app.inbox_bin_list() RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT (app.has_permission('inbox.submit') OR app.has_permission('inbox.process')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT app._inbox_json(i) || jsonb_build_object(
               'binnedAtLocal', app.casablanca_local(i.binned_at),
               'binnedByName', (SELECT u.display_name FROM public.users u WHERE u.id = i.binned_by),
               'purgeOnLocal', app.casablanca_local(i.binned_at + make_interval(days => app.inbox_bin_days())))
        FROM public.inbox_items i
       WHERE i.company_id = app.current_company_id() AND i.binned_at IS NOT NULL
         AND i.binned_at > now() - make_interval(days => app.inbox_bin_days())
         AND (NOT app._payroll_ai_channel() OR i.hr_gate = 'clear')
         AND app._inbox_may_bin(i)
       ORDER BY i.binned_at DESC, i.id
       LIMIT 200;
  END
  $$;

-- Drop legacy 3-arg app._inbox_access(uuid, uuid, text): every policy and function now uses 4-arg.
DROP FUNCTION app._inbox_access(uuid, uuid, text);

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.tg_inbox_hr_gate_lock()',
    'app._inbox_audit_mask(jsonb)',
    'app._inbox_hr_route_internal(uuid)',
    'app._inbox_lock(uuid)',
    'app._inbox_may_bin(public.inbox_items)',
    'app._inbox_json(public.inbox_items)',
    'app._propose_supplier_bill_with_order(uuid,uuid,app.payable_kind,jsonb,jsonb,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user, app_auth', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.inbox_hr_terms_list()',
    'app._inbox_access(uuid,uuid,text,text)',
    'app._inbox_file_visible(uuid)',
    'app.inbox_open_file(uuid)',
    'app.inbox_hr_route(uuid)',
    'app.inbox_confirm_not_hr(uuid)',
    'app.inbox_release_from_rh(uuid)',
    'app.inbox_list(text,text,boolean,integer,integer,boolean)',
    'app.inbox_counts()',
    'app.inbox_get(uuid)',
    'app.inbox_bin_once(uuid,uuid)',
    'app.inbox_restore_once(uuid,uuid)',
    'app.inbox_bin_list()',
    'app.inbox_accept_external(uuid,boolean)',
    'app.inbox_reclassify(uuid,text)',
    'app.inbox_create_draft(uuid,uuid)',
    'app.inbox_retry(uuid)',
    'app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'intake.next_jobs(integer)',
    'auth.inbox_hr_terms_list()',
    'auth.inbox_item_gate_pages(uuid)',
    'auth.inbox_pending_gate_ids(integer)',
    'auth.inbox_apply_hr_gate(uuid,text,text)',
    'auth.inbox_gate_failed(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
