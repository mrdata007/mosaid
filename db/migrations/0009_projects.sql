-- 0009: projects, budget frozen on acceptance, project actuals, project link on cost documents.
-- (Plan 2, Task 8; plan said 0008.)
--
-- Budget: app.add_estimate_to_budget copies the live estimate (app.estimate_product_lines /
-- app.estimate_product_cost, Task 7 — not recomputed here) into project_budget_lines. Acceptance sets
-- frozen_at; from then on a trigger raises budget_frozen on any insert / update / delete of budget
-- rows, for every role including app_owner. Later runs change the estimate, never a frozen budget.
--
-- Actuals (app.project_actuals):
--   materials = -sum(stock_movements.value_centimes) with that project_id (issues minus returns, at CMUP).
--   labour    = minutes x hourly cost copied on each start event (app._interval_minutes, Task 6),
--               over the project's runs, rounded per interval like app.run_step_minutes.
--   other     = 0 until Plan 3 (expenses, purchases).
--   gross margin = sale price - total cost; bp = round(margin x 10000 / sale); NULL without a sale price
--   (or a sale price of 0). Label stays "gross margin" (spec 6.13).
--
-- Project link: production_runs.project_id and stock_movements.project_id get their foreign keys
-- (company_id, project_id) -> projects, so a run or movement can never point at another company's
-- project. app.assign_run_to_project moves a run and its material-usage movements to a project
-- (the only change the stock ledger allows, see 0006).
--
-- Visibility [Ali 2026-11-17: costs and profit owner-only — overrides the plan's owner/office/checker]:
--   projects: every member reads (workers pick a job by photo); column sale_price_centimes is NOT
--             granted. View project_sale_prices: owner / office / checker (office may see sale prices).
--   project_budgets, project_budget_lines, app.project_actuals, app.project_budget_totals,
--   app.add_estimate_to_budget: owner only.
--   app.create_project, app.accept_project, app.assign_run_to_project: owner / office.
--
-- New error codes: no_estimate (product has no included run or a line has no price), invalid_amount
-- (sale price NULL or < 0).

CREATE TYPE app.project_status AS ENUM ('draft', 'accepted', 'closed', 'cancelled');
CREATE TYPE app.budget_line_kind AS ENUM ('material', 'labour', 'overhead', 'other');
ALTER TYPE app.project_status OWNER TO app_owner;
ALTER TYPE app.budget_line_kind OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.projects (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  number              integer NOT NULL,
  year                integer NOT NULL,
  name                text NOT NULL CHECK (btrim(name) <> ''),
  photo_path          text NOT NULL CHECK (btrim(photo_path) <> ''),
  status              app.project_status NOT NULL DEFAULT 'draft',
  sale_price_centimes bigint CHECK (sale_price_centimes >= 0),
  accepted_at         timestamptz,
  closed_at           timestamptz,
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.project_budgets (
  project_id                  uuid PRIMARY KEY,
  company_id                  uuid NOT NULL REFERENCES public.companies (id),
  planned_sale_price_centimes bigint CHECK (planned_sale_price_centimes >= 0),
  planned_start               date,
  planned_end                 date,
  frozen_at                   timestamptz,
  CHECK (planned_end IS NULL OR planned_start IS NULL OR planned_end >= planned_start),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id)
);
CREATE INDEX project_budgets_company_idx ON public.project_budgets (company_id);

-- planned_qty: base units (material) or minutes (labour); NULL for overhead / other.
CREATE TABLE public.project_budget_lines (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  project_id       uuid NOT NULL,
  kind             app.budget_line_kind NOT NULL,
  item_id          uuid,
  step_id          uuid,
  planned_qty      numeric(14,3),
  planned_centimes bigint NOT NULL,
  n_runs           integer CHECK (n_runs >= 0),
  CHECK (item_id IS NULL OR kind = 'material'),
  CHECK (step_id IS NULL OR kind = 'labour'),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, step_id) REFERENCES public.product_steps (company_id, id)
);
CREATE INDEX project_budget_lines_project_idx ON public.project_budget_lines (company_id, project_id);

ALTER TABLE public.projects OWNER TO app_owner;
ALTER TABLE public.project_budgets OWNER TO app_owner;
ALTER TABLE public.project_budget_lines OWNER TO app_owner;

-- Project link on the cost documents so far (test/cost-tables-meta.test.ts: COST_TABLES).
ALTER TABLE public.production_runs
  ADD CONSTRAINT production_runs_project_fk FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id);
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_project_fk FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id);
CREATE INDEX production_runs_project_idx ON public.production_runs (company_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX stock_movements_project_idx ON public.stock_movements (company_id, project_id) WHERE project_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- Frozen budget: every role, app_owner and superuser included.
-- SECURITY DEFINER so the check sees project_budgets whatever the caller may read.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_project_budgets_frozen() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.frozen_at IS NOT NULL THEN
      RAISE EXCEPTION 'budget_frozen';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE FUNCTION app.tg_project_budget_lines_frozen() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (TG_OP IN ('UPDATE', 'DELETE') AND EXISTS (
          SELECT 1 FROM public.project_budgets b WHERE b.project_id = OLD.project_id AND b.frozen_at IS NOT NULL))
       OR (TG_OP IN ('INSERT', 'UPDATE') AND EXISTS (
          SELECT 1 FROM public.project_budgets b WHERE b.project_id = NEW.project_id AND b.frozen_at IS NOT NULL)) THEN
      RAISE EXCEPTION 'budget_frozen';
    END IF;
    IF TG_OP = 'DELETE' THEN
      RETURN OLD;
    END IF;
    RETURN NEW;
  END
  $$;

ALTER FUNCTION app.tg_project_budgets_frozen() OWNER TO app_owner;
ALTER FUNCTION app.tg_project_budget_lines_frozen() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_project_budgets_frozen() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_project_budget_lines_frozen() FROM PUBLIC;

CREATE TRIGGER project_budgets_frozen
  BEFORE UPDATE OR DELETE ON public.project_budgets
  FOR EACH ROW EXECUTE FUNCTION app.tg_project_budgets_frozen();
CREATE TRIGGER project_budget_lines_frozen
  BEFORE INSERT OR UPDATE OR DELETE ON public.project_budget_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_project_budget_lines_frozen();

-- ---------------------------------------------------------------------------------------------
-- Row Level Security and grants
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.project_budget_lines ENABLE ROW LEVEL SECURITY;

-- projects: every member reads; written only through app.* functions. No sale price column.
CREATE POLICY projects_select ON public.projects FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT (id, company_id, number, year, name, photo_path, status, accepted_at, closed_at, created_by, created_at)
  ON public.projects TO app_user;

-- Sale prices: owner / office / checker. Runs as the view owner, so it filters itself.
CREATE VIEW public.project_sale_prices WITH (security_barrier = true) AS
  SELECT p.id, p.sale_price_centimes
    FROM public.projects p
   WHERE p.company_id = (SELECT app.current_company_id())
     AND (SELECT app.current_role()) IN ('owner', 'office', 'checker');
ALTER VIEW public.project_sale_prices OWNER TO app_owner;
GRANT SELECT ON public.project_sale_prices TO app_user;

-- Budgets: owner only. Header written only through app.* functions; the owner may add or edit
-- lines by hand until the budget is frozen (the trigger blocks it afterwards).
CREATE POLICY project_budgets_select ON public.project_budgets FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.project_budgets TO app_user;

CREATE POLICY project_budget_lines_select ON public.project_budget_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
CREATE POLICY project_budget_lines_insert ON public.project_budget_lines FOR INSERT TO app_user
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
CREATE POLICY project_budget_lines_update ON public.project_budget_lines FOR UPDATE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner')
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.project_budget_lines TO app_user;
GRANT INSERT (company_id, project_id, kind, item_id, step_id, planned_qty, planned_centimes) ON public.project_budget_lines TO app_user;
GRANT UPDATE (planned_qty, planned_centimes) ON public.project_budget_lines TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Functions
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.create_project(p_name text, p_photo_path text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_year integer;
    v_id uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    v_year := extract(year FROM (now() AT TIME ZONE 'Africa/Casablanca'))::integer;
    INSERT INTO public.projects (company_id, number, year, name, photo_path, created_by)
    VALUES (v_company, app.next_document_number(v_company, 'project', v_year), v_year,
            p_name, p_photo_path, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Owner only (copies cost data). Only a draft project with an unfrozen budget.
CREATE FUNCTION app.add_estimate_to_budget(p_project_id uuid, p_product_id uuid, p_qty numeric) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
    est app.cost_estimate;
  BEGIN
    PERFORM app.require_role('owner');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft'
       OR EXISTS (SELECT 1 FROM public.project_budgets b WHERE b.project_id = p_project_id AND b.frozen_at IS NOT NULL) THEN
      RAISE EXCEPTION 'budget_frozen';
    END IF;

    est := app.estimate_product_cost(p_product_id, p_qty); -- raises invalid_quantity
    IF est.n_runs = 0 OR est.total_centimes IS NULL THEN
      RAISE EXCEPTION 'no_estimate';
    END IF;

    INSERT INTO public.project_budgets (project_id, company_id) VALUES (p_project_id, v_company)
      ON CONFLICT (project_id) DO NOTHING;

    INSERT INTO public.project_budget_lines (company_id, project_id, kind, item_id, step_id, planned_qty, planned_centimes, n_runs)
    SELECT v_company, p_project_id,
           CASE l.kind WHEN 'material' THEN 'material' ELSE 'labour' END::app.budget_line_kind,
           CASE WHEN l.kind = 'material' THEN l.ref_id END,
           CASE WHEN l.kind = 'step' THEN l.ref_id END,
           round(l.median_per_unit * p_qty, 3),
           l.amount_centimes,
           est.n_runs
      FROM app.estimate_product_lines(p_product_id, p_qty) l;

    INSERT INTO public.project_budget_lines (company_id, project_id, kind, planned_centimes, n_runs)
    VALUES (v_company, p_project_id, 'overhead', est.overhead_centimes, est.n_runs);
  END
  $$;

-- Owner / office. Draft -> accepted, sale price on project and budget, budget frozen.
CREATE FUNCTION app.accept_project(p_project_id uuid, p_sale_price_centimes bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_sale_price_centimes IS NULL OR p_sale_price_centimes < 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    UPDATE public.projects
       SET status = 'accepted', sale_price_centimes = p_sale_price_centimes, accepted_at = now()
     WHERE company_id = v_company AND id = p_project_id;
    INSERT INTO public.project_budgets AS b (project_id, company_id, planned_sale_price_centimes, frozen_at)
    VALUES (p_project_id, v_company, p_sale_price_centimes, now())
    ON CONFLICT (project_id) DO UPDATE
      SET planned_sale_price_centimes = EXCLUDED.planned_sale_price_centimes, frozen_at = EXCLUDED.frozen_at;
  END
  $$;

-- Owner / office. Moves the run and its material-usage movements to the project.
CREATE FUNCTION app.assign_run_to_project(p_run_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.production_runs r
       SET project_id = p_project_id
     WHERE r.company_id = v_company AND r.id = p_run_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.stock_movements m
       SET project_id = p_project_id
     WHERE m.company_id = v_company
       AND m.source_type = 'material_usage'
       AND m.source_id IN (SELECT u.id FROM public.material_usages u WHERE u.company_id = v_company AND u.run_id = p_run_id)
       AND m.project_id IS DISTINCT FROM p_project_id;
  END
  $$;

CREATE TYPE app.project_actuals AS (
  materials_centimes    bigint,
  labour_minutes        numeric,
  labour_centimes       bigint,
  other_centimes        bigint,
  total_cost_centimes   bigint,
  sale_price_centimes   bigint,
  gross_margin_centimes bigint,
  gross_margin_bp       integer
);
ALTER TYPE app.project_actuals OWNER TO app_owner;

-- Owner only (cost and profit).
CREATE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
  BEGIN
    PERFORM app.require_role('owner');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes INTO v_found, res.sale_price_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(round(i.minutes * i.hourly_cost_centimes / 60)), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._interval_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    res.other_centimes := 0;
    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    res.gross_margin_centimes := res.sale_price_centimes - res.total_cost_centimes;
    IF res.sale_price_centimes > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / res.sale_price_centimes)::integer;
    END IF;
    RETURN res;
  END
  $$;

-- Owner only. One row per kind (0 when the kind has no line), in enum order.
CREATE FUNCTION app.project_budget_totals(p_project_id uuid)
  RETURNS TABLE (kind app.budget_line_kind, planned_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_role('owner');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT k.k, coalesce(sum(l.planned_centimes), 0)::bigint
        FROM unnest(enum_range(NULL::app.budget_line_kind)) AS k(k)
        LEFT JOIN public.project_budget_lines l
          ON l.company_id = v_company AND l.project_id = p_project_id AND l.kind = k.k
       GROUP BY k.k
       ORDER BY k.k;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.create_project(text, text) OWNER TO app_owner;
ALTER FUNCTION app.add_estimate_to_budget(uuid, uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app.accept_project(uuid, bigint) OWNER TO app_owner;
ALTER FUNCTION app.assign_run_to_project(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.project_actuals(uuid) OWNER TO app_owner;
ALTER FUNCTION app.project_budget_totals(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.create_project(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.add_estimate_to_budget(uuid, uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.accept_project(uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.assign_run_to_project(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.project_actuals(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.project_budget_totals(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.create_project(text, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.add_estimate_to_budget(uuid, uuid, numeric) TO app_user;
GRANT EXECUTE ON FUNCTION app.accept_project(uuid, bigint) TO app_user;
GRANT EXECUTE ON FUNCTION app.assign_run_to_project(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.project_actuals(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.project_budget_totals(uuid) TO app_user;
