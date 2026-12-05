-- 1417: Calculateur de devis, phase 2b: the customer-safe annex (architecture 4.2 "what the customer sees", 5 "section
-- titles on quotes"). Read only: no table, no column, no change to quotes, orders, invoices or the calculator's own rules.
--
-- The annex PDF (api/src/pdf/calc-annex.ts) draws the quote's own lines under their groups and sections. This function
-- is its only calculator read: for each quote line of the calculation's LIVE quote (not detached), the section and the
-- group it belongs to, as the quote writer left them in calc_quote_line_map. It returns structure and titles only:
--   * the cost column of the line map, the rates, margins, formulas, line labels and quantities of the calculation are
--     never selected (a test reads the answer's keys);
--   * a section whose customer mode is "merged" has no map row (its price is spread over the visible lines), so it is
--     never named, whatever its title;
--   * the quote line's own text, quantity, unit price and total come from the quote (quotes.get), not from here.
-- Rights: sales.view (the right to read the quote itself), never an AI channel (app._calc_wall). The answer holds
-- nothing a person who may read the quote could not already read, except the section and group titles, which are
-- exactly what the annex prints. A métreur (calc.use only) has no price on the calculator and so no sales.view: refused.

CREATE FUNCTION app.calc_annex_map(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_link uuid;
  v_quote uuid;
  v_mode text;
  v_lang text;
BEGIN
  PERFORM app._calc_wall();
  PERFORM app.require_permission('sales.view');
  SELECT e.customer_mode INTO v_mode FROM public.calc_estimates e WHERE e.company_id = c AND e.id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT k.id, k.quote_id INTO v_link, v_quote
    FROM public.calc_quote_links k WHERE k.company_id = c AND k.estimate_id = p_id AND k.detached_at IS NULL;
  IF NOT FOUND THEN
    -- no quote yet (or detached): there is nothing to annex
    RAISE EXCEPTION 'not_found';
  END IF;
  -- the document language of the quote: its customer's preferred language (0201: fr / ar, default fr)
  SELECT cu.preferred_language INTO v_lang
    FROM public.quotes q JOIN public.customers cu ON cu.company_id = q.company_id AND cu.id = q.customer_id
   WHERE q.company_id = c AND q.id = v_quote;
  RETURN jsonb_build_object(
    'quoteId', v_quote,
    'lang', coalesce(v_lang, 'fr'),
    'customerMode', v_mode,
    'rows', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'quoteLineId', m.quote_line_id,
               'position', m.position,
               'unit', u.code,
               'sectionId', s.id,
               'sectionTitle', s.title,
               'priceNo', s.price_no,
               'groupId', g.id,
               'groupTitle', g.title) ORDER BY m.position)
        FROM public.calc_quote_line_map m
        JOIN public.quote_lines ql ON ql.company_id = m.company_id AND ql.id = m.quote_line_id AND ql.quote_id = v_quote
        LEFT JOIN public.units u ON u.company_id = ql.company_id AND u.id = ql.unit_id
        LEFT JOIN public.calc_sections s ON s.company_id = m.company_id AND s.estimate_id = p_id AND s.id = m.section_id
                                        AND s.customer_mode <> 'merged' AND v_mode <> 'one_line'
        LEFT JOIN public.calc_groups g ON g.company_id = s.company_id AND g.estimate_id = p_id AND g.id = s.group_id
       WHERE m.link_id = v_link), '[]'::jsonb));
END $$;

ALTER FUNCTION app.calc_annex_map(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.calc_annex_map(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.calc_annex_map(uuid) TO app_user;
