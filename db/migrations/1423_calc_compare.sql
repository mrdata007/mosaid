-- 1423: Calculateur de devis, phase 2e: version compare, « Et si… » (what-if), the reason of a new version, the
-- « Aléas / risque » cost category (architecture v2 section 5 versions; research 2026-12-05 addendum: version compare with
-- per-category deltas and a reason, what-if scenarios shown without saving, a labelled risk line, a fixed surcharge order).
-- REVIEW STOP: MONEY - Fable review.
--
-- No second money formula. Every figure comes from the engine that is already there (app._calc_recompute, 1402):
--   * a version compare READS the amounts the engine stored on both versions; nothing is recomputed;
--   * « Et si… » makes a throw-away copy of the calculation with THE copy code of « Nouvelle version » (app._calc_copy,
--     below), applies the temporary % changes to the copy through THE money write of the editor (app.calc_costs_set),
--     reads the amounts the engine stored on the copy, and rolls the whole sub-transaction back (the pattern of
--     app.calc_quote_preview, 1403). Nothing is written: no row, no audit line, no revision bump on the original, and it
--     works on a frozen calculation. « Créer une version avec ces changements » (app.calc_whatif_version) runs the same
--     copy and the same money write for real, so a saved version equals what the screen showed, to the centime.
--
-- What a % change touches (« acier +10 % », « main-d'œuvre +5 % »): per cost category, every active line of that category
-- that has a unit cost (new unit cost = round(unit cost x (10000 + pct) / 10000), a whole centime per unit like any typed
-- cost, same rule as the editor), and every percent line of that category (new percent = round(bp x (10000 + pct) / 10000)).
-- Quantities, margins and the customer view never change. A percent line placed after the changed lines follows them on
-- its own (frais généraux, aléas: their base moved), which is the fixed order of the surcharges: pertes (quantity) ->
-- frais généraux -> aléas / risque -> marge -> arrondi.
--
-- Matching sections and lines between two versions: « Nouvelle version » now records on every section and line the row
-- it was copied from (origin_id, kept from the first version: lineage = coalesce(origin_id, id)), so a renamed or moved
-- row is still the same row. Sections that share no lineage fall back to the same title (versions made before this
-- file); anything else is « ajouté » / « supprimé ».
--
-- Category attribution. Cost and price by category: in a 'lines' section each line's own stored amounts; in a 'per_unit'
-- section the section's stored cost and price are split across the categories of its unit lines in proportion to their
-- unit cost (largest remainder, ties by category name), so the categories add up to the calculation to the centime.

-- ---------------------------------------------------------------------------------------------
-- 1. Columns: reason of a version, lineage of a row
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.calc_estimates
  ADD COLUMN revise_reason text CHECK (revise_reason IS NULL OR (btrim(revise_reason) <> '' AND length(revise_reason) <= 300));
ALTER TABLE public.calc_sections ADD COLUMN origin_id uuid;
ALTER TABLE public.calc_lines ADD COLUMN origin_id uuid;

-- ---------------------------------------------------------------------------------------------
-- 2. The « Aléas / risque » cost category (a percent line kind with its own category)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  v_name text;
  v_def text;
BEGIN
  SELECT c.conname INTO v_name FROM pg_constraint c
   WHERE c.conrelid = 'public.calc_lines'::regclass AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%cost_category%' AND pg_get_constraintdef(c.oid) LIKE '%equipment%';
  IF v_name IS NULL THEN
    RAISE EXCEPTION 'calc_lines cost_category check not found';
  END IF;
  EXECUTE format('ALTER TABLE public.calc_lines DROP CONSTRAINT %I', v_name);
  ALTER TABLE public.calc_lines ADD CONSTRAINT calc_lines_cost_category_check
    CHECK (cost_category IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other'));

  -- The line writer validates the category inline. Its latest body is taken as it is in the database and gets the one
  -- new word (so a later or earlier restatement of the writer by another file is never overwritten with an old body).
  v_def := pg_get_functiondef('app._calc_apply_patch(uuid, jsonb, jsonb, boolean)'::regprocedure);
  IF position($q$'overhead', 'other')$q$ IN v_def) = 0 THEN
    RAISE EXCEPTION 'app._calc_apply_patch: category list not found';
  END IF;
  EXECUTE replace(v_def, $q$'overhead', 'other')$q$, $q$'overhead', 'risk', 'other')$q$);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. One copy code: « Nouvelle version » and « Et si… » both use it
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._calc_copy(p_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  v_id uuid;
  v_map jsonb;
BEGIN
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- serialise versions of the same job
  PERFORM 1 FROM public.calc_estimates x WHERE x.company_id = c AND x.id = e.root_id FOR UPDATE;
  IF (SELECT max(x.version) FROM public.calc_estimates x WHERE x.company_id = c AND x.root_id = e.root_id) >= 999 THEN
    RAISE EXCEPTION 'too_many';
  END IF;
  v_id := gen_random_uuid();
  INSERT INTO public.calc_estimates (id, company_id, root_id, version, title, customer_id, template_key, template_version, picture,
         origin, pricing_mode, discount_bp, price_rounding, vat_rate_bp, customer_mode, customer_label, customer_unit,
         customer_qty_from, key_unit, rate_keys, rate_bp, target_ht_centimes, created_by, revise_reason)
  SELECT v_id, c, e.root_id, (SELECT max(x.version) FROM public.calc_estimates x WHERE x.company_id = c AND x.root_id = e.root_id) + 1,
         e.title, e.customer_id, e.template_key, e.template_version, e.picture, e.origin, e.pricing_mode, e.discount_bp,
         e.price_rounding, e.vat_rate_bp, e.customer_mode, e.customer_label, e.customer_unit, e.customer_qty_from, e.key_unit,
         e.rate_keys, e.rate_bp, e.target_ht_centimes, app.current_user_id(), nullif(btrim(p_reason), '');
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
         customer_unit, customer_qty_from, vat_rate_bp, rate_bp, origin_id)
  SELECT (v_map ->> s.id::text)::uuid, c, v_id, (v_map ->> s.group_id::text)::uuid, s.position, s.title, s.mode, s.price_no, s.unit, s.qty,
         s.customer_mode, s.customer_unit, s.customer_qty_from, s.vat_rate_bp, s.rate_bp, coalesce(s.origin_id, s.id)
    FROM public.calc_sections s WHERE s.estimate_id = p_id;
  INSERT INTO public.calc_lines (id, company_id, estimate_id, section_id, position, kind, cost_category, label, unit, item_id,
         library_row_id, rate_id, rate_key, inputs, input_labels, ref_values, qty_typed, qty_formula, qty_origin, waste_bp, step, publishes,
         publishes_basis, percent_base, qty_net, qty, error_code, error_detail, unit_cost_centimes, cost_basis, cost_source,
         cost_source_at, cost_source_ref, percent_bp, rate_bp, origin_id)
  SELECT (v_map ->> l.id::text)::uuid, c, v_id, (v_map ->> l.section_id::text)::uuid, l.position, l.kind, l.cost_category, l.label, l.unit,
         l.item_id, l.library_row_id, l.rate_id, l.rate_key, l.inputs, l.input_labels, l.ref_values, l.qty_typed, l.qty_formula, l.qty_origin,
         l.waste_bp, l.step, l.publishes, l.publishes_basis, l.percent_base, l.qty_net, l.qty, l.error_code, l.error_detail,
         l.unit_cost_centimes, l.cost_basis, l.cost_source, l.cost_source_at, l.cost_source_ref, l.percent_bp, l.rate_bp,
         coalesce(l.origin_id, l.id)
    FROM public.calc_lines l WHERE l.estimate_id = p_id;
  PERFORM app._calc_recompute(v_id);
  RETURN v_id;
END $$;

-- « Nouvelle version » with the reason it was made (optional, 300 characters). The old quote is never touched.
DROP FUNCTION app.calc_revise(uuid, uuid);
CREATE FUNCTION app.calc_revise(p_event uuid, p_id uuid, p_reason text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_id uuid;
  h text;
BEGIN
  PERFORM app._calc_require('calc.use');
  IF p_reason IS NOT NULL AND length(btrim(p_reason)) > 300 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  h := md5(p_id::text || '|' || coalesce(btrim(p_reason), ''));
  v_id := app._event_begin(p_event, 'calc_revise', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_id := app._calc_copy(p_id, p_reason);
  RETURN app._event_end(p_event, 'calc_revise', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reading two calculations side by side (amounts the engine stored; nothing recomputed)
-- ---------------------------------------------------------------------------------------------

-- 'per_unit' sections: the section's stored cost and price split across the categories of its unit lines.
CREATE FUNCTION app._calc_alloc_per_unit(p_id uuid) RETURNS TABLE (section_id uuid, category text, cost bigint, price bigint)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  WITH w AS (
    SELECT s.id AS sid, l.cost_category AS cat, sum(coalesce(l.cost_centimes, 0))::numeric AS wt,
           coalesce(s.cost_centimes, 0)::numeric AS cost, coalesce(s.price_centimes, 0)::numeric AS price
      FROM public.calc_sections s JOIN public.calc_lines l ON l.section_id = s.id
     WHERE s.estimate_id = p_id AND s.mode = 'per_unit'
     GROUP BY s.id, l.cost_category, s.cost_centimes, s.price_centimes
  ), t AS (
    SELECT sid, sum(wt) AS tw FROM w GROUP BY sid
  ), x AS (
    -- share of each category = its weight / the total weight; with no weight at all the first category takes everything
    SELECT w.sid, w.cat, w.cost, w.price,
           CASE WHEN t.tw > 0 THEN w.wt WHEN row_number() OVER (PARTITION BY w.sid ORDER BY w.cat) = 1 THEN 1 ELSE 0 END AS num,
           CASE WHEN t.tw > 0 THEN t.tw ELSE 1 END AS den
      FROM w JOIN t ON t.sid = w.sid
  ), y AS (
    SELECT x.sid, x.cat, mod(x.cost * x.num, x.den) AS rc, (x.cost * x.num - mod(x.cost * x.num, x.den)) / x.den AS fc,
           mod(x.price * x.num, x.den) AS rp, (x.price * x.num - mod(x.price * x.num, x.den)) / x.den AS fp,
           x.cost, x.price
      FROM x
  ), z AS (
    SELECT y.sid, y.cat, y.fc, y.fp,
           y.cost - sum(y.fc) OVER (PARTITION BY y.sid) AS extra_c,
           y.price - sum(y.fp) OVER (PARTITION BY y.sid) AS extra_p,
           row_number() OVER (PARTITION BY y.sid ORDER BY y.rc DESC, y.cat) AS rank_c,
           row_number() OVER (PARTITION BY y.sid ORDER BY y.rp DESC, y.cat) AS rank_p
      FROM y
  )
  SELECT z.sid, z.cat,
         (z.fc + CASE WHEN z.rank_c <= z.extra_c THEN 1 ELSE 0 END)::bigint,
         (z.fp + CASE WHEN z.rank_p <= z.extra_p THEN 1 ELSE 0 END)::bigint
    FROM z
$$;

-- Stored cost and price by section and category (adds up to the calculation).
CREATE FUNCTION app._calc_cat_rows(p_id uuid) RETURNS TABLE (section_id uuid, category text, cost bigint, price bigint)
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT l.section_id, l.cost_category, coalesce(sum(l.cost_centimes), 0)::bigint, coalesce(sum(l.price_centimes), 0)::bigint
    FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id
   WHERE l.estimate_id = p_id AND s.mode = 'lines'
   GROUP BY l.section_id, l.cost_category
  UNION ALL
  SELECT a.section_id, a.category, a.cost, a.price FROM app._calc_alloc_per_unit(p_id) a
$$;

-- The header and totals of one calculation (stored amounts).
CREATE FUNCTION app._calc_side(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', e.id, 'version', e.version, 'title', e.title, 'reason', e.revise_reason,
    'status', app._calc_status(e.state, q.status::text), 'frozen', e.frozen_at IS NOT NULL, 'createdAt', e.created_at,
    'quoteNumber', CASE WHEN q.number IS NOT NULL THEN 'DV-' || q.year || '-' || lpad(q.number::text, 4, '0') END,
    'pricingMode', e.pricing_mode, 'rateBp', e.rate_bp,
    'costCentimes', coalesce(e.cost_centimes, 0), 'priceCentimes', coalesce(e.price_centimes, 0),
    'marginCentimes', coalesce(e.price_centimes, 0) - coalesce(e.cost_centimes, 0),
    'marginBp', CASE WHEN coalesce(e.price_centimes, 0) > 0
                     THEN round((e.price_centimes - coalesce(e.cost_centimes, 0))::numeric * 10000 / e.price_centimes)::integer END,
    'markupBp', CASE WHEN coalesce(e.cost_centimes, 0) > 0
                     THEN round((coalesce(e.price_centimes, 0) - e.cost_centimes)::numeric * 10000 / e.cost_centimes)::integer END,
    'costsMissing', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                       AND ((l.kind = 'percent' AND l.percent_bp IS NULL)
                            OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))),
    'quoteHtCentimes', q.ht_centimes)
    FROM public.calc_estimates e
    LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
    LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
   WHERE e.id = p_id
$$;

-- A against B: totals, categories, sections, changed lines. Deltas are B minus A.
CREATE FUNCTION app._calc_diff(p_a uuid, p_b uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  v_a jsonb := app._calc_side(p_a);
  v_b jsonb := app._calc_side(p_b);
  v_cats jsonb;
  v_secs jsonb;
  v_lines jsonb;
  v_total_lines integer;
BEGIN
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'category', z.c,
           'a', jsonb_build_object('costCentimes', z.ac, 'priceCentimes', z.ap, 'marginCentimes', z.ap - z.ac),
           'b', jsonb_build_object('costCentimes', z.bc, 'priceCentimes', z.bp, 'marginCentimes', z.bp - z.bc),
           'delta', jsonb_build_object('costCentimes', z.bc - z.ac, 'priceCentimes', z.bp - z.ap,
                                       'marginCentimes', (z.bp - z.bc) - (z.ap - z.ac))) ORDER BY z.ord), '[]'::jsonb)
    INTO v_cats
    FROM (SELECT k.c, k.ord, coalesce(a.cost, 0) AS ac, coalesce(a.price, 0) AS ap, coalesce(b.cost, 0) AS bc, coalesce(b.price, 0) AS bp
            FROM unnest(ARRAY['material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other']) WITH ORDINALITY k (c, ord)
            LEFT JOIN (SELECT r.category, sum(r.cost) AS cost, sum(r.price) AS price FROM app._calc_cat_rows(p_a) r GROUP BY r.category) a ON a.category = k.c
            LEFT JOIN (SELECT r.category, sum(r.cost) AS cost, sum(r.price) AS price FROM app._calc_cat_rows(p_b) r GROUP BY r.category) b ON b.category = k.c) z
   WHERE z.ac <> 0 OR z.bc <> 0 OR z.ap <> 0 OR z.bp <> 0;

  WITH sa AS (
    SELECT s.id, coalesce(s.origin_id, s.id) AS lin, s.title, s.position, coalesce(s.cost_centimes, 0) AS cost, coalesce(s.price_centimes, 0) AS price
      FROM public.calc_sections s WHERE s.estimate_id = p_a
  ), sb AS (
    SELECT s.id, coalesce(s.origin_id, s.id) AS lin, s.title, s.position, coalesce(s.cost_centimes, 0) AS cost, coalesce(s.price_centimes, 0) AS price
      FROM public.calc_sections s WHERE s.estimate_id = p_b
  ), m1 AS (
    SELECT sa.id AS aid, sb.id AS bid FROM sa JOIN sb ON sb.lin = sa.lin
  ), ra AS (
    SELECT sa.id, lower(sa.title) AS lt, row_number() OVER (PARTITION BY lower(sa.title) ORDER BY sa.position) AS rn
      FROM sa WHERE sa.id NOT IN (SELECT aid FROM m1)
  ), rb AS (
    SELECT sb.id, lower(sb.title) AS lt, row_number() OVER (PARTITION BY lower(sb.title) ORDER BY sb.position) AS rn
      FROM sb WHERE sb.id NOT IN (SELECT bid FROM m1)
  ), m AS (
    SELECT aid, bid FROM m1
    UNION ALL
    SELECT ra.id, rb.id FROM ra JOIN rb ON rb.lt = ra.lt AND rb.rn = ra.rn
  ), j AS (
    SELECT sa.id AS aid, sa.title AS atitle, sa.position AS apos, sa.cost AS acost, sa.price AS aprice,
           sb.id AS bid, sb.title AS btitle, sb.position AS bpos, sb.cost AS bcost, sb.price AS bprice
      FROM sa FULL JOIN m ON m.aid = sa.id FULL JOIN sb ON sb.id = m.bid
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'title', coalesce(j.btitle, j.atitle),
           'titleBefore', CASE WHEN j.aid IS NOT NULL AND j.bid IS NOT NULL AND j.atitle <> j.btitle THEN j.atitle END,
           'status', CASE WHEN j.aid IS NULL THEN 'added' WHEN j.bid IS NULL THEN 'removed'
                          WHEN j.acost <> j.bcost OR j.aprice <> j.bprice THEN 'changed' ELSE 'same' END,
           'a', CASE WHEN j.aid IS NULL THEN NULL
                     ELSE jsonb_build_object('costCentimes', j.acost, 'priceCentimes', j.aprice, 'marginCentimes', j.aprice - j.acost) END,
           'b', CASE WHEN j.bid IS NULL THEN NULL
                     ELSE jsonb_build_object('costCentimes', j.bcost, 'priceCentimes', j.bprice, 'marginCentimes', j.bprice - j.bcost) END,
           'delta', jsonb_build_object('costCentimes', coalesce(j.bcost, 0) - coalesce(j.acost, 0),
                                       'priceCentimes', coalesce(j.bprice, 0) - coalesce(j.aprice, 0),
                                       'marginCentimes', (coalesce(j.bprice, 0) - coalesce(j.bcost, 0)) - (coalesce(j.aprice, 0) - coalesce(j.acost, 0))))
           ORDER BY coalesce(j.bpos, j.apos), j.apos), '[]'::jsonb)
    INTO v_secs FROM j;

  WITH la AS (
    SELECT l.id, coalesce(l.origin_id, l.id) AS lin, l.label, l.kind, l.cost_category AS cat, l.qty, l.unit_cost_centimes AS uc,
           l.percent_bp AS pbp, l.cost_centimes AS cost, s.title AS stitle, s.mode = 'per_unit' AS pu
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = p_a
  ), lb AS (
    SELECT l.id, coalesce(l.origin_id, l.id) AS lin, l.label, l.kind, l.cost_category AS cat, l.qty, l.unit_cost_centimes AS uc,
           l.percent_bp AS pbp, l.cost_centimes AS cost, s.title AS stitle, s.mode = 'per_unit' AS pu
      FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = p_b
  ), j AS (
    SELECT la.id AS aid, la.label AS alabel, la.cat AS acat, la.qty AS aqty, la.uc AS auc, la.pbp AS apbp, la.cost AS acost,
           lb.id AS bid, lb.label AS blabel, lb.cat AS bcat, lb.qty AS bqty, lb.uc AS buc, lb.pbp AS bpbp, lb.cost AS bcost,
           coalesce(lb.kind, la.kind) AS kind, coalesce(lb.stitle, la.stitle) AS stitle, coalesce(lb.pu, la.pu) AS pu
      FROM la FULL JOIN lb ON lb.lin = la.lin
  ), d AS (
    SELECT j.*, CASE WHEN j.aid IS NULL THEN 'added' WHEN j.bid IS NULL THEN 'removed' ELSE 'changed' END AS status,
           coalesce(j.bcost, 0) - coalesce(j.acost, 0) AS dcost
      FROM j
     WHERE j.aid IS NULL OR j.bid IS NULL OR j.alabel IS DISTINCT FROM j.blabel OR j.acat IS DISTINCT FROM j.bcat
        OR j.aqty IS DISTINCT FROM j.bqty OR j.auc IS DISTINCT FROM j.buc OR j.apbp IS DISTINCT FROM j.bpbp
        OR j.acost IS DISTINCT FROM j.bcost
  )
  SELECT count(*)::integer,
         coalesce(jsonb_agg(jsonb_build_object(
           'label', coalesce(x.blabel, x.alabel), 'sectionTitle', x.stitle, 'kind', x.kind,
           'category', coalesce(x.bcat, x.acat), 'perUnit', x.pu, 'status', x.status,
           'a', CASE WHEN x.aid IS NULL THEN NULL ELSE jsonb_build_object('qty', trim_scale(x.aqty)::text, 'unitCostCentimes', x.auc,
                  'percentBp', x.apbp, 'costCentimes', x.acost) END,
           'b', CASE WHEN x.bid IS NULL THEN NULL ELSE jsonb_build_object('qty', trim_scale(x.bqty)::text, 'unitCostCentimes', x.buc,
                  'percentBp', x.bpbp, 'costCentimes', x.bcost) END,
           'deltaCostCentimes', x.dcost) ORDER BY abs(x.dcost) DESC, coalesce(x.blabel, x.alabel)) FILTER (WHERE x.rn <= 300), '[]'::jsonb)
    INTO v_total_lines, v_lines
    FROM (SELECT d.*, row_number() OVER (ORDER BY abs(d.dcost) DESC, coalesce(d.blabel, d.alabel)) AS rn FROM d) x;

  RETURN jsonb_build_object(
    'a', v_a, 'b', v_b,
    'delta', jsonb_build_object(
      'costCentimes', (v_b ->> 'costCentimes')::bigint - (v_a ->> 'costCentimes')::bigint,
      'priceCentimes', (v_b ->> 'priceCentimes')::bigint - (v_a ->> 'priceCentimes')::bigint,
      'marginCentimes', (v_b ->> 'marginCentimes')::bigint - (v_a ->> 'marginCentimes')::bigint,
      -- the margin rate moved by this many basis points (null when a side has no price)
      'marginBp', CASE WHEN v_a ->> 'marginBp' IS NOT NULL AND v_b ->> 'marginBp' IS NOT NULL
                       THEN (v_b ->> 'marginBp')::integer - (v_a ->> 'marginBp')::integer END),
    'categories', v_cats, 'sections', v_secs, 'lines', v_lines, 'linesTotal', v_total_lines);
END $$;

-- calc.price. Two versions of the same job, side by side. Deltas are B minus A.
CREATE FUNCTION app.calc_compare(p_a uuid, p_b uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_ra uuid;
  v_rb uuid;
BEGIN
  PERFORM app._calc_require('calc.price');
  SELECT x.root_id INTO v_ra FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_a;
  SELECT x.root_id INTO v_rb FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_b;
  IF v_ra IS NULL OR v_rb IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF v_ra <> v_rb THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  RETURN app._calc_diff(p_a, p_b);
END $$;

-- calc.use. The versions of a job, newest first, with the reason each was made. Money only with calc.price.
CREATE FUNCTION app.calc_versions(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_root uuid;
  m boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT x.root_id INTO v_root FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF v_root IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_price();
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'id', e.id, 'version', e.version, 'reason', e.revise_reason, 'status', app._calc_status(e.state, q.status::text),
             'frozen', e.frozen_at IS NOT NULL, 'createdAt', e.created_at,
             'quoteNumber', CASE WHEN q.number IS NOT NULL THEN 'DV-' || q.year || '-' || lpad(q.number::text, 4, '0') END,
             'costCentimes', CASE WHEN m THEN coalesce(e.cost_centimes, 0) END,
             'priceCentimes', CASE WHEN m THEN coalesce(e.price_centimes, 0) END,
             'quoteHtCentimes', CASE WHEN m THEN q.ht_centimes END) ORDER BY e.version DESC)
      FROM public.calc_estimates e
      LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
      LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
     WHERE e.company_id = c AND e.root_id = v_root), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 5. « Et si… »: temporary % per cost category, computed on a throw-away copy, never saved
-- ---------------------------------------------------------------------------------------------

-- [{category, pctBp}] : 1 to 8 distinct categories, pctBp -10000 .. 100000 (-100 % .. +1000 %).
CREATE FUNCTION app._calc_whatif_check(p_changes jsonb) RETURNS void
  LANGUAGE plpgsql IMMUTABLE SET search_path = app, public, pg_temp AS $$
DECLARE
  x jsonb;
  v_seen text[] := '{}';
BEGIN
  PERFORM app._json_array(p_changes);
  IF jsonb_array_length(p_changes) < 1 OR jsonb_array_length(p_changes) > 8 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  FOR x IN SELECT value FROM jsonb_array_elements(p_changes) LOOP
    PERFORM app._json_keys(x, ARRAY['category', 'pctBp']);
    IF x ->> 'category' IS NULL OR x ->> 'category' NOT IN ('material', 'labour', 'subcontract', 'equipment', 'transport', 'overhead', 'risk', 'other')
       OR (x ->> 'category') = ANY (v_seen) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_seen := v_seen || (x ->> 'category');
    IF app._j_int(x, 'pctBp') < -10000 OR app._j_int(x, 'pctBp') > 100000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
  END LOOP;
END $$;

-- The calc.costs_set rows of the changes, for the lines of calculation p_id: the ONE place that says what a % change touches.
CREATE FUNCTION app._calc_whatif_lines(p_id uuid, p_changes jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = app, public, pg_temp AS $$
  SELECT coalesce(jsonb_agg(
           CASE WHEN l.kind = 'percent'
                THEN jsonb_build_object('lineId', l.id,
                       'percentBp', round(l.percent_bp::numeric * (10000 + ch.pct) / 10000)::integer)
                ELSE jsonb_build_object('lineId', l.id,
                       'unitCostCentimes', round(l.unit_cost_centimes::numeric * (10000 + ch.pct) / 10000)::bigint) END
           ORDER BY s.position, l.position), '[]'::jsonb)
    FROM public.calc_lines l
    JOIN public.calc_sections s ON s.id = l.section_id
    JOIN (SELECT x ->> 'category' AS category, (x ->> 'pctBp')::integer AS pct FROM jsonb_array_elements(p_changes) x) ch ON ch.category = l.cost_category
   WHERE l.estimate_id = p_id AND l.error_code IS NULL
     AND ((l.kind = 'percent' AND l.percent_bp IS NOT NULL) OR (l.kind <> 'percent' AND l.unit_cost_centimes IS NOT NULL))
$$;

-- calc.price. What the calculation would be with the changes: A = as it is, B = with the changes. Nothing is written:
-- the copy and its money write run in a sub-transaction that is rolled back. Works on a frozen calculation.
CREATE FUNCTION app.calc_whatif(p_id uuid, p_changes jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_copy uuid;
  v_lines jsonb;
  v_result jsonb;
BEGIN
  PERFORM app._calc_require('calc.price');
  IF NOT EXISTS (SELECT 1 FROM public.calc_estimates x WHERE x.company_id = app.current_company_id() AND x.id = p_id) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  PERFORM app._calc_whatif_check(p_changes);
  BEGIN
    v_copy := app._calc_copy(p_id, NULL);
    v_lines := app._calc_whatif_lines(v_copy, p_changes);
    IF jsonb_array_length(v_lines) > 0 THEN
      PERFORM app.calc_costs_set(v_copy, 1, v_lines);
    END IF;
    v_result := app._calc_diff(p_id, v_copy);
    RAISE EXCEPTION 'calc_whatif_done';
  EXCEPTION
    WHEN raise_exception THEN
      IF SQLERRM <> 'calc_whatif_done' THEN
        RAISE;
      END IF;
  END;
  -- the copy is gone: it has no id and no version number to show
  RETURN jsonb_set(jsonb_set(v_result, '{b,id}', 'null'::jsonb), '{b,version}', 'null'::jsonb);
END $$;

-- calc.price. « Créer une version avec ces changements »: the same copy and the same money write, kept. Replay-safe.
CREATE FUNCTION app.calc_whatif_version(p_event uuid, p_id uuid, p_changes jsonb, p_reason text DEFAULT NULL) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_id uuid;
  v_lines jsonb;
  h text;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app._calc_require('calc.price');
  IF p_reason IS NOT NULL AND length(btrim(p_reason)) > 300 THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app._calc_whatif_check(p_changes);
  h := md5(p_id::text || '|' || p_changes::text || '|' || coalesce(btrim(p_reason), ''));
  v_id := app._event_begin(p_event, 'calc_whatif_version', h);
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;
  v_id := app._calc_copy(p_id, p_reason);
  v_lines := app._calc_whatif_lines(v_id, p_changes);
  IF jsonb_array_length(v_lines) = 0 THEN
    -- nothing in the calculation has that category (or no cost to change): no empty version
    RAISE EXCEPTION 'invalid_event';
  END IF;
  PERFORM app.calc_costs_set(v_id, 1, v_lines);
  RETURN app._event_end(p_event, 'calc_whatif_version', h, v_id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_copy(uuid, text)', 'app.calc_revise(uuid, uuid, text)', 'app._calc_alloc_per_unit(uuid)', 'app._calc_cat_rows(uuid)',
    'app._calc_side(uuid)', 'app._calc_diff(uuid, uuid)', 'app.calc_compare(uuid, uuid)', 'app.calc_versions(uuid)',
    'app._calc_whatif_check(jsonb)', 'app._calc_whatif_lines(uuid, jsonb)', 'app.calc_whatif(uuid, jsonb)',
    'app.calc_whatif_version(uuid, uuid, jsonb, text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_revise(uuid, uuid, text)', 'app.calc_compare(uuid, uuid)', 'app.calc_versions(uuid)', 'app.calc_whatif(uuid, jsonb)',
    'app.calc_whatif_version(uuid, uuid, jsonb, text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
