-- 0116: inbox bin (S1 follow-up, Ali 2026-11-19). REVIEW STOP: personal data, file removal.
--
-- A page sent to the Boîte de réception by mistake (an ID card, a payslip, the wrong paper) can be
-- deleted, not at once: "Supprimer" puts the ITEM (all its pages) in the bin; it stays in the
-- company's own storage 30 days, can be restored during that time, then the nightly purge erases it
-- for good, bytes included.
--
-- 1. inbox_items.binned_at / binned_by. A binned item is out of every read (policy, list, counts,
--    get, pages, files_select, the reading queue, the duplicate check) and every office action
--    (app._inbox_lock: not_found). Functions restated from the 0115 text with one added term each:
--    app._inbox_file_visible, app.inbox_upload_once, app._inbox_lock, app.inbox_list,
--    app.inbox_counts, app.inbox_get, intake.next_jobs (and the inbox_items_select policy).
--    files_select restated: the uploader's "page in no item yet" branch now asks
--    app._inbox_file_loose (definer), because under RLS a binned item's pages looked loose.
-- 2. Who may bin (app.inbox_bin_once, client event kind 'inbox_bin'):
--      the sender, his own item while it is open (received, proposed, needs_check, failed, not_read);
--      inbox.process with full access to the item: open or rejected.
--    Never a drafted / done item (its page is the paper of a bill or receipt: accounting papers are
--    kept) -> already_decided; never while it is being read -> not_ready. Binning twice: nothing.
--    Restore (app.inbox_restore_once, kind 'inbox_restore'): the same people, within 30 days of the
--    binning; after that -> not_found (the purge takes it). The bin list: app.inbox_bin_list().
-- 3. Audit without the content: inbox_items loses app.audit_row for app.tg_inbox_audit, which writes
--    the same audit_log row with `note` and `extracted` replaced by '[masqué]' (null stays null).
--    The rows 0115's trigger already wrote are masked the same way here, once (the only write ever
--    made to audit_log outside its trigger; its immutability trigger is off for this one statement).
--    ai_proposals.payload of a purged item is replaced by {"purged": true} (the cost line is kept).
-- 4. app.purge_inbox(dry_run, now): for the migration login only (SECURITY INVOKER, no grant), run by
--    the nightly purge (api/src/cli/purge-drive.ts, deploy timer mosaid-purge-drive). Every company:
--      inbox_bin        an item binned more than 30 days ago: its page rows, the item row (an item
--                       naming it as duplicate_of is cleared), the file rows, the AI payload;
--      inbox_unattached an inbox page uploaded more than 24 hours ago that no item holds.
--    The bytes go through drive_purge_queue (reasons extended); the CLI removes them from the store.
--    Deletes on inbox_items / inbox_item_files are allowed only with app.inbox_purge = on (set by the
--    purge in its transaction) and a caller that is neither app_user nor app_owner.
-- Not here: the encrypted backup copy on the box still holds purged bytes (deploy slice, as Drive).

-- ---------------------------------------------------------------------------------------------
-- 1. Columns, guards, policy
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.inbox_items ADD COLUMN binned_at timestamptz;
ALTER TABLE public.inbox_items ADD COLUMN binned_by uuid;
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_binned_pair CHECK ((binned_at IS NULL) = (binned_by IS NULL));
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_binned_by_fk
  FOREIGN KEY (company_id, binned_by) REFERENCES public.memberships (company_id, user_id);
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_bin_open
  CHECK (binned_at IS NULL OR status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected'));
CREATE INDEX inbox_items_binned_idx ON public.inbox_items (binned_at) WHERE binned_at IS NOT NULL;

ALTER TABLE public.drive_purge_queue DROP CONSTRAINT drive_purge_queue_reason_check;
-- The 0107 list ('deleted' = Drive's delete permanently) + the two inbox reasons.
ALTER TABLE public.drive_purge_queue ADD CONSTRAINT drive_purge_queue_reason_check
  CHECK (reason IN ('refused_id', 'refused_face', 'left_worker', 'bin', 'unattached', 'deleted', 'inbox_bin', 'inbox_unattached'));

-- 0115's rule, plus: a decided item may still go to the bin and back (binned_at / binned_by only);
-- the purge may delete (header 4).
CREATE OR REPLACE FUNCTION app.tg_inbox_item_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF current_setting('app.inbox_purge', true) = 'on' AND current_user NOT IN ('app_user', 'app_owner') THEN
        RETURN OLD;
      END IF;
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF OLD.status IN ('done', 'rejected') OR (OLD.status = 'drafted' AND NEW.status NOT IN ('drafted', 'done')) THEN
      -- Only the bin columns may change on a decided item (and the purge clears duplicate_of).
      IF (to_jsonb(NEW) - 'binned_at' - 'binned_by' - 'duplicate_of') <> (to_jsonb(OLD) - 'binned_at' - 'binned_by' - 'duplicate_of')
         OR (NEW.duplicate_of IS DISTINCT FROM OLD.duplicate_of
             AND NOT (current_setting('app.inbox_purge', true) = 'on' AND current_user NOT IN ('app_user', 'app_owner'))) THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.company_id <> OLD.company_id OR NEW.sender_user_id <> OLD.sender_user_id OR NEW.client_event_id <> OLD.client_event_id
       OR NEW.channel <> OLD.channel OR NEW.received_at <> OLD.received_at OR NEW.note IS DISTINCT FROM OLD.note
       OR (OLD.linked_id IS NOT NULL AND (NEW.linked_id IS DISTINCT FROM OLD.linked_id OR NEW.linked_type IS DISTINCT FROM OLD.linked_type)) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_inbox_item_files_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.inbox_purge', true) = 'on' AND current_user NOT IN ('app_user', 'app_owner') THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;

DROP POLICY inbox_items_select ON public.inbox_items;
CREATE POLICY inbox_items_select ON public.inbox_items FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND binned_at IS NULL
         AND app._inbox_access(company_id, sender_user_id, class) <> 'none');

-- A page no item holds (definer: the check must see binned items too, which RLS hides).
CREATE FUNCTION app._inbox_file_loose(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.inbox_item_files x
                        WHERE x.company_id = app.current_company_id() AND x.file_id = p_file)
  $$;

-- files_select: 0115's policy; the uploader's "before the item" branch through app._inbox_file_loose
-- (under RLS a binned item's pages looked loose, and the uploader saw them again).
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
                              OR (created_by = app.current_user_id() AND app._inbox_file_loose(id))))
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 2. Audit without the content
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._inbox_audit_mask(p jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL ELSE
      p || jsonb_build_object(
        'note', CASE WHEN p -> 'note' IS NULL OR jsonb_typeof(p -> 'note') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'extracted', CASE WHEN p -> 'extracted' IS NULL OR jsonb_typeof(p -> 'extracted') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END)
    END
  $$;

-- app.audit_row (0010) for inbox_items, with the content masked.
CREATE FUNCTION app.tg_inbox_audit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_old jsonb;
    v_new jsonb;
  BEGIN
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
      v_old := to_jsonb(OLD);
    END IF;
    IF TG_OP IN ('INSERT', 'UPDATE') THEN
      v_new := to_jsonb(NEW);
    END IF;
    IF TG_OP = 'UPDATE' AND v_old = v_new THEN
      RETURN NULL;
    END IF;
    INSERT INTO public.audit_log (company_id, table_name, row_id, action, old_row, new_row, user_id, device_id)
    VALUES ((coalesce(v_new, v_old) ->> 'company_id')::uuid, TG_TABLE_NAME, coalesce(v_new, v_old) ->> 'id', lower(TG_OP),
            app._inbox_audit_mask(v_old), app._inbox_audit_mask(v_new), app.current_user_id(), app.current_device_id());
    RETURN NULL;
  END
  $$;
DROP TRIGGER audit_row ON public.inbox_items;
CREATE TRIGGER audit_masked AFTER INSERT OR UPDATE OR DELETE ON public.inbox_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_audit();

-- The rows 0115's trigger wrote (header 3): masked once, then audit_log is append-only again.
ALTER TABLE public.audit_log DISABLE TRIGGER audit_log_immutable;
UPDATE public.audit_log
   SET old_row = app._inbox_audit_mask(old_row), new_row = app._inbox_audit_mask(new_row)
 WHERE table_name = 'inbox_items';
ALTER TABLE public.audit_log ENABLE TRIGGER audit_log_immutable;

-- ---------------------------------------------------------------------------------------------
-- 3. Bin, restore, bin list
-- ---------------------------------------------------------------------------------------------

-- Days an item stays in the bin.
CREATE FUNCTION app.inbox_bin_days() RETURNS integer
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT 30 $$;

-- May the caller put this item in the bin / take it back? Not the row lock (callers lock first).
CREATE FUNCTION app._inbox_may_bin(r public.inbox_items) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r.company_id = app.current_company_id() AND (
         (app.has_permission('inbox.process') AND app._inbox_access(r.company_id, r.sender_user_id, r.class) = 'full'
          AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected'))
      OR (r.sender_user_id = app.current_user_id() AND app.has_permission('inbox.submit')
          AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read')))
  $$;

-- inbox.submit (own open item) or inbox.process (see the header, 2). Replay-safe ('inbox_bin').
CREATE FUNCTION app.inbox_bin_once(p_event uuid, p_id uuid) RETURNS uuid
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
    IF NOT FOUND OR app._inbox_access(r.company_id, r.sender_user_id, r.class) = 'none' THEN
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

-- The same people; within app.inbox_bin_days() of the binning, else not_found. Replay-safe
-- ('inbox_restore'). Not in the bin: nothing happens.
CREATE FUNCTION app.inbox_restore_once(p_event uuid, p_id uuid) RETURNS uuid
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
    IF NOT FOUND OR app._inbox_access(r.company_id, r.sender_user_id, r.class) = 'none'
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

-- inbox.submit or inbox.process: the binned items the caller may restore, newest first, with the
-- Casablanca times of the binning and of the purge day.
CREATE FUNCTION app.inbox_bin_list() RETURNS SETOF jsonb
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
         AND app._inbox_may_bin(i)
       ORDER BY i.binned_at DESC, i.id
       LIMIT 200;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The purge (migration login only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.purge_inbox(p_dry_run boolean, p_now timestamptz DEFAULT now())
  RETURNS TABLE (company_id uuid, reason text, item_id uuid, file_id uuid, bytes integer)
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r record;
    v_files uuid[];
  BEGIN
    IF p_dry_run IS NULL OR p_now IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT p_dry_run THEN
      PERFORM set_config('app.inbox_purge', 'on', true);
    END IF;
    -- (a) Items in the bin past the period.
    FOR r IN
      SELECT i.company_id AS cid, i.id AS iid, i.ai_proposal_id AS aid FROM public.inbox_items i
       WHERE i.binned_at IS NOT NULL AND i.binned_at <= p_now - make_interval(days => app.inbox_bin_days())
       ORDER BY i.binned_at, i.id
       FOR UPDATE
    LOOP
      -- Still in the bin (a restore committed before our lock: skip it).
      IF NOT EXISTS (SELECT 1 FROM public.inbox_items x WHERE x.company_id = r.cid AND x.id = r.iid AND x.binned_at IS NOT NULL) THEN
        CONTINUE;
      END IF;
      SELECT coalesce(array_agg(f.file_id ORDER BY f.page_no), '{}') INTO v_files
        FROM public.inbox_item_files f WHERE f.company_id = r.cid AND f.item_id = r.iid;
      RETURN QUERY SELECT r.cid, 'inbox_bin'::text, r.iid, fl.id, fl.bytes
                     FROM public.files fl WHERE fl.company_id = r.cid AND fl.id = ANY (v_files) ORDER BY fl.id;
      IF p_dry_run THEN
        CONTINUE;
      END IF;
      UPDATE public.inbox_items x SET duplicate_of = NULL WHERE x.company_id = r.cid AND x.duplicate_of = r.iid;
      DELETE FROM public.inbox_item_files x WHERE x.company_id = r.cid AND x.item_id = r.iid;
      DELETE FROM public.inbox_items x WHERE x.company_id = r.cid AND x.id = r.iid AND x.binned_at IS NOT NULL;
      -- Every reading of the item (a retry writes a new row), not only the last one.
      UPDATE public.ai_proposals a SET payload = '{"purged": true}'::jsonb
       WHERE a.company_id = r.cid AND (a.id = r.aid OR (a.kind = 'inbox_read' AND a.source_ref = 'inbox:' || r.iid::text));
      DELETE FROM public.files x WHERE x.company_id = r.cid AND x.id = ANY (v_files) AND x.kind = 'inbox';
      INSERT INTO public.drive_purge_queue (company_id, file_id, reason)
      SELECT r.cid, u, 'inbox_bin' FROM unnest(v_files) AS u
      ON CONFLICT DO NOTHING;
    END LOOP;
    -- (b) Pages uploaded but never put in an item.
    FOR r IN
      SELECT fl.company_id AS cid, fl.id AS fid, fl.bytes AS b FROM public.files fl
       WHERE fl.kind = 'inbox' AND fl.created_at <= p_now - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM public.inbox_item_files x WHERE x.company_id = fl.company_id AND x.file_id = fl.id)
       ORDER BY fl.created_at, fl.id
    LOOP
      RETURN QUERY SELECT r.cid, 'inbox_unattached'::text, NULL::uuid, r.fid, r.b;
      IF p_dry_run THEN
        CONTINUE;
      END IF;
      DELETE FROM public.files x WHERE x.company_id = r.cid AND x.id = r.fid;
      INSERT INTO public.drive_purge_queue (company_id, file_id, reason) VALUES (r.cid, r.fid, 'inbox_unattached')
      ON CONFLICT DO NOTHING;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. 0115 functions restated with the bin term (generated from the 0115 text; one term each)
-- ---------------------------------------------------------------------------------------------

-- An inbox file: a page of an item the caller sees (sender included), or a page of an item whose
-- draft bill / receipt the caller may read (purchases.view: the bill screen shows its paper). The
-- link is the item's own linked_id, never a photo_path text (review F1: any draft could name a page).
CREATE OR REPLACE FUNCTION app._inbox_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.inbox_item_files f
                     JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
                    WHERE f.company_id = app.current_company_id() AND f.file_id = p_file AND i.binned_at IS NULL
                      AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none')
        OR (app.has_permission('purchases.view') AND EXISTS (
              SELECT 1 FROM public.inbox_item_files f
                JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
               WHERE f.company_id = app.current_company_id() AND f.file_id = p_file
                 AND i.linked_type IN ('supplier_invoice', 'receipt') AND i.linked_id IS NOT NULL AND i.binned_at IS NULL))
  $$;

-- inbox.submit. 1-10 pages uploaded by the caller (kind inbox), not yet in an item; optional note.
-- Same file bytes (sha256 of page 1) in an item of the company that is not rejected -> the item is
-- made but not read: needs_check 'duplicate', duplicate_of = that item. Replay-safe (kind
-- 'inbox_upload'): same event + same content -> the same item.
CREATE OR REPLACE FUNCTION app.inbox_upload_once(p_event uuid, p_file_ids uuid[], p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    me uuid;
    h text;
    v uuid;
    v_note text := nullif(btrim(p_note), '');
    v_n integer;
    v_dup uuid;
    i integer;
  BEGIN
    PERFORM app.require_permission('inbox.submit');
    c := app.current_company_id();
    me := app.current_user_id();
    v_n := coalesce(cardinality(p_file_ids), 0);
    IF v_n < 1 OR v_n > 10 OR array_position(p_file_ids, NULL) IS NOT NULL
       OR (SELECT count(DISTINCT x) FROM unnest(p_file_ids) AS x) <> v_n
       OR (v_note IS NOT NULL AND (length(v_note) > 2000 OR v_note ~ '[\x01-\x08\x0b\x0c\x0e-\x1f]')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(to_jsonb(p_file_ids), v_note)::text);
    v := app._event_begin(p_event, 'inbox_upload', h);
    IF v IS NOT NULL THEN
      -- Review F4: the event is company-wide; only its own sender gets the item back.
      IF NOT EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.company_id = c AND i.id = v AND i.sender_user_id = me) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN v;
    END IF;
    -- Every page: an inbox file of this company, uploaded by the caller, in no item yet.
    IF (SELECT count(*) FROM public.files f
         WHERE f.company_id = c AND f.id = ANY (p_file_ids) AND f.kind = 'inbox' AND f.created_by = me) <> v_n THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.inbox_item_files x WHERE x.company_id = c AND x.file_id = ANY (p_file_ids)) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    SELECT i2.id INTO v_dup
      FROM public.files f1
      JOIN public.files f2 ON f2.company_id = f1.company_id AND f2.sha256 = f1.sha256 AND f2.kind = 'inbox' AND f2.id <> f1.id
      JOIN public.inbox_item_files x ON x.company_id = f2.company_id AND x.file_id = f2.id
      JOIN public.inbox_items i2 ON i2.company_id = x.company_id AND i2.id = x.item_id
     WHERE f1.company_id = c AND f1.id = p_file_ids[1] AND i2.status <> 'rejected' AND i2.binned_at IS NULL
     ORDER BY i2.received_at
     LIMIT 1;
    INSERT INTO public.inbox_items (company_id, channel, sender_user_id, note, client_event_id, status, check_reason, duplicate_of, next_attempt_at)
    VALUES (c, 'upload', me, v_note, p_event,
            CASE WHEN v_dup IS NULL THEN 'received' ELSE 'needs_check' END,
            CASE WHEN v_dup IS NULL THEN NULL ELSE 'duplicate' END,
            v_dup,
            CASE WHEN v_dup IS NULL THEN now() ELSE NULL END)
    RETURNING id INTO v;
    FOR i IN 1 .. v_n LOOP
      INSERT INTO public.inbox_item_files (company_id, item_id, file_id, page_no) VALUES (c, v, p_file_ids[i], i);
    END LOOP;
    RETURN app._event_end(p_event, 'inbox_upload', h, v);
  END
  $$;

-- The item for a writer: locked, visible in full to the caller, or not_found.
CREATE OR REPLACE FUNCTION app._inbox_lock(p_id uuid) RETURNS public.inbox_items
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id FOR UPDATE;
    IF NOT FOUND OR r.binned_at IS NOT NULL OR app._inbox_access(r.company_id, r.sender_user_id, r.class) <> 'full' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- inbox.view or inbox.submit (the sender's own items). Newest first; filters optional.
CREATE OR REPLACE FUNCTION app.inbox_list(p_status text, p_class text, p_mine boolean, p_limit integer, p_offset integer)
  RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT (app.has_permission('inbox.view') OR app.has_permission('inbox.submit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT app._inbox_json(i)
        FROM public.inbox_items i
       WHERE i.company_id = app.current_company_id() AND i.binned_at IS NULL
         AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none'
         AND (p_status IS NULL OR i.status = p_status)
         AND (p_class IS NULL OR (p_class = 'unread' AND i.class IS NULL) OR i.class = p_class)
         AND (NOT coalesce(p_mine, false) OR i.sender_user_id = app.current_user_id())
       ORDER BY i.received_at DESC, i.id
       LIMIT greatest(1, least(coalesce(p_limit, 80), 200)) OFFSET greatest(0, coalesce(p_offset, 0));
  END
  $$;

-- Counters for the side panel: per class (unread = not read yet) and "to check", over visible items
-- that are not rejected / done.
CREATE OR REPLACE FUNCTION app.inbox_counts() RETURNS TABLE (bucket text, n integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT (app.has_permission('inbox.view') OR app.has_permission('inbox.submit')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      WITH v AS (
        SELECT i.class, i.status FROM public.inbox_items i
         WHERE i.company_id = app.current_company_id() AND i.binned_at IS NULL AND i.status NOT IN ('rejected', 'done')
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none')
      SELECT coalesce(v.class, 'unread'), count(*)::integer FROM v GROUP BY 1
      UNION ALL
      SELECT 'needs_check', count(*)::integer FROM v WHERE v.status = 'needs_check';
  END
  $$;

-- inbox.view or inbox.submit. One item with its pages and, for 'full', every read field and line.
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
    lvl := app._inbox_access(r.company_id, r.sender_user_id, r.class);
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

-- Claims up to p_limit due items: received and due, or a reading whose lease ran out. Each claim
-- takes an attempt; the sixth -> failed (never read). Lease: 10 minutes.
CREATE OR REPLACE FUNCTION intake.next_jobs(p_limit integer) RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    UPDATE public.inbox_items i SET status = 'failed', check_reason = 'too_many_attempts', next_attempt_at = NULL
     WHERE i.status = 'reading' AND i.next_attempt_at <= now() AND i.attempts >= 5;
    RETURN QUERY
      WITH due AS (
        SELECT i.id FROM public.inbox_items i
         WHERE i.status IN ('received', 'reading') AND i.next_attempt_at <= now() AND i.attempts < 5 AND i.binned_at IS NULL
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- 0115's row JSON + `mine` (one term).
CREATE OR REPLACE FUNCTION app._inbox_json(r public.inbox_items) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH a AS (SELECT app._inbox_access(r.company_id, r.sender_user_id, r.class) AS lvl)
    SELECT jsonb_build_object(
      'id', r.id,
      'channel', r.channel,
      'senderId', r.sender_user_id,
      'senderName', (SELECT u.display_name FROM public.users u WHERE u.id = r.sender_user_id),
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
      -- 0116: the caller sent it (the web shows "Supprimer" to a sender on his own item).
      'mine', r.sender_user_id = app.current_user_id(),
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

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._inbox_audit_mask(jsonb)',
    'app.tg_inbox_audit()',
    'app._inbox_may_bin(public.inbox_items)',
    'app.purge_inbox(boolean,timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app._inbox_file_loose(uuid)',
    'app.inbox_bin_days()',
    'app.inbox_bin_once(uuid,uuid)',
    'app.inbox_restore_once(uuid,uuid)',
    'app.inbox_bin_list()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
