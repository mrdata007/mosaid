-- Company directories contain descriptive metadata only. No account numbers,
-- cash details, access grants or changes to partner identity or CRM assignments.
CREATE TABLE IF NOT EXISTS public.contact_directory (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('tag','title','industry','country','region','country_group','bank')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  details jsonb NOT NULL CHECK (details->>'kind' = kind),
  active boolean NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (company_id, id)
);
ALTER TABLE public.contact_directory OWNER TO app_owner;
ALTER TABLE public.contact_directory ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_directory FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_directory FROM PUBLIC, app_user;
DROP POLICY IF EXISTS contact_directory_owner ON public.contact_directory;
CREATE POLICY contact_directory_owner ON public.contact_directory FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contact_directory
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('id');

CREATE TABLE IF NOT EXISTS public.contact_classifications (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  customer_id uuid,
  supplier_id uuid,
  classification jsonb NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (company_id, id),
  CHECK (num_nonnulls(customer_id, supplier_id) = 1),
  UNIQUE (company_id, customer_id),
  UNIQUE (company_id, supplier_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id)
);
ALTER TABLE public.contact_classifications OWNER TO app_owner;
ALTER TABLE public.contact_classifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contact_classifications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.contact_classifications FROM PUBLIC, app_user;
DROP POLICY IF EXISTS contact_classifications_owner ON public.contact_classifications;
CREATE POLICY contact_classifications_owner ON public.contact_classifications FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.contact_classifications
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('id');

CREATE TABLE IF NOT EXISTS public.crm_teams (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  active boolean NOT NULL,
  leader_id uuid NOT NULL,
  member_ids uuid[] NOT NULL CHECK (cardinality(member_ids) > 0 AND leader_id = ANY(member_ids)),
  revision integer NOT NULL CHECK (revision > 0),
  PRIMARY KEY (company_id, id),
  FOREIGN KEY (company_id, leader_id) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.crm_teams OWNER TO app_owner;
ALTER TABLE public.crm_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_teams FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.crm_teams FROM PUBLIC, app_user;
DROP POLICY IF EXISTS crm_teams_owner ON public.crm_teams;
CREATE POLICY crm_teams_owner ON public.crm_teams FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
CREATE OR REPLACE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.crm_teams
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('id');

CREATE UNIQUE INDEX IF NOT EXISTS contact_directory_name ON public.contact_directory (company_id, kind, lower(name));
CREATE UNIQUE INDEX IF NOT EXISTS contact_directory_country ON public.contact_directory (company_id, (details->>'code')) WHERE kind = 'country';
CREATE UNIQUE INDEX IF NOT EXISTS contact_directory_region ON public.contact_directory
  (company_id, (details->>'countryId'), (details->>'code')) WHERE kind = 'region';
CREATE UNIQUE INDEX IF NOT EXISTS crm_teams_name ON public.crm_teams (company_id, lower(name));

CREATE OR REPLACE FUNCTION app._contact_text(v jsonb, lim integer) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = app, public, pg_temp
AS $$
  SELECT coalesce(jsonb_typeof(v) = 'string' AND length(v #>> '{}') BETWEEN 1 AND lim
    AND (v #>> '{}') = btrim(v #>> '{}') AND (v #>> '{}') !~ '[[:cntrl:]]', false)
$$;
ALTER FUNCTION app._contact_text(jsonb,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._contact_text(jsonb,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app._directory_ids(v jsonb, lim integer) RETURNS uuid[]
LANGUAGE plpgsql IMMUTABLE SET search_path = app, public, pg_temp
AS $$
DECLARE
  ids uuid[];
  n integer;
BEGIN
  IF jsonb_typeof(v) IS DISTINCT FROM 'array' OR jsonb_array_length(v) > lim THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  SELECT coalesce(array_agg(item::uuid ORDER BY ord), '{}'::uuid[]), count(DISTINCT item::uuid)
    INTO ids, n FROM jsonb_array_elements_text(v) WITH ORDINALITY AS a(item, ord);
  IF cardinality(ids) <> n THEN RAISE EXCEPTION 'invalid_input'; END IF;
  RETURN ids;
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_input';
END
$$;
ALTER FUNCTION app._directory_ids(jsonb,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._directory_ids(jsonb,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.contact_directory_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
BEGIN
  PERFORM app.require_permission('partners.view');
  PERFORM app.require_permission('partners.edit');
  RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', name, 'details', details, 'active', active, 'revision', revision
  ) ORDER BY kind, lower(name), id), '[]'::jsonb)
    FROM public.contact_directory WHERE company_id = app.current_company_id());
END
$$;
ALTER FUNCTION app.contact_directory_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.contact_directory_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contact_directory_list() TO app_user;

CREATE OR REPLACE FUNCTION app.contact_directory_save(p_event uuid, p_id uuid, p_revision integer, p_entry jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  k text := p_entry #>> '{details,kind}';
  d jsonb := p_entry->'details';
  enabled boolean;
  h text;
  prior uuid;
  target uuid := coalesce(p_id, gen_random_uuid());
  old public.contact_directory%ROWTYPE;
  countries uuid[] := '{}';
BEGIN
  PERFORM app.require_permission('partners.view');
  PERFORM app.require_permission('partners.edit');
  IF (p_id IS NULL) <> (p_revision IS NULL)
     OR NOT app._contact_text(p_entry->'name',120)
     OR jsonb_typeof(p_entry->'active') IS DISTINCT FROM 'boolean'
     OR jsonb_typeof(d) IS DISTINCT FROM 'object'
     OR (p_entry - ARRAY['details','active','name']) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  enabled := (p_entry->>'active')::boolean;
  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_id, p_revision, p_entry)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'contact_directory', h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;

  -- Serialize changes to the catalogue and its references within this company.
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text, 1569));
  IF p_id IS NOT NULL THEN
    SELECT * INTO old FROM public.contact_directory WHERE company_id = c AND id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF old.revision <> p_revision THEN RAISE EXCEPTION 'stale'; END IF;
    IF k IS DISTINCT FROM old.kind THEN RAISE EXCEPTION 'invalid_input'; END IF;
  END IF;
  CASE k
    WHEN 'tag' THEN
      IF d - ARRAY['kind','color'] <> '{}'::jsonb OR jsonb_typeof(d->'color') IS DISTINCT FROM 'number'
        OR d->>'color' !~ '^([0-9]|1[01])$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
    WHEN 'title' THEN
      IF d - ARRAY['kind','abbreviation'] <> '{}'::jsonb OR NOT app._contact_text(d->'abbreviation',30)
        THEN RAISE EXCEPTION 'invalid_input'; END IF;
    WHEN 'industry' THEN
      IF d - ARRAY['kind','fullName'] <> '{}'::jsonb OR NOT app._contact_text(d->'fullName',240)
        THEN RAISE EXCEPTION 'invalid_input'; END IF;
    WHEN 'country' THEN
      IF d - ARRAY['kind','code'] <> '{}'::jsonb OR coalesce(d->>'code','') !~ '^[A-Z]{2}$'
        THEN RAISE EXCEPTION 'invalid_input'; END IF;
      IF NOT enabled AND p_id IS NOT NULL AND (
        EXISTS (SELECT 1 FROM public.contact_directory e WHERE e.company_id = c AND e.active
          AND (e.details->>'countryId' = p_id::text OR e.details->'countryIds' ? p_id::text))
        OR EXISTS (SELECT 1 FROM public.contact_classifications x
          WHERE x.company_id = c AND x.classification->>'countryId' = p_id::text)
      ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    WHEN 'country_group' THEN
      IF d - ARRAY['kind','countryIds'] <> '{}'::jsonb THEN RAISE EXCEPTION 'invalid_input'; END IF;
      countries := app._directory_ids(d->'countryIds',300);
      d := jsonb_set(d, '{countryIds}', to_jsonb(countries));
    WHEN 'region', 'bank' THEN
      countries := ARRAY[(d->>'countryId')::uuid];
      d := jsonb_set(d, '{countryId}', to_jsonb(countries[1]));
      IF d IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
      IF k = 'bank' THEN
        IF d - ARRAY['kind','countryId','bic'] <> '{}'::jsonb OR NOT (d ? 'bic')
           OR (d->>'bic' IS NOT NULL AND d->>'bic' !~ '^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$')
          THEN RAISE EXCEPTION 'invalid_input'; END IF;
      ELSE
        IF d - ARRAY['kind','countryId','code'] <> '{}'::jsonb OR NOT app._contact_text(d->'code',12)
          OR d->>'code' !~ '^[A-Z0-9][A-Z0-9-]{0,11}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
        IF old.details->>'countryId' <> d->>'countryId' AND EXISTS (
          SELECT 1 FROM public.contact_classifications x
           WHERE x.company_id = c AND x.classification->>'regionId' = p_id::text
        ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
      END IF;
    ELSE RAISE EXCEPTION 'invalid_input';
  END CASE;
  IF cardinality(countries) <> (SELECT count(*) FROM public.contact_directory e
        WHERE e.company_id = c AND e.kind = 'country' AND e.active AND e.id = ANY(countries))
    THEN RAISE EXCEPTION 'invalid_input'; END IF;

  IF p_id IS NULL THEN
    INSERT INTO public.contact_directory(company_id, id, kind, name, details, active, revision)
      VALUES (c, target, k, p_entry->>'name', d, enabled, 1);
  ELSE
    UPDATE public.contact_directory SET name = p_entry->>'name', details = d, active = enabled,
      revision = revision + 1 WHERE company_id = c AND id = p_id;
  END IF;
  RETURN app._event_end(p_event, 'contact_directory', h, target);
EXCEPTION
  WHEN unique_violation THEN RAISE EXCEPTION 'code_taken';
  WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_input';
END
$$;
ALTER FUNCTION app.contact_directory_save(uuid,uuid,integer,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.contact_directory_save(uuid,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contact_directory_save(uuid,uuid,integer,jsonb) TO app_user;

CREATE OR REPLACE FUNCTION app._contact_partner(k text, partner uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path = app, public, pg_temp
AS $$
BEGIN
  PERFORM app.require_permission('partners.view');
  PERFORM app.require_permission('partners.edit');
  IF k = 'supplier' THEN
    PERFORM app.require_permission('purchases.view');
    PERFORM 1 FROM public.suppliers WHERE company_id = app.current_company_id() AND id = partner;
  ELSIF k = 'customer' THEN
    PERFORM 1 FROM public.customers WHERE company_id = app.current_company_id() AND id = partner;
  ELSE
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
END
$$;
ALTER FUNCTION app._contact_partner(text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._contact_partner(text,uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.contact_classification_get(k text, partner uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  rec public.contact_classifications%ROWTYPE;
BEGIN
  PERFORM app._contact_partner(k, partner);
  SELECT * INTO rec FROM public.contact_classifications
   WHERE company_id = app.current_company_id() AND
      ((k = 'customer' AND customer_id = partner) OR (k = 'supplier' AND supplier_id = partner));
  RETURN jsonb_build_object('revision', rec.revision, 'classification', coalesce(rec.classification,
    '{"tagIds":[],"titleId":null,"industryId":null,"countryId":null,"regionId":null,"bankId":null}'::jsonb));
END
$$;
ALTER FUNCTION app.contact_classification_get(text,uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.contact_classification_get(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contact_classification_get(text,uuid) TO app_user;

CREATE OR REPLACE FUNCTION app.contact_classification_save(p_event uuid, k text, partner uuid, p_revision integer, p_value jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  old public.contact_classifications%ROWTYPE;
  v jsonb := p_value;
  h text;
  prior uuid;
  tags uuid[];
  field text;
  id_value uuid;
  expected text;
  saved uuid;
BEGIN
  PERFORM app._contact_partner(k, partner);
  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), k, partner, p_revision, v)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'contact_classification', h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text, 1569));
  SELECT * INTO old FROM public.contact_classifications
   WHERE company_id = c AND ((k = 'customer' AND customer_id = partner) OR (k = 'supplier' AND supplier_id = partner))
   FOR UPDATE;
  IF old.revision IS DISTINCT FROM p_revision THEN RAISE EXCEPTION 'stale'; END IF;

  IF jsonb_typeof(v) IS DISTINCT FROM 'object'
     OR v - ARRAY['tagIds','titleId','industryId','countryId','regionId','bankId'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  tags := app._directory_ids(v->'tagIds', 50);
  IF cardinality(tags) <> (SELECT count(*) FROM public.contact_directory e
      WHERE e.company_id = c AND e.kind = 'tag' AND e.id = ANY(tags)
        AND (e.active OR old.classification->'tagIds' ? e.id::text)) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  v := jsonb_set(v, '{tagIds}', to_jsonb(tags));
  FOREACH expected IN ARRAY ARRAY['title','industry','country','region','bank'] LOOP
    field := expected || 'Id';
    IF NOT (v ? field) THEN RAISE EXCEPTION 'invalid_input'; END IF;
    id_value := (v->>field)::uuid;
    IF id_value IS NULL THEN CONTINUE; END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.contact_directory e
       WHERE e.company_id = c AND e.kind = expected AND e.id = id_value
         AND (e.active OR old.classification->>field = id_value::text)
         AND (expected <> 'region' OR e.details->>'countryId' = v->>'countryId')
    ) THEN RAISE EXCEPTION 'invalid_input'; END IF;
    v := jsonb_set(v, ARRAY[field], to_jsonb(id_value));
  END LOOP;
  IF old.id IS NULL THEN
    INSERT INTO public.contact_classifications(company_id, customer_id, supplier_id, classification, revision)
    VALUES (c, CASE WHEN k = 'customer' THEN partner END, CASE WHEN k = 'supplier' THEN partner END, v, 1)
    RETURNING id INTO saved;
  ELSE
    UPDATE public.contact_classifications SET classification = v, revision = revision + 1
     WHERE company_id = c AND id = old.id RETURNING id INTO saved;
  END IF;
  RETURN app._event_end(p_event, 'contact_classification', h, saved);
EXCEPTION WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_input';
END
$$;
ALTER FUNCTION app.contact_classification_save(uuid,text,uuid,integer,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.contact_classification_save(uuid,text,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.contact_classification_save(uuid,text,uuid,integer,jsonb) TO app_user;

CREATE OR REPLACE FUNCTION app._crm_team_candidates() RETURNS TABLE (person uuid, label text, eligible boolean)
LANGUAGE sql STABLE SET search_path = app, public, pg_temp
AS $$
  SELECT u.id, u.display_name, m.active AND u.active AND r.active AND
    (r.is_owner OR EXISTS (SELECT 1 FROM public.role_permissions rp
      WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = 'crm.view'))
    FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
   WHERE m.company_id = app.current_company_id() AND NOT u.is_shop_account
$$;
ALTER FUNCTION app._crm_team_candidates() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._crm_team_candidates() FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.crm_teams_list() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app.require_permission('users.manage');
  PERFORM app.require_permission('crm.configure');
  PERFORM app.require_permission('crm.view_all');
  RETURN (
    WITH teams AS MATERIALIZED (SELECT * FROM public.crm_teams WHERE company_id = c),
    counts AS (
      SELECT salesperson_user_id AS person, count(*) AS n FROM public.opportunities
       WHERE company_id = c AND state = 'open' AND NOT archived GROUP BY salesperson_user_id
    )
    SELECT jsonb_build_object(
      'teams', coalesce((SELECT jsonb_agg(jsonb_build_object(
         'id', t.id, 'name', t.name, 'active', t.active, 'revision', t.revision,
         'leaderId', t.leader_id, 'memberIds', t.member_ids,
         'openCount', coalesce((SELECT sum(n) FROM counts WHERE person = ANY(t.member_ids)), 0)
       ) ORDER BY lower(t.name), t.id) FROM teams t), '[]'::jsonb),
      'members', coalesce((SELECT jsonb_agg(jsonb_build_object(
         'userId', m.person, 'displayName', m.label, 'eligible', m.eligible
       ) ORDER BY lower(m.label), m.person) FROM app._crm_team_candidates() m
         WHERE m.eligible OR EXISTS (SELECT 1 FROM teams t WHERE m.person = ANY(t.member_ids))), '[]'::jsonb)
    )
  );
END
$$;
ALTER FUNCTION app.crm_teams_list() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.crm_teams_list() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.crm_teams_list() TO app_user;

CREATE OR REPLACE FUNCTION app.crm_team_save(p_event uuid, p_id uuid, p_revision integer, team jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  h text;
  prior uuid;
  target uuid := coalesce(p_id, gen_random_uuid());
  old public.crm_teams%ROWTYPE;
  members uuid[];
  leader uuid;
  enabled boolean;
BEGIN
  PERFORM app.require_permission('users.manage');
  PERFORM app.require_permission('crm.configure');
  PERFORM app.require_permission('crm.view_all');
  IF (p_id IS NULL) <> (p_revision IS NULL)
    OR NOT app._contact_text(team->'name',120)
    OR jsonb_typeof(team->'active') IS DISTINCT FROM 'boolean'
    OR team - ARRAY['name','active','leaderId','memberIds'] <> '{}'::jsonb THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  members := app._directory_ids(team->'memberIds', 2147483647);
  leader := (team->>'leaderId')::uuid;
  enabled := (team->>'active')::boolean;
  IF leader IS NULL OR NOT (leader = ANY(members)) THEN RAISE EXCEPTION 'invalid_input'; END IF;
  h := encode(sha256(convert_to(jsonb_build_array(app.current_user_id(), p_id, p_revision, team)::text, 'UTF8')), 'hex');
  prior := app._event_begin(p_event, 'crm_team', h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  IF p_id IS NOT NULL THEN
    SELECT * INTO old FROM public.crm_teams WHERE company_id = c AND id = p_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF old.revision <> p_revision THEN RAISE EXCEPTION 'stale'; END IF;
  END IF;
  -- Lock members in stable order, then verify eligibility against the current roles.
  PERFORM 1 FROM public.memberships m
    JOIN public.users u ON u.id = m.user_id
    JOIN public.company_roles r ON r.id = m.role_id AND r.company_id = m.company_id
   WHERE m.company_id = c AND m.user_id = ANY(members)
   ORDER BY m.user_id FOR SHARE OF m, u, r;
  IF cardinality(members) <> (
    SELECT count(*) FROM app._crm_team_candidates() m
     WHERE m.person = ANY(members)
       AND (m.eligible OR (NOT enabled AND m.person = ANY(old.member_ids)))
  ) THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO public.crm_teams(company_id, id, name, active, leader_id, member_ids, revision)
      VALUES (c, target, team->>'name', enabled, leader, members, 1);
  ELSE
    UPDATE public.crm_teams SET name = team->>'name', active = enabled, leader_id = leader,
      member_ids = members, revision = revision + 1 WHERE company_id = c AND id = p_id;
  END IF;
  RETURN app._event_end(p_event, 'crm_team', h, target);
EXCEPTION
  WHEN unique_violation THEN RAISE EXCEPTION 'code_taken';
  WHEN invalid_text_representation THEN RAISE EXCEPTION 'invalid_input';
END
$$;
ALTER FUNCTION app.crm_team_save(uuid,uuid,integer,jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.crm_team_save(uuid,uuid,integer,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.crm_team_save(uuid,uuid,integer,jsonb) TO app_user;
