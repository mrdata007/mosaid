-- 0101: the RH-folder fix + the Drive purge (Ali decisions 10 and 16 of
-- docs/superpowers/plans/2026-11-18-plan-new-apps.md; Verdict C2a ruling 8 and the keeping rules
-- Ali approved in docs/superpowers/plans/2026-11-18-plan-construction.md; Verdict D1 ruling 8;
-- Verdict MP1 ruling 3: drive_level is restated from the 0068 body, in a file above 0100).
-- REVIEW STOP: personal data (ID card photos, faces), bytes removal.
--
-- 1. app.drive_level restated from 0068: the RH system root WITHOUT any rule needs employees.edit
--    (owner, admin, rh templates) instead of employees.view. The Checker and finance (employees.view,
--    no employees.edit) lose the RH tree; no template changes. The marches rule of 0068 is kept, the
--    other roots stay open, an explicit rule on RH still decides.
-- 2. The Checker's one photo: app.worker_check_photo(check, 'id' | 'face') — text.check, a
--    'worker_identity' check of the caller's company still WAITING: the ID card document of that
--    check's snapshot (it must still sit in the RH tree) or the worker's face photo. Nothing else, and
--    nothing once the check is decided or superseded (not_found). The ID photo is a Drive file: the
--    answer carries the wrapped key for the file route, and one 'download' line goes to the Drive log
--    (detail via = check). Served by GET /v1/check-photos/:checkId/:which (api/src/files/routes.ts).
-- 3. Keeping periods (company_drive_retention, one row per company, no row = defaults; audited):
--      bin_days            30  a document in the bin is purged (versions, files, bytes)
--      refused_photo_days  30  after a worker proposal is refused: its ID photo and its face photo
--      left_worker_months  12  after employees.left_on; with no end date: only a day labourer /
--                              tâcheron with no validated day (nor hire, nor creation) for that
--                              long. A permanent employee without left_on keeps the photo, even
--                              when deactivated. Only the ID photo; name, CIN, CNSS number and
--                              counted days stay. employees.id_document_id is cleared.
--      unattached_hours    24  an encrypted Drive file that no document version points to (Ali:
--                              24 h; a site upload is attached by propose_worker_once, which has
--                              no time window, in the same retry)
--    Read: app.drive_retention() (drive.view). Change: app.set_drive_retention(jsonb), OWNER ONLY
--    (forbidden_role), fresh PIN at the API (contract stepUp).
-- 4. app.purge_drive(dry_run, now): the nightly job, for the migration login only (erp_migrator,
--    BYPASSRLS; SECURITY INVOKER, not granted to app_user; api/src/cli/purge-drive.ts). Every company.
--    Returns one row per file (company, reason, document, file, bytes). Dry run: the same rows,
--    nothing changed. Otherwise per file: one 'purge' line in drive_events (user = the nil uuid,
--    detail.by = purge_drive), the version rows, tags and file rows deleted, the company's storage
--    count lowered, the file queued in drive_purge_queue; the CLI then removes the bytes from the
--    file store and empties the queue (a failed removal stays queued for the next night). A purged
--    document row is deleted, or, when another row still points to it (a worker proposal, a tender
--    paper...), kept as a tombstone: purged_at set, in the bin, frozen (any update -> not_found),
--    hidden from every read (drive_documents policy and app.drive_can_read restated). A tombstone
--    keeps its row fields: name (an ID document's name holds the worker's name, already on the
--    proposal), folder, owner, dates and its link; no version, no file, no bytes.
--    Reasons: refused_id, left_worker, bin (documents: first match wins, in that order), then
--    refused_face, unattached (files).
-- 4b. Accounting and legal papers are never purged nor sent to the bin (security review, Morocco: 10
--    years for accounting papers, D-6): app._drive_doc_keep(company, linked type, id) is true for a
--    document linked to a payment, tender, guarantee, public contract or décompte (any state, even
--    unknown), a non-draft invoice, delivery note, receipt or purchase order, a sales order open or
--    closed (a confirmed order: there is no draft order; quotes are not kept), a supplier bill
--    confirmed or waiting for a check, an expense not rejected. Checked AT PURGE TIME (a document
--    put in the bin while its record was a draft and posted since stays) and by a trigger on every
--    document update: such a document cannot go to the bin, be unlinked or re-linked
--    (document_linked). The trigger replaces restating drive_trash_document (it covers trash,
--    unlink and link; the 0064 check inside drive_trash_document stays as it is).
--    Credit notes cannot be linked (not a chatter record type).
-- 5. drive_document_versions stays immutable for every role; the only delete allowed is the purge's
--    own (app.drive_purge = on, set by app.purge_drive inside its transaction, and a caller that is
--    neither app_user nor app_owner, so no definer function can do it). drive_events stays immutable.
-- Not here: the backup copy on the box (rclone copy, never pruned) still holds the purged bytes
-- (encrypted); pruning it is the deploy's slice (TODO in docs/deploy/README.md).

-- ---------------------------------------------------------------------------------------------
-- 1. Drive: RH root without a rule needs employees.edit (0068 body, one code changed)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
    v_root_key text;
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
      -- Verdict D1 F2 + Ali decision 16 (0101): the RH system root without any rule is closed to whoever
      -- lacks employees.edit (owner, admin, rh; the Checker and finance are out);
      -- 0068: the marches root likewise to whoever lacks tenders.view.
      WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
        SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
        UNION ALL
        SELECT f.id, f.parent_id, f.system_key, u.depth + 1
          FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
         WHERE u.depth < 64
      )
      SELECT up2.system_key INTO v_root_key FROM up2 WHERE up2.parent_id IS NULL;
      IF (v_root_key = 'rh' AND NOT app.has_permission('employees.edit'))
         OR (v_root_key = 'marches' AND NOT app.has_permission('tenders.view')) THEN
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

-- ---------------------------------------------------------------------------------------------
-- 2. Tombstones of purged documents
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.drive_documents ADD COLUMN purged_at timestamptz;
ALTER TABLE public.drive_documents ADD CONSTRAINT drive_documents_purged_in_bin CHECK (purged_at IS NULL OR trashed_at IS NOT NULL);

-- 4b: the record behind the link must be kept (header 4b). Plain SQL, no permission check: used by
-- the purge (migration login) and the document guard below.
CREATE FUNCTION app._drive_doc_keep(p_company uuid, p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN p_type IS NULL OR p_id IS NULL THEN false
      WHEN p_type IN ('payment', 'tender', 'guarantee', 'public_contract', 'decompte') THEN true
      WHEN p_type = 'invoice' THEN EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'draft')
      WHEN p_type = 'delivery_note' THEN EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'draft')
      WHEN p_type = 'receipt' THEN EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'draft')
      WHEN p_type = 'purchase_order' THEN EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'draft')
      WHEN p_type = 'sales_order' THEN EXISTS (SELECT 1 FROM public.sales_orders x
                                                WHERE x.company_id = p_company AND x.id = p_id AND x.status IN ('open', 'closed'))
      WHEN p_type = 'supplier_invoice' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x
                                                     WHERE x.company_id = p_company AND x.id = p_id AND x.status IN ('confirmed', 'needs_check'))
      WHEN p_type = 'expense' THEN EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'rejected')
      ELSE false
    END
  $$;

-- Every update of a document: a tombstone never changes again (restore, rename, move... ->
-- not_found); a document of a kept record never goes to the bin and keeps its link
-- (document_linked).
CREATE FUNCTION app.tg_drive_document_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.purged_at IS NOT NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF ((NEW.trashed_at IS NOT NULL AND OLD.trashed_at IS NULL)
        OR (NEW.linked_type, NEW.linked_id) IS DISTINCT FROM (OLD.linked_type, OLD.linked_id))
       AND app._drive_doc_keep(OLD.company_id, OLD.linked_type, OLD.linked_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER drive_documents_guard BEFORE UPDATE ON public.drive_documents
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_document_guard();

DROP POLICY drive_documents_select ON public.drive_documents;
CREATE POLICY drive_documents_select ON public.drive_documents FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND purged_at IS NULL
         AND app.drive_doc_visible(folder_id, linked_type, linked_id));

-- 0064 body + the tombstone rule.
CREATE OR REPLACE FUNCTION app.drive_can_read(p_document uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = app.current_company_id() AND x.id = p_document;
    IF NOT FOUND OR d.purged_at IS NOT NULL THEN
      RETURN false;
    END IF;
    RETURN app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id);
  END
  $$;

-- Versions: immutable, except the purge's own delete (header 5). drive_events keeps tg_drive_immutable.
CREATE FUNCTION app.tg_drive_version_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.drive_purge', true) = 'on'
       AND current_user NOT IN ('app_user', 'app_owner') THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
DROP TRIGGER drive_document_versions_immutable ON public.drive_document_versions;
CREATE TRIGGER drive_document_versions_immutable BEFORE UPDATE OR DELETE ON public.drive_document_versions
  FOR EACH ROW EXECUTE FUNCTION app.tg_drive_version_guard();

ALTER FUNCTION app._drive_doc_keep(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_drive_document_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_drive_version_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_doc_keep(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_drive_document_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_drive_version_guard() FROM PUBLIC;

-- 4c. Refusing a worker proposal sends its ID document to the bin (0080). If that document has been
-- linked since to a kept record (header 4b), the guard would refuse the bin and roll back the
-- refusal: the refusal goes through and the document stays where it is (no trash line).
-- 0080 body, one condition added to the bin UPDATE.
CREATE OR REPLACE FUNCTION app.reject_worker_proposal(p_proposal uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    w public.worker_proposals;
    v_folder uuid;
  BEGIN
    PERFORM app.require_permission('attendance.approve');
    w := app._open_worker_proposal(p_proposal);
    -- Verdict C2a: the proposer never decides his own proposal (the owner may, flagged selfDecided).
    IF w.proposed_by = app.current_user_id() AND NOT (app.is_owner() AND app._owner_may_self_approve()) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_note IS NULL OR btrim(p_note) = '' OR length(btrim(p_note)) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.worker_proposals x
       SET status = 'refuse', decision_note = btrim(p_note), decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = w.id;
    UPDATE public.drive_documents d SET trashed_at = now(), trashed_by = app.current_user_id(), updated_at = now()
     WHERE d.company_id = w.company_id AND d.id = w.id_document_id AND d.trashed_at IS NULL
       AND NOT app._drive_doc_keep(d.company_id, d.linked_type, d.linked_id)
    RETURNING d.folder_id INTO v_folder;
    IF v_folder IS NOT NULL THEN
      PERFORM app._drive_log('trash', w.id_document_id, v_folder, NULL, jsonb_build_object('by', 'pointage'));
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The Checker's photo of a waiting identity check
-- ---------------------------------------------------------------------------------------------

-- text.check. p_which 'id': the ID card document of the check's snapshot (a Drive file: key + one
-- 'download' log line); 'face': the worker's face photo (a plain photo file). Unknown check, another
-- company, another subject, a decided / superseded check, a document out of the RH tree, purged or
-- without a file -> not_found.
CREATE FUNCTION app.worker_check_photo(p_check uuid, p_which text)
  RETURNS TABLE (file_id uuid, company_id uuid, mime text, bytes integer, enc text, key_id uuid, wrapped_key text, name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.text_checks%ROWTYPE;
    d public.drive_documents%ROWTYPE;
    v_doc uuid;
    v_ver integer;
    v_file uuid;
    v_face text;
    f public.files%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('text.check');
    IF p_which IS NULL OR p_which NOT IN ('id', 'face') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO t FROM public.text_checks x
     WHERE x.company_id = c AND x.id = p_check AND x.subject_type = 'worker_identity' AND x.status = 'waiting';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_which = 'face' THEN
      SELECT e.face_photo_path INTO v_face FROM public.employees e WHERE e.company_id = c AND e.id = t.subject_id;
      IF v_face IS NULL OR v_face !~* '^file:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = substr(v_face, 6)::uuid AND x.kind <> 'drive';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      RETURN QUERY SELECT f.id, c, f.mime, f.bytes, f.enc, NULL::uuid, NULL::text, 'visage'::text;
      RETURN;
    END IF;
    BEGIN
      v_doc := (t.snapshot ->> 'id_document_id')::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      v_doc := NULL;
    END;
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = c AND x.id = v_doc;
    IF NOT FOUND OR d.purged_at IS NOT NULL OR NOT app._in_rh_tree(d.folder_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT v.version_no, v.file_id INTO v_ver, v_file FROM public.drive_document_versions v
     WHERE v.company_id = c AND v.document_id = d.id AND v.version_no = d.current_version;
    SELECT * INTO f FROM public.files x WHERE x.company_id = c AND x.id = v_file AND x.kind = 'drive';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, version_no, detail)
    VALUES (c, app.current_user_id(), 'download', d.id, d.folder_id, v_ver, jsonb_build_object('via', 'check', 'check_id', t.id));
    RETURN QUERY SELECT f.id, c, f.mime, f.bytes, f.enc, k.id, k.wrapped_key, d.name
                   FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;
ALTER FUNCTION app.worker_check_photo(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.worker_check_photo(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.worker_check_photo(uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Keeping periods
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.company_drive_retention (
  company_id         uuid PRIMARY KEY REFERENCES public.companies (id),
  bin_days           integer NOT NULL DEFAULT 30 CHECK (bin_days BETWEEN 7 AND 3650),
  refused_photo_days integer NOT NULL DEFAULT 30 CHECK (refused_photo_days BETWEEN 1 AND 3650),
  left_worker_months integer NOT NULL DEFAULT 12 CHECK (left_worker_months BETWEEN 1 AND 120),
  unattached_hours   integer NOT NULL DEFAULT 24 CHECK (unattached_hours BETWEEN 24 AND 720),
  updated_by         uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.company_drive_retention OWNER TO app_owner;
ALTER TABLE public.company_drive_retention ENABLE ROW LEVEL SECURITY;
-- No grant to app_user (read through app.drive_retention); the policy keeps the RLS meta-test rule.
CREATE POLICY company_drive_retention_select ON public.company_drive_retention FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view')));
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.company_drive_retention
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');

-- Every company with its periods (defaults where no row).
CREATE FUNCTION app._drive_retention_all()
  RETURNS TABLE (company_id uuid, bin_days integer, refused_photo_days integer, left_worker_months integer, unattached_hours integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT c.id, coalesce(r.bin_days, 30), coalesce(r.refused_photo_days, 30), coalesce(r.left_worker_months, 12),
           coalesce(r.unattached_hours, 24)
      FROM public.companies c
      LEFT JOIN public.company_drive_retention r ON r.company_id = c.id
  $$;

-- drive.view: the caller's company periods.
CREATE FUNCTION app.drive_retention() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    PERFORM app.require_permission('drive.view');
    SELECT * INTO r FROM app._drive_retention_all() a WHERE a.company_id = app.current_company_id();
    RETURN jsonb_build_object('binDays', r.bin_days, 'refusedPhotoDays', r.refused_photo_days,
                              'leftWorkerMonths', r.left_worker_months, 'unattachedHours', r.unattached_hours);
  END
  $$;

-- OWNER ONLY (forbidden_role); fresh PIN at the API. p = any of { bin_days, refused_photo_days,
-- left_worker_months, unattached_hours } (integers); keys left out keep their value; out of range or
-- another key -> invalid_event.
CREATE FUNCTION app.set_drive_retention(p jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r record;
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p IS NULL OR jsonb_typeof(p) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p, ARRAY['bin_days', 'refused_photo_days', 'left_worker_months', 'unattached_hours']);
    SELECT * INTO r FROM app._drive_retention_all() a WHERE a.company_id = c;
    BEGIN
      INSERT INTO public.company_drive_retention AS x (company_id, bin_days, refused_photo_days, left_worker_months, unattached_hours,
                                                       updated_by, updated_at)
      VALUES (c, coalesce(app._j_int(p, 'bin_days'), r.bin_days), coalesce(app._j_int(p, 'refused_photo_days'), r.refused_photo_days),
              coalesce(app._j_int(p, 'left_worker_months'), r.left_worker_months),
              coalesce(app._j_int(p, 'unattached_hours'), r.unattached_hours), app.current_user_id(), now())
      ON CONFLICT (company_id) DO UPDATE
        SET bin_days = EXCLUDED.bin_days, refused_photo_days = EXCLUDED.refused_photo_days,
            left_worker_months = EXCLUDED.left_worker_months, unattached_hours = EXCLUDED.unattached_hours,
            updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
    EXCEPTION WHEN check_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;

ALTER FUNCTION app._drive_retention_all() OWNER TO app_owner;
ALTER FUNCTION app.drive_retention() OWNER TO app_owner;
ALTER FUNCTION app.set_drive_retention(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_retention_all() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.drive_retention() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_drive_retention(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_retention() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_drive_retention(jsonb) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. The purge
-- ---------------------------------------------------------------------------------------------

-- Files whose rows are gone and whose bytes the CLI still has to remove. No app_user privilege.
CREATE TABLE public.drive_purge_queue (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  file_id    uuid NOT NULL,
  reason     text NOT NULL CHECK (reason IN ('refused_id', 'refused_face', 'left_worker', 'bin', 'unattached')),
  queued_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, file_id)
);
ALTER TABLE public.drive_purge_queue OWNER TO app_owner;
ALTER TABLE public.drive_purge_queue ENABLE ROW LEVEL SECURITY;
CREATE POLICY drive_purge_queue_none ON public.drive_purge_queue FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND false);

CREATE FUNCTION app.purge_drive(p_dry_run boolean, p_now timestamptz DEFAULT now())
  RETURNS TABLE (company_id uuid, reason text, document_id uuid, file_id uuid, bytes integer)
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    nil constant uuid := '00000000-0000-0000-0000-000000000000';
    v_today date;
    r record;
    f record;
    v_files uuid[];
    v_bytes bigint;
  BEGIN
    IF p_dry_run IS NULL OR p_now IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_today := (p_now AT TIME ZONE 'Africa/Casablanca')::date;
    IF NOT p_dry_run THEN
      PERFORM set_config('app.drive_purge', 'on', true);
    END IF;

    -- (a) Documents: refused proposal's ID, ID of a worker who left, bin. First reason wins.
    FOR r IN
      SELECT DISTINCT ON (x.company_id, x.document_id) x.company_id, x.document_id, x.reason, x.employee_id, d.folder_id
        FROM (
          SELECT w.company_id, w.id_document_id AS document_id, 'refused_id'::text AS reason, 1 AS prio, NULL::uuid AS employee_id
            FROM public.worker_proposals w
            JOIN app._drive_retention_all() k ON k.company_id = w.company_id
           WHERE w.status = 'refuse' AND w.decided_at < p_now - make_interval(days => k.refused_photo_days)
          UNION ALL
          SELECT e.company_id, e.id_document_id, 'left_worker', 2, e.id
            FROM public.employees e
            JOIN app._drive_retention_all() k ON k.company_id = e.company_id
           WHERE e.id_document_id IS NOT NULL
             AND ((e.left_on IS NOT NULL AND e.left_on < v_today - make_interval(months => k.left_worker_months))
                  OR (e.left_on IS NULL AND e.worker_kind IN ('journalier', 'tacheron')
                      AND greatest(
                            (SELECT max(ad.work_date) FROM public.attendance_days ad
                               JOIN public.attendance_sheets s ON s.company_id = ad.company_id AND s.id = ad.sheet_id
                              WHERE ad.company_id = e.company_id AND ad.employee_id = e.id AND s.status = 'valide'
                                AND ad.entry <> 'reversal' AND ad.state <> 'absent'),
                            e.hired_on,
                            (e.created_at AT TIME ZONE 'Africa/Casablanca')::date) < v_today - make_interval(months => k.left_worker_months)))
          UNION ALL
          SELECT d.company_id, d.id, 'bin', 3, NULL
            FROM public.drive_documents d
            JOIN app._drive_retention_all() k ON k.company_id = d.company_id
           WHERE d.trashed_at IS NOT NULL AND d.purged_at IS NULL AND d.trashed_at < p_now - make_interval(days => k.bin_days)
        ) x
        JOIN public.drive_documents d ON d.company_id = x.company_id AND d.id = x.document_id AND d.purged_at IS NULL
       -- 4b: re-checked now, whatever the record was when the document went to the bin.
       WHERE NOT app._drive_doc_keep(d.company_id, d.linked_type, d.linked_id)
       ORDER BY x.company_id, x.document_id, x.prio
    LOOP
      v_files := '{}';
      v_bytes := 0;
      FOR f IN
        SELECT fl.id, fl.bytes, min(v.version_no) AS version_no
          FROM public.drive_document_versions v
          JOIN public.files fl ON fl.company_id = v.company_id AND fl.id = v.file_id
         WHERE v.company_id = r.company_id AND v.document_id = r.document_id
         GROUP BY fl.id, fl.bytes
         ORDER BY min(v.version_no)
      LOOP
        company_id := r.company_id;
        reason := r.reason;
        document_id := r.document_id;
        file_id := f.id;
        bytes := f.bytes;
        RETURN NEXT;
        v_files := v_files || f.id;
        v_bytes := v_bytes + f.bytes;
        IF NOT p_dry_run THEN
          INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, version_no, detail)
          VALUES (r.company_id, nil, 'purge', r.document_id, r.folder_id, f.version_no,
                  jsonb_build_object('by', 'purge_drive', 'reason', r.reason, 'file_id', f.id, 'bytes', f.bytes));
        END IF;
      END LOOP;
      IF p_dry_run THEN
        CONTINUE;
      END IF;
      IF r.employee_id IS NOT NULL THEN
        UPDATE public.employees e SET id_document_id = NULL WHERE e.company_id = r.company_id AND e.id = r.employee_id;
      END IF;
      DELETE FROM public.drive_document_tags x WHERE x.company_id = r.company_id AND x.document_id = r.document_id;
      DELETE FROM public.drive_document_versions x WHERE x.company_id = r.company_id AND x.document_id = r.document_id;
      DELETE FROM public.files x
       WHERE x.company_id = r.company_id AND x.id = ANY (v_files)
         AND NOT EXISTS (SELECT 1 FROM public.drive_document_versions v WHERE v.company_id = x.company_id AND v.file_id = x.id);
      UPDATE public.company_storage s SET bytes_used = greatest(0, s.bytes_used - v_bytes) WHERE s.company_id = r.company_id;
      INSERT INTO public.drive_purge_queue (company_id, file_id, reason)
      SELECT r.company_id, u, r.reason FROM unnest(v_files) AS u
      ON CONFLICT DO NOTHING;
      BEGIN
        DELETE FROM public.drive_documents x WHERE x.company_id = r.company_id AND x.id = r.document_id;
      EXCEPTION WHEN foreign_key_violation THEN
        UPDATE public.drive_documents x
           SET purged_at = p_now, trashed_at = coalesce(x.trashed_at, p_now), trashed_by = coalesce(x.trashed_by, nil), updated_at = now()
         WHERE x.company_id = r.company_id AND x.id = r.document_id;
      END;
    END LOOP;

    -- (b) Face photos of refused proposals (a plain photo file no employee and no live proposal uses).
    FOR r IN
      SELECT DISTINCT ON (w.company_id, fl.id) w.company_id, w.id AS proposal_id, fl.id AS fid, fl.bytes AS fbytes
        FROM public.worker_proposals w
        JOIN app._drive_retention_all() k ON k.company_id = w.company_id
        JOIN public.files fl ON fl.company_id = w.company_id AND fl.kind <> 'drive'
                            AND fl.id::text = lower(substr(w.face_photo_path, 6))
       WHERE w.status = 'refuse' AND w.decided_at < p_now - make_interval(days => k.refused_photo_days)
         AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = w.company_id AND lower(e.face_photo_path) = lower(w.face_photo_path))
         AND NOT EXISTS (SELECT 1 FROM public.worker_proposals o
                          WHERE o.company_id = w.company_id AND o.id <> w.id AND lower(o.face_photo_path) = lower(w.face_photo_path)
                            AND (o.status <> 'refuse' OR o.decided_at >= p_now - make_interval(days => k.refused_photo_days)))
       ORDER BY w.company_id, fl.id, w.decided_at
    LOOP
      company_id := r.company_id;
      reason := 'refused_face';
      document_id := NULL;
      file_id := r.fid;
      bytes := r.fbytes;
      RETURN NEXT;
      IF NOT p_dry_run THEN
        INSERT INTO public.drive_events (company_id, user_id, action, detail)
        VALUES (r.company_id, nil, 'purge',
                jsonb_build_object('by', 'purge_drive', 'reason', 'refused_face', 'file_id', r.fid, 'bytes', r.fbytes, 'proposal_id', r.proposal_id));
        DELETE FROM public.files x WHERE x.company_id = r.company_id AND x.id = r.fid;
        INSERT INTO public.drive_purge_queue (company_id, file_id, reason) VALUES (r.company_id, r.fid, 'refused_face')
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;

    -- (c) Encrypted Drive files no version points to, older than the company's window.
    FOR r IN
      SELECT fl.company_id, fl.id AS fid, fl.bytes AS fbytes
        FROM public.files fl
        JOIN app._drive_retention_all() k ON k.company_id = fl.company_id
       WHERE fl.kind = 'drive' AND fl.created_at < p_now - make_interval(hours => k.unattached_hours)
         AND NOT EXISTS (SELECT 1 FROM public.drive_document_versions v WHERE v.company_id = fl.company_id AND v.file_id = fl.id)
       ORDER BY fl.company_id, fl.created_at, fl.id
    LOOP
      company_id := r.company_id;
      reason := 'unattached';
      document_id := NULL;
      file_id := r.fid;
      bytes := r.fbytes;
      RETURN NEXT;
      IF NOT p_dry_run THEN
        INSERT INTO public.drive_events (company_id, user_id, action, detail)
        VALUES (r.company_id, nil, 'purge', jsonb_build_object('by', 'purge_drive', 'reason', 'unattached', 'file_id', r.fid, 'bytes', r.fbytes));
        DELETE FROM public.files x WHERE x.company_id = r.company_id AND x.id = r.fid;
        UPDATE public.company_storage s SET bytes_used = greatest(0, s.bytes_used - r.fbytes) WHERE s.company_id = r.company_id;
        INSERT INTO public.drive_purge_queue (company_id, file_id, reason) VALUES (r.company_id, r.fid, 'unattached')
        ON CONFLICT DO NOTHING;
      END IF;
    END LOOP;
    RETURN;
  END
  $$;
REVOKE EXECUTE ON FUNCTION app.purge_drive(boolean, timestamptz) FROM PUBLIC;
