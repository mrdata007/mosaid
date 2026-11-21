-- 0242 (T11-001): allow permanently deleting unlinked trashed Drive documents.
--
-- Previously (0107), app.drive_doc_deletable returned false whenever p_type IS NULL OR p_id IS NULL,
-- so drive_documents.delete_permanently refused unlinked trashed documents with 409 document_linked.
--
-- Fix:
-- 1. app.drive_doc_deletable returns true when p_type IS NULL AND p_id IS NULL (for the caller's
--    company), because an unlinked document is not protected by the 10-year accounting keeping rule.
-- 2. app.drive_delete_permanently still requires an unlinked document to be in the bin
--    (trashed_at IS NOT NULL) before permanent deletion, while documents linked to cancelled-from-draft
--    records remain directly deletable and 10-year kept accounting records remain refused.

CREATE OR REPLACE FUNCTION app.drive_doc_deletable(p_company uuid, p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_company IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    IF p_type IS NULL AND p_id IS NULL THEN
      RETURN true;
    END IF;
    IF p_type IS NULL OR p_id IS NULL THEN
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

CREATE OR REPLACE FUNCTION app.drive_delete_permanently(p_document uuid, p_confirm boolean, p_event uuid DEFAULT NULL) RETURNS void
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
    IF (d.linked_type IS NULL AND d.linked_id IS NULL AND d.trashed_at IS NULL)
       OR NOT app.drive_doc_deletable(d.company_id, d.linked_type, d.linked_id) THEN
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
