-- 1310: Mosaid IA drafts for stock, filing and partners (MCP draft tools, 2026-12-04).
-- REVIEW STOP: security (new connector write ops; HR wall on Drive proposals; tenant isolation).
--
-- Three things the assistant may now PREPARE; a person decides each one in Mosaid ("Propositions de Mosaid IA"):
--   transfer : a stock transfer between two stores. Nothing moves until a person with stock.post validates it with
--              the PIN (ai_drafts.accept_transfer -> app.transfer_stock_batch_once, the existing multi-line transfer).
--   partner  : a new client or supplier record (name, ICE, city...). Accepting it (partners.edit) runs the existing
--              app.create_customer / app.create_supplier (which open the Checker's text check as usual).
--              A partner of that kind with the same ICE, or a waiting proposal with it -> duplicate_partner.
--   filing   : where an existing Drive document should go (folder, tags, linked record). Accepting it (drive.upload,
--              folder write) runs the existing drive_move_document / drive_set_document_tags / drive_link_document.
--              HR wall: never on a document in the RH tree (Pièces d'identité included), an identity paper, a document
--              linked to an employee / attendance sheet, or a document the HR gatekeeper routed from the inbox
--              (inbox_items.hr_drive_document_id); never TO the RH tree or an RH record. Not visible -> not_found.
--
-- 1. public.ai_drafts (one row per proposal; kind + payload). No app_user privilege: read and written by the
--    functions below only (RLS on, a company policy for the meta-test). Copy policy: reset for a test company.
-- 2. Rights (no new permission code; every create code is already connector_safe since 0098):
--      transfer create : stock.view_movements AND purchases.draft (the goods-in draft code: Magasin, office, admin)
--      partner create  : sales.manage OR purchases.manage
--      filing create   : drive.view + the document visible to the caller (app.drive_doc_visible)
--      read            : per kind (stock.view_movements and neither store hidden from the caller / partners.view / the document still visible)
--    No-ICE partner retry: the clientEventId is built from (connection, tool, arguments) (0160), so a retry after a
--    crash replays the first proposal through app._event_begin (tested).
--      accept / reject : stock.post (+ PIN, the op is stepUp) / partners.edit / drive.upload
--    Each create is replay-safe on clientEventId (client_events kinds ai_draft_transfer / _partner / _filing).
-- 3. auth.connector_draft_tools: the draft tool names auth.connector_begin_draft accepts (was a constant array in
--    0160 / 0223). Shared with 1301 (#324): CREATE TABLE IF NOT EXISTS, ON CONFLICT DO NOTHING, the same function
--    body verbatim; either order (1301 then 1310, or 1310 alone) ends the same. A later draft tool = one INSERT.

-- ---------------------------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ai_drafts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  kind           text NOT NULL CHECK (kind IN ('transfer', 'partner', 'filing')),
  status         text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'accepted', 'rejected')),
  payload        jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  -- partner: its kind and normalised ICE (duplicate check); filing: its document.
  partner_kind   text CHECK (partner_kind IN ('customer', 'supplier')),
  ice            text,
  document_id    uuid,
  note           text CHECK (note IS NULL OR length(note) <= 1000),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_by     uuid,
  decided_at     timestamptz,
  result_id      uuid,
  reject_reason  text CHECK (reject_reason IS NULL OR length(reject_reason) <= 500),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id),
  FOREIGN KEY (company_id, document_id) REFERENCES public.drive_documents (company_id, id),
  CHECK ((kind = 'partner') = (partner_kind IS NOT NULL)),
  CHECK (kind = 'partner' OR ice IS NULL),
  CHECK ((kind = 'filing') = (document_id IS NOT NULL)),
  CHECK ((status = 'proposed') = (decided_at IS NULL))
);

CREATE INDEX ai_drafts_company_idx ON public.ai_drafts (company_id, status, created_at DESC);
CREATE UNIQUE INDEX ai_drafts_waiting_ice_uq ON public.ai_drafts (company_id, partner_kind, ice)
  WHERE kind = 'partner' AND status = 'proposed' AND ice IS NOT NULL;
ALTER TABLE public.ai_drafts OWNER TO app_owner;
ALTER TABLE public.ai_drafts ENABLE ROW LEVEL SECURITY;
-- No grant to app_user: this policy only states the company term (the functions read the table as its owner).
CREATE POLICY ai_drafts_select ON public.ai_drafts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ai_drafts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers
-- ---------------------------------------------------------------------------------------------

-- The HR wall of a filing proposal: true = the document may never be the subject of an AI filing proposal.
CREATE FUNCTION app._ai_filing_walled(p_company uuid, p_document uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = p_company AND x.id = p_document;
    IF NOT FOUND OR d.purged_at IS NOT NULL OR d.trashed_at IS NOT NULL THEN
      RETURN true;
    END IF;
    IF app._drive_doc_is_rh_or_identity(p_company, d.folder_id, d.linked_type, d.doc_type)
       OR app._in_drive_identity_folder(p_company, d.folder_id)
       OR app._drive_identity_reference(p_company, d.id, true) THEN
      RETURN true;
    END IF;
    -- Routed by the inbox HR gatekeeper (1222): HR, whatever folder it sits in now.
    IF EXISTS (SELECT 1 FROM public.inbox_items i WHERE i.company_id = p_company AND i.hr_drive_document_id = p_document) THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- May the caller see this proposal (per kind)?
CREATE FUNCTION app._ai_draft_visible(r public.ai_drafts) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    IF r.kind = 'transfer' THEN
      -- As the stock screens (0170 / 0410 locations_select): a store hidden from the caller hides the proposal.
      RETURN app.has_permission('stock.view_movements')
         AND NOT ((r.payload ->> 'from_location_id')::uuid = ANY (app.hidden_stock_locations())
                  OR (r.payload ->> 'to_location_id')::uuid = ANY (app.hidden_stock_locations()));
    ELSIF r.kind = 'partner' THEN
      RETURN app.has_permission('partners.view');
    END IF;
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = r.company_id AND x.id = r.document_id;
    RETURN FOUND AND d.purged_at IS NULL
       AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type)
       AND NOT app._ai_filing_walled(r.company_id, r.document_id);
  END
  $$;

CREATE FUNCTION app._ai_draft_json(r public.ai_drafts) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := r.company_id;
    p jsonb := r.payload;
    v_detail jsonb := NULL;
  BEGIN
    IF r.kind = 'transfer' THEN
      v_detail := jsonb_build_object(
        'fromLocationId', p ->> 'from_location_id',
        'fromLocationName', (SELECT l.name FROM public.locations l WHERE l.company_id = c AND l.id = (p ->> 'from_location_id')::uuid),
        'toLocationId', p ->> 'to_location_id',
        'toLocationName', (SELECT l.name FROM public.locations l WHERE l.company_id = c AND l.id = (p ->> 'to_location_id')::uuid),
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'itemId', x.item_id, 'itemName', i.name, 'unitCode', u.code,
                   'batchId', x.batch_id, 'batchNumber', b.batch_number, 'qtyBase', x.qty_base::text) ORDER BY x.ord)
            FROM ROWS FROM (jsonb_to_recordset(p -> 'lines') AS (item_id uuid, batch_id uuid, qty_base numeric)) WITH ORDINALITY AS x(item_id, batch_id, qty_base, ord)
            LEFT JOIN public.items i ON i.company_id = c AND i.id = x.item_id
            LEFT JOIN public.units u ON u.company_id = c AND u.id = i.base_unit_id
            LEFT JOIN public.batches b ON b.company_id = c AND b.id = x.batch_id), '[]'::jsonb));
    ELSIF r.kind = 'partner' THEN
      v_detail := jsonb_build_object(
        'partnerKind', r.partner_kind, 'name', p ->> 'name', 'ice', r.ice,
        'legalName', p -> 'legal' ->> 'legal_name', 'city', p -> 'legal' ->> 'city', 'address', p -> 'legal' ->> 'address',
        'phone', p -> 'legal' ->> 'phone', 'isCompany', (p -> 'legal' ->> 'is_company')::boolean);
    ELSE
      v_detail := jsonb_build_object(
        'documentId', r.document_id,
        'documentName', (SELECT d.name FROM public.drive_documents d WHERE d.company_id = c AND d.id = r.document_id),
        'currentFolderName', (SELECT f.name FROM public.drive_documents d JOIN public.drive_folders f ON f.company_id = c AND f.id = d.folder_id
                               WHERE d.company_id = c AND d.id = r.document_id),
        -- The target folder only for a viewer who may open it (else both null: the proposal still shows its document).
        'folderId', CASE WHEN app.drive_level((p ->> 'folder_id')::uuid) IN ('read', 'write') THEN p ->> 'folder_id' END,
        'folderName', CASE WHEN app.drive_level((p ->> 'folder_id')::uuid) IN ('read', 'write')
                           THEN (SELECT f.name FROM public.drive_folders f WHERE f.company_id = c AND f.id = (p ->> 'folder_id')::uuid) END,
        'tags', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name) ORDER BY t.name)
                            FROM public.drive_tags t
                           WHERE t.company_id = c AND t.id IN (SELECT jsonb_array_elements_text(coalesce(p -> 'tag_ids', '[]'::jsonb))::uuid)), '[]'::jsonb),
        'recordType', p ->> 'record_type',
        'recordId', p ->> 'record_id');
    END IF;
    RETURN jsonb_build_object(
      'id', r.id, 'kind', r.kind, 'status', r.status, 'note', r.note,
      'createdAtLocal', app.casablanca_local(r.created_at),
      'createdByName', (SELECT u.display_name FROM public.users u WHERE u.id = r.created_by),
      'decidedAtLocal', CASE WHEN r.decided_at IS NULL THEN NULL ELSE app.casablanca_local(r.decided_at) END,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = r.decided_by),
      'resultId', r.result_id, 'rejectReason', r.reject_reason,
      'transfer', CASE WHEN r.kind = 'transfer' THEN v_detail END,
      'partner', CASE WHEN r.kind = 'partner' THEN v_detail END,
      'filing', CASE WHEN r.kind = 'filing' THEN v_detail END);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Creates (replay-safe on clientEventId)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ai_draft_transfer_create(p_event uuid, p_from uuid, p_to uuid, p_lines jsonb, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid;
    h text;
    v_hidden uuid[];
    v_lines jsonb;
    n integer;
  BEGIN
    PERFORM app.require_permission('stock.view_movements');
    PERFORM app.require_permission('purchases.draft');
    h := md5(jsonb_build_array(p_from, p_to, p_lines, p_note)::text);
    v := app._event_begin(p_event, 'ai_draft_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_from IS NULL OR p_to IS NULL OR p_from = p_to OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_lines) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_hidden := coalesce(app.hidden_stock_locations(), '{}'::uuid[]);
    SELECT count(*) INTO n FROM public.locations l
     WHERE l.company_id = c AND l.id IN (p_from, p_to) AND l.active AND l.kind <> 'damaged' AND NOT (l.id = ANY (v_hidden));
    IF n <> 2 THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT jsonb_agg(jsonb_build_object('item_id', x.item_id, 'batch_id', x.batch_id, 'qty_base', x.qty_base) ORDER BY x.ord)
      INTO v_lines
      FROM ROWS FROM (jsonb_to_recordset(p_lines) AS (item_id uuid, batch_id uuid, qty_base numeric)) WITH ORDINALITY AS x(item_id, batch_id, qty_base, ord);
    IF EXISTS (SELECT 1 FROM jsonb_to_recordset(v_lines) AS x(item_id uuid, batch_id uuid, qty_base numeric)
                WHERE x.item_id IS NULL OR x.qty_base IS NULL OR x.qty_base <= 0
                   OR NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = x.item_id)
                   OR (x.batch_id IS NOT NULL AND NOT EXISTS (
                         SELECT 1 FROM public.batches b WHERE b.company_id = c AND b.id = x.batch_id AND b.item_id = x.item_id))) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    INSERT INTO public.ai_drafts (company_id, kind, payload, note, created_by)
    VALUES (c, 'transfer', jsonb_build_object('from_location_id', p_from, 'to_location_id', p_to, 'lines', v_lines),
            nullif(btrim(p_note), ''), app.current_user_id())
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'ai_draft_transfer', h, v);
  END
  $$;

CREATE FUNCTION app.ai_draft_partner_create(p_event uuid, p_kind text, p_name text, p_legal jsonb, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid;
    h text;
    f jsonb;
    v_name text := nullif(btrim(p_name), '');
  BEGIN
    IF NOT (app.has_permission('sales.manage') OR app.has_permission('purchases.manage')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    h := md5(jsonb_build_array(p_kind, p_name, p_legal, p_note)::text);
    v := app._event_begin(p_event, 'ai_draft_partner', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_kind IS NULL OR p_kind NOT IN ('customer', 'supplier') OR v_name IS NULL OR length(v_name) > 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- The partner rule of 0197 (ICE checked and stored as digits; invalid -> invalid_ice).
    f := app._partner_fields(coalesce(p_legal, '{}'::jsonb), false);
    IF f ->> 'ice' IS NOT NULL THEN
      IF (p_kind = 'customer' AND EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.ice = f ->> 'ice'))
         OR (p_kind = 'supplier' AND EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.ice = f ->> 'ice'))
         OR EXISTS (SELECT 1 FROM public.ai_drafts d WHERE d.company_id = c AND d.kind = 'partner' AND d.status = 'proposed'
                      AND d.partner_kind = p_kind AND d.ice = f ->> 'ice') THEN
        RAISE EXCEPTION 'duplicate_partner';
      END IF;
    END IF;
    BEGIN
      INSERT INTO public.ai_drafts (company_id, kind, payload, partner_kind, ice, note, created_by)
      VALUES (c, 'partner', jsonb_build_object('name', v_name, 'legal', f), p_kind, f ->> 'ice', nullif(btrim(p_note), ''), app.current_user_id())
      RETURNING id INTO v;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_partner';
    END;
    RETURN app._event_end(p_event, 'ai_draft_partner', h, v);
  END
  $$;

CREATE FUNCTION app.ai_draft_filing_propose(p_event uuid, p_document uuid, p_folder uuid, p_tags uuid[], p_record_type app.chatter_record_type,
                                            p_record_id uuid, p_note text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid;
    h text;
    d public.drive_documents%ROWTYPE;
    v_tags uuid[] := coalesce(p_tags, '{}'::uuid[]);
  BEGIN
    PERFORM app.require_permission('drive.view');
    h := md5(jsonb_build_array(p_document, p_folder, v_tags, p_record_type, p_record_id, p_note)::text);
    v := app._event_begin(p_event, 'ai_draft_filing', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_folder IS NULL AND cardinality(v_tags) = 0 AND p_record_type IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF (p_record_type IS NULL) <> (p_record_id IS NULL) OR cardinality(v_tags) > 50 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- The document: visible to the caller and outside the HR wall (the same answer either way: not_found).
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_document;
    IF NOT FOUND OR d.purged_at IS NOT NULL OR d.trashed_at IS NOT NULL
       OR NOT app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type)
       OR app._ai_filing_walled(c, p_document) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- The target folder: one the caller sees, never the RH tree.
    IF p_folder IS NOT NULL AND (app.drive_level(p_folder) NOT IN ('read', 'write')
                                 OR app._drive_doc_is_rh_or_identity(c, p_folder, NULL, NULL)
                                 OR app._in_drive_identity_folder(c, p_folder)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(v_tags) AS t(id) WHERE NOT EXISTS (SELECT 1 FROM public.drive_tags g WHERE g.company_id = c AND g.id = t.id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- The record: never a type a document cannot be linked to (app._drive_check_link, 0455: invalid_event, as there);
    -- never an HR one, and one the caller may see (else not_found).
    IF p_record_type IN ('drive_document', 'project_task', 'opportunity', 'public_contract', 'decompte', 'inbox_item') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_record_type IS NOT NULL AND (p_record_type IN ('employee', 'attendance_sheet')
                                      OR NOT app._chatter_visible(p_record_type, p_record_id)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.ai_drafts (company_id, kind, payload, document_id, note, created_by)
    VALUES (c, 'filing',
            jsonb_build_object('folder_id', p_folder, 'tag_ids', to_jsonb(v_tags), 'record_type', p_record_type, 'record_id', p_record_id),
            p_document, nullif(btrim(p_note), ''), app.current_user_id())
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'ai_draft_filing', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ai_draft_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.ai_drafts%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = app.current_company_id() AND d.id = p_id;
    IF NOT FOUND OR NOT app._ai_draft_visible(r) THEN
      RETURN NULL;
    END IF;
    RETURN app._ai_draft_json(r);
  END
  $$;

CREATE FUNCTION app.ai_drafts_list(p_status text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN coalesce((
      SELECT jsonb_agg(app._ai_draft_json(d) ORDER BY d.created_at DESC, d.id)
        FROM (SELECT * FROM public.ai_drafts x
               WHERE x.company_id = app.current_company_id() AND (p_status IS NULL OR x.status = p_status)
                 AND app._ai_draft_visible(x)
               ORDER BY x.created_at DESC, x.id LIMIT 200) d), '[]'::jsonb);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. A person decides
-- ---------------------------------------------------------------------------------------------

-- stock.post + PIN (the op is stepUp): the existing multi-line transfer, then the proposal is accepted.
CREATE FUNCTION app.ai_draft_accept_transfer(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.ai_drafts%ROWTYPE;
    v uuid;
    h text := md5(coalesce(p_id::text, ''));
  BEGIN
    PERFORM app.require_permission('stock.post');
    v := app._event_begin(p_event, 'ai_draft_accept_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = c AND d.id = p_id AND d.kind = 'transfer' FOR UPDATE;
    IF NOT FOUND OR NOT app._ai_draft_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    v := app.transfer_stock_batch_once(md5(p_event::text || ':ai_draft_transfer')::uuid,
                                       (r.payload ->> 'from_location_id')::uuid, (r.payload ->> 'to_location_id')::uuid,
                                       r.payload -> 'lines', r.note);
    UPDATE public.ai_drafts d SET status = 'accepted', decided_by = app.current_user_id(), decided_at = now(), result_id = v
     WHERE d.company_id = c AND d.id = p_id;
    RETURN app._event_end(p_event, 'ai_draft_accept_transfer', h, v);
  END
  $$;

-- partner: partners.edit -> app.create_customer / create_supplier; filing: drive.upload -> move / tags / link.
CREATE FUNCTION app.ai_draft_accept(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.ai_drafts%ROWTYPE;
    v uuid;
    v_tags uuid[];
  BEGIN
    PERFORM app.require_member();
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = c AND d.id = p_id FOR UPDATE;
    IF NOT FOUND OR r.kind = 'transfer' OR NOT app._ai_draft_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.kind = 'partner' THEN
      PERFORM app.require_permission('partners.edit');
    ELSE
      PERFORM app.require_permission('drive.upload');
    END IF;
    IF r.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.kind = 'partner' THEN
      IF r.partner_kind = 'customer' THEN
        v := app.create_customer(r.payload ->> 'name', 'placeholder:web', r.payload -> 'legal');
      ELSE
        v := app.create_supplier(r.payload ->> 'name', 'placeholder:web', r.payload -> 'legal');
      END IF;
    ELSE
      IF r.payload ->> 'folder_id' IS NOT NULL THEN
        PERFORM app.drive_move_document(r.document_id, (r.payload ->> 'folder_id')::uuid);
      END IF;
      IF jsonb_array_length(coalesce(r.payload -> 'tag_ids', '[]'::jsonb)) > 0 THEN
        SELECT array_agg(DISTINCT t) INTO v_tags FROM (
          SELECT g.tag_id AS t FROM public.drive_document_tags g WHERE g.company_id = c AND g.document_id = r.document_id
          UNION SELECT jsonb_array_elements_text(r.payload -> 'tag_ids')::uuid) s;
        PERFORM app.drive_set_document_tags(r.document_id, v_tags);
      END IF;
      IF r.payload ->> 'record_type' IS NOT NULL THEN
        PERFORM app.drive_link_document(r.document_id, (r.payload ->> 'record_type')::app.chatter_record_type, (r.payload ->> 'record_id')::uuid);
      END IF;
      v := r.document_id;
    END IF;
    UPDATE public.ai_drafts d SET status = 'accepted', decided_by = app.current_user_id(), decided_at = now(), result_id = v
     WHERE d.company_id = c AND d.id = p_id;
    RETURN v;
  END
  $$;

-- The right that would accept it (or its author) may reject it. Again: already_decided.
CREATE FUNCTION app.ai_draft_reject(p_id uuid, p_reason text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.ai_drafts%ROWTYPE;
  BEGIN
    PERFORM app.require_member();
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = c AND d.id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app._ai_draft_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.created_by IS DISTINCT FROM app.current_user_id() THEN
      PERFORM app.require_permission(CASE r.kind WHEN 'transfer' THEN 'stock.post' WHEN 'partner' THEN 'partners.edit' ELSE 'drive.upload' END);
    END IF;
    IF r.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.ai_drafts d SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now(),
           reject_reason = left(nullif(btrim(p_reason), ''), 500)
     WHERE d.company_id = c AND d.id = p_id;
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. The draft tools the connector may run (auth.connector_begin_draft, body of 0223 with the list in a table)
-- ---------------------------------------------------------------------------------------------

-- Same table, shape and function body as 1301 (#324, sales drafts): every statement here is idempotent, so a fresh
-- database (1301 first) and a database with 1310 alone end with the same table and the same function.
CREATE TABLE IF NOT EXISTS auth.connector_draft_tools (
  tool text PRIMARY KEY CHECK (tool ~ '^[a-z][a-z_]{2,62}$')
);
ALTER TABLE auth.connector_draft_tools OWNER TO app_owner;
ALTER TABLE auth.connector_draft_tools ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON auth.connector_draft_tools FROM PUBLIC;
INSERT INTO auth.connector_draft_tools (tool) VALUES
  ('creer_devis_brouillon'), ('creer_demande_de_prix_brouillon'), ('proposer_facture_fournisseur'), ('creer_demande_chantier'),
  ('creer_reception_brouillon'), ('creer_transfert_brouillon'), ('proposer_classement_document'), ('creer_fiche_partenaire_brouillon')
ON CONFLICT DO NOTHING;

-- Verbatim 1301 body (reads the table, no fixed list).
CREATE OR REPLACE FUNCTION auth.connector_begin_draft(p_access_hash text, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
                                           p_ip text, p_max_minute integer, p_max_day integer, p_company_max_day integer,
                                           p_drafts_minute integer, p_drafts_day integer,
                                           p_company_drafts_minute integer, p_company_drafts_day integer)
  RETURNS TABLE (call_id bigint, state text, event_id uuid, created_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c record;
    v_id bigint;
    v_key text;
    v_state text;
    v_claim public.ai_tool_calls;
    -- 1301: one row per draft tool (auth.connector_draft_tools).
    v_tools constant text[] := ARRAY(SELECT t.tool FROM auth.connector_draft_tools t ORDER BY t.tool);
  BEGIN
    IF p_tool IS NULL OR NOT (p_tool = ANY (v_tools)) OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO c FROM auth.connector_context(p_access_hash);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.connectors cn WHERE cn.device_id = c.device_id FOR UPDATE;
    -- 0223: one company at a time here, so two connections cannot both slip under the company draft cap.
    PERFORM pg_advisory_xact_lock(hashtextextended('connector_drafts:' || c.company_id::text, 223));

    -- Limits: general (as connector_begin_call), then the draft tools of this connection.
    IF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_max_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_max_day
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_max_day THEN
      v_state := 'rate_limited';
    ELSIF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_drafts_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_drafts_day
       -- 0223: the whole company's draft tools (every connection), on top of the per-connection limits.
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_company_drafts_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.tool = ANY (v_tools) AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_drafts_day THEN
      v_state := 'drafts_limited';
    END IF;
    IF v_state IS NOT NULL THEN
      v_key := encode(sha256(convert_to(p_access_hash || '|' || coalesce(p_ip, ''), 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at)
          VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                  left(p_summary, 300), 'rate_limited', v_key, now())
          RETURNING id INTO v_id;
      END IF;
      RETURN QUERY SELECT v_id, v_state, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    -- Scope: "Brouillons autorisés" off, or a read-only link -> refused (logged, finished).
    IF NOT ('mosaid.draft' = ANY (c.scopes)) THEN
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, finished_at)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'insufficient_scope', now())
        RETURNING id INTO v_id;
      RETURN QUERY SELECT v_id, 'insufficient_scope'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    -- The claim: the identical call's row, still pending or done.
    SELECT * INTO v_claim FROM public.ai_tool_calls a
     WHERE a.device_id = c.device_id AND a.tool = p_tool AND a.draft_key = p_fingerprint AND a.result IN ('pending', 'ok');
    IF FOUND AND v_claim.result = 'pending' AND v_claim.at <= now() - interval '2 minutes' THEN
      UPDATE public.ai_tool_calls a SET result = 'abandoned', finished_at = now() WHERE a.id = v_claim.id;
      v_claim := NULL;
    ELSIF FOUND AND v_claim.result = 'pending' THEN
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, finished_at)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'draft_busy', now())
        RETURNING id INTO v_id;
      RETURN QUERY SELECT v_id, 'busy'::text, NULL::uuid, NULL::uuid;
      RETURN;
    END IF;

    IF v_claim.id IS NOT NULL THEN
      -- Done before: a plain audit row (no claim), the API answers with the first draft.
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary, result)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'pending')
        RETURNING id INTO v_id;
      v_state := 'replay';
    ELSE
      INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                        result, draft_key)
        VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                left(p_summary, 300), 'pending', p_fingerprint)
        RETURNING id INTO v_id;
      v_state := 'go';
    END IF;
    UPDATE auth.connectors cn SET last_used_at = now() WHERE cn.device_id = c.device_id;
    UPDATE auth.oauth_clients cl SET last_used_at = now() WHERE cl.client_id = c.client_id;
    RETURN QUERY SELECT v_id, v_state, auth._draft_event_id(c.device_id, p_tool, p_fingerprint), v_claim.created_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ai_filing_walled(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ai_draft_visible(public.ai_drafts) OWNER TO app_owner;
ALTER FUNCTION app._ai_draft_json(public.ai_drafts) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_transfer_create(uuid, uuid, uuid, jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_partner_create(uuid, text, text, jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_filing_propose(uuid, uuid, uuid, uuid[], app.chatter_record_type, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.ai_drafts_list(text) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_accept_transfer(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_accept(uuid) OWNER TO app_owner;
ALTER FUNCTION app.ai_draft_reject(uuid, text) OWNER TO app_owner;
ALTER FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._ai_filing_walled(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._ai_draft_visible(public.ai_drafts) FROM PUBLIC;
REVOKE ALL ON FUNCTION app._ai_draft_json(public.ai_drafts) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_transfer_create(uuid, uuid, uuid, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_partner_create(uuid, text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_filing_propose(uuid, uuid, uuid, uuid[], app.chatter_record_type, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_get(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_drafts_list(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_accept_transfer(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_accept(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.ai_draft_reject(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.ai_draft_transfer_create(uuid, uuid, uuid, jsonb, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_partner_create(uuid, text, text, jsonb, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_filing_propose(uuid, uuid, uuid, uuid[], app.chatter_record_type, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_get(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_drafts_list(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_accept_transfer(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_accept(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_draft_reject(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION auth.connector_begin_draft(text, text, text[], text, text, text, integer, integer, integer, integer, integer, integer, integer) TO app_auth;
