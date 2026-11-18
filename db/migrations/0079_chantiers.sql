-- 0079: chantiers (building sites), slice C1 of docs/superpowers/plans/2026-11-18-plan-construction.md §4.
-- REVIEW STOP: a new row rule (a site chief sees only his sites) and a stock location tied to a project.
--
-- A chantier IS a project (decision C-1): one row in `chantiers` (project id = primary key) holds what
-- a site adds. Number, lifecycle, frozen budget, Bilan, chatter of the project stay the project's.
--
-- 1. Permissions (owners hold every code; admin template gets all four; existing companies: owners
--    only until the CEO ticks them, rule of 0012):
--      sites.view           open Chantiers; see the sites you are a MEMBER of
--      sites.view_all       see every site (+ sites.view)
--      sites.manage         create / edit sites, lots, members, refuse requests (+ sites.view_all)
--      site_requests.draft  ask for materials from a site (shop-safe: a site phone may hold it)
--    Achats template: sites.view + sites.view_all (orders from site requests; no money on a site).
--    New template role chef_chantier "Chef de chantier" (own login, not draft-only): sites.view,
--    site_requests.draft, purchases.draft, expenses.draft, stock.view_movements. No price, no cost, no
--    pay. Added to every company (new ones by app.create_template_roles, existing ones now; a role
--    already called "Chef de chantier" is left alone, rule of 0036).
-- 2. THE ROW RULE: app.can_see_site(project) = owner OR sites.view_all OR a row in chantier_members
--    for (project, caller). Every site table (chantiers, project_lots, project_cost_lots,
--    chantier_members, site_requests, site_request_lines; later logs, pointage) is read under RLS with
--    it. projects themselves stay readable by every member, as before. A non-member (other site's
--    chief) reads nothing of the site: no row, every write -> not_found. A site chief never reads a
--    price, a cost or a day rate: project_lots.planned_amount_centimes is not granted (read through
--    app.lot_planned_amount: costs.view). project_cost_lots (ids only, no amount) is read with
--    costs.view or sites.manage.
-- 3. Site store = a location of kind 'site' tied to the project (decision C-5): locations.project_id,
--    locations.site_mode ('suivi' | 'direct'), kind 'site' <=> project set <=> mode set (CHECK), at
--    most one site location per project (unique index), never the default warehouse (0005 CHECK
--    is_default -> warehouse). app_user may no longer INSERT the two new columns (column grants), so
--    a site location is made only by app.create_chantier_once; save_location still refuses kind
--    'site' and cannot turn a site store into another kind (CHECK).
--    Mode 'direct' (bulk materials, the recommended default): an AFTER INSERT trigger on
--    stock_movements turns every 'receipt' row INTO a direct site store into the receipt AND its use
--    in the same transaction: one 'issue_production' row, same quantity, same location / batch, value
--    = the receipt row's value (the receipt price, not the CMUP: the item's totals come back exactly
--    to what they were), project = the site's project, source 'site_direct' -> the receipt row. Any
--    receipt path is covered (receipts.post, a supplier bill received at the site). A closed /
--    cancelled project refuses the receipt (project_closed): both rows or none.
--      Cancel a receipt received into a direct store: refused (insufficient_stock: the material is
--      used) until its 'site_direct' row is reversed with stock.reverse (stock.correct); then the
--      receipt cancels as any other. 'site_direct' is NOT a system source type, on purpose.
--      A later price change on the supplier bill (0026): the difference is a revaluation of the
--      ITEM (value only, no project) when the item still has stock somewhere, else only stored;
--      the project keeps the receipt price. Same as for any material already issued.
-- 4. Drive: system folder key 'chantiers' (made at the first chantier, never for a workshop).
--    app.create_chantier_once files the site under Chantiers / <year> / <year>-<n°> <name> with the six
--    sub-folders 1 Contrat, 2 Plans, 3 Situations, 4 Sous-traitants, 5 Journal et photos, 6 Réception
--    (folder_create lines in drive_events). No folder rule is set: the Drive rules apply as they are.
-- 5. Tables: chantiers, project_lots, project_cost_lots, chantier_members, site_requests,
--    site_request_lines; project_budget_lines.lot_id (allowed only before the freeze: the frozen
--    trigger of 0009 is NOT loosened). app_user has SELECT only (no write privilege on any of them):
--    every write is an app.* definer function. Audited: project_lots, chantier_members, chantiers.
-- 6. Functions (all check the permission first, then the row rule; a site the caller may not see ->
--    not_found, never forbidden_role, so a stranger learns nothing):
--      app.create_chantier_once(event, project | new project name + photo, details, mode, lots[])
--      app.update_chantier(project, details)              sites.manage
--      app.set_chantier_members(project, members)         sites.manage (replace the list)
--      app.chantier_progress(project)                     physical bp from the lots' typed progress
--                                                         weighted by planned amount (equal weights
--                                                         if any lot has none); financial bp NULL
--                                                         (contracts, 0070 / 0071, not built yet)
--      app.save_project_lot(project, lot)                 sites.manage; planned amount + costs.view
--      app.set_lot_progress(lot, bp)                      sites.manage, or a member 'chef' / 'conducteur'
--      app.lot_planned_amount(lot)                        costs.view, else NULL
--      app.assign_cost_lot(project, source type, id, lot) sites.manage; tags a cost row of
--                                                         that project (stock movement, supplier bill
--                                                         line, expense); NULL lot = untag. Never
--                                                         touches the cost row ('timesheet_line'
--                                                         waits for PJ1: not_found)
--      app.draft_site_request_once(event, project, needed on, note, lines)   site_requests.draft
--      app.refuse_site_request(request, note)             sites.manage
--      app.site_request_to_po_once(event, request, supplier, lines, expected) purchases.manage
--      app.site_request_to_transfer_once(event, request, from, lines)        stock.post (transfers to
--                                                         the site store)
--      app.site_stock_use_once(event, project, item, batch, qty)   stock.post: issue out of the site
--                                                         store with the project (the existing
--                                                         posting, CMUP, source 'site_use')
--      app.site_stock_count_once(event, project, item, batch, counted)  stock.post: an adjustment of
--                                                         (counted - level) with the project
--    THE SITE WALL ON STOCK: a BEFORE INSERT trigger on stock_movements refuses (not_found) any row on
--    a location of kind 'site' whose chantier the caller may not see (app.can_see_site). It covers
--    every path at once (stock.post, stock.transfer, scrap, receipts, supplier bills received there,
--    delivery notes, reversals) without restating any of them. Rows written with no user in the
--    session (migrations, admin scripts) are not checked.
--    No cost function is restated: app.project_actuals, app._post_stock_movement, app.save_employee
--    and every bill / expense function are untouched. No cost figure changes.
-- New client_events kinds (db/README.md): chantier_create, site_request, site_request_po,
-- site_request_transfer, site_stock_use, site_stock_count.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and the Chef de chantier template
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('sites.view', '{}', false),
  ('sites.view_all', '{sites.view}', false),
  ('sites.manage', '{sites.view_all}', false),
  ('site_requests.draft', '{}', true);

ALTER TABLE public.template_role_permissions DROP CONSTRAINT template_role_permissions_template_key_check;
ALTER TABLE public.template_role_permissions ADD CONSTRAINT template_role_permissions_template_key_check
  CHECK (template_key IN ('admin', 'achats', 'ventes', 'finance', 'rh', 'magasin', 'production',
                          'checker', 'worker', 'rep', 'driver', 'office', 'chef_chantier'));

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT 'admin', c FROM unnest(ARRAY['sites.view', 'sites.view_all', 'sites.manage', 'site_requests.draft']) AS c
UNION ALL
SELECT 'achats', c FROM unnest(ARRAY['sites.view', 'sites.view_all']) AS c
UNION ALL
SELECT 'chef_chantier', c FROM unnest(ARRAY['sites.view', 'site_requests.draft', 'purchases.draft', 'expenses.draft',
                                            'stock.view_movements']) AS c;

-- Same as 0036, plus the 13th template.
CREATE OR REPLACE FUNCTION app.create_template_roles(p_company_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t record;
    rid uuid;
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR t IN
      SELECT * FROM (VALUES
        (1,  'owner',         'owner',            true,  false),
        (2,  'admin',         'admin',            false, false),
        (3,  'achats',        'Achats',           false, false),
        (4,  'ventes',        'Ventes',           false, false),
        (5,  'finance',       'Finance',          false, false),
        (6,  'rh',            'RH',               false, false),
        (7,  'magasin',       'Magasin',          false, true),
        (8,  'production',    'Production',       false, false),
        (9,  'checker',       'checker',          false, false),
        (10, 'worker',        'worker',           false, true),
        (11, 'rep',           'rep',              false, false),
        (12, 'driver',        'driver',           false, false),
        (13, 'chef_chantier', 'Chef de chantier', false, false)
      ) AS v (ord, key, name, is_owner, draft_only)
      ORDER BY ord
    LOOP
      CONTINUE WHEN EXISTS (
        SELECT 1 FROM public.company_roles r
         WHERE r.company_id = p_company_id AND (r.template_key = t.key OR lower(r.name) = lower(t.name)));
      INSERT INTO public.company_roles (company_id, name, template_key, is_owner, draft_only)
        VALUES (p_company_id, t.name, t.key, t.is_owner, t.draft_only)
        RETURNING id INTO rid;
      IF NOT t.is_owner THEN
        INSERT INTO public.role_permissions (company_id, role_id, permission_code)
          SELECT p_company_id, rid, tp.permission_code
            FROM public.template_role_permissions tp
           WHERE tp.template_key = t.key;
      END IF;
    END LOOP;
  END
  $$;

SELECT app.create_template_roles(c.id) FROM public.companies c ORDER BY c.id;

-- ---------------------------------------------------------------------------------------------
-- 2. Site store: locations of kind 'site'
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.locations
  ADD COLUMN project_id uuid,
  ADD COLUMN site_mode text CHECK (site_mode IN ('suivi', 'direct')),
  ADD CONSTRAINT locations_project_fk FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  ADD CONSTRAINT locations_site_project CHECK ((kind = 'site') = (project_id IS NOT NULL)),
  ADD CONSTRAINT locations_site_mode_kind CHECK ((kind = 'site') = (site_mode IS NOT NULL)),
  ADD CONSTRAINT locations_site_uq UNIQUE (company_id, project_id, id);
CREATE UNIQUE INDEX locations_one_site_per_project ON public.locations (company_id, project_id) WHERE project_id IS NOT NULL;

-- app_user keeps INSERT on the columns it had (0005), not on project_id / site_mode; UPDATE was
-- already column by column (kind, name, photo_path, is_default, active).
REVOKE INSERT ON public.locations FROM app_user;
GRANT INSERT (id, company_id, kind, name, photo_path, is_default, active, created_at) ON public.locations TO app_user;
GRANT SELECT ON public.locations TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Drive: the 'chantiers' system folder key
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.drive_folders DROP CONSTRAINT drive_folders_system_key_check;
ALTER TABLE public.drive_folders ADD CONSTRAINT drive_folders_system_key_check
  CHECK (system_key IN ('societe', 'ventes', 'achats', 'rh', 'projets', 'marches', 'inbox_classes', 'chantiers'));

-- ---------------------------------------------------------------------------------------------
-- 4. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.chantiers (
  project_id             uuid PRIMARY KEY,
  company_id             uuid NOT NULL REFERENCES public.companies (id),
  address                text NOT NULL DEFAULT '' CHECK (length(address) <= 300),
  city                   text NOT NULL DEFAULT '' CHECK (length(city) <= 80),
  region                 text NOT NULL DEFAULT '' CHECK (length(region) <= 80),
  latitude               numeric(9,6) CHECK (latitude BETWEEN -90 AND 90),
  longitude              numeric(9,6) CHECK (longitude BETWEEN -180 AND 180),
  client_contact         text NOT NULL DEFAULT '' CHECK (length(client_contact) <= 300),
  architect              text NOT NULL DEFAULT '' CHECK (length(architect) <= 200),
  design_office          text NOT NULL DEFAULT '' CHECK (length(design_office) <= 200),
  control_office         text NOT NULL DEFAULT '' CHECK (length(control_office) <= 200),
  safety_officer         text NOT NULL DEFAULT '' CHECK (length(safety_officer) <= 200),
  site_chief_employee_id uuid,
  site_location_id       uuid,
  drive_folder_id        uuid,
  planned_start          date,
  planned_end            date,
  progress_mode          text NOT NULL DEFAULT 'lots' CHECK (progress_mode IN ('bordereau', 'lots')),
  archived               boolean NOT NULL DEFAULT false,
  created_by             uuid NOT NULL,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, project_id),
  CHECK ((latitude IS NULL) = (longitude IS NULL)),
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, site_chief_employee_id) REFERENCES public.employees (company_id, id),
  FOREIGN KEY (company_id, project_id, site_location_id) REFERENCES public.locations (company_id, project_id, id),
  FOREIGN KEY (company_id, drive_folder_id) REFERENCES public.drive_folders (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.chantiers OWNER TO app_owner;

CREATE TABLE public.project_lots (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES public.companies (id),
  project_id              uuid NOT NULL,
  no                      integer NOT NULL CHECK (no BETWEEN 1 AND 999),
  name                    text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  position                integer NOT NULL DEFAULT 0 CHECK (position BETWEEN 0 AND 100000),
  -- costs.view only (not granted; app.lot_planned_amount).
  planned_amount_centimes bigint CHECK (planned_amount_centimes BETWEEN 0 AND 100000000000000),
  progress_bp             integer CHECK (progress_bp BETWEEN 0 AND 10000),
  progress_by             uuid,
  progress_at             timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, project_id, id),
  UNIQUE (project_id, no),
  CHECK ((progress_bp IS NULL) = (progress_at IS NULL) AND (progress_at IS NULL) = (progress_by IS NULL)),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.chantiers (company_id, project_id),
  FOREIGN KEY (company_id, progress_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX project_lots_name_uq ON public.project_lots (project_id, lower(name));
ALTER TABLE public.project_lots OWNER TO app_owner;

-- One lot per cost row. A tag, never a column on the money tables (decision C-4). project_id = the
-- project the row belonged to when tagged; costs by lot (0086) read only tags whose project still
-- equals the cost row's project.
CREATE TABLE public.project_cost_lots (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  source_type text NOT NULL CHECK (source_type IN ('stock_movement', 'supplier_invoice_line', 'expense', 'timesheet_line')),
  source_id   uuid NOT NULL,
  project_id  uuid NOT NULL,
  lot_id      uuid NOT NULL,
  assigned_by uuid NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, source_type, source_id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id, lot_id) REFERENCES public.project_lots (company_id, project_id, id),
  FOREIGN KEY (company_id, assigned_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX project_cost_lots_lot_idx ON public.project_cost_lots (company_id, lot_id);
ALTER TABLE public.project_cost_lots OWNER TO app_owner;

-- Budget lines by lot: only before the freeze (the 0009 trigger refuses any change after it).
ALTER TABLE public.project_budget_lines
  ADD COLUMN lot_id uuid,
  ADD CONSTRAINT project_budget_lines_lot_fk FOREIGN KEY (company_id, project_id, lot_id)
    REFERENCES public.project_lots (company_id, project_id, id);

CREATE TABLE public.chantier_members (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  project_id uuid NOT NULL,
  user_id    uuid NOT NULL,
  role       text NOT NULL CHECK (role IN ('chef', 'conducteur', 'magasinier', 'lecture')),
  added_by   uuid NOT NULL,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.chantiers (company_id, project_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, added_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX chantier_members_user_idx ON public.chantier_members (company_id, user_id);
ALTER TABLE public.chantier_members OWNER TO app_owner;

CREATE TABLE public.site_requests (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  project_id        uuid NOT NULL,
  number            integer NOT NULL,
  year              integer NOT NULL,
  asked_by          uuid NOT NULL,
  needed_on         date,
  status            text NOT NULL DEFAULT 'demande' CHECK (status IN ('demande', 'commande', 'transfere', 'refuse')),
  note              text NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  purchase_order_id uuid,
  transfer_ids      uuid[] NOT NULL DEFAULT '{}',
  decided_by        uuid,
  decided_at        timestamptz,
  decision_note     text CHECK (decision_note IS NULL OR (btrim(decision_note) <> '' AND length(decision_note) <= 1000)),
  client_event_id   uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, client_event_id),
  CHECK ((status = 'demande') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL)),
  CHECK ((status = 'commande') = (purchase_order_id IS NOT NULL)),
  CHECK ((status = 'transfere') = (cardinality(transfer_ids) > 0)),
  CHECK (status <> 'refuse' OR decision_note IS NOT NULL),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.chantiers (company_id, project_id),
  FOREIGN KEY (company_id, purchase_order_id) REFERENCES public.purchase_orders (company_id, id),
  FOREIGN KEY (company_id, asked_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX site_requests_project_idx ON public.site_requests (company_id, project_id, created_at DESC);
ALTER TABLE public.site_requests OWNER TO app_owner;

CREATE TABLE public.site_request_lines (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  request_id uuid NOT NULL,
  position   integer NOT NULL CHECK (position >= 1),
  item_id    uuid,
  text       text NOT NULL DEFAULT '' CHECK (length(text) <= 300),
  photo_path text CHECK (photo_path IS NULL OR length(photo_path) <= 300),
  qty        numeric(14,3) NOT NULL CHECK (qty > 0 AND qty < 100000000000),
  unit_id    uuid,
  UNIQUE (request_id, position),
  CHECK (item_id IS NOT NULL OR btrim(text) <> '' OR photo_path IS NOT NULL),
  FOREIGN KEY (company_id, request_id) REFERENCES public.site_requests (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id)
);
ALTER TABLE public.site_request_lines OWNER TO app_owner;

-- A request is written once; only its decision columns change, once, from 'demande'. Lines never
-- change. Every role, app_owner included.
CREATE FUNCTION app.tg_site_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'site_request_lines' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF TG_OP = 'DELETE' OR OLD.status <> 'demande'
       OR (OLD.id, OLD.company_id, OLD.project_id, OLD.number, OLD.year, OLD.asked_by, OLD.needed_on, OLD.note,
           OLD.client_event_id, OLD.created_at)
          IS DISTINCT FROM
          (NEW.id, NEW.company_id, NEW.project_id, NEW.number, NEW.year, NEW.asked_by, NEW.needed_on, NEW.note,
           NEW.client_event_id, NEW.created_at) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER site_requests_guard BEFORE UPDATE OR DELETE ON public.site_requests
  FOR EACH ROW EXECUTE FUNCTION app.tg_site_request_guard();
CREATE TRIGGER site_request_lines_guard BEFORE UPDATE OR DELETE ON public.site_request_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_site_request_guard();
ALTER FUNCTION app.tg_site_request_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_site_request_guard() FROM PUBLIC;

-- Audit (AUDITED_TABLES in db/test/audit.test.ts): the site, its lots (planned amounts) and its
-- members (who may see the site).
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.chantiers
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('project_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.project_lots
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.chantier_members
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('project_id', 'user_id');

-- ---------------------------------------------------------------------------------------------
-- 5. The row rule
-- ---------------------------------------------------------------------------------------------

-- Owner, sites.view_all, or a member of that chantier. A project that is not a chantier, or another
-- company's -> false.
CREATE FUNCTION app.can_see_site(p_project uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.current_company_id() IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.chantiers c WHERE c.company_id = app.current_company_id() AND c.project_id = p_project)
       AND (app.is_owner()
            OR app.has_permission('sites.view_all')
            OR EXISTS (SELECT 1 FROM public.chantier_members m
                        WHERE m.company_id = app.current_company_id() AND m.project_id = p_project
                          AND m.user_id = app.current_user_id()))
  $$;
ALTER FUNCTION app.can_see_site(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.can_see_site(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.can_see_site(uuid) TO app_user;

-- Internal: not_found unless the caller may see the site.
CREATE FUNCTION app._require_site(p_project uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_project IS NULL OR NOT app.can_see_site(p_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_site(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_site(uuid) FROM PUBLIC;

ALTER TABLE public.chantiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_cost_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chantier_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.site_request_lines ENABLE ROW LEVEL SECURITY;

CREATE POLICY chantiers_select ON public.chantiers FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY project_lots_select ON public.project_lots FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY project_cost_lots_select ON public.project_cost_lots FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('costs.view')) OR (SELECT app.has_permission('sites.manage')))
         AND app.can_see_site(project_id));
CREATE POLICY chantier_members_select ON public.chantier_members FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY site_requests_select ON public.site_requests FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND app.can_see_site(project_id));
CREATE POLICY site_request_lines_select ON public.site_request_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.site_requests r WHERE r.company_id = site_request_lines.company_id AND r.id = site_request_lines.request_id));

GRANT SELECT ON public.chantiers, public.project_cost_lots, public.chantier_members, public.site_requests, public.site_request_lines
  TO app_user;
GRANT SELECT (id, company_id, project_id, no, name, position, progress_bp, progress_by, progress_at) ON public.project_lots TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 6. Site, members, lots
-- ---------------------------------------------------------------------------------------------

-- Internal: the detail keys of create / update. Text keys: null or '' -> ''. Returns nothing; writes
-- the row in place (the row exists).
CREATE FUNCTION app._chantier_apply(p_project uuid, p jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_lat numeric;
    v_lon numeric;
  BEGIN
    PERFORM app._json_keys(p, ARRAY['address', 'city', 'region', 'latitude', 'longitude', 'client_contact', 'architect',
                                    'design_office', 'control_office', 'safety_officer', 'site_chief_employee_id',
                                    'planned_start', 'planned_end', 'progress_mode', 'archived', 'site_mode']);
    IF (p ? 'latitude') <> (p ? 'longitude') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_lat := app._j_num(p, 'latitude');
    v_lon := app._j_num(p, 'longitude');
    IF (p ? 'progress_mode' AND coalesce(app._j_text(p, 'progress_mode'), '') NOT IN ('bordereau', 'lots'))
       OR (p ? 'archived' AND app._j_bool(p, 'archived') IS NULL)
       OR (p ? 'site_mode' AND coalesce(app._j_text(p, 'site_mode'), '') NOT IN ('suivi', 'direct')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p ? 'site_chief_employee_id' AND app._j_uuid(p, 'site_chief_employee_id') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.employees e WHERE e.company_id = c AND e.id = app._j_uuid(p, 'site_chief_employee_id')) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      UPDATE public.chantiers x SET
        address                = CASE WHEN p ? 'address' THEN coalesce(app._j_text(p, 'address'), '') ELSE x.address END,
        city                   = CASE WHEN p ? 'city' THEN coalesce(app._j_text(p, 'city'), '') ELSE x.city END,
        region                 = CASE WHEN p ? 'region' THEN coalesce(app._j_text(p, 'region'), '') ELSE x.region END,
        latitude               = CASE WHEN p ? 'latitude' THEN v_lat ELSE x.latitude END,
        longitude              = CASE WHEN p ? 'longitude' THEN v_lon ELSE x.longitude END,
        client_contact         = CASE WHEN p ? 'client_contact' THEN coalesce(app._j_text(p, 'client_contact'), '') ELSE x.client_contact END,
        architect              = CASE WHEN p ? 'architect' THEN coalesce(app._j_text(p, 'architect'), '') ELSE x.architect END,
        design_office          = CASE WHEN p ? 'design_office' THEN coalesce(app._j_text(p, 'design_office'), '') ELSE x.design_office END,
        control_office         = CASE WHEN p ? 'control_office' THEN coalesce(app._j_text(p, 'control_office'), '') ELSE x.control_office END,
        safety_officer         = CASE WHEN p ? 'safety_officer' THEN coalesce(app._j_text(p, 'safety_officer'), '') ELSE x.safety_officer END,
        site_chief_employee_id = CASE WHEN p ? 'site_chief_employee_id' THEN app._j_uuid(p, 'site_chief_employee_id') ELSE x.site_chief_employee_id END,
        planned_start          = CASE WHEN p ? 'planned_start' THEN app._j_date(p, 'planned_start') ELSE x.planned_start END,
        planned_end            = CASE WHEN p ? 'planned_end' THEN app._j_date(p, 'planned_end') ELSE x.planned_end END,
        progress_mode          = CASE WHEN p ? 'progress_mode' THEN app._j_text(p, 'progress_mode') ELSE x.progress_mode END,
        archived               = CASE WHEN p ? 'archived' THEN app._j_bool(p, 'archived') ELSE x.archived END,
        updated_at             = now()
       WHERE x.company_id = c AND x.project_id = p_project;
      IF p ? 'site_mode' THEN
        UPDATE public.locations l SET site_mode = app._j_text(p, 'site_mode')
         WHERE l.company_id = c AND l.project_id = p_project AND l.kind = 'site';
      END IF;
    EXCEPTION WHEN check_violation OR numeric_value_out_of_range THEN
      RAISE EXCEPTION 'invalid_event';
    END;
  END
  $$;
ALTER FUNCTION app._chantier_apply(uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._chantier_apply(uuid, jsonb) FROM PUBLIC;

-- Internal: a folder under p_parent named p_name (an existing, not archived one is reused), with its
-- folder_create log line when made.
CREATE FUNCTION app._site_folder(p_parent uuid, p_name text, p_position integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v uuid;
  BEGIN
    INSERT INTO public.drive_folders (company_id, parent_id, name, position, created_by)
    VALUES (c, p_parent, p_name, p_position, app.current_user_id())
    ON CONFLICT (company_id, coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid), lower(name)) WHERE NOT archived
    DO NOTHING
    RETURNING id INTO v;
    IF v IS NOT NULL THEN
      INSERT INTO public.drive_events (company_id, user_id, action, folder_id, detail)
      VALUES (c, app.current_user_id(), 'folder_create', v, jsonb_build_object('name', p_name, 'by', 'chantier'));
      RETURN v;
    END IF;
    SELECT f.id INTO v FROM public.drive_folders f
     WHERE f.company_id = c AND f.parent_id = p_parent AND lower(f.name) = lower(p_name) AND NOT f.archived;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._site_folder(uuid, text, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._site_folder(uuid, text, integer) FROM PUBLIC;

-- sites.manage. A chantier on an existing open project (p_project_id), or on a new project made here
-- (p_project_id NULL: p_new_name + p_new_photo, app.create_project -> projects.manage too; photo NULL
-- -> 'placeholder:web'). Makes the site store (kind 'site', mode p_site_mode, 'direct' by default),
-- the Drive folders, the lots of p_lots (numbered 1..n in that order; NULL / empty = none). The
-- creator is NOT made a member (owners and sites.view_all holders see every site anyway).
-- Project closed / cancelled -> project_closed; already a chantier -> invalid_transition.
CREATE FUNCTION app.create_chantier_once(p_event uuid, p_project_id uuid, p_new_name text, p_new_photo text, p_details jsonb,
                                         p_site_mode text, p_lots text[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_project uuid := p_project_id;
    v_status app.project_status;
    v_year integer;
    v_number integer;
    v_name text;
    v_label text;
    v_location uuid;
    v_root uuid;
    v_year_folder uuid;
    v_site_folder uuid;
    v_lot text;
    v_no integer := 0;
    v_sub record;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project_id, p_new_name, p_new_photo, coalesce(p_details, '{}'::jsonb), p_site_mode, p_lots)::text);
    v := app._event_begin(p_event, 'chantier_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF coalesce(p_site_mode, 'direct') NOT IN ('suivi', 'direct') OR (p_details IS NOT NULL AND p_details ? 'site_mode') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_lots IS NOT NULL AND (cardinality(p_lots) > 50
       OR EXISTS (SELECT 1 FROM unnest(p_lots) x WHERE x IS NULL OR btrim(x) = '' OR length(btrim(x)) > 120)
       OR (SELECT count(DISTINCT lower(btrim(x))) FROM unnest(p_lots) x) <> cardinality(p_lots)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF v_project IS NULL THEN
      IF p_new_name IS NULL OR btrim(p_new_name) = '' OR length(btrim(p_new_name)) > 120
         OR (p_new_photo IS NOT NULL AND p_new_photo !~ '^file:[0-9a-fA-F-]{36}$') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_project := app.create_project(btrim(p_new_name), coalesce(p_new_photo, 'placeholder:web'));
    ELSIF p_new_name IS NOT NULL OR p_new_photo IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    SELECT p.status, p.year, p.number, p.name INTO v_status, v_year, v_number, v_name
      FROM public.projects p WHERE p.company_id = c AND p.id = v_project FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status IN ('closed', 'cancelled') THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.chantiers x WHERE x.company_id = c AND x.project_id = v_project) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_label := format('%s-%s %s', v_year, lpad(v_number::text, 4, '0'), btrim(v_name));

    INSERT INTO public.locations (company_id, kind, name, project_id, site_mode)
    VALUES (c, 'site', left('Chantier ' || v_label, 80), v_project, coalesce(p_site_mode, 'direct'))
    RETURNING id INTO v_location;

    -- Drive: Chantiers (system, made once per company) / <year> / <label> / six sub-folders.
    INSERT INTO public.drive_folders (company_id, name, position, system_key, created_by)
    VALUES (c, 'Chantiers', 80, 'chantiers', app.current_user_id())
    ON CONFLICT (company_id, system_key) WHERE system_key IS NOT NULL DO NOTHING
    RETURNING id INTO v_root;
    IF v_root IS NOT NULL THEN
      INSERT INTO public.drive_events (company_id, user_id, action, folder_id, detail)
      VALUES (c, app.current_user_id(), 'folder_create', v_root, jsonb_build_object('name', 'Chantiers', 'by', 'chantier'));
    ELSE
      SELECT f.id INTO v_root FROM public.drive_folders f WHERE f.company_id = c AND f.system_key = 'chantiers';
    END IF;
    v_year_folder := app._site_folder(v_root, v_year::text, v_year);
    BEGIN
      v_site_folder := app._site_folder(v_year_folder, left(v_label, 120), v_number);
    EXCEPTION WHEN check_violation THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    FOR v_sub IN
      SELECT * FROM (VALUES (1, '1 Contrat'), (2, '2 Plans'), (3, '3 Situations'), (4, '4 Sous-traitants'),
                            (5, '5 Journal et photos'), (6, '6 Réception')) AS s (pos, name)
      ORDER BY pos
    LOOP
      PERFORM app._site_folder(v_site_folder, v_sub.name, v_sub.pos);
    END LOOP;

    INSERT INTO public.chantiers (project_id, company_id, site_location_id, drive_folder_id, created_by)
    VALUES (v_project, c, v_location, v_site_folder, app.current_user_id());
    PERFORM app._chantier_apply(v_project, coalesce(p_details, '{}'::jsonb));

    IF p_lots IS NOT NULL THEN
      FOREACH v_lot IN ARRAY p_lots LOOP
        v_no := v_no + 1;
        INSERT INTO public.project_lots (company_id, project_id, no, name, position)
        VALUES (c, v_project, v_no, btrim(v_lot), v_no * 10);
      END LOOP;
    END IF;
    RETURN app._event_end(p_event, 'chantier_create', h, v_project);
  END
  $$;

-- sites.manage. Changed keys only (see app._chantier_apply); 'site_mode' changes the site store's mode.
CREATE FUNCTION app.update_chantier(p_project uuid, p_details jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    PERFORM 1 FROM public.chantiers x WHERE x.company_id = app.current_company_id() AND x.project_id = p_project FOR UPDATE;
    PERFORM app._chantier_apply(p_project, p_details);
  END
  $$;

-- sites.manage. Replaces the members: [{ user_id, role }]. A user of another company / unknown ->
-- not_found; twice the same user or a bad role -> invalid_event. Unchanged rows are not rewritten
-- (one audit line per real change).
CREATE FUNCTION app.set_chantier_members(p_project uuid, p_members jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    m jsonb;
    v_user uuid;
    v_role text;
    v_users uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    c := app.current_company_id();
    PERFORM app._json_array(p_members);
    IF jsonb_array_length(p_members) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM 1 FROM public.chantiers x WHERE x.company_id = c AND x.project_id = p_project FOR UPDATE;
    FOR m IN SELECT e FROM jsonb_array_elements(p_members) AS e LOOP
      PERFORM app._json_keys(m, ARRAY['user_id', 'role']);
      v_user := app._j_uuid(m, 'user_id');
      v_role := app._j_text(m, 'role');
      IF v_user IS NULL OR v_role IS NULL OR v_role NOT IN ('chef', 'conducteur', 'magasinier', 'lecture') OR v_user = ANY (v_users) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public.memberships x WHERE x.company_id = c AND x.user_id = v_user) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_users := v_users || v_user;
      INSERT INTO public.chantier_members (company_id, project_id, user_id, role, added_by)
      VALUES (c, p_project, v_user, v_role, app.current_user_id())
      ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role
        WHERE public.chantier_members.role IS DISTINCT FROM EXCLUDED.role;
    END LOOP;
    DELETE FROM public.chantier_members x WHERE x.company_id = c AND x.project_id = p_project AND NOT (x.user_id = ANY (v_users));
  END
  $$;

-- sites.manage. One lot: { id | null, name, position, planned_amount_centimes }. A new lot takes the
-- next number. planned_amount_centimes (key present) needs costs.view, else forbidden_role and
-- nothing is saved. Same name twice in a site -> code_taken.
CREATE FUNCTION app.save_project_lot(p_project uuid, p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_id uuid;
    v_amount bigint;
    v_pos integer;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    c := app.current_company_id();
    PERFORM app._json_keys(p, ARRAY['id', 'name', 'position', 'planned_amount_centimes']);
    IF p ? 'planned_amount_centimes' THEN
      PERFORM app.require_permission('costs.view');
      v_amount := app._j_bigint(p, 'planned_amount_centimes');
    END IF;
    v_id := app._j_uuid(p, 'id');
    v_pos := app._j_int(p, 'position');
    PERFORM 1 FROM public.chantiers x WHERE x.company_id = c AND x.project_id = p_project FOR UPDATE;
    BEGIN
      IF v_id IS NULL THEN
        INSERT INTO public.project_lots (company_id, project_id, no, name, position, planned_amount_centimes)
        VALUES (c, p_project,
                (SELECT coalesce(max(l.no), 0) + 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project),
                app._j_required_text(p, 'name', 120),
                coalesce(v_pos, (SELECT coalesce(max(l.position), 0) + 10 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project)),
                v_amount)
        RETURNING id INTO v_id;
      ELSE
        UPDATE public.project_lots l SET
          name                    = CASE WHEN p ? 'name' THEN app._j_required_text(p, 'name', 120) ELSE l.name END,
          position                = CASE WHEN p ? 'position' THEN coalesce(v_pos, l.position) ELSE l.position END,
          planned_amount_centimes = CASE WHEN p ? 'planned_amount_centimes' THEN v_amount ELSE l.planned_amount_centimes END
         WHERE l.company_id = c AND l.project_id = p_project AND l.id = v_id;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION
      WHEN unique_violation THEN RAISE EXCEPTION 'code_taken';
      WHEN check_violation THEN RAISE EXCEPTION 'invalid_event';
    END;
    RETURN v_id;
  END
  $$;

-- Typed physical progress of one lot, 0..10000 bp. sites.manage, or (sites.view and) a member of
-- that site with the role chef or conducteur; else forbidden_role. Lot not visible -> not_found.
CREATE FUNCTION app.set_lot_progress(p_lot uuid, p_progress_bp integer) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_project uuid;
  BEGIN
    PERFORM app.require_permission('sites.view');
    SELECT l.project_id INTO v_project FROM public.project_lots l WHERE l.company_id = c AND l.id = p_lot;
    PERFORM app._require_site(v_project);
    IF NOT app.has_permission('sites.manage') AND NOT EXISTS (
         SELECT 1 FROM public.chantier_members m
          WHERE m.company_id = c AND m.project_id = v_project AND m.user_id = app.current_user_id()
            AND m.role IN ('chef', 'conducteur')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_progress_bp IS NULL OR p_progress_bp < 0 OR p_progress_bp > 10000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.project_lots l
       SET progress_bp = p_progress_bp, progress_by = app.current_user_id(), progress_at = now()
     WHERE l.company_id = c AND l.id = p_lot;
  END
  $$;

-- costs.view AND the row rule, else NULL (never 0).
CREATE FUNCTION app.lot_planned_amount(p_lot uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT l.planned_amount_centimes
      FROM public.project_lots l
     WHERE l.company_id = app.current_company_id() AND l.id = p_lot
       AND app.has_permission('costs.view') AND app.can_see_site(l.project_id)
  $$;

-- Physical progress (bp): the lots' typed progress weighted by their planned amount (a lot without
-- progress counts 0); equal weights when a lot has no planned amount or all are 0; NULL without lots.
-- The 'bordereau' mode (attachement quantities x contract prices) needs the contract tables (0070 /
-- 0071, not built): until then it answers from the lots too, physical_source says which.
-- Financial progress (last approved situation / contract amount): NULL until 0071.
CREATE FUNCTION app.chantier_progress(p_project uuid)
  RETURNS TABLE (physical_bp integer, financial_bp integer, physical_source text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_n integer;
    v_all_weighted boolean;
    v_sum numeric;
  BEGIN
    PERFORM app.require_permission('sites.view');
    PERFORM app._require_site(p_project);
    SELECT count(*), bool_and(l.planned_amount_centimes IS NOT NULL), sum(l.planned_amount_centimes)
      INTO v_n, v_all_weighted, v_sum
      FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project;
    IF v_n = 0 THEN
      RETURN QUERY SELECT NULL::integer, NULL::integer, NULL::text;
      RETURN;
    END IF;
    IF v_all_weighted AND v_sum > 0 THEN
      RETURN QUERY
        SELECT round(sum(coalesce(l.progress_bp, 0)::numeric * l.planned_amount_centimes) / v_sum)::integer, NULL::integer, 'lots'::text
          FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project;
    ELSE
      RETURN QUERY
        SELECT round(avg(coalesce(l.progress_bp, 0)::numeric))::integer, NULL::integer, 'lots'::text
          FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project;
    END IF;
  END
  $$;

-- sites.manage. Tags one cost row of the project with a lot of the same project (NULL = untag, back
-- to "non affecté"). The row must carry that project today. Never writes the cost row and never
-- returns an amount (a tag holds ids only; costs by lot are C8's, costs.view).
CREATE FUNCTION app.assign_cost_lot(p_project uuid, p_source_type text, p_source_id uuid, p_lot uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_ok boolean;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    PERFORM app._require_site(p_project);
    c := app.current_company_id();
    IF p_source_type IS NULL OR p_source_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_ok := CASE p_source_type
      WHEN 'stock_movement' THEN EXISTS (
        SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = p_source_id AND m.project_id = p_project)
      WHEN 'supplier_invoice_line' THEN EXISTS (
        SELECT 1 FROM public.supplier_invoice_lines l WHERE l.company_id = c AND l.id = p_source_id AND l.project_id = p_project)
      WHEN 'expense' THEN EXISTS (
        SELECT 1 FROM public.expenses e WHERE e.company_id = c AND e.id = p_source_id AND e.project_id = p_project)
      -- 'timesheet_line': PJ1 (0066) is not built.
      ELSE false END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_lot IS NULL THEN
      DELETE FROM public.project_cost_lots x WHERE x.company_id = c AND x.source_type = p_source_type AND x.source_id = p_source_id;
      RETURN;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.project_lots l WHERE l.company_id = c AND l.project_id = p_project AND l.id = p_lot) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.project_cost_lots (company_id, source_type, source_id, project_id, lot_id, assigned_by)
    VALUES (c, p_source_type, p_source_id, p_project, p_lot, app.current_user_id())
    ON CONFLICT (company_id, source_type, source_id)
    DO UPDATE SET project_id = EXCLUDED.project_id, lot_id = EXCLUDED.lot_id, assigned_by = EXCLUDED.assigned_by, assigned_at = now();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Material requests from a site
-- ---------------------------------------------------------------------------------------------

-- site_requests.draft + the row rule (a member of the site; the site phone's shop account can be a
-- member). Lines: [{ item_id, text, photo_path, qty, unit_id }] (1..100; an item, a text or a photo
-- each). Project closed / cancelled or site archived -> project_closed. Number 'site_request' per
-- year (Casablanca today).
CREATE FUNCTION app.draft_site_request_once(p_event uuid, p_project uuid, p_needed_on date, p_note text, p_lines jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    l jsonb;
    pos integer := 0;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_year integer;
    v_archived boolean;
  BEGIN
    PERFORM app.require_permission('site_requests.draft');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_needed_on, p_note, p_lines)::text);
    v := app._event_begin(p_event, 'site_request', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._require_site(p_project);
    PERFORM app._require_open_project(p_project);
    SELECT x.archived INTO v_archived FROM public.chantiers x WHERE x.company_id = c AND x.project_id = p_project;
    IF v_archived THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 OR length(coalesce(p_note, '')) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_year := extract(year FROM app.today())::integer;
    INSERT INTO public.site_requests (company_id, project_id, number, year, asked_by, needed_on, note, client_event_id)
    VALUES (c, p_project, app.next_document_number(c, 'site_request', v_year), v_year, app.current_user_id(), p_needed_on,
            coalesce(btrim(p_note), ''), p_event)
    RETURNING id INTO v;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      PERFORM app._json_keys(l, ARRAY['item_id', 'text', 'photo_path', 'qty', 'unit_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      IF v_qty IS NULL OR v_qty <= 0 OR v_qty >= 100000000000 THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      IF (v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = v_item))
         OR (v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = c AND u.id = v_unit)) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      BEGIN
        INSERT INTO public.site_request_lines (company_id, request_id, position, item_id, text, photo_path, qty, unit_id)
        VALUES (c, v, pos, v_item, coalesce(app._j_text(l, 'text'), ''), app._j_photo(l, 'photo_path', false), v_qty, v_unit);
      EXCEPTION WHEN check_violation THEN
        RAISE EXCEPTION 'invalid_event';
      END;
    END LOOP;
    RETURN app._event_end(p_event, 'site_request', h, v);
  END
  $$;

-- Internal: the request row locked, visible to the caller and still 'demande'.
CREATE FUNCTION app._open_site_request(p_request uuid) RETURNS public.site_requests
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.site_requests;
  BEGIN
    SELECT * INTO r FROM public.site_requests x WHERE x.company_id = app.current_company_id() AND x.id = p_request FOR UPDATE;
    IF NOT FOUND OR NOT app.can_see_site(r.project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'demande' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    RETURN r;
  END
  $$;
ALTER FUNCTION app._open_site_request(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._open_site_request(uuid) FROM PUBLIC;

-- Internal: project closed / cancelled or site archived -> project_closed.
CREATE FUNCTION app._require_open_site(p_project uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._require_open_project(p_project);
    IF EXISTS (SELECT 1 FROM public.chantiers x WHERE x.company_id = app.current_company_id() AND x.project_id = p_project AND x.archived) THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_open_site(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._require_open_site(uuid) FROM PUBLIC;

-- sites.manage. demande -> refuse, with a reason (blank -> invalid_event).
CREATE FUNCTION app.refuse_site_request(p_request uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.site_requests;
  BEGIN
    PERFORM app.require_permission('sites.manage');
    r := app._open_site_request(p_request);
    IF p_note IS NULL OR btrim(p_note) = '' OR length(btrim(p_note)) > 1000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.site_requests x
       SET status = 'refuse', decision_note = btrim(p_note), decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = r.id;
  END
  $$;

-- purchases.manage. demande -> commande: a draft purchase order (app.create_purchase_order: lines as
-- there, priced by the office) expected on p_expected (default: the request's needed_on). The receipt
-- picks the site store as its location (receipts.draft). Returns the purchase order id.
CREATE FUNCTION app.site_request_to_po_once(p_event uuid, p_request uuid, p_supplier uuid, p_lines jsonb, p_expected date) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text;
    v uuid;
    r public.site_requests;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    h := md5(jsonb_build_array(p_request, p_supplier, p_lines, p_expected)::text);
    v := app._event_begin(p_event, 'site_request_po', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._open_site_request(p_request);
    PERFORM app._require_open_site(r.project_id);
    v := app.create_purchase_order(p_supplier, p_lines, coalesce(p_expected, r.needed_on));
    UPDATE public.site_requests x
       SET status = 'commande', purchase_order_id = v, decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = r.id;
    RETURN app._event_end(p_event, 'site_request_po', h, v);
  END
  $$;

-- stock.post. demande -> transfere: one app.transfer_stock per line [{ item_id, batch_id, qty_base }]
-- from p_from to the site store (1..100 lines). Returns the request id.
CREATE FUNCTION app.site_request_to_transfer_once(p_event uuid, p_request uuid, p_from uuid, p_lines jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.site_requests;
    l jsonb;
    v_site uuid;
    v_ids uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_request, p_from, p_lines)::text);
    v := app._event_begin(p_event, 'site_request_transfer', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._open_site_request(p_request);
    PERFORM app._require_open_site(r.project_id);
    SELECT x.site_location_id INTO v_site FROM public.chantiers x WHERE x.company_id = c AND x.project_id = r.project_id;
    IF v_site IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) < 1 OR jsonb_array_length(p_lines) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      PERFORM app._json_keys(l, ARRAY['item_id', 'batch_id', 'qty_base']);
      v_ids := v_ids || app.transfer_stock(app._j_uuid(l, 'item_id'), p_from, v_site, app._j_uuid(l, 'batch_id'), app._j_num(l, 'qty_base'));
    END LOOP;
    UPDATE public.site_requests x
       SET status = 'transfere', transfer_ids = v_ids, decided_by = app.current_user_id(), decided_at = now()
     WHERE x.id = r.id;
    RETURN app._event_end(p_event, 'site_request_transfer', h, r.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Site store: use, count, direct mode
-- ---------------------------------------------------------------------------------------------

-- Internal: the site store of a visible chantier.
CREATE FUNCTION app._site_store(p_project uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
  BEGIN
    PERFORM app._require_site(p_project);
    SELECT x.site_location_id INTO v FROM public.chantiers x WHERE x.company_id = app.current_company_id() AND x.project_id = p_project;
    IF v IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;
ALTER FUNCTION app._site_store(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._site_store(uuid) FROM PUBLIC;

-- stock.post. Materials used on the site: the existing posting (app.post_stock_movement,
-- issue_production at CMUP, source 'site_use') out of the site store, with the project (its cost).
-- More than the store holds -> insufficient_stock; project closed -> project_closed.
CREATE FUNCTION app.site_stock_use_once(p_event uuid, p_project uuid, p_item uuid, p_batch uuid, p_qty_base numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text;
    v uuid;
    v_store uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    h := md5(jsonb_build_array(p_project, p_item, p_batch, p_qty_base::numeric(14,3))::text);
    v := app._event_begin(p_event, 'site_stock_use', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v_store := app._site_store(p_project);
    IF p_qty_base IS NULL OR p_qty_base <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v := app.post_stock_movement(p_item, v_store, p_batch, 'issue_production', p_qty_base, NULL, 'site_use', NULL, p_project);
    RETURN app._event_end(p_event, 'site_stock_use', h, v);
  END
  $$;

-- stock.post. A count in the site store: one adjustment of (counted - level) with the project
-- (less than the ledger = used / lost on the site = its cost; more = returns at CMUP). Same quantity
-- -> no movement, NULL. Locks as the posting does (company share -> item costs -> level).
CREATE FUNCTION app.site_stock_count_once(p_event uuid, p_project uuid, p_item uuid, p_batch uuid, p_counted numeric) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    v_store uuid;
    v_level numeric;
    v_diff numeric(14,3);
  BEGIN
    PERFORM app.require_permission('stock.post');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_item, p_batch, p_counted::numeric(14,3))::text);
    v := app._event_begin(p_event, 'site_stock_count', h);
    IF v IS NOT NULL THEN
      -- A count that moved nothing is stored with the store's id (result_id is NOT NULL): NULL again.
      RETURN CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = c AND m.id = v) THEN v END;
    END IF;
    v_store := app._site_store(p_project);
    IF p_counted IS NULL OR p_counted < 0 OR p_counted >= 100000000000 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = p_item) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._check_item_batch(c, p_item, p_batch);
    PERFORM 1 FROM public.companies x WHERE x.id = c FOR SHARE;
    PERFORM app._lock_item_costs(c, p_item);
    v_level := app._lock_level(c, p_item, v_store, p_batch);
    v_diff := (p_counted::numeric(14,3) - v_level)::numeric(14,3);
    IF v_diff <> 0 THEN
      v := app.post_stock_movement(p_item, v_store, p_batch, 'adjustment', v_diff, NULL, 'site_count', NULL, p_project);
    END IF;
    PERFORM app._event_end(p_event, 'site_stock_count', h, coalesce(v, v_store));
    RETURN v;
  END
  $$;

-- The site wall on every stock row (see the header). Definer: reads locations / chantier_members
-- whatever the caller may read.
CREATE FUNCTION app.tg_stock_site_wall() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_project uuid;
  BEGIN
    IF NEW.location_id IS NULL OR app.current_user_id() IS NULL THEN
      RETURN NEW;
    END IF;
    SELECT l.project_id INTO v_project FROM public.locations l
     WHERE l.company_id = NEW.company_id AND l.id = NEW.location_id AND l.kind = 'site';
    IF v_project IS NOT NULL AND NOT app.can_see_site(v_project) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER stock_movements_site_wall BEFORE INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_stock_site_wall();
ALTER FUNCTION app.tg_stock_site_wall() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_stock_site_wall() FROM PUBLIC;

-- Direct mode: a receipt row into a 'direct' site store is used at once, at its own value, by the
-- site's project, in the same transaction. Runs as the definer owner (the posting functions run so
-- too); the item cost row and the level row are already locked by the receipt's posting.
CREATE FUNCTION app.tg_site_direct_use() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_project uuid;
  BEGIN
    SELECT l.project_id INTO v_project
      FROM public.locations l
     WHERE l.company_id = NEW.company_id AND l.id = NEW.location_id AND l.kind = 'site' AND l.site_mode = 'direct';
    IF v_project IS NULL THEN
      RETURN NULL;
    END IF;
    PERFORM app._require_open_project(v_project);
    UPDATE public.stock_levels
       SET qty_base = qty_base - NEW.qty_base
     WHERE company_id = NEW.company_id AND item_id = NEW.item_id AND location_id = NEW.location_id
       AND batch_id IS NOT DISTINCT FROM NEW.batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base - NEW.qty_base,
           total_value_centimes = total_value_centimes - NEW.value_centimes
     WHERE company_id = NEW.company_id AND item_id = NEW.item_id;
    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      NEW.company_id, NEW.item_id, NEW.location_id, NEW.batch_id, 'issue_production', -NEW.qty_base, -NEW.value_centimes, 0,
      'site_direct', NEW.id, v_project, NEW.occurred_at, NEW.created_by
    );
    RETURN NULL;
  END
  $$;
CREATE TRIGGER stock_movements_site_direct AFTER INSERT ON public.stock_movements
  FOR EACH ROW WHEN (NEW.movement_type = 'receipt') EXECUTE FUNCTION app.tg_site_direct_use();
ALTER FUNCTION app.tg_site_direct_use() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_site_direct_use() FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.create_chantier_once(uuid, uuid, text, text, jsonb, text, text[]) OWNER TO app_owner;
ALTER FUNCTION app.update_chantier(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.set_chantier_members(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.save_project_lot(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.set_lot_progress(uuid, integer) OWNER TO app_owner;
ALTER FUNCTION app.lot_planned_amount(uuid) OWNER TO app_owner;
ALTER FUNCTION app.chantier_progress(uuid) OWNER TO app_owner;
ALTER FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.draft_site_request_once(uuid, uuid, date, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.refuse_site_request(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.site_request_to_po_once(uuid, uuid, uuid, jsonb, date) OWNER TO app_owner;
ALTER FUNCTION app.site_request_to_transfer_once(uuid, uuid, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.site_stock_use_once(uuid, uuid, uuid, uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.create_chantier_once(uuid, uuid, text, text, jsonb, text, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_chantier(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_chantier_members(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_project_lot(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_lot_progress(uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.lot_planned_amount(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.chantier_progress(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.draft_site_request_once(uuid, uuid, date, text, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.refuse_site_request(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.site_request_to_po_once(uuid, uuid, uuid, jsonb, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.site_request_to_transfer_once(uuid, uuid, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.site_stock_use_once(uuid, uuid, uuid, uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_chantier_once(uuid, uuid, text, text, jsonb, text, text[]) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_chantier(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_chantier_members(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_project_lot(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_lot_progress(uuid, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.lot_planned_amount(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.chantier_progress(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.assign_cost_lot(uuid, text, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.draft_site_request_once(uuid, uuid, date, text, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.refuse_site_request(uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.site_request_to_po_once(uuid, uuid, uuid, jsonb, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.site_request_to_transfer_once(uuid, uuid, uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.site_stock_use_once(uuid, uuid, uuid, uuid, numeric) TO app_user;
GRANT EXECUTE ON FUNCTION app.site_stock_count_once(uuid, uuid, uuid, uuid, numeric) TO app_user;
