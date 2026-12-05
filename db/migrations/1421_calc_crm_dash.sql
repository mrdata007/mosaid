-- 1421: Calculateur de devis, phase 2d: the CRM link and the Accueil tiles (architecture 2026-12-05 v2, 8.2, 9.2 rows
-- CRM and Accueil/dashboards). AFTER THE RELEASE. Touches NOTHING of 1400-1409: every engine function stays as it is.
--
--   calc_estimates.opportunity_id   a calculation started from a CRM card (« Calculer »). Nullable, same company
--                                   (composite key). A new VERSION of a calculation (calc.revise) inherits it from its
--                                   root (BEFORE INSERT trigger), so the card keeps seeing every version.
--   quote link stamp                the moment a calculation's quote is made (calc_quote_links INSERT), the quote gets
--                                   the card in quotes.opportunity_id (the CRM's own write-once column, 0145): the
--                                   card's « Devis » tab and the « Gagné ? » hint then see it like any other quote.
--                                   Won / lost stays CRM's own action: nothing here ever moves a card.
--   opportunity_calc_seed           what a new calculation takes from the card (customer, title); crm.manage + the
--                                   card's row rule + calc.use; a lost card is refused (as « Nouveau devis »).
--   opportunity_create_calc         the card's « Calculer »: app.calc_create (untouched) + the link. Replay-safe on the
--                                   same event. Plan gating: the op is named opportunities.create_calc (Pro, CRM prefix).
--   opportunity_calcs               the card's calculations (every version, newest first) with the status computed from
--                                   the live quote (app._calc_status, never typed twice). Money only with calc.price.
--   calc_stats                      the Accueil tiles, computed at read time from the owning tables: nothing stored.
--                                   calc.use: counts only. calc.price: amounts too (the quote's HT, the one selling
--                                   price). Margins are NOT here (phase 3). Never on an AI channel (app._calc_wall).
--
-- The calculation status shown anywhere is app._calc_status(state, quote status): brouillon / devis fait / envoyé /
-- gagné / perdu / expiré / annulé. A job counts once: its LATEST version decides (v1 refused then v2 accepted = won).

-- ---------------------------------------------------------------------------------------------
-- 1. The link column and its two triggers
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.calc_estimates
  ADD COLUMN opportunity_id uuid,
  ADD CONSTRAINT calc_estimates_opportunity_fk FOREIGN KEY (company_id, opportunity_id) REFERENCES public.opportunities (company_id, id);
CREATE INDEX calc_estimates_opportunity_idx ON public.calc_estimates (company_id, opportunity_id) WHERE opportunity_id IS NOT NULL;

-- A new version (root_id <> id) keeps the card of its root.
CREATE FUNCTION app.tg_calc_opportunity_inherit() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
BEGIN
  IF NEW.opportunity_id IS NULL AND NEW.root_id <> NEW.id THEN
    SELECT r.opportunity_id INTO NEW.opportunity_id FROM public.calc_estimates r WHERE r.company_id = NEW.company_id AND r.id = NEW.root_id;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER calc_estimates_opportunity BEFORE INSERT ON public.calc_estimates
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_opportunity_inherit();

-- The quote made from a calculation of a card belongs to the card (the CRM's write-once link, marked the same way
-- app.opportunity_create_quote_once marks it).
CREATE FUNCTION app.tg_calc_link_opportunity() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  v_opp uuid;
BEGIN
  SELECT e.opportunity_id INTO v_opp FROM public.calc_estimates e WHERE e.company_id = NEW.company_id AND e.id = NEW.estimate_id;
  IF v_opp IS NOT NULL THEN
    PERFORM set_config('app.crm_quote_link', NEW.quote_id::text, true);
    UPDATE public.quotes SET opportunity_id = v_opp
     WHERE company_id = NEW.company_id AND id = NEW.quote_id AND opportunity_id IS NULL;
    PERFORM set_config('app.crm_quote_link', '', true);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER calc_quote_links_opportunity AFTER INSERT ON public.calc_quote_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_calc_link_opportunity();

-- ---------------------------------------------------------------------------------------------
-- 2. « Calculer » on a card
-- ---------------------------------------------------------------------------------------------

-- crm.manage + the card's row rule + calc.use. What a new calculation takes from the card.
CREATE FUNCTION app.opportunity_calc_seed(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  o public.opportunities%ROWTYPE;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app.require_permission('crm.manage');
  SELECT * INTO o FROM public.opportunities x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
  IF NOT FOUND OR NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF o.state = 'lost' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  RETURN jsonb_build_object('customerId', o.customer_id, 'title', left(o.name, 160));
END $$;

-- The same checks, then app.calc_create (rows built by the API from the template, never from the client) and the link.
-- The customer in p_meta must be the card's own (the API reads it from opportunity_calc_seed).
CREATE FUNCTION app.opportunity_create_calc(p_event uuid, p_id uuid, p_meta jsonb, p_patch jsonb, p_quantities jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  o public.opportunities%ROWTYPE;
  v_id uuid;
  v_opp uuid;
BEGIN
  PERFORM app._calc_require('calc.use');
  o := app._opportunity_for_write(p_id);
  IF o.state = 'lost' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF app._j_uuid(p_meta, 'customerId') IS DISTINCT FROM o.customer_id OR coalesce(p_meta ->> 'origin', 'calculateur') <> 'calculateur' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  v_id := app.calc_create(p_event, p_meta, p_patch, p_quantities);
  UPDATE public.calc_estimates SET opportunity_id = o.id
   WHERE company_id = o.company_id AND id = v_id AND opportunity_id IS NULL;
  SELECT e.opportunity_id INTO v_opp FROM public.calc_estimates e WHERE e.company_id = o.company_id AND e.id = v_id;
  IF v_opp IS DISTINCT FROM o.id THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  RETURN v_id;
END $$;

-- crm.view + calc.use + the card's row rule (an unknown or invisible card answers nothing). The calculations of the
-- card, every version, newest first. The status is computed from the live quote. quoteNumber needs sales.view; the
-- price (the quote's HT) needs calc.price.
CREATE FUNCTION app.opportunity_calcs(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  o public.opportunities%ROWTYPE;
  v_money boolean;
  v_sales boolean;
BEGIN
  PERFORM app._calc_require('calc.use');
  PERFORM app.require_permission('crm.view');
  SELECT * INTO o FROM public.opportunities x WHERE x.company_id = c AND x.id = p_id;
  IF NOT FOUND OR NOT app.crm_visible(o.salesperson_user_id, o.created_by) THEN
    RETURN '[]'::jsonb;
  END IF;
  v_money := app._calc_can_price();
  v_sales := app.has_permission('sales.view');
  RETURN coalesce((
    SELECT jsonb_agg(app._calc_card(e, v_money) || jsonb_build_object('quoteNumber',
             CASE WHEN v_sales THEN (SELECT app._doc_display_number('quote', q.year, q.number)
                                       FROM public.calc_quote_links k JOIN public.quotes q ON q.company_id = k.company_id AND q.id = k.quote_id
                                      WHERE k.estimate_id = e.id AND k.detached_at IS NULL) END)
           ORDER BY e.created_at DESC, e.id)
      FROM public.calc_estimates e
     WHERE e.company_id = c AND e.opportunity_id = o.id), '[]'::jsonb);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The Accueil tiles
-- ---------------------------------------------------------------------------------------------

-- calc.use. Counts of the LATEST version of every job; calc.price adds the quote's HT amounts. All computed here, from
-- the calculations and their live quotes: nothing is stored twice. No « à chiffrer » figure (no such field exists).
--   open      draft or quoted (a calculation, or its quote still a draft)
--   waiting   quote sent, no answer yet
--   won/lost  quote accepted / refused DURING THE LAST 12 MONTHS (decided = won + lost; expired and cancelled are not an
--             answer). The day of the answer is the quote's own status change in the audit log (quotes carry no
--             decision date column); open and waiting are not windowed.
--   winRate   won / decided by count, and by amount (HT) with calc.price; null while nothing is decided in the window
CREATE FUNCTION app.calc_stats() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  v_money boolean;
  r record;
BEGIN
  PERFORM app._calc_require('calc.use');
  v_money := app._calc_can_price();
  SELECT count(*) AS total,
         count(*) FILTER (WHERE z.st IN ('draft', 'quoted')) AS open_n,
         count(*) FILTER (WHERE z.st = 'sent') AS waiting_n,
         count(*) FILTER (WHERE z.st = 'won' AND z.decided_at >= now() - interval '12 months') AS won_n,
         count(*) FILTER (WHERE z.st = 'lost' AND z.decided_at >= now() - interval '12 months') AS lost_n,
         coalesce(sum(z.ht) FILTER (WHERE z.st = 'sent'), 0) AS waiting_ht,
         coalesce(sum(z.ht) FILTER (WHERE z.st = 'won' AND z.decided_at >= now() - interval '12 months'), 0) AS won_ht,
         coalesce(sum(z.ht) FILTER (WHERE z.st = 'lost' AND z.decided_at >= now() - interval '12 months'), 0) AS lost_ht
    INTO r
    FROM (SELECT app._calc_status(e.state, q.status::text) AS st, q.ht_centimes AS ht,
                 coalesce((SELECT max(a.at) FROM public.audit_log a
                            WHERE a.company_id = e.company_id AND a.table_name = 'quotes' AND a.row_id = q.id::text AND a.action = 'update'
                              AND a.new_row ->> 'status' = q.status::text AND a.old_row ->> 'status' IS DISTINCT FROM q.status::text),
                          q.created_at) AS decided_at
            FROM public.calc_estimates e
            LEFT JOIN public.calc_quote_links k ON k.estimate_id = e.id AND k.detached_at IS NULL
            LEFT JOIN public.quotes q ON q.company_id = e.company_id AND q.id = k.quote_id
           WHERE e.company_id = c
             AND e.version = (SELECT max(e2.version) FROM public.calc_estimates e2 WHERE e2.company_id = e.company_id AND e2.root_id = e.root_id)) z;
  RETURN jsonb_build_object(
    'total', r.total, 'openCount', r.open_n, 'waitingCount', r.waiting_n, 'wonCount', r.won_n, 'lostCount', r.lost_n,
    'decidedCount', r.won_n + r.lost_n, 'windowMonths', 12,
    'winRateBp', CASE WHEN r.won_n + r.lost_n > 0 THEN round(10000.0 * r.won_n / (r.won_n + r.lost_n))::integer END,
    'waitingCentimes', CASE WHEN v_money THEN r.waiting_ht END,
    'wonCentimes', CASE WHEN v_money THEN r.won_ht END,
    'decidedCentimes', CASE WHEN v_money THEN r.won_ht + r.lost_ht END,
    'winRateAmountBp', CASE WHEN v_money AND r.won_ht + r.lost_ht > 0 THEN round(10000.0 * r.won_ht / (r.won_ht + r.lost_ht))::integer END);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Ownership and privileges
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.tg_calc_opportunity_inherit()', 'app.tg_calc_link_opportunity()', 'app.opportunity_calc_seed(uuid)',
    'app.opportunity_create_calc(uuid, uuid, jsonb, jsonb, jsonb)', 'app.opportunity_calcs(uuid)', 'app.calc_stats()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.opportunity_calc_seed(uuid)', 'app.opportunity_create_calc(uuid, uuid, jsonb, jsonb, jsonb)', 'app.opportunity_calcs(uuid)',
    'app.calc_stats()'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
