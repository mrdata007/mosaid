-- 0046: review fixes on 0045 chatter (Sonnet + Fable, W12a).
-- F1  record_thread also returns at_text (the exact timestamptz as text): the API hands it back
--     unchanged as the keyset cursor, so rows inside one millisecond are never skipped.
-- F2  project chatter needs projects.manage (design), not just membership.
-- S1  my_activities: record_label only when the caller passes the record's See check (else NULL).
-- S2  record_activity_state: no longer executable by app_user (list ops will get it through a
--     function that checks the See code first).
-- S3  activity_types.icon: ^[a-z_-]{1,60}$ (CHECK + function).
-- S4  post_note / plan_activity: INSERT ... ON CONFLICT (client_event_id) DO NOTHING, then read
--     (two equal sends in parallel give one row and the same id); save_activity_type: a parallel
--     duplicate key -> code_taken instead of a raw unique violation.
-- The old audit_log (company_id, table_name, row_id) index is a prefix of 0045's new one: dropped.

-- F2
CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_found boolean;
    v_code text;
    v_dir text;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_type IS NULL OR p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    CASE p_type
      WHEN 'quote' THEN v_found := EXISTS (SELECT 1 FROM public.quotes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'sales_order' THEN v_found := EXISTS (SELECT 1 FROM public.sales_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'delivery_note' THEN v_found := EXISTS (SELECT 1 FROM public.delivery_notes x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'invoice' THEN v_found := EXISTS (SELECT 1 FROM public.invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'sales.view';
      WHEN 'customer' THEN v_found := EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'supplier' THEN v_found := EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = c AND x.id = p_id); v_code := 'partners.view';
      WHEN 'purchase_order' THEN v_found := EXISTS (SELECT 1 FROM public.purchase_orders x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'receipt' THEN v_found := EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'supplier_invoice' THEN v_found := EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = c AND x.id = p_id); v_code := 'purchases.view';
      WHEN 'payment' THEN
        SELECT x.direction::text INTO v_dir FROM public.payments x WHERE x.company_id = c AND x.id = p_id;
        v_found := v_dir IS NOT NULL;
        v_code := CASE WHEN v_dir = 'in' THEN 'payments.view' ELSE 'supplier_payments.view' END;
      WHEN 'expense' THEN v_found := EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = c AND x.id = p_id); v_code := 'expenses.view';
      WHEN 'product' THEN v_found := EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'item' THEN v_found := EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'production_run' THEN v_found := EXISTS (SELECT 1 FROM public.production_runs x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
      WHEN 'project' THEN v_found := EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_id); v_code := 'projects.manage';
      WHEN 'employee' THEN v_found := EXISTS (SELECT 1 FROM public.employees x WHERE x.company_id = c AND x.id = p_id); v_code := 'employees.view';
    END CASE;
    IF NOT v_found THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_code IS NOT NULL AND NOT app.has_permission(v_code) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
    END IF;
  END
  $$;


-- S1: true when the caller passes the record's See check (same wall, no exception escapes).
CREATE FUNCTION app._chatter_visible(p_type app.chatter_record_type, p_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN true;
  EXCEPTION WHEN raise_exception THEN
    RETURN false;
  END
  $$;
ALTER FUNCTION app._chatter_visible(app.chatter_record_type, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._chatter_visible(app.chatter_record_type, uuid) FROM PUBLIC;


-- S1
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
      SELECT a.id, a.record_type::text, a.record_id,
             CASE WHEN app._chatter_visible(a.record_type, a.record_id) THEN CASE a.record_type
               WHEN 'quote' THEN (SELECT x.number::text FROM public.quotes x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'sales_order' THEN (SELECT x.number::text FROM public.sales_orders x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'delivery_note' THEN (SELECT x.number::text FROM public.delivery_notes x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'invoice' THEN (SELECT x.display_number FROM public.invoices x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'product' THEN (SELECT x.name FROM public.products x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'item' THEN (SELECT x.name FROM public.items x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'employee' THEN (SELECT x.display_name FROM public.employees x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'project' THEN (SELECT x.name FROM public.projects x WHERE x.company_id = c AND x.id = a.record_id)
             END END,
             a.activity_type_id, t.key, t.name, t.icon, a.summary, a.due_date, app._due_state(a.due_date)
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
       WHERE a.company_id = c AND a.assigned_user_id = app.current_user_id() AND a.state = 'planned';
  END
  $$;


-- S2
REVOKE EXECUTE ON FUNCTION app.record_activity_state(app.chatter_record_type, uuid) FROM app_user;


-- F1: one more output column -> drop and create (grants restated below).
DROP FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text);
CREATE FUNCTION app.record_thread(p_type app.chatter_record_type, p_id uuid, p_before_at timestamptz, p_before_id text,
                                  p_limit integer, p_q text)
  RETURNS TABLE (item_id text, kind text, at timestamptz, author_id uuid, author_name text, author_face text, body text,
                 label_key text, value_kind text, old_value text, new_value text, at_text text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_table text := app._chatter_table(p_type);
    v_like text;
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 51 OR (p_q IS NOT NULL AND (btrim(p_q) = '' OR length(p_q) > 100))
       OR ((p_before_at IS NULL) <> (p_before_id IS NULL)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_like := '%' || replace(replace(replace(p_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    RETURN QUERY
      WITH items AS (
        SELECT n.id::text AS item_id, n.kind, n.created_at AS at, n.author_user_id AS author_id, n.body,
               NULL::text AS label_key, NULL::text AS value_kind, NULL::text AS old_value, NULL::text AS new_value
          FROM public.record_notes n
         WHERE n.company_id = c AND n.record_type = p_type AND n.record_id = p_id AND n.deleted_at IS NULL
           AND (p_q IS NULL OR n.body ILIKE v_like ESCAPE '\')
        UNION ALL
        SELECT 'audit:' || a.id || ':created', 'created', a.at, a.user_id, NULL, NULL, NULL, NULL, NULL
          FROM public.audit_log a
         WHERE p_q IS NULL AND a.company_id = c AND a.table_name = v_table AND a.row_id = p_id::text AND a.action = 'insert'
        UNION ALL
        SELECT 'audit:' || a.id || ':' || f.column_name, 'tracking', a.at, a.user_id, NULL, f.label_key, f.value_kind,
               CASE f.value_kind
                 WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id::text = a.old_row ->> f.column_name)
                 WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id::text = a.old_row ->> f.column_name)
                 WHEN 'user' THEN (SELECT x.display_name FROM public.users x WHERE x.id::text = a.old_row ->> f.column_name)
                 ELSE a.old_row ->> f.column_name END,
               CASE f.value_kind
                 WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id::text = a.new_row ->> f.column_name)
                 WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id::text = a.new_row ->> f.column_name)
                 WHEN 'user' THEN (SELECT x.display_name FROM public.users x WHERE x.id::text = a.new_row ->> f.column_name)
                 ELSE a.new_row ->> f.column_name END
          FROM public.audit_log a
          JOIN public.chatter_tracked_fields f ON f.record_type = p_type
         WHERE p_q IS NULL AND a.company_id = c AND a.table_name = v_table AND a.row_id = p_id::text AND a.action = 'update'
           AND (a.old_row ->> f.column_name) IS DISTINCT FROM (a.new_row ->> f.column_name)
           AND (f.needs_permission IS NULL OR app.has_permission(f.needs_permission))
      )
      SELECT i.item_id, i.kind, i.at, i.author_id, u.display_name, u.face_photo_path, i.body, i.label_key, i.value_kind, i.old_value, i.new_value, i.at::text
        FROM items i LEFT JOIN public.users u ON u.id = i.author_id
       WHERE p_before_at IS NULL OR (i.at, i.item_id) < (p_before_at, p_before_id)
       ORDER BY i.at DESC, i.item_id DESC
       LIMIT p_limit;
  END
  $$;
ALTER FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_thread(app.chatter_record_type, uuid, timestamptz, text, integer, text) TO app_user;


-- S4
CREATE OR REPLACE FUNCTION app.post_note(p_type app.chatter_record_type, p_id uuid, p_body text, p_client_event_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_body text := btrim(coalesce(p_body, ''));
    v_id uuid;
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, true);
    IF v_body = '' OR length(v_body) > 4000 OR p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
      VALUES (app.current_company_id(), p_type, p_id, 'note', app.current_user_id(), v_body, p_client_event_id)
      ON CONFLICT (company_id, client_event_id) DO NOTHING
      RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT n.id INTO v_id FROM public.record_notes n WHERE n.company_id = app.current_company_id() AND n.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;


CREATE OR REPLACE FUNCTION app.plan_activity(p_type app.chatter_record_type, p_id uuid, p_activity_type_id uuid, p_summary text, p_note text,
                                  p_due_date date, p_assigned_user_id uuid, p_client_event_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, true);
    IF p_client_event_id IS NULL OR p_due_date IS NULL OR p_due_date > app.today() + interval '5 years'
       OR length(coalesce(p_summary, '')) > 200 OR length(coalesce(p_note, '')) > 2000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT a.id INTO v_id FROM public.record_activities a WHERE a.company_id = app.current_company_id() AND a.client_event_id = p_client_event_id;
    IF FOUND THEN
      RETURN v_id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.activity_types t WHERE t.company_id = app.current_company_id() AND t.id = p_activity_type_id AND t.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._chatter_member(p_assigned_user_id);
    INSERT INTO public.record_activities (company_id, record_type, record_id, activity_type_id, summary, note, due_date,
                                          assigned_user_id, created_by, client_event_id)
      VALUES (app.current_company_id(), p_type, p_id, p_activity_type_id, btrim(coalesce(p_summary, '')), btrim(coalesce(p_note, '')),
              p_due_date, p_assigned_user_id, app.current_user_id(), p_client_event_id)
      ON CONFLICT (company_id, client_event_id) DO NOTHING
      RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT a.id INTO v_id FROM public.record_activities a WHERE a.company_id = app.current_company_id() AND a.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;


-- S3 + S4
CREATE OR REPLACE FUNCTION app.save_activity_type(p_id uuid, p_key text, p_name text, p_icon text, p_default_days integer, p_sort integer,
                                       p_active boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_name IS NULL OR btrim(p_name) = '' OR length(p_name) > 60 OR coalesce(p_default_days, 0) NOT BETWEEN 0 AND 365
       OR (p_icon IS NOT NULL AND p_icon !~ '^[a-z_-]{1,60}$') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_id IS NULL THEN
      IF p_key IS NULL OR p_key !~ '^[a-z_]{1,40}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.activity_types (company_id, key, name, icon, default_days, sort, active)
        VALUES (app.current_company_id(), p_key, btrim(p_name), p_icon, coalesce(p_default_days, 0), coalesce(p_sort, 0), coalesce(p_active, true))
        ON CONFLICT (company_id, key) DO NOTHING
        RETURNING id INTO v_id;
      IF v_id IS NULL THEN
        RAISE EXCEPTION 'code_taken';
      END IF;
      RETURN v_id;
    END IF;
    UPDATE public.activity_types t
       SET name = btrim(p_name), icon = p_icon, default_days = coalesce(p_default_days, t.default_days),
           sort = coalesce(p_sort, t.sort), active = coalesce(p_active, t.active)
     WHERE t.company_id = app.current_company_id() AND t.id = p_id
     RETURNING t.id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_id;
  END
  $$;


ALTER TABLE public.activity_types ADD CONSTRAINT activity_types_icon_format CHECK (icon IS NULL OR icon ~ '^[a-z_-]{1,60}$');

DROP INDEX public.audit_log_company_idx;
