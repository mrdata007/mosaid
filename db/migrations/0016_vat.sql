-- 0016: VAT-inclusive amounts (Plan 2b Task 5, design D4) [Ali 2026-11-17: amounts include VAT].
--
-- Amounts are typed TTC (VAT inside). The VAT part is stored beside them as an AMOUNT in centimes
-- taken from the document, never as a rate (no Moroccan rate or regime is encoded here; Plan 3).
-- HT is always derived: total - VAT.
--
--   companies.cost_basis ('ttc' default | 'ht'): which figure feeds movement values, CMUP, stock
--     value, last purchase price, estimates, budgets and project actual cost. 'ht' is for companies
--     that recover their VAT [Verify with the accountant before the pilot]. Not granted to app_user;
--     read with app.company_cost_basis() (any member), written with app.set_company_cost_basis()
--     (costs.edit), only while the company has no stock movement (basis_locked otherwise: changing it
--     later needs the value-only revaluation movement on the Plan 3 list).
--   stock_movements.vat_centimes: VAT inside the TTC line total of an opening / receipt; 0 on every
--     other type (outbound values follow the CMUP, already on the company's basis). The ledger stays
--     single-valued: value_centimes = TTC total (ttc) or total - VAT (ht). Not granted; shown through
--     stock_movement_values (same filter as its value).
--   projects.sale_vat_centimes / project_budgets.planned_sale_vat_centimes: VAT inside the TTC sale
--     price. Gross margin = (sale price - sale VAT) - total cost; VAT charged to the customer is owed
--     to the state and is never profit [Call: Ali, question 3].
--
-- Existing rows: VAT 0, basis ttc, so every Plan 2 number is unchanged.

-- ---------------------------------------------------------------------------------------------
-- 1. Company cost basis
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.cost_basis AS ENUM ('ttc', 'ht');
ALTER TYPE app.cost_basis OWNER TO app_owner;

-- app_user has column SELECT on (id, name, created_at) only (0004); the new column is not granted.
ALTER TABLE public.companies ADD COLUMN cost_basis app.cost_basis NOT NULL DEFAULT 'ttc';

-- Any member: it only says how amounts are typed.
CREATE FUNCTION app.company_cost_basis() RETURNS app.cost_basis
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b app.cost_basis;
  BEGIN
    PERFORM app.require_member();
    SELECT c.cost_basis INTO b FROM public.companies c WHERE c.id = app.current_company_id();
    RETURN b;
  END
  $$;

-- costs.edit. Locks the company row first, then looks for a movement: post_stock_movement takes a
-- share lock on the same row before it reads the basis, so a first movement and a basis change
-- cannot cross (one waits, then either sees the movement -> basis_locked, or reads the new basis).
-- Any movement locks, even when the basis asked is the current one.
CREATE FUNCTION app.set_company_cost_basis(p_basis app.cost_basis) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('costs.edit');
    v_company := app.current_company_id();
    -- NULL is refused by the NOT NULL column.
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.stock_movements m WHERE m.company_id = v_company) THEN
      RAISE EXCEPTION 'basis_locked';
    END IF;
    UPDATE public.companies SET cost_basis = p_basis WHERE id = v_company;
  END
  $$;

ALTER FUNCTION app.company_cost_basis() OWNER TO app_owner;
ALTER FUNCTION app.set_company_cost_basis(app.cost_basis) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.company_cost_basis() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_company_cost_basis(app.cost_basis) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_cost_basis() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_cost_basis(app.cost_basis) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. VAT part on inbound movements
-- ---------------------------------------------------------------------------------------------

-- Adding a column with a constant default rewrites no row and fires no trigger (the immutable
-- trigger is row-level on UPDATE / DELETE).
ALTER TABLE public.stock_movements
  ADD COLUMN vat_centimes bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT stock_movements_vat_check
    CHECK (vat_centimes >= 0 AND (vat_centimes = 0 OR movement_type IN ('opening', 'receipt')));
-- Not granted to app_user (column grants of 0006 are an explicit list).

-- Same filter as 0013; vat_centimes appended (CREATE OR REPLACE keeps owner and grants).
CREATE OR REPLACE VIEW public.stock_movement_values WITH (security_barrier = true) AS
  SELECT m.id, m.item_id, m.value_centimes, m.vat_centimes
    FROM public.stock_movements m
   WHERE m.company_id = (SELECT app.current_company_id())
     AND (
       (SELECT app.has_permission('stock_value.view'))
       OR (m.movement_type IN ('receipt', 'opening') AND (SELECT app.has_permission('purchase_prices.view')))
     );

-- The old 10-argument function is dropped first: with both present a 10-argument call would be
-- ambiguous. Callers inside other functions (confirm_material_usage) pass 10 arguments by position
-- and resolve to the new one through the default. Body = the one in force (0011, guard from 0013),
-- plus: VAT check and storage, value on the company basis, share lock on the company row.
DROP FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz);

CREATE FUNCTION app.post_stock_movement(
  p_item_id uuid,
  p_location_id uuid,
  p_batch_id uuid,
  p_type app.movement_type,
  p_qty_base numeric,
  p_total_value_centimes bigint,
  p_source_type text,
  p_source_id uuid,
  p_project_id uuid DEFAULT NULL,
  p_occurred_at timestamptz DEFAULT now(),
  p_vat_centimes bigint DEFAULT 0
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('stock.post');
    v_company := app.current_company_id();

    IF p_type IS NULL OR p_qty_base IS NULL OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      -- p_total_value_centimes is the TTC line total; the VAT inside it is 0 .. total.
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0
         OR p_vat_centimes IS NULL OR p_vat_centimes < 0 OR p_vat_centimes > p_total_value_centimes THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL OR p_vat_centimes IS DISTINCT FROM 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    IF p_project_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;

    -- Share lock: a concurrent set_company_cost_basis waits for this movement (then basis_locked).
    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company FOR SHARE;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      IF v_basis = 'ht' THEN
        v_value := p_total_value_centimes - p_vat_centimes;
      ELSE
        v_value := p_total_value_centimes;
      END IF;
    ELSIF p_type = 'return_production' OR (p_type = 'adjustment' AND p_qty_base > 0) THEN
      v_qty := v_abs;
      IF v_total_qty > 0 THEN
        v_value := round(v_abs * v_total_value / v_total_qty)::bigint;
      ELSE
        v_price := app._last_purchase_price(v_company, p_item_id);
        v_value := coalesce(round(v_abs * v_price)::bigint, 0);
      END IF;
    ELSE -- issue_production, negative adjustment
      IF v_level < v_abs THEN
        RAISE EXCEPTION 'insufficient_stock';
      END IF;
      v_qty := -v_abs;
      v_value := -app._outbound_value(v_abs, v_total_qty, v_total_value);
    END IF;

    UPDATE public.stock_levels
       SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.item_costs
       SET total_qty_base = total_qty_base + v_qty,
           total_value_centimes = total_value_centimes + v_value
     WHERE company_id = v_company AND item_id = p_item_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value, coalesce(p_vat_centimes, 0),
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

ALTER FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)
  OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)
  FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz, bigint)
  TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. VAT part on the project sale price
-- ---------------------------------------------------------------------------------------------

-- Not granted to app_user (column grants of 0009 are an explicit list).
ALTER TABLE public.projects
  ADD COLUMN sale_vat_centimes bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT projects_sale_vat_check
    CHECK (sale_vat_centimes >= 0 AND (sale_price_centimes IS NULL OR sale_vat_centimes <= sale_price_centimes));
-- project_budgets is read with costs.view (table-wide SELECT under that policy, 0009 / 0013).
ALTER TABLE public.project_budgets
  ADD COLUMN planned_sale_vat_centimes bigint NOT NULL DEFAULT 0,
  ADD CONSTRAINT project_budgets_sale_vat_check
    CHECK (planned_sale_vat_centimes >= 0
           AND (planned_sale_price_centimes IS NULL OR planned_sale_vat_centimes <= planned_sale_price_centimes));

-- Same filter as 0013; sale_vat_centimes appended.
CREATE OR REPLACE VIEW public.project_sale_prices WITH (security_barrier = true) AS
  SELECT p.id, p.sale_price_centimes, p.sale_vat_centimes
    FROM public.projects p
   WHERE p.company_id = (SELECT app.current_company_id())
     AND (SELECT app.has_permission('sale_prices.view'));

-- Old 2-argument signature dropped (a 2-argument call resolves to the new one through the default).
DROP FUNCTION app.accept_project(uuid, bigint);

-- projects.manage. Draft -> accepted, TTC sale price and its VAT on project and budget, budget frozen.
CREATE FUNCTION app.accept_project(p_project_id uuid, p_sale_price_centimes bigint, p_sale_vat_centimes bigint DEFAULT 0)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_status app.project_status;
  BEGIN
    PERFORM app.require_permission('projects.manage');
    v_company := app.current_company_id();
    SELECT p.status INTO v_status FROM public.projects p
     WHERE p.company_id = v_company AND p.id = p_project_id FOR UPDATE;
    IF v_status IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_sale_price_centimes IS NULL OR p_sale_price_centimes < 0
       OR p_sale_vat_centimes IS NULL OR p_sale_vat_centimes < 0 OR p_sale_vat_centimes > p_sale_price_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    UPDATE public.projects
       SET status = 'accepted', sale_price_centimes = p_sale_price_centimes,
           sale_vat_centimes = p_sale_vat_centimes, accepted_at = now()
     WHERE company_id = v_company AND id = p_project_id;
    INSERT INTO public.project_budgets AS b (project_id, company_id, planned_sale_price_centimes, planned_sale_vat_centimes, frozen_at)
    VALUES (p_project_id, v_company, p_sale_price_centimes, p_sale_vat_centimes, now())
    ON CONFLICT (project_id) DO UPDATE
      SET planned_sale_price_centimes = EXCLUDED.planned_sale_price_centimes,
          planned_sale_vat_centimes = EXCLUDED.planned_sale_vat_centimes,
          frozen_at = EXCLUDED.frozen_at;
  END
  $$;

ALTER FUNCTION app.accept_project(uuid, bigint, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.accept_project(uuid, bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_project(uuid, bigint, bigint) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 4. Project actuals: sale VAT and margin on the sale price without its VAT
-- ---------------------------------------------------------------------------------------------

ALTER TYPE app.project_actuals ADD ATTRIBUTE sale_vat_centimes bigint;

-- costs.view. Same body as 0009 (guard from 0013), plus sale_vat_centimes and the margin rule:
-- margin = (sale - sale VAT) - total cost; bp = round(margin x 10000 / (sale - sale VAT)),
-- NULL when that base is NULL or 0.
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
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
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;
