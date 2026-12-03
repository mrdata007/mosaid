-- 1210: W5-4a Tender bid price help — legal bands table (Décret 2-22-431 art. 43-44)
-- and per-company switch companies.bid_price_help (default false, Marchés plan only).
-- Spec: docs/superpowers/specs/2026-12-03-w5-architecture.md §1, §4.1, §4.2.
-- Zero ledger postings. Platform reference data table: RLS on, immutable, no app_user write.

-- ---------------------------------------------------------------------------------------------
-- 1. Platform legal bands table (global reference data, immutable like legal_parameters 0260)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_legal_bands (
  nature      text NOT NULL CHECK (nature IN ('travaux', 'fournitures', 'services')),
  low_pct     numeric(5,2) NOT NULL CHECK (low_pct < 0 AND low_pct > -100),
  high_pct    numeric(5,2) NOT NULL CHECK (high_pct > 0 AND high_pct <= 100),
  valid_from  date NOT NULL CHECK (isfinite(valid_from)),
  source_text text NOT NULL CHECK (source_text = btrim(source_text) AND length(source_text) BETWEEN 1 AND 500),
  PRIMARY KEY (nature, valid_from)
);

ALTER TABLE public.tender_legal_bands OWNER TO app_owner;
ALTER TABLE public.tender_legal_bands ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tender_legal_bands FROM PUBLIC, app_user;

CREATE TRIGGER tender_legal_bands_immutable
  BEFORE UPDATE OR DELETE ON public.tender_legal_bands
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER tender_legal_bands_no_truncate
  BEFORE TRUNCATE ON public.tender_legal_bands
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- Seed: Décret n° 2-22-431 du 15 chaabane 1444 (8 mars 2023) relatif aux marchés publics,
-- articles 43 et 44 (entrée en vigueur : 1er septembre 2023).
-- A future reform (e.g. ±15 %) inserts a new row with its valid_from without changing code.
INSERT INTO public.tender_legal_bands (nature, low_pct, high_pct, valid_from, source_text) VALUES
  ('travaux',     -20.00, 20.00, DATE '2023-09-01', 'Décret n° 2-22-431 du 8 mars 2023, art. 43-44 (travaux : -20 % / +20 %)'),
  ('fournitures', -25.00, 20.00, DATE '2023-09-01', 'Décret n° 2-22-431 du 8 mars 2023, art. 43-44 (fournitures : -25 % / +20 %)'),
  ('services',    -25.00, 20.00, DATE '2023-09-01', 'Décret n° 2-22-431 du 8 mars 2023, art. 43-44 (services : -25 % / +20 %)');

-- ---------------------------------------------------------------------------------------------
-- 2. Per-company switch (default false, Marchés plan gate, no PIN)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ADD COLUMN bid_price_help boolean NOT NULL DEFAULT false;
GRANT SELECT (bid_price_help) ON public.companies TO app_user;

COMMENT ON COLUMN public.companies.bid_price_help IS
  'Owner opt-in switch for tender bid price help (W5-4, 1210). Effective only on the Marchés plan with the construction pack on.';

-- Live effective check (spec §1.5: no stored copy of the effective value).
CREATE FUNCTION app.bid_price_help_enabled() RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_on boolean;
  BEGIN
    IF v_company IS NULL THEN
      RETURN false;
    END IF;
    IF app.company_plan_tier() IS DISTINCT FROM 'marches' OR NOT app.construction_pack_on() THEN
      RETURN false;
    END IF;
    SELECT c.bid_price_help INTO v_on FROM public.companies c WHERE c.id = v_company;
    RETURN coalesce(v_on, false);
  END
  $$;

-- Owner-only toggle (no PIN). Refuses turning ON outside the Marchés plan (plan_upgrade_required).
CREATE FUNCTION app.set_company_bid_price_help(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_on AND app.company_plan_tier() IS DISTINCT FROM 'marches' THEN
      RAISE EXCEPTION 'plan_upgrade_required';
    END IF;
    UPDATE public.companies
       SET bid_price_help = p_on
     WHERE id = v_company AND bid_price_help IS DISTINCT FROM p_on;
    RETURN p_on;
  END
  $$;

-- tenders.view: current switch state, live effective state, plan eligibility and owner flag.
CREATE FUNCTION app.bid_price_help_status()
  RETURNS TABLE ("on" boolean, enabled boolean, in_plan boolean, is_owner boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    v_company := app.current_company_id();
    RETURN QUERY
      SELECT c.bid_price_help,
             app.bid_price_help_enabled(),
             (app.company_plan_tier() = 'marches'),
             app.is_owner()
        FROM public.companies c
       WHERE c.id = v_company;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_member';
    END IF;
  END
  $$;

ALTER FUNCTION app.bid_price_help_enabled() OWNER TO app_owner;
ALTER FUNCTION app.set_company_bid_price_help(boolean) OWNER TO app_owner;
ALTER FUNCTION app.bid_price_help_status() OWNER TO app_owner;

REVOKE ALL ON FUNCTION app.bid_price_help_enabled() FROM PUBLIC;
REVOKE ALL ON FUNCTION app.set_company_bid_price_help(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.bid_price_help_status() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.bid_price_help_enabled() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_company_bid_price_help(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.bid_price_help_status() TO app_user;
