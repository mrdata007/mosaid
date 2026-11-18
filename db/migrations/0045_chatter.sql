-- 0045: chatter (Plan 4b W12a, design docs/superpowers/plans/2026-11-18-plan-4b-chatter.md by Fable).
-- Notes, activities, followers and tracked changes under a record. The four company tables have NO
-- privilege for app_user: every read and write goes through the app.* SECURITY DEFINER functions
-- below, whose first step is app.chatter_require (record exists in the caller's company -> else
-- not_found; caller holds the record's See code -> else forbidden_role; writes also need chatter.post).
--
-- Builder's verification against the real schema (differences from the design, reported):
--   * See codes = the table's own SELECT policy: payment -> payments.view for direction 'in' and
--     supplier_payments.view for 'out' (design: payments.view); production_run and project -> any
--     member (their policies have the company term only; design: production.manage /
--     projects.manage). All others match the design.
--   * audit_log columns: table_name, row_id (text = the row's id), action ('insert' | 'update' |
--     'delete'), old_row / new_row (jsonb), user_id, at. Its index is (company_id, table_name, row_id):
--     an index with `at` is added for the thread.
--   * products and items have no audit trigger: no tracking lines for them (they hold no amount).
--   * A person's face is users.face_photo_path ('file:<uuid>'), not a file id: returned as is.
--   * Customer / supplier "check status" is in text_checks, not a column: not tracked. Purchase
--     orders and receipts have no total column: status, supplier and dates only.
--   * Record labels in my_activities: document numbers for quote / sales_order / delivery_note /
--     invoice, names for customer / supplier / product / item / employee / project; NULL otherwise.

-- ---------------------------------------------------------------------------------------------
-- 1. Permission chatter.post (owners only in existing companies; templates of new companies)
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES ('chatter.post', '{}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, 'chatter.post' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'rh', 'production', 'checker', 'rep']) AS k;

-- ---------------------------------------------------------------------------------------------
-- 2. Types and tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.chatter_record_type AS ENUM (
  'quote', 'sales_order', 'delivery_note', 'invoice', 'customer', 'supplier', 'purchase_order', 'receipt',
  'supplier_invoice', 'payment', 'expense', 'product', 'item', 'production_run', 'project', 'employee');
ALTER TYPE app.chatter_record_type OWNER TO app_owner;

CREATE TABLE public.record_notes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  record_type     app.chatter_record_type NOT NULL,
  record_id       uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('note', 'activity_done')),
  author_user_id  uuid NOT NULL,
  body            text NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  client_event_id uuid,
  deleted_at      timestamptz,
  deleted_by      uuid,
  UNIQUE (company_id, client_event_id),
  CHECK ((deleted_at IS NULL) = (deleted_by IS NULL)),
  FOREIGN KEY (company_id, author_user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX record_notes_thread_idx ON public.record_notes (company_id, record_type, record_id, created_at DESC, id);

CREATE TABLE public.activity_types (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  key          text NOT NULL CHECK (key ~ '^[a-z_]{1,40}$'),
  name         text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
  icon         text CHECK (icon IS NULL OR length(icon) <= 60),
  default_days integer NOT NULL DEFAULT 0 CHECK (default_days BETWEEN 0 AND 365),
  sort         integer NOT NULL DEFAULT 0,
  active       boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, key),
  UNIQUE (company_id, id)
);

CREATE TABLE public.record_activities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  record_type      app.chatter_record_type NOT NULL,
  record_id        uuid NOT NULL,
  activity_type_id uuid NOT NULL,
  summary          text NOT NULL DEFAULT '' CHECK (length(summary) <= 200),
  note             text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  due_date         date NOT NULL,
  assigned_user_id uuid NOT NULL,
  state            text NOT NULL DEFAULT 'planned' CHECK (state IN ('planned', 'done', 'cancelled')),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  done_at          timestamptz,
  done_by          uuid,
  feedback         text CHECK (feedback IS NULL OR length(feedback) <= 2000),
  client_event_id  uuid,
  UNIQUE (company_id, client_event_id),
  CHECK ((state = 'done') = (done_at IS NOT NULL AND done_by IS NOT NULL)),
  FOREIGN KEY (company_id, activity_type_id) REFERENCES public.activity_types (company_id, id),
  FOREIGN KEY (company_id, assigned_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX record_activities_record_idx ON public.record_activities (company_id, record_type, record_id) WHERE state = 'planned';
CREATE INDEX record_activities_mine_idx ON public.record_activities (company_id, assigned_user_id, due_date) WHERE state = 'planned';

CREATE TABLE public.record_followers (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  record_type app.chatter_record_type NOT NULL,
  record_id   uuid NOT NULL,
  user_id     uuid NOT NULL,
  added_by    uuid NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, record_type, record_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

-- Global, read-only reference (rls-meta ALLOWLIST): which columns give a tracking line.
CREATE TABLE public.chatter_tracked_fields (
  record_type      app.chatter_record_type NOT NULL,
  column_name      text NOT NULL,
  label_key        text NOT NULL,
  value_kind       text NOT NULL CHECK (value_kind IN ('status', 'text', 'date', 'money', 'customer', 'supplier', 'user')),
  needs_permission text REFERENCES public.permissions (code),
  PRIMARY KEY (record_type, column_name)
);
INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('quote', 'status', 'status', 'status', NULL),
  ('quote', 'customer_id', 'customer', 'customer', NULL),
  ('quote', 'quote_date', 'date', 'date', NULL),
  ('quote', 'valid_until', 'valid_until', 'date', NULL),
  ('quote', 'ttc_centimes', 'total_ttc', 'money', NULL),
  ('sales_order', 'status', 'status', 'status', NULL),
  ('sales_order', 'customer_id', 'customer', 'customer', NULL),
  ('sales_order', 'order_date', 'date', 'date', NULL),
  ('sales_order', 'ttc_centimes', 'total_ttc', 'money', NULL),
  ('delivery_note', 'status', 'status', 'status', NULL),
  ('delivery_note', 'customer_id', 'customer', 'customer', NULL),
  ('delivery_note', 'delivery_date', 'date', 'date', NULL),
  ('invoice', 'status', 'status', 'status', NULL),
  ('invoice', 'customer_id', 'customer', 'customer', NULL),
  ('invoice', 'invoice_date', 'date', 'date', NULL),
  ('invoice', 'due_date', 'due_date', 'date', NULL),
  ('invoice', 'ttc_centimes', 'total_ttc', 'money', NULL),
  ('invoice', 'display_number', 'number', 'text', NULL),
  ('customer', 'name', 'name', 'text', NULL),
  ('customer', 'legal_name', 'legal_name', 'text', NULL),
  ('customer', 'ice', 'ice', 'text', NULL),
  ('supplier', 'name', 'name', 'text', NULL),
  ('supplier', 'legal_name', 'legal_name', 'text', NULL),
  ('supplier', 'ice', 'ice', 'text', NULL),
  ('purchase_order', 'status', 'status', 'status', NULL),
  ('purchase_order', 'supplier_id', 'supplier', 'supplier', NULL),
  ('purchase_order', 'expected_date', 'expected_date', 'date', NULL),
  ('receipt', 'status', 'status', 'status', NULL),
  ('receipt', 'supplier_id', 'supplier', 'supplier', NULL),
  ('supplier_invoice', 'status', 'status', 'status', NULL),
  ('supplier_invoice', 'supplier_id', 'supplier', 'supplier', NULL),
  ('supplier_invoice', 'due_date', 'due_date', 'date', NULL),
  ('supplier_invoice', 'total_centimes', 'total', 'money', NULL),
  ('payment', 'status', 'status', 'status', NULL),
  ('payment', 'amount_centimes', 'amount', 'money', NULL),
  ('expense', 'status', 'status', 'status', NULL),
  ('expense', 'total_centimes', 'total', 'money', NULL),
  ('production_run', 'status', 'status', 'status', NULL),
  ('production_run', 'quantity', 'quantity', 'text', NULL),
  ('project', 'status', 'status', 'status', NULL),
  ('project', 'name', 'name', 'text', NULL),
  ('employee', 'display_name', 'name', 'text', NULL),
  ('employee', 'active', 'active', 'text', NULL),
  ('employee', 'hourly_cost_centimes', 'hourly_cost', 'money', 'wages.view');

-- The thread reads audit_log by record, newest first.
CREATE INDEX audit_log_record_at_idx ON public.audit_log (company_id, table_name, row_id, at);

ALTER TABLE public.record_notes OWNER TO app_owner;
ALTER TABLE public.activity_types OWNER TO app_owner;
ALTER TABLE public.record_activities OWNER TO app_owner;
ALTER TABLE public.record_followers OWNER TO app_owner;
ALTER TABLE public.chatter_tracked_fields OWNER TO app_owner;

-- RLS enabled AND forced on the three record tables: even the definer functions (owner app_owner)
-- see only the caller's company. activity_types is enabled but NOT forced: a new company's types are
-- seeded by a trigger before the company has a member, when app.current_company_id() is still NULL
-- (deviation from the design, reported); every function filters it by the caller's company anyway.
-- app_user has no privilege at all on these tables.
ALTER TABLE public.record_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_notes FORCE ROW LEVEL SECURITY;
ALTER TABLE public.activity_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_activities FORCE ROW LEVEL SECURITY;
ALTER TABLE public.record_followers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_followers FORCE ROW LEVEL SECURITY;
CREATE POLICY record_notes_company ON public.record_notes FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE POLICY activity_types_company ON public.activity_types FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE POLICY record_activities_company ON public.record_activities FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE POLICY record_followers_company ON public.record_followers FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.record_notes, public.activity_types, public.record_activities, public.record_followers,
  public.chatter_tracked_fields FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. Activity types: seeded for every company (existing ones now, new ones by trigger)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._seed_activity_types(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.activity_types (company_id, key, name, icon, default_days, sort)
    VALUES (p_company, 'todo', 'À faire', 'check', 5, 1),
           (p_company, 'call', 'Appeler', 'phone', 0, 2),
           (p_company, 'meeting', 'Réunion', 'users', 0, 3),
           (p_company, 'email', 'Email', 'envelope', 0, 4),
           (p_company, 'reminder', 'Rappel', 'bell', 0, 5),
           (p_company, 'upload', 'Télécharger un document', 'upload', 0, 6)
    ON CONFLICT (company_id, key) DO NOTHING
  $$;

CREATE FUNCTION app.tg_company_activity_types() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_activity_types(NEW.id);
    RETURN NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. The wall: chatter_require
-- ---------------------------------------------------------------------------------------------

-- Fixed CASE: the record's table and the See code of that table's own SELECT policy.
CREATE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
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
      WHEN 'project' THEN v_found := EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = c AND x.id = p_id); v_code := NULL;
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

-- The audit_log table of a record type (fixed CASE; products and items have no audit trigger).
CREATE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_type
      WHEN 'quote' THEN 'quotes' WHEN 'sales_order' THEN 'sales_orders' WHEN 'delivery_note' THEN 'delivery_notes'
      WHEN 'invoice' THEN 'invoices' WHEN 'customer' THEN 'customers' WHEN 'supplier' THEN 'suppliers'
      WHEN 'purchase_order' THEN 'purchase_orders' WHEN 'receipt' THEN 'receipts' WHEN 'supplier_invoice' THEN 'supplier_invoices'
      WHEN 'payment' THEN 'payments' WHEN 'expense' THEN 'expenses' WHEN 'product' THEN 'products' WHEN 'item' THEN 'items'
      WHEN 'production_run' THEN 'production_runs' WHEN 'project' THEN 'projects' WHEN 'employee' THEN 'employees' END
  $$;

-- An active, non-shop member of the caller's company (assignees, followers).
CREATE FUNCTION app._chatter_member(p_user uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_user IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
          WHERE m.company_id = app.current_company_id() AND m.user_id = p_user AND m.active AND u.active
            AND NOT u.is_shop_account) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Notes
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.post_note(p_type app.chatter_record_type, p_id uuid, p_body text, p_client_event_id uuid) RETURNS uuid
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
    SELECT n.id INTO v_id FROM public.record_notes n WHERE n.company_id = app.current_company_id() AND n.client_event_id = p_client_event_id;
    IF FOUND THEN
      RETURN v_id;
    END IF;
    INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body, client_event_id)
      VALUES (app.current_company_id(), p_type, p_id, 'note', app.current_user_id(), v_body, p_client_event_id)
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Author within 24 hours, or an owner. Soft delete; an activity_done trace is never deleted.
CREATE FUNCTION app.delete_note(p_note_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n public.record_notes;
  BEGIN
    SELECT * INTO n FROM public.record_notes x WHERE x.company_id = app.current_company_id() AND x.id = p_note_id FOR UPDATE;
    IF NOT FOUND OR n.deleted_at IS NOT NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.chatter_require(n.record_type, n.record_id, true);
    IF n.kind <> 'note' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF NOT (app.is_owner() OR (n.author_user_id = app.current_user_id() AND n.created_at > now() - interval '24 hours')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    UPDATE public.record_notes SET deleted_at = now(), deleted_by = app.current_user_id() WHERE id = n.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Activities
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._due_state(p_due date) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_due < app.today() THEN 'overdue' WHEN p_due = app.today() THEN 'today' ELSE 'planned' END
  $$;

CREATE FUNCTION app.plan_activity(p_type app.chatter_record_type, p_id uuid, p_activity_type_id uuid, p_summary text, p_note text,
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
      RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- A planned activity of the caller's company, locked, after the write check on its record.
CREATE FUNCTION app._planned_activity(p_activity_id uuid) RETURNS public.record_activities
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.record_activities;
  BEGIN
    SELECT * INTO a FROM public.record_activities x WHERE x.company_id = app.current_company_id() AND x.id = p_activity_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.chatter_require(a.record_type, a.record_id, true);
    IF a.state <> 'planned' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN a;
  END
  $$;

-- Done: keeps a trace in the thread (an activity_done note: type name, summary, feedback).
CREATE FUNCTION app.complete_activity(p_activity_id uuid, p_feedback text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.record_activities;
    v_type text;
    v_body text;
  BEGIN
    a := app._planned_activity(p_activity_id);
    IF length(coalesce(p_feedback, '')) > 2000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.record_activities SET state = 'done', done_at = now(), done_by = app.current_user_id(),
           feedback = nullif(btrim(coalesce(p_feedback, '')), '')
     WHERE id = a.id;
    SELECT t.name INTO v_type FROM public.activity_types t WHERE t.company_id = a.company_id AND t.id = a.activity_type_id;
    v_body := left(concat_ws(E'\n', v_type, nullif(a.summary, ''), nullif(btrim(coalesce(p_feedback, '')), '')), 4000);
    INSERT INTO public.record_notes (company_id, record_type, record_id, kind, author_user_id, body)
      VALUES (a.company_id, a.record_type, a.record_id, 'activity_done', app.current_user_id(), v_body);
  END
  $$;

CREATE FUNCTION app.cancel_activity(p_activity_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.record_activities;
  BEGIN
    a := app._planned_activity(p_activity_id);
    UPDATE public.record_activities SET state = 'cancelled' WHERE id = a.id;
  END
  $$;

-- NULL keeps the current value.
CREATE FUNCTION app.reschedule_activity(p_activity_id uuid, p_due_date date, p_assigned_user_id uuid, p_summary text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a public.record_activities;
  BEGIN
    a := app._planned_activity(p_activity_id);
    IF (p_due_date IS NOT NULL AND p_due_date > app.today() + interval '5 years') OR length(coalesce(p_summary, '')) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_assigned_user_id IS NOT NULL THEN
      PERFORM app._chatter_member(p_assigned_user_id);
    END IF;
    UPDATE public.record_activities
       SET due_date = coalesce(p_due_date, due_date),
           assigned_user_id = coalesce(p_assigned_user_id, assigned_user_id),
           summary = coalesce(btrim(p_summary), summary)
     WHERE id = a.id;
  END
  $$;

CREATE FUNCTION app.record_activities(p_type app.chatter_record_type, p_id uuid)
  RETURNS TABLE (id uuid, activity_type_id uuid, type_key text, type_name text, type_icon text, summary text, note text,
                 due_date date, due_state text, assigned_user_id uuid, assigned_name text, created_by uuid, created_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN QUERY
      SELECT a.id, a.activity_type_id, t.key, t.name, t.icon, a.summary, a.note, a.due_date, app._due_state(a.due_date),
             a.assigned_user_id, u.display_name, a.created_by, a.created_at
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
        JOIN public.users u ON u.id = a.assigned_user_id
       WHERE a.company_id = app.current_company_id() AND a.record_type = p_type AND a.record_id = p_id AND a.state = 'planned'
       ORDER BY a.due_date, a.created_at, a.id;
  END
  $$;

-- For list ops' clock column: worst planned activity. No content, no See check (the list op already
-- filtered its rows by the See code); the caller's company only.
CREATE FUNCTION app.record_activity_state(p_type app.chatter_record_type, p_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((
      SELECT CASE min(CASE app._due_state(a.due_date) WHEN 'overdue' THEN 1 WHEN 'today' THEN 2 ELSE 3 END)
               WHEN 1 THEN 'overdue' WHEN 2 THEN 'today' WHEN 3 THEN 'planned' END
        FROM public.record_activities a
       WHERE a.company_id = app.current_company_id() AND a.record_type = p_type AND a.record_id = p_id AND a.state = 'planned'),
      'none')
  $$;

-- The caller's own planned activities. Being the assignee is the right to see the summary; opening
-- the record stays guarded by its See code.
CREATE FUNCTION app.my_activities()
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
             CASE a.record_type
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
             END,
             a.activity_type_id, t.key, t.name, t.icon, a.summary, a.due_date, app._due_state(a.due_date)
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
       WHERE a.company_id = c AND a.assigned_user_id = app.current_user_id() AND a.state = 'planned';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Followers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.add_follower(p_type app.chatter_record_type, p_id uuid, p_user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, true);
    PERFORM app._chatter_member(p_user_id);
    INSERT INTO public.record_followers (company_id, record_type, record_id, user_id, added_by)
      VALUES (app.current_company_id(), p_type, p_id, p_user_id, app.current_user_id())
      ON CONFLICT DO NOTHING;
  END
  $$;

CREATE FUNCTION app.remove_follower(p_type app.chatter_record_type, p_id uuid, p_user_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, true);
    DELETE FROM public.record_followers f
     WHERE f.company_id = app.current_company_id() AND f.record_type = p_type AND f.record_id = p_id AND f.user_id = p_user_id;
  END
  $$;

-- Following oneself needs chatter.post too (one rule to explain).
CREATE FUNCTION app.follow(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.add_follower(p_type, p_id, app.current_user_id())
  $$;

CREATE FUNCTION app.unfollow(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.remove_follower(p_type, p_id, app.current_user_id())
  $$;

CREATE FUNCTION app.record_followers(p_type app.chatter_record_type, p_id uuid)
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN QUERY
      SELECT f.user_id, u.display_name, u.face_photo_path
        FROM public.record_followers f JOIN public.users u ON u.id = f.user_id
       WHERE f.company_id = app.current_company_id() AND f.record_type = p_type AND f.record_id = p_id
       ORDER BY lower(u.display_name), f.user_id;
  END
  $$;

CREATE FUNCTION app.chatter_summary(p_type app.chatter_record_type, p_id uuid)
  RETURNS TABLE (follower_count integer, i_follow boolean, planned_activities integer, can_post boolean, attachments integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.chatter_require(p_type, p_id, false);
    RETURN QUERY SELECT
      (SELECT count(*)::integer FROM public.record_followers f WHERE f.company_id = c AND f.record_type = p_type AND f.record_id = p_id),
      EXISTS (SELECT 1 FROM public.record_followers f WHERE f.company_id = c AND f.record_type = p_type AND f.record_id = p_id
                AND f.user_id = app.current_user_id()),
      (SELECT count(*)::integer FROM public.record_activities a WHERE a.company_id = c AND a.record_type = p_type AND a.record_id = p_id
                AND a.state = 'planned'),
      app.has_permission('chatter.post'),
      0;
  END
  $$;

-- Active non-shop members of the caller's company (assignee / follower pickers). Any member.
CREATE FUNCTION app.chatter_members(p_q text)
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path
        FROM public.memberships m JOIN public.users u ON u.id = m.user_id
       WHERE m.company_id = app.current_company_id() AND m.active AND u.active AND NOT u.is_shop_account
         AND (p_q IS NULL OR strpos(lower(u.display_name), lower(p_q)) > 0)
       ORDER BY lower(u.display_name), u.id
       LIMIT 20;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. The thread: notes + tracked changes (never a whole audit row, never an unpermitted field)
-- ---------------------------------------------------------------------------------------------

-- Newest first, keyset (at, id) strictly before (p_before_at, p_before_id). p_q: notes only, plain
-- substring (LIKE wildcards escaped), tracking lines skipped.
CREATE FUNCTION app.record_thread(p_type app.chatter_record_type, p_id uuid, p_before_at timestamptz, p_before_id text,
                                  p_limit integer, p_q text)
  RETURNS TABLE (item_id text, kind text, at timestamptz, author_id uuid, author_name text, author_face text, body text,
                 label_key text, value_kind text, old_value text, new_value text)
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
      SELECT i.item_id, i.kind, i.at, i.author_id, u.display_name, u.face_photo_path, i.body, i.label_key, i.value_kind, i.old_value, i.new_value
        FROM items i LEFT JOIN public.users u ON u.id = i.author_id
       WHERE p_before_at IS NULL OR (i.at, i.item_id) < (p_before_at, p_before_id)
       ORDER BY i.at DESC, i.item_id DESC
       LIMIT p_limit;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Activity types
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.list_activity_types()
  RETURNS TABLE (id uuid, key text, name text, icon text, default_days integer, sort integer, active boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    RETURN QUERY SELECT t.id, t.key, t.name, t.icon, t.default_days, t.sort, t.active
                   FROM public.activity_types t WHERE t.company_id = app.current_company_id() ORDER BY t.sort, t.name, t.id;
  END
  $$;

-- company.edit. id NULL = create (key required); else update name / icon / default_days / sort / active.
CREATE FUNCTION app.save_activity_type(p_id uuid, p_key text, p_name text, p_icon text, p_default_days integer, p_sort integer,
                                       p_active boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('company.edit');
    IF p_name IS NULL OR btrim(p_name) = '' OR length(p_name) > 60 OR coalesce(p_default_days, 0) NOT BETWEEN 0 AND 365 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_id IS NULL THEN
      IF p_key IS NULL OR p_key !~ '^[a-z_]{1,40}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.activity_types (company_id, key, name, icon, default_days, sort, active)
        VALUES (app.current_company_id(), p_key, btrim(p_name), p_icon, coalesce(p_default_days, 0), coalesce(p_sort, 0), coalesce(p_active, true))
        RETURNING id INTO v_id;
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

-- ---------------------------------------------------------------------------------------------
-- 10. Owners, grants, trigger, backfill
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname
             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND p.proname IN (
              '_seed_activity_types', 'tg_company_activity_types', 'chatter_require', '_chatter_table', '_chatter_member',
              'post_note', 'delete_note', '_due_state', 'plan_activity', '_planned_activity', 'complete_activity', 'cancel_activity',
              'reschedule_activity', 'record_activities', 'record_activity_state', 'my_activities', 'add_follower', 'remove_follower',
              'follow', 'unfollow', 'record_followers', 'chatter_summary', 'chatter_members', 'record_thread', 'list_activity_types',
              'save_activity_type') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f.sig);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.sig);
    -- Internal helpers (leading underscore, the trigger) stay closed to app_user.
    IF left(f.proname, 1) <> '_' AND f.proname <> 'tg_company_activity_types' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f.sig);
    END IF;
  END LOOP;
END
$$;

CREATE TRIGGER company_activity_types AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_activity_types();

-- Existing companies (the migration runs as the admin, outside RLS).
INSERT INTO public.activity_types (company_id, key, name, icon, default_days, sort)
SELECT c.id, v.key, v.name, v.icon, v.days, v.sort
  FROM public.companies c
  CROSS JOIN (VALUES ('todo', 'À faire', 'check', 5, 1), ('call', 'Appeler', 'phone', 0, 2), ('meeting', 'Réunion', 'users', 0, 3),
                     ('email', 'Email', 'envelope', 0, 4), ('reminder', 'Rappel', 'bell', 0, 5),
                     ('upload', 'Télécharger un document', 'upload', 0, 6)) AS v(key, name, icon, days, sort)
ON CONFLICT (company_id, key) DO NOTHING;
