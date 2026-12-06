-- 1443: app.tender_lines_to_calc restated from 1430 (its only definition). One change: a bordereau line with no printed quantity no longer
-- refuses the whole bordereau (invalid_quantity); its section starts at quantity 0. Everything else is as 1430: owner only, Marchés plan +
-- pack, the same calculation reused, at most 500 priced lines and 60 lots, no price imported. app.tender_lines_cost_from_calc (1430) is not
-- changed in its rules, but restated below (B4): a line with no printed quantity is now refused up front with `invalid_quantity` (naming the
-- line) instead of the generic `stale`; a guessed quantity never reaches a bid.

CREATE OR REPLACE FUNCTION app.tender_lines_to_calc(p_tender uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  t public.tenders%ROWTYPE;
  r record;
  e uuid;
  sec uuid;
  groups jsonb := '{}';
  gid uuid;
  pos integer := 0;
BEGIN
  PERFORM app._calc_bridge_require('marches', true);
  PERFORM app.require_permission('tenders.manage');
  t := app._tender_locked(p_tender);
  SELECT estimate_id INTO e FROM public.calc_tender_links WHERE company_id = c AND tender_id = p_tender;
  IF FOUND THEN RETURN e; END IF;
  PERFORM app._tender_require_open(t.stage);
  IF NOT EXISTS (SELECT 1 FROM public.tender_price_lines WHERE company_id = c AND tender_id = p_tender AND kind = 'prix') THEN
    RAISE EXCEPTION 'empty_document';
  END IF;
  -- 1443: a line with no printed quantity is allowed (its section starts at quantity 0, a gap the owner fills; Mosaid IA may suggest one,
  -- marked « à vérifier »); only a unit longer than the section's 20 characters is refused.
  IF EXISTS (SELECT 1 FROM public.tender_price_lines WHERE tender_id = p_tender AND kind = 'prix'
             AND length(unit) > 20) THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
  IF (SELECT count(*) FROM public.tender_price_lines WHERE tender_id = p_tender AND kind = 'prix') > 500 OR
     (SELECT count(DISTINCT lot_id) FROM public.tender_price_lines WHERE tender_id = p_tender AND kind = 'prix') > 60 THEN
    RAISE EXCEPTION 'too_many';
  END IF;
  e := app.calc_create(gen_random_uuid(), jsonb_build_object('title',left(t.object,160)), '{}'::jsonb, '[]'::jsonb);
  INSERT INTO public.calc_tender_links VALUES (c,p_tender,e);
  FOR r IN SELECT l.id, l.object, row_number() OVER (ORDER BY l.lot_no,l.id) AS pos
             FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = p_tender AND EXISTS (
               SELECT 1 FROM public.tender_price_lines pl WHERE pl.tender_id = p_tender AND pl.lot_id = l.id AND pl.kind = 'prix')
             ORDER BY l.lot_no,l.id LOOP
    INSERT INTO public.calc_groups(company_id,estimate_id,position,title) VALUES(c,e,r.pos,left(r.object,160)) RETURNING id INTO gid;
    groups := groups || jsonb_build_object(r.id::text,gid);
  END LOOP;
  FOR r IN SELECT pl.*, (SELECT h.designation FROM public.tender_price_lines h WHERE h.tender_id = p_tender
                 AND h.lot_id IS NOT DISTINCT FROM pl.lot_id AND h.kind = 'section' AND h.position < pl.position
                 ORDER BY h.position DESC,h.id LIMIT 1) AS heading
             FROM public.tender_price_lines pl WHERE pl.company_id = c AND pl.tender_id = p_tender AND pl.kind = 'prix'
             ORDER BY pl.position,pl.id LOOP
    pos := pos + 1;
    INSERT INTO public.calc_sections(company_id,estimate_id,group_id,position,title,mode,price_no,unit,qty,vat_rate_bp)
    VALUES (c,e,(groups->>r.lot_id::text)::uuid,pos,left(concat_ws(' · ',left(r.heading,55),r.designation),160),'per_unit',
            left(r.price_no,20),r.unit,coalesce(r.quantity,0),r.vat_rate_bp) RETURNING id INTO sec;
    INSERT INTO public.calc_tender_sections VALUES(c,r.id,e,sec);
  END LOOP;
  PERFORM app._calc_recompute(e);
  RETURN e;
END $$;

-- app.tender_lines_cost_from_calc restated from 1430 (its only definition). One change: the up-front refusal of a line with no printed quantity.
CREATE OR REPLACE FUNCTION app.tender_lines_cost_from_calc(p_tender uuid, p_estimate uuid, p_revision integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  t public.tenders%ROWTYPE;
  r public.tender_price_lines%ROWTYPE;
  s public.calc_sections%ROWTYPE;
  n integer := 0;
  rev integer;
  v_no text;
BEGIN
  PERFORM app._calc_bridge_require('marches', true);
  PERFORM app.require_permission('tenders.manage');
  t := app._tender_locked(p_tender);
  PERFORM app._tender_require_open(t.stage);
  SELECT e.revision INTO rev FROM public.calc_tender_links k JOIN public.calc_estimates e
      ON e.id = k.estimate_id AND e.company_id = k.company_id
    WHERE k.company_id = c AND k.tender_id = p_tender AND e.id = p_estimate AND e.state = 'draft' FOR SHARE OF e;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  IF rev IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'stale'; END IF;
  -- A section the owner added (installation de chantier, études, forfait) has no bordereau price.
  -- Writing only the mapped prices would drop its cost and show a better margin than the real one.
  IF EXISTS (SELECT 1 FROM public.calc_sections x WHERE x.company_id = c AND x.estimate_id = p_estimate
               AND coalesce(x.cost_centimes, 0) <> 0
               AND NOT EXISTS (SELECT 1 FROM public.calc_tender_sections k WHERE k.section_id = x.id)) THEN
    RAISE EXCEPTION 'calc_unallocated_cost';
  END IF;
  -- 1443: a bordereau line with no printed quantity cannot take a cost back to the bid (its section holds 0 or a guess): say so up front,
  -- naming the line, instead of the generic `stale`. Nothing is written for any line (the whole call is refused).
  SELECT x.price_no INTO v_no FROM public.tender_price_lines x
   WHERE x.company_id = c AND x.tender_id = p_tender AND x.kind = 'prix' AND x.quantity IS NULL ORDER BY x.position, x.id LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'invalid_quantity' USING DETAIL = coalesce(v_no, '');
  END IF;
  FOR r IN SELECT * FROM public.tender_price_lines WHERE company_id = c AND tender_id = p_tender AND kind = 'prix' ORDER BY position,id FOR UPDATE LOOP
    SELECT cs.* INTO s FROM public.calc_tender_sections k JOIN public.calc_sections cs ON cs.id = k.section_id
      WHERE k.company_id = c AND k.tender_line_id = r.id AND k.estimate_id = p_estimate;
    IF NOT FOUND OR s.mode <> 'per_unit' OR s.unit IS DISTINCT FROM r.unit OR s.qty IS DISTINCT FROM r.quantity THEN
      RAISE EXCEPTION 'stale';
    END IF;
    IF s.unit_cost_centimes IS NULL OR NOT EXISTS (SELECT 1 FROM public.calc_lines WHERE section_id = s.id)
       OR EXISTS (SELECT 1 FROM public.calc_lines WHERE section_id = s.id AND cost_centimes IS NULL) THEN
      RAISE EXCEPTION 'calc_costs_missing';
    END IF;
    r := app._tender_line_apply(r,jsonb_build_object('estimated_unit_cost_centimes',s.unit_cost_centimes),t.prices_include_vat);
    PERFORM app._tender_line_write(r,false);
    n := n + 1;
  END LOOP;
  IF n = 0 THEN RAISE EXCEPTION 'empty_document'; END IF;
  RETURN n;
END $$;
