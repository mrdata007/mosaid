CREATE FUNCTION app.decide_text_checks_once(p_event uuid, p_approve boolean, p_note text, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  tenant uuid := app.current_company_id();
  batch uuid;
  digest text;
  reason text := nullif(btrim(p_note), '');
  item record;
  kind text;
  outcome text;
  outcomes jsonb := '[]';
  decided uuid[] := '{}';
  n integer;
  saved public.text_check_batches;
BEGIN
  PERFORM app.require_permission('text.check');
  -- A replay is still a write operation under the read-only plan.
  IF current_setting('transaction_read_only') = 'on' THEN
    RAISE EXCEPTION USING ERRCODE = '25006', MESSAGE = 'read_only_sql_transaction';
  END IF;
  IF p_approve IS NULL OR (NOT p_approve AND reason IS NULL) OR length(reason) > 500
     OR jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  n := jsonb_array_length(p_items);
  IF n NOT BETWEEN 1 AND 100 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_items) e
    WHERE jsonb_typeof(e->'checkId') IS DISTINCT FROM 'string'
      OR jsonb_typeof(e->'expectedRev') IS DISTINCT FROM 'number'
      OR (e->>'expectedRev') !~ '^[0-9]{1,10}$'
  ) THEN RAISE EXCEPTION 'invalid_event'; END IF;
  BEGIN
    IF (SELECT count(DISTINCT (e->>'checkId')::uuid) FROM jsonb_array_elements(p_items) e) <> n
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p_items) e WHERE (e->>'expectedRev')::bigint > 2147483647)
    THEN RAISE EXCEPTION 'invalid_event'; END IF;
  EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_event';
  END;

  digest := md5(jsonb_build_array(p_approve, reason, p_items)::text);
  batch := app._event_begin(p_event, 'checks_bulk', digest);
  IF batch IS NULL THEN
    FOR item IN
      SELECT (e->>'checkId')::uuid AS id, (e->>'expectedRev')::integer AS rev
      FROM jsonb_array_elements(p_items) e ORDER BY id
    LOOP
      SELECT k.subject_type INTO kind FROM public.text_checks k
        WHERE k.company_id = tenant AND k.id = item.id FOR UPDATE;
      IF NOT FOUND THEN
        outcome := 'not_found';
      ELSIF kind NOT IN ('customer','supplier') THEN
        outcome := 'not_bulk';
      ELSE
        BEGIN
          PERFORM app.decide_text_check_at(item.id, p_approve, reason, item.rev);
          decided := array_append(decided, item.id);
          outcome := CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
        EXCEPTION WHEN raise_exception THEN
          IF SQLERRM NOT IN ('stale','already_decided','forbidden_role','not_found') THEN RAISE; END IF;
          outcome := SQLERRM;
        END;
      END IF;
      outcomes := outcomes || jsonb_build_object('checkId', item.id, 'outcome', outcome);
    END LOOP;

    INSERT INTO public.text_check_batches(company_id,client_event_id,decided_by,approve,note,asked,approved,rejected,skipped,results)
      VALUES (tenant,p_event,app.current_user_id(),p_approve,reason,n,
        CASE WHEN p_approve THEN cardinality(decided) ELSE 0 END,
        CASE WHEN p_approve THEN 0 ELSE cardinality(decided) END,n-cardinality(decided),outcomes)
      RETURNING * INTO saved;
    UPDATE public.text_checks SET batch_id = saved.id WHERE company_id = tenant AND id = ANY(decided);
    PERFORM app._event_end(p_event, 'checks_bulk', digest, saved.id);
  ELSE
    SELECT * INTO STRICT saved FROM public.text_check_batches WHERE company_id = tenant AND id = batch;
  END IF;
  RETURN jsonb_build_object('batchId', saved.id, 'results', saved.results,
    'counts', jsonb_build_object('approved', saved.approved, 'rejected', saved.rejected, 'skipped', saved.skipped));
END
$$;
ALTER FUNCTION app.decide_text_checks_once(uuid,boolean,text,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.decide_text_checks_once(uuid,boolean,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_text_checks_once(uuid,boolean,text,jsonb) TO app_user;

-- Only revision 1 created in the importing transaction can qualify. Relinking a previous
-- contact, editing an existing card and importing as someone subject to four-eyes stay separate.
CREATE FUNCTION app._approve_new_import_contact(p_company uuid, p_type text, p_contact uuid, p_actor uuid)
RETURNS void LANGUAGE plpgsql SET search_path = app, public, pg_temp AS $$
DECLARE
  item uuid;
BEGIN
  IF p_company = app.current_company_id() AND p_actor = app.current_user_id()
     AND app.is_owner() AND app._owner_may_self_approve() AND app.has_permission('text.check') THEN
    SELECT id INTO item FROM public.text_checks
     WHERE company_id = p_company AND subject_type = p_type AND subject_id = p_contact
       AND subject_rev = 1 AND status = 'waiting' AND requested_by = p_actor
       AND requested_at = transaction_timestamp();
    IF FOUND THEN PERFORM app.decide_text_check_at(item, true, NULL, 1); END IF;
  END IF;
END
$$;
ALTER FUNCTION app._approve_new_import_contact(uuid,text,uuid,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._approve_new_import_contact(uuid,text,uuid,uuid) FROM PUBLIC;

-- The file importer records each line's actual result before committing the contact.
-- An "exists" line can also have an import_ref and must never authorize an approval.
CREATE FUNCTION app.tg_import_contact_approved() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, public, pg_temp AS $$
DECLARE
  ref public.import_refs;
BEGIN
  SELECT r.* INTO ref FROM public.import_refs r
    JOIN public.import_jobs j ON j.company_id = r.company_id AND j.id = r.job_id
   WHERE r.company_id = NEW.company_id AND r.job_id = NEW.job_id AND r.target_id = NEW.target_id
     AND r.external_ref = NEW.row_key AND r.source = 'file' AND r.entity IN ('customer','supplier')
     AND j.target = r.entity || 's' AND j.created_by = r.imported_by;
  IF FOUND THEN PERFORM app._approve_new_import_contact(ref.company_id,ref.entity,ref.target_id,ref.imported_by); END IF;
  RETURN NEW;
END
$$;
ALTER FUNCTION app.tg_import_contact_approved() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_import_contact_approved() FROM PUBLIC;
CREATE TRIGGER approve_created_contact AFTER UPDATE OF status ON public.import_job_rows
  FOR EACH ROW WHEN (NEW.status = 'created' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.target_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_import_contact_approved();

-- The Odoo loader records its reference in the creating transaction, without a file import job.
CREATE FUNCTION app.tg_odoo_contact_approved() RETURNS trigger
LANGUAGE plpgsql SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._approve_new_import_contact(NEW.company_id,NEW.entity,NEW.target_id,NEW.imported_by);
  RETURN NEW;
END
$$;
ALTER FUNCTION app.tg_odoo_contact_approved() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_odoo_contact_approved() FROM PUBLIC;
CREATE TRIGGER approve_created_odoo_contact AFTER INSERT ON public.import_refs
  FOR EACH ROW WHEN (NEW.source = 'odoo' AND NEW.entity IN ('customer','supplier')
                     AND NEW.data ? 'odoo_ref' AND NOT (NEW.data ?| ARRAY['linked_existing','merged_into']))
  EXECUTE FUNCTION app.tg_odoo_contact_approved();
