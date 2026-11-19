-- 0145: CRM — pipeline of opportunities by stage, won / lost with a reason, tags, the link to quotes.
-- Slice CR1 of docs/superpowers/plans/2026-11-18-plan-new-apps.md §5 (planned there as 0067_crm;
-- renumbered: this session holds 0145-0149). No money moves, no stock, no PIN.
--
-- 1. Permissions crm.view (open the app, see one's own cards), crm.view_all (+ crm.view: every card of
--    the company), crm.manage (+ crm.view: write cards and tags), crm.configure (+ crm.manage: the
--    company-wide stages and lost reasons; QA M1). Templates of NEW companies: admin all four; ventes and rep crm.view + crm.manage (own cards only: they see the
--    cards where they are the salesperson or that they created). Existing companies: owners only until the CEO
--    ticks them (rule of 0012).
-- 2. crm_stages (company-wide, one team; Nouveau · Qualifié · Proposition · Gagné seeded for every
--    company, existing ones included, new ones by trigger). is_won: a card dropped there is won; a won
--    card dragged out of it is open again. crm_lost_reasons (Trop cher · Nous ne disposons pas de
--    personnes/compétences · Pas assez de stock seeded; deactivated, never deleted), crm_tags.
-- 3. opportunities: the prospect is plain text (contact name, company name, phone, e-mail, city: a
--    prospect is not a customer); customer_id optional (set it needs partners.view). Expected revenue
--    in centimes, probability in basis points, priority 0..3 (stars), expected close date, source,
--    state open | won | lost (won_at / lost_at / lost reason follow the state; a lost card needs a
--    reason), archived, position (server-assigned, as 0066 tasks). opportunity_tags.
--    Row rule (SELECT policy and every write): crm.view AND (crm.view_all OR salesperson = me OR
--    created_by = me). Personal data of the contact is readable by exactly those people. Audited.
-- 4. quotes.opportunity_id (nullable, same company). Set only by app.opportunity_create_quote_once,
--    at the quote's creation; a trigger refuses any later change (immutable_row), every role.
--    Readable as a column (quotes RLS: sales.view).
-- 5. Writes: app.* SECURITY DEFINER functions, each checks crm.manage and the row rule.
--    Positions: every write that places a card locks ALL stage rows of the company (ordered by id)
--    first, then renumbers the stages it touched 1..n, so two concurrent drags serialise.
--    Winning stays a human act (mark_won or a drop on a won stage); a linked quote becoming an order
--    never flips the card.
-- 6. app.opportunity_create_quote_once: crm.manage AND sales.manage; the card must have a customer
--    (customer_required) and must not be lost (invalid_transition); a draft quote without lines, the
--    link set in the same transaction. Same client event + same card -> the same quote.
-- 7. Read helpers: app.crm_activities() (per visible card with planned activities: the worst one, the
--    next one, mine), app._opportunity_list_match (the list / aggregate filter rule, written once),
--    app.crm_visible(salesperson, created_by).
-- 8. Chatter: opportunity joins app.chatter_require (crm.view + the row rule; write needs chatter.post)
--    and app._chatter_table (audit of opportunities). Both are WRAPPED (the previous body is renamed
--    and called for every other type), so the cases added by other migrations are kept whatever
--    their number. Tracked: name, state, expected revenue, expected close, salesperson, customer.
-- 9. client_events kinds opportunity_create, opportunity_quote.
--
-- Lock order: crm stages (all of the company, by id) -> opportunity -> quote.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('crm.view', '{}', false, true),
  ('crm.view_all', '{crm.view}', false, true),
  ('crm.manage', '{crm.view}', false, false),
  ('crm.configure', '{crm.manage}', false, false);
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin', 'crm.view'), ('admin', 'crm.view_all'), ('admin', 'crm.manage'), ('admin', 'crm.configure'),
  ('ventes', 'crm.view'), ('ventes', 'crm.manage'),
  ('rep', 'crm.view'), ('rep', 'crm.manage');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.crm_stages (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  position   integer NOT NULL CHECK (position BETWEEN 0 AND 100000),
  folded     boolean NOT NULL DEFAULT false,
  is_won     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE INDEX crm_stages_company_idx ON public.crm_stages (company_id, position);

CREATE TABLE public.crm_lost_reasons (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX crm_lost_reasons_name_uq ON public.crm_lost_reasons (company_id, lower(name));

CREATE TABLE public.crm_tags (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 60),
  color      integer NOT NULL DEFAULT 0 CHECK (color BETWEEN 0 AND 11),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX crm_tags_name_uq ON public.crm_tags (company_id, lower(name));

CREATE TABLE public.opportunities (
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id                uuid NOT NULL REFERENCES public.companies (id),
  name                      text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 200),
  customer_id               uuid,
  contact_name              text NOT NULL DEFAULT '' CHECK (length(contact_name) <= 120),
  partner_name              text NOT NULL DEFAULT '' CHECK (length(partner_name) <= 160),
  phone                     text NOT NULL DEFAULT '' CHECK (length(phone) <= 40),
  email                     text NOT NULL DEFAULT '' CHECK (length(email) <= 160 AND (email = '' OR email ~ '^[^@[:space:]]+@[^@[:space:]]+$')),
  city                      text NOT NULL DEFAULT '' CHECK (length(city) <= 80),
  expected_revenue_centimes bigint NOT NULL DEFAULT 0 CHECK (expected_revenue_centimes BETWEEN 0 AND 100000000000000),
  probability_bp            integer NOT NULL DEFAULT 1000 CHECK (probability_bp BETWEEN 0 AND 10000),
  stage_id                  uuid NOT NULL,
  salesperson_user_id       uuid,
  priority                  smallint NOT NULL DEFAULT 0 CHECK (priority BETWEEN 0 AND 3),
  expected_close            date,
  source                    text CHECK (source IN ('walk_in', 'phone', 'whatsapp', 'referral', 'tender', 'other')),
  description               text NOT NULL DEFAULT '' CHECK (length(description) <= 20000),
  state                     text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'won', 'lost')),
  lost_reason_id            uuid,
  lost_note                 text NOT NULL DEFAULT '' CHECK (length(lost_note) <= 2000),
  won_at                    timestamptz,
  lost_at                   timestamptz,
  archived                  boolean NOT NULL DEFAULT false,
  position                  integer NOT NULL CHECK (position BETWEEN 0 AND 10000000),
  created_by                uuid NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((state = 'won') = (won_at IS NOT NULL)),
  CHECK ((state = 'lost') = (lost_at IS NOT NULL)),
  CHECK ((state = 'lost') = (lost_reason_id IS NOT NULL)),
  CHECK (state = 'lost' OR lost_note = ''),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, stage_id) REFERENCES public.crm_stages (company_id, id),
  FOREIGN KEY (company_id, salesperson_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, lost_reason_id) REFERENCES public.crm_lost_reasons (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX opportunities_stage_idx ON public.opportunities (company_id, stage_id, position);
CREATE INDEX opportunities_salesperson_idx ON public.opportunities (company_id, salesperson_user_id);
CREATE INDEX opportunities_customer_idx ON public.opportunities (company_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX opportunities_close_idx ON public.opportunities (company_id, expected_close) WHERE expected_close IS NOT NULL;

CREATE TABLE public.opportunity_tags (
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  opportunity_id uuid NOT NULL,
  tag_id         uuid NOT NULL,
  PRIMARY KEY (opportunity_id, tag_id),
  FOREIGN KEY (company_id, opportunity_id) REFERENCES public.opportunities (company_id, id),
  FOREIGN KEY (company_id, tag_id) REFERENCES public.crm_tags (company_id, id)
);
CREATE INDEX opportunity_tags_company_idx ON public.opportunity_tags (company_id, tag_id);

ALTER TABLE public.crm_stages OWNER TO app_owner;
ALTER TABLE public.crm_lost_reasons OWNER TO app_owner;
ALTER TABLE public.crm_tags OWNER TO app_owner;
ALTER TABLE public.opportunities OWNER TO app_owner;
ALTER TABLE public.opportunity_tags OWNER TO app_owner;

-- The quote link (section 4).
ALTER TABLE public.quotes
  ADD COLUMN opportunity_id uuid,
  ADD CONSTRAINT quotes_opportunity_fk FOREIGN KEY (company_id, opportunity_id) REFERENCES public.opportunities (company_id, id);
CREATE INDEX quotes_opportunity_idx ON public.quotes (company_id, opportunity_id) WHERE opportunity_id IS NOT NULL;
GRANT SELECT (opportunity_id) ON public.quotes TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 3. Seeds and triggers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._seed_crm(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.crm_stages (company_id, name, position, folded, is_won)
    VALUES (p_company, 'Nouveau', 1, false, false),
           (p_company, 'Qualifié', 2, false, false),
           (p_company, 'Proposition', 3, false, false),
           (p_company, 'Gagné', 4, false, true);
    INSERT INTO public.crm_lost_reasons (company_id, name)
    VALUES (p_company, 'Trop cher'),
           (p_company, 'Nous ne disposons pas de personnes/compétences'),
           (p_company, 'Pas assez de stock');
  $$;

CREATE FUNCTION app.tg_company_crm() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_crm(NEW.id);
    RETURN NULL;
  END
  $$;
CREATE TRIGGER company_crm AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_crm();

SELECT app._seed_crm(c.id) FROM public.companies c;

-- The quote's opportunity is written once, at creation (app.opportunity_create_quote_once marks the
-- quote it just made with a transaction-local setting). Every other change -> immutable_row.
CREATE FUNCTION app.tg_quote_opportunity_fixed() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.opportunity_id IS NULL AND NEW.opportunity_id IS NOT NULL
       AND current_setting('app.crm_quote_link', true) = NEW.id::text THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER quotes_opportunity_fixed BEFORE UPDATE OF opportunity_id ON public.quotes
  FOR EACH ROW WHEN (OLD.opportunity_id IS DISTINCT FROM NEW.opportunity_id)
  EXECUTE FUNCTION app.tg_quote_opportunity_fixed();
CREATE FUNCTION app.tg_quote_opportunity_insert() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    -- A quote is born without a card; only the CRM function links it, right after.
    IF NEW.opportunity_id IS NOT NULL THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER quotes_opportunity_insert BEFORE INSERT ON public.quotes
  FOR EACH ROW WHEN (NEW.opportunity_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_quote_opportunity_insert();

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.opportunities
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 4. Row security and grants
-- ---------------------------------------------------------------------------------------------

-- The row rule of a card: crm.view_all, or the caller is its salesperson or its author. (crm.view is
-- checked by the policy / the functions.) Reads only its arguments and the session.
CREATE FUNCTION app.crm_visible(p_salesperson uuid, p_created_by uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.has_permission('crm.view_all')
           OR p_salesperson = app.current_user_id()
           OR p_created_by = app.current_user_id()
  $$;

ALTER TABLE public.crm_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_lost_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.crm_tags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_tags ENABLE ROW LEVEL SECURITY;

CREATE POLICY crm_stages_select ON public.crm_stages FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('crm.view')));
CREATE POLICY crm_lost_reasons_select ON public.crm_lost_reasons FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('crm.view')));
CREATE POLICY crm_tags_select ON public.crm_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('crm.view')));
CREATE POLICY opportunities_select ON public.opportunities FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_permission('crm.view'))
         AND ((SELECT app.has_permission('crm.view_all'))
              OR salesperson_user_id = (SELECT app.current_user_id())
              OR created_by = (SELECT app.current_user_id())));
-- A tag link is visible with its card (the subquery runs under the card's own policy).
CREATE POLICY opportunity_tags_select ON public.opportunity_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));

GRANT SELECT ON public.crm_stages, public.crm_lost_reasons, public.crm_tags, public.opportunities, public.opportunity_tags TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 5. Helpers
-- ---------------------------------------------------------------------------------------------

-- Locks every stage row of the company (by id). Every write that places a card calls it first.
CREATE FUNCTION app._lock_crm_stages(p_company uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM 1 FROM (SELECT s.id FROM public.crm_stages s WHERE s.company_id = p_company ORDER BY s.id FOR UPDATE) x;
  END
  $$;

-- Renumbers one stage 1..n (position, then id), writing only rows that change.
CREATE FUNCTION app._renumber_crm_stage(p_company uuid, p_stage_id uuid) RETURNS void
  LANGUAGE sql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.opportunities x SET position = o.n
      FROM (SELECT t.id, row_number() OVER (ORDER BY t.position, t.id)::int AS n
              FROM public.opportunities t WHERE t.company_id = p_company AND t.stage_id = p_stage_id) o
     WHERE x.id = o.id AND x.position <> o.n
  $$;

-- crm.manage + the row rule. Locks the company's stages, then the card. A card of another company,
-- unknown, or not visible to the caller -> not_found (no hint that it exists).
CREATE FUNCTION app._opportunity_for_write(p_id uuid) RETURNS public.opportunities
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('crm.manage');
    PERFORM app._lock_crm_stages(c);
    SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
    IF NOT FOUND OR NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN o;
  END
  $$;

-- Tag ids (json array of uuids, NULL = none): each of the company, else not_found. Deduplicated.
CREATE FUNCTION app._crm_tag_ids(p jsonb) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid[];
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) = 'null' THEN
      RETURN '{}';
    END IF;
    IF jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 50
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(p) e WHERE jsonb_typeof(e) <> 'string') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v := ARRAY(SELECT DISTINCT (e #>> '{}')::uuid FROM jsonb_array_elements(p) e);
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    IF EXISTS (SELECT 1 FROM unnest(v) x
                WHERE NOT EXISTS (SELECT 1 FROM public.crm_tags t WHERE t.company_id = app.current_company_id() AND t.id = x)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v;
  END
  $$;

-- Internal: a free text key (absent = unchanged by the caller; null or blank = ''), at most p_max.
CREATE FUNCTION app._crm_text(p jsonb, k text, p_max integer) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    IF jsonb_typeof(p -> k) NOT IN ('string', 'null') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := coalesce(btrim(p ->> k), '');
    IF length(v) > p_max THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v;
  END
  $$;

-- Internal: the optional keys of a card create / update (absent key = unchanged). Not stage / state.
CREATE FUNCTION app._opportunity_apply_fields(p_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
    v_n numeric;
    v_tags uuid[];
  BEGIN
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['name', 'customer_id', 'contact_name', 'partner_name', 'phone', 'email', 'city',
                                           'expected_revenue_centimes', 'probability_bp', 'salesperson_user_id', 'priority',
                                           'expected_close', 'source', 'description', 'tag_ids']);
    SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id;
    IF p_fields ? 'name' THEN
      o.name := app._j_text(p_fields, 'name');
      IF o.name IS NULL OR length(o.name) > 200 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'customer_id' AND app._j_uuid(p_fields, 'customer_id') IS DISTINCT FROM o.customer_id THEN
      o.customer_id := app._j_uuid(p_fields, 'customer_id');
      IF o.customer_id IS NOT NULL THEN
        -- Linking a customer reveals its name: partners.view (customers' own See code).
        PERFORM app.require_permission('partners.view');
        IF NOT EXISTS (SELECT 1 FROM public.customers x WHERE x.company_id = c AND x.id = o.customer_id) THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    END IF;
    IF p_fields ? 'contact_name' THEN o.contact_name := app._crm_text(p_fields, 'contact_name', 120); END IF;
    IF p_fields ? 'partner_name' THEN o.partner_name := app._crm_text(p_fields, 'partner_name', 160); END IF;
    IF p_fields ? 'phone' THEN o.phone := app._crm_text(p_fields, 'phone', 40); END IF;
    IF p_fields ? 'city' THEN o.city := app._crm_text(p_fields, 'city', 80); END IF;
    IF p_fields ? 'email' THEN
      o.email := lower(app._crm_text(p_fields, 'email', 160));
      IF o.email <> '' AND o.email !~ '^[^@[:space:]]+@[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'description' THEN
      IF jsonb_typeof(p_fields -> 'description') NOT IN ('string', 'null') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      o.description := coalesce(p_fields ->> 'description', '');
      IF length(o.description) > 20000 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    IF p_fields ? 'expected_revenue_centimes' THEN
      v_n := app._j_num(p_fields, 'expected_revenue_centimes');
      IF v_n IS NULL OR v_n <> trunc(v_n) OR v_n < 0 OR v_n > 100000000000000 THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      o.expected_revenue_centimes := v_n::bigint;
    END IF;
    IF p_fields ? 'probability_bp' THEN
      v_n := app._j_num(p_fields, 'probability_bp');
      IF v_n IS NULL OR v_n <> trunc(v_n) OR v_n < 0 OR v_n > 10000 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      o.probability_bp := v_n::integer;
    END IF;
    IF p_fields ? 'salesperson_user_id' AND app._j_uuid(p_fields, 'salesperson_user_id') IS DISTINCT FROM o.salesperson_user_id THEN
      o.salesperson_user_id := app._j_uuid(p_fields, 'salesperson_user_id');
      -- A new salesperson is an active member, not a shop account (as an activity's assignee).
      IF o.salesperson_user_id IS NOT NULL THEN
        PERFORM app._chatter_member(o.salesperson_user_id);
      END IF;
    END IF;
    IF p_fields ? 'priority' THEN
      v_n := app._j_num(p_fields, 'priority');
      IF v_n IS NULL OR v_n NOT IN (0, 1, 2, 3) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      o.priority := v_n::smallint;
    END IF;
    IF p_fields ? 'expected_close' THEN
      o.expected_close := app._j_date(p_fields, 'expected_close');
    END IF;
    IF p_fields ? 'source' THEN
      o.source := app._j_text(p_fields, 'source');
      IF o.source IS NOT NULL AND o.source NOT IN ('walk_in', 'phone', 'whatsapp', 'referral', 'tender', 'other') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    UPDATE public.opportunities
       SET name = o.name, customer_id = o.customer_id, contact_name = o.contact_name, partner_name = o.partner_name,
           phone = o.phone, email = o.email, city = o.city, expected_revenue_centimes = o.expected_revenue_centimes,
           probability_bp = o.probability_bp, salesperson_user_id = o.salesperson_user_id, priority = o.priority,
           expected_close = o.expected_close, source = o.source, description = o.description
     WHERE id = o.id
       AND (name, customer_id, contact_name, partner_name, phone, email, city, expected_revenue_centimes, probability_bp,
            salesperson_user_id, priority, expected_close, source, description)
           IS DISTINCT FROM
           (o.name, o.customer_id, o.contact_name, o.partner_name, o.phone, o.email, o.city, o.expected_revenue_centimes,
            o.probability_bp, o.salesperson_user_id, o.priority, o.expected_close, o.source, o.description);
    IF p_fields ? 'tag_ids' THEN
      v_tags := app._crm_tag_ids(p_fields -> 'tag_ids');
      DELETE FROM public.opportunity_tags l WHERE l.company_id = c AND l.opportunity_id = o.id AND NOT (l.tag_id = ANY (v_tags));
      INSERT INTO public.opportunity_tags (company_id, opportunity_id, tag_id)
      SELECT c, o.id, x FROM unnest(v_tags) x ON CONFLICT DO NOTHING;
    END IF;
  END
  $$;

-- Internal: places the card in p_stage right after p_after (NULL = first), positions 1..n; renumbers
-- the stage it left. The caller holds the stage locks.
CREATE FUNCTION app._opportunity_place(p_id uuid, p_old_stage uuid, p_stage uuid, p_after uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
    v_at integer;
  BEGIN
    v_ids := ARRAY(SELECT x.id FROM public.opportunities x
                    WHERE x.company_id = c AND x.stage_id = p_stage AND x.id <> p_id
                    ORDER BY x.position, x.id);
    v_at := CASE WHEN p_after IS NULL THEN 0 ELSE array_position(v_ids, p_after) END;
    IF v_at IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_ids := v_ids[1:v_at] || p_id || v_ids[v_at + 1:];
    UPDATE public.opportunities x SET stage_id = p_stage, position = o.n
      FROM unnest(v_ids) WITH ORDINALITY AS o (id, n)
     WHERE x.company_id = c AND x.id = o.id AND (x.position <> o.n OR x.stage_id <> p_stage);
    IF p_old_stage IS DISTINCT FROM p_stage AND p_old_stage IS NOT NULL THEN
      PERFORM app._renumber_crm_stage(c, p_old_stage);
    END IF;
  END
  $$;

-- Internal: the last card of a stage (NULL when empty), for "put at the end".
CREATE FUNCTION app._crm_stage_last(p_stage uuid, p_except uuid) RETURNS uuid
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.id FROM public.opportunities x
     WHERE x.company_id = app.current_company_id() AND x.stage_id = p_stage AND x.id <> p_except
     ORDER BY x.position DESC, x.id DESC LIMIT 1
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Cards
-- ---------------------------------------------------------------------------------------------

-- crm.manage. A new open card at the end of its stage (the first stage when NULL). A stage marked
-- won -> the card is born won. salesperson defaults to the caller (absent key). Same event + same
-- content -> the first id.
CREATE FUNCTION app.opportunity_create_once(p_event uuid, p_name text, p_stage_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
    h text;
    v_stage uuid := p_stage_id;
    v_won boolean;
    v_fields jsonb := coalesce(p_fields, '{}'::jsonb);
  BEGIN
    PERFORM app.require_permission('crm.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_name, p_stage_id, p_fields)::text);
    v := app._event_begin(p_event, 'opportunity_create', h);
    IF v IS NOT NULL THEN
      -- Events are company-wide: answer a replay only to someone who may see the card.
      IF NOT EXISTS (SELECT 1 FROM public.opportunities x WHERE x.id = v AND app.crm_visible(x.salesperson_user_id, x.created_by)) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN v;
    END IF;
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 200 OR jsonb_typeof(v_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._lock_crm_stages(c);
    IF v_stage IS NULL THEN
      SELECT s.id INTO v_stage FROM public.crm_stages s WHERE s.company_id = c ORDER BY s.position, s.id LIMIT 1;
    END IF;
    SELECT s.is_won INTO v_won FROM public.crm_stages s WHERE s.company_id = c AND s.id = v_stage;
    IF v_won IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.opportunities (company_id, name, stage_id, position, state, won_at, probability_bp, salesperson_user_id, created_by)
    VALUES (c, btrim(p_name), v_stage,
            coalesce((SELECT max(x.position) FROM public.opportunities x WHERE x.company_id = c AND x.stage_id = v_stage), 0) + 1,
            CASE WHEN v_won THEN 'won' ELSE 'open' END, CASE WHEN v_won THEN now() END,
            CASE WHEN v_won THEN 10000 ELSE 1000 END,
            app.current_user_id(), app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._opportunity_apply_fields(v, v_fields);
    RETURN app._event_end(p_event, 'opportunity_create', h, v);
  END
  $$;

-- crm.manage + row rule. Any state (a won or lost card stays editable, as the reference).
CREATE FUNCTION app.opportunity_update(p_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._opportunity_for_write(p_id);
    PERFORM app._opportunity_apply_fields(p_id, p_fields);
  END
  $$;

-- crm.manage + row rule. The drag: to p_stage_id right after p_after_id (NULL = first). A lost card
-- does not move (invalid_transition: reopen it first). Into a won stage -> won; a won card out of a
-- won stage -> open again.
CREATE FUNCTION app.opportunity_set_stage(p_id uuid, p_stage_id uuid, p_after_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    o public.opportunities%ROWTYPE;
    v_won boolean;
  BEGIN
    o := app._opportunity_for_write(p_id);
    c := o.company_id;
    SELECT s.is_won INTO v_won FROM public.crm_stages s WHERE s.company_id = c AND s.id = p_stage_id;
    IF v_won IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_after_id = p_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF o.state = 'lost' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_after_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.opportunities x WHERE x.company_id = c AND x.id = p_after_id AND x.stage_id = p_stage_id
                          AND app.crm_visible(x.salesperson_user_id, x.created_by)) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._opportunity_place(p_id, o.stage_id, p_stage_id, p_after_id);
    IF v_won AND o.state = 'open' THEN
      UPDATE public.opportunities SET state = 'won', won_at = now(), probability_bp = 10000 WHERE id = p_id;
    ELSIF NOT v_won AND o.state = 'won' THEN
      UPDATE public.opportunities SET state = 'open', won_at = NULL WHERE id = p_id;
    END IF;
  END
  $$;

-- crm.manage + row rule. Open -> won ("Gagné"): moves to the first won stage (if the company has one),
-- at its end; probability 100 %. Not open -> already_decided.
CREATE FUNCTION app.opportunity_mark_won(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.opportunities%ROWTYPE;
    v_stage uuid;
  BEGIN
    o := app._opportunity_for_write(p_id);
    IF o.state <> 'open' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT s.id INTO v_stage FROM public.crm_stages s WHERE s.company_id = o.company_id AND s.is_won ORDER BY s.position, s.id LIMIT 1;
    IF v_stage IS NOT NULL AND v_stage <> o.stage_id THEN
      PERFORM app._opportunity_place(p_id, o.stage_id, v_stage, app._crm_stage_last(v_stage, p_id));
    END IF;
    UPDATE public.opportunities SET state = 'won', won_at = now(), probability_bp = 10000 WHERE id = p_id;
  END
  $$;

-- crm.manage + row rule. Open -> lost ("Perdu"): a reason of the company is required (an inactive
-- one is refused: not_found), with an optional note; probability 0. Not open -> already_decided.
CREATE FUNCTION app.opportunity_mark_lost(p_id uuid, p_reason_id uuid, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.opportunities%ROWTYPE;
    v_note text := coalesce(btrim(p_note), '');
  BEGIN
    o := app._opportunity_for_write(p_id);
    IF p_reason_id IS NULL OR length(v_note) > 2000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.crm_lost_reasons r WHERE r.company_id = o.company_id AND r.id = p_reason_id AND r.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF o.state <> 'open' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.opportunities
       SET state = 'lost', lost_at = now(), lost_reason_id = p_reason_id, lost_note = v_note, probability_bp = 0
     WHERE id = p_id;
  END
  $$;

-- crm.manage + row rule. Won / lost -> open ("Restaurer"): clears won_at, lost_at, reason and note. A
-- card sitting in a won stage goes to the end of the last stage that is not won (if any).
-- Open -> invalid_transition.
CREATE FUNCTION app.opportunity_reopen(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.opportunities%ROWTYPE;
    v_stage uuid;
  BEGIN
    o := app._opportunity_for_write(p_id);
    IF o.state = 'open' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF (SELECT s.is_won FROM public.crm_stages s WHERE s.id = o.stage_id) THEN
      SELECT s.id INTO v_stage FROM public.crm_stages s
       WHERE s.company_id = o.company_id AND NOT s.is_won ORDER BY s.position DESC, s.id DESC LIMIT 1;
      IF v_stage IS NOT NULL THEN
        PERFORM app._opportunity_place(p_id, o.stage_id, v_stage, app._crm_stage_last(v_stage, p_id));
      END IF;
    END IF;
    UPDATE public.opportunities
       SET state = 'open', won_at = NULL, lost_at = NULL, lost_reason_id = NULL, lost_note = ''
     WHERE id = p_id;
  END
  $$;

-- crm.manage + row rule. Archive / restore (the list hides archived cards unless asked).
CREATE FUNCTION app.opportunity_archive(p_id uuid, p_archived boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_archived IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._opportunity_for_write(p_id);
    UPDATE public.opportunities SET archived = p_archived WHERE id = p_id AND archived <> p_archived;
  END
  $$;

-- crm.manage AND sales.manage + row rule. "Nouveau devis": a draft quote (no lines) for the card's
-- customer, linked to the card. No customer -> customer_required; a lost card -> invalid_transition.
-- Same event + same card -> the same quote (another card -> invalid_event).
CREATE FUNCTION app.opportunity_create_quote_once(p_event uuid, p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.opportunities%ROWTYPE;
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('crm.manage');
    -- The card first (not_found for a card the caller cannot see), then the sales right, then the
    -- replay (so a replay never answers someone who could not make the quote).
    o := app._opportunity_for_write(p_id);
    PERFORM app.require_permission('sales.manage');
    h := md5(jsonb_build_array(p_id)::text);
    v := app._event_begin(p_event, 'opportunity_quote', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF o.state = 'lost' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF o.customer_id IS NULL THEN
      RAISE EXCEPTION 'customer_required';
    END IF;
    v := app._create_quote(o.customer_id, '[]'::jsonb, NULL, NULL);
    PERFORM set_config('app.crm_quote_link', v::text, true);
    UPDATE public.quotes SET opportunity_id = o.id WHERE company_id = o.company_id AND id = v;
    PERFORM set_config('app.crm_quote_link', '', true);
    RETURN app._event_end(p_event, 'opportunity_quote', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Stages, lost reasons, tags
-- ---------------------------------------------------------------------------------------------

-- crm.configure. New stage at the end (p_id NULL; at most 30) or rename / fold / won flag.
-- Changing the won flag does not change the state of the cards already in the stage.
CREATE FUNCTION app.crm_stage_save(p_id uuid, p_name text, p_folded boolean, p_is_won boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('crm.configure');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 60 OR p_folded IS NULL OR p_is_won IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._lock_crm_stages(c);
    IF p_id IS NULL THEN
      IF (SELECT count(*) FROM public.crm_stages s WHERE s.company_id = c) >= 30 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.crm_stages (company_id, name, position, folded, is_won)
      VALUES (c, btrim(p_name), coalesce((SELECT max(s.position) FROM public.crm_stages s WHERE s.company_id = c), 0) + 1, p_folded, p_is_won)
      RETURNING id INTO v;
    ELSE
      UPDATE public.crm_stages SET name = btrim(p_name), folded = p_folded, is_won = p_is_won
       WHERE company_id = c AND id = p_id
      RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN v;
  END
  $$;

-- crm.configure. Every stage of the company exactly once, in the new order.
CREATE FUNCTION app.crm_stages_reorder(p_stage_ids uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
  BEGIN
    PERFORM app.require_permission('crm.configure');
    c := app.current_company_id();
    PERFORM app._lock_crm_stages(c);
    IF p_stage_ids IS NULL OR cardinality(p_stage_ids) <> (SELECT count(DISTINCT x) FROM unnest(p_stage_ids) x)
       OR (SELECT array_agg(x ORDER BY x) FROM unnest(p_stage_ids) x)
          IS DISTINCT FROM (SELECT array_agg(s.id ORDER BY s.id) FROM public.crm_stages s WHERE s.company_id = c) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.crm_stages s SET position = o.n
      FROM unnest(p_stage_ids) WITH ORDINALITY AS o (id, n)
     WHERE s.company_id = c AND s.id = o.id AND s.position <> o.n;
  END
  $$;

-- crm.configure. New reason (p_id NULL) or rename / (de)activate. Same name (any case) -> code_taken.
CREATE FUNCTION app.crm_lost_reason_save(p_id uuid, p_name text, p_active boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('crm.configure');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 120 OR p_active IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.crm_lost_reasons (company_id, name, active) VALUES (c, btrim(p_name), p_active) RETURNING id INTO v;
      ELSE
        UPDATE public.crm_lost_reasons SET name = btrim(p_name), active = p_active WHERE company_id = c AND id = p_id RETURNING id INTO v;
        IF v IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v;
  END
  $$;

-- crm.manage. New tag (p_id NULL) or rename / recolour. Same name (any case) -> code_taken.
CREATE FUNCTION app.crm_tag_save(p_id uuid, p_name text, p_color integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v uuid;
  BEGIN
    PERFORM app.require_permission('crm.manage');
    c := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR length(btrim(p_name)) > 60 OR p_color IS NULL OR p_color NOT BETWEEN 0 AND 11 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      IF p_id IS NULL THEN
        INSERT INTO public.crm_tags (company_id, name, color) VALUES (c, btrim(p_name), p_color) RETURNING id INTO v;
      ELSE
        UPDATE public.crm_tags SET name = btrim(p_name), color = p_color WHERE company_id = c AND id = p_id RETURNING id INTO v;
        IF v IS NULL THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'code_taken';
    END;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Activities of the cards (kanban progress bar, "Mes activités")
-- ---------------------------------------------------------------------------------------------

-- crm.view. Every card the caller may see that has at least one planned activity (of anyone): the
-- worst one ('overdue' | 'today' | 'planned'), the next one (earliest due date: summary, due date,
-- type name) and whether the caller has a planned activity on it. A card absent here has none.
CREATE FUNCTION app.crm_activities()
  RETURNS TABLE (opportunity_id uuid, activity_state text, next_summary text, next_due date, next_type text, mine boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    PERFORM app.require_permission('crm.view');
    RETURN QUERY
      WITH acts AS (
        SELECT a.record_id AS rid, a.summary, a.due_date, t.name AS type_name, a.assigned_user_id,
               CASE app._due_state(a.due_date) WHEN 'overdue' THEN 1 WHEN 'today' THEN 2 ELSE 3 END AS w,
               row_number() OVER (PARTITION BY a.record_id ORDER BY a.due_date, a.id) AS rn
          FROM public.record_activities a
          JOIN public.activity_types t ON t.company_id = a.company_id AND t.id = a.activity_type_id
          JOIN public.opportunities o ON o.company_id = a.company_id AND o.id = a.record_id
         WHERE a.company_id = c AND a.record_type = 'opportunity' AND a.state = 'planned'
           AND app.crm_visible(o.salesperson_user_id, o.created_by)
      )
      SELECT x.rid,
             CASE min(x.w) WHEN 1 THEN 'overdue' WHEN 2 THEN 'today' ELSE 'planned' END,
             max(x.summary) FILTER (WHERE x.rn = 1),
             max(x.due_date) FILTER (WHERE x.rn = 1),
             max(x.type_name) FILTER (WHERE x.rn = 1),
             bool_or(x.assigned_user_id = app.current_user_id())
        FROM acts x GROUP BY x.rid;
  END
  $$;

-- The filter / search rule of opportunities.list AND opportunities.aggregate, written once (as 0057
-- for quotes) so the board's column sums and the list cannot drift apart. Plain invoker function: it
-- reads its arguments, the session's user id and opportunity_tags (under its row rule).
--   state filters 'open' | 'won' | 'lost' OR-ed; none of them -> open and won (lost cards are hidden,
--   as the reference); 'archived' -> archived cards only, else archived cards are hidden; 'mine' (I am
--   the salesperson), 'unassigned', 'my_activities' (I have a planned activity), 'overdue' (a planned
--   activity is late) AND-ed. Search: name | contact (contact name, company name, e-mail, phone) |
--   customer (name), contains, any case. p_tag: cards with that tag.
CREATE FUNCTION app._opportunity_list_match(p_filters text[], p_search_field text, p_search_text text, p_tag uuid,
                                            p_id uuid, p_name text, p_contact_name text, p_partner_name text, p_email text,
                                            p_phone text, p_customer_name text, p_salesperson uuid, p_state text,
                                            p_archived boolean, p_activity_state text, p_activity_mine boolean)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (CASE WHEN p_filters && ARRAY['open', 'won', 'lost'] THEN p_state = ANY (p_filters) ELSE p_state <> 'lost' END)
       AND (p_archived = ('archived' = ANY (p_filters)))
       AND (NOT 'mine' = ANY (p_filters) OR p_salesperson = app.current_user_id())
       AND (NOT 'unassigned' = ANY (p_filters) OR p_salesperson IS NULL)
       AND (NOT 'my_activities' = ANY (p_filters) OR coalesce(p_activity_mine, false))
       AND (NOT 'overdue' = ANY (p_filters) OR p_activity_state = 'overdue')
       AND (p_tag IS NULL OR EXISTS (SELECT 1 FROM public.opportunity_tags l WHERE l.opportunity_id = p_id AND l.tag_id = p_tag))
       AND (p_search_field IS NULL
            OR (p_search_field = 'name' AND strpos(lower(p_name), lower(p_search_text)) > 0)
            OR (p_search_field = 'contact' AND (strpos(lower(p_contact_name), lower(p_search_text)) > 0
                                               OR strpos(lower(p_partner_name), lower(p_search_text)) > 0
                                               OR strpos(lower(p_email), lower(p_search_text)) > 0
                                               OR strpos(lower(p_phone), lower(p_search_text)) > 0))
            OR (p_search_field = 'customer' AND strpos(lower(coalesce(p_customer_name, '')), lower(p_search_text)) > 0))
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Chatter: wrap chatter_require and _chatter_table (keep every case other migrations added)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.chatter_require(app.chatter_record_type, uuid, boolean) RENAME TO _chatter_require_before_crm;
REVOKE EXECUTE ON FUNCTION app._chatter_require_before_crm(app.chatter_record_type, uuid, boolean) FROM PUBLIC, app_user;

CREATE FUNCTION app.chatter_require(p_type app.chatter_record_type, p_id uuid, p_write boolean) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    o public.opportunities%ROWTYPE;
  BEGIN
    IF p_type IS DISTINCT FROM 'opportunity'::app.chatter_record_type THEN
      PERFORM app._chatter_require_before_crm(p_type, p_id, p_write);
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
    END IF;
  END
  $$;

ALTER FUNCTION app._chatter_table(app.chatter_record_type) RENAME TO _chatter_table_before_crm;
REVOKE EXECUTE ON FUNCTION app._chatter_table_before_crm(app.chatter_record_type) FROM PUBLIC, app_user;

CREATE FUNCTION app._chatter_table(p_type app.chatter_record_type) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_type = 'opportunity' THEN 'opportunities' ELSE app._chatter_table_before_crm(p_type) END
  $$;

INSERT INTO public.chatter_tracked_fields (record_type, column_name, label_key, value_kind, needs_permission) VALUES
  ('opportunity', 'name', 'name', 'text', NULL),
  ('opportunity', 'state', 'status', 'status', NULL),
  ('opportunity', 'expected_revenue_centimes', 'expected_revenue', 'money', NULL),
  ('opportunity', 'expected_close', 'expected_close', 'date', NULL),
  ('opportunity', 'salesperson_user_id', 'salesperson', 'user', NULL),
  ('opportunity', 'customer_id', 'customer', 'customer', 'partners.view');

-- ---------------------------------------------------------------------------------------------
-- 10. Ownership and EXECUTE grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no grant to app_user).
  FOREACH f IN ARRAY ARRAY[
    'app._seed_crm(uuid)',
    'app.tg_company_crm()',
    'app.tg_quote_opportunity_fixed()',
    'app.tg_quote_opportunity_insert()',
    'app._lock_crm_stages(uuid)',
    'app._renumber_crm_stage(uuid, uuid)',
    'app._opportunity_for_write(uuid)',
    'app._crm_tag_ids(jsonb)',
    'app._crm_text(jsonb, text, integer)',
    'app._opportunity_apply_fields(uuid, jsonb)',
    'app._opportunity_place(uuid, uuid, uuid, uuid)',
    'app._crm_stage_last(uuid, uuid)',
    'app._chatter_require_before_crm(app.chatter_record_type, uuid, boolean)',
    'app._chatter_table_before_crm(app.chatter_record_type)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- Called by app_user (each checks its own permission, or reveals nothing sensitive).
  FOREACH f IN ARRAY ARRAY[
    'app.crm_visible(uuid, uuid)',
    'app.opportunity_create_once(uuid, text, uuid, jsonb)',
    'app.opportunity_update(uuid, jsonb)',
    'app.opportunity_set_stage(uuid, uuid, uuid)',
    'app.opportunity_mark_won(uuid)',
    'app.opportunity_mark_lost(uuid, uuid, text)',
    'app.opportunity_reopen(uuid)',
    'app.opportunity_archive(uuid, boolean)',
    'app.opportunity_create_quote_once(uuid, uuid)',
    'app.crm_stage_save(uuid, text, boolean, boolean)',
    'app.crm_stages_reorder(uuid[])',
    'app.crm_lost_reason_save(uuid, text, boolean)',
    'app.crm_tag_save(uuid, text, integer)',
    'app.crm_activities()',
    'app._opportunity_list_match(text[], text, text, uuid, uuid, text, text, text, text, text, text, uuid, text, boolean, text, boolean)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

-- chatter_require and _chatter_table: the grants the previous functions had.
ALTER FUNCTION app.chatter_require(app.chatter_record_type, uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.chatter_require(app.chatter_record_type, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.chatter_require(app.chatter_record_type, uuid, boolean) TO app_user;
ALTER FUNCTION app._chatter_table(app.chatter_record_type) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._chatter_table(app.chatter_record_type) FROM PUBLIC;
