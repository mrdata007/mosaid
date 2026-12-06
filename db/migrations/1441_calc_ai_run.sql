-- 1441: Calculateur de devis, phase 4a, Mosaid IA: begin and finish of one call (the API calls the model in between).
-- See 1440 for the whole picture. REVIEW STOP: AI path + what reaches a model (D14: no price, cost, rate, margin or hint).
--
-- app.calc_ai_begin(event, task, text, tender, from, document)    calc.use (suggest, bordereau) / calc.templates (prices)
--   SECURITY DEFINER, called by the API process with the AI-channel flag set (like 0141) and checking the caller's rights itself
--   (the calc wall cannot be used here: it would refuse the AI channel). It must read nothing a model may not see, so every read
--   below names its columns. THE WHOLE list of company data that may reach the model is the `facts` it returns:
--     suggest   : the person's description (<= 500 characters) + for each template visible to the company: key, French and
--                 Arabic name, and for each variable its key, French label and unit. No formula, no rate, no price.
--     bordereau : up to 200 lines of the tender, in order from `from`: position, kind (section / prix), price number,
--                 designation, unit, quantity. Not the unit price, VAT, amount, estimated cost or item of a line, not the buyer.
--                 Needs tenders.view, the Marchés plan and the construction pack (as every tender op), a tender with lines.
--     prices    : the id and name of ONE Drive document the caller may read (never an RH / identity / HR-routed paper:
--                 app._ai_filing_walled; never a paper linked to a tender, contract, decompte or guarantee: it may hold our priced offer).
--                 Needs calc.templates AND calc.price, not a site-scoped person (as every price-list function, 1446). The API reads its bytes as the caller and sends them with no company data.
--   Order: replay (same event + same request -> the same run, nothing re-run) · switch (calc_lines / calc_prices, OFF when
--   no row: ai_disabled) · model priced · inputs · plan quota (the monthly AI documents, 0420) · budget (0140: spent + runs
--   in flight + the worst case of this call, ai_budget_exceeded) · the run row, which is also the reservation.
--   Quota and budget refusals are both ai_budget_exceeded.
-- app.calc_ai_finish(run, ok, payload, flags, error, model, tokens...)   internal op, the person who began it, nobody else
--   Validates the payload (closed key lists, at most 200 lines, no money key in a calc_lines proposal), stores the proposal in
--   ai_drafts and writes the ONE ai_usage row (cost computed here from the tokens, a failed call too). Only from en_cours;
--   again -> the stored outcome (replay).

-- The key lists, one place: what a proposal may carry. Nothing in a calc_lines proposal can be a money field.
CREATE FUNCTION app._calc_ai_check_payload(p_task text, p jsonb) RETURNS void
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_list text;
    v_keys text[];
    e jsonb;
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) <> 'object' OR octet_length(p::text) > 262144 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_task = 'suggest' THEN
      PERFORM app._json_keys(p, ARRAY['task', 'templateKey', 'title', 'lines', 'flags']);
      v_list := 'lines'; v_keys := ARRAY['key', 'label', 'unit', 'qty'];
    ELSIF p_task = 'bordereau' THEN
      PERFORM app._json_keys(p, ARRAY['task', 'tenderId', 'from', 'title', 'groups', 'lines', 'flags']);
      v_list := 'lines'; v_keys := ARRAY['group', 'priceNo', 'label', 'unit', 'qty', 'qtyGuessed'];
    ELSIF p_task = 'prices' THEN
      PERFORM app._json_keys(p, ARRAY['task', 'documentId', 'supplier', 'listDate', 'rows', 'flags']);
      v_list := 'rows'; v_keys := ARRAY['ref', 'designation', 'unit', 'unitCostCentimes', 'vatRateBp', 'page', 'box'];
    ELSE
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p ->> 'task' IS DISTINCT FROM p_task OR jsonb_typeof(p -> v_list) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p -> v_list) NOT BETWEEN (CASE WHEN p_task = 'suggest' THEN 0 ELSE 1 END) AND 200
       OR (p ? 'flags' AND (jsonb_typeof(p -> 'flags') <> 'array' OR jsonb_array_length(p -> 'flags') > 10)) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR e IN SELECT value FROM jsonb_array_elements(p -> v_list) LOOP
      PERFORM app._json_keys(e, v_keys);
    END LOOP;
    IF p_task = 'bordereau' AND jsonb_typeof(coalesce(p -> 'groups', '[]'::jsonb)) <> 'array' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_task = 'bordereau' THEN
      FOR e IN SELECT value FROM jsonb_array_elements(coalesce(p -> 'groups', '[]'::jsonb)) LOOP
        PERFORM app._json_keys(e, ARRAY['title']);
      END LOOP;
    END IF;
  END
  $$;

CREATE FUNCTION app.calc_ai_begin(p_event uuid, p_task text, p_text text, p_tender uuid, p_from integer, p_document uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_user uuid := app.current_user_id();
    v_switch text;
    v_usage_task text;
    v_model text;
    v_hash text;
    v_run public.calc_ai_runs%ROWTYPE;
    v_facts jsonb;
    v_text text := nullif(btrim(coalesce(p_text, '')), '');
    v_from integer := coalesce(p_from, 0);
    v_quota integer;
    v_n integer;
    d public.drive_documents%ROWTYPE;
  BEGIN
    IF c IS NULL OR v_user IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF app.is_connector() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_event IS NULL OR p_task IS NULL OR p_task NOT IN ('suggest', 'bordereau', 'prices') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_task = 'prices' THEN
      PERFORM app.require_permission('calc.templates');
      IF NOT app.has_permission('calc.price') OR app.stock_site_scoped() THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
    ELSE
      PERFORM app.require_permission('calc.use');
    END IF;
    v_switch := CASE p_task WHEN 'prices' THEN 'calc_prices' ELSE 'calc_lines' END;
    v_usage_task := v_switch;
    v_hash := md5(jsonb_build_array(p_task, v_text, p_tender, v_from, p_document)::text);

    PERFORM pg_advisory_xact_lock(hashtextextended('calc_ai_run:' || c::text || ':' || p_event::text, 0));
    SELECT * INTO v_run FROM public.calc_ai_runs r WHERE r.company_id = c AND r.client_event_id = p_event;
    IF FOUND THEN
      IF v_run.request_hash <> v_hash OR v_run.task <> p_task OR v_run.created_by <> v_user THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN jsonb_build_object('runId', v_run.id, 'replay', true, 'status', v_run.status, 'draftId', v_run.draft_id,
                                'model', v_run.model, 'errorCode', v_run.error_code);
    END IF;

    SELECT s.model INTO v_model FROM app._ai_task_switch(v_switch) s;
    PERFORM app._ai_price(v_model, 0);

    -- ---- the facts: the only company data a model may get -------------------------------------------------------
    IF p_task = 'suggest' THEN
      IF v_text IS NULL OR length(v_text) NOT BETWEEN 3 AND 500 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      SELECT jsonb_build_object('description', v_text, 'templates', coalesce(jsonb_agg(
               jsonb_build_object('key', t.key, 'nameFr', t.name_fr, 'nameAr', t.name_ar,
                 'variables', (SELECT coalesce(jsonb_agg(jsonb_build_object('key', v ->> 'key', 'labelFr', v -> 'label' ->> 'fr', 'unit', v ->> 'unit')), '[]'::jsonb)
                                 FROM jsonb_array_elements(coalesce(t.body -> 'variables', '[]'::jsonb)) v))
               ORDER BY t.key), '[]'::jsonb))
        INTO v_facts
        FROM (SELECT DISTINCT ON (x.key) x.key, x.name_fr, x.name_ar, x.body
                FROM public.calc_templates x
               WHERE x.active AND (x.company_id IS NULL OR x.company_id = c)
               ORDER BY x.key, (x.company_id IS NOT NULL) DESC, x.version DESC) t;
    ELSIF p_task = 'bordereau' THEN
      PERFORM app.require_permission('tenders.view');
      IF app.company_plan_tier() IS DISTINCT FROM 'marches' THEN
        RAISE EXCEPTION 'plan_upgrade_required';
      END IF;
      IF NOT app.construction_pack_on() THEN
        RAISE EXCEPTION 'pack_off';
      END IF;
      IF p_tender IS NULL OR v_from < 0 OR v_from > 100000
         OR NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.id = p_tender) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT count(*)::integer INTO v_n FROM public.tender_price_lines l WHERE l.company_id = c AND l.tender_id = p_tender;
      IF v_n = 0 OR v_from >= v_n THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      -- Explicit columns: designation, unit, quantity, price number, kind. NEVER unit_price / vat / ht / ttc / cost / item.
      SELECT jsonb_build_object('total', v_n, 'from', v_from, 'lines', coalesce(jsonb_agg(
               jsonb_build_object('n', z.n, 'kind', z.kind, 'priceNo', z.price_no, 'designation', left(z.designation, 300), 'unit', z.unit,
                                  'quantity', z.quantity::text) ORDER BY z.n), '[]'::jsonb))
        INTO v_facts
        FROM (SELECT (row_number() OVER (ORDER BY l.position, l.id))::integer AS n, l.kind, l.price_no, l.designation, l.unit, l.quantity
                FROM public.tender_price_lines l
               WHERE l.company_id = c AND l.tender_id = p_tender
               ORDER BY l.position, l.id OFFSET v_from LIMIT 200) z;
    ELSE
      IF p_document IS NULL THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = c AND x.id = p_document;
      IF NOT FOUND OR NOT app.drive_can_read(p_document) OR app._ai_filing_walled(c, p_document)
         OR d.linked_type IN ('tender', 'public_contract', 'decompte', 'guarantee') THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_facts := jsonb_build_object('document', jsonb_build_object('id', d.id, 'name', left(d.name, 200)));
    END IF;

    -- the facts are bounded: the reserve of 1440 assumes at most 40 000 input tokens for the text helps
    IF octet_length(v_facts::text) > 100000 THEN
      RAISE EXCEPTION 'too_large';
    END IF;

    -- ---- quota of the plan (monthly AI documents), then the budget ---------------------------------------------
    PERFORM pg_advisory_xact_lock(hashtextextended('ai_doc_quota:' || c::text, 0));
    SELECT t.monthly_ai_docs + (app._plan_extra_ai_packs(c) * t.extra_pack_docs) INTO v_quota
      FROM public.companies x JOIN public.plan_tiers t ON t.code = x.plan_tier WHERE x.id = c;
    IF coalesce(v_quota, 0) <= app._plan_used_ai_docs(c) THEN
      RAISE EXCEPTION 'ai_budget_exceeded';
    END IF;
    PERFORM app._ai_budget_reserve(v_usage_task, v_model);

    INSERT INTO public.calc_ai_runs (company_id, client_event_id, request_hash, task, model, created_by)
    VALUES (c, p_event, v_hash, p_task, v_model, v_user)
    RETURNING * INTO v_run;
    RETURN jsonb_build_object('runId', v_run.id, 'replay', false, 'status', 'en_cours', 'draftId', NULL, 'model', v_model, 'facts', v_facts);
  END
  $$;

CREATE FUNCTION app.calc_ai_finish(p_run uuid, p_ok boolean, p_payload jsonb, p_flags text[], p_error text, p_model text,
                                   p_in bigint, p_out bigint, p_cw bigint, p_cr bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r public.calc_ai_runs%ROWTYPE;
    v_draft uuid;
    v_usage text;
    v_payload jsonb;
  BEGIN
    IF c IS NULL OR app.current_user_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_run IS NULL OR p_ok IS NULL OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100
       OR p_in IS NULL OR p_out IS NULL OR p_cw IS NULL OR p_cr IS NULL OR least(p_in, p_out, p_cw, p_cr) < 0
       OR greatest(p_in, p_out, p_cw, p_cr) > 100000000 OR cardinality(coalesce(p_flags, '{}')) > 10
       OR (NOT p_ok AND (p_error IS NULL OR p_error !~ '^[a-z_]{1,40}$')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.calc_ai_runs x WHERE x.company_id = c AND x.id = p_run AND x.created_by = app.current_user_id() FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.status <> 'en_cours' THEN
      RETURN jsonb_build_object('status', r.status, 'draftId', r.draft_id);
    END IF;
    PERFORM app._ai_price(p_model, 0);
    v_usage := CASE r.task WHEN 'prices' THEN 'calc_prices' ELSE 'calc_lines' END;
    IF p_ok THEN
      v_payload := p_payload || jsonb_build_object('flags', to_jsonb(coalesce(p_flags, '{}'::text[])));
      PERFORM app._calc_ai_check_payload(r.task, v_payload);
      INSERT INTO public.ai_drafts (company_id, kind, payload, created_by)
      VALUES (c, CASE r.task WHEN 'prices' THEN 'calc_prices' ELSE 'calc_lines' END, v_payload, r.created_by)
      RETURNING id INTO v_draft;
      UPDATE public.calc_ai_runs SET status = 'propose', draft_id = v_draft, finished_at = now() WHERE id = r.id;
    ELSE
      UPDATE public.calc_ai_runs SET status = 'echec', error_code = p_error, finished_at = now() WHERE id = r.id;
    END IF;
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens,
                                 cost_micro_usd, outcome, user_id, calc_run_id)
    VALUES (c, v_usage, p_model, p_in, p_out, p_cw, p_cr, app._ai_cost_micro(p_model, p_in, p_out, p_cw, p_cr),
            CASE WHEN p_ok THEN 'ok' ELSE 'echec' END, app.current_user_id(), r.id);
    RETURN jsonb_build_object('status', CASE WHEN p_ok THEN 'propose' ELSE 'echec' END, 'draftId', v_draft);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._calc_ai_check_payload(text, jsonb)',
    'app.calc_ai_begin(uuid, text, text, uuid, integer, uuid)',
    'app.calc_ai_finish(uuid, boolean, jsonb, text[], text, text, bigint, bigint, bigint, bigint)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.calc_ai_begin(uuid, text, text, uuid, integer, uuid)',
    'app.calc_ai_finish(uuid, boolean, jsonb, text[], text, text, bigint, bigint, bigint, bigint)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
