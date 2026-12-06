-- 1443: app.tender_lines_to_calc restated from 1430 (its only definition). One change: a bordereau line with no printed quantity no longer
-- refuses the whole bordereau (invalid_quantity); its section starts at quantity 0. Everything else is as 1430: owner only, Marchés plan +
-- pack, the same calculation reused, at most 500 priced lines and 60 lots, no price imported. app.tender_lines_cost_from_calc (1430) is not
-- changed: a section whose quantity differs from the tender line's is still `stale` there, so a guessed quantity never reaches a bid.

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
