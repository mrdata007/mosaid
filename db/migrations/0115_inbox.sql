-- 0115: Boîte de réception (inbox), slice S1 of docs/superpowers/plans/2026-11-18-whatsapp-inbox.md
-- (the plan's "0065_inbox"; renumbered: 0114 / 0120 are taken by other branches).
-- REVIEW STOP: files, AI path, permissions, personal data (messages, sender).
--
-- Upload path only (no WhatsApp yet: that is S3, 0072-style "wa" migration, own review). A person
-- uploads one to ten pages (photo / PDF); the server reads them later (job queue in this table) and,
-- for a supplier invoice or a delivery slip whose supplier is found by ICE, makes a DRAFT through the
-- existing functions (app.propose_supplier_invoice / app.draft_receipt) AS THE SENDER. Nothing is
-- posted, no stock moves, no payment is recorded: those stay behind their own ops and PIN.
--
-- 1. Permissions inbox.submit (send / upload), inbox.view (open the app: every item the class allows),
--    inbox.process (+ inbox.view: reclassify, make the draft, retry, reject). New companies' templates:
--    submit for every staff template with a personal login (not the draft-only worker / magasin
--    templates: the CEO may tick it there, it is shop-safe); view for admin, achats, ventes, finance, checker; process for
--    admin, achats, finance. Existing companies: owners only until the CEO ticks the codes (0012 rule).
--    inbox.submit is shop-safe (plan: the shop phone uploads, it has no personal number); none is
--    connector-safe.
-- 2. files: kind 'inbox' (jpeg / png / webp / pdf, up to 5 MB), ALWAYS encrypted (aesgcm-v1 with the
--    company's data key of 0064: IDs, bank papers and payslips arrive here; plan-new-apps ruling 4).
--    Registered by app.register_inbox_file (inbox.submit), never by app.register_file (its kind list
--    does not name 'inbox': invalid_event). Counted in the photo / document daily caps (500 a company,
--    100 a person, byte caps) like any non-Drive file. The key comes from app.inbox_upload_key (the
--    0064 key, inbox.submit instead of drive.upload); app.inbox_open_file gives it back for a download
--    the caller may see. files_select restated (0106 policy + the inbox branch, app._inbox_file_visible).
-- 3. inbox_items + inbox_item_files. Who sees an item (app._inbox_access):
--      'full' = inbox.view AND the right for its class (supplier_invoice / delivery_slip:
--               purchases.view; payment_proof: payments.view or supplier_payments.view;
--               customer_order: sales.view; other / unreadable / not read yet: inbox.view alone);
--      'own'  = the sender, without that right: status, class, pages and his note, NOT what was read
--               (amounts, partner, reference stay hidden);
--      'none' otherwise (another company: nothing).
--    SELECT for app_user under a policy on that rule (second lock); every op reads through the definer
--    functions below, which blank the read fields for 'own'.
-- 4. Writes: app.inbox_upload_once (client event 'inbox_upload'), app.inbox_reclassify,
--    app.inbox_create_draft (deterministic event per item: a second call returns the same draft),
--    app.inbox_retry, app.inbox_reject. Rejected / done / drafted items are frozen (trigger).
-- 5. The reading worker (schema intake, EXECUTE for app_auth only, never app_user): intake.next_jobs
--    (claims due items with FOR UPDATE SKIP LOCKED, a 10-minute lease, 5 attempts), intake.job_pages
--    (file ids + the wrapped key, only while 'reading' and the sender still active with inbox.submit),
--    intake.apply_reading (writes the ai_proposals row and the item, matches the supplier in SQL,
--    makes the draft as the sender), intake.job_failed (back-off, then 'failed'). Inside
--    apply_reading the database itself sets the context to the item's sender and company (taken from
--    the row, never from the caller); the device is empty, so no PIN was ever verified, and the only
--    functions it calls are the two draft makers. The text of a document is data: it can only fill
--    the draft's fields.
-- 6. Checks after the reading (each -> a reason, never an error): class unknown -> unreadable;
--    ICE not 15 digits -> ignored; our own ICE -> ignored; date in the future / unreadable -> dropped;
--    total < 0 or VAT > total -> dropped; confidence under 0.8 on total / date / reference ->
--    low_confidence; supplier + reference already billed -> duplicate_ref; supplier by name only ->
--    partner_suggested (a person ticks it: "Créer le brouillon"); no supplier -> no_supplier; sender
--    without purchases.draft -> no_draft_right. Same file bytes already in an open item -> the new
--    item is not read: needs_check 'duplicate' with duplicate_of.
-- Not here: WhatsApp (S3), audio, payment proof / customer order drafts (S2), monthly AI cap per
-- company, burst grouping, Drive filing (D-8), the real AI reader (S0 gate test first, Ali's spend OK).

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('inbox.submit', '{}', true),
  ('inbox.view', '{}', false),
  ('inbox.process', '{inbox.view}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, 'inbox.submit' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'rh', 'production', 'checker',
                                           'rep', 'driver', 'chef_chantier']) AS k
UNION ALL
SELECT k, 'inbox.view' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'checker']) AS k
UNION ALL
SELECT k, 'inbox.process' FROM unnest(ARRAY['admin', 'achats', 'finance']) AS k;

-- ---------------------------------------------------------------------------------------------
-- 2. files: kind inbox
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files DROP CONSTRAINT files_kind_check;
ALTER TABLE public.files ADD CONSTRAINT files_kind_check CHECK (kind IN ('catalog', 'material', 'document', 'drive', 'face', 'inbox'));
ALTER TABLE public.files DROP CONSTRAINT files_check;
ALTER TABLE public.files ADD CONSTRAINT files_check CHECK (mime <> 'application/pdf' OR kind IN ('document', 'drive', 'inbox'));
ALTER TABLE public.files ADD CONSTRAINT files_inbox_encrypted
  CHECK (kind <> 'inbox' OR (enc = 'aesgcm-v1' AND mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')));

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.inbox_items (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  channel         text NOT NULL DEFAULT 'upload' CHECK (channel IN ('upload', 'whatsapp')),
  sender_user_id  uuid NOT NULL,
  received_at     timestamptz NOT NULL DEFAULT now(),
  note            text CHECK (note IS NULL OR (length(note) BETWEEN 1 AND 2000)),
  class           text CHECK (class IN ('supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'unreadable')),
  status          text NOT NULL DEFAULT 'received'
                    CHECK (status IN ('received', 'reading', 'proposed', 'needs_check', 'drafted', 'done', 'rejected', 'failed', 'not_read')),
  extracted       jsonb CHECK (extracted IS NULL OR jsonb_typeof(extracted) = 'object'),
  ai_proposal_id  uuid,
  check_reason    text CHECK (check_reason IS NULL OR check_reason ~ '^[a-z_]{1,40}$'),
  partner_type    text CHECK (partner_type IN ('supplier', 'customer')),
  partner_id      uuid,
  match_basis     text CHECK (match_basis IN ('ice', 'name', 'manual')),
  linked_type     text CHECK (linked_type IN ('supplier_invoice', 'receipt')),
  linked_id       uuid,
  duplicate_of    uuid,
  client_event_id uuid NOT NULL,
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  next_attempt_at timestamptz,
  decided_by      uuid,
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  FOREIGN KEY (company_id, sender_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, duplicate_of) REFERENCES public.inbox_items (company_id, id),
  CHECK ((partner_type IS NULL) = (partner_id IS NULL) AND (partner_id IS NULL) = (match_basis IS NULL)),
  CHECK ((linked_type IS NULL) = (linked_id IS NULL)),
  CHECK (status <> 'needs_check' OR check_reason IS NOT NULL),
  CHECK (status <> 'drafted' OR linked_id IS NOT NULL),
  CHECK ((status IN ('done', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status NOT IN ('received', 'reading') OR next_attempt_at IS NOT NULL)
);
CREATE INDEX inbox_items_company_idx ON public.inbox_items (company_id, received_at DESC);
CREATE INDEX inbox_items_due_idx ON public.inbox_items (next_attempt_at) WHERE status IN ('received', 'reading');
ALTER TABLE public.inbox_items OWNER TO app_owner;
ALTER TABLE public.inbox_items ENABLE ROW LEVEL SECURITY;

-- The pages of an item, in order. A file belongs to one item at most.
CREATE TABLE public.inbox_item_files (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  item_id    uuid NOT NULL,
  file_id    uuid NOT NULL,
  page_no    integer NOT NULL CHECK (page_no BETWEEN 1 AND 10),
  PRIMARY KEY (company_id, item_id, page_no),
  UNIQUE (company_id, file_id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.inbox_items (company_id, id),
  FOREIGN KEY (company_id, file_id) REFERENCES public.files (company_id, id)
);
ALTER TABLE public.inbox_item_files OWNER TO app_owner;
ALTER TABLE public.inbox_item_files ENABLE ROW LEVEL SECURITY;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.inbox_items
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Frozen once decided; pages never change; nothing is deleted.
CREATE FUNCTION app.tg_inbox_item_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' OR OLD.status IN ('done', 'rejected')
       OR (OLD.status = 'drafted' AND NEW.status NOT IN ('drafted', 'done')) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF NEW.company_id <> OLD.company_id OR NEW.sender_user_id <> OLD.sender_user_id OR NEW.client_event_id <> OLD.client_event_id
       OR NEW.channel <> OLD.channel OR NEW.received_at <> OLD.received_at OR NEW.note IS DISTINCT FROM OLD.note
       OR (OLD.linked_id IS NOT NULL AND (NEW.linked_id IS DISTINCT FROM OLD.linked_id OR NEW.linked_type IS DISTINCT FROM OLD.linked_type)) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER inbox_items_frozen BEFORE UPDATE OR DELETE ON public.inbox_items
  FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_item_frozen();

CREATE FUNCTION app.tg_inbox_item_files_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER inbox_item_files_frozen BEFORE UPDATE OR DELETE ON public.inbox_item_files
  FOR EACH ROW EXECUTE FUNCTION app.tg_inbox_item_files_frozen();

-- ---------------------------------------------------------------------------------------------
-- 4. Who sees what
-- ---------------------------------------------------------------------------------------------

-- 'full' | 'own' | 'none' for the caller (see the header, 3).
CREATE FUNCTION app._inbox_access(p_company uuid, p_sender uuid, p_class text) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
      WHEN p_company IS DISTINCT FROM app.current_company_id() OR app.current_user_id() IS NULL THEN 'none'
      WHEN app.has_permission('inbox.view') AND (
             CASE
               WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN app.has_permission('purchases.view')
               WHEN p_class = 'payment_proof' THEN app.has_permission('payments.view') OR app.has_permission('supplier_payments.view')
               WHEN p_class = 'customer_order' THEN app.has_permission('sales.view')
               ELSE true
             END) THEN 'full'
      WHEN p_sender = app.current_user_id() THEN 'own'
      ELSE 'none'
    END
  $$;

CREATE POLICY inbox_items_select ON public.inbox_items FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app._inbox_access(company_id, sender_user_id, class) <> 'none');
CREATE POLICY inbox_item_files_select ON public.inbox_item_files FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.inbox_items i
                      WHERE i.company_id = inbox_item_files.company_id AND i.id = inbox_item_files.item_id));
GRANT SELECT ON public.inbox_items, public.inbox_item_files TO app_user;

-- An inbox file: a page of an item the caller sees (sender included), or a page of an item whose
-- draft bill / receipt the caller may read (purchases.view: the bill screen shows its paper). The
-- link is the item's own linked_id, never a photo_path text (review F1: any draft could name a page).
CREATE FUNCTION app._inbox_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.inbox_item_files f
                     JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
                    WHERE f.company_id = app.current_company_id() AND f.file_id = p_file
                      AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none')
        OR (app.has_permission('purchases.view') AND EXISTS (
              SELECT 1 FROM public.inbox_item_files f
                JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
               WHERE f.company_id = app.current_company_id() AND f.file_id = p_file
                 AND i.linked_type IN ('supplier_invoice', 'receipt') AND i.linked_id IS NOT NULL))
  $$;

-- files_select: the 0106 policy + the inbox branch.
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
                              -- the uploader, between the upload and inbox.upload (the item does not exist yet)
                              OR (created_by = app.current_user_id()
                                  AND NOT EXISTS (SELECT 1 FROM public.inbox_item_files x
                                                   WHERE x.company_id = files.company_id AND x.file_id = files.id))))
    )
  );

-- ---------------------------------------------------------------------------------------------
-- 5. Files: key, register, open
-- ---------------------------------------------------------------------------------------------

-- The company's data key (0064's table and rule: inserts the server's candidate when the company has
-- none), for inbox.submit.
CREATE FUNCTION app.inbox_upload_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('inbox.submit');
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

-- One inbox page. Same daily caps as photos / documents (register_file 0064 counts every non-Drive
-- row, inbox included, under the same lock), idempotent on the id for its own uploader.
CREATE FUNCTION app.register_inbox_file(p_id uuid, p_mime text, p_bytes integer, p_sha256 text, p_key_id uuid) RETURNS uuid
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
  BEGIN
    PERFORM app.require_permission('inbox.submit');
    v_company := app.current_company_id();
    IF p_id IS NULL OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_key_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.company_file_keys k WHERE k.company_id = v_company AND k.id = p_key_id AND k.retired_at IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_n, v_total
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
      IF v_n >= 500 OR v_total + p_bytes > 1073741824 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint INTO v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_by = app.current_user_id()
         AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
      IF v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
        VALUES (p_id, v_company, 'inbox', p_mime, p_bytes, p_sha256, app.current_user_id(), 'aesgcm-v1', p_key_id)
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    IF f.company_id <> v_company OR f.created_by <> app.current_user_id() OR f.kind <> 'inbox'
       OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 OR f.key_id IS DISTINCT FROM p_key_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

-- The wrapped key of an inbox file the caller may see (files_select), else not_found. No log line:
-- the item itself is the record; reads are not counted (as photos).
CREATE FUNCTION app.inbox_open_file(p_file uuid) RETURNS TABLE (key_id uuid, wrapped_key text)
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
                         OR (f.created_by = app.current_user_id()
                             AND NOT EXISTS (SELECT 1 FROM public.inbox_item_files x WHERE x.company_id = c AND x.file_id = p_file))) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY SELECT k.id, k.wrapped_key FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Upload and the office's actions
-- ---------------------------------------------------------------------------------------------

-- inbox.submit. 1-10 pages uploaded by the caller (kind inbox), not yet in an item; optional note.
-- Same file bytes (sha256 of page 1) in an item of the company that is not rejected -> the item is
-- made but not read: needs_check 'duplicate', duplicate_of = that item. Replay-safe (kind
-- 'inbox_upload'): same event + same content -> the same item.
CREATE FUNCTION app.inbox_upload_once(p_event uuid, p_file_ids uuid[], p_note text) RETURNS uuid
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
     WHERE f1.company_id = c AND f1.id = p_file_ids[1] AND i2.status <> 'rejected'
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
CREATE FUNCTION app._inbox_lock(p_id uuid) RETURNS public.inbox_items
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id FOR UPDATE;
    IF NOT FOUND OR app._inbox_access(r.company_id, r.sender_user_id, r.class) <> 'full' THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- inbox.process. Sets the class by hand (the read fields stay). Not while reading, not once drafted /
-- decided. A class the caller may not see -> forbidden_role (he would lose the item from sight).
CREATE FUNCTION app.inbox_reclassify(p_id uuid, p_class text) RETURNS void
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
    IF r.status IN ('received', 'reading') THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
    IF r.status IN ('drafted', 'done', 'rejected') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF app._inbox_access(r.company_id, r.sender_user_id, p_class) <> 'full' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.inbox_items
       SET class = p_class,
           status = CASE WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN 'needs_check' ELSE 'proposed' END,
           check_reason = CASE WHEN p_class IN ('supplier_invoice', 'delivery_slip') THEN coalesce(check_reason, 'reclassified') ELSE NULL END
     WHERE id = r.id;
  END
  $$;

-- Deterministic client event id of the draft made for an item (the draft's own replay key).
CREATE FUNCTION app._inbox_draft_event(p_item uuid) RETURNS uuid
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT md5('inbox-draft:' || p_item::text)::uuid $$;

-- Header + lines for app.propose_supplier_invoice from the read fields (already cleaned).
CREATE FUNCTION app._inbox_bill_header(p_supplier uuid, x jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
      'supplier_id', p_supplier::text,
      'supplier_ref', x ->> 'reference',
      'invoice_date', x ->> 'documentDate',
      'due_date', x ->> 'dueDate',
      'total_centimes', x -> 'totalCentimes',
      'vat_centimes', x -> 'vatCentimes'))
  $$;

CREATE FUNCTION app._inbox_bill_lines(x jsonb) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'description', l ->> 'description',
             'qty', l -> 'qty',
             'line_total_centimes', l -> 'totalCentimes')) ORDER BY n), '[]'::jsonb)
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(x -> 'lines') = 'array' THEN x -> 'lines' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS e (l, n)
  $$;

-- Makes the draft for a read item, in the CURRENT context (the office person, or the sender inside
-- intake.apply_reading). The draft functions check purchases.draft themselves. Returns the draft id.
CREATE FUNCTION app._inbox_make_draft(r public.inbox_items, p_supplier uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    v_file uuid;
    x jsonb := coalesce(r.extracted, '{}'::jsonb);
  BEGIN
    SELECT f.file_id INTO v_file FROM public.inbox_item_files f WHERE f.company_id = r.company_id AND f.item_id = r.id ORDER BY f.page_no LIMIT 1;
    -- Review F3: the draft's event id can be worked out from the item id; a bill / receipt already made
    -- with it (by hand, before the item links it) is refused, never adopted.
    IF EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = r.company_id AND s.client_event_id = app._inbox_draft_event(r.id))
       OR EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = r.company_id AND x.client_event_id = app._inbox_draft_event(r.id)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.class = 'supplier_invoice' THEN
      v := app.propose_supplier_invoice(app._inbox_draft_event(r.id), 'file:' || v_file::text, r.ai_proposal_id,
                                        app._inbox_bill_header(p_supplier, x), app._inbox_bill_lines(x), 'invoice');
      UPDATE public.inbox_items SET linked_type = 'supplier_invoice', linked_id = v, status = 'drafted' WHERE id = r.id;
    ELSIF r.class = 'delivery_slip' THEN
      v := app.draft_receipt(app._inbox_draft_event(r.id), p_supplier, 'file:' || v_file::text, r.ai_proposal_id, '[]'::jsonb, NULL);
      UPDATE public.inbox_items SET linked_type = 'receipt', linked_id = v, status = 'drafted' WHERE id = r.id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

-- inbox.process (+ purchases.draft, checked by the draft function). Makes the draft of a supplier
-- invoice / delivery slip item that has none (sender without the right, supplier found by name or
-- not found, reclassified). p_supplier_id: the supplier the person chose (else the matched one).
-- A second call returns the same draft.
CREATE FUNCTION app.inbox_create_draft(p_id uuid, p_supplier_id uuid) RETURNS uuid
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
    -- The bill path needs a file: an AI reading without a page is impossible here (1-10 pages).
    RETURN app._inbox_make_draft(r, v_supplier);
  END
  $$;

-- inbox.process. Reads the item again: failed, not read, unreadable / bad reading, or reclassified
-- with nothing drafted. The attempts start again.
CREATE FUNCTION app.inbox_retry(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.status IN ('received', 'reading') THEN
      RETURN;
    END IF;
    IF r.status NOT IN ('failed', 'not_read', 'needs_check', 'proposed') OR r.linked_id IS NOT NULL OR r.duplicate_of IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.inbox_items
       SET status = 'received', check_reason = NULL, attempts = 0, next_attempt_at = now(), class = NULL, extracted = NULL,
           partner_type = NULL, partner_id = NULL, match_basis = NULL
     WHERE id = r.id;
  END
  $$;

-- inbox.process. Refuses an item (spam, wrong paper, duplicate). Not once a draft exists (reject the
-- draft in Achats). A second call on a rejected item does nothing.
CREATE FUNCTION app.inbox_reject(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.status = 'rejected' THEN
      RETURN;
    END IF;
    IF r.status IN ('drafted', 'done', 'reading') THEN
      RAISE EXCEPTION '%', CASE WHEN r.status = 'reading' THEN 'not_ready' ELSE 'already_decided' END;
    END IF;
    UPDATE public.inbox_items SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now(), next_attempt_at = NULL
     WHERE id = r.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Reads (blanked read fields for 'own')
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._inbox_json(r public.inbox_items) RETURNS jsonb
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

-- inbox.view or inbox.submit (the sender's own items). Newest first; filters optional.
CREATE FUNCTION app.inbox_list(p_status text, p_class text, p_mine boolean, p_limit integer, p_offset integer)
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
       WHERE i.company_id = app.current_company_id()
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
CREATE FUNCTION app.inbox_counts() RETURNS TABLE (bucket text, n integer)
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
         WHERE i.company_id = app.current_company_id() AND i.status NOT IN ('rejected', 'done')
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none')
      SELECT coalesce(v.class, 'unread'), count(*)::integer FROM v GROUP BY 1
      UNION ALL
      SELECT 'needs_check', count(*)::integer FROM v WHERE v.status = 'needs_check';
  END
  $$;

-- inbox.view or inbox.submit. One item with its pages and, for 'full', every read field and line.
CREATE FUNCTION app.inbox_get(p_id uuid) RETURNS jsonb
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
    SELECT * INTO r FROM public.inbox_items i WHERE i.company_id = app.current_company_id() AND i.id = p_id;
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

-- ---------------------------------------------------------------------------------------------
-- 8. The reading worker (schema intake: app_auth only)
-- ---------------------------------------------------------------------------------------------

CREATE SCHEMA intake AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA intake FROM PUBLIC;
GRANT USAGE ON SCHEMA intake TO app_auth;

-- Claims up to p_limit due items: received and due, or a reading whose lease ran out. Each claim
-- takes an attempt; the sixth -> failed (never read). Lease: 10 minutes.
CREATE FUNCTION intake.next_jobs(p_limit integer) RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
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
         WHERE i.status IN ('received', 'reading') AND i.next_attempt_at <= now() AND i.attempts < 5
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- Sets the request context to the item's sender (from the row). Device empty: no PIN, no device.
CREATE FUNCTION intake._as_sender(r public.inbox_items) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  BEGIN
    PERFORM set_config('app.company_id', r.company_id::text, true),
            set_config('app.user_id', r.sender_user_id::text, true),
            set_config('app.device_id', '', true);
    RETURN EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = r.company_id AND m.user_id = r.sender_user_id AND m.active AND u.active)
           AND app.has_permission('inbox.submit');
  END
  $$;

-- The pages to read and the company's wrapped key, while the item is 'reading'. A sender who left
-- or lost inbox.submit: the item becomes not_read (no reading, no cost) and nothing is returned.
CREATE FUNCTION intake.job_pages(p_item uuid)
  RETURNS TABLE (company_id uuid, file_id uuid, page_no integer, mime text, bytes integer, sha256 text, key_id uuid, wrapped_key text, note text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN;
    END IF;
    RETURN QUERY
      SELECT f.company_id, f.file_id, f.page_no, fl.mime, fl.bytes, fl.sha256, k.id, k.wrapped_key, r.note
        FROM public.inbox_item_files f
        JOIN public.files fl ON fl.company_id = f.company_id AND fl.id = f.file_id
        JOIN public.company_file_keys k ON k.company_id = fl.company_id AND k.id = fl.key_id
       WHERE f.company_id = r.company_id AND f.item_id = r.id
       ORDER BY f.page_no;
  END
  $$;

-- A reading that failed (provider down, bad bytes): back to 'received' after 2^attempts minutes, or
-- 'failed' after the fifth attempt.
CREATE FUNCTION intake.job_failed(p_item uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.inbox_items i
       SET status = CASE WHEN i.attempts >= 5 THEN 'failed' ELSE 'received' END,
           check_reason = CASE WHEN i.attempts >= 5
                               THEN CASE WHEN p_reason ~ '^[a-z_]{1,40}$' THEN p_reason ELSE 'read_failed' END END,
           next_attempt_at = CASE WHEN i.attempts >= 5 THEN NULL ELSE now() + make_interval(mins => (2 ^ i.attempts)::integer) END
     WHERE i.id = p_item AND i.status = 'reading';
  END
  $$;

-- Lower case, accents and punctuation out, legal forms out ("Sté", "SARL", "SA", "SARLAU").
CREATE FUNCTION app._norm_partner_name(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT nullif(btrim(regexp_replace(
             regexp_replace(
               translate(lower(coalesce(p, '')), 'àâäáãåçéèêëíìîïñóòôöõúùûüýÿœ', 'aaaaaaceeeeiiiinooooouuuuyyo'),
               '[^a-z0-9]+', ' ', 'g'),
             '(^| )(ste|societe|sarl|sarlau|sa|ets|etablissements)( |$)', ' ', 'g')), '')
  $$;

-- The reading: payload = { class, fields: { partnerName, partnerIce, reference, documentDate,
-- dueDate, totalCentimes, vatCentimes }, confidence: { reference, documentDate, totalCentimes },
-- lines: [ { description, qty, totalCentimes } ] } (the API checks its shape; here every field is
-- checked again and a bad one is dropped, never an error). Writes the ai_proposals row and the
-- item, matches the supplier, and makes the draft as the sender when allowed. Returns the status.
CREATE FUNCTION intake.apply_reading(p_item uuid, p_payload jsonb, p_model text, p_input_tokens integer, p_output_tokens integer,
                                     p_cost_micro_usd bigint) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    c uuid;
    f jsonb;
    conf jsonb;
    v_class text;
    v_ice text;
    v_name text;
    v_ref text;
    v_date text;
    v_due text;
    v_total bigint;
    v_vat bigint;
    v_lines jsonb;
    v_low text[] := '{}';
    v_reason text;
    v_supplier uuid;
    v_basis text;
    v_ai uuid;
    v_status text;
    x jsonb;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'stale';
    END IF;
    c := r.company_id;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN 'not_read';
    END IF;
    IF p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object' OR p_model IS NULL OR btrim(p_model) = ''
       OR p_input_tokens IS NULL OR p_input_tokens < 0 OR p_output_tokens IS NULL OR p_output_tokens < 0
       OR p_cost_micro_usd IS NULL OR p_cost_micro_usd < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.ai_proposals (company_id, kind, source_ref, model, input_tokens, output_tokens, cost_micro_usd, payload, created_by)
    VALUES (c, 'inbox_read', 'inbox:' || r.id::text, left(p_model, 100), p_input_tokens, p_output_tokens, p_cost_micro_usd,
            p_payload, r.sender_user_id)
    RETURNING id INTO v_ai;

    v_class := p_payload ->> 'class';
    IF v_class IS NULL OR v_class NOT IN ('supplier_invoice', 'delivery_slip', 'payment_proof', 'customer_order', 'other', 'unreadable') THEN
      v_class := 'unreadable';
      v_reason := 'bad_reading';
    END IF;
    f := CASE WHEN jsonb_typeof(p_payload -> 'fields') = 'object' THEN p_payload -> 'fields' ELSE '{}'::jsonb END;
    conf := CASE WHEN jsonb_typeof(p_payload -> 'confidence') = 'object' THEN p_payload -> 'confidence' ELSE '{}'::jsonb END;

    -- Each field: kept only when it has the right shape.
    v_name := CASE WHEN jsonb_typeof(f -> 'partnerName') = 'string' THEN left(btrim(f ->> 'partnerName'), 200) END;
    v_ice := CASE WHEN jsonb_typeof(f -> 'partnerIce') = 'string' AND app.is_valid_ice(regexp_replace(f ->> 'partnerIce', '\s', '', 'g'))
                  THEN regexp_replace(f ->> 'partnerIce', '\s', '', 'g') END;
    IF v_ice IS NOT NULL AND EXISTS (SELECT 1 FROM public.company_legal_details d WHERE d.company_id = c AND d.ice = v_ice) THEN
      v_ice := NULL; -- our own ICE (the buyer's block of the paper)
    END IF;
    v_ref := CASE WHEN jsonb_typeof(f -> 'reference') = 'string' THEN nullif(left(btrim(f ->> 'reference'), 60), '') END;
    v_date := CASE WHEN jsonb_typeof(f -> 'documentDate') = 'string' AND f ->> 'documentDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'documentDate' END;
    v_due := CASE WHEN jsonb_typeof(f -> 'dueDate') = 'string' AND f ->> 'dueDate' ~ '^\d{4}-\d{2}-\d{2}$' THEN f ->> 'dueDate' END;
    BEGIN
      IF v_date IS NOT NULL AND (v_date::date > app.today() OR v_date::date < date '2000-01-01') THEN
        v_date := NULL;
        v_low := array_append(v_low, 'documentDate');
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_date := NULL;
      v_low := array_append(v_low, 'documentDate');
    END;
    BEGIN
      IF v_due IS NOT NULL AND v_due::date < date '2000-01-01' THEN
        v_due := NULL;
      END IF;
    EXCEPTION WHEN data_exception THEN
      v_due := NULL;
    END;
    v_total := CASE WHEN jsonb_typeof(f -> 'totalCentimes') = 'number' AND (f ->> 'totalCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'totalCentimes')::bigint END;
    v_vat := CASE WHEN jsonb_typeof(f -> 'vatCentimes') = 'number' AND (f ->> 'vatCentimes') ~ '^[0-9]{1,13}$' THEN (f ->> 'vatCentimes')::bigint END;
    IF v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total THEN
      v_vat := NULL;
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
             'description', CASE WHEN jsonb_typeof(l -> 'description') = 'string' THEN left(btrim(l ->> 'description'), 200) END,
             'qty', CASE WHEN jsonb_typeof(l -> 'qty') = 'number' AND (l ->> 'qty') ~ '^[0-9]{1,9}(\.[0-9]{1,3})?$' AND (l ->> 'qty')::numeric > 0
                         THEN l -> 'qty' END,
             'totalCentimes', CASE WHEN jsonb_typeof(l -> 'totalCentimes') = 'number' AND (l ->> 'totalCentimes') ~ '^[0-9]{1,13}$'
                                   THEN l -> 'totalCentimes' END)) ORDER BY n), '[]'::jsonb)
      INTO v_lines
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_payload -> 'lines') = 'array' THEN p_payload -> 'lines' ELSE '[]'::jsonb END)
           WITH ORDINALITY AS e (l, n)
     WHERE n <= 200 AND jsonb_typeof(l) = 'object';
    -- Confidence under 0.8 on the three fields that matter.
    IF jsonb_typeof(conf -> 'totalCentimes') = 'number' AND (conf ->> 'totalCentimes')::numeric < 0.8 THEN v_low := array_append(v_low, 'totalCentimes'); END IF;
    IF jsonb_typeof(conf -> 'documentDate') = 'number' AND (conf ->> 'documentDate')::numeric < 0.8 THEN v_low := array_append(v_low, 'documentDate'); END IF;
    IF jsonb_typeof(conf -> 'reference') = 'number' AND (conf ->> 'reference')::numeric < 0.8 THEN v_low := array_append(v_low, 'reference'); END IF;

    x := jsonb_strip_nulls(jsonb_build_object('partnerName', v_name, 'partnerIce', v_ice, 'reference', v_ref, 'documentDate', v_date,
                                              'dueDate', v_due, 'totalCentimes', v_total, 'vatCentimes', v_vat))
         || jsonb_build_object('lines', v_lines, 'lowConfidence', to_jsonb(ARRAY(SELECT DISTINCT u FROM unnest(v_low) AS u ORDER BY 1)));

    -- Supplier: ICE exact -> matched; else the normalised name exact -> suggested (a person ticks it).
    IF v_class IN ('supplier_invoice', 'delivery_slip') THEN
      IF v_ice IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = c AND s.ice = v_ice;
        IF v_supplier IS NOT NULL THEN v_basis := 'ice'; END IF;
      END IF;
      IF v_supplier IS NULL AND app._norm_partner_name(v_name) IS NOT NULL THEN
        SELECT s.id INTO v_supplier FROM public.suppliers s
         WHERE s.company_id = c
           AND (app._norm_partner_name(s.legal_name) = app._norm_partner_name(v_name) OR app._norm_partner_name(s.name) = app._norm_partner_name(v_name))
         ORDER BY s.created_at LIMIT 1;
        IF v_supplier IS NOT NULL THEN v_basis := 'name'; END IF;
      END IF;
      IF v_class = 'supplier_invoice' AND v_supplier IS NOT NULL AND v_ref IS NOT NULL
         AND EXISTS (SELECT 1 FROM public.supplier_invoices s
                      WHERE s.company_id = c AND s.supplier_id = v_supplier AND lower(s.supplier_ref) = lower(v_ref)
                        AND s.status <> 'rejected') THEN
        v_reason := 'duplicate_ref';
      ELSIF v_supplier IS NULL THEN
        v_reason := 'no_supplier';
      ELSIF v_basis = 'name' THEN
        v_reason := 'partner_suggested';
      ELSIF NOT app.has_permission('purchases.draft') THEN
        v_reason := 'no_draft_right';
      END IF;
    ELSIF v_class = 'unreadable' THEN
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;

    -- Spec (plan D4 checks): a field read with low confidence (or dropped) -> a person checks, no draft.
    IF v_reason IS NULL AND cardinality(v_low) > 0 AND v_class IN ('supplier_invoice', 'delivery_slip') THEN
      v_reason := 'low_confidence';
    END IF;
    v_status := CASE WHEN v_reason IS NOT NULL THEN 'needs_check'
                     WHEN v_class IN ('supplier_invoice', 'delivery_slip') THEN 'drafted'
                     ELSE 'proposed' END;
    UPDATE public.inbox_items
       SET class = v_class, extracted = x, ai_proposal_id = v_ai, next_attempt_at = NULL,
           status = CASE WHEN v_status = 'drafted' THEN 'proposed' ELSE v_status END,
           check_reason = CASE WHEN v_status = 'needs_check' THEN v_reason
                               WHEN cardinality(v_low) > 0 THEN 'low_confidence' END,
           partner_type = CASE WHEN v_supplier IS NOT NULL THEN 'supplier' END,
           partner_id = v_supplier, match_basis = v_basis
     WHERE id = r.id
     RETURNING * INTO r;
    IF v_status = 'drafted' THEN
      -- Review F6: a draft maker that refuses never sends the item back to the reader (cost).
      BEGIN
        PERFORM app._inbox_make_draft(r, v_supplier);
      EXCEPTION WHEN raise_exception THEN
        UPDATE public.inbox_items SET status = 'needs_check', check_reason = 'draft_failed' WHERE id = r.id;
        v_status := 'needs_check';
      END;
    END IF;
    RETURN v_status;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no app_user grant).
  FOREACH f IN ARRAY ARRAY[
    'app.tg_inbox_item_frozen()',
    'app.tg_inbox_item_files_frozen()',
    'app._inbox_lock(uuid)',
    'app._inbox_draft_event(uuid)',
    'app._inbox_bill_header(uuid,jsonb)',
    'app._inbox_bill_lines(jsonb)',
    'app._inbox_make_draft(public.inbox_items,uuid)',
    'app._inbox_json(public.inbox_items)',
    'app._norm_partner_name(text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app._inbox_access(uuid,uuid,text)',
    'app._inbox_file_visible(uuid)',
    'app.inbox_upload_key(uuid,text)',
    'app.register_inbox_file(uuid,text,integer,text,uuid)',
    'app.inbox_open_file(uuid)',
    'app.inbox_upload_once(uuid,uuid[],text)',
    'app.inbox_reclassify(uuid,text)',
    'app.inbox_create_draft(uuid,uuid)',
    'app.inbox_retry(uuid)',
    'app.inbox_reject(uuid)',
    'app.inbox_list(text,text,boolean,integer,integer)',
    'app.inbox_counts()',
    'app.inbox_get(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'intake.next_jobs(integer)',
    'intake._as_sender(public.inbox_items)',
    'intake.job_pages(uuid)',
    'intake.job_failed(uuid,text)',
    'intake.apply_reading(uuid,jsonb,text,integer,integer,bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'intake.next_jobs(integer)',
    'intake.job_pages(uuid)',
    'intake.job_failed(uuid,text)',
    'intake.apply_reading(uuid,jsonb,text,integer,integer,bigint)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
