-- 1220: W5-5a — Open the Boîte de réception to outside senders (upload link, email, share target).
-- REVIEW STOP: SECURITY - second review (external senders, nullable created_by / sender_user_id, RLS).
--
-- 1. files.created_by becomes nullable ONLY for kind = 'inbox' (CHECK constraint).
-- 2. inbox_items.channel widens to ('upload', 'whatsapp', 'upload_link', 'email', 'share_target').
--    sender_user_id becomes nullable ONLY for external channels ('upload_link', 'email') with a strict
--    CHECK requiring external = true, external_sender jsonb, and upload_link_id (or email_event_id).
--    New columns: external, external_sender, upload_link_id, email_event_id, accepted_by, accepted_at.
--    accepted_by references app.company_record_actors so company cloning keeps actor attribution clean.
-- 3. Restated from APPLIED LAST (db/migrations/0116_inbox_bin.sql, 0115_inbox.sql):
--    - app.tg_inbox_item_frozen (0116)
--    - app._inbox_audit_mask (0116; also masks external_sender PII)
--    - app._inbox_access (0115; converted to plpgsql, NULL-safe sender)
--    - app._inbox_file_visible (0116; converted to plpgsql)
--    - app._inbox_may_bin (0116; converted to plpgsql, NULL-safe sender)
--    - app._inbox_json (0116; adds external, externalSender, acceptedAtLocal, acceptedByName)
--    - app.inbox_open_file (0115; NULL-safe created_by)
--    - app.inbox_create_draft (0115; refuses unaccepted external item)
--    - app.inbox_retry (0115; refuses unaccepted external item)
--    - app.inbox_list (0116 + 6-arg overload with p_external filter)
--    - app.inbox_counts (0116; adds 'external' bucket for open unaccepted external items)
--    - intake._as_sender (0115; uses accepted_by for accepted external items)
--    - policies inbox_items_select and files_select (0116)
-- 4. New op function: app.inbox_accept_external(p_id uuid, p_accept boolean) (inbox.process).

-- ---------------------------------------------------------------------------------------------
-- 1. Schema changes: public.files and public.inbox_items
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files ALTER COLUMN created_by DROP NOT NULL;
ALTER TABLE public.files ADD CONSTRAINT files_created_by_external_check
  CHECK (created_by IS NOT NULL OR kind = 'inbox');

ALTER TABLE public.inbox_items DROP CONSTRAINT inbox_items_channel_check;
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_channel_check
  CHECK (channel IN ('upload', 'whatsapp', 'upload_link', 'email', 'share_target'));

ALTER TABLE public.inbox_items ALTER COLUMN sender_user_id DROP NOT NULL;

ALTER TABLE public.inbox_items ADD COLUMN external boolean NOT NULL DEFAULT false;
ALTER TABLE public.inbox_items ADD COLUMN external_sender jsonb
  CONSTRAINT inbox_items_external_sender_obj_check CHECK (external_sender IS NULL OR jsonb_typeof(external_sender) = 'object');
ALTER TABLE public.inbox_items ADD COLUMN upload_link_id uuid;
ALTER TABLE public.inbox_items ADD COLUMN email_event_id uuid;
ALTER TABLE public.inbox_items ADD COLUMN accepted_by uuid;
ALTER TABLE public.inbox_items ADD COLUMN accepted_at timestamptz;

ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_accepted_by_fk
  FOREIGN KEY (company_id, accepted_by) REFERENCES app.company_record_actors (company_id, user_id);

ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_external_sender_check
  CHECK (
    (channel IN ('upload', 'whatsapp', 'share_target')
     AND sender_user_id IS NOT NULL
     AND NOT external
     AND external_sender IS NULL
     AND upload_link_id IS NULL
     AND email_event_id IS NULL)
    OR
    (channel IN ('upload_link', 'email')
     AND sender_user_id IS NULL
     AND external
     AND external_sender IS NOT NULL
     AND ((channel = 'upload_link' AND upload_link_id IS NOT NULL AND email_event_id IS NULL)
       OR (channel = 'email' AND email_event_id IS NOT NULL AND upload_link_id IS NULL)))
  );

ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_accepted_pair
  CHECK ((accepted_by IS NULL) = (accepted_at IS NULL));
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_accepted_external
  CHECK (accepted_at IS NULL OR external);

CREATE INDEX inbox_items_external_pending_idx
  ON public.inbox_items (company_id, received_at DESC)
  WHERE external AND accepted_at IS NULL AND binned_at IS NULL;

-- ---------------------------------------------------------------------------------------------
-- 2. Triggers and audit masking (restated from 0116_inbox_bin.sql)
-- ---------------------------------------------------------------------------------------------

-- Restated from db/migrations/0116_inbox_bin.sql (lines 57-84).
-- NULL-safe on sender_user_id; freezes external provenance and acceptance once set.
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
    IF NEW.company_id <> OLD.company_id
       OR NEW.sender_user_id IS DISTINCT FROM OLD.sender_user_id
       OR NEW.client_event_id <> OLD.client_event_id
       OR NEW.channel <> OLD.channel
       OR NEW.external <> OLD.external
       OR NEW.external_sender IS DISTINCT FROM OLD.external_sender
       OR NEW.upload_link_id IS DISTINCT FROM OLD.upload_link_id
       OR NEW.email_event_id IS DISTINCT FROM OLD.email_event_id
       OR NEW.received_at <> OLD.received_at
       OR NEW.note IS DISTINCT FROM OLD.note
       OR (OLD.accepted_at IS NOT NULL AND (NEW.accepted_at IS DISTINCT FROM OLD.accepted_at OR NEW.accepted_by IS DISTINCT FROM OLD.accepted_by))
       OR (OLD.linked_id IS NOT NULL AND (NEW.linked_id IS DISTINCT FROM OLD.linked_id OR NEW.linked_type IS DISTINCT FROM OLD.linked_type)) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 135-144).
-- Also masks external_sender (external contact name/phone: personal data under Loi 09-08).
CREATE OR REPLACE FUNCTION app._inbox_audit_mask(p jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL ELSE
      p || jsonb_build_object(
        'note', CASE WHEN p -> 'note' IS NULL OR jsonb_typeof(p -> 'note') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'extracted', CASE WHEN p -> 'extracted' IS NULL OR jsonb_typeof(p -> 'extracted') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END,
        'external_sender', CASE WHEN p -> 'external_sender' IS NULL OR jsonb_typeof(p -> 'external_sender') = 'null' THEN 'null'::jsonb ELSE '"[masqué]"'::jsonb END)
    END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Visibility helpers and RLS policies (restated from 0115_inbox.sql & 0116_inbox_bin.sql)
-- ---------------------------------------------------------------------------------------------

-- Restated from db/migrations/0115_inbox.sql (lines 184-200) in plpgsql (permission checks in plpgsql).
CREATE OR REPLACE FUNCTION app._inbox_access(p_company uuid, p_sender uuid, p_class text) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_company IS DISTINCT FROM app.current_company_id() OR app.current_user_id() IS NULL THEN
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

-- Restated from db/migrations/0116_inbox_bin.sql (lines 377-390) in plpgsql.
CREATE OR REPLACE FUNCTION app._inbox_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM public.inbox_item_files f
                 JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
                WHERE f.company_id = app.current_company_id() AND f.file_id = p_file AND i.binned_at IS NULL
                  AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none') THEN
      RETURN true;
    END IF;
    IF app.has_permission('purchases.view') AND EXISTS (
         SELECT 1 FROM public.inbox_item_files f
           JOIN public.inbox_items i ON i.company_id = f.company_id AND i.id = f.item_id
          WHERE f.company_id = app.current_company_id() AND f.file_id = p_file
            AND i.linked_type IN ('supplier_invoice', 'receipt') AND i.linked_id IS NOT NULL AND i.binned_at IS NULL) THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 98-129).
DROP POLICY inbox_items_select ON public.inbox_items;
CREATE POLICY inbox_items_select ON public.inbox_items FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND binned_at IS NULL
         AND app._inbox_access(company_id, sender_user_id, class) <> 'none');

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
                              OR (created_by IS NOT NULL AND created_by = app.current_user_id() AND app._inbox_file_loose(id))))
    )
  );

-- Restated from db/migrations/0115_inbox.sql (lines 332-350), NULL-safe created_by.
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
                         OR (f.created_by IS NOT NULL AND f.created_by = app.current_user_id()
                             AND app._inbox_file_loose(p_file))) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY SELECT k.id, k.wrapped_key FROM public.company_file_keys k WHERE k.company_id = c AND k.id = f.key_id;
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 192-201) in plpgsql, NULL-safe sender_user_id.
CREATE OR REPLACE FUNCTION app._inbox_may_bin(r public.inbox_items) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    IF app.has_permission('inbox.process')
       AND app._inbox_access(r.company_id, r.sender_user_id, r.class) = 'full'
       AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read', 'rejected') THEN
      RETURN true;
    END IF;
    IF r.sender_user_id IS NOT NULL
       AND r.sender_user_id = app.current_user_id()
       AND app.has_permission('inbox.submit')
       AND r.status IN ('received', 'proposed', 'needs_check', 'failed', 'not_read') THEN
      RETURN true;
    END IF;
    RETURN false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. External acceptance and updated reads / writes
-- ---------------------------------------------------------------------------------------------

-- inbox.process. Accepts or refuses an external inbox item (idempotent per decision).
CREATE FUNCTION app.inbox_accept_external(p_id uuid, p_accept boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    IF p_id IS NULL OR p_accept IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    r := app._inbox_lock(p_id);
    IF NOT r.external THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_accept THEN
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

-- Restated from db/migrations/0115_inbox.sql (lines 537-568): refuses unaccepted external item.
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

-- Restated from db/migrations/0115_inbox.sql (lines 572-592): refuses unaccepted external item.
CREATE OR REPLACE FUNCTION app.inbox_retry(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('inbox.process');
    r := app._inbox_lock(p_id);
    IF r.external AND r.accepted_at IS NULL THEN
      RAISE EXCEPTION 'not_ready';
    END IF;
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

-- Restated from db/migrations/0116_inbox_bin.sql (lines 579-611): adds external fields & NULL-safe mine.
CREATE OR REPLACE FUNCTION app._inbox_json(r public.inbox_items) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH a AS (SELECT app._inbox_access(r.company_id, r.sender_user_id, r.class) AS lvl)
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

-- 6-arg overload adding p_external filter (true = external tab; false = internal + accepted external; NULL = all).
CREATE FUNCTION app.inbox_list(p_status text, p_class text, p_mine boolean, p_limit integer, p_offset integer, p_external boolean)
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
         AND (p_external IS NULL
              OR (p_external AND i.external)
              OR (NOT p_external AND (NOT i.external OR i.accepted_at IS NOT NULL)))
       ORDER BY i.received_at DESC, i.id
       LIMIT greatest(1, least(coalesce(p_limit, 80), 200)) OFFSET greatest(0, coalesce(p_offset, 0));
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 475-495), delegating to the 6-arg form.
CREATE OR REPLACE FUNCTION app.inbox_list(p_status text, p_class text, p_mine boolean, p_limit integer, p_offset integer)
  RETURNS SETOF jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN QUERY SELECT app.inbox_list(p_status, p_class, p_mine, p_limit, p_offset, NULL);
  END
  $$;

-- Restated from db/migrations/0116_inbox_bin.sql (lines 499-516): adds 'external' bucket (open unaccepted external items).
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
        SELECT i.class, i.status, i.external, i.accepted_at FROM public.inbox_items i
         WHERE i.company_id = app.current_company_id() AND i.binned_at IS NULL AND i.status NOT IN ('rejected', 'done')
           AND app._inbox_access(i.company_id, i.sender_user_id, i.class) <> 'none')
      SELECT coalesce(v.class, 'unread'), count(*)::integer FROM v WHERE (NOT v.external OR v.accepted_at IS NOT NULL) GROUP BY 1
      UNION ALL
      SELECT 'needs_check', count(*)::integer FROM v WHERE v.status = 'needs_check' AND (NOT v.external OR v.accepted_at IS NOT NULL)
      UNION ALL
      SELECT 'external', count(*)::integer FROM v WHERE v.external AND v.accepted_at IS NULL;
  END
  $$;

-- Restated from db/migrations/0115_inbox.sql (lines 765-777): accepted external items run as accepted_by.
CREATE OR REPLACE FUNCTION intake._as_sender(r public.inbox_items) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    v_actor uuid;
  BEGIN
    IF r.external THEN
      IF r.accepted_by IS NULL OR r.accepted_at IS NULL THEN
        RETURN false;
      END IF;
      v_actor := r.accepted_by;
    ELSE
      v_actor := r.sender_user_id;
    END IF;
    IF v_actor IS NULL THEN
      RETURN false;
    END IF;
    PERFORM set_config('app.company_id', r.company_id::text, true),
            set_config('app.user_id', v_actor::text, true),
            set_config('app.device_id', '', true);
    RETURN EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = r.company_id AND m.user_id = v_actor AND m.active AND u.active)
           AND (app.has_permission('inbox.submit') OR (r.external AND app.has_permission('inbox.process')));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.tg_inbox_item_frozen()',
    'app._inbox_audit_mask(jsonb)',
    'app._inbox_may_bin(public.inbox_items)',
    'app._inbox_json(public.inbox_items)',
    'intake._as_sender(public.inbox_items)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app._inbox_access(uuid,uuid,text)',
    'app._inbox_file_visible(uuid)',
    'app.inbox_open_file(uuid)',
    'app.inbox_accept_external(uuid,boolean)',
    'app.inbox_create_draft(uuid,uuid)',
    'app.inbox_retry(uuid)',
    'app.inbox_list(text,text,boolean,integer,integer)',
    'app.inbox_list(text,text,boolean,integer,integer,boolean)',
    'app.inbox_counts()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
