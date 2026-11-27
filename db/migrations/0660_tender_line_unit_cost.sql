-- 0660 (W2-B, BTP-009): the bordereau's "Coût estimé" is typed PER UNIT; the line's cost is quantity x
-- unit cost, computed here.
--
-- 0068 kept one figure per price line, estimated_cost_centimes = the line's TOTAL cost (that is what
-- app.tender_line_price_from_estimate writes and what app.tender_totals adds up for the margin). The
-- screen labelled it "Coût estimé" in the unit-price column, so people typed unit costs and the bid
-- margin came out at 98 % instead of 27 %.
--
-- 1. tender_price_lines.estimated_unit_cost_centimes (bigint, 0..10^14, prix lines only), NOT granted
--    to app_user (costs.view only, like estimated_cost_centimes).
-- 2. app._tender_line_apply (0068 body + one key): 'estimated_unit_cost_centimes' sets the unit cost and
--    the line total becomes round(quantity x unit cost) (half away from zero, numeric); it follows every
--    later quantity change (NULL while the quantity is empty). 'estimated_cost_centimes' (a line total,
--    e.g. price_from_estimate) clears the unit cost. Both keys at once -> invalid_event.
--    A line total without a unit cost (an older row, a price from the estimate, a total typed as such) is
--    the cost of the quantity it was set for: a later quantity change scales it in proportion
--    (round(total x new quantity / old quantity), half away from zero, exact numeric), so 100,00 for 3
--    becomes 200,00 for 6 (not 33,33 x 6 = 199,98). Emptying the quantity keeps the total as it is.
-- 3. app._tender_line_write (0068 body + the column): only a cost change is still not a new bid revision.
-- 4. app.tender_line_save: either cost key needs costs.view (forbidden_role, nothing written).
-- 5. app.tender_lines_import (0068 body): the unit-cost key is refused (invalid_event): pasted lines and
--    the AI reading (0141, "quantities only, never a price") never carry it; a cost per unit is typed on
--    one line (tender_lines.save).
-- 6. app.tender_line_costs: + estimated_unit_cost_centimes = the typed unit cost, else (an older line or a
--    price from the estimate) round(total / quantity). DROP + CREATE (the result columns change), same
--    owner and grant as 0068.
-- app.tender_totals is unchanged: it still adds the line totals. Existing rows keep their figure as a
-- line total (unit cost NULL); nothing is rewritten.

ALTER TABLE public.tender_price_lines
  ADD COLUMN estimated_unit_cost_centimes bigint CHECK (estimated_unit_cost_centimes BETWEEN 0 AND 100000000000000),
  ADD CONSTRAINT tender_price_lines_unit_cost_prix_only CHECK (kind = 'prix' OR estimated_unit_cost_centimes IS NULL);
-- Not granted: the column grant list of 0068 is explicit, so app_user cannot read it.

CREATE OR REPLACE FUNCTION app._tender_line_apply(r public.tender_price_lines, p_fields jsonb, p_include_vat boolean) RETURNS public.tender_price_lines
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_qty numeric;
    v_total numeric;
    v_old_qty numeric := r.quantity;
    a record;
  BEGIN
    PERFORM app._json_keys(p_fields, ARRAY['lot_id', 'kind', 'price_no', 'designation', 'unit', 'quantity', 'unit_price_centimes',
                                           'vat_rate_bp', 'item_id', 'product_id', 'estimated_cost_centimes',
                                           'estimated_unit_cost_centimes']);
    IF p_fields ? 'estimated_cost_centimes' AND p_fields ? 'estimated_unit_cost_centimes' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ? 'lot_id' THEN
      r.lot_id := app._j_uuid(p_fields, 'lot_id');
      IF r.lot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = r.tender_id AND l.id = r.lot_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'kind' THEN r.kind := app._j_text(p_fields, 'kind'); END IF;
    IF p_fields ? 'price_no' THEN r.price_no := app._j_text(p_fields, 'price_no'); END IF;
    IF p_fields ? 'designation' THEN r.designation := app._j_text(p_fields, 'designation'); END IF;
    IF p_fields ? 'unit' THEN r.unit := app._j_text(p_fields, 'unit'); END IF;
    IF p_fields ? 'quantity' THEN
      v_qty := app._j_num(p_fields, 'quantity');
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000 OR v_qty::numeric(14,3) <= 0) THEN
        RAISE EXCEPTION 'invalid_quantity';
      END IF;
      r.quantity := v_qty::numeric(14,3);
    END IF;
    IF p_fields ? 'unit_price_centimes' THEN
      r.unit_price_centimes := app._j_bigint(p_fields, 'unit_price_centimes');
      IF r.unit_price_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    END IF;
    IF p_fields ? 'vat_rate_bp' THEN
      r.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp');
      IF r.vat_rate_bp IS NOT NULL AND NOT app._rate_active(r.vat_rate_bp) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
    END IF;
    IF p_fields ? 'item_id' THEN
      r.item_id := app._j_uuid(p_fields, 'item_id');
      IF r.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items x WHERE x.company_id = c AND x.id = r.item_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'product_id' THEN
      r.product_id := app._j_uuid(p_fields, 'product_id');
      IF r.product_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.products x WHERE x.company_id = c AND x.id = r.product_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    IF p_fields ? 'estimated_cost_centimes' THEN
      -- a line total (typed as such, or the estimate's): no unit cost behind it
      r.estimated_cost_centimes := app._j_bigint(p_fields, 'estimated_cost_centimes');
      IF r.estimated_cost_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      r.estimated_unit_cost_centimes := NULL;
    END IF;
    IF p_fields ? 'estimated_unit_cost_centimes' THEN
      r.estimated_unit_cost_centimes := app._j_bigint(p_fields, 'estimated_unit_cost_centimes');
      IF r.estimated_unit_cost_centimes NOT BETWEEN 0 AND 100000000000000 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      IF r.estimated_unit_cost_centimes IS NULL THEN
        r.estimated_cost_centimes := NULL;
      END IF;
    END IF;
    -- A line total with no unit cost behind it follows a quantity change in proportion (the cost of the
    -- quantity it was set for), unless this very call sets the cost.
    IF r.estimated_unit_cost_centimes IS NULL AND r.estimated_cost_centimes IS NOT NULL
       AND NOT (p_fields ? 'estimated_cost_centimes') AND NOT (p_fields ? 'estimated_unit_cost_centimes')
       AND v_old_qty IS NOT NULL AND v_old_qty > 0 AND r.quantity IS NOT NULL AND r.quantity <> v_old_qty THEN
      v_total := round(r.estimated_cost_centimes::numeric * r.quantity / v_old_qty);
      IF v_total > 100000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      r.estimated_cost_centimes := v_total::bigint;
    END IF;
    -- BTP-009: a typed unit cost makes the line total, now and after every quantity change
    IF r.estimated_unit_cost_centimes IS NOT NULL THEN
      IF r.quantity IS NULL THEN
        r.estimated_cost_centimes := NULL;
      ELSE
        v_total := round(r.quantity * r.estimated_unit_cost_centimes);
        IF v_total > 100000000000000 THEN
          RAISE EXCEPTION 'invalid_amount';
        END IF;
        r.estimated_cost_centimes := v_total::bigint;
      END IF;
    END IF;
    IF r.kind IS NULL OR r.kind NOT IN ('section', 'prix') OR r.designation IS NULL OR length(r.designation) > 2000
       OR length(r.price_no) > 30 OR length(r.unit) > 30 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF r.kind = 'section' THEN
      IF r.quantity IS NOT NULL OR r.unit_price_centimes IS NOT NULL OR r.vat_rate_bp IS NOT NULL OR r.item_id IS NOT NULL
         OR r.product_id IS NOT NULL OR r.estimated_cost_centimes IS NOT NULL OR r.estimated_unit_cost_centimes IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF r.quantity IS NOT NULL AND r.unit_price_centimes IS NOT NULL AND r.vat_rate_bp IS NOT NULL THEN
      SELECT * INTO a FROM app._line_amounts(r.quantity, r.unit_price_centimes, r.vat_rate_bp, p_include_vat);
      r.ht_centimes := a.ht;
      r.vat_centimes := a.vat;
      r.ttc_centimes := a.ttc;
    ELSE
      r.ht_centimes := NULL;
      r.vat_centimes := NULL;
      r.ttc_centimes := NULL;
    END IF;
    RETURN r;
  END
  $$;

CREATE OR REPLACE FUNCTION app._tender_line_write(r public.tender_price_lines, p_new boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.tender_price_lines%ROWTYPE;
  BEGIN
    IF p_new THEN
      INSERT INTO public.tender_price_lines (id, company_id, tender_id, lot_id, position, kind, price_no, designation, unit, quantity,
                                             unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes, item_id, product_id,
                                             estimated_cost_centimes, estimated_unit_cost_centimes)
      VALUES (r.id, r.company_id, r.tender_id, r.lot_id,
              coalesce((SELECT max(x.position) FROM public.tender_price_lines x WHERE x.tender_id = r.tender_id), 0) + 1,
              r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp, r.ht_centimes, r.vat_centimes,
              r.ttc_centimes, r.item_id, r.product_id, r.estimated_cost_centimes, r.estimated_unit_cost_centimes);
      PERFORM app._tender_touch(r.tender_id);
      RETURN;
    END IF;
    SELECT * INTO o FROM public.tender_price_lines x WHERE x.id = r.id;
    UPDATE public.tender_price_lines
       SET lot_id = r.lot_id, kind = r.kind, price_no = r.price_no, designation = r.designation, unit = r.unit, quantity = r.quantity,
           unit_price_centimes = r.unit_price_centimes, vat_rate_bp = r.vat_rate_bp, ht_centimes = r.ht_centimes,
           vat_centimes = r.vat_centimes, ttc_centimes = r.ttc_centimes, item_id = r.item_id, product_id = r.product_id,
           estimated_cost_centimes = r.estimated_cost_centimes, estimated_unit_cost_centimes = r.estimated_unit_cost_centimes
     WHERE id = r.id
       AND (r.lot_id, r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp, r.item_id, r.product_id,
            r.estimated_cost_centimes, r.estimated_unit_cost_centimes)
           IS DISTINCT FROM
           (o.lot_id, o.kind, o.price_no, o.designation, o.unit, o.quantity, o.unit_price_centimes, o.vat_rate_bp, o.item_id, o.product_id,
            o.estimated_cost_centimes, o.estimated_unit_cost_centimes);
    IF (r.lot_id, r.kind, r.price_no, r.designation, r.unit, r.quantity, r.unit_price_centimes, r.vat_rate_bp)
       IS DISTINCT FROM (o.lot_id, o.kind, o.price_no, o.designation, o.unit, o.quantity, o.unit_price_centimes, o.vat_rate_bp) THEN
      PERFORM app._tender_touch(r.tender_id);
    END IF;
  END
  $$;

-- tenders.manage. One line: new (p_id NULL, at the end) or change. Sending a cost (the line total or
-- the unit cost) needs costs.view (else forbidden_role, nothing written). Open tender only.
CREATE OR REPLACE FUNCTION app.tender_line_save(p_tender uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    IF p_fields ? 'estimated_cost_centimes' OR p_fields ? 'estimated_unit_cost_centimes' THEN
      PERFORM app.require_permission('costs.view');
    END IF;
    c := app.current_company_id();
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    IF p_id IS NULL THEN
      r.id := gen_random_uuid();
      r.company_id := c;
      r.tender_id := t.id;
      r.kind := 'prix';
    ELSE
      SELECT * INTO r FROM public.tender_price_lines x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    r := app._tender_line_apply(r, p_fields, t.prices_include_vat);
    PERFORM app._tender_line_write(r, p_id IS NULL);
    RETURN r.id;
  END
  $$;

-- tenders.manage. Appends up to 500 lines (pasted / CSV read by the web), all or nothing; each line
-- takes p_lot when it names none. A line total cost in any line needs costs.view; a unit cost is
-- refused here (invalid_event: typed on one line with app.tender_line_save). Returns how many.
CREATE OR REPLACE FUNCTION app.tender_lines_import(p_tender uuid, p_lot uuid, p_lines jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    r public.tender_price_lines%ROWTYPE;
    empty public.tender_price_lines%ROWTYPE;
    l jsonb;
    n integer := 0;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_array(p_lines);
    IF jsonb_array_length(p_lines) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e WHERE jsonb_typeof(e) = 'object' AND e ? 'estimated_unit_cost_centimes') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) e WHERE jsonb_typeof(e) = 'object' AND e ? 'estimated_cost_centimes') THEN
      PERFORM app.require_permission('costs.view');
    END IF;
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    IF p_lot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_lots x WHERE x.company_id = c AND x.tender_id = t.id AND x.id = p_lot) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) e LOOP
      r := empty;
      r.id := gen_random_uuid();
      r.company_id := c;
      r.tender_id := t.id;
      r.lot_id := p_lot;
      r.kind := 'prix';
      r := app._tender_line_apply(r, l, t.prices_include_vat);
      PERFORM app._tender_line_write(r, true);
      n := n + 1;
    END LOOP;
    RETURN n;
  END
  $$;

-- tenders.view. The cost columns of every line of a tender, for costs.view only (owner-only figure;
-- the Checker never holds it): without costs.view NO ROW. estimated_cost_centimes = the line total;
-- estimated_unit_cost_centimes = the typed unit cost, else round(total / quantity) (NULL without a
-- quantity or a total).
DROP FUNCTION app.tender_line_costs(uuid);
CREATE FUNCTION app.tender_line_costs(p_tender uuid)
  RETURNS TABLE (line_id uuid, estimated_cost_centimes bigint, estimated_unit_cost_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF NOT app.has_permission('costs.view') THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT l.id, l.estimated_cost_centimes,
             coalesce(l.estimated_unit_cost_centimes,
                      CASE WHEN l.estimated_cost_centimes IS NOT NULL AND l.quantity > 0
                           THEN round(l.estimated_cost_centimes / l.quantity)::bigint END)
        FROM public.tender_price_lines l
       WHERE l.company_id = app.current_company_id() AND l.tender_id = p_tender;
  END
  $$;
ALTER FUNCTION app.tender_line_costs(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tender_line_costs(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_line_costs(uuid) TO app_user;
