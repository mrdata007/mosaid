-- 0180: Marchés recommendations, slice R1 (plan docs/superpowers/plans/2026-11-19-marches-recommendations.md
-- §3.2 – §3.4). REVIEW STOP: the shared notices table joined with company data at scale.
--
-- Company-level advice on the shared public notices (tender_notices, no company column): a live score
-- out of 100 per notice, computed in SQL on each read. Nothing is stored per notice: the company stores
-- only what it decides (its search profile and words, its marks on notices).
--
-- Revision 2026-11-19 (Ali, "like LinkedIn jobs", plan §3.5b): marks are suivi | masque; a 9th criterion
-- retours (the company's feedback: notices similar to ones it followed or made a tender from count for,
-- similar to hidden ones count against); scopes pour_vous | semaine | suivis | masques | ecartes with
-- sorts and filters; matchCount / criteriaCount / isNew; similar notices; profile completeness. The
-- per-person visit cursor and the saved searches live in 0182, which restates app._reco_previous_visit,
-- app._reco_alert_filter and app._reco_alerts_new (stubs here).
--
-- 1. tender_reco_profiles (one row per company): natures, usual size (TTC, Q4), caution ceiling, minimum
--    days to prepare, deadlines per week it can carry, importance per criterion (weights 0 | 1 | 2), rev.
--    tender_reco_terms: named word lists, kind domaine (trade family) | exclusion | zone (region_code =
--    the reco-geo.ts region the words came from). tender_notice_marks: the company's mark on a notice
--    (suivi | masque with an optional reason). Company wall, RLS (tenders.view), SELECT only for app_user,
--    audited. Writes only through the functions below (tenders.manage first).
-- 2. The score (app._reco_score, the only place the arithmetic lives): step A sets aside (avis_illisible,
--    delai_trop_court, nature_hors_profil, mot_exclu, hors_taille); step B eight criteria with a value
--    0 … 1 or inconnu; points = value × max; the weight of a criterion = its max × the company's
--    importance; score = round(100 × Σ weight × value / Σ known weight); confidence = known ÷ total
--    weight (élevée ≥ 70 %, moyenne ≥ 40 %); under 30 % -> profil_incomplet. Every number is in
--    app._reco_defaults() (product choices, not law). Reason state: inconnu when the value is unknown,
--    pour at 1, contre at 0, a_verifier in between. Company-level inputs (profile, words, certificates,
--    cautions, the best readable paper per doc type, own open deadlines, history counts) are read ONCE
--    per call, every company table filtered on app.current_company_id() explicitly (definer functions
--    bypass RLS). History here = the company's tenders at gagne / perdu (app._reco_results; 0181
--    restates that function to add the old results typed in).
-- 3. Reads (tenders.view): app.reco_profile, app.tender_recommendations (scopes pour_vous | semaine =
--    first seen in the last 7 Casablanca days, today included (Q2) | suivis | masques | ecartes),
--    app.tender_recommendation, app.tender_recommendation_similar, app.marches_paper_alerts,
--    app.marches_capacity, app.marches_reco_digest.
--    Writes (tenders.manage): app.reco_profile_save (whole profile + whole word list; same content ->
--    no write, the current rev; other content with an old rev -> stale), app.reco_notice_mark /
--    app.reco_notice_unmark (upsert / delete on the primary key: replay-safe).
-- 4. No *_once function: no write here can double a row on a retry.
--
-- Error codes: forbidden_role, not_member, not_found, invalid_event, stale.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_reco_profiles (
  company_id               uuid PRIMARY KEY REFERENCES public.companies (id),
  natures                  text[] NOT NULL
                           CHECK (cardinality(natures) BETWEEN 1 AND 3 AND natures <@ ARRAY['travaux', 'fournitures', 'services']::text[]),
  estimate_min_centimes    bigint CHECK (estimate_min_centimes BETWEEN 0 AND 100000000000000),
  estimate_max_centimes    bigint CHECK (estimate_max_centimes BETWEEN 0 AND 100000000000000),
  caution_ceiling_centimes bigint CHECK (caution_ceiling_centimes BETWEEN 0 AND 100000000000000),
  min_days                 integer NOT NULL DEFAULT 5 CHECK (min_days BETWEEN 0 AND 60),
  max_same_week            integer NOT NULL DEFAULT 2 CHECK (max_same_week BETWEEN 1 AND 20),
  weights                  jsonb NOT NULL CHECK (jsonb_typeof(weights) = 'object'),
  rev                      integer NOT NULL DEFAULT 1 CHECK (rev >= 1),
  updated_by               uuid NOT NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CHECK (estimate_min_centimes IS NULL OR estimate_max_centimes IS NULL OR estimate_min_centimes <= estimate_max_centimes),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.tender_reco_terms (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.tender_reco_profiles (company_id),
  kind        text NOT NULL CHECK (kind IN ('domaine', 'exclusion', 'zone')),
  label       text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 80),
  words       text[] NOT NULL CHECK (cardinality(words) BETWEEN 1 AND 40),
  region_code text CHECK (region_code IS NULL OR (kind = 'zone' AND length(region_code) BETWEEN 1 AND 60)),
  position    integer NOT NULL CHECK (position BETWEEN 0 AND 1000),
  UNIQUE (company_id, id)
);
CREATE UNIQUE INDEX tender_reco_terms_label_uq ON public.tender_reco_terms (company_id, kind, lower(label));

CREATE TABLE public.tender_notice_marks (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  notice_id  uuid NOT NULL REFERENCES public.tender_notices (id),
  mark       text NOT NULL CHECK (mark IN ('suivi', 'masque')),
  reason     text CHECK (reason IN ('hors_metier', 'trop_loin', 'trop_grand', 'trop_petit', 'delai_court', 'autre')),
  note       text CHECK (note IS NULL OR (note = btrim(note) AND length(note) BETWEEN 1 AND 300)),
  marked_by  uuid NOT NULL,
  marked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, notice_id),
  CHECK (mark = 'masque' OR reason IS NULL),
  FOREIGN KEY (company_id, marked_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX tender_notice_marks_notice_idx ON public.tender_notice_marks (notice_id);
CREATE INDEX tender_notice_marks_recent_idx ON public.tender_notice_marks (company_id, marked_at DESC);

ALTER TABLE public.tender_reco_profiles OWNER TO app_owner;
ALTER TABLE public.tender_reco_terms OWNER TO app_owner;
ALTER TABLE public.tender_notice_marks OWNER TO app_owner;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_reco_profiles
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_reco_terms
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_notice_marks
  FOR EACH ROW EXECUTE FUNCTION app.audit_row('company_id', 'notice_id');

ALTER TABLE public.tender_reco_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_reco_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_notice_marks ENABLE ROW LEVEL SECURITY;

CREATE POLICY tender_reco_profiles_select ON public.tender_reco_profiles FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_reco_terms_select ON public.tender_reco_terms FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
CREATE POLICY tender_notice_marks_select ON public.tender_notice_marks FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));

REVOKE ALL ON public.tender_reco_profiles, public.tender_reco_terms, public.tender_notice_marks FROM PUBLIC;
GRANT SELECT ON public.tender_reco_profiles, public.tender_reco_terms, public.tender_notice_marks TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Helpers (internal)
-- ---------------------------------------------------------------------------------------------

-- Every number of the score (plan §3.2). Product choices: a later tuning is one small migration.
-- CAREFUL: stopWords and sigMinLength feed app._reco_sig, which is IMMUTABLE and stored in the generated
-- column tender_notices.reco_object_sig: changing them needs that column rewritten in the same migration
-- (e.g. UPDATE public.tender_notices SET object = object, or drop / re-add the column).
-- Amounts in centimes, TTC (Q4). bands = the upper bounds of b0 … b3 (b4 above): 500 000 DH, 2 M, 5 M, 20 M.
CREATE FUNCTION app._reco_defaults() RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT '{
      "points": {"mots": 20, "qualification": 15, "zone": 20, "taille": 15, "charge": 10, "caution": 5, "papiers": 5, "historique": 10,
                 "retours": 10},
      "weights": {"mots": 1, "qualification": 1, "zone": 1, "taille": 1, "charge": 1, "caution": 1, "papiers": 1, "historique": 1,
                  "retours": 1},
      "sizeFactorNum": 3, "sizeFactorDen": 2,
      "chargeDays": 3,
      "historyMin": 5,
      "rankMinPct": 30,
      "confidence": {"elevee": 70, "moyenne": 40},
      "tiers": {"tres_bon": 75, "a_etudier": 50},
      "bands": [50000000, 200000000, 500000000, 2000000000],
      "minDays": 5, "maxSameWeek": 2,
      "weekDays": 7,
      "digestPicks": 5,
      "feedbackDays": 365, "feedbackMax": 500, "similarMinShared": 2, "similarMax": 5, "sigMinLength": 4,
      "visitGapMinutes": 30, "alertsMax": 20,
      "completeness": {"natures": 20, "taille": 20, "domaines": 20, "zones": 15, "qualifications": 10, "caution": 10, "exclusions": 5},
      "stopWords": ["avec", "dans", "pour", "sans", "sous", "vers", "chez", "entre", "leur", "leurs", "plus", "tous", "toute", "toutes",
                    "tout", "cette", "celle", "ceux", "autre", "autres", "dont", "aupres", "selon", "suite", "ainsi", "lieu", "lieux",
                    "travaux", "fourniture", "fournitures", "prestation", "prestations", "service", "services", "realisation",
                    "execution", "marche", "marches", "commune", "communes", "province", "prefecture", "region", "regionale",
                    "divers", "diverses", "relatif", "relative", "relatifs", "relatives", "concernant", "objet", "appel", "offres",
                    "projet", "annee", "niveau", "centre", "ville", "dossier", "consultation", "lots"]
    }'::jsonb
  $$;

-- Text as words: lower case, the usual French accents folded (the list of app._notice_key, upper case
-- too: lower() may leave them on a C collation), œ -> oe, every run of other characters -> one space.
-- No SET search_path on purpose (here and in the next three): pure pg_catalog expressions, so the
-- planner inlines them into the scoring query (a SET blocks inlining and costs a settings save per call:
-- 12 s instead of milliseconds on 5 000 notices).
CREATE FUNCTION app._reco_words(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT nullif(pg_catalog.btrim(pg_catalog.regexp_replace(
             pg_catalog.translate(pg_catalog.lower(pg_catalog.replace(pg_catalog.replace(p, 'œ', 'oe'), 'Œ', 'oe')),
                       'àâäáãçéèêëíìîïñóòôöõúùûüýÿÀÂÄÁÃÇÉÈÊËÍÌÎÏÑÓÒÔÖÕÚÙÛÜÝŸ',
                       'aaaaaceeeeiiiinooooouuuuyyaaaaaceeeeiiiinooooouuuuyy'),
             '[^a-z0-9]+', ' ', 'g')), '')
  $$;

-- The stem of a word or phrase already through app._reco_words: a final s or x dropped (over 3 letters).
CREATE FUNCTION app._reco_stem(p_term text) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE WHEN pg_catalog.length(p_term) > 3 AND pg_catalog.right(p_term, 1) IN ('s', 'x') THEN pg_catalog.left(p_term, -1) ELSE p_term END
  $$;

-- One regular expression for a list of words or phrases (already through app._reco_words; they hold
-- only a-z, 0-9 and single spaces, so nothing needs escaping): a whole word, a final s or x tolerated.
-- Match it against ' ' || words || ' '. NULL for an empty list.
CREATE FUNCTION app._reco_pattern(p_terms text[]) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT ' (' || pg_catalog.string_agg(DISTINCT app._reco_stem(t), '|') || ')[sx]? '
      FROM pg_catalog.unnest(p_terms) t WHERE t IS NOT NULL AND t <> ''
  $$;

-- Does the word or phrase p_term occur in p_words as a whole word, a final s or x tolerated ("route"
-- hits "routes", never "déroute"; "eau" never "bureau")? Both arguments already through
-- app._reco_words. Same rule as app._reco_pattern for one term.
CREATE FUNCTION app._reco_hit(p_words text, p_term text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT coalesce(p_term <> '' AND (' ' || p_words || ' ') ~ (' (' || app._reco_stem(p_term) || ')[sx]? '), false)
  $$;

-- The amount band of an estimate (TTC): b0 … b4; NULL without an estimate.
CREATE FUNCTION app._reco_band(p bigint) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT CASE WHEN p IS NULL THEN NULL
                WHEN p < (app._reco_defaults() -> 'bands' ->> 0)::bigint THEN 'b0'
                WHEN p < (app._reco_defaults() -> 'bands' ->> 1)::bigint THEN 'b1'
                WHEN p < (app._reco_defaults() -> 'bands' ->> 2)::bigint THEN 'b2'
                WHEN p < (app._reco_defaults() -> 'bands' ->> 3)::bigint THEN 'b3'
                ELSE 'b4' END
  $$;

-- The notices' words, normalised once when the notice is written (not on every read): the scoring
-- pass over thousands of open notices then only matches. Stored generated columns of the shared table
-- (nothing a company wrote; the importer's insert computes them, as the 0135 key columns). Not granted to
-- app_user: read by the definer functions only.
-- The significant words of a text already through app._reco_words (sorted, distinct): sigMinLength
-- letters or more, the stop words of app._reco_defaults left out. "Similar" notices share them.
CREATE FUNCTION app._reco_sig(p_words text) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT w ORDER BY w), '{}')
      FROM unnest(string_to_array(p_words, ' ')) w
     WHERE length(w) >= (app._reco_defaults() ->> 'sigMinLength')::int
       AND NOT (w = ANY (ARRAY(SELECT jsonb_array_elements_text(app._reco_defaults() -> 'stopWords'))))
  $$;

-- Place words to compare two places ("trop loin"): 3 letters or more, stop words left out.
CREATE FUNCTION app._reco_place_tokens(p_words text) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT w ORDER BY w), '{}')
      FROM unnest(string_to_array(p_words, ' ')) w
     WHERE length(w) >= 3 AND NOT (w = ANY (ARRAY(SELECT jsonb_array_elements_text(app._reco_defaults() -> 'stopWords'))))
  $$;

ALTER TABLE public.tender_notices
  ADD COLUMN reco_object_words        text GENERATED ALWAYS AS (app._reco_words(object)) STORED,
  ADD COLUMN reco_place_words         text GENERATED ALWAYS AS (app._reco_words(place)) STORED,
  ADD COLUMN reco_qualification_words text GENERATED ALWAYS AS (app._reco_words(qualification_text)) STORED,
  ADD COLUMN reco_object_sig          text[] GENERATED ALWAYS AS (app._reco_sig(app._reco_words(object))) STORED;
CREATE INDEX tender_notices_reco_sig_idx ON public.tender_notices USING gin (reco_object_sig);

-- Restated by 0182 (the per-person visit cursor): the instant after which a notice is "Nouveau" for
-- the caller. Here: the last weekDays Casablanca days, today included (the first-visit rule; the same
-- days as the semaine scope).
CREATE FUNCTION app._reco_previous_visit() RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT ((now() AT TIME ZONE 'Africa/Casablanca')::date - ((app._reco_defaults() ->> 'weekDays')::int - 1))::timestamp
                AT TIME ZONE 'Africa/Casablanca' - interval '1 microsecond' $$;

-- Restated by 0182 (saved searches): the notices matching one of the caller's alerts (not_found when
-- the alert is not the caller's). Here: no alert exists.
CREATE FUNCTION app._reco_alert_filter(p_alert uuid) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'not_found';
  END
  $$;

-- Restated by 0182: the caller's new matches over all their alerts. Here: 0.
CREATE FUNCTION app._reco_alerts_new() RETURNS integer
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT 0 $$;

-- One criterion's reason: state from the value (inconnu when unknown), points = value × max (one decimal).
-- (No SET search_path: pure pg_catalog, inlined.)
CREATE FUNCTION app._reco_reason(p_code text, p_criterion text, p_value numeric, p_max integer, p_weight integer,
                                 p_unknown text, p_data jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT jsonb_build_object(
             'code', p_code, 'criterion', p_criterion,
             'state', CASE WHEN p_unknown IS NOT NULL OR p_value IS NULL THEN 'inconnu' WHEN p_value >= 1 THEN 'pour'
                           WHEN p_value <= 0 THEN 'contre' ELSE 'a_verifier' END,
             'points', CASE WHEN p_unknown IS NULL AND p_value IS NOT NULL THEN round(p_value * p_max, 1) END,
             'max', p_max, 'weight', p_weight,
             'unknownBecause', CASE WHEN p_unknown IS NOT NULL OR p_value IS NULL THEN coalesce(p_unknown, 'avis') END,
             'data', p_data)
  $$;

-- One set-aside reason.
CREATE FUNCTION app._reco_aside(p_code text, p_data jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  AS $$
    SELECT jsonb_build_object('code', p_code, 'criterion', NULL, 'state', 'contre', 'points', NULL, 'max', NULL, 'weight', NULL,
                              'unknownBecause', NULL, 'data', p_data)
  $$;

-- The company's decided results (callers check tenders.view). 0180: its tenders at gagne / perdu, our
-- amount = the bid TTC (app.tender_bid_amounts). 0181 restates this function (same columns) to add the
-- old results typed in; app._reco_score reads only this.
CREATE FUNCTION app._reco_results()
  RETURNS TABLE (source text, id uuid, decided_on date, nature text, procedure text, buyer_type text, place text, object text,
                 estimate bigint, our_amount bigint, winning_amount bigint, result text, our_rank integer)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
  BEGIN
    SELECT array_agg(t.id) INTO v_ids FROM public.tenders t WHERE t.company_id = c AND t.stage IN ('gagne', 'perdu');
    IF v_ids IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT 'tender'::text, t.id, app._casablanca_day(t.result_at), t.nature, t.procedure, cu.buyer_type, t.place, t.object,
             t.estimate_centimes, a.ttc_centimes, t.winning_amount_centimes, t.stage, t.our_rank
        FROM public.tenders t
        LEFT JOIN public.customers cu ON cu.company_id = t.company_id AND cu.id = t.buyer_customer_id
        LEFT JOIN app.tender_bid_amounts(v_ids) a ON a.tender_id = t.id
       WHERE t.company_id = c AND t.id = ANY (v_ids);
  END
  $$;

-- The cautions block: blocked (active + à libérer + mainlevée demandée), to set up (à constituer), the
-- profile's ceiling and the headroom (ceiling − blocked − to set up; NULL without a ceiling).
CREATE FUNCTION app._reco_cautions() RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('blockedCentimes', g.blocked, 'toSetUpCentimes', g.to_set_up, 'ceilingCentimes', p.ceiling,
                              'headroomCentimes', p.ceiling - g.blocked - g.to_set_up)
      FROM (SELECT coalesce(sum(x.amount_centimes) FILTER (WHERE x.status IN ('active', 'a_liberer', 'mainlevee_demandee')), 0)::bigint AS blocked,
                   coalesce(sum(x.amount_centimes) FILTER (WHERE x.status = 'a_constituer'), 0)::bigint AS to_set_up
              FROM public.guarantees x WHERE x.company_id = (SELECT app.current_company_id())) g
      LEFT JOIN LATERAL (SELECT (SELECT r.caution_ceiling_centimes FROM public.tender_reco_profiles r
                                  WHERE r.company_id = (SELECT app.current_company_id())) AS ceiling) p ON true
  $$;

-- Is the profile enough to rank (the set-up card's last step)? Profile set, and the criteria the
-- COMPANY side knows (words, certificates, zones, size, workload, ceiling, papers template, ≥ 5 results)
-- weigh at least rankMinPct of the total weight.
CREATE FUNCTION app._reco_profile_complete() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d jsonb := app._reco_defaults();
    pr public.tender_reco_profiles%ROWTYPE;
    w jsonb;
    v_known integer := 0;
    v_total integer := 0;
    k text;
    v_ok boolean;
  BEGIN
    SELECT * INTO pr FROM public.tender_reco_profiles p WHERE p.company_id = c;
    IF NOT FOUND OR cardinality(pr.natures) = 0 THEN
      RETURN false;
    END IF;
    w := pr.weights;
    FOREACH k IN ARRAY ARRAY['mots', 'qualification', 'zone', 'taille', 'charge', 'caution', 'papiers', 'historique', 'retours'] LOOP
      v_ok := CASE k
        WHEN 'mots' THEN EXISTS (SELECT 1 FROM public.tender_reco_terms t WHERE t.company_id = c AND t.kind = 'domaine')
        WHEN 'qualification' THEN EXISTS (SELECT 1 FROM public.company_qualifications q WHERE q.company_id = c)
        WHEN 'zone' THEN EXISTS (SELECT 1 FROM public.tender_reco_terms t WHERE t.company_id = c AND t.kind = 'zone')
        WHEN 'taille' THEN pr.estimate_min_centimes IS NOT NULL OR pr.estimate_max_centimes IS NOT NULL
        WHEN 'charge' THEN true
        WHEN 'caution' THEN pr.caution_ceiling_centimes IS NOT NULL
        WHEN 'papiers' THEN EXISTS (SELECT 1 FROM public.tender_requirement_templates x
                                     WHERE x.company_id = c AND x.active AND x.asked_from = 'tous' AND x.doc_type IS NOT NULL
                                       AND x.nature = ANY (pr.natures))
        WHEN 'historique' THEN (SELECT count(*) FROM app._reco_results()) >= (d ->> 'historyMin')::int
        WHEN 'retours' THEN EXISTS (SELECT 1 FROM public.tender_notice_marks m WHERE m.company_id = c)
                            OR EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.notice_id IS NOT NULL)
      END;
      v_total := v_total + (w ->> k)::int * (d -> 'points' ->> k)::int;
      IF v_ok THEN
        v_known := v_known + (w ->> k)::int * (d -> 'points' ->> k)::int;
      END IF;
    END LOOP;
    RETURN v_total > 0 AND v_known * 100 >= (d ->> 'rankMinPct')::int * v_total;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The score (internal; callers check tenders.view)
-- ---------------------------------------------------------------------------------------------

-- Scores the given notices for the session's company. p_reasons false: status / score only (the
-- ranking pass over every candidate: one regular expression per word list, no reason built); true:
-- also the reasons and the set-aside reasons (a page). Without a profile: the profile criteria are
-- inconnu, the profile set-asides are not applied, and the status is profil_incomplet (suivi /
-- ecarte_auto first).
CREATE FUNCTION app._reco_score(p_notices uuid[], p_reasons boolean DEFAULT true)
  RETURNS TABLE (notice_id uuid, status text, score integer, tier text, confidence text, known_weight integer, known_pct integer,
                 match_count integer, criteria_count integer, set_aside jsonb, reasons jsonb)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  -- A custom plan for every call: the arrays range from one notice (the panel) to thousands (a scope);
  -- a generic plan cached from the small calls is slow on the big ones.
  SET plan_cache_mode = force_custom_plan
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    d jsonb := app._reco_defaults();
    v_now timestamptz := now();
    m_ret int; w_ret int;
    v_fb_id uuid[]; v_fb_kind text[]; v_fb_reason text[]; v_fb_nature text[]; v_fb_est bigint[]; v_fb_obj text[];
    v_fb_place_json jsonb;
    v_fbw_id uuid[]; v_fbw_word text[];
    v_fb_loin boolean := false; v_fb_size boolean := false;
    v_min_shared int;
    v_today date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
    pr public.tender_reco_profiles%ROWTYPE;
    v_has boolean;
    w jsonb;
    m_mots int; m_qual int; m_zone int; m_taille int; m_charge int; m_caution int; m_papiers int; m_hist int;
    w_mots int; w_qual int; w_zone int; w_taille int; w_charge int; w_caution int; w_papiers int; w_hist int;
    v_total int;
    v_natures text[];
    v_min bigint; v_max bigint; v_ceiling bigint;
    v_min_days int; v_max_week int; v_charge_days int; v_hist_min int; v_rank_pct int; v_conf_hi int; v_conf_mid int;
    v_tier_hi int; v_tier_mid int; v_fnum int; v_fden int;
    v_b0 bigint; v_b1 bigint; v_b2 bigint; v_b3 bigint;
    v_dom_label text[]; v_dom_norm text[]; v_dom_raw text[]; v_dom_re text;
    v_exc_norm text[]; v_exc_raw text[]; v_exc_re text;
    v_zon_label text[]; v_zon_norm text[]; v_zon_raw text[]; v_zon_re text;
    v_q_id uuid[]; v_q_sec text[]; v_q_cod text[]; v_q_sec_raw text[]; v_q_cod_raw text[]; v_q_class text[]; v_q_exp date[];
    v_blocked bigint; v_to_set_up bigint; v_headroom bigint;
    v_tpl_nature text[]; v_tpl_doc text[]; v_tpl_best date[];
    v_open_day date[]; v_open_notice uuid[];
    v_followed uuid[];
    v_hist jsonb;
  BEGIN
    IF c IS NULL OR p_notices IS NULL OR cardinality(p_notices) = 0 THEN
      RETURN;
    END IF;

    -- Profile and settings (defaults when none).
    SELECT * INTO pr FROM public.tender_reco_profiles p WHERE p.company_id = c;
    v_has := FOUND;
    w := CASE WHEN v_has THEN pr.weights ELSE d -> 'weights' END;
    m_mots := (d -> 'points' ->> 'mots')::int;          w_mots := (w ->> 'mots')::int;
    m_qual := (d -> 'points' ->> 'qualification')::int; w_qual := (w ->> 'qualification')::int;
    m_zone := (d -> 'points' ->> 'zone')::int;          w_zone := (w ->> 'zone')::int;
    m_taille := (d -> 'points' ->> 'taille')::int;      w_taille := (w ->> 'taille')::int;
    m_charge := (d -> 'points' ->> 'charge')::int;      w_charge := (w ->> 'charge')::int;
    m_caution := (d -> 'points' ->> 'caution')::int;    w_caution := (w ->> 'caution')::int;
    m_papiers := (d -> 'points' ->> 'papiers')::int;    w_papiers := (w ->> 'papiers')::int;
    m_hist := (d -> 'points' ->> 'historique')::int;    w_hist := (w ->> 'historique')::int;
    m_ret := (d -> 'points' ->> 'retours')::int;        w_ret := (w ->> 'retours')::int;
    v_total := w_mots * m_mots + w_qual * m_qual + w_zone * m_zone + w_taille * m_taille + w_charge * m_charge
               + w_caution * m_caution + w_papiers * m_papiers + w_hist * m_hist + w_ret * m_ret;
    v_min_shared := (d ->> 'similarMinShared')::int;
    v_natures := pr.natures;
    v_min := pr.estimate_min_centimes;
    v_max := pr.estimate_max_centimes;
    v_ceiling := pr.caution_ceiling_centimes;
    v_min_days := coalesce(pr.min_days, (d ->> 'minDays')::int);
    v_max_week := coalesce(pr.max_same_week, (d ->> 'maxSameWeek')::int);
    v_charge_days := (d ->> 'chargeDays')::int;
    v_hist_min := (d ->> 'historyMin')::int;
    v_rank_pct := (d ->> 'rankMinPct')::int;
    v_conf_hi := (d -> 'confidence' ->> 'elevee')::int;
    v_conf_mid := (d -> 'confidence' ->> 'moyenne')::int;
    v_tier_hi := (d -> 'tiers' ->> 'tres_bon')::int;
    v_tier_mid := (d -> 'tiers' ->> 'a_etudier')::int;
    v_fnum := (d ->> 'sizeFactorNum')::int;
    v_fden := (d ->> 'sizeFactorDen')::int;
    v_b0 := (d -> 'bands' ->> 0)::bigint; v_b1 := (d -> 'bands' ->> 1)::bigint;
    v_b2 := (d -> 'bands' ->> 2)::bigint; v_b3 := (d -> 'bands' ->> 3)::bigint;

    -- Words (normalised once; one pattern per list).
    SELECT array_agg(t.label ORDER BY t.position, x.i), array_agg(app._reco_words(x.word) ORDER BY t.position, x.i),
           array_agg(x.word ORDER BY t.position, x.i)
      INTO v_dom_label, v_dom_norm, v_dom_raw
      FROM public.tender_reco_terms t CROSS JOIN LATERAL unnest(t.words) WITH ORDINALITY x (word, i)
     WHERE t.company_id = c AND t.kind = 'domaine';
    SELECT array_agg(app._reco_words(x.word) ORDER BY t.position, x.i), array_agg(x.word ORDER BY t.position, x.i)
      INTO v_exc_norm, v_exc_raw
      FROM public.tender_reco_terms t CROSS JOIN LATERAL unnest(t.words) WITH ORDINALITY x (word, i)
     WHERE t.company_id = c AND t.kind = 'exclusion';
    SELECT array_agg(t.label ORDER BY t.position, x.i), array_agg(app._reco_words(x.word) ORDER BY t.position, x.i),
           array_agg(x.word ORDER BY t.position, x.i)
      INTO v_zon_label, v_zon_norm, v_zon_raw
      FROM public.tender_reco_terms t CROSS JOIN LATERAL unnest(t.words) WITH ORDINALITY x (word, i)
     WHERE t.company_id = c AND t.kind = 'zone';
    v_dom_re := app._reco_pattern(v_dom_norm);
    v_exc_re := app._reco_pattern(v_exc_norm);
    v_zon_re := app._reco_pattern(v_zon_norm);

    -- Certificates.
    SELECT array_agg(q.id ORDER BY q.created_at, q.id), array_agg(app._reco_words(q.sector_code) ORDER BY q.created_at, q.id),
           array_agg(app._reco_words(q.qualification_code) ORDER BY q.created_at, q.id),
           array_agg(q.sector_code ORDER BY q.created_at, q.id), array_agg(q.qualification_code ORDER BY q.created_at, q.id),
           array_agg(q.class ORDER BY q.created_at, q.id), array_agg(q.expires_on ORDER BY q.created_at, q.id)
      INTO v_q_id, v_q_sec, v_q_cod, v_q_sec_raw, v_q_cod_raw, v_q_class, v_q_exp
      FROM public.company_qualifications q WHERE q.company_id = c;

    -- Cautions.
    SELECT coalesce(sum(g.amount_centimes) FILTER (WHERE g.status IN ('active', 'a_liberer', 'mainlevee_demandee')), 0)::bigint,
           coalesce(sum(g.amount_centimes) FILTER (WHERE g.status = 'a_constituer'), 0)::bigint
      INTO v_blocked, v_to_set_up
      FROM public.guarantees g WHERE g.company_id = c;
    v_headroom := v_ceiling - v_blocked - v_to_set_up;

    -- Papers: the template per nature with the best readable paper of its doc type (NULL = none on
    -- file, 'infinity' = a paper without expiry), under the caller's Drive rights.
    SELECT array_agg(x.nature ORDER BY x.nature, x.position, x.id), array_agg(x.doc_type ORDER BY x.nature, x.position, x.id),
           array_agg(b.best ORDER BY x.nature, x.position, x.id)
      INTO v_tpl_nature, v_tpl_doc, v_tpl_best
      FROM public.tender_requirement_templates x
      LEFT JOIN (SELECT y.doc_type AS dt, max(coalesce(y.expires_on, 'infinity'::date)) AS best
                   FROM (SELECT z.id, z.doc_type, z.expires_on FROM public.drive_documents z
                          WHERE z.company_id = c AND z.doc_type IS NOT NULL AND z.trashed_at IS NULL
                            AND z.doc_type IN (SELECT t2.doc_type FROM public.tender_requirement_templates t2
                                                WHERE t2.company_id = c AND t2.active AND t2.asked_from = 'tous')) y
                  WHERE app.drive_can_read(y.id)
                  GROUP BY y.doc_type) b ON b.dt = x.doc_type
     WHERE x.company_id = c AND x.active AND x.asked_from = 'tous' AND x.doc_type IS NOT NULL;

    -- Own open tenders' deadline days (for the workload), and the notices the company follows.
    SELECT array_agg((t.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date), array_agg(t.notice_id)
      INTO v_open_day, v_open_notice
      FROM public.tenders t
     WHERE t.company_id = c AND t.stage IN ('repere', 'etude', 'preparation') AND t.go_decision IS DISTINCT FROM 'no_go'
       AND t.submission_deadline IS NOT NULL;
    SELECT coalesce(array_agg(t.notice_id), '{}') INTO v_followed
      FROM public.tenders t WHERE t.company_id = c AND t.notice_id IS NOT NULL;

    -- History counts per segment: 'nature|band', 'nature', '*' -> [won, decided].
    WITH r AS MATERIALIZED (SELECT x.nature, x.estimate, x.result FROM app._reco_results() x)
    SELECT jsonb_object_agg(s.k, jsonb_build_array(s.won, s.dec)) INTO v_hist
      FROM (SELECT r.nature || '|' || app._reco_band(r.estimate) AS k, count(*) FILTER (WHERE r.result = 'gagne') AS won, count(*) AS dec
              FROM r WHERE r.estimate IS NOT NULL GROUP BY 1
            UNION ALL
            SELECT r.nature, count(*) FILTER (WHERE r.result = 'gagne'), count(*) FROM r GROUP BY r.nature
            UNION ALL
            SELECT '*', count(*) FILTER (WHERE r.result = 'gagne'), count(*) FROM r) s;
    v_hist := coalesce(v_hist, '{}'::jsonb);

    -- Feedback (retours): the company's notices liked (marked suivi, or a tender made from it) and hidden
    -- (marked masque), last feedbackDays days, newest feedbackMax; one row per notice (liked wins).
    SELECT array_agg(f.nid ORDER BY f.at DESC), array_agg(f.kind ORDER BY f.at DESC), array_agg(f.reason ORDER BY f.at DESC),
           array_agg(x.nature ORDER BY f.at DESC), array_agg(x.estimate_centimes ORDER BY f.at DESC),
           jsonb_object_agg(f.nid::text, to_jsonb(app._reco_place_tokens(x.reco_place_words))),
           array_agg(left(x.object, 120) ORDER BY f.at DESC)
      INTO v_fb_id, v_fb_kind, v_fb_reason, v_fb_nature, v_fb_est, v_fb_place_json, v_fb_obj
      FROM (SELECT y.* FROM (SELECT DISTINCT ON (z.nid) z.nid, z.kind, z.reason, z.at
                               FROM (SELECT m.notice_id AS nid, CASE m.mark WHEN 'suivi' THEN 'like' ELSE 'hide' END AS kind,
                                            m.reason, m.marked_at AS at
                                       FROM public.tender_notice_marks m
                                      WHERE m.company_id = c AND m.marked_at > v_now - make_interval(days => (d ->> 'feedbackDays')::int)
                                     UNION ALL
                                     SELECT t.notice_id, 'like', NULL, t.created_at
                                       FROM public.tenders t
                                      WHERE t.company_id = c AND t.notice_id IS NOT NULL
                                        AND t.created_at > v_now - make_interval(days => (d ->> 'feedbackDays')::int)) z
                              ORDER BY z.nid, (z.kind = 'like') DESC, z.at DESC) y
             ORDER BY y.at DESC LIMIT (d ->> 'feedbackMax')::int) f
      JOIN public.tender_notices x ON x.id = f.nid;
    IF v_fb_id IS NOT NULL THEN
      -- The words index: the significant words of the liked notices and of the ones hidden for the trade
      -- (no reason, hors_metier, autre).
      SELECT array_agg(u.fid), array_agg(u.w) INTO v_fbw_id, v_fbw_word
        FROM (SELECT f.fid, unnest(x.reco_object_sig) AS w
                FROM unnest(v_fb_id, v_fb_kind, v_fb_reason) f (fid, kind, reason)
                JOIN public.tender_notices x ON x.id = f.fid
               WHERE f.kind = 'like' OR coalesce(f.reason, 'autre') IN ('hors_metier', 'autre')) u;
      v_fb_loin := coalesce('trop_loin' = ANY (v_fb_reason), false);
      v_fb_size := coalesce(v_fb_reason && ARRAY['trop_grand', 'trop_petit'], false);
    END IF;

    RETURN QUERY
      -- The heavy steps MATERIALIZED: inlined, each later use of a column would re-expand its whole
      -- expression (2 ms a notice instead of microseconds).
      -- n: narrow on purpose (flags and numbers; the texts are read again for the page's reasons only):
      -- every MATERIALIZED step copies its rows.
      WITH n AS MATERIALIZED (
        SELECT x.id, x.nature, x.estimate_centimes AS est, x.caution_centimes AS cau,
               x.submission_deadline AS dl, x.parse_status AS ps,
               x.reco_object_words IS NOT NULL AS has_obj, x.reco_place_words IS NOT NULL AS has_place,
               x.reco_qualification_words IS NOT NULL AS has_qual,
               (' ' || x.reco_object_words || ' ') ~ v_dom_re AS dom_hit, (' ' || x.reco_object_words || ' ') ~ v_exc_re AS exc_hit,
               (' ' || x.reco_place_words || ' ') ~ v_zon_re AS zon_hit,
               CASE WHEN v_fbw_id IS NOT NULL THEN x.reco_object_sig END AS sig,
               CASE WHEN v_fb_loin THEN x.reco_place_words END AS praw,
               (x.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date AS dday,
               (coalesce(x.submission_deadline, v_now) AT TIME ZONE 'Africa/Casablanca')::date AS pday,
               x.id = ANY (v_followed) AS followed,
               CASE WHEN x.estimate_centimes IS NULL THEN NULL WHEN x.estimate_centimes < v_b0 THEN 'b0' WHEN x.estimate_centimes < v_b1 THEN 'b1'
                    WHEN x.estimate_centimes < v_b2 THEN 'b2' WHEN x.estimate_centimes < v_b3 THEN 'b3' ELSE 'b4' END AS band
          FROM (SELECT DISTINCT u.id FROM unnest(p_notices) u (id)) u
          JOIN public.tender_notices x ON x.id = u.id
      ),
      -- Set-based, once per distinct day / nature (not one sub-query per notice): own deadlines within
      -- ±chargeDays of each deadline day; the template papers valid on each (nature, paper day); the best
      -- certificate per notice.
      dd AS MATERIALIZED (
        SELECT y.dday, (SELECT count(*)::int FROM unnest(v_open_day) o (d) WHERE abs(o.d - y.dday) <= v_charge_days) AS cnt
          FROM (SELECT DISTINCT n.dday FROM n WHERE n.dday IS NOT NULL) y
      ),
      pv AS MATERIALIZED (
        SELECT y.nature, y.pday, count(tp.nat)::int AS total, (count(*) FILTER (WHERE tp.best >= y.pday))::int AS valid
          FROM (SELECT DISTINCT n.nature, n.pday FROM n WHERE n.nature IS NOT NULL) y
          LEFT JOIN unnest(v_tpl_nature, v_tpl_best) tp (nat, best) ON tp.nat = y.nature
         GROUP BY y.nature, y.pday
      ),
      qm AS MATERIALIZED (
        SELECT DISTINCT ON (q.id) q.id, q.sec_raw AS q_sec_raw, q.cod_raw AS q_cod_raw, q.cls AS q_class, q.exp AS q_exp, q.mt AS q_match,
               (q.exp IS NOT NULL AND q.exp < q.pday) AS q_halved
          -- A sector code of one letter once folded ("A") counts only after the word secteur(s): alone it
          -- would match the French "à" / "a" ("Dossier à retirer"). Longer codes: as a whole token.
          FROM (SELECT n.id, n.pday, u.sec_raw, u.cod_raw, u.cls, u.exp, u.qid,
                       CASE WHEN (CASE WHEN length(u.sec) = 1
                                       THEN strpos(xq.qw, ' secteur ' || u.sec || ' ') > 0 OR strpos(xq.qw, ' secteurs ' || u.sec || ' ') > 0
                                       ELSE strpos(xq.qw, ' ' || u.sec || ' ') > 0 END)
                                 AND u.cod IS NOT NULL AND strpos(xq.qw, ' ' || u.cod || ' ') > 0 THEN 'secteur_et_code'
                            WHEN (CASE WHEN length(u.sec) = 1
                                       THEN strpos(xq.qw, ' secteur ' || u.sec || ' ') > 0 OR strpos(xq.qw, ' secteurs ' || u.sec || ' ') > 0
                                       ELSE strpos(xq.qw, ' ' || u.sec || ' ') > 0 END) THEN 'secteur'
                            ELSE 'aucun' END AS mt
                  FROM n
                  JOIN LATERAL (SELECT ' ' || z.reco_qualification_words || ' ' AS qw FROM public.tender_notices z WHERE z.id = n.id) xq ON true
                  CROSS JOIN unnest(v_q_id, v_q_sec, v_q_cod, v_q_sec_raw, v_q_cod_raw, v_q_class, v_q_exp)
                       u (qid, sec, cod, sec_raw, cod_raw, cls, exp)
                 WHERE n.has_qual AND v_q_id IS NOT NULL) q
         ORDER BY q.id,
                  (CASE q.mt WHEN 'secteur_et_code' THEN 2 WHEN 'secteur' THEN 1 ELSE 0 END)
                  * (CASE WHEN q.exp IS NOT NULL AND q.exp < q.pday THEN 1 ELSE 2 END) DESC,
                  (CASE q.mt WHEN 'secteur_et_code' THEN 2 WHEN 'secteur' THEN 1 ELSE 0 END) DESC,
                  q.exp DESC NULLS FIRST, q.qid
      ),
      -- Feedback pairs (scored notice, feedback notice), set-based: shared significant words through the
      -- words index (same nature, >= similarMinShared words); a hide "trop loin": a shared place word; a
      -- hide "trop grand / trop petit": the estimate at or above / at or below the hidden one's.
      fb AS MATERIALIZED (
        SELECT u.fid, u.kind, u.reason, u.nature, u.est, u.obj
          FROM unnest(v_fb_id, v_fb_kind, v_fb_reason, v_fb_nature, v_fb_est, v_fb_obj) u (fid, kind, reason, nature, est, obj)
      ),
      pairs AS MATERIALIZED (
        SELECT p.id, f.fid, f.kind, f.reason, f.obj
          FROM (SELECT nw.id, iw.fid
                  FROM (SELECT n.id, unnest(n.sig) AS w FROM n WHERE v_fbw_id IS NOT NULL) nw
                  JOIN unnest(v_fbw_id, v_fbw_word) iw (fid, w) ON iw.w = nw.w
                 GROUP BY nw.id, iw.fid
                HAVING count(*) >= v_min_shared) p
          JOIN n ON n.id = p.id
          JOIN fb f ON f.fid = p.fid
         WHERE f.fid <> n.id AND f.nature = n.nature
        UNION ALL
        SELECT n.id, f.fid, f.kind, f.reason, f.obj
          FROM n JOIN fb f ON f.kind = 'hide' AND f.reason = 'trop_loin' AND f.fid <> n.id AND f.nature = n.nature
         WHERE v_fb_loin AND app._reco_place_tokens(n.praw) && ARRAY(SELECT jsonb_array_elements_text(v_fb_place_json -> f.fid::text))
        UNION ALL
        SELECT n.id, f.fid, f.kind, f.reason, f.obj
          FROM n JOIN fb f ON f.kind = 'hide' AND f.reason IN ('trop_grand', 'trop_petit') AND f.fid <> n.id AND f.nature = n.nature
         WHERE v_fb_size AND n.est IS NOT NULL AND f.est IS NOT NULL
           AND CASE f.reason WHEN 'trop_grand' THEN n.est >= f.est ELSE n.est <= f.est END
      ),
      fa AS MATERIALIZED (
        SELECT pr.id, (count(*) FILTER (WHERE pr.kind = 'like'))::int AS liked, (count(*) FILTER (WHERE pr.kind = 'hide'))::int AS hidden,
               array_agg(DISTINCT pr.reason) FILTER (WHERE pr.kind = 'hide' AND pr.reason IS NOT NULL) AS hreasons,
               (array_agg(pr.obj ORDER BY (pr.kind = 'like') DESC, pr.fid))[1] AS example
          FROM pairs pr GROUP BY pr.id
      ),
      a AS MATERIALIZED (
        SELECT n.*, n.dday - v_today AS days_left,
               coalesce(fa.liked, 0) AS fb_liked, coalesce(fa.hidden, 0) AS fb_hidden, fa.hreasons AS fb_reasons, fa.example AS fb_example,
               qm.q_sec_raw, qm.q_cod_raw, qm.q_class, qm.q_exp, qm.q_match, qm.q_halved,
               -- a followed notice's own tender is not "another deadline the same week"
               coalesce(dd.cnt, 0)
                 - CASE WHEN n.followed THEN (SELECT count(*)::int FROM unnest(v_open_day, v_open_notice) o (d, nid)
                                               WHERE o.nid = n.id AND abs(o.d - n.dday) <= v_charge_days) ELSE 0 END AS same_week,
               coalesce(pv.total, 0) AS p_total, coalesce(pv.valid, 0) AS p_valid,
               CASE WHEN n.nature IS NOT NULL AND n.band IS NOT NULL THEN v_hist -> (n.nature || '|' || n.band) END AS h_nb,
               CASE WHEN n.nature IS NOT NULL THEN v_hist -> n.nature END AS h_n,
               v_hist -> '*' AS h_all
          FROM n
          LEFT JOIN dd ON dd.dday = n.dday
          LEFT JOIN pv ON pv.nature = n.nature AND pv.pday = n.pday
          LEFT JOIN qm ON qm.id = n.id
          LEFT JOIN fa ON fa.id = n.id
      ),
      b AS (
        SELECT a.*,
               CASE WHEN v_dom_re IS NULL THEN 'profil' WHEN NOT a.has_obj THEN 'avis' END AS u_mots,
               CASE WHEN v_q_id IS NULL THEN 'profil' WHEN NOT a.has_qual THEN 'avis' END AS u_qual,
               CASE WHEN v_zon_re IS NULL THEN 'profil' WHEN NOT a.has_place THEN 'avis' END AS u_zone,
               CASE WHEN v_min IS NULL AND v_max IS NULL THEN 'profil' WHEN a.est IS NULL THEN 'avis' END AS u_taille,
               CASE WHEN a.dday IS NULL THEN 'avis' END AS u_charge,
               CASE WHEN v_ceiling IS NULL THEN 'profil' WHEN a.cau IS NULL THEN 'avis' END AS u_caution,
               CASE WHEN a.nature IS NULL THEN 'avis' WHEN a.p_total = 0 THEN 'profil' END AS u_papiers,
               CASE WHEN a.fb_liked + a.fb_hidden = 0 THEN 'historique' END AS u_ret,
               CASE WHEN coalesce((a.h_nb ->> 1)::int, 0) >= v_hist_min THEN 'nature_bande'
                    WHEN coalesce((a.h_n ->> 1)::int, 0) >= v_hist_min THEN 'nature'
                    WHEN coalesce((a.h_all ->> 1)::int, 0) >= v_hist_min THEN 'tout' END AS h_seg
          FROM a
      ),
      e AS MATERIALIZED (
        SELECT b.*,
               CASE b.h_seg WHEN 'nature_bande' THEN b.h_nb WHEN 'nature' THEN b.h_n ELSE b.h_all END AS h_used,
               CASE WHEN b.u_mots IS NULL THEN CASE WHEN b.dom_hit THEN 1 ELSE 0 END END::numeric AS v_mots,
               CASE WHEN b.u_qual IS NULL THEN
                      (CASE b.q_match WHEN 'secteur_et_code' THEN 1 WHEN 'secteur' THEN 0.5 ELSE 0 END)
                      * (CASE WHEN b.q_halved THEN 0.5 ELSE 1 END) END::numeric AS v_qual,
               CASE WHEN b.u_zone IS NULL THEN CASE WHEN b.zon_hit THEN 1 ELSE 0 END END::numeric AS v_zone,
               CASE WHEN b.u_taille IS NULL THEN
                      CASE WHEN (v_min IS NULL OR b.est >= v_min) AND (v_max IS NULL OR b.est <= v_max) THEN 1
                           WHEN (v_max IS NULL OR b.est::numeric * v_fden <= v_max::numeric * v_fnum)
                                AND (v_min IS NULL OR b.est::numeric * v_fnum >= v_min::numeric * v_fden) THEN 0.5
                           ELSE 0 END END::numeric AS v_taille,
               CASE WHEN b.u_charge IS NULL THEN
                      CASE WHEN b.same_week = 0 THEN 1 WHEN b.same_week >= v_max_week THEN 0 ELSE 0.5 END END::numeric AS v_charge,
               CASE WHEN b.u_caution IS NULL THEN CASE WHEN b.cau <= v_headroom THEN 1 ELSE 0 END END::numeric AS v_caution,
               CASE WHEN b.u_papiers IS NULL THEN b.p_valid::numeric / b.p_total END AS v_papiers,
               CASE WHEN b.u_ret IS NULL THEN (b.fb_liked + 1)::numeric / (b.fb_liked + b.fb_hidden + 2) END AS v_ret,
               -- set-asides
               b.ps = 'illisible' AS sa_ill,
               (b.dl IS NOT NULL AND (b.dl <= v_now OR b.dday - v_today < v_min_days)) AS sa_delai,
               (v_has AND b.nature IS NOT NULL AND NOT (b.nature = ANY (v_natures))) AS sa_nature,
               (v_has AND coalesce(b.exc_hit, false)) AS sa_exclu,
               (v_has AND b.est IS NOT NULL AND ((v_max IS NOT NULL AND b.est::numeric * v_fden > v_max::numeric * v_fnum)
                                               OR (v_min IS NOT NULL AND b.est::numeric * v_fnum < v_min::numeric * v_fden))) AS sa_taille
          FROM b
      ),
      f AS (
        SELECT e.*,
               CASE WHEN e.h_seg IS NOT NULL THEN ((e.h_used ->> 0)::numeric + 1) / ((e.h_used ->> 1)::numeric + 2) END AS v_hist,
               e.sa_ill OR e.sa_delai OR e.sa_nature OR e.sa_exclu OR e.sa_taille AS sa_any
          FROM e
      ),
      g AS MATERIALIZED (
        SELECT f.*,
               (CASE WHEN f.v_mots IS NOT NULL THEN w_mots * m_mots ELSE 0 END
                + CASE WHEN f.v_qual IS NOT NULL THEN w_qual * m_qual ELSE 0 END
                + CASE WHEN f.v_zone IS NOT NULL THEN w_zone * m_zone ELSE 0 END
                + CASE WHEN f.v_taille IS NOT NULL THEN w_taille * m_taille ELSE 0 END
                + CASE WHEN f.v_charge IS NOT NULL THEN w_charge * m_charge ELSE 0 END
                + CASE WHEN f.v_caution IS NOT NULL THEN w_caution * m_caution ELSE 0 END
                + CASE WHEN f.v_papiers IS NOT NULL THEN w_papiers * m_papiers ELSE 0 END
                + CASE WHEN f.v_hist IS NOT NULL THEN w_hist * m_hist ELSE 0 END
                + CASE WHEN f.v_ret IS NOT NULL THEN w_ret * m_ret ELSE 0 END)::int AS kw,
               (coalesce(w_mots * m_mots * f.v_mots, 0) + coalesce(w_qual * m_qual * f.v_qual, 0)
                + coalesce(w_zone * m_zone * f.v_zone, 0) + coalesce(w_taille * m_taille * f.v_taille, 0)
                + coalesce(w_charge * m_charge * f.v_charge, 0) + coalesce(w_caution * m_caution * f.v_caution, 0)
                + coalesce(w_papiers * m_papiers * f.v_papiers, 0) + coalesce(w_hist * m_hist * f.v_hist, 0)
                + coalesce(w_ret * m_ret * f.v_ret, 0)) AS sv,
               -- "6 critères sur 8 correspondent": counted (weight > 0) and known; of those, at full value.
               ((w_mots > 0 AND f.v_mots IS NOT NULL)::int + (w_qual > 0 AND f.v_qual IS NOT NULL)::int
                + (w_zone > 0 AND f.v_zone IS NOT NULL)::int + (w_taille > 0 AND f.v_taille IS NOT NULL)::int
                + (w_charge > 0 AND f.v_charge IS NOT NULL)::int + (w_caution > 0 AND f.v_caution IS NOT NULL)::int
                + (w_papiers > 0 AND f.v_papiers IS NOT NULL)::int + (w_hist > 0 AND f.v_hist IS NOT NULL)::int
                + (w_ret > 0 AND f.v_ret IS NOT NULL)::int) AS cc,
               (coalesce(w_mots > 0 AND f.v_mots >= 1, false)::int + coalesce(w_qual > 0 AND f.v_qual >= 1, false)::int
                + coalesce(w_zone > 0 AND f.v_zone >= 1, false)::int + coalesce(w_taille > 0 AND f.v_taille >= 1, false)::int
                + coalesce(w_charge > 0 AND f.v_charge >= 1, false)::int + coalesce(w_caution > 0 AND f.v_caution >= 1, false)::int
                + coalesce(w_papiers > 0 AND f.v_papiers >= 1, false)::int + coalesce(w_hist > 0 AND f.v_hist >= 1, false)::int
                + coalesce(w_ret > 0 AND f.v_ret >= 1, false)::int) AS mc
          FROM f
      ),
      h AS (
        SELECT g.*,
               (v_has AND v_total > 0 AND g.kw > 0 AND g.kw * 100 >= v_rank_pct * v_total) AS rankable
          FROM g
      ),
      s AS (
        SELECT h.*,
               CASE WHEN h.followed THEN 'suivi' WHEN h.sa_any THEN 'ecarte_auto' WHEN NOT h.rankable THEN 'profil_incomplet' ELSE 'classe' END AS st,
               CASE WHEN NOT h.sa_any OR h.followed THEN CASE WHEN h.rankable THEN round(100 * h.sv / h.kw)::int END END AS sc
          FROM h
      )
      SELECT s.id, s.st, s.sc,
             CASE WHEN s.sc IS NULL THEN NULL WHEN s.sc >= v_tier_hi THEN 'tres_bon' WHEN s.sc >= v_tier_mid THEN 'a_etudier' ELSE 'faible' END,
             CASE WHEN s.sc IS NULL THEN NULL WHEN s.kw * 100 >= v_conf_hi * v_total THEN 'elevee'
                  WHEN s.kw * 100 >= v_conf_mid * v_total THEN 'moyenne' ELSE 'faible' END,
             s.kw,
             CASE WHEN v_total > 0 THEN round(100.0 * s.kw / v_total)::int ELSE 0 END,
             s.mc, s.cc,
             CASE WHEN p_reasons THEN to_jsonb(array_remove(ARRAY[
               CASE WHEN s.sa_ill THEN app._reco_aside('avis_illisible', '{}'::jsonb) END,
               CASE WHEN s.sa_delai THEN app._reco_aside('delai_trop_court', jsonb_build_object(
                 'daysLeft', s.days_left, 'minDays', v_min_days, 'deadlineLocal', app.casablanca_local(s.dl))) END,
               CASE WHEN s.sa_nature THEN app._reco_aside('nature_hors_profil', jsonb_build_object('nature', s.nature)) END,
               CASE WHEN s.sa_exclu THEN app._reco_aside('mot_exclu', jsonb_build_object('words', coalesce(
                 (SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_exc_norm, v_exc_raw) u (nrm, raw) WHERE app._reco_hit(xr.reco_object_words, u.nrm)),
                 '[]'::jsonb))) END,
               CASE WHEN s.sa_taille THEN app._reco_aside('hors_taille', jsonb_build_object(
                 'estimateCentimes', s.est, 'minCentimes', v_min, 'maxCentimes', v_max)) END], NULL)) END,
             CASE WHEN p_reasons THEN jsonb_build_array(
               app._reco_reason('mots', 'mots', s.v_mots, m_mots, w_mots, s.u_mots, jsonb_build_object(
                 'families', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.lbl)) FROM unnest(v_dom_label, v_dom_norm) u (lbl, nrm)
                                        WHERE app._reco_hit(xr.reco_object_words, u.nrm)), '[]'::jsonb),
                 'words', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_dom_norm, v_dom_raw) u (nrm, raw)
                                     WHERE app._reco_hit(xr.reco_object_words, u.nrm)), '[]'::jsonb))),
               app._reco_reason(CASE WHEN s.u_qual IS NULL AND s.q_halved AND s.q_match <> 'aucun' THEN 'certificat_expire_avant' ELSE 'qualification' END,
                 'qualification', s.v_qual, m_qual, w_qual, s.u_qual, jsonb_build_object(
                 'match', CASE WHEN s.u_qual IS NULL THEN s.q_match END,
                 'sectorCode', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_sec_raw END,
                 'qualificationCode', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_cod_raw END,
                 'ourClass', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_class END,
                 'askedText', left(xr.qualification_text, 300),
                 'certificateExpiresOn', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN to_char(s.q_exp, 'YYYY-MM-DD') END)),
               app._reco_reason('zone', 'zone', s.v_zone, m_zone, w_zone, s.u_zone, jsonb_build_object(
                 'zones', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.lbl)) FROM unnest(v_zon_label, v_zon_norm) u (lbl, nrm)
                                     WHERE app._reco_hit(xr.reco_place_words, u.nrm)), '[]'::jsonb),
                 'words', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_zon_norm, v_zon_raw) u (nrm, raw)
                                     WHERE app._reco_hit(xr.reco_place_words, u.nrm)), '[]'::jsonb),
                 'place', xr.place)),
               app._reco_reason('taille', 'taille', s.v_taille, m_taille, w_taille, s.u_taille, jsonb_build_object(
                 'estimateCentimes', s.est, 'minCentimes', v_min, 'maxCentimes', v_max,
                 'fit', CASE WHEN s.v_taille = 1 THEN 'dans' WHEN s.v_taille = 0.5 THEN 'proche' END)),
               app._reco_reason('charge', 'charge', s.v_charge, m_charge, w_charge, s.u_charge, jsonb_build_object(
                 'sameWeek', CASE WHEN s.u_charge IS NULL THEN s.same_week END, 'maxSameWeek', v_max_week)),
               app._reco_reason('caution', 'caution', s.v_caution, m_caution, w_caution, s.u_caution, jsonb_build_object(
                 'cautionCentimes', s.cau, 'ceilingCentimes', v_ceiling, 'blockedCentimes', v_blocked,
                 'toSetUpCentimes', v_to_set_up, 'headroomCentimes', v_headroom)),
               app._reco_reason('papiers', 'papiers', s.v_papiers, m_papiers, w_papiers, s.u_papiers, jsonb_build_object(
                 'valid', coalesce(s.p_valid, 0), 'total', coalesce(s.p_total, 0),
                 'missing', coalesce((SELECT to_jsonb(array_agg(DISTINCT tp.doc)) FROM unnest(v_tpl_nature, v_tpl_doc, v_tpl_best) tp (nat, doc, best)
                                       WHERE tp.nat = s.nature AND (tp.best IS NULL OR tp.best < s.pday)), '[]'::jsonb))),
               app._reco_reason('historique', 'historique', s.v_hist, m_hist, w_hist, CASE WHEN s.h_seg IS NULL THEN 'historique' END,
                 jsonb_build_object('segment', s.h_seg, 'band', s.band,
                   'won', coalesce((s.h_used ->> 0)::int, 0), 'decided', coalesce((s.h_used ->> 1)::int, 0), 'needed', v_hist_min)),
               app._reco_reason('retours', 'retours', s.v_ret, m_ret, w_ret, s.u_ret, jsonb_build_object(
                 'liked', s.fb_liked, 'hidden', s.fb_hidden, 'hiddenReasons', coalesce(to_jsonb(s.fb_reasons), '[]'::jsonb),
                 'example', s.fb_example))) END
        FROM s
        LEFT JOIN public.tender_notices xr ON p_reasons AND xr.id = s.id;
  END
  $$;

-- Internal: the notices a scope looks at (before scoring). Open = no deadline or a deadline still ahead.
-- pour_vous / semaine: open, not marked, not followed (semaine: first read in the last weekDays
-- Casablanca days), and not set aside by one of the cheap rules of app._reco_score (unreadable,
-- deadline too short, nature outside the profile, size beyond the 1,5 factor): those can only end
-- ecarte_auto, never in these scopes, so they are not scored at all (the same rules, a subset: the
-- result is identical, the ranking pass is smaller). suivis / masques: marked so (open or closed);
-- ecartes: open, not marked masque (never in both Masqués and Écartés; the rules decide after scoring).
CREATE FUNCTION app._reco_candidates(p_scope text) RETURNS uuid[]
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  -- A custom plan for every call: the arrays range from one notice (the panel) to thousands (a scope);
  -- a generic plan cached from the small calls is slow on the big ones.
  SET plan_cache_mode = force_custom_plan
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    d jsonb := app._reco_defaults();
    v_now timestamptz := now();
    v_today date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
    v_from date := (now() AT TIME ZONE 'Africa/Casablanca')::date - (app._reco_defaults() ->> 'weekDays')::int;
    pr public.tender_reco_profiles%ROWTYPE;
    v_has boolean;
    v_fnum int := (app._reco_defaults() ->> 'sizeFactorNum')::int;
    v_fden int := (app._reco_defaults() ->> 'sizeFactorDen')::int;
    v_min_days int;
    v uuid[];
  BEGIN
    SELECT * INTO pr FROM public.tender_reco_profiles p WHERE p.company_id = c;
    v_has := FOUND;
    v_min_days := coalesce(pr.min_days, (d ->> 'minDays')::int);
    IF p_scope IN ('pour_vous', 'semaine') THEN
      SELECT coalesce(array_agg(x.id), '{}') INTO v
        FROM public.tender_notices x
       WHERE (x.submission_deadline IS NULL
              OR (x.submission_deadline > v_now AND (x.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - v_today >= v_min_days))
         AND (p_scope = 'pour_vous' OR (x.first_seen_at AT TIME ZONE 'Africa/Casablanca')::date > v_from)
         AND x.parse_status <> 'illisible'
         AND NOT EXISTS (SELECT 1 FROM public.tender_notice_marks m WHERE m.company_id = c AND m.notice_id = x.id)
         AND NOT EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.notice_id = x.id)
         AND (NOT v_has OR x.nature IS NULL OR x.nature = ANY (pr.natures))
         AND (NOT v_has OR x.estimate_centimes IS NULL
              OR ((pr.estimate_max_centimes IS NULL OR x.estimate_centimes::numeric * v_fden <= pr.estimate_max_centimes::numeric * v_fnum)
                  AND (pr.estimate_min_centimes IS NULL OR x.estimate_centimes::numeric * v_fnum >= pr.estimate_min_centimes::numeric * v_fden)));
      RETURN v;
    END IF;
    SELECT coalesce(array_agg(x.id), '{}') INTO v
      FROM public.tender_notices x
      LEFT JOIN public.tender_notice_marks m ON m.company_id = c AND m.notice_id = x.id
     WHERE CASE p_scope
             WHEN 'suivis' THEN m.mark = 'suivi'
             WHEN 'masques' THEN m.mark = 'masque'
             WHEN 'ecartes' THEN (x.submission_deadline IS NULL OR x.submission_deadline > v_now) AND m.mark IS DISTINCT FROM 'masque'
             ELSE false END;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads (tenders.view)
-- ---------------------------------------------------------------------------------------------

-- The profile, its words, the cold-start suggestions, complete and canManage.
CREATE FUNCTION app.reco_profile() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    pr public.tender_reco_profiles%ROWTYPE;
    v_profile jsonb;
    v_terms jsonb;
    v_natures jsonb;
    v_lo bigint;
    v_hi bigint;
    v_n integer;
    d jsonb := app._reco_defaults() -> 'completeness';
    v_has boolean;
    v_steps jsonb;
    v_pct integer;
    v_next text;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    SELECT * INTO pr FROM public.tender_reco_profiles p WHERE p.company_id = c;
    v_has := FOUND;
    IF FOUND THEN
      v_profile := jsonb_build_object(
        'natures', to_jsonb(pr.natures), 'estimateMinCentimes', pr.estimate_min_centimes, 'estimateMaxCentimes', pr.estimate_max_centimes,
        'cautionCeilingCentimes', pr.caution_ceiling_centimes, 'minDays', pr.min_days, 'maxSameWeek', pr.max_same_week,
        'weights', pr.weights, 'rev', pr.rev, 'updatedAtLocal', app.casablanca_local(pr.updated_at));
    END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'label', t.label, 'words', to_jsonb(t.words), 'regionCode', t.region_code)
                              ORDER BY t.position), '[]'::jsonb)
      INTO v_terms
      FROM public.tender_reco_terms t WHERE t.company_id = c;
    -- Suggestions: natures from the trade sectors; size p10 – p90 of the company's own estimates (≥ 5).
    SELECT coalesce(jsonb_agg(z.nat ORDER BY z.o), '[]'::jsonb) INTO v_natures
      FROM (SELECT DISTINCT CASE WHEN s.sector IN ('btp', 'amenagement') THEN 'travaux' ELSE 'fournitures' END AS nat,
                            CASE WHEN s.sector IN ('btp', 'amenagement') THEN 1 ELSE 2 END AS o
              FROM public.company_sectors s WHERE s.company_id = c) z;
    SELECT count(*)::int, percentile_disc(0.1) WITHIN GROUP (ORDER BY t.estimate_centimes),
           percentile_disc(0.9) WITHIN GROUP (ORDER BY t.estimate_centimes)
      INTO v_n, v_lo, v_hi
      FROM public.tenders t WHERE t.company_id = c AND t.estimate_centimes IS NOT NULL;
    IF v_n < 5 THEN
      v_lo := NULL;
      v_hi := NULL;
    END IF;
    -- "Profil complété à n %" and the next field to fill, in the order of the steps.
    v_steps := jsonb_build_array(
      jsonb_build_array('natures', v_has),
      jsonb_build_array('taille', v_has AND (pr.estimate_min_centimes IS NOT NULL OR pr.estimate_max_centimes IS NOT NULL)),
      jsonb_build_array('domaines', EXISTS (SELECT 1 FROM public.tender_reco_terms t WHERE t.company_id = c AND t.kind = 'domaine')),
      jsonb_build_array('zones', EXISTS (SELECT 1 FROM public.tender_reco_terms t WHERE t.company_id = c AND t.kind = 'zone')),
      jsonb_build_array('qualifications', EXISTS (SELECT 1 FROM public.company_qualifications q WHERE q.company_id = c)),
      jsonb_build_array('caution', v_has AND pr.caution_ceiling_centimes IS NOT NULL),
      jsonb_build_array('exclusions', EXISTS (SELECT 1 FROM public.tender_reco_terms t WHERE t.company_id = c AND t.kind = 'exclusion')));
    SELECT coalesce(sum((d ->> (y.e ->> 0))::int) FILTER (WHERE (y.e ->> 1)::boolean), 0)::int,
           (array_agg(y.e ->> 0 ORDER BY y.i) FILTER (WHERE NOT (y.e ->> 1)::boolean))[1]
      INTO v_pct, v_next
      FROM jsonb_array_elements(v_steps) WITH ORDINALITY y (e, i);
    RETURN jsonb_build_object(
      'profile', v_profile, 'terms', v_terms,
      'suggestions', jsonb_build_object('natures', v_natures, 'estimateMinCentimes', v_lo, 'estimateMaxCentimes', v_hi),
      'complete', app._reco_profile_complete(),
      'completenessPct', v_pct, 'nextStep', v_next,
      'canManage', app.has_permission('tenders.manage'));
  END
  $$;

-- Internal: the list summary of some notices (the page of a scope, the similar notices): score,
-- tier, confidence, the three strongest counted reasons, the set-aside reasons, the company's mark,
-- matchCount / criteriaCount, isNew for the caller.
CREATE FUNCTION app._reco_summaries(p_notices uuid[])
  RETURNS TABLE (notice_id uuid, status text, tier text, score integer, confidence text, known_pct integer, top_reasons jsonb,
                 set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  -- A custom plan for every call: the arrays range from one notice (the panel) to thousands (a scope);
  -- a generic plan cached from the small calls is slow on the big ones.
  SET plan_cache_mode = force_custom_plan
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_prev timestamptz := app._reco_previous_visit();
  BEGIN
    RETURN QUERY
      SELECT f.notice_id, f.status, f.tier, f.score, f.confidence, f.known_pct,
             (SELECT coalesce(jsonb_agg(z.e ORDER BY z.k DESC, z.i), '[]'::jsonb)
                FROM (SELECT y.e, y.i, (y.e ->> 'weight')::int * (y.e ->> 'max')::int AS k
                        FROM jsonb_array_elements(f.reasons) WITH ORDINALITY y (e, i)
                       WHERE y.e ->> 'state' <> 'inconnu' AND (y.e ->> 'weight')::int > 0
                       ORDER BY 3 DESC, y.i
                       LIMIT 3) z),
             f.set_aside,
             CASE WHEN m.mark IS NOT NULL THEN jsonb_build_object('mark', m.mark, 'reason', m.reason, 'note', m.note,
                                                                  'markedAtLocal', app.casablanca_local(m.marked_at)) END,
             f.match_count, f.criteria_count,
             x.first_seen_at > v_prev
        FROM app._reco_score(p_notices, true) f
        JOIN public.tender_notices x ON x.id = f.notice_id
        LEFT JOIN public.tender_notice_marks m ON m.company_id = c AND m.notice_id = f.notice_id;
  END
  $$;

-- One scope, sorted and filtered, a page of it. p_sort pertinence (score, then confidence, then nearest
-- deadline, then id) | date_limite (nearest deadline first, then score) | recent (newest read first).
-- Filters (AND-ed): natures (OR-ed among them; empty = all), new only (read after the caller's previous
-- visit), due within 7 days (open), one of the caller's alerts (not_found when not the caller's).
-- pour_vous / semaine: status classe only (not followed, not marked); ecartes: status ecarte_auto, not marked masque;
-- suivis / masques: every marked notice. No profile -> nothing. total = the filtered scope's count.
CREATE FUNCTION app.tender_recommendations(p_scope text, p_sort text, p_natures text[], p_new_only boolean, p_due_week boolean,
                                           p_alert uuid, p_limit integer, p_offset integer)
  RETURNS TABLE (notice_id uuid, rn integer, status text, tier text, score integer, confidence text, known_pct integer,
                 top_reasons jsonb, set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean, total bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  -- A custom plan for every call: the arrays range from one notice (the panel) to thousands (a scope);
  -- a generic plan cached from the small calls is slow on the big ones.
  SET plan_cache_mode = force_custom_plan
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid;
    v_now timestamptz := now();
    v_today date := (now() AT TIME ZONE 'Africa/Casablanca')::date;
    v_prev timestamptz;
    v_ids uuid[];
    v_page uuid[];
    v_total bigint;
    v_alert_ids uuid[];
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    IF p_scope IS NULL OR p_scope NOT IN ('pour_vous', 'semaine', 'suivis', 'masques', 'ecartes')
       OR p_sort IS NULL OR p_sort NOT IN ('pertinence', 'date_limite', 'recent')
       OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset < 0
       OR NOT (coalesce(p_natures, '{}') <@ ARRAY['travaux', 'fournitures', 'services']::text[]) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_alert IS NOT NULL THEN
      v_alert_ids := app._reco_alert_filter(p_alert);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tender_reco_profiles p WHERE p.company_id = c) THEN
      RETURN;
    END IF;
    v_prev := app._reco_previous_visit();
    -- The candidates of the scope, narrowed by the filters before any scoring.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_ids
      FROM unnest(app._reco_candidates(p_scope)) u (id)
      JOIN public.tender_notices x ON x.id = u.id
     WHERE (cardinality(coalesce(p_natures, '{}')) = 0 OR x.nature = ANY (p_natures))
       AND (NOT coalesce(p_new_only, false) OR x.first_seen_at > v_prev)
       AND (NOT coalesce(p_due_week, false)
            OR (x.submission_deadline > v_now AND (x.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - v_today <= 7))
       AND (p_alert IS NULL OR x.id = ANY (v_alert_ids));
    -- Pass 1: every candidate scored without reasons, filtered and ranked.
    SELECT array_agg(o.notice_id ORDER BY o.rn) INTO v_page
      FROM (SELECT s.notice_id,
                   row_number() OVER (ORDER BY
                     CASE WHEN p_sort = 'date_limite' THEN x.submission_deadline END ASC NULLS LAST,
                     CASE WHEN p_sort = 'recent' THEN x.first_seen_at END DESC,
                     s.score DESC NULLS LAST,
                     CASE s.confidence WHEN 'elevee' THEN 3 WHEN 'moyenne' THEN 2 WHEN 'faible' THEN 1 ELSE 0 END DESC,
                     x.submission_deadline ASC NULLS LAST, s.notice_id)::int AS rn
              FROM app._reco_score(v_ids, false) s
              JOIN public.tender_notices x ON x.id = s.notice_id
             WHERE CASE p_scope
                     WHEN 'pour_vous' THEN s.status = 'classe'
                     WHEN 'semaine' THEN s.status = 'classe'
                     WHEN 'ecartes' THEN s.status = 'ecarte_auto'
                     ELSE true END) o;
    v_total := coalesce(cardinality(v_page), 0);
    IF v_total <= p_offset THEN
      RETURN;
    END IF;
    v_ids := v_page[p_offset + 1 : p_offset + p_limit];
    -- Pass 2: the page only, with its reasons.
    RETURN QUERY
      SELECT r.id, (p_offset + r.i)::int, f.status, f.tier, f.score, f.confidence, f.known_pct, f.top_reasons, f.set_aside, f.mark,
             f.match_count, f.criteria_count, f.is_new, v_total
        FROM unnest(v_ids) WITH ORDINALITY r (id, i)
        JOIN app._reco_summaries(v_ids) f ON f.notice_id = r.id
       ORDER BY r.i;
  END
  $$;

-- "Avis similaires": up to similarMax open notices of the same nature sharing at least similarMinShared
-- significant words of the object, most shared words first, then score; the notice itself left out.
-- Unknown notice -> not_found.
CREATE FUNCTION app.tender_recommendation_similar(p_notice uuid)
  RETURNS TABLE (notice_id uuid, rn integer, status text, tier text, score integer, confidence text, known_pct integer,
                 top_reasons jsonb, set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean,
                 shared_words text[])
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  -- A custom plan for every call: the arrays range from one notice (the panel) to thousands (a scope);
  -- a generic plan cached from the small calls is slow on the big ones.
  SET plan_cache_mode = force_custom_plan
  AS $$
  #variable_conflict use_column
  DECLARE
    d jsonb := app._reco_defaults();
    n public.tender_notices%ROWTYPE;
    v_ids uuid[];
  BEGIN
    PERFORM app.require_permission('tenders.view');
    SELECT * INTO n FROM public.tender_notices x WHERE x.id = p_notice;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF n.nature IS NULL OR cardinality(n.reco_object_sig) < (d ->> 'similarMinShared')::int THEN
      RETURN;
    END IF;
    -- The 50 sharing the most words are scored (not every notice sharing one word).
    SELECT array_agg(z.id) INTO v_ids
      FROM (SELECT y.id FROM (SELECT x.id, cardinality(ARRAY(SELECT unnest(x.reco_object_sig) INTERSECT SELECT unnest(n.reco_object_sig))) AS k
                                FROM public.tender_notices x
                               WHERE x.reco_object_sig && n.reco_object_sig AND x.id <> n.id AND x.nature = n.nature
                                 AND (x.submission_deadline IS NULL OR x.submission_deadline > now())) y
             WHERE y.k >= (d ->> 'similarMinShared')::int
             ORDER BY y.k DESC, y.id
             LIMIT 50) z;
    IF v_ids IS NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT o.notice_id, o.rn::int, o.status, o.tier, o.score, o.confidence, o.known_pct, o.top_reasons, o.set_aside, o.mark,
             o.match_count, o.criteria_count, o.is_new, o.shared
        FROM (SELECT f.*, sw.shared,
                     row_number() OVER (ORDER BY cardinality(sw.shared) DESC, f.score DESC NULLS LAST, f.notice_id) AS rn
                FROM app._reco_summaries(v_ids) f
                JOIN public.tender_notices x ON x.id = f.notice_id
                CROSS JOIN LATERAL (SELECT ARRAY(SELECT w FROM (SELECT unnest(x.reco_object_sig) INTERSECT SELECT unnest(n.reco_object_sig)) i (w)
                                                  ORDER BY w) AS shared) sw) o
       WHERE o.rn <= (d ->> 'similarMax')::int
       ORDER BY o.rn;
  END
  $$;

-- One notice's full view (followed or not, open or closed). Unknown notice -> not_found.
CREATE FUNCTION app.tender_recommendation(p_notice uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.tender_notices x WHERE x.id = p_notice) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT jsonb_build_object(
             'status', s.status, 'tier', s.tier, 'score', s.score, 'confidence', s.confidence, 'knownPct', s.known_pct,
             'mark', (SELECT jsonb_build_object('mark', m.mark, 'reason', m.reason, 'note', m.note, 'markedAtLocal', app.casablanca_local(m.marked_at))
                        FROM public.tender_notice_marks m WHERE m.company_id = c AND m.notice_id = p_notice),
             'reasons', s.reasons, 'setAside', s.set_aside,
             'unknownCount', (SELECT count(*)::int FROM jsonb_array_elements(s.reasons) y (e) WHERE y.e ->> 'state' = 'inconnu'),
             'matchCount', s.match_count, 'criteriaCount', s.criteria_count,
             'isNew', (SELECT x.first_seen_at > app._reco_previous_visit() FROM public.tender_notices x WHERE x.id = p_notice))
      INTO v
      FROM app._reco_score(ARRAY[p_notice], true) s;
    RETURN v;
  END
  $$;

-- Internal: one of our open tenders as an alert line.
CREATE FUNCTION app._reco_alert_tender(p_id uuid, p_reference text, p_deadline timestamptz) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('tenderId', p_id, 'reference', p_reference, 'deadlineLocal', app.casablanca_local(p_deadline),
                              'daysLeft', (SELECT ch.days_left FROM app.deadline_chip(p_deadline, true) ch))
  $$;

-- Papers to renew (open tenders not no-go; papers asked from everyone of the bid lots, with a doc type,
-- expire / manquant on the tender's paper day under the caller's Drive rights), grouped by doc type,
-- soonest deadline first; and certificates expiring before an open tender's deadline day.
CREATE FUNCTION app.marches_paper_alerts() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_papers jsonb;
    v_certs jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    WITH t AS (
      SELECT x.id, x.reference, x.submission_deadline FROM public.tenders x
       WHERE x.company_id = c AND x.stage IN ('repere', 'etude', 'preparation') AND x.go_decision IS DISTINCT FROM 'no_go'
    ),
    r AS (
      SELECT t.id, t.reference, t.submission_deadline AS dl, q.doc_type,
             app._requirement_state(q, app._tender_paper_day(t.submission_deadline)) AS st
        FROM public.tender_requirements q
        JOIN t ON t.id = q.tender_id
        LEFT JOIN public.tender_lots l ON l.company_id = q.company_id AND l.id = q.lot_id
       WHERE q.company_id = c AND q.asked_from = 'tous' AND q.doc_type IS NOT NULL AND coalesce(l.we_bid, true)
    ),
    bad AS (SELECT * FROM r WHERE r.st IN ('expire', 'manquant')),
    best AS (
      SELECT y.doc_type, max(y.expires_on) AS exp
        FROM (SELECT d.id, d.doc_type, d.expires_on FROM public.drive_documents d
               WHERE d.company_id = c AND d.trashed_at IS NULL AND d.doc_type IN (SELECT bad.doc_type FROM bad)) y
       WHERE app.drive_can_read(y.id)
       GROUP BY y.doc_type
    ),
    grp AS (
      SELECT bad.doc_type, min(bad.dl) AS soonest, bool_or(bad.st = 'manquant') AS missing,
             jsonb_agg(DISTINCT jsonb_build_object('id', bad.id, 'reference', bad.reference, 'dl', bad.dl)) AS ts
        FROM bad GROUP BY bad.doc_type
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'docType', grp.doc_type, 'state', CASE WHEN grp.missing THEN 'manquant' ELSE 'expire' END,
             'expiresOn', to_char(best.exp, 'YYYY-MM-DD'),
             'tenders', (SELECT jsonb_agg(app._reco_alert_tender((e ->> 'id')::uuid, e ->> 'reference', (e ->> 'dl')::timestamptz)
                                          ORDER BY (e ->> 'dl')::timestamptz NULLS LAST, e ->> 'reference', e ->> 'id')
                           FROM jsonb_array_elements(grp.ts) e))
             ORDER BY grp.soonest NULLS LAST, grp.doc_type), '[]'::jsonb)
      INTO v_papers
      FROM grp LEFT JOIN best ON best.doc_type = grp.doc_type;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'qualificationId', q.id, 'sectorCode', q.sector_code, 'qualificationCode', q.qualification_code, 'className', q.class,
             'expiresOn', to_char(q.expires_on, 'YYYY-MM-DD'), 'tenders', z.ts)
             ORDER BY q.expires_on, q.id), '[]'::jsonb)
      INTO v_certs
      FROM public.company_qualifications q
      CROSS JOIN LATERAL (
        SELECT jsonb_agg(app._reco_alert_tender(x.id, x.reference, x.submission_deadline) ORDER BY x.submission_deadline, x.reference, x.id) AS ts
          FROM public.tenders x
         WHERE x.company_id = c AND x.stage IN ('repere', 'etude', 'preparation') AND x.go_decision IS DISTINCT FROM 'no_go'
           AND x.submission_deadline IS NOT NULL AND app._casablanca_day(x.submission_deadline) > q.expires_on) z
     WHERE q.company_id = c AND q.expires_on IS NOT NULL AND z.ts IS NOT NULL;

    RETURN jsonb_build_object('papers', v_papers, 'certificates', v_certs);
  END
  $$;

-- Busy weeks: 7-day windows (Casablanca days) from an open deadline still ahead, holding ≥ maxSameWeek
-- open deadlines; taken from the earliest, without overlap. Plus the cautions block.
CREATE FUNCTION app.marches_capacity() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    d jsonb := app._reco_defaults();
    v_max integer;
    v_span integer;
    v_days date[];
    v_from date;
    v_next date := NULL;
    v_count integer;
    v_weeks jsonb := '[]'::jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    v_max := coalesce((SELECT p.max_same_week FROM public.tender_reco_profiles p WHERE p.company_id = c), (d ->> 'maxSameWeek')::int);
    v_span := (d ->> 'weekDays')::int - 1;
    SELECT array_agg(DISTINCT app._casablanca_day(t.submission_deadline) ORDER BY app._casablanca_day(t.submission_deadline)) INTO v_days
      FROM public.tenders t
     WHERE t.company_id = c AND t.stage IN ('repere', 'etude', 'preparation') AND t.go_decision IS DISTINCT FROM 'no_go'
       AND t.submission_deadline > now();
    IF v_days IS NOT NULL THEN
      FOREACH v_from IN ARRAY v_days LOOP
        CONTINUE WHEN v_next IS NOT NULL AND v_from <= v_next;
        SELECT count(*)::int INTO v_count FROM public.tenders t
         WHERE t.company_id = c AND t.stage IN ('repere', 'etude', 'preparation') AND t.go_decision IS DISTINCT FROM 'no_go'
           AND t.submission_deadline > now() AND app._casablanca_day(t.submission_deadline) BETWEEN v_from AND v_from + v_span;
        IF v_count >= v_max THEN
          v_weeks := v_weeks || jsonb_build_array(jsonb_build_object(
            'from', to_char(v_from, 'YYYY-MM-DD'), 'to', to_char(v_from + v_span, 'YYYY-MM-DD'), 'count', v_count,
            'tenders', (SELECT jsonb_agg(app._reco_alert_tender(t.id, t.reference, t.submission_deadline) ORDER BY t.submission_deadline, t.reference, t.id)
                          FROM public.tenders t
                         WHERE t.company_id = c AND t.stage IN ('repere', 'etude', 'preparation') AND t.go_decision IS DISTINCT FROM 'no_go'
                           AND t.submission_deadline > now() AND app._casablanca_day(t.submission_deadline) BETWEEN v_from AND v_from + v_span)));
          v_next := v_from + v_span;
        END IF;
      END LOOP;
    END IF;
    RETURN jsonb_build_object('maxSameWeek', v_max, 'busyWeeks', v_weeks, 'cautions', app._reco_cautions());
  END
  $$;

-- The Accueil tile in one call: this week's top picks (tier ≥ à étudier), the rest counted, the alerts.
CREATE FUNCTION app.marches_reco_digest() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    d jsonb := app._reco_defaults();
    v_has boolean;
    v_picks jsonb := '[]'::jsonb;
    v_more integer := 0;
    v_alerts jsonb;
    v_cap jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    v_has := EXISTS (SELECT 1 FROM public.tender_reco_profiles p WHERE p.company_id = c);
    IF v_has THEN
      WITH s AS (
        SELECT s.notice_id, s.score, s.tier, s.confidence, x.object, x.submission_deadline AS dl,
               row_number() OVER (ORDER BY s.score DESC,
                                           CASE s.confidence WHEN 'elevee' THEN 3 WHEN 'moyenne' THEN 2 ELSE 1 END DESC,
                                           x.submission_deadline ASC NULLS LAST, s.notice_id) AS rn
          FROM app._reco_score(app._reco_candidates('semaine'), false) s
          JOIN public.tender_notices x ON x.id = s.notice_id
         WHERE s.status = 'classe' AND s.score >= (d -> 'tiers' ->> 'a_etudier')::int
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object('noticeId', s.notice_id, 'object', s.object, 'score', s.score, 'tier', s.tier,
                                                   'daysLeft', ch.days_left, 'deadlineChip', ch.chip) ORDER BY s.rn)
                        FILTER (WHERE s.rn <= (d ->> 'digestPicks')::int), '[]'::jsonb),
             (count(*) FILTER (WHERE s.rn > (d ->> 'digestPicks')::int))::int
        INTO v_picks, v_more
        FROM s CROSS JOIN LATERAL app.deadline_chip(s.dl, s.dl IS NULL OR s.dl > now()) ch;
    END IF;
    v_alerts := app.marches_paper_alerts();
    v_cap := app.marches_capacity();
    RETURN jsonb_build_object(
      'hasProfile', v_has, 'profileComplete', app._reco_profile_complete(),
      'picks', v_picks, 'morePicks', v_more,
      'paperAlerts', jsonb_array_length(v_alerts -> 'papers') + jsonb_array_length(v_alerts -> 'certificates'),
      'busyWeeks', jsonb_array_length(v_cap -> 'busyWeeks'),
      'cautions', v_cap -> 'cautions',
      'alertsNew', app._reco_alerts_new());
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Writes (tenders.manage)
-- ---------------------------------------------------------------------------------------------

-- Internal: an amount field of the profile (absent / null -> NULL; else an integer 0 … 10^14).
CREATE FUNCTION app._reco_amount(p jsonb, p_key text) RETURNS bigint
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT (p ? p_key) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF jsonb_typeof(p -> p_key) = 'null' THEN
      RETURN NULL;
    END IF;
    IF jsonb_typeof(p -> p_key) <> 'number' OR (p ->> p_key) !~ '^[0-9]{1,15}$' OR (p ->> p_key)::bigint > 100000000000000 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN (p ->> p_key)::bigint;
  END
  $$;

-- Internal: a small integer field in [p_lo, p_hi].
CREATE FUNCTION app._reco_int(p jsonb, p_key text, p_lo integer, p_hi integer) RETURNS integer
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF jsonb_typeof(p -> p_key) IS DISTINCT FROM 'number' OR (p ->> p_key) !~ '^[0-9]{1,4}$'
       OR (p ->> p_key)::int NOT BETWEEN p_lo AND p_hi THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN (p ->> p_key)::int;
  END
  $$;

-- The whole profile and the whole word list (replace-all, terms in display order). Keys: natures,
-- estimate_min_centimes, estimate_max_centimes, caution_ceiling_centimes, min_days, max_same_week,
-- weights {the nine criteria: 0 | 1 | 2}, terms [{kind, label, words, region_code}]. Same content as
-- stored -> no write, the current rev. Other content and p_expected_rev ≠ the stored rev (0 = none)
-- -> stale. min > max, a duplicate (kind, label), a bad word -> invalid_event.
CREATE FUNCTION app.reco_profile_save(p_fields jsonb, p_expected_rev integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    pr public.tender_reco_profiles%ROWTYPE;
    v_has boolean;
    v_rev integer;
    v_natures text[];
    v_min bigint;
    v_max bigint;
    v_ceiling bigint;
    v_min_days integer;
    v_max_week integer;
    v_weights jsonb := '{}'::jsonb;
    v_terms jsonb := '[]'::jsonb;
    v_new jsonb;
    v_old jsonb;
    k text;
    e jsonb;
    x jsonb;
    v_label text;
    v_words text[];
    v_word text;
    v_region text;
    v_seen text[] := '{}';
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    PERFORM app._json_keys(p_fields, ARRAY['natures', 'estimate_min_centimes', 'estimate_max_centimes', 'caution_ceiling_centimes',
                                           'min_days', 'max_same_week', 'weights', 'terms']);
    IF p_expected_rev IS NULL OR p_expected_rev < 0 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- natures
    IF jsonb_typeof(p_fields -> 'natures') IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_fields -> 'natures') y (e)
                WHERE jsonb_typeof(y.e) <> 'string' OR y.e #>> '{}' NOT IN ('travaux', 'fournitures', 'services')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT array_agg(y.e #>> '{}' ORDER BY y.i) INTO v_natures FROM jsonb_array_elements(p_fields -> 'natures') WITH ORDINALITY y (e, i);
    IF v_natures IS NULL OR cardinality(v_natures) > 3
       OR cardinality(v_natures) <> (SELECT count(DISTINCT z) FROM unnest(v_natures) z) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- amounts and numbers
    v_min := app._reco_amount(p_fields, 'estimate_min_centimes');
    v_max := app._reco_amount(p_fields, 'estimate_max_centimes');
    v_ceiling := app._reco_amount(p_fields, 'caution_ceiling_centimes');
    IF v_min IS NOT NULL AND v_max IS NOT NULL AND v_min > v_max THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_min_days := app._reco_int(p_fields, 'min_days', 0, 60);
    v_max_week := app._reco_int(p_fields, 'max_same_week', 1, 20);
    -- weights: exactly the eight criteria, each 0 | 1 | 2
    PERFORM app._json_keys(p_fields -> 'weights', ARRAY['mots', 'qualification', 'zone', 'taille', 'charge', 'caution', 'papiers', 'historique',
                                                        'retours']);
    FOREACH k IN ARRAY ARRAY['mots', 'qualification', 'zone', 'taille', 'charge', 'caution', 'papiers', 'historique', 'retours'] LOOP
      v_weights := v_weights || jsonb_build_object(k, app._reco_int(p_fields -> 'weights', k, 0, 2));
    END LOOP;
    -- terms
    IF jsonb_typeof(p_fields -> 'terms') IS DISTINCT FROM 'array' OR jsonb_array_length(p_fields -> 'terms') > 80 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR e IN SELECT y.e FROM jsonb_array_elements(p_fields -> 'terms') WITH ORDINALITY y (e, i) ORDER BY y.i LOOP
      PERFORM app._json_keys(e, ARRAY['kind', 'label', 'words', 'region_code']);
      IF jsonb_typeof(e -> 'kind') IS DISTINCT FROM 'string' OR e ->> 'kind' NOT IN ('domaine', 'exclusion', 'zone')
         OR jsonb_typeof(e -> 'label') IS DISTINCT FROM 'string' OR jsonb_typeof(e -> 'words') IS DISTINCT FROM 'array'
         OR jsonb_typeof(coalesce(e -> 'region_code', 'null'::jsonb)) NOT IN ('null', 'string') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_label := btrim(e ->> 'label');
      IF length(v_label) NOT BETWEEN 1 AND 80 OR (e ->> 'kind') || ':' || lower(v_label) = ANY (v_seen) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_seen := v_seen || ((e ->> 'kind') || ':' || lower(v_label));
      v_words := '{}';
      FOR x IN SELECT y.w FROM jsonb_array_elements(e -> 'words') WITH ORDINALITY y (w, i) ORDER BY y.i LOOP
        IF jsonb_typeof(x) <> 'string' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_word := btrim(x #>> '{}');
        IF length(v_word) NOT BETWEEN 3 AND 60 OR app._reco_words(v_word) IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        v_words := v_words || v_word;
      END LOOP;
      IF cardinality(v_words) NOT BETWEEN 1 AND 40 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_region := e ->> 'region_code';
      IF v_region IS NOT NULL AND (e ->> 'kind' <> 'zone' OR length(v_region) NOT BETWEEN 1 AND 60) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_terms := v_terms || jsonb_build_array(jsonb_build_object('kind', e ->> 'kind', 'label', v_label, 'words', to_jsonb(v_words),
                                                                 'region_code', v_region));
    END LOOP;
    v_new := jsonb_build_object('natures', to_jsonb(v_natures), 'estimate_min_centimes', v_min, 'estimate_max_centimes', v_max,
                                'caution_ceiling_centimes', v_ceiling, 'min_days', v_min_days, 'max_same_week', v_max_week,
                                'weights', v_weights, 'terms', v_terms);

    -- One writer per company at a time (the first save has no row to lock).
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text || ':reco_profile', 180));
    SELECT * INTO pr FROM public.tender_reco_profiles p WHERE p.company_id = c FOR UPDATE;
    v_has := FOUND;
    v_rev := CASE WHEN v_has THEN pr.rev ELSE 0 END;
    IF v_has THEN
      v_old := jsonb_build_object('natures', to_jsonb(pr.natures), 'estimate_min_centimes', pr.estimate_min_centimes,
                                  'estimate_max_centimes', pr.estimate_max_centimes, 'caution_ceiling_centimes', pr.caution_ceiling_centimes,
                                  'min_days', pr.min_days, 'max_same_week', pr.max_same_week, 'weights', pr.weights,
                                  'terms', (SELECT coalesce(jsonb_agg(jsonb_build_object('kind', t.kind, 'label', t.label, 'words', to_jsonb(t.words),
                                                                                         'region_code', t.region_code) ORDER BY t.position), '[]'::jsonb)
                                              FROM public.tender_reco_terms t WHERE t.company_id = c));
      IF v_old = v_new THEN
        RETURN v_rev;
      END IF;
    END IF;
    IF p_expected_rev <> v_rev THEN
      RAISE EXCEPTION 'stale';
    END IF;
    IF v_has THEN
      UPDATE public.tender_reco_profiles
         SET natures = v_natures, estimate_min_centimes = v_min, estimate_max_centimes = v_max, caution_ceiling_centimes = v_ceiling,
             min_days = v_min_days, max_same_week = v_max_week, weights = v_weights, rev = v_rev + 1,
             updated_by = app.current_user_id(), updated_at = now()
       WHERE company_id = c;
    ELSE
      INSERT INTO public.tender_reco_profiles (company_id, natures, estimate_min_centimes, estimate_max_centimes, caution_ceiling_centimes,
                                               min_days, max_same_week, weights, rev, updated_by)
      VALUES (c, v_natures, v_min, v_max, v_ceiling, v_min_days, v_max_week, v_weights, 1, app.current_user_id());
    END IF;
    IF NOT v_has OR v_old -> 'terms' IS DISTINCT FROM v_terms THEN
      DELETE FROM public.tender_reco_terms t WHERE t.company_id = c;
      INSERT INTO public.tender_reco_terms (company_id, kind, label, words, region_code, position)
      SELECT c, y.e ->> 'kind', y.e ->> 'label', ARRAY(SELECT jsonb_array_elements_text(y.e -> 'words')), y.e ->> 'region_code', (y.i - 1)::int
        FROM jsonb_array_elements(v_terms) WITH ORDINALITY y (e, i);
    END IF;
    RETURN v_rev + 1;
  END
  $$;

-- The company's mark on a notice (upsert on the primary key: a replay changes nothing): suivi ("Suivre")
-- or masque ("Masquer / Pas intéressé", reason optional; a reason with suivi -> invalid_event). Marks
-- feed the retours criterion. Unknown notice -> not_found.
CREATE FUNCTION app.reco_notice_mark(p_notice uuid, p_mark text, p_reason text, p_note text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_note text := nullif(btrim(p_note), '');
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    IF p_mark IS NULL OR p_mark NOT IN ('suivi', 'masque')
       OR (p_reason IS NOT NULL AND p_reason NOT IN ('hors_metier', 'trop_loin', 'trop_grand', 'trop_petit', 'delai_court', 'autre'))
       OR (p_mark = 'suivi' AND p_reason IS NOT NULL) OR length(v_note) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.tender_notices x WHERE x.id = p_notice) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.tender_notice_marks AS m (company_id, notice_id, mark, reason, note, marked_by)
    VALUES (c, p_notice, p_mark, p_reason, v_note, app.current_user_id())
    ON CONFLICT (company_id, notice_id) DO UPDATE
       SET mark = EXCLUDED.mark, reason = EXCLUDED.reason, note = EXCLUDED.note, marked_by = EXCLUDED.marked_by, marked_at = now()
     WHERE (m.mark, m.reason, m.note) IS DISTINCT FROM (EXCLUDED.mark, EXCLUDED.reason, EXCLUDED.note);
  END
  $$;

-- Removes the company's mark (nothing to remove = done).
CREATE FUNCTION app.reco_notice_unmark(p_notice uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    DELETE FROM public.tender_notice_marks m WHERE m.company_id = app.current_company_id() AND m.notice_id = p_notice;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  -- Internal (no grant to app_user).
  FOREACH f IN ARRAY ARRAY[
    'app._reco_defaults()',
    'app._reco_words(text)',
    'app._reco_stem(text)',
    'app._reco_sig(text)',
    'app._reco_place_tokens(text)',
    'app._reco_previous_visit()',
    'app._reco_alert_filter(uuid)',
    'app._reco_alerts_new()',
    'app._reco_pattern(text[])',
    'app._reco_hit(text, text)',
    'app._reco_band(bigint)',
    'app._reco_reason(text, text, numeric, integer, integer, text, jsonb)',
    'app._reco_aside(text, jsonb)',
    'app._reco_results()',
    'app._reco_cautions()',
    'app._reco_profile_complete()',
    'app._reco_score(uuid[], boolean)',
    'app._reco_candidates(text)',
    'app._reco_summaries(uuid[])',
    'app._reco_alert_tender(uuid, text, timestamptz)',
    'app._reco_amount(jsonb, text)',
    'app._reco_int(jsonb, text, integer, integer)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  -- Called by app_user (each checks its permission first).
  FOREACH f IN ARRAY ARRAY[
    'app.reco_profile()',
    'app.reco_profile_save(jsonb, integer)',
    'app.reco_notice_mark(uuid, text, text, text)',
    'app.reco_notice_unmark(uuid)',
    'app.tender_recommendations(text, text, text[], boolean, boolean, uuid, integer, integer)',
    'app.tender_recommendation_similar(uuid)',
    'app.tender_recommendation(uuid)',
    'app.marches_paper_alerts()',
    'app.marches_capacity()',
    'app.marches_reco_digest()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
