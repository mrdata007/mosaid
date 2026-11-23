-- Dashboards B1. Only layout metadata lives here. Figures remain in their existing ops.
CREATE FUNCTION app.dashboard_default_layout() RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT jsonb_agg(jsonb_build_object('tile', tile, 'size', CASE
    WHEN tile = 'tenders' THEN 'w' WHEN tile IN ('purchases','reco') THEN 'm' ELSE 's' END) ORDER BY n)
  FROM unnest(ARRAY['owed','owe','cash','check','activities','attendance','requests','papers',
    'tenders','reco','purchases','stock','sites','photos']) WITH ORDINALITY AS t(tile,n)
$$;

-- Older/newer releases can have different catalogues. Validate stored structure without
-- rejecting existing opaque IDs. The edit function checks the current catalogue on additions.
CREATE FUNCTION app.dashboard_layout_valid(layout jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT CASE WHEN jsonb_typeof(layout) <> 'array' THEN false ELSE
    jsonb_array_length(layout) <= 24 AND
    (SELECT count(*) = count(DISTINCT e->>'tile') AND coalesce(bool_and(
      jsonb_typeof(e) = 'object' AND jsonb_typeof(e->'tile') = 'string' AND length(e->>'tile') > 0
      AND jsonb_typeof(e->'size') = 'string' AND e->>'size' IN ('s','m','w') AND e = jsonb_build_object('tile', e->>'tile', 'size', e->>'size')
    ),true) FROM jsonb_array_elements(layout) e)
  END
$$;

CREATE TABLE public.user_dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 40),
  default_name boolean NOT NULL DEFAULT false,
  icon text CHECK (icon IN ('home','star','building','cash')),
  position integer NOT NULL CHECK (position BETWEEN 0 AND 9),
  layout jsonb NOT NULL CHECK (app.dashboard_layout_valid(layout)),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  default_presentation boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id,user_id) REFERENCES public.memberships ON DELETE CASCADE,
  UNIQUE (company_id,user_id,id),
  UNIQUE (company_id,user_id,position) DEFERRABLE INITIALLY DEFERRED
);
CREATE TABLE public.user_dashboard_preferences (
  company_id uuid NOT NULL,
  user_id uuid NOT NULL,
  active_id uuid,
  PRIMARY KEY (company_id,user_id),
  FOREIGN KEY (company_id,user_id) REFERENCES public.memberships ON DELETE CASCADE,
  FOREIGN KEY (company_id,user_id,active_id) REFERENCES public.user_dashboards(company_id,user_id,id)
    DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE public.user_dashboards OWNER TO app_owner;
ALTER TABLE public.user_dashboard_preferences OWNER TO app_owner;
ALTER TABLE public.user_dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_dashboards FORCE ROW LEVEL SECURITY;
ALTER TABLE public.user_dashboard_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_dashboard_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY own_dashboard ON public.user_dashboards TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
CREATE POLICY own_selection ON public.user_dashboard_preferences TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
REVOKE ALL ON public.user_dashboards, public.user_dashboard_preferences FROM PUBLIC, app_user;

CREATE FUNCTION app.dashboard_apply_edits(layout jsonb, edits jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, app AS $$
DECLARE
  known jsonb := app.dashboard_default_layout();
  edit jsonb;
  command text;
  tile text;
  anchor text;
  slot jsonb;
  idx integer;
  place integer;
  keys text[];
BEGIN
  IF jsonb_typeof(edits) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  FOR edit IN SELECT value FROM jsonb_array_elements(edits) LOOP
    command := edit->>'op';
    tile := edit->>'tile';
    anchor := edit->>'after';
    keys := CASE command
      WHEN 'add' THEN ARRAY['op','tile','after','size']
      WHEN 'move' THEN ARRAY['op','tile','after']
      WHEN 'resize' THEN ARRAY['op','tile','size']
      WHEN 'remove' THEN ARRAY['op','tile'] END;
    IF keys IS NULL OR jsonb_typeof(edit) <> 'object' OR NOT edit ?& keys OR edit - keys <> '{}'
      OR NOT known @> jsonb_build_array(jsonb_build_object('tile',tile))
      OR ('size' = ANY(keys) AND (edit->>'size' IS NULL OR edit->>'size' NOT IN ('s','m','w')))
    THEN RAISE EXCEPTION 'invalid_input'; END IF;

    SELECT ord::int - 1, value INTO idx, slot FROM jsonb_array_elements(layout) WITH ORDINALITY AS t(value,ord)
      WHERE value->>'tile' = tile;
    IF command = 'add' THEN
      IF idx IS NOT NULL OR jsonb_array_length(layout) >= 24 THEN RAISE EXCEPTION 'invalid_input'; END IF;
      slot := jsonb_build_object('tile',tile,'size',edit->>'size');
    ELSIF idx IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    ELSIF command = 'resize' THEN
      layout := jsonb_set(layout, ARRAY[idx::text,'size'], edit->'size');
      CONTINUE;
    ELSE
      layout := layout - idx;
      IF command = 'remove' THEN CONTINUE; END IF;
    END IF;

    place := 0;
    IF anchor IS NOT NULL THEN
      IF NOT known @> jsonb_build_array(jsonb_build_object('tile',anchor)) THEN RAISE EXCEPTION 'invalid_input'; END IF;
      SELECT ord::int INTO place FROM jsonb_array_elements(layout) WITH ORDINALITY AS t(value,ord)
        WHERE value->>'tile' = anchor;
      IF place IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
    END IF;
    layout := jsonb_insert(layout, ARRAY[place::text], slot);
  END LOOP;
  RETURN layout;
END
$$;

CREATE FUNCTION app.dashboard_state() RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, app AS $$
  SELECT jsonb_build_object('activeId',p.active_id,'dashboards',
    jsonb_agg(jsonb_build_object('id',d.id,'name',d.name,'defaultName',d.default_name,'icon',d.icon,'position',d.position,
      'layout',d.layout,'version',d.version,'defaultPresentation',d.default_presentation) ORDER BY d.position))
  FROM public.user_dashboard_preferences p JOIN public.user_dashboards d USING (company_id,user_id)
  WHERE p.company_id = app.current_company_id() AND p.user_id = app.current_user_id()
  GROUP BY p.active_id
$$;

CREATE FUNCTION app.dashboard_once(action text, event_id uuid, body jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  u uuid := app.current_user_id();
  selected uuid;
  target uuid;
  board public.user_dashboards;
  n integer;
  layout_after jsonb;
  keys text[];
  fingerprint text;
BEGIN
  IF c IS NULL THEN RAISE EXCEPTION 'not_member'; END IF;
  keys := CASE action
    WHEN 'list' THEN ARRAY[]::text[] WHEN 'create' THEN ARRAY['name'] WHEN 'rename' THEN ARRAY['id','name','icon']
    WHEN 'select' THEN ARRAY['id'] WHEN 'delete' THEN ARRAY['id'] WHEN 'reorder' THEN ARRAY['ids']
    WHEN 'save_layout' THEN ARRAY['id','version','edits'] WHEN 'reset' THEN ARRAY['id','version'] END;
  IF keys IS NULL OR jsonb_typeof(body) IS DISTINCT FROM 'object' OR NOT body ?& keys
    OR (body - keys - CASE WHEN action = 'create' THEN ARRAY['icon'] ELSE ARRAY[]::text[] END) <> '{}'
  THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF action IN ('create','rename') AND (jsonb_typeof(body->'name') IS DISTINCT FROM 'string'
    OR char_length(body->>'name') NOT BETWEEN 1 AND 40 OR body->>'name' <> btrim(body->>'name')
    OR (body->>'icon' IS NOT NULL AND body->>'icon' NOT IN ('home','star','building','cash')))
  THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF body ? 'id' THEN
    target := (body->>'id')::uuid;
    IF target IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
  END IF;
  IF body ? 'version' AND (jsonb_typeof(body->'version') IS DISTINCT FROM 'number'
    OR (body->>'version')::integer < 1) THEN RAISE EXCEPTION 'invalid_input'; END IF;

  -- The event namespace is company-wide. Hashing the actor into it rejects foreign replays.
  fingerprint := encode(sha256(convert_to(jsonb_build_array(u,action,body)::text,'UTF8')),'hex');
  IF app._event_begin(event_id,'dashboard',fingerprint) IS NOT NULL THEN RETURN app.dashboard_state(); END IF;
  INSERT INTO public.user_dashboard_preferences(company_id,user_id) VALUES (c,u) ON CONFLICT DO NOTHING;
  SELECT active_id INTO selected FROM public.user_dashboard_preferences WHERE company_id=c AND user_id=u FOR UPDATE;
  IF selected IS NULL THEN
    INSERT INTO public.user_dashboards(company_id,user_id,name,default_name,position,layout,default_presentation)
      VALUES(c,u,'Accueil',true,0,app.dashboard_default_layout(),true) RETURNING id INTO selected;
    UPDATE public.user_dashboard_preferences SET active_id=selected WHERE company_id=c AND user_id=u;
  END IF;
  IF target IS NOT NULL THEN
    SELECT * INTO board FROM public.user_dashboards WHERE company_id=c AND user_id=u AND id=target;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  END IF;
  IF action IN ('save_layout','reset') AND board.version <> (body->>'version')::integer THEN
    RETURN jsonb_build_object('code','conflict','version',board.version,'layout',board.layout);
  END IF;
  CASE action
    WHEN 'list' THEN NULL;
    WHEN 'create' THEN
      SELECT count(*) INTO n FROM public.user_dashboards WHERE company_id=c AND user_id=u;
      IF n >= 10 THEN RAISE EXCEPTION 'too_many'; END IF;
      INSERT INTO public.user_dashboards(company_id,user_id,name,icon,position,layout)
        VALUES(c,u,body->>'name',body->>'icon',n,'[]') RETURNING id INTO selected;
    WHEN 'rename' THEN
      UPDATE public.user_dashboards SET name=body->>'name', default_name=false, icon=body->>'icon', updated_at=now()
        WHERE company_id=c AND user_id=u AND id=target;
    WHEN 'select' THEN selected := target;
    WHEN 'delete' THEN
      IF selected = target THEN
        SELECT id INTO selected FROM public.user_dashboards WHERE company_id=c AND user_id=u AND id<>target
          ORDER BY (position < board.position), abs(position - board.position) LIMIT 1;
        IF selected IS NULL THEN RAISE EXCEPTION 'last_dashboard'; END IF;
      END IF;
      DELETE FROM public.user_dashboards WHERE company_id=c AND user_id=u AND id=target;
      UPDATE public.user_dashboards SET position=position-1, updated_at=now()
        WHERE company_id=c AND user_id=u AND position>board.position;
    WHEN 'reorder' THEN
      IF jsonb_typeof(body->'ids') IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
      SELECT count(*) INTO n FROM public.user_dashboards WHERE company_id=c AND user_id=u;
      IF n <> jsonb_array_length(body->'ids') OR n <> (
        SELECT count(DISTINCT d.id) FROM jsonb_array_elements_text(body->'ids') ids(id)
        JOIN public.user_dashboards d ON d.id=ids.id::uuid AND d.company_id=c AND d.user_id=u
      ) THEN RAISE EXCEPTION 'not_found'; END IF;
      UPDATE public.user_dashboards d SET position=ids.ord-1, updated_at=now()
        FROM jsonb_array_elements_text(body->'ids') WITH ORDINALITY AS ids(id,ord)
        WHERE d.company_id=c AND d.user_id=u AND d.id=ids.id::uuid;
    WHEN 'save_layout','reset' THEN
      layout_after := CASE WHEN action='reset' THEN app.dashboard_default_layout() ELSE app.dashboard_apply_edits(board.layout,body->'edits') END;
      UPDATE public.user_dashboards SET layout=layout_after, version=version+1, updated_at=now(),
        default_presentation=(action='reset' OR (board.default_presentation AND layout_after=board.layout))
        WHERE company_id=c AND user_id=u AND id=target;
  END CASE;
  UPDATE public.user_dashboard_preferences SET active_id=selected WHERE company_id=c AND user_id=u AND active_id IS DISTINCT FROM selected;
  PERFORM app._event_end(event_id,'dashboard',fingerprint,selected);
  RETURN app.dashboard_state();
END
$$;

ALTER FUNCTION app.dashboard_default_layout() OWNER TO app_owner;
ALTER FUNCTION app.dashboard_layout_valid(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.dashboard_apply_edits(jsonb,jsonb) OWNER TO app_owner;
ALTER FUNCTION app.dashboard_state() OWNER TO app_owner;
ALTER FUNCTION app.dashboard_once(text,uuid,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.dashboard_default_layout(), app.dashboard_layout_valid(jsonb),
  app.dashboard_apply_edits(jsonb,jsonb), app.dashboard_state(), app.dashboard_once(text,uuid,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.dashboard_once(text,uuid,jsonb) TO app_user;
