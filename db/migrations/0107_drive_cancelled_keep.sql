-- 0107: documents of CANCELLED records are kept; the owner's side decides (Ali, 2026-11-18: "keep the
-- cancelled ones too and show it as cancelled, only they can choose if they want it deleted or not").
-- REVIEW STOP: permanent deletion.
--
-- 1. app._drive_doc_keep restated from the 0101 body: every record type it handles is now kept in
--    every state but draft, cancelled / rejected included (sales orders open / closed / cancelled;
--    supplier bills confirmed / needs_check / rejected; expenses in every state). Invoices, delivery
--    notes, receipts and purchase orders already kept their cancelled state ('<> draft'). So the
--    nightly purge never removes them and the guard of 0101 keeps them out of the bin.
-- 2. app.drive_linked_state(company, type, id) -> NULL (no link) | 'draft' | 'active' | 'cancelled' |
--    'missing' (record not found). Definer, state word only (no amount): the document row is already
--    visible only to someone who may see the record (0064 record rule). Returned as
--    linkedRecordState by drive_documents.list / get and drive.record_documents.
-- 2b. app.drive_doc_deletable(company, type, id) (QA: Moroccan 10-year keeping of accounting papers):
--    true only for a record cancelled WITHOUT ever having been posted / confirmed / numbered, i.e.
--    cancelled from its draft. How "ever posted" is read, per table (no 'was posted' flag exists; the
--    number is given at posting and kept on cancel, so a number = it was posted):
--      invoice                      status cancelled AND number IS NULL AND posted_at IS NULL
--      delivery note, receipt       status cancelled AND number IS NULL (CHECK: number <=> posted_by/at)
--      purchase order               status cancelled AND number IS NULL (numbered when sent)
--      supplier bill, expense       status rejected (refused from proposed / needs_check: never
--                                   confirmed). 'cancelled' (0035: confirmed -> cancelled) stays kept.
--      sales order                  never (numbered at creation: born confirmed)
--      anything else                never (payments, tenders, guarantees, contracts, décomptes...)
--    Returned as `deletable` by the document reads (the web shows "Annulé" for every cancelled record
--    and the delete button only when deletable).
-- 3. app.drive_delete_permanently(document, confirm, event): the deliberate delete. drive.manage (the
--    API adds a fresh PIN), confirm must be true (invalid_event), app.drive_doc_deletable must be true,
--    else document_linked. Optional client event id (kind 'drive_delete', money rule): the same id
--    again answers ok without doing anything (the document is already gone). Versions,
--    tags and file rows go, the storage count is lowered, the bytes are queued in drive_purge_queue
--    (reason 'deleted'; the nightly purge-drive removes them), the document row is deleted or, when
--    another row still points to it, kept as a hidden tombstone (purged_at). One 'purge' line in the
--    Drive log: user = the person, detail {by: 'permanent_delete', files, linked_type} and nothing of
--    the content ("supprimé définitivement par X" is drawn from that line).
--    The version guard of 0101 is restated: it lets THIS function delete the versions of THIS
--    document only (app.drive_delete_doc = the document id, set and cleared inside it; app_user has
--    no DELETE privilege and no other function deletes versions). The document guard of 0101 is
--    restated: the move to a tombstone (purged_at set: purge and this function only) passes.

-- ---------------------------------------------------------------------------------------------
-- 1. Keep rule (0101 body; cancelled / rejected kept)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._drive_doc_keep(p_company uuid, p_type app.chatter_record_type, p_id uuid) RETURNS boolean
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
      WHEN p_type = 'sales_order' THEN EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = p_company AND x.id = p_id)
      WHEN p_type = 'supplier_invoice' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x
                                                     WHERE x.company_id = p_company AND x.id = p_id AND x.status <> 'proposed')
      WHEN p_type = 'expense' THEN EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = p_company AND x.id = p_id)
      ELSE false
    END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The state of the linked record
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.drive_linked_state(p_company uuid, p_type app.chatter_record_type, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s text;
  BEGIN
    IF p_type IS NULL OR p_id IS NULL OR p_company IS DISTINCT FROM app.current_company_id() THEN
      RETURN NULL;
    END IF;
    CASE p_type
      WHEN 'invoice' THEN SELECT x.status::text INTO s FROM public.invoices x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'delivery_note' THEN SELECT x.status::text INTO s FROM public.delivery_notes x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'receipt' THEN SELECT x.status::text INTO s FROM public.receipts x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'purchase_order' THEN SELECT x.status::text INTO s FROM public.purchase_orders x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'sales_order' THEN SELECT x.status::text INTO s FROM public.sales_orders x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'quote' THEN SELECT x.status::text INTO s FROM public.quotes x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'supplier_invoice' THEN SELECT x.status::text INTO s FROM public.supplier_invoices x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'expense' THEN SELECT x.status::text INTO s FROM public.expenses x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'payment' THEN SELECT x.status::text INTO s FROM public.payments x WHERE x.company_id = p_company AND x.id = p_id;
      WHEN 'tender' THEN SELECT x.stage::text INTO s FROM public.tenders x WHERE x.company_id = p_company AND x.id = p_id;
      ELSE RETURN 'active';
    END CASE;
    IF s IS NULL THEN
      RETURN 'missing';
    END IF;
    RETURN CASE
      WHEN s IN ('draft', 'proposed') THEN 'draft'
      WHEN s IN ('cancelled', 'rejected', 'refused', 'annule') THEN 'cancelled'
      ELSE 'active'
    END;
  END
  $$;
ALTER FUNCTION app.drive_linked_state(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_linked_state(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_linked_state(uuid, app.chatter_record_type, uuid) TO app_user;

CREATE FUNCTION app.drive_doc_deletable(p_company uuid, p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type IS NULL OR p_id IS NULL OR p_company IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    RETURN CASE p_type
      WHEN 'invoice' THEN EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = p_company AND x.id = p_id
                                     AND x.status = 'cancelled' AND x.number IS NULL AND x.posted_at IS NULL)
      WHEN 'delivery_note' THEN EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = p_company AND x.id = p_id
                                           AND x.status = 'cancelled' AND x.number IS NULL)
      WHEN 'receipt' THEN EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = p_company AND x.id = p_id
                                     AND x.status = 'cancelled' AND x.number IS NULL)
      WHEN 'purchase_order' THEN EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = p_company AND x.id = p_id
                                            AND x.status = 'cancelled' AND x.number IS NULL)
      WHEN 'supplier_invoice' THEN EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = p_company AND x.id = p_id
                                              AND x.status::text = 'rejected')
      WHEN 'expense' THEN EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = p_company AND x.id = p_id
                                     AND x.status::text = 'rejected')
      ELSE false
    END;
  END
  $$;
ALTER FUNCTION app.drive_doc_deletable(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_doc_deletable(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_doc_deletable(uuid, app.chatter_record_type, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Guards restated (0101 bodies + the deliberate delete of one document)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.tg_drive_version_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' AND current_setting('app.drive_purge', true) = 'on'
       AND current_user NOT IN ('app_user', 'app_owner') THEN
      RETURN OLD;
    END IF;
    -- 0107: app.drive_delete_permanently, for the one document it set.
    IF TG_OP = 'DELETE' AND current_setting('app.drive_delete_doc', true) = OLD.document_id::text THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;

CREATE OR REPLACE FUNCTION app.tg_drive_document_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.purged_at IS NOT NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 0107: turning a document into a tombstone (purge / permanent delete: the only writers of
    -- purged_at; app_user has no UPDATE privilege) passes.
    IF NEW.purged_at IS NOT NULL THEN
      RETURN NEW;
    END IF;
    IF ((NEW.trashed_at IS NOT NULL AND OLD.trashed_at IS NULL)
        OR (NEW.linked_type, NEW.linked_id) IS DISTINCT FROM (OLD.linked_type, OLD.linked_id))
       AND app._drive_doc_keep(OLD.company_id, OLD.linked_type, OLD.linked_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    RETURN NEW;
  END
  $$;

ALTER TABLE public.drive_purge_queue DROP CONSTRAINT drive_purge_queue_reason_check;
ALTER TABLE public.drive_purge_queue ADD CONSTRAINT drive_purge_queue_reason_check
  CHECK (reason IN ('refused_id', 'refused_face', 'left_worker', 'bin', 'unattached', 'deleted'));

-- ---------------------------------------------------------------------------------------------
-- 4. The deliberate permanent delete
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.drive_delete_permanently(p_document uuid, p_confirm boolean, p_event uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
    v_files uuid[];
    v_bytes bigint;
    h text;
  BEGIN
    PERFORM app.require_permission('drive.manage');
    IF p_confirm IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array('drive_delete', p_document)::text);
    IF p_event IS NOT NULL AND app._event_begin(p_event, 'drive_delete', h) IS NOT NULL THEN
      RETURN;
    END IF;
    d := app._drive_doc_for_manage(p_document);
    IF NOT app.drive_doc_deletable(d.company_id, d.linked_type, d.linked_id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    SELECT coalesce(array_agg(DISTINCT v.file_id), '{}') INTO v_files
      FROM public.drive_document_versions v
     WHERE v.company_id = d.company_id AND v.document_id = d.id;
    -- One file can back several versions (restore): count its bytes once.
    SELECT coalesce(sum(f.bytes), 0) INTO v_bytes FROM public.files f WHERE f.company_id = d.company_id AND f.id = ANY (v_files);
    PERFORM set_config('app.drive_delete_doc', d.id::text, true);
    INSERT INTO public.drive_events (company_id, user_id, action, document_id, folder_id, detail)
    VALUES (d.company_id, app.current_user_id(), 'purge', d.id, d.folder_id,
            jsonb_build_object('by', 'permanent_delete', 'files', cardinality(v_files), 'linked_type', d.linked_type));
    DELETE FROM public.drive_document_tags x WHERE x.company_id = d.company_id AND x.document_id = d.id;
    DELETE FROM public.drive_document_versions x WHERE x.company_id = d.company_id AND x.document_id = d.id;
    DELETE FROM public.files x
     WHERE x.company_id = d.company_id AND x.id = ANY (v_files)
       AND NOT EXISTS (SELECT 1 FROM public.drive_document_versions v WHERE v.company_id = x.company_id AND v.file_id = x.id);
    UPDATE public.company_storage s SET bytes_used = greatest(0, s.bytes_used - v_bytes) WHERE s.company_id = d.company_id;
    INSERT INTO public.drive_purge_queue (company_id, file_id, reason)
    SELECT d.company_id, u, 'deleted' FROM unnest(v_files) AS u
    ON CONFLICT DO NOTHING;
    BEGIN
      DELETE FROM public.drive_documents x WHERE x.company_id = d.company_id AND x.id = d.id;
    EXCEPTION WHEN foreign_key_violation THEN
      UPDATE public.drive_documents x
         SET purged_at = now(), trashed_at = coalesce(x.trashed_at, now()), trashed_by = coalesce(x.trashed_by, app.current_user_id()),
             updated_at = now()
       WHERE x.company_id = d.company_id AND x.id = d.id;
    END;
    PERFORM set_config('app.drive_delete_doc', '', true);
    IF p_event IS NOT NULL THEN
      PERFORM app._event_end(p_event, 'drive_delete', h, d.id);
    END IF;
  END
  $$;
ALTER FUNCTION app.drive_delete_permanently(uuid, boolean, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_delete_permanently(uuid, boolean, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_delete_permanently(uuid, boolean, uuid) TO app_user;
