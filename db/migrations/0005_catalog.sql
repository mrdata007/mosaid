-- 0005: catalog — units, items, per-item unit conversions, locations, batches. (Plan 2, Task 4.)
-- Plan numbered this 0004; 0004 went to the post-Task-3 review fixes.
--
-- Composite foreign keys (company_id, ...) everywhere: a row can never point at another
-- company's item, unit or location. Each parent therefore carries UNIQUE (company_id, id).
-- Setup tables: read by every role of the company, written by owner / office. No DELETE grant.
-- Quantities are numeric(14,3) in the item's base unit. The base unit converts at factor 1
-- implicitly (no row in item_unit_conversions).

CREATE TABLE public.units (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  code       text NOT NULL CHECK (btrim(code) <> ''),
  icon       text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code),
  UNIQUE (company_id, id)
);

-- base_unit_id is NOT NULL: every quantity is stored in it, so an item without one is unusable.
CREATE TABLE public.items (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  code           text NOT NULL CHECK (btrim(code) <> ''),
  name           text NOT NULL CHECK (btrim(name) <> ''),
  photo_path     text NOT NULL CHECK (btrim(photo_path) <> ''),
  base_unit_id   uuid NOT NULL,
  min_qty_base   numeric(14,3) CHECK (min_qty_base >= 0),
  tracks_batches boolean NOT NULL DEFAULT false,
  active         boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, base_unit_id) REFERENCES public.units (company_id, id)
);

CREATE TABLE public.item_unit_conversions (
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  item_id        uuid NOT NULL,
  unit_id        uuid NOT NULL,
  factor_to_base numeric(18,6) NOT NULL CHECK (factor_to_base > 0),
  PRIMARY KEY (item_id, unit_id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id)
);
CREATE INDEX item_unit_conversions_company_idx ON public.item_unit_conversions (company_id);

CREATE TYPE app.location_kind AS ENUM ('warehouse', 'vehicle', 'damaged');
ALTER TYPE app.location_kind OWNER TO app_owner;

CREATE TABLE public.locations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  kind       app.location_kind NOT NULL,
  name       text NOT NULL CHECK (btrim(name) <> ''),
  photo_path text,
  is_default boolean NOT NULL DEFAULT false CHECK (NOT is_default OR kind = 'warehouse'),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
-- At most one default warehouse and at most one damaged location per company.
-- "Exactly one" damaged: created by company setup (seedCatalog in tests); not enforceable as a constraint.
CREATE UNIQUE INDEX locations_one_default_warehouse ON public.locations (company_id) WHERE is_default;
CREATE UNIQUE INDEX locations_one_damaged ON public.locations (company_id) WHERE kind = 'damaged';

CREATE TABLE public.batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  item_id      uuid NOT NULL,
  batch_number text NOT NULL CHECK (btrim(batch_number) <> ''),
  expiry_date  date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, item_id, batch_number),
  UNIQUE (company_id, id),
  -- lets stock rows require "this batch belongs to this item" with one FK
  UNIQUE (company_id, item_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);

ALTER TABLE public.units OWNER TO app_owner;
ALTER TABLE public.items OWNER TO app_owner;
ALTER TABLE public.item_unit_conversions OWNER TO app_owner;
ALTER TABLE public.locations OWNER TO app_owner;
ALTER TABLE public.batches OWNER TO app_owner;

-- ---------------------------------------------------------------------------------------------
-- Row Level Security: every member reads; owner / office write. Same three policies per table.
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['units', 'items', 'item_unit_conversions', 'locations', 'batches'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()))',
      tb || '_select', tb);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR INSERT TO app_user WITH CHECK ('
      || 'company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office''))',
      tb || '_insert', tb);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR UPDATE TO app_user '
      || 'USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office'')) '
      || 'WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.current_role()) IN (''owner'', ''office''))',
      tb || '_update', tb);
    EXECUTE format('GRANT SELECT, INSERT ON public.%I TO app_user', tb);
  END LOOP;
END $$;

-- UPDATE: never id / company_id (rows stay in their company).
GRANT UPDATE (code, icon) ON public.units TO app_user;
GRANT UPDATE (code, name, photo_path, base_unit_id, min_qty_base, tracks_batches, active) ON public.items TO app_user;
GRANT UPDATE (factor_to_base) ON public.item_unit_conversions TO app_user;
GRANT UPDATE (kind, name, photo_path, is_default, active) ON public.locations TO app_user;
GRANT UPDATE (batch_number, expiry_date) ON public.batches TO app_user;

-- ---------------------------------------------------------------------------------------------
-- app.to_base_qty: quantity in a unit -> quantity in the item's base unit, 3 decimals,
-- half away from zero (round() on numeric). SECURITY INVOKER: an item the caller cannot see
-- (other company) gives no_conversion, same as a missing conversion.
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.to_base_qty(p_item_id uuid, p_unit_id uuid, p_qty numeric) RETURNS numeric(14,3)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    base uuid;
    factor numeric;
  BEGIN
    SELECT i.base_unit_id INTO base FROM public.items i WHERE i.id = p_item_id;
    IF base IS NULL THEN
      RAISE EXCEPTION 'no_conversion';
    END IF;
    IF p_unit_id = base THEN
      factor := 1;
    ELSE
      SELECT c.factor_to_base INTO factor
        FROM public.item_unit_conversions c
       WHERE c.item_id = p_item_id AND c.unit_id = p_unit_id;
      IF factor IS NULL THEN
        RAISE EXCEPTION 'no_conversion';
      END IF;
    END IF;
    RETURN round(p_qty * factor, 3)::numeric(14,3);
  END
  $$;
ALTER FUNCTION app.to_base_qty(uuid, uuid, numeric) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.to_base_qty(uuid, uuid, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.to_base_qty(uuid, uuid, numeric) TO app_user;
