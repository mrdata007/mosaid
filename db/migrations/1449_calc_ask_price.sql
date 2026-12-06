-- 1449: Calculateur, screen polish (shots review 2026-12-05, items 9 and 10).
-- Uses the chatter record type added by 1448.
--
-- 1. « À chiffrer » (architecture §7: « A calc.use-only person stops at step 3 and sends "à chiffrer" to the owner, an activity
--    on the record, existing chatter »). app.calc_ask_price plans one « À faire » activity on the calculation for the company's
--    owner, due today, in the sender's language. It lands in the owner's activity systray (activities.mine) like every other
--    activity. Replay-safe (clientEventId); a second ask while one is still planned answers the planned one (no pile-up).
--    It needs calc.use only and writes no figure. Refused on a frozen calculation (calc_frozen) and on an abandoned one.
-- 2. calc.get answers per line « manufactured » (factory_product_id is set, 1429) and « priceAsked » (an activity is planned on
--    the calculation). Flags, not figures: shown to everyone who may open the calculation.
-- Restated from the latest definitions:
--   app.calc_get          1402_calc_engine.sql (nobody restated it since); two keys added, nothing else changed.
--   app.chatter_require   0455_plan_record_writes.sql; one branch added in front for 'calc_estimate'.
--   app._chatter_table    0145_crm.sql; 'calc_estimate' -> calc_estimates (the audit table of the record).
--   app.my_activities     0046_chatter_review.sql; the label of a calculation (its title) added to the CASE.

-- 1. app.calc_get (from 1402)
CREATE OR REPLACE FUNCTION app.calc_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  m boolean;
  qt public.quotes%ROWTYPE;
  v_open integer;
BEGIN
  PERFORM app._calc_require('calc.use');
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  m := app._calc_can_price();
  SELECT q.* INTO qt FROM public.calc_quote_links k JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
   WHERE k.estimate_id = e.id AND k.detached_at IS NULL;
  SELECT count(*) INTO v_open FROM public.calc_quote_links k JOIN public.calc_estimates o ON o.id = k.estimate_id
    JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
   WHERE o.company_id = c AND o.root_id = e.root_id AND o.id <> e.id AND k.detached_at IS NULL AND q.status::text IN ('draft', 'sent');
  RETURN jsonb_build_object(
    'id', e.id, 'rootId', e.root_id, 'version', e.version, 'revision', e.revision, 'title', e.title,
    'customerId', e.customer_id,
    'customerName', (SELECT k.name FROM public.customers k WHERE k.company_id = c AND k.id = e.customer_id),
    'templateKey', e.template_key, 'templateVersion', e.template_version, 'picture', e.picture, 'origin', e.origin,
    'state', e.state, 'status', app._calc_status(e.state, qt.status::text), 'frozen', e.frozen_at IS NOT NULL, 'frozenAt', e.frozen_at,
    'quoteId', qt.id, 'quoteStatus', qt.status::text,
    'quoteNumber', CASE WHEN qt.number IS NOT NULL THEN 'DV-' || qt.year || '-' || lpad(qt.number::text, 4, '0') END,
    'openQuotes', v_open,
    -- the calculation changed after its quote was last written (Fable M5)
    'quoteOutOfDate', coalesce((SELECT k.synced_revision < e.revision - 1 FROM public.calc_quote_links k
                                 WHERE k.estimate_id = e.id AND k.detached_at IS NULL), false),
    'openQuoteIds', coalesce((SELECT jsonb_agg(q.id ORDER BY q.created_at) FROM public.calc_quote_links k
                               JOIN public.calc_estimates o ON o.id = k.estimate_id
                               JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
                              WHERE o.company_id = c AND o.root_id = e.root_id AND o.id <> e.id AND k.detached_at IS NULL
                                AND q.status::text IN ('draft', 'sent')), '[]'::jsonb),
    'pricingMode', e.pricing_mode, 'discountBp', CASE WHEN m THEN e.discount_bp END, 'priceRounding', e.price_rounding, 'vatRateBp', e.vat_rate_bp,
    'customerMode', e.customer_mode, 'customerLabel', e.customer_label, 'customerUnit', e.customer_unit,
    'customerQtyFrom', e.customer_qty_from, 'keyUnit', e.key_unit, 'rateKeys', to_jsonb(e.rate_keys),
    'variables', coalesce((SELECT jsonb_agg(jsonb_build_object('key', v.key, 'labelFr', v.label_fr, 'labelAr', v.label_ar, 'unit', v.unit,
                             'value', CASE WHEN v.value IS NULL THEN NULL ELSE trim_scale(v.value)::text END, 'position', v.position) ORDER BY v.position)
                             FROM public.calc_variables v WHERE v.estimate_id = e.id), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'position', g.position, 'title', g.title) ORDER BY g.position)
                          FROM public.calc_groups g WHERE g.estimate_id = e.id), '[]'::jsonb),
    'sections', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'id', s.id, 'groupId', s.group_id, 'position', s.position, 'title', s.title, 'mode', s.mode, 'priceNo', s.price_no,
                  'unit', s.unit, 'qty', s.qty::text, 'customerMode', s.customer_mode, 'customerUnit', s.customer_unit,
                  'customerQtyFrom', s.customer_qty_from, 'vatRateBp', s.vat_rate_bp,
                  'rateBp', CASE WHEN m THEN s.rate_bp END, 'unitCostCentimes', CASE WHEN m THEN s.unit_cost_centimes END,
                  'costCentimes', CASE WHEN m THEN s.cost_centimes END, 'unitPriceCentimes', CASE WHEN m THEN s.unit_price_centimes END,
                  'priceCentimes', CASE WHEN m THEN s.price_centimes END) ORDER BY s.position)
                  FROM public.calc_sections s WHERE s.estimate_id = e.id), '[]'::jsonb),
    'lines', coalesce((SELECT jsonb_agg(jsonb_build_object(
                  'id', l.id, 'sectionId', l.section_id, 'position', l.position, 'kind', l.kind, 'costCategory', l.cost_category,
                  'label', l.label, 'unit', l.unit, 'itemId', l.item_id,
                  'itemName', (SELECT i.name FROM public.items i WHERE i.company_id = c AND i.id = l.item_id),
                  'libraryRowId', l.library_row_id,
                  'libraryRowCode', (SELECT r.code FROM public.calc_library_rows r WHERE r.id = l.library_row_id),
                  'rateId', l.rate_id, 'rateKey', l.rate_key,
                  'libraryKey', (SELECT lib.key FROM public.calc_library_rows r JOIN public.calc_libraries lib ON lib.id = r.library_id
                                  WHERE r.id = l.library_row_id),
                  'inputs', l.inputs, 'inputLabels', l.input_labels, 'refValues', l.ref_values,
                  'qtyTyped', l.qty_typed::text, 'qtyFormula', l.qty_formula, 'qtyOrigin', l.qty_origin, 'wasteBp', l.waste_bp,
                  'step', l.step::text, 'publishes', l.publishes, 'publishesBasis', l.publishes_basis, 'percentBase', l.percent_base,
                  'qtyNet', l.qty_net::text, 'qty', l.qty::text,
                  'state', CASE WHEN l.error_code IS NOT NULL THEN 'error' WHEN l.kind = 'percent' THEN 'none'
                                WHEN coalesce(l.qty, 0) = 0 THEN 'inactive' ELSE 'active' END,
                  'errorCode', l.error_code, 'errorDetail', l.error_detail,
                  'costMissing', l.error_code IS NULL AND ((l.kind = 'percent' AND l.percent_bp IS NULL)
                                 OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL)),
                  'unitCostCentimes', CASE WHEN m THEN l.unit_cost_centimes END, 'costBasis', CASE WHEN m THEN l.cost_basis END,
                  'costSource', CASE WHEN m THEN l.cost_source END, 'costSourceAt', CASE WHEN m THEN l.cost_source_at END,
                  'costSourceRef', CASE WHEN m THEN l.cost_source_ref END, 'percentBp', CASE WHEN m THEN l.percent_bp END,
                  'rateBp', CASE WHEN m THEN l.rate_bp END, 'costCentimes', CASE WHEN m THEN l.cost_centimes END,
                  'priceCentimes', CASE WHEN m THEN l.price_centimes END,
                  -- 1449: a line costed from a manufactured product (1429). A flag, not a figure: shown to everyone.
                  'manufactured', l.factory_product_id IS NOT NULL) ORDER BY s.position, l.position)
                  FROM public.calc_lines l JOIN public.calc_sections s ON s.id = l.section_id WHERE l.estimate_id = e.id), '[]'::jsonb),
    'published', coalesce((SELECT jsonb_object_agg(z.publishes, trim_scale(z.total)::text) FROM (
                  SELECT l.publishes, sum(CASE WHEN l.publishes_basis = 'gross' THEN l.qty ELSE l.qty_net END) AS total
                    FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.publishes IS NOT NULL AND l.error_code IS NULL
                   GROUP BY l.publishes) z), '{}'::jsonb),
    'linesToFix', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NOT NULL),
    'costsMissing', (SELECT count(*) FROM public.calc_lines l WHERE l.estimate_id = e.id AND l.error_code IS NULL
                       AND ((l.kind = 'percent' AND l.percent_bp IS NULL) OR (l.kind <> 'percent' AND coalesce(l.qty, 0) > 0 AND l.unit_cost_centimes IS NULL))),
    'canPrice', m,
    -- 1449: « À chiffrer » sent and not yet done (a planned activity on this calculation). No figure.
    'priceAsked', EXISTS (SELECT 1 FROM public.record_activities a WHERE a.company_id = c AND a.record_type = 'calc_estimate'
                           AND a.record_id = e.id AND a.state = 'planned'),
    'rateBp', CASE WHEN m THEN e.rate_bp END, 'targetHtCentimes', CASE WHEN m THEN e.target_ht_centimes END,
    'costCentimes', CASE WHEN m THEN e.cost_centimes END, 'priceCentimes', CASE WHEN m THEN e.price_centimes END,
    'minMarginBp', CASE WHEN m THEN app.calc_min_margin_bp() END,
    'minJobPriceCentimes', CASE WHEN m THEN (SELECT s.min_job_price_centimes FROM public.calc_settings s WHERE s.company_id = c) END,
    'quoteHtCentimes', CASE WHEN m THEN qt.ht_centimes END);
END $$;


-- 2. app.chatter_require (from 0455)
CREATE OR REPLACE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
  BEGIN
    -- 1449: a calculation (calc.use, never on an AI channel: _calc_require holds the Calculateur wall). Every plan.
    IF p_type = 'calc_estimate'::app.chatter_record_type THEN
      IF c IS NULL THEN
        RAISE EXCEPTION 'not_member';
      END IF;
      IF p_id IS NULL OR p_write IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM app._calc_require('calc.use');
      IF NOT EXISTS (SELECT 1 FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_write THEN
        PERFORM app.require_permission('chatter.post');
      END IF;
      RETURN;
    END IF;
    IF p_type IS DISTINCT FROM 'opportunity'::app.chatter_record_type THEN
      PERFORM app._chatter_require_before_crm(p_type, p_id, p_write);
      IF p_write THEN
        PERFORM app._require_plan_record_write(p_type);
      END IF;
      RETURN;
    END IF;
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF p_id IS NULL OR p_write IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app.has_permission('crm.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- A card the caller may not see answers as an unknown one (no hint that it exists).
    IF NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_write THEN
      PERFORM app.require_permission('chatter.post');
      PERFORM app._require_plan_record_write(p_type);
    END IF;
  END
  $$;


-- 3. app._chatter_table (from 0145)
CREATE OR REPLACE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_type = 'opportunity' THEN 'opportunities'
                WHEN p_type = 'calc_estimate' THEN 'calc_estimates'
                ELSE app._chatter_table_before_crm(p_type) END
  $$;

-- 4. app.my_activities (from 0046)
CREATE OR REPLACE FUNCTION app.my_activities()
  RETURNS TABLE (id uuid, record_type text, record_id uuid, record_label text, activity_type_id uuid, type_key text, type_name text,
                 type_icon text, summary text, due_date date, due_state text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    RETURN QUERY
      SELECT a.id, a.record_type::text, a.record_id,
             CASE WHEN app._chatter_visible(a.record_type, a.record_id) THEN CASE a.record_type
               WHEN 'quote' THEN (SELECT x.number::text FROM public.quotes x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'sales_order' THEN (SELECT x.number::text FROM public.sales_orders x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'delivery_note' THEN (SELECT x.number::text FROM public.delivery_notes x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'invoice' THEN (SELECT x.display_number FROM public.invoices x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'customer' THEN (SELECT x.name FROM public.customers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'supplier' THEN (SELECT x.name FROM public.suppliers x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'product' THEN (SELECT x.name FROM public.products x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'item' THEN (SELECT x.name FROM public.items x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'employee' THEN (SELECT x.display_name FROM public.employees x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'project' THEN (SELECT x.name FROM public.projects x WHERE x.company_id = c AND x.id = a.record_id)
               WHEN 'calc_estimate' THEN (SELECT x.title FROM public.calc_estimates x WHERE x.company_id = c AND x.id = a.record_id)
             END END,
             a.activity_type_id, t.key, t.name, t.icon, a.summary, a.due_date, app._due_state(a.due_date)
        FROM public.record_activities a
        JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
       WHERE a.company_id = c AND a.assigned_user_id = app.current_user_id() AND a.state = 'planned';
  END
  $$;


-- 5. app.calc_ask_price (new)
-- calc.use. « À chiffrer »: one « À faire » activity for the company's owner on this calculation (see the header).
CREATE FUNCTION app.calc_ask_price(p_id uuid, p_lang text, p_client_event_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  e public.calc_estimates%ROWTYPE;
  v_owner uuid;
  v_type uuid;
  v_id uuid;
  v_sender text;
BEGIN
  PERFORM app._calc_require('calc.use');
  IF p_client_event_id IS NULL OR p_lang IS NULL OR p_lang NOT IN ('fr', 'ar') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  -- a replay answers what the first call did
  SELECT a.id INTO v_id FROM public.record_activities a WHERE a.company_id = c AND a.client_event_id = p_client_event_id;
  IF FOUND THEN
    RETURN jsonb_build_object('activityId', v_id, 'alreadyAsked', false);
  END IF;
  SELECT * INTO e FROM public.calc_estimates x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF e.frozen_at IS NOT NULL THEN
    RAISE EXCEPTION 'calc_frozen';
  END IF;
  IF e.state = 'abandoned' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  -- the owner: the oldest active member holding the active owner role
  SELECT m.user_id INTO v_owner
    FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
   WHERE m.company_id = c AND m.active AND r.active AND r.is_owner
   ORDER BY m.created_at, m.user_id LIMIT 1;
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  -- still planned for the owner: answer that one
  SELECT a.id INTO v_id FROM public.record_activities a
   WHERE a.company_id = c AND a.record_type = 'calc_estimate' AND a.record_id = e.id AND a.assigned_user_id = v_owner AND a.state = 'planned'
   ORDER BY a.created_at LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('activityId', v_id, 'alreadyAsked', true);
  END IF;
  SELECT t.id INTO v_type FROM public.activity_types t
   WHERE t.company_id = c AND t.active ORDER BY (t.key = 'todo') DESC, t.sort, t.key LIMIT 1;
  IF v_type IS NULL THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT u.display_name INTO v_sender FROM public.users u WHERE u.id = app.current_user_id();
  INSERT INTO public.record_activities (company_id, record_type, record_id, activity_type_id, summary, note, due_date,
                                        assigned_user_id, created_by, client_event_id)
    VALUES (c, 'calc_estimate', e.id, v_type,
            left(CASE WHEN p_lang = 'ar' THEN 'للتسعير: ' ELSE 'À chiffrer : ' END || e.title, 200),
            left(CASE WHEN p_lang = 'ar' THEN 'أرسله ' ELSE 'Envoyé par ' END || coalesce(v_sender, '—'), 2000),
            app.today(), v_owner, app.current_user_id(), p_client_event_id)
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT a.id INTO v_id FROM public.record_activities a WHERE a.company_id = c AND a.client_event_id = p_client_event_id;
  END IF;
  RETURN jsonb_build_object('activityId', v_id, 'alreadyAsked', false);
END $$;

ALTER FUNCTION app.calc_ask_price(uuid, text, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.calc_ask_price(uuid, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calc_ask_price(uuid, text, uuid) TO app_user;
