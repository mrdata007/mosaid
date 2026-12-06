-- 1456: Calculateur, issue #443 (S1): costs and margins need calc.price AND costs.view, and never reach a site-scoped person.
-- REVIEW STOP: SECURITY - Fable review.
--
-- Restated from 1446_calc_price_not_site_scoped.sql (_calc_require, _calc_can_price; nobody restated them since).
-- A delegated pricer holding calc.price without costs.view saw the owner-only costs and margins in the normal editor.
-- Every Calculateur money op goes through _calc_require('calc.price') or _calc_can_price(), so the rule lives here only:
-- calc.price is refused (forbidden_role / no money in the answers, canPrice false) unless the caller also holds costs.view.
-- Owner and the rest of 1446 are unchanged (the owner holds every permission; a site-scoped person is still refused).

CREATE OR REPLACE FUNCTION app._calc_require(p_code text) RETURNS void
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  PERFORM app._calc_wall();
  IF p_code = 'calc.use' THEN
    PERFORM app.require_permission('calc.use');
  ELSIF p_code = 'calc.price' THEN
    PERFORM app.require_permission('calc.price');
    IF NOT app.has_permission('costs.view') OR app.stock_site_scoped() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  ELSIF p_code = 'calc.templates' THEN
    PERFORM app.require_permission('calc.templates');
  ELSE
    RAISE EXCEPTION 'unknown_permission';
  END IF;
END $$;

-- May the caller see money in a calc answer? (calc.price AND costs.view, never on an AI channel, never site-scoped)
CREATE OR REPLACE FUNCTION app._calc_can_price() RETURNS boolean
  LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp AS $$
BEGIN
  RETURN NOT app._payroll_ai_channel() AND app.has_permission('calc.price') AND app.has_permission('costs.view')
         AND NOT app.stock_site_scoped();
END $$;

-- #443 (QA of #446), 1: the audit rows of the Calculateur money tables hold costs, margins and prices. 1401 opens them with
-- calc.price alone (audit_read_rules takes one code per table). Restated from 0261 (the only definition of
-- app._audit_hidden_tables): these four tables are also hidden unless the reader may see Calculateur money (calc.price AND
-- costs.view, never site-scoped), on top of the rule row and audit.view.
CREATE OR REPLACE FUNCTION app._audit_hidden_tables() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT t), '{}'::text[])
      FROM (
        SELECT r.table_name AS t
          FROM public.audit_read_rules r
          WHERE NOT app.has_permission(r.permission_code)
        UNION ALL
        SELECT m.t
          FROM unnest(ARRAY['calc_estimates', 'calc_rates', 'calc_library_rows', 'calc_settings']) AS m(t)
          WHERE NOT app._calc_can_price()
      ) x
  $$;

-- #443 (QA of #446), 3: the AI "prices" task (calc_ai_begin, restated from 1444) follows the same rule:
-- calc.templates AND calc.price AND costs.view, not a site-scoped person.
CREATE OR REPLACE FUNCTION app.calc_ai_begin(p_event uuid, p_task text, p_text text, p_tender uuid, p_from integer, p_document uuid) RETURNS jsonb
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
    v_est uuid;
    v_has boolean;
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
      IF NOT app.has_permission('calc.price') OR NOT app.has_permission('costs.view') OR app.stock_site_scoped() THEN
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
      -- The calculation already linked to the tender (tender_lines.to_calc, no model, 1430 / 1443): the helps work on it, they never
      -- make lines. No link yet -> not_found; a frozen or decided calculation is not touched.
      SELECT k.estimate_id INTO v_est
        FROM public.calc_tender_links k JOIN public.calc_estimates e ON e.company_id = k.company_id AND e.id = k.estimate_id
       WHERE k.company_id = c AND k.tender_id = p_tender AND e.state = 'draft' AND e.frozen_at IS NULL;
      IF v_est IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT count(*)::integer INTO v_n FROM public.calc_tender_sections ts WHERE ts.company_id = c AND ts.estimate_id = v_est;
      IF v_n = 0 OR v_from >= v_n THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_has := EXISTS (SELECT 1 FROM public.calc_groups g WHERE g.company_id = c AND g.estimate_id = v_est);
      -- Explicit columns: the section id (to map the answer back, never shown to the model), price number, designation, unit, the
      -- PRINTED quantity, the lot title. No money column of the tender or of the calculation is read.
      SELECT jsonb_build_object('total', v_n, 'from', v_from, 'estimateId', v_est, 'hasGroups', v_has, 'lines', coalesce(jsonb_agg(
               jsonb_build_object('n', z.n, 'section', z.section_id, 'title', left(z.title, 160), 'priceNo', z.price_no, 'designation', left(z.designation, 300),
                                  'unit', z.unit, 'quantity', z.quantity::text, 'lot', z.lot) ORDER BY z.n), '[]'::jsonb))
        INTO v_facts
        FROM (SELECT (row_number() OVER (ORDER BY cs.position, cs.id))::integer AS n, cs.id AS section_id, cs.title, pl.price_no, pl.designation,
                     pl.unit, pl.quantity, left(lo.object, 160) AS lot
                FROM public.calc_tender_sections ts
                JOIN public.calc_sections cs ON cs.company_id = ts.company_id AND cs.id = ts.section_id
                JOIN public.tender_price_lines pl ON pl.company_id = ts.company_id AND pl.id = ts.tender_line_id
                LEFT JOIN public.tender_lots lo ON lo.company_id = pl.company_id AND lo.id = pl.lot_id
               WHERE ts.company_id = c AND ts.estimate_id = v_est
               ORDER BY cs.position, cs.id OFFSET v_from LIMIT 200) z;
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
