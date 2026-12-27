-- 1631: Messages step 3 (Boss 2026-12-27): chat on the work. The notes under a record (0045) now tell people.
--
--   * A note tells the people it names (@) and the people who follow the record. Writing a note, or being named in one,
--     makes one a follower: the answers come back to them.
--   * Naming somebody never opens anything to them: a person who may not open the record cannot be named and is told
--     nothing (app._chatter_visible_to runs the record's own rule as that person). Checked again at each read: somebody
--     who loses the right no longer sees the line.
--   * Same wall as Messages (1628): the company switch on, office staff only (team_chat.use), never Mosaid IA nor a
--     connector. Switch off: notes work exactly as before and tell nobody.
--   * Notes keep their own rules (0045): who may open the record reads them. Nothing here is a private chat, so there is no
--     monitoring and no log.
--   * marche_folder (1630): contracts.view, the folder's own visibility, the construction pack on.
--
-- Errors: those of app.chatter_require; invalid_event (more than 20 people named).

SET LOCAL lock_timeout = '5s';
SET LOCAL check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------
-- 1. A Marché folder is a record like the others
-- ---------------------------------------------------------------------------------------------

-- 1449 body with marche_folder.
CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
  BEGIN
    -- 1449: a calculation (calc.use, never on an AI channel: _calc_require holds the Calculateur wall). Every plan.
    IF p_type = 'calc_estimate'::app.chatter_record_type THEN
      IF c IS NULL THEN
        RAISE EXCEPTION 'not_member';
      END IF;
      IF p_id IS NULL OR p_write IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM app._calc_require('calc.use');
      IF NOT EXISTS (SELECT 1 FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_write THEN
        PERFORM app.require_permission('chatter.post');
      END IF;
      RETURN;
    END IF;
    -- 1631: a Marché folder: the rule of app.marche_folder_get (its project's visibility included), the pack on.
    IF p_type = 'marche_folder'::app.chatter_record_type THEN
      IF c IS NULL THEN
        RAISE EXCEPTION 'not_member';
      END IF;
      IF p_id IS NULL OR p_write IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT app.has_permission('contracts.view') THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      IF NOT app.construction_pack_on() OR NOT EXISTS (SELECT 1 FROM app._marche_folder_rows(p_id, true)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_write THEN
        PERFORM app.require_permission('chatter.post');
        PERFORM app._require_plan_record_write(p_type);
      END IF;
      RETURN;
    END IF;
    IF p_type IS DISTINCT FROM 'opportunity'::app.chatter_record_type THEN
      PERFORM app._chatter_require_before_crm(p_type, p_id, p_write);
      IF p_write THEN
        PERFORM app._require_plan_record_write(p_type);
      END IF;
      RETURN;
    END IF;
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app.has_permission('crm.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- A card the caller may not see answers as an unknown one (no hint that it exists).
    IF NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
      PERFORM app._require_plan_record_write(p_type);
    END IF;
  END
  $$;

CREATE OR REPLACE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_type = 'opportunity' THEN 'opportunities'
                WHEN p_type = 'calc_estimate' THEN 'calc_estimates'
                WHEN p_type = 'marche_folder' THEN 'marche_folders'
                ELSE app._chatter_table_before_crm(p_type) END
  $$;

-- 0455 body with marche_folder.
CREATE OR REPLACE FUNCTION app._require_plan_record_write(p_type app.chatter_record_type) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_tier text;
  BEGIN
    -- Same tier classes as MARCHES_RECORD_TYPES / PRO_RECORD_TYPES in contract/src/ops/plan.ts.
    IF p_type IN ('tender', 'guarantee', 'public_contract', 'decompte', 'marche_folder', 'opportunity', 'project', 'project_task', 'production_run', 'product') THEN
      v_tier := app.company_plan_tier();
      IF v_tier = 'atelier' OR (v_tier = 'pro' AND p_type IN ('tender', 'guarantee', 'public_contract', 'decompte', 'marche_folder')) THEN
        RAISE EXCEPTION 'plan_module_locked';
      END IF;
    END IF;
  END
  $$;

-- The name of a record for the caller, null when they may not open it. Taken out of my_activities (1597 body), which reads it here.
CREATE FUNCTION app._chatter_label(p_type app.chatter_record_type, p_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_partners boolean := app.has_permission('partners.view');
    v_contracts boolean := app.has_permission('contracts.view');
  BEGIN
    IF NOT app._chatter_visible(p_type, p_id) THEN
      RETURN NULL;
    END IF;
    RETURN CASE p_type
        WHEN 'quote' THEN (SELECT coalesce(app._doc_display_number('quote', x.year, x.number), CASE WHEN v_partners THEN k.name END)
                             FROM public.quotes x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                            WHERE x.company_id = c AND x.id = p_id)
        WHEN 'sales_order' THEN (SELECT app._doc_display_number('sales_order', x.year, x.number)
                                   FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'delivery_note' THEN (SELECT coalesce(app._doc_display_number('delivery_note', x.year, x.number), CASE WHEN v_partners THEN k.name END)
                                     FROM public.delivery_notes x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                                    WHERE x.company_id = c AND x.id = p_id)
        WHEN 'invoice' THEN (SELECT coalesce(x.display_number, x.opening_ref, CASE WHEN v_partners THEN k.name END)
                               FROM public.invoices x JOIN public.customers k ON k.company_id = x.company_id AND k.id = x.customer_id
                              WHERE x.company_id = c AND x.id = p_id)
        WHEN 'purchase_order' THEN (SELECT coalesce(app._doc_display_number('purchase_order', x.year, x.number), CASE WHEN v_partners THEN s.name END)
                                      FROM public.purchase_orders x JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                     WHERE x.company_id = c AND x.id = p_id)
        WHEN 'receipt' THEN (SELECT coalesce(app._doc_display_number('receipt', x.year, x.number), CASE WHEN v_partners THEN s.name END)
                               FROM public.receipts x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                              WHERE x.company_id = c AND x.id = p_id AND app.can_see_stock_location(x.location_id))
        WHEN 'supplier_invoice' THEN (SELECT coalesce(x.opening_ref, x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0'),
                                                      CASE WHEN v_partners THEN s.name END, x.supplier_ref)
                                        FROM public.supplier_invoices x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                                       WHERE x.company_id = c AND x.id = p_id)
        WHEN 'payment' THEN (SELECT x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0')
                               FROM public.payments x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'expense' THEN (SELECT coalesce(CASE WHEN v_partners THEN s.name END, g.name,
                                             x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0'))
                               FROM public.expenses x LEFT JOIN public.suppliers s ON s.company_id = x.company_id AND s.id = x.supplier_id
                               LEFT JOIN public.expense_categories g ON g.company_id = x.company_id AND g.id = x.category_id
                              WHERE x.company_id = c AND x.id = p_id)
        WHEN 'production_run' THEN (SELECT x.year::text || '/' || lpad(x.number::text, greatest(4, length(x.number::text)), '0')
                                      FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'product' THEN (SELECT x.name FROM public.products x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'item' THEN (SELECT x.name FROM public.items x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'employee' THEN (SELECT x.display_name FROM public.employees x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'project' THEN (SELECT x.name FROM public.projects x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'project_task' THEN (SELECT x.title FROM public.project_tasks x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'opportunity' THEN (SELECT x.name FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'tender' THEN (SELECT x.reference FROM public.tenders x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'guarantee' THEN (SELECT coalesce(t2.reference, CASE WHEN v_contracts THEN k.number END, x.reference)
                                 FROM public.guarantees x LEFT JOIN public.tenders t2 ON t2.company_id = x.company_id AND t2.id = x.tender_id
                                 LEFT JOIN public.contracts k ON k.company_id = x.company_id AND k.id = x.contract_id
                                WHERE x.company_id = c AND x.id = p_id)
        WHEN 'public_contract' THEN (SELECT x.number FROM public.contracts x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'calc_estimate' THEN (SELECT x.title FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id)
        WHEN 'marche_folder' THEN (SELECT concat_ws(' - ', f.code, f.title) FROM app._marche_folder_rows(p_id, true) f)
      END;
  END
  $$;

CREATE OR REPLACE FUNCTION app.my_activities()
  RETURNS TABLE (id uuid, record_type text, record_id uuid, record_label text, activity_type_id uuid, type_key text, type_name text,
                 type_icon text, summary text, due_date date, due_state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    RETURN QUERY
      SELECT a.id, a.record_type::text, a.record_id, app._chatter_label(a.record_type, a.record_id),
             a.activity_type_id, t.key, t.name, t.icon, a.summary, a.due_date, app._due_state(a.due_date)
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
       WHERE a.company_id = c AND a.assigned_user_id = app.current_user_id() AND a.state = 'planned';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Who is told
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.record_note_tells (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  note_id     uuid NOT NULL REFERENCES public.record_notes (id),
  user_id     uuid NOT NULL,
  record_type app.chatter_record_type NOT NULL,
  record_id   uuid NOT NULL,
  named       boolean NOT NULL,   -- @; false: a follower
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz,
  alerted_at  timestamptz,
  PRIMARY KEY (note_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX record_note_tells_person_idx ON public.record_note_tells (company_id, user_id, created_at DESC);
CREATE INDEX record_note_tells_unread_idx ON public.record_note_tells (company_id, user_id, record_type, record_id) WHERE read_at IS NULL;

ALTER TABLE public.record_note_tells OWNER TO app_owner;
ALTER TABLE public.record_note_tells ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_note_tells FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.record_note_tells FROM PUBLIC, app_user;
CREATE POLICY record_note_tells_company ON public.record_note_tells FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));

-- The record types of the construction pack: CONSTRUCTION_PACK_RECORD_TYPES in contract/src/ops/pack.ts (api/test/construction-pack.test.ts).
CREATE FUNCTION app.construction_pack_record_types() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT ARRAY['tender', 'guarantee', 'public_contract', 'decompte', 'marche_folder'] $$;

-- May the caller open this record now? Its own rule, and its app not switched off.
CREATE FUNCTION app._work_open(p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (app.construction_pack_on() OR p_type::text <> ALL (app.construction_pack_record_types())) AND app._chatter_visible(p_type, p_id)
  $$;

-- The same question for a colleague. The session is theirs for the time of the question: the block always ends by an error,
-- and PostgreSQL then puts the caller's session back whatever happened inside. No device: a connector's limits are its own.
CREATE FUNCTION app._chatter_visible_to(p_user uuid, p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_open boolean := false;
  BEGIN
    BEGIN
      PERFORM set_config('app.user_id', p_user::text, true), set_config('app.device_id', '', true);
      v_open := app._work_open(p_type, p_id);
      RAISE EXCEPTION 'session_back';
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'session_back' THEN
        RAISE;
      END IF;
    END;
    RETURN v_open;
  END
  $$;

-- The colleagues one can name on this record: office staff who may open it.
CREATE FUNCTION app.team_chat_work_people(p_type app.chatter_record_type, p_id uuid)
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._team_chat_require('team_chat.use');
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path
        FROM app._team_chat_users() AS x(id) JOIN public.users u ON u.id = x.id
       WHERE u.id <> app.current_user_id() AND app._chatter_visible_to(u.id, p_type, p_id)
       ORDER BY lower(u.display_name), u.id;
  END
  $$;

-- 0046 body, then the people told. Named people who may not open the record are left out without a word: the list offered
-- (team_chat_work_people) does not hold them.
CREATE FUNCTION app.post_note(p_type app.chatter_record_type, p_id uuid, p_body text, p_client_event_id uuid, p_named uuid[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    me uuid := app.current_user_id();
    v_body text := btrim(coalesce(p_body, ''));
    v_id uuid;
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, true);
    IF v_body = '' OR length(v_body) > 4000 OR p_client_event_id IS NULL OR coalesce(cardinality(p_named), 0) > 20 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
      VALUES (c, p_type, p_id, 'note', me, v_body, p_client_event_id)
      ON CONFLICT (company_id, client_event_id) DO NOTHING
      RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RETURN (SELECT n.id FROM public.record_notes n WHERE n.company_id = c AND n.client_event_id = p_client_event_id);
    END IF;
    IF NOT app.team_chat_on() THEN
      RETURN v_id;
    END IF;
    INSERT INTO public.record_note_tells (company_id, note_id, user_id, record_type, record_id, named)
      SELECT c, v_id, x.id, p_type, p_id, x.id = ANY (coalesce(p_named, '{}'))
        FROM app._team_chat_users() AS x(id)
       WHERE x.id <> me
         AND (x.id = ANY (coalesce(p_named, '{}'))
              OR EXISTS (SELECT 1 FROM public.record_followers f WHERE f.company_id = c AND f.record_type = p_type AND f.record_id = p_id AND f.user_id = x.id))
         AND app._chatter_visible_to(x.id, p_type, p_id);
    INSERT INTO public.record_followers (company_id, record_type, record_id, user_id, added_by)
      SELECT c, p_type, p_id, t.id, me
        FROM (SELECT me AS id UNION SELECT n.user_id FROM public.record_note_tells n WHERE n.note_id = v_id AND n.named) t
      ON CONFLICT DO NOTHING;
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app.post_note(p_type app.chatter_record_type, p_id uuid, p_body text, p_client_event_id uuid) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app.post_note(p_type, p_id, p_body, p_client_event_id, '{}'::uuid[]) $$;

-- ---------------------------------------------------------------------------------------------
-- 3. What one is told
-- ---------------------------------------------------------------------------------------------

-- With app.team_chat_state: the unread notes, and a mark that changes when the list does.
CREATE FUNCTION app.team_chat_work_state() RETURNS TABLE (work_unread bigint, work_mark text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    me uuid := app.current_user_id();
  BEGIN
    IF NOT app.team_chat_on() OR NOT app.has_permission('team_chat.use') THEN
      RETURN QUERY SELECT 0::bigint, ''::text;
      RETURN;
    END IF;
    SELECT coalesce(sum(g.n), 0) INTO work_unread
      FROM (SELECT t.record_type, t.record_id, count(*) AS n
              FROM public.record_note_tells t JOIN public.record_notes x ON x.id = t.note_id
             WHERE t.company_id = c AND t.user_id = me AND t.read_at IS NULL AND x.deleted_at IS NULL
             GROUP BY 1, 2 LIMIT 100) g
     WHERE app._work_open(g.record_type, g.record_id);
    work_mark := work_unread || '.' || coalesce((SELECT extract(epoch FROM max(t.created_at))::text FROM public.record_note_tells t
                                                  WHERE t.company_id = c AND t.user_id = me), '0');
    RETURN NEXT;
  END
  $$;

-- The records with a note for the caller, the last one first: at most 50, out of their 500 last notes.
CREATE FUNCTION app.team_chat_work()
  RETURNS TABLE (record_type text, record_id uuid, label text, last_at timestamptz, author_name text, body text, unread bigint, named boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
  BEGIN
    RETURN QUERY
      WITH mine AS (
        SELECT t.record_type, t.record_id, t.named, t.read_at, x.id, x.created_at, x.author_user_id, x.body
          FROM public.record_note_tells t JOIN public.record_notes x ON x.id = t.note_id
         WHERE t.company_id = c AND t.user_id = app.current_user_id() AND x.deleted_at IS NULL
         ORDER BY t.created_at DESC LIMIT 500),
      recs AS (
        SELECT m.record_type, m.record_id, (array_agg(m.id ORDER BY m.created_at DESC, m.id))[1] AS last_id, max(m.created_at) AS last_at,
               count(*) FILTER (WHERE m.read_at IS NULL) AS unread, bool_or(m.named AND m.read_at IS NULL) AS named
          FROM mine m GROUP BY 1, 2)
      SELECT r.record_type::text, r.record_id, app._chatter_label(r.record_type, r.record_id), r.last_at, a.display_name, left(m.body, 200), r.unread, r.named
        FROM recs r JOIN mine m ON m.id = r.last_id JOIN public.users a ON a.id = m.author_user_id
       WHERE app._work_open(r.record_type, r.record_id)
       ORDER BY r.last_at DESC, r.record_id
       LIMIT 50;
  END
  $$;

-- The caller has the record's notes before their eyes.
CREATE FUNCTION app.team_chat_work_read(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
  BEGIN
    UPDATE public.record_note_tells t SET read_at = now()
     WHERE t.company_id = c AND t.user_id = app.current_user_id() AND t.record_type = p_type AND t.record_id = p_id AND t.read_at IS NULL;
  END
  $$;

-- The phones to alert for a note the caller just wrote (1629: app.team_chat_alerts). One alert a minute at most for a record.
CREATE FUNCTION app.team_chat_work_alerts(p_note uuid)
  RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, lang text, record_id uuid, named boolean, author_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    n public.record_notes;
  BEGIN
    PERFORM app.require_permission('chatter.post');
    SELECT * INTO n FROM public.record_notes x WHERE x.company_id = c AND x.id = p_note AND x.author_user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF n.deleted_at IS NOT NULL OR NOT app.team_chat_on() THEN
      RETURN;
    END IF;
    RETURN QUERY
      WITH told AS (
        UPDATE public.record_note_tells t SET alerted_at = clock_timestamp()
         WHERE t.note_id = n.id AND t.read_at IS NULL AND t.alerted_at IS NULL
           AND t.user_id IN (SELECT app._team_chat_users())
           AND EXISTS (SELECT 1 FROM public.team_chat_push p WHERE p.company_id = c AND p.user_id = t.user_id)
           AND NOT EXISTS (SELECT 1 FROM public.record_note_tells o
                            WHERE o.company_id = c AND o.user_id = t.user_id AND o.record_type = t.record_type AND o.record_id = t.record_id
                              AND o.read_at IS NULL AND o.alerted_at > clock_timestamp() - interval '1 minute')
        RETURNING t.user_id, t.named)
      SELECT p.id, p.endpoint, p.p256dh, p.auth, p.lang, n.record_id, told.named, a.display_name
        FROM told
        JOIN public.team_chat_push p ON p.company_id = c AND p.user_id = told.user_id
        LEFT JOIN public.enrolled_devices d ON d.company_id = c AND d.id = p.device_id
        JOIN public.users a ON a.id = n.author_user_id
       WHERE d.revoked_at IS NULL;
  END
  $$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_chatter_label(app.chatter_record_type,uuid)', '_work_open(app.chatter_record_type,uuid)',
    '_chatter_visible_to(uuid,app.chatter_record_type,uuid)', 'construction_pack_record_types()',
    'post_note(app.chatter_record_type,uuid,text,uuid,uuid[])', 'team_chat_work_people(app.chatter_record_type,uuid)', 'team_chat_work_state()',
    'team_chat_work()', 'team_chat_work_read(app.chatter_record_type,uuid)', 'team_chat_work_alerts(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
    IF f NOT LIKE '\_%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION app.%s TO app_user', f);
    END IF;
  END LOOP;
END $grants$;
