-- 0008: estimate engine. (Plan 2, Task 7; plan said 0007.) Deterministic SQL, no AI.
--
-- Owner only [Ali 2026-11-17: costs and profit owner-only]: office / checker / others get forbidden_role.
-- Another company's product simply has no runs here -> n_runs 0.
--
-- Rules (spec 6.1; statistics are [Call] in the plan):
--   included runs: status 'closed' AND NOT is_abnormal.
--   material per run = net confirmed qty (used - returned) / run quantity; an item absent from a run
--     counts as 0 for that run. step per run = total minutes (all employees, after overlap split)
--     / run quantity; active steps only.
--   median across included runs; lines whose median is 0 (or below) are left out.
--   material line = round(median x qty x last purchase price) — last price, NOT CMUP.
--   step line     = round(median minutes x qty / 60 x rate); rate = plain average of the CURRENT
--                   hourly cost of the distinct employees who worked that step in the included runs.
--   overhead = round((materials + labour) x overhead_bp / 10000); total = materials + labour + overhead.
--   range: each included run priced per unit with the same lines, prices and rates; p10 / p90;
--          low = round(p10 x qty x (1 + bp/10000)), high likewise; then low <= total <= high.
--   no included run -> n_runs 0, amounts NULL. A line item with no purchase price -> its id in
--   missing_price_item_ids and every amount NULL (never a silent zero).
--
-- Percentiles: app._percentile_cont reproduces percentile_cont's linear interpolation in exact
-- numeric (built-in percentile_cont works in float8; money stays out of floats).
-- New error code: invalid_quantity (p_qty NULL or <= 0).

CREATE TYPE app.cost_estimate AS (
  n_runs                 integer,
  materials_centimes     bigint,
  labour_centimes        bigint,
  overhead_centimes      bigint,
  total_centimes         bigint,
  low_centimes           bigint,
  high_centimes          bigint,
  missing_price_item_ids uuid[]
);
ALTER TYPE app.cost_estimate OWNER TO app_owner;

-- percentile_cont semantics (position f x (n - 1), linear between neighbours), in numeric.
CREATE FUNCTION app._percentile_cont(p_values numeric[], p_fraction numeric) RETURNS numeric
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s numeric[];
    n integer;
    pos numeric;
    lo integer;
  BEGIN
    SELECT array_agg(v ORDER BY v) INTO s FROM unnest(p_values) AS v WHERE v IS NOT NULL;
    n := coalesce(cardinality(s), 0);
    IF n = 0 OR p_fraction IS NULL THEN
      RETURN NULL;
    END IF;
    pos := p_fraction * (n - 1);
    lo := floor(pos)::integer;
    IF lo >= n - 1 THEN
      RETURN s[n];
    END IF;
    RETURN s[lo + 1] + (pos - lo) * (s[lo + 2] - s[lo + 1]);
  END
  $$;

-- One row per included run x (item | step) seen in any included run, with the per-unit quantity
-- (0 when absent from that run) and the price: last purchase price per base unit for items,
-- average current hourly cost for steps.
CREATE FUNCTION app._estimate_matrix(p_company_id uuid, p_product_id uuid)
  RETURNS TABLE (run_id uuid, kind text, ref_id uuid, per_unit numeric, price numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH runs AS (
      SELECT r.id, r.quantity
        FROM public.production_runs r
       WHERE r.company_id = p_company_id AND r.product_id = p_product_id
         AND r.status = 'closed' AND NOT r.is_abnormal
    ),
    mat AS (
      SELECT u.run_id, u.item_id AS ref_id,
             sum(CASE u.direction WHEN 'used' THEN u.qty_base ELSE -u.qty_base END) AS qty
        FROM public.material_usages u
        JOIN runs ON runs.id = u.run_id
       WHERE u.company_id = p_company_id AND u.status = 'confirmed'
       GROUP BY u.run_id, u.item_id
    ),
    iv AS (
      SELECT m.run_id, m.step_id, m.employee_id, m.minutes
        FROM app._interval_minutes(p_company_id) m
        JOIN runs ON runs.id = m.run_id
        JOIN public.product_steps s ON s.company_id = p_company_id AND s.id = m.step_id AND s.active
    ),
    stp AS (
      SELECT iv.run_id, iv.step_id AS ref_id, sum(iv.minutes) AS qty
        FROM iv GROUP BY iv.run_id, iv.step_id
    ),
    refs AS (
      SELECT DISTINCT 'material'::text AS kind, mat.ref_id,
             app._last_purchase_price(p_company_id, mat.ref_id) AS price
        FROM mat
      UNION ALL
      SELECT 'step'::text, x.step_id,
             (SELECT avg(e.hourly_cost_centimes)
                FROM public.employees e
               WHERE e.company_id = p_company_id
                 AND e.id IN (SELECT iv.employee_id FROM iv WHERE iv.step_id = x.step_id))
        FROM (SELECT DISTINCT iv.step_id FROM iv) x
    )
    SELECT runs.id, refs.kind, refs.ref_id,
           coalesce(CASE refs.kind WHEN 'material' THEN m.qty ELSE s.qty END, 0) / runs.quantity,
           refs.price
      FROM runs
     CROSS JOIN refs
      LEFT JOIN mat m ON refs.kind = 'material' AND m.run_id = runs.id AND m.ref_id = refs.ref_id
      LEFT JOIN stp s ON refs.kind = 'step' AND s.run_id = runs.id AND s.ref_id = refs.ref_id
  $$;

-- Estimate lines (median > 0 only). Materials first (by item code), then steps (by position).
CREATE FUNCTION app._estimate_lines(p_company_id uuid, p_product_id uuid, p_qty numeric)
  RETURNS TABLE (kind text, ref_id uuid, median_per_unit numeric, unit_price_centimes numeric, amount_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH med AS (
      SELECT mx.kind, mx.ref_id,
             app._percentile_cont(array_agg(mx.per_unit), 0.5) AS median,
             max(mx.price) AS price
        FROM app._estimate_matrix(p_company_id, p_product_id) mx
       GROUP BY mx.kind, mx.ref_id
    )
    SELECT med.kind, med.ref_id, med.median, med.price,
           CASE med.kind
             WHEN 'material' THEN round(med.median * p_qty * med.price)
             ELSE round(med.median * p_qty * med.price / 60)
           END::bigint
      FROM med
      LEFT JOIN public.items i ON med.kind = 'material' AND i.id = med.ref_id
      LEFT JOIN public.product_steps s ON med.kind = 'step' AND s.id = med.ref_id
     WHERE med.median > 0
     ORDER BY (med.kind = 'step'), i.code, s.position, med.ref_id
  $$;

ALTER FUNCTION app._percentile_cont(numeric[], numeric) OWNER TO app_owner;
ALTER FUNCTION app._estimate_matrix(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._estimate_lines(uuid, uuid, numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._percentile_cont(numeric[], numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._estimate_matrix(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._estimate_lines(uuid, uuid, numeric) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- Public functions (owner only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.estimate_product_lines(p_product_id uuid, p_qty numeric)
  RETURNS TABLE (kind text, ref_id uuid, median_per_unit numeric, unit_price_centimes numeric, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner');
    IF p_qty IS NULL OR p_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    RETURN QUERY SELECT * FROM app._estimate_lines(app.current_company_id(), p_product_id, p_qty);
  END
  $$;

CREATE FUNCTION app.estimate_product_cost(p_product_id uuid, p_qty numeric) RETURNS app.cost_estimate
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.cost_estimate;
    v_company uuid;
    v_bp integer;
    v_materials bigint;
    v_labour bigint;
    v_unit_costs numeric[];
    v_low bigint;
    v_high bigint;
  BEGIN
    PERFORM app.require_role('owner');
    IF p_qty IS NULL OR p_qty <= 0 THEN
      RAISE EXCEPTION 'invalid_quantity';
    END IF;
    v_company := app.current_company_id();
    res.missing_price_item_ids := '{}';

    SELECT count(*)::integer INTO res.n_runs
      FROM public.production_runs r
     WHERE r.company_id = v_company AND r.product_id = p_product_id
       AND r.status = 'closed' AND NOT r.is_abnormal;
    IF res.n_runs = 0 THEN
      RETURN res;
    END IF;

    WITH ln AS (
      SELECT * FROM app._estimate_lines(v_company, p_product_id, p_qty)
    ),
    mx AS (
      SELECT * FROM app._estimate_matrix(v_company, p_product_id)
    ),
    per_run AS (
      SELECT mx.run_id,
             sum(CASE mx.kind WHEN 'material' THEN mx.per_unit * mx.price ELSE mx.per_unit * mx.price / 60 END) AS unit_cost
        FROM mx
        JOIN ln ON ln.kind = mx.kind AND ln.ref_id = mx.ref_id
       GROUP BY mx.run_id
    )
    SELECT coalesce((SELECT array_agg(ln.ref_id ORDER BY ln.ref_id) FROM ln
                      WHERE ln.kind = 'material' AND ln.unit_price_centimes IS NULL), '{}'),
           coalesce((SELECT sum(ln.amount_centimes) FROM ln WHERE ln.kind = 'material'), 0),
           coalesce((SELECT sum(ln.amount_centimes) FROM ln WHERE ln.kind = 'step'), 0),
           (SELECT array_agg(per_run.unit_cost) FROM per_run)
      INTO res.missing_price_item_ids, v_materials, v_labour, v_unit_costs;

    IF cardinality(res.missing_price_item_ids) > 0 THEN
      RETURN res;
    END IF;

    SELECT c.overhead_bp INTO v_bp FROM public.companies c WHERE c.id = v_company;
    res.materials_centimes := v_materials;
    res.labour_centimes := v_labour;
    res.overhead_centimes := round((v_materials + v_labour)::numeric * v_bp / 10000)::bigint;
    res.total_centimes := v_materials + v_labour + res.overhead_centimes;

    v_low := round(app._percentile_cont(v_unit_costs, 0.1) * p_qty * (10000 + v_bp) / 10000)::bigint;
    v_high := round(app._percentile_cont(v_unit_costs, 0.9) * p_qty * (10000 + v_bp) / 10000)::bigint;
    res.low_centimes := least(v_low, res.total_centimes);
    res.high_centimes := greatest(v_high, res.total_centimes);
    RETURN res;
  END
  $$;

ALTER FUNCTION app.estimate_product_lines(uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app.estimate_product_cost(uuid, numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.estimate_product_lines(uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.estimate_product_cost(uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.estimate_product_lines(uuid, numeric) TO app_user;
GRANT EXECUTE ON FUNCTION app.estimate_product_cost(uuid, numeric) TO app_user;
