-- 0006: stock ledger, stock levels, CMUP. (Plan 2, Task 5; plan numbered this 0005.)
--
-- stock_movements is the append-only ledger. stock_levels (qty per item / location / batch) and
-- item_costs (CMUP totals per item, all locations incl. damaged) are derived and written ONLY by
-- app.post_stock_movement / app.transfer_stock (SECURITY DEFINER, owner app_owner).
--
-- Money: inbound priced movements (opening, receipt) carry the LINE TOTAL, never a unit price.
-- Outbound value = round(qty x total_value / total_qty), half away from zero; if the movement
-- takes the whole remaining quantity it takes the whole remaining value (value ends at exactly 0).
-- Returns from production and positive adjustments come in at current CMUP; if the item has no
-- stock (CMUP undefined) they use the last purchase price, else 0. [Assumption, not in plan text]
-- Transfers write two rows sharing transfer_id, valued at CMUP (+v / -v), item_costs unchanged.
-- A transfer INTO the damaged location is typed to_damaged on both legs.
--
-- Lock order (no deadlocks): item_costs row FOR UPDATE first, then level rows.
--
-- Visibility [Ali 2026-11-17: costs owner-only]:
--   stock_movements  rows: owner/office/checker/warehouse; column value_centimes NOT granted.
--   stock_movement_values (view): id, item_id, value_centimes — owner only.
--   stock_levels     quantities: every member.
--   item_costs / item_cmup: owner only.
--   app.item_last_purchase_price: owner only.
--
-- Error codes: insufficient_stock, forbidden_role, not_member, immutable_row, and
-- invalid_movement (bad qty / value / type / batch / item — new code, not in the plan's list).

CREATE TYPE app.movement_type AS ENUM (
  'opening', 'receipt', 'issue_production', 'return_production',
  'transfer_out', 'transfer_in', 'adjustment', 'to_damaged'
);
ALTER TYPE app.movement_type OWNER TO app_owner;

CREATE TABLE public.stock_movements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq            bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  item_id        uuid NOT NULL,
  location_id    uuid NOT NULL,
  batch_id       uuid,
  movement_type  app.movement_type NOT NULL,
  qty_base       numeric(14,3) NOT NULL CHECK (qty_base <> 0),
  value_centimes bigint NOT NULL,
  source_type    text NOT NULL CHECK (btrim(source_type) <> ''),
  source_id      uuid,
  transfer_id    uuid,
  project_id     uuid, -- FK added with projects (Task 8)
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  created_by     uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((qty_base > 0 AND value_centimes >= 0) OR (qty_base < 0 AND value_centimes <= 0)),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX stock_movements_item_idx ON public.stock_movements (company_id, item_id, seq);
CREATE INDEX stock_movements_transfer_idx ON public.stock_movements (transfer_id) WHERE transfer_id IS NOT NULL;

CREATE TABLE public.stock_levels (
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  item_id     uuid NOT NULL,
  location_id uuid NOT NULL,
  batch_id    uuid,
  qty_base    numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_base >= 0),
  CONSTRAINT stock_levels_key UNIQUE NULLS NOT DISTINCT (item_id, location_id, batch_id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id)
);
CREATE INDEX stock_levels_company_idx ON public.stock_levels (company_id, item_id);

CREATE TABLE public.item_costs (
  company_id           uuid NOT NULL REFERENCES public.companies (id),
  item_id              uuid PRIMARY KEY,
  total_qty_base       numeric(14,3) NOT NULL DEFAULT 0 CHECK (total_qty_base >= 0),
  total_value_centimes bigint NOT NULL DEFAULT 0 CHECK (total_value_centimes >= 0),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);
CREATE INDEX item_costs_company_idx ON public.item_costs (company_id);

ALTER TABLE public.stock_movements OWNER TO app_owner;
ALTER TABLE public.stock_levels OWNER TO app_owner;
ALTER TABLE public.item_costs OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Append-only: no DELETE, no UPDATE except project_id alone (Task 8 links movements to projects).
-- Fires for every role, app_owner and superuser included.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_stock_movements_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF (to_jsonb(NEW) - 'project_id') IS DISTINCT FROM (to_jsonb(OLD) - 'project_id') THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_stock_movements_immutable() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_stock_movements_immutable() FROM PUBLIC;

CREATE TRIGGER stock_movements_immutable
  BEFORE UPDATE OR DELETE ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_stock_movements_immutable();

-- ---------------------------------------------------------------------------------------------
-- Row Level Security and grants (SELECT only; no INSERT / UPDATE / DELETE for app_user)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.item_costs ENABLE ROW LEVEL SECURITY;

CREATE POLICY stock_movements_select ON public.stock_movements FOR SELECT TO app_user
  USING (
    company_id = (SELECT app.current_company_id())
    AND (SELECT app.current_role()) IN ('owner', 'office', 'checker', 'warehouse')
  );
GRANT SELECT (id, seq, company_id, item_id, location_id, batch_id, movement_type, qty_base,
              source_type, source_id, transfer_id, project_id, occurred_at, created_by, created_at)
  ON public.stock_movements TO app_user;

CREATE POLICY stock_levels_select ON public.stock_levels FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
GRANT SELECT ON public.stock_levels TO app_user;

CREATE POLICY item_costs_select ON public.item_costs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) = 'owner');
GRANT SELECT ON public.item_costs TO app_user;

-- CMUP per item; NULL when nothing is in stock. security_invoker: item_costs RLS (owner only) applies.
CREATE VIEW public.item_cmup WITH (security_invoker = true) AS
  SELECT ic.item_id,
         CASE WHEN ic.total_qty_base = 0 THEN NULL
              ELSE ic.total_value_centimes / ic.total_qty_base
         END AS cmup_centimes
    FROM public.item_costs ic;
ALTER VIEW public.item_cmup OWNER TO app_owner;
GRANT SELECT ON public.item_cmup TO app_user;

-- Movement values, owner only. Runs as the view owner (bypasses RLS), so it filters company and
-- role itself; security_barrier stops caller predicates from seeing rows before the filter.
CREATE VIEW public.stock_movement_values WITH (security_barrier = true) AS
  SELECT m.id, m.item_id, m.value_centimes
    FROM public.stock_movements m
   WHERE m.company_id = (SELECT app.current_company_id())
     AND (SELECT app.current_role()) = 'owner';
ALTER VIEW public.stock_movement_values OWNER TO app_owner;
GRANT SELECT ON public.stock_movement_values TO app_user;

-- ---------------------------------------------------------------------------------------------
-- Internal helpers (not granted to app_user)
-- ---------------------------------------------------------------------------------------------

-- value_centimes / qty_base of the newest receipt (highest seq); if none, newest opening; else NULL.
CREATE FUNCTION app._last_purchase_price(p_company_id uuid, p_item_id uuid) RETURNS numeric
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.value_centimes::numeric / m.qty_base
      FROM public.stock_movements m
     WHERE m.company_id = p_company_id
       AND m.item_id = p_item_id
       AND m.movement_type IN ('receipt', 'opening')
     ORDER BY (m.movement_type = 'receipt') DESC, m.seq DESC
     LIMIT 1
  $$;

-- Checks the item belongs to the company and the batch rule; returns nothing, raises invalid_movement.
CREATE FUNCTION app._check_item_batch(p_company_id uuid, p_item_id uuid, p_batch_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    tracks boolean;
  BEGIN
    SELECT i.tracks_batches INTO tracks FROM public.items i WHERE i.company_id = p_company_id AND i.id = p_item_id;
    IF tracks IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF tracks <> (p_batch_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
  END
  $$;

-- Locks (creating if missing) the item_costs row. Must be the first lock taken for an item.
CREATE FUNCTION app._lock_item_costs(p_company_id uuid, p_item_id uuid, OUT o_qty numeric, OUT o_value bigint)
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    INSERT INTO public.item_costs (company_id, item_id) VALUES (p_company_id, p_item_id)
      ON CONFLICT (item_id) DO NOTHING;
    SELECT ic.total_qty_base, ic.total_value_centimes INTO o_qty, o_value
      FROM public.item_costs ic
     WHERE ic.company_id = p_company_id AND ic.item_id = p_item_id
       FOR UPDATE;
    IF o_qty IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
  END
  $$;

-- Locks (creating if missing) one level row and returns its quantity.
CREATE FUNCTION app._lock_level(p_company_id uuid, p_item_id uuid, p_location_id uuid, p_batch_id uuid) RETURNS numeric
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q numeric;
  BEGIN
    INSERT INTO public.stock_levels (company_id, item_id, location_id, batch_id)
      VALUES (p_company_id, p_item_id, p_location_id, p_batch_id)
      ON CONFLICT ON CONSTRAINT stock_levels_key DO NOTHING;
    SELECT l.qty_base INTO q
      FROM public.stock_levels l
     WHERE l.company_id = p_company_id
       AND l.item_id = p_item_id
       AND l.location_id = p_location_id
       AND l.batch_id IS NOT DISTINCT FROM p_batch_id
       FOR UPDATE;
    IF q IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    RETURN q;
  END
  $$;

-- Value (positive) of taking p_qty out of totals p_total_qty / p_total_value. Emptying takes all.
CREATE FUNCTION app._outbound_value(p_qty numeric, p_total_qty numeric, p_total_value bigint) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_qty >= p_total_qty THEN p_total_value
             ELSE round(p_qty * p_total_value / p_total_qty)::bigint
           END
  $$;

ALTER FUNCTION app._last_purchase_price(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._check_item_batch(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._lock_item_costs(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._lock_level(uuid, uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._outbound_value(numeric, numeric, bigint) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._last_purchase_price(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._check_item_batch(uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._lock_item_costs(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._lock_level(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._outbound_value(numeric, numeric, bigint) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- app.post_stock_movement
--   p_qty_base: > 0 for every type except adjustment (signed, never 0). The function applies the sign.
--   p_total_value_centimes: required (>= 0) for opening / receipt, NULL for the rest.
--   transfer_out / transfer_in / to_damaged: only through app.transfer_stock.
-- ---------------------------------------------------------------------------------------------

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
  p_occurred_at timestamptz DEFAULT now()
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_qty numeric(14,3);   -- signed
    v_value bigint;        -- signed
    v_abs numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_level numeric;
    v_price numeric;
    v_id uuid;
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();

    IF p_type IS NULL OR p_qty_base IS NULL OR p_type IN ('transfer_out', 'transfer_in', 'to_damaged') THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    v_abs := abs(p_qty_base)::numeric(14,3);
    IF v_abs = 0 OR (p_type <> 'adjustment' AND p_qty_base < 0) THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF p_type IN ('opening', 'receipt') THEN
      IF p_total_value_centimes IS NULL OR p_total_value_centimes < 0 THEN
        RAISE EXCEPTION 'invalid_movement';
      END IF;
    ELSIF p_total_value_centimes IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_level := app._lock_level(v_company, p_item_id, p_location_id, p_batch_id);

    IF p_type IN ('opening', 'receipt') THEN
      v_qty := v_abs;
      v_value := p_total_value_centimes;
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
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes,
      source_type, source_id, project_id, occurred_at, created_by
    ) VALUES (
      v_company, p_item_id, p_location_id, p_batch_id, p_type, v_qty, v_value,
      p_source_type, p_source_id, p_project_id, coalesce(p_occurred_at, now()), app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- app.transfer_stock: two rows, same transfer_id, item_costs unchanged. Returns the transfer_id.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.transfer_stock(
  p_item_id uuid,
  p_from_location_id uuid,
  p_to_location_id uuid,
  p_batch_id uuid,
  p_qty_base numeric
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_qty numeric(14,3);
    v_total_qty numeric;
    v_total_value bigint;
    v_from_level numeric;
    v_to_kind app.location_kind;
    v_value bigint;
    v_transfer uuid := gen_random_uuid();
    v_out app.movement_type := 'transfer_out';
    v_in app.movement_type := 'transfer_in';
  BEGIN
    PERFORM app.require_role('owner', 'office');
    v_company := app.current_company_id();

    v_qty := p_qty_base::numeric(14,3);
    IF v_qty IS NULL OR v_qty <= 0 OR p_from_location_id IS NULL OR p_to_location_id IS NULL
       OR p_from_location_id = p_to_location_id THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM app._check_item_batch(v_company, p_item_id, p_batch_id);
    SELECT l.kind INTO v_to_kind FROM public.locations l WHERE l.company_id = v_company AND l.id = p_to_location_id;
    IF v_to_kind IS NULL THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    IF v_to_kind = 'damaged' THEN
      v_out := 'to_damaged';
      v_in := 'to_damaged';
    END IF;

    SELECT o_qty, o_value INTO v_total_qty, v_total_value FROM app._lock_item_costs(v_company, p_item_id);
    v_from_level := app._lock_level(v_company, p_item_id, p_from_location_id, p_batch_id);
    IF v_from_level < v_qty THEN
      RAISE EXCEPTION 'insufficient_stock';
    END IF;
    PERFORM app._lock_level(v_company, p_item_id, p_to_location_id, p_batch_id);

    v_value := app._outbound_value(v_qty, v_total_qty, v_total_value);

    UPDATE public.stock_levels SET qty_base = qty_base - v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_from_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;
    UPDATE public.stock_levels SET qty_base = qty_base + v_qty
     WHERE company_id = v_company AND item_id = p_item_id AND location_id = p_to_location_id
       AND batch_id IS NOT DISTINCT FROM p_batch_id;

    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes,
      source_type, source_id, transfer_id, created_by
    ) VALUES
      (v_company, p_item_id, p_from_location_id, p_batch_id, v_out, -v_qty, -v_value,
       'transfer', v_transfer, v_transfer, app.current_user_id()),
      (v_company, p_item_id, p_to_location_id, p_batch_id, v_in, v_qty, v_value,
       'transfer', v_transfer, v_transfer, app.current_user_id());
    RETURN v_transfer;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Readers
-- ---------------------------------------------------------------------------------------------

-- Owner only (purchase prices are cost data). Another company's item -> NULL.
CREATE FUNCTION app.item_last_purchase_price(p_item_id uuid) RETURNS numeric
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_role('owner');
    RETURN app._last_purchase_price(app.current_company_id(), p_item_id);
  END
  $$;

-- Active items with a minimum whose usable stock (all locations except damaged) is below it.
-- SECURITY INVOKER: RLS on items / stock_levels / locations applies.
CREATE FUNCTION app.low_stock_items() RETURNS TABLE (item_id uuid, qty_base numeric, min_qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT i.id,
           coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0)::numeric(14,3),
           i.min_qty_base
      FROM public.items i
      LEFT JOIN public.stock_levels l ON l.company_id = i.company_id AND l.item_id = i.id
      LEFT JOIN public.locations loc ON loc.company_id = l.company_id AND loc.id = l.location_id
     WHERE i.company_id = app.current_company_id()
       AND i.active
       AND i.min_qty_base IS NOT NULL
     GROUP BY i.id, i.code, i.min_qty_base
    HAVING coalesce(sum(l.qty_base) FILTER (WHERE loc.kind <> 'damaged'), 0) < i.min_qty_base
     ORDER BY i.code
  $$;

-- FEFO: earliest expiry first, no-expiry last; takes from each batch until p_qty_base is covered.
-- Returns less than asked if the location does not hold enough. SECURITY INVOKER.
CREATE FUNCTION app.suggest_batches(p_item_id uuid, p_location_id uuid, p_qty_base numeric)
  RETURNS TABLE (batch_id uuid, qty_base numeric)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH avail AS (
      SELECT l.batch_id AS b_id,
             l.qty_base AS b_qty,
             sum(l.qty_base) OVER (
               ORDER BY b.expiry_date ASC NULLS LAST, b.batch_number, l.batch_id
               ROWS UNBOUNDED PRECEDING
             ) AS running
        FROM public.stock_levels l
        JOIN public.batches b ON b.company_id = l.company_id AND b.id = l.batch_id
       WHERE l.company_id = app.current_company_id()
         AND l.item_id = p_item_id
         AND l.location_id = p_location_id
         AND l.qty_base > 0
    )
    SELECT a.b_id, least(a.b_qty, p_qty_base - (a.running - a.b_qty))::numeric(14,3)
      FROM avail a
     WHERE a.running - a.b_qty < p_qty_base
     ORDER BY a.running
  $$;

ALTER FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz) OWNER TO app_owner;
ALTER FUNCTION app.transfer_stock(uuid, uuid, uuid, uuid, numeric) OWNER TO app_owner;
ALTER FUNCTION app.item_last_purchase_price(uuid) OWNER TO app_owner;
ALTER FUNCTION app.low_stock_items() OWNER TO app_owner;
ALTER FUNCTION app.suggest_batches(uuid, uuid, numeric) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.transfer_stock(uuid, uuid, uuid, uuid, numeric) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.item_last_purchase_price(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.low_stock_items() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.suggest_batches(uuid, uuid, numeric) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.post_stock_movement(uuid, uuid, uuid, app.movement_type, numeric, bigint, text, uuid, uuid, timestamptz) TO app_user;
GRANT EXECUTE ON FUNCTION app.transfer_stock(uuid, uuid, uuid, uuid, numeric) TO app_user;
GRANT EXECUTE ON FUNCTION app.item_last_purchase_price(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.low_stock_items() TO app_user;
GRANT EXECUTE ON FUNCTION app.suggest_batches(uuid, uuid, numeric) TO app_user;
