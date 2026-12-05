-- 1403: Calculateur de devis, phase 1: the bridge to Ventes (architecture v2, D8, D12, 4.2, 4.3, 5). AFTER THE RELEASE.
-- REVIEW STOP: MONEY - Fable review.
--
-- The quote in Ventes is the ONLY selling price (D8). The calculator builds the customer lines and calls the existing
-- quote writer (app._create_quote 0735 / app._write_quote_lines 0860, untouched), then reads the totals back. VAT stays
-- in the Ventes writer (0 / 10 / 20 only, per-rate rounding 0735, one rounding per discounted line 0716).
--
-- Customer lines (4.2), per section: detail (each active line; percent lines spread over the section's lines),
-- one_line (the section as one line: a per-unit section with its own quantity and unit, a 'lines' section with a
-- published total or 1 forfait), merged (hidden, its price spread over the visible lines). Or the whole calculation as
-- one line (customer_mode one_line). Spreading = largest remainder, so sums are exact. Target price / rounding = the
-- difference spread over the customer lines in proportion; costs never change. Unit price = round(line total / qty);
-- the quote's own line total = round(qty x unit price): the dry run (calc.quote_preview) runs THE quote writer in a
-- rolled-back sub-transaction, so the price shown is the price obtained ("prix obtenu"), exact forfaits included.
--
-- Freeze (D12): an AFTER UPDATE OF status trigger on quotes stamps frozen_at on the linked calculation the moment the
-- quote leaves draft for sent / accepted (from Ventes, a rep's phone, or confirm_quote which sends first). A draft quote
-- cancelled releases the link (the calculation goes back to "brouillon, sans devis"). No column is added to quotes.
--
-- Ventes guard (5): app.update_quote (restated from 0028:581, its only definition) and app.rep_update_quote (restated
-- from 0166:642, its only definition) refuse to replace the LINES of a calculator-backed draft quote (calc_linked):
-- they would silently drop the cost and margin. The validity date stays editable. "Détacher du calcul"
-- (calc.detach_quote, sales.manage) turns it into an ordinary quote. api/test/calc.test.ts lists every function
-- that calls the quote line writer and fails on a new one without the guard or a reason.

-- ---------------------------------------------------------------------------------------------
-- 1. Helpers
-- ---------------------------------------------------------------------------------------------

-- Largest remainder: p_amount (may be negative) shared over non-negative weights; the shares sum to p_amount exactly.
CREATE FUNCTION app._calc_spread(p_weights bigint[], p_amount bigint) RETURNS bigint[]
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  n integer := coalesce(cardinality(p_weights), 0);
  w numeric := 0;
  a numeric := abs(p_amount);
  s integer := CASE WHEN p_amount < 0 THEN -1 ELSE 1 END;
  q bigint[] := '{}';
  r numeric[] := '{}';
  left_over bigint;
  i integer;
  idx integer;
BEGIN
  IF n = 0 THEN
    RETURN '{}';
  END IF;
  FOR i IN 1..n LOOP
    w := w + p_weights[i];
  END LOOP;
  IF w = 0 THEN
    -- no weight: everything on the first line (callers refuse an all-zero visible total before this)
    q := array_fill(0::bigint, ARRAY[n]);
    q[1] := p_amount;
    RETURN q;
  END IF;
  left_over := a;
  FOR i IN 1..n LOOP
    q := q || floor(a * p_weights[i] / w)::bigint;
    r := r || ((a * p_weights[i]) - floor(a * p_weights[i] / w) * w);
    left_over := left_over - q[i];
  END LOOP;
  FOR idx IN SELECT k FROM generate_subscripts(r, 1) k ORDER BY r[k] DESC, k LIMIT left_over LOOP
    q[idx] := q[idx] + 1;
  END LOOP;
  FOR i IN 1..n LOOP
    q[i] := s * q[i];
  END LOOP;
  RETURN q;
END $$;

CREATE FUNCTION app._calc_default_vat() RETURNS integer
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT CASE WHEN app._rate_active(2000) THEN 2000
              ELSE (SELECT max(v.rate_bp) FROM public.vat_rates v WHERE v.company_id = app.current_company_id() AND v.active) END
$$;

-- The company unit with the same code as a calculator unit text (never creates one).
CREATE FUNCTION app._calc_unit_id(p_code text) RETURNS uuid
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT u.id FROM public.units u
   WHERE u.company_id = app.current_company_id() AND p_code IS NOT NULL AND lower(btrim(u.code)) = lower(btrim(p_code))
   LIMIT 1
$$;

-- A published total (net / gross as each line says), else the calculation variable of that name; NULL when neither.
CREATE FUNCTION app._calc_published(p_id uuid, p_name text) RETURNS numeric
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce(
    (SELECT sum(CASE WHEN l.publishes_basis = 'gross' THEN l.qty ELSE l.qty_net END)
       FROM public.calc_lines l WHERE l.estimate_id = p_id AND l.publishes = p_name AND l.error_code IS NULL),
    (SELECT round(v.value, 3) FROM public.calc_variables v WHERE v.estimate_id = p_id AND v.key = p_name))
$$;

-- ---------------------------------------------------------------------------------------------
-- 2. The customer lines (list totals, costs, after merging, target and rounding)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_customer_lines(p_id uuid, OUT lines jsonb, OUT problems text[], OUT base_price bigint)
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  s record;
  l record;
  descs text[] := '{}';
  qtys numeric[] := '{}';
  units text[] := '{}';
  totals bigint[] := '{}';
  costs bigint[] := '{}';
  sections uuid[] := '{}';
  line_ids uuid[] := '{}';
  items uuid[] := '{}';
  vats integer[] := '{}';
  pool_price bigint := 0;
  pool_cost bigint := 0;
  vis_sections integer;
  sec_w bigint[];
  sec_idx integer[];
  sec_extra_p bigint;
  sec_extra_c bigint;
  share bigint[];
  v_qty numeric;
  v_vat integer;
  v_sum bigint;
  v_target bigint;
  v_unit uuid;
  i integer;
  n integer;
  v_out jsonb := '[]'::jsonb;
  v_list bigint;
BEGIN
  problems := '{}';
  SELECT * INTO e FROM public.calc_estimates x WHERE x.id = p_id;
  base_price := coalesce(e.price_centimes, 0);
  v_vat := coalesce(e.vat_rate_bp, app._calc_default_vat());

  IF e.customer_mode = 'one_line' THEN
    v_qty := CASE WHEN e.customer_qty_from IS NULL THEN 1 ELSE app._calc_published(p_id, e.customer_qty_from) END;
    IF v_qty IS NULL OR v_qty <= 0 THEN
      problems := problems || 'unit_qty_zero'::text;
      v_qty := 1;
    END IF;
    descs := descs || coalesce(e.customer_label, e.title);
    qtys := qtys || v_qty;
    units := units || coalesce(e.customer_unit, CASE WHEN e.customer_qty_from IS NULL THEN 'forfait' END);
    totals := totals || coalesce(e.price_centimes, 0);
    costs := costs || coalesce(e.cost_centimes, 0);
    sections := sections || NULL::uuid;
    line_ids := line_ids || NULL::uuid;
    items := items || NULL::uuid;
    vats := vats || v_vat;
  ELSE
    SELECT count(*) INTO vis_sections FROM public.calc_sections x WHERE x.estimate_id = p_id AND x.customer_mode <> 'merged';
    FOR s IN SELECT * FROM public.calc_sections x WHERE x.estimate_id = p_id ORDER BY x.position LOOP
      IF s.customer_mode = 'merged' THEN
        pool_price := pool_price + coalesce(s.price_centimes, 0);
        pool_cost := pool_cost + coalesce(s.cost_centimes, 0);
        CONTINUE;
      END IF;
      IF s.mode = 'per_unit' THEN
        CONTINUE WHEN coalesce(s.qty, 0) = 0;
        descs := descs || (coalesce(s.price_no || ' ', '') || s.title);
        qtys := qtys || s.qty;
        units := units || s.unit;
        totals := totals || coalesce(s.price_centimes, 0);
        costs := costs || coalesce(s.cost_centimes, 0);
        sections := sections || s.id;
        line_ids := line_ids || NULL::uuid;
        items := items || NULL::uuid;
        vats := vats || coalesce(s.vat_rate_bp, v_vat);
      ELSIF s.customer_mode = 'one_line' THEN
        CONTINUE WHEN coalesce(s.price_centimes, 0) = 0 AND coalesce(s.cost_centimes, 0) = 0
                      AND NOT EXISTS (SELECT 1 FROM public.calc_lines z WHERE z.section_id = s.id AND coalesce(z.qty, 0) > 0);
        v_qty := CASE WHEN s.customer_qty_from IS NULL THEN 1 ELSE app._calc_published(p_id, s.customer_qty_from) END;
        IF v_qty IS NULL OR v_qty <= 0 THEN
          problems := problems || 'unit_qty_zero'::text;
          v_qty := 1;
        END IF;
        descs := descs || s.title;
        qtys := qtys || v_qty;
        units := units || coalesce(s.customer_unit, CASE WHEN s.customer_qty_from IS NULL THEN 'forfait' END);
        totals := totals || coalesce(s.price_centimes, 0);
        costs := costs || coalesce(s.cost_centimes, 0);
        sections := sections || s.id;
        line_ids := line_ids || NULL::uuid;
        items := items || NULL::uuid;
        vats := vats || coalesce(s.vat_rate_bp, v_vat);
      ELSE
        -- detail: the active lines; percent lines (no quantity) spread over this section's lines
        sec_w := '{}';
        sec_idx := '{}';
        sec_extra_p := 0;
        sec_extra_c := 0;
        FOR l IN SELECT * FROM public.calc_lines z WHERE z.section_id = s.id ORDER BY z.position LOOP
          IF l.kind = 'percent' THEN
            sec_extra_p := sec_extra_p + coalesce(l.price_centimes, 0);
            sec_extra_c := sec_extra_c + coalesce(l.cost_centimes, 0);
            CONTINUE;
          END IF;
          CONTINUE WHEN l.error_code IS NOT NULL OR coalesce(l.qty_net, 0) = 0;
          descs := descs || (CASE WHEN vis_sections > 1 THEN s.title || ' — ' ELSE '' END || l.label);
          qtys := qtys || l.qty_net;
          units := units || l.unit;
          totals := totals || coalesce(l.price_centimes, 0);
          costs := costs || coalesce(l.cost_centimes, 0);
          sections := sections || s.id;
          line_ids := line_ids || l.id;
          items := items || l.item_id;
          vats := vats || coalesce(s.vat_rate_bp, v_vat);
          sec_idx := sec_idx || cardinality(totals);
          sec_w := sec_w || coalesce(l.price_centimes, 0);
        END LOOP;
        IF cardinality(sec_idx) = 0 OR (SELECT sum(x) FROM unnest(sec_w) x) = 0 THEN
          pool_price := pool_price + sec_extra_p;
          pool_cost := pool_cost + sec_extra_c;
        ELSE
          share := app._calc_spread(sec_w, sec_extra_p);
          FOR i IN 1..cardinality(sec_idx) LOOP totals[sec_idx[i]] := totals[sec_idx[i]] + share[i]; END LOOP;
          share := app._calc_spread(sec_w, sec_extra_c);
          FOR i IN 1..cardinality(sec_idx) LOOP costs[sec_idx[i]] := costs[sec_idx[i]] + share[i]; END LOOP;
        END IF;
      END IF;
    END LOOP;
  END IF;

  n := coalesce(cardinality(totals), 0);
  v_sum := coalesce((SELECT sum(x) FROM unnest(totals) x), 0);
  IF n = 0 OR v_sum = 0 THEN
    problems := problems || 'nothing_to_show'::text;
    lines := '[]'::jsonb;
    RETURN;
  END IF;
  -- merged sections: their price and cost spread over the visible lines in proportion to the line prices
  IF pool_price <> 0 OR pool_cost <> 0 THEN
    sec_w := totals;
    share := app._calc_spread(sec_w, pool_price);
    FOR i IN 1..n LOOP totals[i] := totals[i] + share[i]; END LOOP;
    share := app._calc_spread(sec_w, pool_cost);
    FOR i IN 1..n LOOP costs[i] := costs[i] + share[i]; END LOOP;
    v_sum := v_sum + pool_price;
  END IF;
  -- target price (net HT the customer pays) or rounding: the difference spread in proportion
  v_target := NULL;
  IF e.target_ht_centimes IS NOT NULL THEN
    v_target := CASE WHEN e.discount_bp > 0 THEN round(e.target_ht_centimes::numeric * 10000 / (10000 - e.discount_bp))::bigint
                     ELSE e.target_ht_centimes END;
  ELSIF e.price_rounding > 0 THEN
    -- rounding applies to what the customer pays: the net after the remise (Fable M1)
    v_target := round(round(v_sum::numeric * (10000 - e.discount_bp) / 10000) / e.price_rounding) * e.price_rounding;
    IF v_target = 0 AND v_sum > 0 THEN
      -- a job never rounds down to 0: below half a step the rounding is skipped (the price stays as computed)
      v_target := NULL;
    ELSIF e.discount_bp > 0 THEN
      v_target := round(v_target::numeric * 10000 / (10000 - e.discount_bp))::bigint;
    END IF;
  END IF;
  IF v_target IS NOT NULL AND v_target <> v_sum THEN
    share := app._calc_spread(totals, v_target - v_sum);
    FOR i IN 1..n LOOP totals[i] := totals[i] + share[i]; END LOOP;
  END IF;
  IF n > 200 THEN
    problems := problems || 'too_many_lines'::text;
  END IF;
  FOR i IN 1..n LOOP
    v_unit := app._calc_unit_id(units[i]);
    v_list := round(totals[i]::numeric / qtys[i])::bigint;
    v_out := v_out || jsonb_build_object(
      'position', i,
      'description', left(CASE WHEN v_unit IS NULL AND units[i] IS NOT NULL THEN descs[i] || ' (' || units[i] || ')' ELSE descs[i] END, 300),
      'qty', round(qtys[i], 3)::text, 'unitCode', units[i], 'unitId', v_unit,
      -- a stock item line keeps its item only when the unit is its base unit or a conversion it has (limits then apply)
      'itemId', CASE WHEN items[i] IS NOT NULL AND v_unit IS NOT NULL AND (
                       EXISTS (SELECT 1 FROM public.items it WHERE it.company_id = e.company_id AND it.id = items[i] AND it.base_unit_id = v_unit)
                       OR EXISTS (SELECT 1 FROM public.item_unit_conversions k WHERE k.company_id = e.company_id AND k.item_id = items[i] AND k.unit_id = v_unit))
                     THEN items[i] END,
      'listUnitPriceCentimes', v_list, 'discountBp', e.discount_bp, 'vatRateBp', vats[i],
      'totalCentimes', totals[i], 'costCentimes', costs[i], 'sectionId', sections[i], 'lineId', line_ids[i]);
  END LOOP;
  lines := v_out;
END $$;

-- The quote writer's lines (HT or TTC as the company says), price source manual, all new lines.
CREATE FUNCTION app._calc_quote_json(p_lines jsonb, p_incl boolean) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(
           jsonb_strip_nulls(jsonb_build_object(
             'item_id', z ->> 'itemId', 'description', z ->> 'description', 'unit_id', z ->> 'unitId',
             'qty', (z ->> 'qty')::numeric, 'vat_rate_bp', (z ->> 'vatRateBp')::integer, 'price_source', 'manual',
             'unit_price_centimes', app._discounted(p.list, (z ->> 'discountBp')::integer),
             'list_price_centimes', CASE WHEN (z ->> 'discountBp')::integer > 0 THEN p.list END,
             'discount_bp', CASE WHEN (z ->> 'discountBp')::integer > 0 THEN (z ->> 'discountBp')::integer END))
           || '{"quote_line_id": null}'::jsonb
           ORDER BY (z ->> 'position')::integer), '[]'::jsonb)
    FROM jsonb_array_elements(p_lines) z
    CROSS JOIN LATERAL (SELECT CASE WHEN p_incl
                                    THEN round((z ->> 'listUnitPriceCentimes')::numeric * (10000 + (z ->> 'vatRateBp')::integer) / 10000)::bigint
                                    ELSE (z ->> 'listUnitPriceCentimes')::bigint END AS list) p
$$;

-- What blocks « Faire le devis » (the quality check panel lists them, each with its lines).
CREATE FUNCTION app._calc_blockers(e public.calc_estimates, p_problems text[]) RETURNS text[]
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN e.frozen_at IS NOT NULL THEN 'frozen' END,
    CASE WHEN e.state <> 'draft' THEN 'abandoned' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NOT NULL) THEN 'lines_to_fix' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                        AND ((l.kind = 'percent' AND l.percent_bp IS NULL)
                             OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))) THEN 'costs_missing' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
                       WHERE l.estimate_id = e.id AND s.mode = 'lines' AND l.cost_centimes IS NOT NULL AND l.price_centimes IS NULL)
              OR EXISTS (SELECT 1 FROM public.calc_sections s
                          WHERE s.estimate_id = e.id AND s.mode = 'per_unit' AND s.unit_cost_centimes IS NOT NULL AND s.unit_price_centimes IS NULL)
         THEN 'price_missing' END,
    CASE WHEN 'unit_qty_zero' = ANY (p_problems) THEN 'unit_qty_zero' END,
    CASE WHEN 'nothing_to_show' = ANY (p_problems) THEN 'nothing_to_show' END,
    CASE WHEN 'too_many_lines' = ANY (p_problems) THEN 'too_many_lines' END,
    CASE WHEN e.customer_id IS NULL THEN 'no_customer' END], NULL)
$$;

-- The quality checks with the lines they point at (research 2026-12-05 (a)).
CREATE FUNCTION app._calc_checks(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('code', z.code, 'lineId', z.id, 'sectionId', z.section_id) ORDER BY z.spos, z.lpos), '[]'::jsonb)
    FROM (SELECT CASE WHEN l.error_code IN ('negative') THEN 'negative_qty'
                      WHEN l.error_code IS NOT NULL THEN 'line_to_fix'
                      WHEN l.kind = 'percent' AND l.percent_bp IS NULL THEN 'unpriced'
                      WHEN l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL AND l.item_id IS NOT NULL THEN 'cost_missing'
                      WHEN l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL THEN 'unpriced'
                      WHEN l.item_id IS NOT NULL AND l.unit IS NOT NULL AND app._calc_unit_id(l.unit) IS NULL THEN 'unit_mismatch'
                      WHEN l.item_id IS NOT NULL AND l.unit IS NOT NULL
                           AND NOT EXISTS (SELECT 1 FROM public.items it WHERE it.company_id = l.company_id AND it.id = l.item_id AND it.base_unit_id = app._calc_unit_id(l.unit))
                           AND NOT EXISTS (SELECT 1 FROM public.item_unit_conversions k WHERE k.company_id = l.company_id AND k.item_id = l.item_id
                                             AND k.unit_id = app._calc_unit_id(l.unit)) THEN 'unit_mismatch'
                      WHEN l.kind <> 'percent' AND l.qty = 0 AND l.unit_cost_centimes IS NULL THEN NULL
                 END AS code, l.id, l.section_id, s.position AS spos, l.position AS lpos
            FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
           WHERE l.estimate_id = p_id
          UNION ALL
          -- « tout ce qui précède » does not count the per-unit sections placed before (Fable M3; phase 2 adds them)
          SELECT 'percent_skips_per_unit', l.id, l.section_id, s.position, l.position
            FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
           WHERE l.estimate_id = p_id AND l.kind = 'percent' AND l.percent_base ->> 'scope' = 'before' AND s.mode = 'lines'
             AND EXISTS (SELECT 1 FROM public.calc_sections b WHERE b.estimate_id = p_id AND b.mode = 'per_unit' AND b.position < s.position)) z
   WHERE z.code IS NOT NULL
$$;

-- ---------------------------------------------------------------------------------------------
-- 3. Preview (dry run with THE quote writer)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.calc_quote_preview(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  cl record;
  v_incl boolean;
  v_json jsonb;
  v_ht bigint;
  v_vat bigint;
  v_ttc bigint;
  v_exact boolean := false;
  v_lines jsonb := '[]'::jsonb;
  v_line_ht bigint[];
  v_blockers text[];
  v_q uuid;
  v_min integer;
  v_minprice bigint;
  z jsonb;
  i integer := 0;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  v_blockers := app._calc_blockers(e, cl.problems);
  SELECT x.prices_include_vat INTO v_incl FROM public.companies x WHERE x.id = c;
  v_json := app._calc_quote_json(cl.lines, v_incl);
  -- line maths of the quote (HT mode exact; TTC mode until the dry run)
  v_ht := 0;
  v_line_ht := '{}';
  FOR z IN SELECT value FROM jsonb_array_elements(v_json) LOOP
    v_line_ht := v_line_ht || (SELECT a.ht FROM app._line_amounts((z ->> 'qty')::numeric, (z ->> 'unit_price_centimes')::bigint,
                                  (z ->> 'vat_rate_bp')::integer, v_incl, (z ->> 'list_price_centimes')::bigint, (z ->> 'discount_bp')::integer) a);
    v_ht := v_ht + v_line_ht[cardinality(v_line_ht)];
  END LOOP;
  v_exact := NOT v_incl;
  -- exact dry run with the real writer when a customer is chosen (rolled back; nothing is kept)
  IF e.customer_id IS NOT NULL AND jsonb_array_length(v_json) BETWEEN 1 AND 200 AND NOT ('nothing_to_show' = ANY (cl.problems)) THEN
    BEGIN
      v_q := app._create_quote(e.customer_id, v_json, NULL, NULL);
      SELECT q.ht_centimes, q.vat_centimes, q.ttc_centimes INTO v_ht, v_vat, v_ttc FROM public.quotes q WHERE q.id = v_q;
      v_line_ht := ARRAY(SELECT l.ht_centimes FROM public.quote_lines l WHERE l.company_id = c AND l.quote_id = v_q ORDER BY l.position);
      v_exact := true;
      RAISE EXCEPTION 'calc_dry_run';
    EXCEPTION
      WHEN raise_exception THEN
        IF SQLERRM <> 'calc_dry_run' THEN
          v_blockers := v_blockers || SQLERRM;
          v_exact := false;
        END IF;
      WHEN read_only_sql_transaction THEN
        v_exact := NOT v_incl;
    END;
  END IF;
  FOR z IN SELECT value FROM jsonb_array_elements(cl.lines) LOOP
    i := i + 1;
    v_lines := v_lines || jsonb_build_object('position', (z ->> 'position')::integer, 'description', z ->> 'description',
      'qty', z ->> 'qty', 'unitCode', z ->> 'unitCode', 'unitId', z -> 'unitId', 'listUnitPriceCentimes', (z ->> 'listUnitPriceCentimes')::bigint,
      'discountBp', (z ->> 'discountBp')::integer, 'vatRateBp', (z ->> 'vatRateBp')::integer, 'htCentimes', coalesce(v_line_ht[i], 0),
      'costCentimes', (z ->> 'costCentimes')::bigint, 'sectionId', z -> 'sectionId', 'lineId', z -> 'lineId');
  END LOOP;
  v_min := app.calc_min_margin_bp();
  SELECT s.min_job_price_centimes INTO v_minprice FROM public.calc_settings s WHERE s.company_id = c;
  RETURN jsonb_build_object(
    'lines', v_lines, 'count', jsonb_array_length(v_lines), 'costCentimes', coalesce(e.cost_centimes, 0),
    'basePriceCentimes', cl.base_price, 'htCentimes', v_ht,
    'vatCentimes', CASE WHEN v_exact AND v_vat IS NOT NULL THEN v_vat END,
    'ttcCentimes', CASE WHEN v_exact AND v_ttc IS NOT NULL THEN v_ttc END,
    'exact', v_exact, 'targetHtCentimes', e.target_ht_centimes,
    'marginBp', CASE WHEN v_ht > 0 THEN round((v_ht - coalesce(e.cost_centimes, 0))::numeric * 10000 / v_ht)::integer END,
    'markupBp', CASE WHEN coalesce(e.cost_centimes, 0) > 0 THEN round((v_ht - e.cost_centimes)::numeric * 10000 / e.cost_centimes)::integer END,
    'belowMinimumMargin', v_min > 0 AND (v_ht <= 0 OR (v_ht - coalesce(e.cost_centimes, 0))::numeric * 10000 < v_min::numeric * v_ht),
    'belowMinimumPrice', v_minprice IS NOT NULL AND v_ht < v_minprice,
    'blockers', to_jsonb(v_blockers), 'checks', app._calc_checks(p_id));
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Make / update the quote, detach, versions
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_raise_blockers(p_blockers text[]) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
BEGIN
  IF 'frozen' = ANY (p_blockers) THEN RAISE EXCEPTION 'calc_frozen'; END IF;
  IF 'abandoned' = ANY (p_blockers) THEN RAISE EXCEPTION 'already_decided'; END IF;
  IF 'lines_to_fix' = ANY (p_blockers) OR 'unit_qty_zero' = ANY (p_blockers) THEN RAISE EXCEPTION 'calc_lines_to_fix'; END IF;
  IF 'costs_missing' = ANY (p_blockers) OR 'price_missing' = ANY (p_blockers) THEN RAISE EXCEPTION 'calc_costs_missing'; END IF;
  IF 'nothing_to_show' = ANY (p_blockers) THEN RAISE EXCEPTION 'calc_nothing_to_show'; END IF;
  IF 'too_many_lines' = ANY (p_blockers) THEN RAISE EXCEPTION 'calc_too_many_lines'; END IF;
  IF 'no_customer' = ANY (p_blockers) THEN RAISE EXCEPTION 'customer_required'; END IF;
END $$;

-- After the writer: the quote's estimate cost and margin (real margin from its HT, kept in 0..9999: selling under
-- cost stores 0, the screen warns), the minimum-margin gate, and the line map.
CREATE FUNCTION app._calc_after_write(p_estimate public.calc_estimates, p_quote uuid, p_link uuid, p_lines jsonb, p_confirm boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  v_ht bigint;
  v_cost bigint := coalesce(p_estimate.cost_centimes, 0);
  v_min integer := app.calc_min_margin_bp();
BEGIN
  SELECT q.ht_centimes INTO v_ht FROM public.quotes q WHERE q.id = p_quote;
  -- Minimum margin (4.1): the calculator's real price control. Owner: confirms; anyone else: refused. No PIN.
  IF v_min > 0 AND (v_ht <= 0 OR (v_ht - v_cost)::numeric * 10000 < v_min::numeric * v_ht) THEN
    IF NOT (p_confirm AND app.is_owner()) THEN
      RAISE EXCEPTION 'calc_margin_low';
    END IF;
  END IF;
  UPDATE public.quotes
     SET estimate_cost_centimes = v_cost,
         margin_bp = CASE WHEN v_ht <= 0 THEN 0 ELSE greatest(0, least(9999, round((v_ht - v_cost)::numeric * 10000 / v_ht)))::integer END
   WHERE id = p_quote;
  DELETE FROM public.calc_quote_line_map WHERE link_id = p_link;
  INSERT INTO public.calc_quote_line_map (company_id, link_id, position, quote_line_id, section_id, line_id, cost_centimes)
  SELECT p_estimate.company_id, p_link, ql.position, ql.id, (z ->> 'sectionId')::uuid, (z ->> 'lineId')::uuid, (z ->> 'costCentimes')::bigint
    FROM jsonb_array_elements(p_lines) z
    JOIN public.quote_lines ql ON ql.company_id = p_estimate.company_id AND ql.quote_id = p_quote AND ql.position = (z ->> 'position')::integer;
END $$;

-- calc.price + sales.manage. Replay-safe on the event (kind calc_to_quote).
CREATE FUNCTION app.calc_to_quote(p_event uuid, p_id uuid, p_revision integer, p_confirm boolean, p_replace uuid, p_valid_until date)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  cl record;
  h text;
  v_q uuid;
  v_incl boolean;
  v_link uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('sales.manage');
  h := md5(jsonb_build_array(p_id, p_revision, p_confirm, p_replace, p_valid_until)::text);
  v_q := app._event_begin(p_event, 'calc_to_quote', h);
  IF v_q IS NOT NULL THEN
    RETURN v_q;
  END IF;
  e := app._calc_for_write(p_id, p_revision);
  IF EXISTS (SELECT 1 FROM public.calc_quote_links k WHERE k.estimate_id = p_id AND k.detached_at IS NULL) THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  PERFORM app._calc_raise_blockers(app._calc_blockers(e, cl.problems));
  -- « Remplacer et annuler le devis n° X »: an earlier version's quote (draft or sent; an accepted one -> already_decided)
  IF p_replace IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.calc_quote_links k JOIN public.calc_estimates o ON o.id = k.estimate_id
                    WHERE k.company_id = c AND k.quote_id = p_replace AND o.root_id = e.root_id AND o.id <> e.id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.cancel_quote(p_replace);
  END IF;
  SELECT x.prices_include_vat INTO v_incl FROM public.companies x WHERE x.id = c;
  v_q := app._create_quote(e.customer_id, app._calc_quote_json(cl.lines, v_incl), NULL, p_valid_until);
  INSERT INTO public.calc_quote_links (company_id, estimate_id, quote_id, created_by, synced_revision)
  VALUES (c, p_id, v_q, app.current_user_id(), e.revision) RETURNING id INTO v_link;
  PERFORM app._calc_after_write(e, v_q, v_link, cl.lines, coalesce(p_confirm, false));
  PERFORM app._calc_bump(p_id);
  RETURN app._event_end(p_event, 'calc_to_quote', h, v_q);
END $$;

-- calc.price + sales.manage. « Mettre à jour le devis »: the linked draft quote's lines rewritten by the writer.
CREATE FUNCTION app.calc_update_quote(p_id uuid, p_revision integer, p_confirm boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  e public.calc_estimates%ROWTYPE;
  cl record;
  q public.quotes%ROWTYPE;
  v_link uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  PERFORM app.require_permission('sales.manage');
  e := app._calc_for_write(p_id, p_revision);
  SELECT k.id INTO v_link FROM public.calc_quote_links k WHERE k.estimate_id = p_id AND k.detached_at IS NULL;
  IF v_link IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT x.* INTO q FROM public.calc_quote_links k JOIN public.quotes x ON x.company_id = k.company_id AND x.id = k.quote_id
   WHERE k.id = v_link FOR UPDATE OF x;
  IF q.status <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  IF q.customer_id IS DISTINCT FROM e.customer_id THEN
    RAISE EXCEPTION 'calc_customer_changed';
  END IF;
  SELECT * INTO cl FROM app._calc_customer_lines(p_id) x;
  PERFORM app._calc_raise_blockers(app._calc_blockers(e, cl.problems));
  PERFORM app._write_quote_lines(q.id, q.prices_include_vat, app._calc_quote_json(cl.lines, q.prices_include_vat));
  PERFORM app._calc_after_write(e, q.id, v_link, cl.lines, coalesce(p_confirm, false));
  UPDATE public.calc_quote_links SET synced_revision = e.revision WHERE id = v_link;
  PERFORM app._calc_bump(p_id);
  RETURN q.id;
END $$;

-- sales.manage. « Détacher du calcul » (from Ventes): the draft quote becomes an ordinary quote.
CREATE FUNCTION app.calc_detach_quote(p_quote uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_status text;
  v_link uuid;
  v_estimate uuid;
BEGIN
  PERFORM app._calc_wall();
  PERFORM app.require_permission('sales.manage');
  SELECT q.status::text INTO v_status FROM public.quotes q WHERE q.company_id = c AND q.id = p_quote FOR UPDATE;
  IF v_status IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT k.id, k.estimate_id INTO v_link, v_estimate FROM public.calc_quote_links k
   WHERE k.company_id = c AND k.quote_id = p_quote AND k.detached_at IS NULL FOR UPDATE;
  IF v_link IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_status <> 'draft' THEN
    RAISE EXCEPTION 'already_decided';
  END IF;
  UPDATE public.calc_quote_links SET detached_at = now() WHERE id = v_link;
  DELETE FROM public.calc_quote_line_map WHERE link_id = v_link;
  UPDATE public.calc_estimates SET revision = revision + 1, updated_at = now() WHERE id = v_estimate;
  RETURN true;
END $$;

-- calc.use. « Nouvelle version »: a full copy (same root, next version, draft, not frozen). The old quote is untouched.
CREATE FUNCTION app.calc_revise(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  v_id uuid;
  h text;
  v_map jsonb;
BEGIN
  PERFORM app._calc_require('calc.use');
  h := md5(p_id::text);
  v_id := app._event_begin(p_event, 'calc_revise', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- serialise versions of the same job
  PERFORM 1 FROM public.calc_estimates x WHERE x.company_id = c AND x.id = e.root_id FOR UPDATE;
  v_id := gen_random_uuid();
  INSERT INTO public.calc_estimates (id, company_id, root_id, version, title, customer_id, template_key, template_version, picture,
         origin, pricing_mode, discount_bp, price_rounding, vat_rate_bp, customer_mode, customer_label, customer_unit,
         customer_qty_from, key_unit, rate_keys, rate_bp, target_ht_centimes, created_by)
  SELECT v_id, c, e.root_id, (SELECT max(x.version) FROM public.calc_estimates x WHERE x.company_id = c AND x.root_id = e.root_id) + 1,
         e.title, e.customer_id, e.template_key, e.template_version, e.picture, e.origin, e.pricing_mode, e.discount_bp,
         e.price_rounding, e.vat_rate_bp, e.customer_mode, e.customer_label, e.customer_unit, e.customer_qty_from, e.key_unit,
         e.rate_keys, e.rate_bp, e.target_ht_centimes, app.current_user_id();
  INSERT INTO public.calc_variables (company_id, estimate_id, key, label_fr, label_ar, unit, value, position)
  SELECT c, v_id, v.key, v.label_fr, v.label_ar, v.unit, v.value, v.position FROM public.calc_variables v WHERE v.estimate_id = p_id;
  -- new ids for every group, section and line (old id -> new id)
  v_map := coalesce((SELECT jsonb_object_agg(x.id::text, gen_random_uuid()) FROM (
             SELECT g.id FROM public.calc_groups g WHERE g.estimate_id = p_id
             UNION ALL SELECT s.id FROM public.calc_sections s WHERE s.estimate_id = p_id
             UNION ALL SELECT l.id FROM public.calc_lines l WHERE l.estimate_id = p_id) x), '{}'::jsonb);
  INSERT INTO public.calc_groups (id, company_id, estimate_id, position, title)
  SELECT (v_map ->> g.id::text)::uuid, c, v_id, g.position, g.title FROM public.calc_groups g WHERE g.estimate_id = p_id;
  INSERT INTO public.calc_sections (id, company_id, estimate_id, group_id, position, title, mode, price_no, unit, qty, customer_mode,
         customer_unit, customer_qty_from, vat_rate_bp, rate_bp)
  SELECT (v_map ->> s.id::text)::uuid, c, v_id, (v_map ->> s.group_id::text)::uuid, s.position, s.title, s.mode, s.price_no, s.unit, s.qty,
         s.customer_mode, s.customer_unit, s.customer_qty_from, s.vat_rate_bp, s.rate_bp
    FROM public.calc_sections s WHERE s.estimate_id = p_id;
  INSERT INTO public.calc_lines (id, company_id, estimate_id, section_id, position, kind, cost_category, label, unit, item_id,
         library_row_id, rate_id, rate_key, inputs, input_labels, ref_values, qty_typed, qty_formula, qty_origin, waste_bp, step, publishes,
         publishes_basis, percent_base, qty_net, qty, error_code, error_detail, unit_cost_centimes, cost_basis, cost_source,
         cost_source_at, cost_source_ref, percent_bp, rate_bp)
  SELECT (v_map ->> l.id::text)::uuid, c, v_id, (v_map ->> l.section_id::text)::uuid, l.position, l.kind, l.cost_category, l.label, l.unit,
         l.item_id, l.library_row_id, l.rate_id, l.rate_key, l.inputs, l.input_labels, l.ref_values, l.qty_typed, l.qty_formula, l.qty_origin,
         l.waste_bp, l.step, l.publishes, l.publishes_basis, l.percent_base, l.qty_net, l.qty, l.error_code, l.error_detail,
         l.unit_cost_centimes, l.cost_basis, l.cost_source, l.cost_source_at, l.cost_source_ref, l.percent_bp, l.rate_bp
    FROM public.calc_lines l WHERE l.estimate_id = p_id;
  PERFORM app._calc_recompute(v_id);
  RETURN app._event_end(p_event, 'calc_revise', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Freeze stamp on quotes (no column added)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_calc_quote_status() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF OLD.status::text = 'draft' AND NEW.status::text IN ('sent', 'accepted') THEN
    UPDATE public.calc_estimates e SET frozen_at = now()
     WHERE e.frozen_at IS NULL AND e.state = 'draft'
       AND e.id IN (SELECT k.estimate_id FROM public.calc_quote_links k
                     WHERE k.company_id = NEW.company_id AND k.quote_id = NEW.id AND k.detached_at IS NULL);
  ELSIF OLD.status::text = 'draft' AND NEW.status::text = 'cancelled' THEN
    -- a cancelled DRAFT releases the calculation (back to "brouillon, sans devis"); after sending, a refusal or a
    -- cancellation never unfreezes it
    DELETE FROM public.calc_quote_line_map m USING public.calc_quote_links k
     WHERE m.link_id = k.id AND k.company_id = NEW.company_id AND k.quote_id = NEW.id AND k.detached_at IS NULL;
    UPDATE public.calc_quote_links k SET detached_at = now()
     WHERE k.company_id = NEW.company_id AND k.quote_id = NEW.id AND k.detached_at IS NULL;
  END IF;
  RETURN NULL;
END $$;

CREATE TRIGGER quotes_calc_freeze AFTER UPDATE OF status ON public.quotes
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION app.tg_calc_quote_status();

-- ---------------------------------------------------------------------------------------------
-- 6. The Ventes guard
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_quote_guard(p_quote uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.calc_quote_links k
              WHERE k.company_id = app.current_company_id() AND k.quote_id = p_quote AND k.detached_at IS NULL) THEN
    RAISE EXCEPTION 'calc_linked';
  END IF;
END $$;

-- Restated from 0028:581 (its only definition). Changed: replacing the lines of a calculator-backed draft quote ->
-- calc_linked (app._calc_quote_guard); the validity date stays editable.
CREATE OR REPLACE FUNCTION app.update_quote(p_quote_id uuid, p_lines jsonb, p_valid_until date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    SELECT * INTO q FROM public.quotes x WHERE x.company_id = app.current_company_id() AND x.id = p_quote_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF q.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_lines IS NOT NULL THEN
      PERFORM app._calc_quote_guard(q.id); -- 1403
      PERFORM app._write_quote_lines(q.id, q.prices_include_vat, p_lines);
      UPDATE public.quotes SET estimate_cost_centimes = NULL, margin_bp = NULL
       WHERE id = q.id AND estimate_cost_centimes IS NOT NULL;
    END IF;
    UPDATE public.quotes SET valid_until = p_valid_until WHERE id = q.id AND valid_until IS DISTINCT FROM p_valid_until;
  END
  $$;

-- Restated from 0166:642 (its only definition). Changed: the calculator guard before the lines are replaced.
CREATE OR REPLACE FUNCTION app.rep_update_quote(p_quote uuid, p_lines jsonb, p_device_at timestamptz) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    q public.quotes%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('sales.own');
    q := app._rep_draft(p_quote);
    PERFORM app._json_array(p_lines);
    PERFORM app._calc_quote_guard(q.id); -- 1403
    PERFORM app._write_quote_lines(q.id, q.prices_include_vat, p_lines);
    UPDATE public.quotes SET device_at = p_device_at WHERE id = q.id AND device_at IS DISTINCT FROM p_device_at;
    RETURN q.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_spread(bigint[], bigint)', 'app._calc_default_vat()', 'app._calc_unit_id(text)', 'app._calc_published(uuid, text)',
    'app._calc_customer_lines(uuid)', 'app._calc_quote_json(jsonb, boolean)', 'app._calc_blockers(public.calc_estimates, text[])',
    'app._calc_checks(uuid)', 'app.calc_quote_preview(uuid)', 'app._calc_raise_blockers(text[])',
    'app._calc_after_write(public.calc_estimates, uuid, uuid, jsonb, boolean)',
    'app.calc_to_quote(uuid, uuid, integer, boolean, uuid, date)', 'app.calc_update_quote(uuid, integer, boolean)',
    'app.calc_detach_quote(uuid)', 'app.calc_revise(uuid, uuid)', 'app.tg_calc_quote_status()', 'app._calc_quote_guard(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_quote_preview(uuid)', 'app.calc_to_quote(uuid, uuid, integer, boolean, uuid, date)',
    'app.calc_update_quote(uuid, integer, boolean)', 'app.calc_detach_quote(uuid)', 'app.calc_revise(uuid, uuid)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
ALTER FUNCTION app.update_quote(uuid, jsonb, date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.update_quote(uuid, jsonb, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.update_quote(uuid, jsonb, date) TO app_user;
ALTER FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.rep_update_quote(uuid, jsonb, timestamptz) TO app_user;
