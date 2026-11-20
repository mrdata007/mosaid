-- 0166: sales reps (plan 2026-11-18-plan-wholesale.md §2 G-8 / G-9, §4 "0091_sales_reps", slice G4, cut as
-- 0166). REVIEW STOP (a new row rule, phone writes). Builds on 0165 (the credit colour).
--
-- 1. Permission sales.own (requires sale_prices.view; not shop-safe, not connector-safe): read the rep's
--    own customers (credit colour, open balance, zone, visit note), their quotes and orders, and write
--    DRAFT quotes for them, submitted to the office. Template rep gains sales.own + sale_prices.view
--    (production.draft and chatter.post stay). Existing companies: owners only until the CEO ticks it.
-- 2. Portfolio: customers.salesperson_user_id (null = nobody's), written by app.set_customer_salesperson
--    (sales.manage). quotes.salesperson_user_id / sales_orders.salesperson_user_id, NOT NULL, filled for
--    existing rows from created_by; at insert (triggers, no writer restated): a quote takes its
--    customer's rep, else its author; an order takes its quote's, else its customer's, else its author.
-- 3. Scope (Ali 2026-11-18 decision 5: "own customers only" is a setting per role, overridable per person,
--    default own): table rep_scopes (role or person, 'own' | 'all'), mirror of 0089 discount_limits:
--    app.set_rep_scope(role, user, scope) with the same guard as app.set_discount_limit (pricelists.manage;
--    never the owner role or an owner; never your own role or yourself unless you are the owner), and
--    app.rep_scopes_overview(). app.my_rep_scope(): 'all' for the owner and for anyone holding sales.view
--    (the office sees every customer anyway), else person row > role row > 'own'.
--    THE ROW RULE: a customer is in scope when my_rep_scope() = 'all' or customers.salesperson_user_id is
--    the caller. Quotes and orders follow their customer. Every rep read below applies it.
-- 4. Rep reads (sales.own, definer, json, thin for the phone width; never a cost, an exposure amount or
--    another customer's price): app.rep_customers() (in scope, active: colour from 0165 + open invoice
--    balance, zone, visit note), app.rep_quotes(), app.rep_orders(), app.rep_quote(id) (an in-scope
--    quote with its lines; other -> NULL). Prices: app.price_for (0089, restated: the 0089 body + one
--    check) answers not_found for a customer out of the caller's scope when the caller is limited (holds
--    sales.own, not sales.view, scope own); customer_item_prices RLS gets the same rule.
-- 5. Rep writes (Lead ruling: no restatement of app.create_quote / update_quote / send_quote). Wrappers on
--    the internals, sales.own, in-scope customer only (else not_found), replay-safe:
--      app.rep_create_quote_once(event, customer, lines, device_at)   kind 'rep_quote_create'
--        = app._create_quote (0028, its checks; the line writer of 0089 with the discount limit of the
--          caller = the G2 limits, nothing new) then source = 'rep', device_at.
--      app.rep_update_quote_once(event, quote, lines, device_at)       kind 'rep_quote_update'
--        a rep draft (source 'rep') still a draft and not submitted (else already_decided) ->
--        app._write_quote_lines (0089), device_at.
--      app.rep_submit_quote_once(event, quote, device_at)              kind 'rep_quote_submit'
--        "send" for a rep = submit to the office: submitted_at (server) / submitted_by / submitted_device_at;
--        NO number, the quote stays a draft; no line -> empty_document; already submitted ->
--        already_decided. The office sends / numbers / confirms with the normal ops (sales.manage). A rep
--        never numbers or confirms.
--    device_at = the phone's own clock (kept as given, informational); the server time is created_at /
--    submitted_at.
-- 6. Delivery zones: delivery_zones (name, position, active), customers.zone_id, customers.visit_note.
--    app.save_delivery_zone(jsonb) (partners.edit), app.set_customer_visit(customer, zone, note)
--    (partners.edit). Read: every member of the company (RLS, no amount).
-- 7. orders.aggregate gains the dimension salesperson (V-14): API only (registry/analysis.ts).
-- 8. Not wired: chatter for reps (app.chatter_require is not restated, Lead ruling): a rep reads no note.
--
-- New client_events kinds (db/README.md): rep_quote_create, rep_quote_update, rep_quote_submit. No new
-- error code.

-- ---------------------------------------------------------------------------------------------
-- 1. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES ('sales.own', '{sale_prices.view}', false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'sales.own'),
  ('rep', 'sales.own'),
  ('rep', 'sale_prices.view');

-- ---------------------------------------------------------------------------------------------
-- 2. Zones, portfolio columns
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.delivery_zones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 60),
  position   integer NOT NULL DEFAULT 1 CHECK (position >= 1),
  active     boolean NOT NULL DEFAULT true,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

ALTER TABLE public.customers
  ADD COLUMN salesperson_user_id uuid,
  ADD COLUMN zone_id uuid,
  ADD COLUMN visit_note text CONSTRAINT customers_visit_note_check CHECK (visit_note IS NULL OR (btrim(visit_note) <> '' AND length(visit_note) <= 500)),
  ADD CONSTRAINT customers_salesperson_fk FOREIGN KEY (company_id, salesperson_user_id) REFERENCES public.memberships (company_id, user_id),
  ADD CONSTRAINT customers_zone_fk FOREIGN KEY (company_id, zone_id) REFERENCES public.delivery_zones (company_id, id);
CREATE INDEX customers_salesperson_idx ON public.customers (company_id, salesperson_user_id) WHERE salesperson_user_id IS NOT NULL;

ALTER TABLE public.quotes
  ADD COLUMN salesperson_user_id uuid,
  ADD COLUMN source text NOT NULL DEFAULT 'office' CONSTRAINT quotes_source_check CHECK (source IN ('office', 'rep')),
  ADD COLUMN device_at timestamptz,
  ADD COLUMN submitted_at timestamptz,
  ADD COLUMN submitted_by uuid,
  ADD COLUMN submitted_device_at timestamptz,
  ADD CONSTRAINT quotes_salesperson_fk FOREIGN KEY (company_id, salesperson_user_id) REFERENCES public.memberships (company_id, user_id),
  ADD CONSTRAINT quotes_submitted_by_fk FOREIGN KEY (company_id, submitted_by) REFERENCES public.memberships (company_id, user_id),
  ADD CONSTRAINT quotes_submitted_check CHECK ((submitted_at IS NULL) = (submitted_by IS NULL));
ALTER TABLE public.sales_orders
  ADD COLUMN salesperson_user_id uuid,
  ADD CONSTRAINT sales_orders_salesperson_fk FOREIGN KEY (company_id, salesperson_user_id) REFERENCES public.memberships (company_id, user_id);

-- Back-fill from created_by. The written-once triggers (quotes_immutable, sales_orders_immutable) and the
-- audit trigger are off for this one statement each (a new column, no business change).
ALTER TABLE public.quotes DISABLE TRIGGER USER;
UPDATE public.quotes SET salesperson_user_id = created_by;
ALTER TABLE public.quotes ENABLE TRIGGER USER;
ALTER TABLE public.sales_orders DISABLE TRIGGER USER;
UPDATE public.sales_orders SET salesperson_user_id = created_by;
ALTER TABLE public.sales_orders ENABLE TRIGGER USER;
ALTER TABLE public.quotes ALTER COLUMN salesperson_user_id SET NOT NULL;
ALTER TABLE public.sales_orders ALTER COLUMN salesperson_user_id SET NOT NULL;
CREATE INDEX quotes_salesperson_idx ON public.quotes (company_id, salesperson_user_id);
CREATE INDEX sales_orders_salesperson_idx ON public.sales_orders (company_id, salesperson_user_id);

-- quotes: column-level grant (0028); the new columns are readable like the others.
GRANT SELECT (salesperson_user_id, source, device_at, submitted_at, submitted_by, submitted_device_at) ON public.quotes TO app_user;

CREATE FUNCTION app.tg_quote_salesperson() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.salesperson_user_id IS NULL THEN
      NEW.salesperson_user_id := coalesce(
        (SELECT c.salesperson_user_id FROM public.customers c WHERE c.company_id = NEW.company_id AND c.id = NEW.customer_id),
        NEW.created_by);
    END IF;
    RETURN NEW;
  END
  $$;
CREATE FUNCTION app.tg_order_salesperson() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.salesperson_user_id IS NULL THEN
      NEW.salesperson_user_id := coalesce(
        (SELECT q.salesperson_user_id FROM public.quotes q WHERE q.company_id = NEW.company_id AND q.id = NEW.quote_id),
        (SELECT c.salesperson_user_id FROM public.customers c WHERE c.company_id = NEW.company_id AND c.id = NEW.customer_id),
        NEW.created_by);
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_quote_salesperson() OWNER TO app_owner;
ALTER FUNCTION app.tg_order_salesperson() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_quote_salesperson() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_order_salesperson() FROM PUBLIC;
CREATE TRIGGER quote_salesperson BEFORE INSERT ON public.quotes
  FOR EACH ROW EXECUTE FUNCTION app.tg_quote_salesperson();
CREATE TRIGGER order_salesperson BEFORE INSERT ON public.sales_orders
  FOR EACH ROW EXECUTE FUNCTION app.tg_order_salesperson();

-- ---------------------------------------------------------------------------------------------
-- 3. Scope
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.rep_scopes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  role_id    uuid,
  user_id    uuid,
  scope      text NOT NULL CHECK (scope IN ('own', 'all')),
  updated_by uuid NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role_id IS NULL) <> (user_id IS NULL)),
  FOREIGN KEY (company_id, role_id) REFERENCES public.company_roles (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX rep_scopes_role_uq ON public.rep_scopes (company_id, role_id) WHERE role_id IS NOT NULL;
CREATE UNIQUE INDEX rep_scopes_user_uq ON public.rep_scopes (company_id, user_id) WHERE user_id IS NOT NULL;

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['delivery_zones', 'rep_scopes'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
  END LOOP;
END $$;

CREATE POLICY delivery_zones_select ON public.delivery_zones FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
-- Read by who sets them; everyone reads their own through app.my_rep_scope().
CREATE POLICY rep_scopes_select ON public.rep_scopes FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('pricelists.manage')));

-- Any member. 'all' for the owner and for a sales.view holder; else person row > role row > 'own'.
CREATE FUNCTION app.my_rep_scope() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN app.is_owner() OR app.has_permission('sales.view') THEN 'all'
                ELSE coalesce(
                  (SELECT s.scope FROM public.rep_scopes s
                    WHERE s.company_id = app.current_company_id() AND s.user_id = app.current_user_id()),
                  (SELECT s.scope FROM public.rep_scopes s
                     JOIN public.memberships m ON m.company_id = s.company_id AND m.role_id = s.role_id
                    WHERE s.company_id = app.current_company_id() AND m.user_id = app.current_user_id()),
                  'own')
           END
  $$;
ALTER FUNCTION app.my_rep_scope() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.my_rep_scope() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.my_rep_scope() TO app_user;

-- Internal: the caller is a rep limited to his own customers (sales.own, no sales.view, scope own).
CREATE FUNCTION app._rep_limited() RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.has_permission('sales.own') AND NOT app.has_permission('sales.view') AND app.my_rep_scope() = 'own'
  $$;
-- Internal: THE row rule for one customer (header 3). Definer: the RLS policy below runs it as app_user,
-- who may not read customers (a rep has no partners.view).
CREATE FUNCTION app._rep_customer_ok(p_customer uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.my_rep_scope() = 'all'
        OR EXISTS (SELECT 1 FROM public.customers c
                    WHERE c.company_id = app.current_company_id() AND c.id = p_customer
                      AND c.salesperson_user_id = app.current_user_id())
  $$;
ALTER FUNCTION app._rep_limited() OWNER TO app_owner;
ALTER FUNCTION app._rep_customer_ok(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_limited() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._rep_customer_ok(uuid) FROM PUBLIC;
-- The RLS policy below calls them as app_user.
GRANT EXECUTE ON FUNCTION app._rep_limited() TO app_user;
GRANT EXECUTE ON FUNCTION app._rep_customer_ok(uuid) TO app_user;

-- Another customer's own prices stay hidden from a limited rep (sale_prices.view alone would show them).
DROP POLICY customer_item_prices_select ON public.customer_item_prices;
CREATE POLICY customer_item_prices_select ON public.customer_item_prices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('sale_prices.view'))
         AND (NOT (SELECT app._rep_limited()) OR app._rep_customer_ok(customer_id)));

-- pricelists.manage. Exactly one of role / user; p_scope 'own' | 'all', null removes the row (back to the
-- role's, or 'own'). Same guard as app.set_discount_limit (0089): the owner role or an owner ->
-- owner_role_locked; your own role or yourself (not the owner) -> forbidden_role; unknown -> not_found;
-- another scope word -> invalid_event.
CREATE FUNCTION app.set_rep_scope(p_role_id uuid, p_user_id uuid, p_scope text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_owner_role boolean;
    v_role uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    IF (p_role_id IS NULL) = (p_user_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_scope IS NOT NULL AND p_scope NOT IN ('own', 'all') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_role_id IS NOT NULL THEN
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.company_roles r
       WHERE r.company_id = v_company AND r.id = p_role_id FOR UPDATE;
    ELSE
      SELECT r.is_owner, r.id INTO v_owner_role, v_role FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = v_company AND m.user_id = p_user_id FOR UPDATE OF m;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_owner_role THEN
      RAISE EXCEPTION 'owner_role_locked';
    END IF;
    IF NOT app.is_owner() AND (
         p_user_id = app.current_user_id()
         OR (p_role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.memberships m
                                               WHERE m.company_id = v_company AND m.user_id = app.current_user_id() AND m.role_id = p_role_id))) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    IF p_scope IS NULL THEN
      DELETE FROM public.rep_scopes s
       WHERE s.company_id = v_company AND (s.role_id = p_role_id OR s.user_id = p_user_id);
      RETURN;
    END IF;
    UPDATE public.rep_scopes s SET scope = p_scope, updated_by = app.current_user_id(), updated_at = now()
     WHERE s.company_id = v_company AND (s.role_id = p_role_id OR s.user_id = p_user_id) AND s.scope <> p_scope;
    IF NOT EXISTS (SELECT 1 FROM public.rep_scopes s WHERE s.company_id = v_company AND (s.role_id = p_role_id OR s.user_id = p_user_id)) THEN
      INSERT INTO public.rep_scopes (company_id, role_id, user_id, scope, updated_by)
      VALUES (v_company, p_role_id, p_user_id, p_scope, app.current_user_id());
    END IF;
  END
  $$;
ALTER FUNCTION app.set_rep_scope(uuid, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_rep_scope(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_rep_scope(uuid, uuid, text) TO app_user;

-- pricelists.manage. Every active role but the owner role (its row, null = not set = 'own') and every active
-- member of those roles (own row, null = the role's; effective = person > role > 'own'; 'all' for a member
-- whose role holds sales.view).
CREATE FUNCTION app.rep_scopes_overview()
  RETURNS TABLE (kind text, role_id uuid, user_id uuid, name text, scope text, effective text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('pricelists.manage');
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT 'role'::text, r.id, NULL::uuid, r.name, s.scope,
             CASE WHEN EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.company_id = r.company_id AND p.role_id = r.id
                                 AND p.permission_code = 'sales.view') THEN 'all' ELSE coalesce(s.scope, 'own') END
        FROM public.company_roles r
        LEFT JOIN public.rep_scopes s ON s.company_id = r.company_id AND s.role_id = r.id
       WHERE r.company_id = v_company AND r.active AND NOT r.is_owner
      UNION ALL
      SELECT 'person'::text, m.role_id, m.user_id, u.display_name, sp.scope,
             CASE WHEN EXISTS (SELECT 1 FROM public.role_permissions p WHERE p.company_id = m.company_id AND p.role_id = m.role_id
                                 AND p.permission_code = 'sales.view') THEN 'all' ELSE coalesce(sp.scope, sr.scope, 'own') END
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        LEFT JOIN public.rep_scopes sp ON sp.company_id = m.company_id AND sp.user_id = m.user_id
        LEFT JOIN public.rep_scopes sr ON sr.company_id = m.company_id AND sr.role_id = m.role_id
       WHERE m.company_id = v_company AND m.active AND r.active AND NOT r.is_owner AND NOT u.is_shop_account
       ORDER BY 1 DESC, 4, 2, 3;
  END
  $$;
ALTER FUNCTION app.rep_scopes_overview() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_scopes_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_scopes_overview() TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Prices: app.price_for (0089 body, unchanged, + the scope check)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.price_for(p_customer uuid, p_item uuid, p_unit uuid, p_qty numeric, p_on date DEFAULT NULL)
  RETURNS app.price_answer
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sale_prices.view');
    IF p_customer IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.customers c WHERE c.company_id = app.current_company_id() AND c.id = p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 0166: a limited rep asks only for his own customers (another customer's price stays unknown to him).
    IF p_customer IS NOT NULL AND app._rep_limited() AND NOT app._rep_customer_ok(p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN app._price_resolve(p_customer, NULL, p_item, p_unit, p_qty, p_on, app.company_prices_include_vat());
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Portfolio and zone writes
-- ---------------------------------------------------------------------------------------------

-- sales.manage. The customer's rep (null = nobody's); an unknown customer or a person who is not an active
-- member of the company -> not_found. Documents already written keep their salesperson.
CREATE FUNCTION app.set_customer_salesperson(p_customer uuid, p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    v_company := app.current_company_id();
    IF p_user IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
          WHERE m.company_id = v_company AND m.user_id = p_user AND m.active AND NOT u.is_shop_account) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c SET salesperson_user_id = p_user
     WHERE c.company_id = v_company AND c.id = p_customer AND c.salesperson_user_id IS DISTINCT FROM p_user;
  END
  $$;
ALTER FUNCTION app.set_customer_salesperson(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_salesperson(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_salesperson(uuid, uuid) TO app_user;

-- partners.edit. Keys: id, name, position, active. Create needs a name; unknown id -> not_found.
CREATE FUNCTION app.save_delivery_zone(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    z public.delivery_zones%ROWTYPE;
    v_name text;
    v_pos integer;
    v_active boolean;
  BEGIN
    PERFORM app.require_permission('partners.edit');
    v_company := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'position', 'active']);
    v_id := app._j_uuid(p, 'id');
    IF p ? 'active' AND app._j_bool(p, 'active') IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      v_name := app._j_required_text(p, 'name', 60);
      v_pos := coalesce(app._j_int(p, 'position'), 1);
      v_active := coalesce(app._j_bool(p, 'active'), true);
    ELSE
      SELECT * INTO z FROM public.delivery_zones x WHERE x.company_id = v_company AND x.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_name := CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 60) ELSE z.name END;
      v_pos := CASE WHEN p ? 'position' THEN coalesce(app._j_int(p, 'position'), 1) ELSE z.position END;
      v_active := coalesce(app._j_bool(p, 'active'), z.active);
    END IF;
    IF v_pos < 1 OR v_pos > 100000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO public.delivery_zones (company_id, name, position, active, created_by)
      VALUES (v_company, v_name, v_pos, v_active, app.current_user_id())
      RETURNING id INTO v_id;
    ELSE
      UPDATE public.delivery_zones x SET name = v_name, position = v_pos, active = v_active
       WHERE x.id = v_id AND (x.name, x.position, x.active) IS DISTINCT FROM (v_name, v_pos, v_active);
    END IF;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.save_delivery_zone(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.save_delivery_zone(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_delivery_zone(jsonb) TO app_user;

-- partners.edit. The customer's zone (null = none) and visit note (null / blank = none, at most 500
-- characters -> else invalid_event). Unknown customer or zone -> not_found.
CREATE FUNCTION app.set_customer_visit(p_customer uuid, p_zone uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_note text := nullif(btrim(p_note), '');
  BEGIN
    PERFORM app.require_permission('partners.edit');
    v_company := app.current_company_id();
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_zone IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.delivery_zones z WHERE z.company_id = v_company AND z.id = p_zone) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.customers c SET zone_id = p_zone, visit_note = v_note
     WHERE c.company_id = v_company AND c.id = p_customer AND (c.zone_id, c.visit_note) IS DISTINCT FROM (p_zone, v_note);
  END
  $$;
ALTER FUNCTION app.set_customer_visit(uuid, uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.set_customer_visit(uuid, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_customer_visit(uuid, uuid, text) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Rep reads (sales.own; the row rule of header 3)
-- ---------------------------------------------------------------------------------------------

-- Internal: the caller's in-scope customer ids (active or not).
CREATE FUNCTION app._rep_customer_ids() RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(c.id), '{}'::uuid[]) FROM public.customers c
     WHERE c.company_id = app.current_company_id()
       AND (app.my_rep_scope() = 'all' OR c.salesperson_user_id = app.current_user_id())
  $$;
ALTER FUNCTION app._rep_customer_ids() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_customer_ids() FROM PUBLIC;

-- sales.own. Active in-scope customers by name: colour (0165), open invoice balance (TTC, what is due on
-- posted invoices; never the exposure), zone, visit note.
CREATE FUNCTION app.rep_customers() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_ids uuid[];
  BEGIN
    PERFORM app.require_permission('sales.own');
    v_ids := ARRAY(SELECT c.id FROM public.customers c WHERE c.id = ANY (app._rep_customer_ids()) AND c.active);
    RETURN coalesce((
      SELECT json_agg(json_build_object(
               'id', c.id, 'name', c.name, 'photoPath', c.photo_path, 'city', c.city, 'phone', c.phone,
               'zoneId', c.zone_id, 'zoneName', z.name, 'visitNote', c.visit_note, 'salespersonUserId', c.salesperson_user_id,
               'colour', app._credit_colour(r.exposure_centimes, r.credit_limit_centimes, r.max_overdue_days,
                                            r.oldest_overdue_days, r.bounced_unsettled, r.warn_pct),
               'openBalanceCentimes', r.invoices_open_centimes)
             ORDER BY lower(c.name), c.id)
        FROM public.customers c
        JOIN app._credit_rows(v_ids, NULL) r ON r.customer_id = c.id
        LEFT JOIN public.delivery_zones z ON z.company_id = c.company_id AND z.id = c.zone_id
       WHERE c.company_id = app.current_company_id()), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_customers() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_customers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_customers() TO app_user;

-- sales.own. Quotes of in-scope customers, newest first (at most 200), no cost.
CREATE FUNCTION app.rep_quotes() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    RETURN coalesce((
      SELECT json_agg(x.j ORDER BY x.created_at DESC, x.id)
        FROM (SELECT q.created_at, q.id, json_build_object(
                       'id', q.id, 'displayNumber', app._doc_display_number('quote', q.year, q.number), 'status', q.status,
                       'customerId', q.customer_id, 'customerName', c.name, 'quoteDate', q.quote_date,
                       'ttcCentimes', q.ttc_centimes, 'source', q.source, 'createdAt', q.created_at,
                       'submittedAt', q.submitted_at) AS j
                FROM public.quotes q
                JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
               WHERE q.company_id = app.current_company_id() AND q.customer_id = ANY (app._rep_customer_ids())
               ORDER BY q.created_at DESC, q.id
               LIMIT 200) x), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_quotes() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_quotes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_quotes() TO app_user;

-- sales.own. Orders of in-scope customers, newest first (at most 200).
CREATE FUNCTION app.rep_orders() RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    RETURN coalesce((
      SELECT json_agg(x.j ORDER BY x.created_at DESC, x.id)
        FROM (SELECT o.created_at, o.id, json_build_object(
                       'id', o.id, 'displayNumber', app._doc_display_number('sales_order', o.year, o.number), 'status', o.status,
                       'customerId', o.customer_id, 'customerName', c.name, 'orderDate', o.order_date,
                       'ttcCentimes', o.ttc_centimes, 'quoteId', o.quote_id) AS j
                FROM public.sales_orders o
                JOIN public.customers c ON c.company_id = o.company_id AND c.id = o.customer_id
               WHERE o.company_id = app.current_company_id() AND o.customer_id = ANY (app._rep_customer_ids())
               ORDER BY o.created_at DESC, o.id
               LIMIT 200) x), '[]'::json);
  END
  $$;
ALTER FUNCTION app.rep_orders() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_orders() TO app_user;

-- sales.own. One in-scope quote with its lines (no cost, no margin); out of scope / unknown -> NULL.
CREATE FUNCTION app.rep_quote(p_quote uuid) RETURNS json
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sales.own');
    RETURN (
      SELECT json_build_object(
               'id', q.id, 'displayNumber', app._doc_display_number('quote', q.year, q.number), 'status', q.status,
               'customerId', q.customer_id, 'customerName', c.name, 'quoteDate', q.quote_date, 'pricesIncludeVat', q.prices_include_vat,
               'htCentimes', q.ht_centimes, 'vatCentimes', q.vat_centimes, 'ttcCentimes', q.ttc_centimes,
               'source', q.source, 'createdAt', q.created_at, 'deviceAt', q.device_at,
               'submittedAt', q.submitted_at, 'submittedDeviceAt', q.submitted_device_at,
               'lines', coalesce((
                 SELECT json_agg(json_build_object(
                          'position', l.position, 'itemId', l.item_id, 'description', l.description, 'unitId', l.unit_id,
                          'qty', l.qty::text, 'unitPriceCentimes', l.unit_price_centimes, 'vatRateBp', l.vat_rate_bp,
                          'ttcCentimes', l.ttc_centimes, 'listPriceCentimes', l.list_price_centimes, 'discountBp', l.discount_bp)
                        ORDER BY l.position)
                   FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id), '[]'::json))
        FROM public.quotes q
        JOIN public.customers c ON c.company_id = q.company_id AND c.id = q.customer_id
       WHERE q.company_id = app.current_company_id() AND q.id = p_quote AND q.customer_id = ANY (app._rep_customer_ids()));
  END
  $$;
ALTER FUNCTION app.rep_quote(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_quote(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_quote(uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 7. Rep writes (sales.own; wrappers on the 0028 / 0089 internals, header 5)
-- ---------------------------------------------------------------------------------------------

-- Internal: the rep's draft quote, locked; refuses out of scope / unknown (not_found), not a rep draft
-- still open (already_decided).
CREATE FUNCTION app._rep_draft(p_quote uuid) RETURNS public.quotes
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    SELECT * INTO q FROM public.quotes x WHERE x.company_id = app.current_company_id() AND x.id = p_quote FOR UPDATE;
    IF NOT FOUND OR NOT app._rep_customer_ok(q.customer_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF q.status <> 'draft' OR q.source <> 'rep' OR q.submitted_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN q;
  END
  $$;
ALTER FUNCTION app._rep_draft(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._rep_draft(uuid) FROM PUBLIC;

CREATE FUNCTION app.rep_create_quote(p_customer uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('sales.own');
    IF p_customer IS NULL OR NOT app._rep_customer_ok(p_customer) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_id := app._create_quote(p_customer, p_lines, NULL, NULL);
    UPDATE public.quotes SET source = 'rep', device_at = p_device_at WHERE id = v_id;
    RETURN v_id;
  END
  $$;
ALTER FUNCTION app.rep_create_quote(uuid, jsonb, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_create_quote(uuid, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_create_quote(uuid, jsonb, timestamptz) TO app_user;

CREATE FUNCTION app.rep_update_quote(p_quote uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.own');
    q := app._rep_draft(p_quote);
    PERFORM app._json_array(p_lines);
    PERFORM app._write_quote_lines(q.id, q.prices_include_vat, p_lines);
    UPDATE public.quotes SET device_at = p_device_at WHERE id = q.id AND device_at IS DISTINCT FROM p_device_at;
    RETURN q.id;
  END
  $$;
ALTER FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) TO app_user;

-- Submit to the office: no number, the quote stays a draft. No line -> empty_document.
CREATE FUNCTION app.rep_submit_quote(p_quote uuid, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.own');
    q := app._rep_draft(p_quote);
    IF NOT EXISTS (SELECT 1 FROM public.quote_lines l WHERE l.company_id = q.company_id AND l.quote_id = q.id) THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    UPDATE public.quotes SET submitted_at = now(), submitted_by = app.current_user_id(), submitted_device_at = p_device_at
     WHERE id = q.id;
    RETURN q.id;
  END
  $$;
ALTER FUNCTION app.rep_submit_quote(uuid, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_submit_quote(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_submit_quote(uuid, timestamptz) TO app_user;

-- Replay-safe wrappers (0047 pattern): same event + same content -> the first id, nothing re-run; other
-- content or another kind -> invalid_event.
CREATE FUNCTION app.rep_create_quote_once(p_event uuid, p_customer uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_customer, p_lines, p_device_at)::text);
    v := app._event_begin(p_event, 'rep_quote_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_create_quote(p_customer, p_lines, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_create', h, v);
  END
  $$;
CREATE FUNCTION app.rep_update_quote_once(p_event uuid, p_quote uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_quote, p_lines, p_device_at)::text);
    v := app._event_begin(p_event, 'rep_quote_update', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_update_quote(p_quote, p_lines, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_update', h, v);
  END
  $$;
CREATE FUNCTION app.rep_submit_quote_once(p_event uuid, p_quote uuid, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.own');
    h := md5(jsonb_build_array(p_quote, p_device_at)::text);
    v := app._event_begin(p_event, 'rep_quote_submit', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.rep_submit_quote(p_quote, p_device_at);
    RETURN app._event_end(p_event, 'rep_quote_submit', h, v);
  END
  $$;
ALTER FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_create_quote_once(uuid, uuid, jsonb, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.rep_update_quote_once(uuid, uuid, jsonb, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.rep_submit_quote_once(uuid, uuid, timestamptz) TO app_user;
