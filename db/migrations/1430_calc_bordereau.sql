-- A tender owns the bid price and its hidden unit cost. No price is imported into a calculation.
CREATE TABLE public.calc_tender_links (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  tender_id uuid PRIMARY KEY,
  estimate_id uuid NOT NULL UNIQUE,
  FOREIGN KEY (company_id,tender_id) REFERENCES public.tenders(company_id,id),
  FOREIGN KEY (company_id,estimate_id) REFERENCES public.calc_estimates(company_id,id)
);
CREATE TABLE public.calc_tender_sections (
  company_id uuid NOT NULL REFERENCES public.companies(id),
  tender_line_id uuid PRIMARY KEY,
  estimate_id uuid NOT NULL,
  section_id uuid NOT NULL UNIQUE,
  FOREIGN KEY (company_id,tender_line_id) REFERENCES public.tender_price_lines(company_id,id) ON DELETE CASCADE,
  FOREIGN KEY (company_id,estimate_id,section_id) REFERENCES public.calc_sections(company_id,estimate_id,id) ON DELETE CASCADE
);
ALTER TABLE public.calc_tender_links OWNER TO app_owner;
ALTER TABLE public.calc_tender_sections OWNER TO app_owner;
ALTER TABLE public.calc_tender_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.calc_tender_sections ENABLE ROW LEVEL SECURITY;
CREATE POLICY calc_tender_links_company ON public.calc_tender_links FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY calc_tender_sections_company ON public.calc_tender_sections FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()));

CREATE FUNCTION app.tender_lines_to_calc(p_tender uuid) RETURNS uuid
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
  IF EXISTS (SELECT 1 FROM public.tender_price_lines WHERE tender_id = p_tender AND kind = 'prix'
             AND (quantity IS NULL OR length(unit) > 20)) THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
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
            left(r.price_no,20),r.unit,r.quantity,r.vat_rate_bp) RETURNING id INTO sec;
    INSERT INTO public.calc_tender_sections VALUES(c,r.id,e,sec);
  END LOOP;
  PERFORM app._calc_recompute(e);
  RETURN e;
END $$;

CREATE FUNCTION app.tender_lines_cost_from_calc(p_tender uuid, p_estimate uuid, p_revision integer) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  t public.tenders%ROWTYPE;
  r public.tender_price_lines%ROWTYPE;
  s public.calc_sections%ROWTYPE;
  n integer := 0;
  rev integer;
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
ALTER FUNCTION app.tender_lines_to_calc(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tender_lines_cost_from_calc(uuid,uuid,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tender_lines_to_calc(uuid), app.tender_lines_cost_from_calc(uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_lines_to_calc(uuid), app.tender_lines_cost_from_calc(uuid,uuid,integer) TO app_user;

-- Separate, explicit Marchés pricing action. Applying the calculation above never changes a bid price.
CREATE FUNCTION app.tender_line_price_from_calc(p_line uuid, p_margin integer) RETURNS bigint
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  tender uuid;
  t public.tenders%ROWTYPE;
  r public.tender_price_lines%ROWTYPE;
  price bigint;
BEGIN
  PERFORM app._calc_bridge_require('marches',true);
  PERFORM app.require_permission('tenders.manage');
  SELECT tender_id INTO tender FROM public.tender_price_lines WHERE company_id = app.current_company_id() AND id = p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  t := app._tender_locked(tender);
  PERFORM app._tender_require_open(t.stage);
  SELECT * INTO r FROM public.tender_price_lines WHERE company_id = t.company_id AND id = p_line FOR UPDATE;
  IF r.kind <> 'prix' OR r.estimated_unit_cost_centimes IS NULL THEN RAISE EXCEPTION 'no_estimate'; END IF;
  price := app._price_from_cost(r.estimated_unit_cost_centimes,p_margin);
  IF price IS NULL THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  r := app._tender_line_apply(r,jsonb_build_object('unit_price_centimes',price),t.prices_include_vat);
  PERFORM app._tender_line_write(r,false);
  RETURN price;
END $$;
ALTER FUNCTION app.tender_line_price_from_calc(uuid,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tender_line_price_from_calc(uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_line_price_from_calc(uuid,integer) TO app_user;
