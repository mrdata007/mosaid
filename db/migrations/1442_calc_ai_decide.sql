-- 1442: Calculateur de devis, phase 4a, Mosaid IA: a person reads and decides the proposals (1440 / 1441 made them).
-- REVIEW STOP: AI path + money (the supplier's printed prices enter a company price list here, and only here).
--
-- Every function below checks its right and refuses every AI channel (app._calc_require: the calc wall), so no model session and
-- no connector can read, decide or write anything through them.
--   app.calc_ai_state()                    calc.use: which helps are on for the caller (switch ON, rights, plan, pack): the screen
--                                          shows only those
--   app.calc_ai_drafts_list(status)        calc.use sees the suggest proposals; a bordereau one needs tenders.view + Marchés plan + pack
--                                          (as the begin); the calc_prices ones need calc.templates AND calc.price and not a
--                                          site-scoped person (printed prices are money, 1446)
--   app.calc_ai_draft_decide(id, result, accepted)   calc.use: a calc_lines proposal is closed as accepted (the person has applied the
--                                          lines they kept through the ordinary calc.create / calc.save, as themselves, with every
--                                          rule of those writers: revision, freeze, bounds), or only the ones they kept (accepted count)
--   app.calc_ai_reject(id, reason)         calc.use (calc_lines) / calc.templates (calc_prices)
--   app.calc_ai_old_prices(supplier, keys) calc.templates: for each row key, the newest price of that supplier already in the
--                                          company's lists (old price -> printed price), NULL when there is none
--   app.calc_ai_accept_prices(id, supplier, date, basis, rows)   calc.templates + calc.price: the rows the person kept (idx = the row of the proposal,
--                                          values as the person left them) are written into the supplier's list of that day
--                                          (1419: found or made; a row of the same key is updated in place, version + 1), never
--                                          deleted, never applied to a calculation. The proposal is closed as accepted.
-- Nothing here is reachable by the AI helps themselves (1441): begin / finish never call these.

-- Which helps the caller may use now: the company's switch is ON and the caller has the rights, plan and pack the begin asks.
CREATE FUNCTION app.calc_ai_state() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_lines boolean;
    v_prices boolean;
  BEGIN
    PERFORM app._calc_require('calc.use');
    SELECT coalesce(bool_or(s.enabled) FILTER (WHERE s.doc_type = 'calc_lines'), false),
           coalesce(bool_or(s.enabled) FILTER (WHERE s.doc_type = 'calc_prices'), false)
      INTO v_lines, v_prices FROM public.ai_doc_switches s WHERE s.company_id = c AND s.doc_type IN ('calc_lines', 'calc_prices');
    RETURN jsonb_build_object(
      'suggest', v_lines,
      'bordereau', v_lines AND (app.has_permission('tenders.view') AND app.company_plan_tier() = 'marches' AND app.construction_pack_on()),
      'prices', v_prices AND app.has_permission('calc.templates') AND app._calc_can_price());
  END
  $$;

CREATE FUNCTION app.calc_ai_drafts_list(p_status text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_templates boolean;
    v_tenders boolean;
  BEGIN
    PERFORM app._calc_require('calc.use');
    v_templates := app.has_permission('calc.templates') AND app._calc_can_price();
    v_tenders := app.has_permission('tenders.view') AND app.company_plan_tier() = 'marches' AND app.construction_pack_on();
    IF p_status IS NOT NULL AND p_status NOT IN ('proposed', 'accepted', 'rejected') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'kind', d.kind, 'status', d.status, 'payload', d.payload,
               'createdAtLocal', app.casablanca_local(d.created_at),
               'createdByName', (SELECT u.display_name FROM public.users u WHERE u.id = d.created_by),
               'decidedAtLocal', CASE WHEN d.decided_at IS NULL THEN NULL ELSE app.casablanca_local(d.decided_at) END,
               'resultId', d.result_id, 'rejectReason', d.reject_reason,
               'documentName', CASE WHEN d.kind = 'calc_prices'
                                    THEN (SELECT left(x.name, 200) FROM public.drive_documents x
                                           WHERE x.company_id = c AND x.id = (d.payload ->> 'documentId')::uuid AND app.drive_can_read(x.id)) END)
             ORDER BY d.created_at DESC, d.id)
        FROM (SELECT * FROM public.ai_drafts x
               WHERE x.company_id = c AND x.kind IN ('calc_lines', 'calc_prices') AND (p_status IS NULL OR x.status = p_status)
                 AND (x.kind = 'calc_lines' OR v_templates)
                 AND (x.payload ->> 'task' IS DISTINCT FROM 'bordereau' OR v_tenders)
               ORDER BY x.created_at DESC, x.id LIMIT 50) d), '[]'::jsonb);
  END
  $$;

-- The draft of the caller's company and kind, locked, still waiting.
CREATE FUNCTION app._calc_ai_draft_open(p_id uuid, p_kind text) RETURNS public.ai_drafts
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.ai_drafts%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = app.current_company_id() AND d.id = p_id AND d.kind = p_kind FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN r;
  END
  $$;

CREATE FUNCTION app.calc_ai_draft_decide(p_id uuid, p_result uuid, p_accepted integer) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.ai_drafts%ROWTYPE;
  BEGIN
    PERFORM app._calc_require('calc.use');
    r := app._calc_ai_draft_open(p_id, 'calc_lines');
    IF r.payload ->> 'task' = 'bordereau' AND NOT (app.has_permission('tenders.view') AND app.company_plan_tier() = 'marches' AND app.construction_pack_on()) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_accepted IS NULL OR p_accepted NOT BETWEEN 0 AND 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_result IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_result) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.ai_drafts SET status = 'accepted', decided_by = app.current_user_id(), decided_at = now(), result_id = p_result,
           note = left(p_accepted::text || ' / ' || jsonb_array_length(payload -> 'lines')::text, 1000)
     WHERE id = r.id;
    RETURN true;
  END
  $$;

CREATE FUNCTION app.calc_ai_reject(p_id uuid, p_reason text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.ai_drafts%ROWTYPE;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  BEGIN
    PERFORM app._calc_require('calc.use');
    SELECT * INTO r FROM public.ai_drafts d WHERE d.company_id = app.current_company_id() AND d.id = p_id AND d.kind IN ('calc_lines', 'calc_prices') FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.kind = 'calc_prices' THEN
      PERFORM app._calc_require('calc.templates');
      PERFORM app._calc_require('calc.price');
    END IF;
    IF r.payload ->> 'task' = 'bordereau' AND NOT (app.has_permission('tenders.view') AND app.company_plan_tier() = 'marches' AND app.construction_pack_on()) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_reason IS NOT NULL AND length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF r.status <> 'proposed' THEN
      RETURN false;
    END IF;
    UPDATE public.ai_drafts SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now(), reject_reason = v_reason WHERE id = r.id;
    RETURN true;
  END
  $$;

CREATE FUNCTION app.calc_ai_old_prices(p_supplier text, p_keys text[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_supplier text := btrim(coalesce(p_supplier, ''));
  BEGIN
    PERFORM app._calc_require('calc.templates');
    PERFORM app._calc_require('calc.price');
    IF p_keys IS NULL OR cardinality(p_keys) > 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(
               (SELECT jsonb_build_object('costCentimes', r.unit_cost_centimes, 'listDate', l.list_date)
                  FROM public.calc_price_list_rows r JOIN public.calc_price_lists l ON l.company_id = r.company_id AND l.id = r.list_id
                 WHERE r.company_id = c AND lower(btrim(l.supplier)) = lower(v_supplier) AND r.ref_key = k.key
                 ORDER BY l.list_date DESC, r.updated_at DESC LIMIT 1) ORDER BY k.ord)
        FROM unnest(p_keys) WITH ORDINALITY AS k(key, ord)), '[]'::jsonb);
  END
  $$;

CREATE FUNCTION app.calc_ai_accept_prices(p_id uuid, p_supplier text, p_date date, p_basis text, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.ai_drafts%ROWTYPE;
    v_supplier text := btrim(coalesce(p_supplier, ''));
    l public.calc_price_lists%ROWTYPE;
    x jsonb;
    w public.calc_price_list_rows%ROWTYPE;
    v_idx integer;
    v_seen integer[] := '{}';
    v_ref text;
    v_key text;
    v_designation text;
    v_unit text;
    v_cost bigint;
    v_vat integer;
    v_created integer := 0;
    v_updated integer := 0;
    v_same integer := 0;
    v_source text;
  BEGIN
    PERFORM app._calc_require('calc.templates');
    PERFORM app._calc_require('calc.price');
    r := app._calc_ai_draft_open(p_id, 'calc_prices');
    IF p_basis IS NULL OR p_basis NOT IN ('ht', 'ttc') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF v_supplier = '' OR length(v_supplier) > 120 OR p_date IS NULL OR p_date > (now() AT TIME ZONE 'Africa/Casablanca')::date
       OR jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT left(x.name, 200) INTO v_source FROM public.drive_documents x WHERE x.company_id = c AND x.id = (r.payload ->> 'documentId')::uuid;
    SELECT * INTO l FROM public.calc_price_lists z WHERE z.company_id = c AND lower(btrim(z.supplier)) = lower(v_supplier) AND z.list_date = p_date FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.calc_price_lists (company_id, supplier, list_date, name, source_file, created_by)
      VALUES (c, v_supplier, p_date, 'Liste ' || v_supplier || ' ' || p_date::text, v_source, app.current_user_id())
      RETURNING * INTO l;
    ELSIF v_source IS NOT NULL AND l.source_file IS DISTINCT FROM v_source THEN
      UPDATE public.calc_price_lists SET source_file = v_source, updated_at = now() WHERE id = l.id RETURNING * INTO l;
    END IF;
    FOR x IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
      PERFORM app._json_keys(x, ARRAY['idx', 'ref', 'refKey', 'designation', 'unit', 'unitCostCentimes', 'vatRateBp']);
      v_idx := (x ->> 'idx')::integer;
      IF v_idx IS NULL OR v_idx < 0 OR v_idx >= jsonb_array_length(r.payload -> 'rows') OR v_idx = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_seen := v_seen || v_idx;
      v_ref := nullif(btrim(coalesce(x ->> 'ref', '')), '');
      v_key := btrim(coalesce(x ->> 'refKey', ''));
      v_designation := btrim(coalesce(x ->> 'designation', ''));
      v_unit := nullif(btrim(coalesce(x ->> 'unit', '')), '');
      v_cost := (x ->> 'unitCostCentimes')::bigint;
      v_vat := (x ->> 'vatRateBp')::integer;
      IF v_key = '' OR length(v_key) > 80 OR v_designation = '' OR length(v_designation) > 300 OR (v_ref IS NOT NULL AND length(v_ref) > 60)
         OR (v_unit IS NOT NULL AND length(v_unit) > 20) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF v_cost IS NULL OR v_cost < 0 OR v_cost > 1000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      IF v_vat IS NOT NULL AND v_vat NOT BETWEEN 0 AND 10000 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      -- Prices printed TTC (the person's choice for the whole list): each row is brought to HT with the VAT rate read on it,
      -- rounded half away from zero once; a row with no VAT read cannot be converted and refuses the whole acceptance.
      IF p_basis = 'ttc' THEN
        IF v_vat IS NULL THEN
          RAISE EXCEPTION 'vat_missing';
        END IF;
        v_cost := round(v_cost::numeric * 10000 / (10000 + v_vat))::bigint;
      END IF;
      SELECT * INTO w FROM public.calc_price_list_rows z WHERE z.list_id = l.id AND z.ref_key = v_key FOR UPDATE;
      IF NOT FOUND THEN
        IF (SELECT count(*) FROM public.calc_price_list_rows z WHERE z.list_id = l.id) >= app._calc_pl_max_rows() THEN
          RAISE EXCEPTION 'too_many';
        END IF;
        INSERT INTO public.calc_price_list_rows (company_id, list_id, ref, ref_key, designation, unit, unit_cost_centimes, vat_rate_bp, supplier, price_date)
        VALUES (c, l.id, v_ref, v_key, v_designation, v_unit, v_cost, v_vat, v_supplier, p_date);
        v_created := v_created + 1;
      ELSIF w.ref IS NOT DISTINCT FROM v_ref AND w.designation = v_designation AND w.unit IS NOT DISTINCT FROM v_unit
            AND w.unit_cost_centimes = v_cost AND w.vat_rate_bp IS NOT DISTINCT FROM v_vat AND w.supplier IS NOT DISTINCT FROM v_supplier
            AND w.price_date IS NOT DISTINCT FROM p_date THEN
        v_same := v_same + 1;
      ELSE
        UPDATE public.calc_price_list_rows
           SET ref = v_ref, designation = v_designation, unit = v_unit, unit_cost_centimes = v_cost, vat_rate_bp = v_vat,
               supplier = v_supplier, price_date = p_date, version = version + 1, updated_at = now()
         WHERE id = w.id;
        v_updated := v_updated + 1;
      END IF;
    END LOOP;
    UPDATE public.calc_price_lists SET updated_at = now() WHERE id = l.id;
    UPDATE public.ai_drafts SET status = 'accepted', decided_by = app.current_user_id(), decided_at = now(), result_id = l.id,
           note = left(jsonb_array_length(p_rows)::text || ' / ' || jsonb_array_length(r.payload -> 'rows')::text, 1000)
     WHERE id = r.id;
    RETURN jsonb_build_object('listId', l.id, 'created', v_created, 'updated', v_updated, 'same', v_same);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_ai_draft_open(uuid, text)', 'app.calc_ai_state()', 'app.calc_ai_drafts_list(text)', 'app.calc_ai_draft_decide(uuid, uuid, integer)',
    'app.calc_ai_reject(uuid, text)', 'app.calc_ai_old_prices(text, text[])', 'app.calc_ai_accept_prices(uuid, text, date, text, jsonb)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_ai_state()', 'app.calc_ai_drafts_list(text)', 'app.calc_ai_draft_decide(uuid, uuid, integer)', 'app.calc_ai_reject(uuid, text)',
    'app.calc_ai_old_prices(text, text[])', 'app.calc_ai_accept_prices(uuid, text, date, text, jsonb)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
