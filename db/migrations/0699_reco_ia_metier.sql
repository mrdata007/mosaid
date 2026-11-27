-- 0699: the company score gains the AI trade (tender agent V1, spec §3b; audit B3, R3). Free: SQL on each read.
--
-- 1. app._reco_score restated from 0505 with ONE new support of the mots criterion, ia_metier: no family word of
--    the company was found in the object (the keyword match found nothing), but an AI trade code of the notice, or
--    of one of its lots, is among the company's trades ("Vos métiers", 0697). It counts like seul_mot (0,5), so the
--    0505 tier cap holds the notice at "À étudier" at most (never "Très bon"); it never lowers a score (the value
--    goes from 0 to 0,5 and the cap from faible to à étudier); exclusion words still set the notice aside first.
--    The mots reason data gains aiTrades [{code, lotNo}] (the lot named when the tag came from a lot).
--    Requirements read by the AI never change points.
--    With marches_veille OFF for the company nothing reads tender_notice_ai: v_trades stays NULL, no aiTrades key,
--    score and reasons are exactly those of 0505 (db/test/notice-ai-reco.test.ts compares them).
-- 2. app._reco_summaries / app.tender_recommendations / app.tender_recommendation_similar restated from 0505 with
--    ai_read (status, readAtLocal, ia; NULL while off) and the "Lu par l'IA" filter (p_ai_only). Return types change:
--    dropped and created again, grants restated.
--    The 8-argument app.tender_recommendations stays as a thin wrapper (same rows, no ai_read): the M1 / M2 e-mails
--    call it and are not touched.
-- 3. app.marches_reco_digest restated from 0180: while the switch is on, each pick gains ia, readAtLocal ("lu le …")
--    and rereadAtLocal ("relu le …", 0698); off: the very same output as before.
-- Every read of a reading goes through app._notice_ai_current (0697): only the reading of the notice's CURRENT text
-- (source hash) counts (Fable review S3). The hash is computed per notice only while the switch is on.
-- The M1 e-mail (0204 / 0406 / 0507) is not touched: it reads the score through app._reco_score, which reads no AI
-- data while the switch is off.

-- ---------------------------------------------------------------------------------------------
-- 1. The score
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._reco_score(p_notices uuid[], p_reasons boolean DEFAULT true)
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
    v_dom_stem text[]; v_stop_norm text[]; v_stop_re text;
    v_dom_one text[]; v_dom_phr text[]; v_dom_phr_re text; v_stop_one text[]; v_stop_phr_re text;
    v_exc_one text[]; v_exc_phr_re text; v_zon_one text[]; v_zon_phr_re text;
    v_neutral numeric; v_cap_contre text; v_cap_partiel text; v_cap_inconnu text;
    v_exc_norm text[]; v_exc_raw text[]; v_exc_re text;
    v_zon_label text[]; v_zon_norm text[]; v_zon_raw text[]; v_zon_re text;
    v_q_id uuid[]; v_q_sec text[]; v_q_cod text[]; v_q_sec_raw text[]; v_q_cod_raw text[]; v_q_class text[]; v_q_exp date[];
    v_q_cls text[];
    v_blocked bigint; v_to_set_up bigint; v_headroom bigint;
    v_tpl_nature text[]; v_tpl_doc text[]; v_tpl_best date[];
    v_open_day date[]; v_open_notice uuid[];
    v_followed uuid[];
    v_hist jsonb;
    -- 0699: the tender agent (switch marches_veille): the company's trades, NULL while off or none chosen.
    v_ai_on boolean := app._marches_veille_on(c);
    v_trades text[];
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
    v_trades := CASE WHEN v_ai_on AND v_has AND cardinality(pr.trades) > 0 THEN pr.trades END;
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
    -- 0505: single words as stems (array overlap with the stored stems), phrases as a pattern: the same hits.
    v_exc_one := ARRAY(SELECT DISTINCT app._reco_stem(u.nrm) FROM unnest(v_exc_norm) u (nrm) WHERE u.nrm <> '' AND strpos(u.nrm, ' ') = 0);
    v_exc_phr_re := app._reco_pattern(ARRAY(SELECT u.nrm FROM unnest(v_exc_norm) u (nrm) WHERE strpos(u.nrm, ' ') > 0));
    v_zon_one := ARRAY(SELECT DISTINCT app._reco_stem(u.nrm) FROM unnest(v_zon_norm) u (nrm) WHERE u.nrm <> '' AND strpos(u.nrm, ' ') = 0);
    v_zon_phr_re := app._reco_pattern(ARRAY(SELECT u.nrm FROM unnest(v_zon_norm) u (nrm) WHERE strpos(u.nrm, ' ') > 0));
    -- 0505: the stems of the family words (to count distinct words per family)
    -- and the stop-context words (those that are one of the company's own family words left out).
    SELECT array_agg(app._reco_stem(u.nrm) ORDER BY u.i) INTO v_dom_stem
      FROM unnest(v_dom_norm) WITH ORDINALITY u (nrm, i);
    SELECT array_agg(DISTINCT s.nrm) INTO v_stop_norm
      FROM (SELECT app._reco_words(j) AS nrm FROM jsonb_array_elements_text(d -> 'stopContext') j) s
     WHERE s.nrm IS NOT NULL AND NOT (app._reco_stem(s.nrm) = ANY (coalesce(v_dom_stem, '{}')));
    v_stop_re := app._reco_pattern(v_stop_norm);
    -- Single words as stems (matched by array overlap with the stored stems), phrases apart (a pattern).
    v_dom_one := ARRAY(SELECT DISTINCT app._reco_stem(u.nrm) FROM unnest(v_dom_norm) u (nrm) WHERE u.nrm <> '' AND strpos(u.nrm, ' ') = 0);
    v_dom_phr := ARRAY(SELECT DISTINCT app._reco_stem(u.nrm) FROM unnest(v_dom_norm) u (nrm) WHERE strpos(u.nrm, ' ') > 0);
    v_dom_phr_re := app._reco_pattern(v_dom_phr);
    v_stop_one := ARRAY(SELECT DISTINCT app._reco_stem(u.nrm) FROM unnest(v_stop_norm) u (nrm) WHERE strpos(u.nrm, ' ') = 0);
    v_stop_phr_re := app._reco_pattern(ARRAY(SELECT u.nrm FROM unnest(v_stop_norm) u (nrm) WHERE strpos(u.nrm, ' ') > 0));
    v_neutral := (d ->> 'neutralPct')::numeric / 100;
    v_cap_contre := d -> 'tierCaps' ->> 'motsContre';
    v_cap_partiel := d -> 'tierCaps' ->> 'motsPartiel';
    v_cap_inconnu := d -> 'tierCaps' ->> 'motsInconnu';

    -- Certificates (0505: sector, code and class normalised as the notice's items).
    SELECT array_agg(q.id ORDER BY q.created_at, q.id), array_agg(app._reco_qual_sector(q.sector_code) ORDER BY q.created_at, q.id),
           array_agg(app._reco_qual_code(q.sector_code, q.qualification_code) ORDER BY q.created_at, q.id),
           array_agg(q.sector_code ORDER BY q.created_at, q.id), array_agg(q.qualification_code ORDER BY q.created_at, q.id),
           array_agg(q.class ORDER BY q.created_at, q.id), array_agg(q.expires_on ORDER BY q.created_at, q.id),
           array_agg(app._reco_qual_class(q.class) ORDER BY q.created_at, q.id)
      INTO v_q_id, v_q_sec, v_q_cod, v_q_sec_raw, v_q_cod_raw, v_q_class, v_q_exp, v_q_cls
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
               -- 0505: the notice's own qualification items (the lots' items are joined in qm, set-based).
               x.qualification_text IS NOT NULL AS has_nqual,
               CASE WHEN v_q_id IS NOT NULL THEN x.reco_qual_items END AS qi,
               -- the lots' items (a multi-lot notice often states them per lot only); a lot with a text counts as
               -- a text even when nothing could be read in it
               lq.notice_id IS NOT NULL AS has_lqual,
               CASE WHEN v_q_id IS NOT NULL THEN lq.items END AS li,
               h.dh AS dom_hit,
               CASE WHEN v_exc_re IS NOT NULL AND x.reco_object_words IS NOT NULL
                    THEN coalesce(x.reco_object_stems && v_exc_one, false) OR coalesce((' ' || x.reco_object_words || ' ') ~ v_exc_phr_re, false) END AS exc_hit,
               -- 0505: whether the portal's domains hold a family word (only when a family word hit); when they do
               -- not, the family stems found and a stop-context word in the object or the domains (the rest of
               -- the rule needs them only then: most real hits are settled by the domains, and this pass stays cheap).
               x.reco_domain_words IS NOT NULL AS has_ad,
               h.ad AS ad_agree,
               CASE WHEN h.dh AND NOT h.ad
                    THEN ARRAY(SELECT y.st FROM unnest(x.reco_object_stems) y (st) WHERE y.st = ANY (v_dom_one)
                               UNION SELECT y.ph FROM unnest(v_dom_phr) y (ph) WHERE app._reco_hit(x.reco_object_words, y.ph)) END AS dom_hits,
               CASE WHEN h.dh AND NOT h.ad
                    THEN coalesce(x.reco_object_stems && v_stop_one, false) OR coalesce(x.reco_domain_stems && v_stop_one, false)
                         OR coalesce((' ' || x.reco_object_words || ' ') ~ v_stop_phr_re, false)
                         OR coalesce((' ' || x.reco_domain_words || ' ') ~ v_stop_phr_re, false) END AS stop_hit,
               CASE WHEN v_zon_re IS NOT NULL AND x.reco_place_words IS NOT NULL
                    THEN coalesce(x.reco_place_stems && v_zon_one, false) OR coalesce((' ' || x.reco_place_words || ' ') ~ v_zon_phr_re, false) END AS zon_hit,
               CASE WHEN v_fbw_id IS NOT NULL THEN x.reco_object_sig END AS sig,
               CASE WHEN v_fb_loin THEN x.reco_place_words END AS praw,
               (x.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date AS dday,
               (coalesce(x.submission_deadline, v_now) AT TIME ZONE 'Africa/Casablanca')::date AS pday,
               x.id = ANY (v_followed) AS followed,
               -- 0699: the AI trade codes of the notice / its lots that are among the company's trades ('code|lot'),
               -- from the stored reading (kept to the notice's current text by the 0696 trigger). NULL while off.
               CASE WHEN v_trades IS NOT NULL THEN
                 (SELECT array_agg(DISTINCT (i.e ->> 'code') || '|' || coalesce(i.e ->> 'lotNo', '-'))
                    FROM app._notice_ai_current(x.id) ai CROSS JOIN LATERAL jsonb_array_elements(ai.items) i (e)
                   WHERE ai.status IN ('lu', 'tronque') AND i.e ->> 'kind' = 'trade'
                     AND i.e ->> 'code' = ANY (v_trades)) END AS ai_tr,
               CASE WHEN x.estimate_centimes IS NULL THEN NULL WHEN x.estimate_centimes < v_b0 THEN 'b0' WHEN x.estimate_centimes < v_b1 THEN 'b1'
                    WHEN x.estimate_centimes < v_b2 THEN 'b2' WHEN x.estimate_centimes < v_b3 THEN 'b3' ELSE 'b4' END AS band
          FROM (SELECT DISTINCT u.id FROM unnest(p_notices) u (id)) u
          JOIN public.tender_notices x ON x.id = u.id
          LEFT JOIN (SELECT l.notice_id, array_agg(DISTINCT i.v) FILTER (WHERE i.v IS NOT NULL) AS items
                       FROM public.tender_notice_lots l
                       LEFT JOIN LATERAL unnest(l.reco_qual_items) i (v) ON true
                      WHERE l.qualification_text IS NOT NULL AND l.notice_id IN (SELECT unnest(p_notices))
                      GROUP BY l.notice_id) lq ON lq.notice_id = x.id
          -- a family word in the object (stems overlap, or a phrase); then in the portal's domains
          CROSS JOIN LATERAL (SELECT y.dh, CASE WHEN y.dh THEN coalesce(x.reco_domain_stems && v_dom_one, false)
                                                               OR coalesce((' ' || x.reco_domain_words || ' ') ~ v_dom_phr_re, false) END AS ad
                                FROM (SELECT CASE WHEN v_dom_re IS NOT NULL
                                                  THEN coalesce(x.reco_object_stems && v_dom_one, false)
                                                       OR coalesce((' ' || x.reco_object_words || ' ') ~ v_dom_phr_re, false) END AS dh) y) h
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
               (q.exp IS NOT NULL AND q.exp < q.pday) AS q_halved,
               CASE WHEN q.mt <> 'aucun' THEN q.asked END AS q_asked_class,
               CASE WHEN q.mt <> 'aucun' AND q.asked IS NOT NULL AND q.ours IS NOT NULL THEN q.asked = q.ours END AS q_class_same
          -- 0505: the items parsed from the notice's and its lots' texts (app._reco_qual_items) against each
          -- certificate: its code among the items' codes -> secteur_et_code; its sector among the items' sectors
          -- -> secteur. One empty item per notice so a notice without any readable item still gets 'aucun'.
          FROM (SELECT n.id, n.pday, u.sec_raw, u.cod_raw, u.cls, u.exp, u.qid, u.ncls AS ours, it.cls AS asked,
                       CASE WHEN u.cod IS NOT NULL AND it.cod = u.cod THEN 'secteur_et_code'
                            WHEN u.sec IS NOT NULL AND it.sec = u.sec THEN 'secteur'
                            ELSE 'aucun' END AS mt
                  FROM n
                  CROSS JOIN LATERAL (SELECT nullif(split_part(y.i, '|', 1), '') AS sec, nullif(split_part(y.i, '|', 2), '') AS cod,
                                             nullif(split_part(y.i, '|', 3), '') AS cls
                                        FROM unnest(coalesce(n.qi, '{}') || coalesce(n.li, '{}') || '{||}'::text[]) y (i)) it
                  CROSS JOIN unnest(v_q_id, v_q_sec, v_q_cod, v_q_sec_raw, v_q_cod_raw, v_q_class, v_q_exp, v_q_cls)
                       u (qid, sec, cod, sec_raw, cod_raw, cls, exp, ncls)
                 WHERE (n.has_nqual OR n.has_lqual) AND v_q_id IS NOT NULL) q
         ORDER BY q.id,
                  (CASE q.mt WHEN 'secteur_et_code' THEN 2 WHEN 'secteur' THEN 1 ELSE 0 END)
                  * (CASE WHEN q.exp IS NOT NULL AND q.exp < q.pday THEN 1 ELSE 2 END) DESC,
                  (CASE q.mt WHEN 'secteur_et_code' THEN 2 WHEN 'secteur' THEN 1 ELSE 0 END) DESC,
                  (q.asked IS NOT NULL AND q.asked = q.ours) DESC, (q.asked IS NOT NULL) DESC,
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
        SELECT n.*, n.dday - v_today AS days_left, (n.has_nqual OR n.has_lqual) AS has_qual,
               coalesce(fa.liked, 0) AS fb_liked, coalesce(fa.hidden, 0) AS fb_hidden, fa.hreasons AS fb_reasons, fa.example AS fb_example,
               qm.q_sec_raw, qm.q_cod_raw, qm.q_class, qm.q_exp, qm.q_match, qm.q_halved, qm.q_asked_class, qm.q_class_same,
               -- 0505: the most distinct words found in one family; a phrase (two words or more) found.
               CASE WHEN n.dom_hits IS NOT NULL THEN
                      (SELECT max(z.k) FROM (SELECT count(DISTINCT u.st)::int AS k FROM unnest(v_dom_label, v_dom_stem) u (lbl, st)
                                              WHERE u.st = ANY (n.dom_hits) GROUP BY u.lbl) z) END AS fam_max,
               CASE WHEN n.dom_hits IS NOT NULL THEN coalesce((SELECT bool_or(strpos(h, ' ') > 0) FROM unnest(n.dom_hits) h), false) ELSE false END AS phrase_hit,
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
                    WHEN coalesce((a.h_all ->> 1)::int, 0) >= v_hist_min THEN 'tout' END AS h_seg,
               -- 0505: how the trade words are supported (NULL: no family word in the object).
               -- 0699: no family word found, but an AI trade of the notice (or a lot) is one of the company's trades.
               CASE WHEN NOT coalesce(a.dom_hit, false) THEN CASE WHEN cardinality(a.ai_tr) > 0 THEN 'ia_metier' END
                    WHEN a.ad_agree THEN 'domaines_portail'
                    WHEN a.stop_hit THEN 'contexte'
                    WHEN a.fam_max >= 2 THEN 'plusieurs_mots'
                    WHEN a.phrase_hit THEN 'expression'
                    ELSE 'seul_mot' END AS m_support
          FROM a
      ),
      e AS MATERIALIZED (
        SELECT b.*,
               CASE b.h_seg WHEN 'nature_bande' THEN b.h_nb WHEN 'nature' THEN b.h_n ELSE b.h_all END AS h_used,
               -- 0505: in context -> 1; one word alone -> 0,5; a stop-context word, the domains not agreeing -> 0
               -- (domains known, or a single word) else 0,5. 0699: ia_metier counts like seul_mot (0,5, the ELSE), so the
               -- 0505 tier cap holds the notice at "à étudier" at most; exclusions still set it aside.
               CASE WHEN b.u_mots IS NULL THEN
                      CASE WHEN b.m_support IS NULL THEN 0
                           WHEN b.m_support IN ('domaines_portail', 'plusieurs_mots', 'expression') THEN 1
                           WHEN b.m_support = 'contexte' THEN CASE WHEN b.has_ad OR NOT (b.fam_max >= 2 OR b.phrase_hit) THEN 0 ELSE 0.5 END
                           ELSE 0.5 END END::numeric AS v_mots,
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
               -- 0505: the weight unknown because the notice lacks the data (counted at the neutral value).
               (CASE WHEN f.u_mots = 'avis' THEN w_mots * m_mots ELSE 0 END
                + CASE WHEN f.u_qual = 'avis' THEN w_qual * m_qual ELSE 0 END
                + CASE WHEN f.u_zone = 'avis' THEN w_zone * m_zone ELSE 0 END
                + CASE WHEN f.u_taille = 'avis' THEN w_taille * m_taille ELSE 0 END
                + CASE WHEN f.u_charge = 'avis' THEN w_charge * m_charge ELSE 0 END
                + CASE WHEN f.u_caution = 'avis' THEN w_caution * m_caution ELSE 0 END
                + CASE WHEN f.u_papiers = 'avis' THEN w_papiers * m_papiers ELSE 0 END)::int AS aw,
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
               (v_has AND v_total > 0 AND g.kw > 0 AND g.kw * 100 >= v_rank_pct * v_total) AS rankable,
               -- 0505: the tier cap of the trade criterion (the company has families and counts the criterion).
               CASE WHEN v_dom_re IS NULL OR w_mots = 0 THEN NULL
                    WHEN g.v_mots IS NULL THEN v_cap_inconnu
                    WHEN g.v_mots <= 0 THEN v_cap_contre
                    WHEN g.v_mots < 1 THEN v_cap_partiel END AS cap
          FROM g
      ),
      s0 AS (
        SELECT h.*,
               CASE WHEN h.followed THEN 'suivi' WHEN h.sa_any THEN 'ecarte_auto' WHEN NOT h.rankable THEN 'profil_incomplet' ELSE 'classe' END AS st,
               -- 0505: unknown-on-the-notice weight at the neutral value (sparse notices pulled to the middle).
               CASE WHEN NOT h.sa_any OR h.followed THEN CASE WHEN h.rankable THEN
                      round(100 * (h.sv + v_neutral * h.aw) / (h.kw + h.aw))::int END END AS sc_raw
          FROM h
      ),
      s AS (
        SELECT s0.*,
               -- 0505: the cap lowers the score to just under the capped tier's floor (badge and order agree).
               CASE WHEN s0.sc_raw IS NULL THEN NULL
                    WHEN s0.cap = 'faible' THEN least(s0.sc_raw, v_tier_mid - 1)
                    WHEN s0.cap = 'a_etudier' THEN least(s0.sc_raw, v_tier_hi - 1)
                    ELSE s0.sc_raw END AS sc,
               CASE WHEN s0.sc_raw IS NOT NULL AND ((s0.cap = 'faible' AND s0.sc_raw >= v_tier_mid) OR (s0.cap = 'a_etudier' AND s0.sc_raw >= v_tier_hi))
                    THEN s0.cap END AS capped
          FROM s0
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
                 (SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_exc_norm, v_exc_raw) u (nrm, raw) WHERE app._reco_has(xr.reco_object_stems, xr.reco_object_words, u.nrm)),
                 '[]'::jsonb))) END,
               CASE WHEN s.sa_taille THEN app._reco_aside('hors_taille', jsonb_build_object(
                 'estimateCentimes', s.est, 'minCentimes', v_min, 'maxCentimes', v_max)) END], NULL)) END,
             CASE WHEN p_reasons THEN jsonb_build_array(
               app._reco_reason('mots', 'mots', s.v_mots, m_mots, w_mots, s.u_mots, jsonb_build_object(
                 'families', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.lbl)) FROM unnest(v_dom_label, v_dom_norm) u (lbl, nrm)
                                        WHERE app._reco_has(xr.reco_object_stems, xr.reco_object_words, u.nrm)), '[]'::jsonb),
                 'words', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_dom_norm, v_dom_raw) u (nrm, raw)
                                     WHERE app._reco_has(xr.reco_object_stems, xr.reco_object_words, u.nrm)), '[]'::jsonb),
                 -- 0505: why the words count (domaines_portail | plusieurs_mots | expression | seul_mot | contexte),
                 -- the stop-context words found (object or domains), the tier cap applied.
                 'matches', coalesce((SELECT jsonb_agg(jsonb_build_object('family', z.lbl, 'words', z.ws) ORDER BY z.pos)
                                        FROM (SELECT u.lbl, min(u.i) AS pos, to_jsonb(array_agg(DISTINCT u.raw)) AS ws
                                                FROM unnest(v_dom_label, v_dom_norm, v_dom_raw) WITH ORDINALITY u (lbl, nrm, raw, i)
                                               WHERE app._reco_has(xr.reco_object_stems, xr.reco_object_words, u.nrm) GROUP BY u.lbl) z), '[]'::jsonb),
                 'support', CASE WHEN s.u_mots IS NULL THEN s.m_support END,
                 'contextWords', CASE WHEN s.u_mots IS NULL AND s.m_support = 'contexte' THEN coalesce(
                   (SELECT to_jsonb(array_agg(DISTINCT u.nrm ORDER BY u.nrm)) FROM unnest(v_stop_norm) u (nrm)
                     WHERE app._reco_has(xr.reco_object_stems, xr.reco_object_words, u.nrm) OR app._reco_has(xr.reco_domain_stems, xr.reco_domain_words, u.nrm)),
                   '[]'::jsonb) ELSE '[]'::jsonb END,
                 'capsTier', s.capped)
                 -- 0699: the AI trades among the company's trades, only while the switch is on (absent otherwise).
                 || CASE WHEN v_ai_on THEN jsonb_build_object('aiTrades', coalesce(
                      (SELECT jsonb_agg(jsonb_build_object('code', split_part(t.v, '|', 1),
                                                           'lotNo', CASE WHEN split_part(t.v, '|', 2) = '-' THEN NULL ELSE split_part(t.v, '|', 2)::int END)
                                        ORDER BY t.v) FROM unnest(s.ai_tr) t (v)), '[]'::jsonb)) ELSE '{}'::jsonb END),
               app._reco_reason(CASE WHEN s.u_qual IS NULL AND s.q_halved AND s.q_match <> 'aucun' THEN 'certificat_expire_avant' ELSE 'qualification' END,
                 'qualification', s.v_qual, m_qual, w_qual, s.u_qual, jsonb_build_object(
                 'match', CASE WHEN s.u_qual IS NULL THEN s.q_match END,
                 'sectorCode', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_sec_raw END,
                 'qualificationCode', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_cod_raw END,
                 'ourClass', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN s.q_class END,
                 -- 0505: the class the notice asks for the matched item (upper case as printed) and the flag
                 -- same / different (null when either is unknown). Shown only: the points never depend on it.
                 'askedClass', CASE WHEN s.u_qual IS NULL THEN upper(s.q_asked_class) END,
                 'classSame', CASE WHEN s.u_qual IS NULL THEN s.q_class_same END,
                 'askedText', left(coalesce(xr.qualification_text,
                                            (SELECT l.qualification_text FROM public.tender_notice_lots l
                                              WHERE l.notice_id = s.id AND l.qualification_text IS NOT NULL ORDER BY l.lot_no LIMIT 1)), 300),
                 'certificateExpiresOn', CASE WHEN s.u_qual IS NULL AND s.q_match <> 'aucun' THEN to_char(s.q_exp, 'YYYY-MM-DD') END)),
               app._reco_reason('zone', 'zone', s.v_zone, m_zone, w_zone, s.u_zone, jsonb_build_object(
                 'zones', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.lbl)) FROM unnest(v_zon_label, v_zon_norm) u (lbl, nrm)
                                     WHERE app._reco_has(xr.reco_place_stems, xr.reco_place_words, u.nrm)), '[]'::jsonb),
                 'words', coalesce((SELECT to_jsonb(array_agg(DISTINCT u.raw)) FROM unnest(v_zon_norm, v_zon_raw) u (nrm, raw)
                                     WHERE app._reco_has(xr.reco_place_stems, xr.reco_place_words, u.nrm)), '[]'::jsonb),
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

-- ---------------------------------------------------------------------------------------------
-- 2. The feed (restated from 0505: ai_read in the summaries; "Lu par l'IA" filter)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app.tender_recommendation_similar(uuid);
DROP FUNCTION app.tender_recommendations(text, text, text[], boolean, boolean, uuid, integer, integer);
DROP FUNCTION app._reco_summaries(uuid[]);

CREATE FUNCTION app._reco_summaries(p_notices uuid[])
  RETURNS TABLE (notice_id uuid, status text, tier text, score integer, confidence text, known_pct integer, top_reasons jsonb,
                 set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean,
                 matched_words jsonb, ai_read jsonb)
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
    v_ai_on boolean := app._marches_veille_on(app.current_company_id());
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
             x.first_seen_at > v_prev,
             -- 0505: the trade words found in the object (the mots reason's words), for the card's trade line.
             coalesce((SELECT y.e -> 'data' -> 'words' FROM jsonb_array_elements(f.reasons) y (e) WHERE y.e ->> 'criterion' = 'mots'), '[]'::jsonb),
             -- 0699: what the shared reader did (NULL while marches_veille is off): status, when, and ia = lifted by an AI trade.
             CASE WHEN v_ai_on THEN jsonb_build_object(
               'status', CASE WHEN ai.status IS NULL OR ai.status = 'echec' THEN 'pas_lu' ELSE ai.status END,
               'readAtLocal', CASE WHEN ai.status IS NOT NULL AND ai.status <> 'echec' THEN app.casablanca_local(ai.read_at) END,
               'ia', coalesce((SELECT y.e -> 'data' ->> 'support' = 'ia_metier' FROM jsonb_array_elements(f.reasons) y (e) WHERE y.e ->> 'criterion' = 'mots'), false)) END
        FROM app._reco_score(p_notices, true) f
        JOIN public.tender_notices x ON x.id = f.notice_id
        LEFT JOIN public.tender_notice_marks m ON m.company_id = c AND m.notice_id = f.notice_id
        LEFT JOIN LATERAL (SELECT z.status, z.read_at FROM app._notice_ai_current(f.notice_id) z WHERE v_ai_on) ai ON true;
  END
  $$;

CREATE FUNCTION app.tender_recommendations(p_scope text, p_sort text, p_natures text[], p_new_only boolean, p_due_week boolean,
                                           p_alert uuid, p_ai_only boolean, p_limit integer, p_offset integer)
  RETURNS TABLE (notice_id uuid, rn integer, status text, tier text, score integer, confidence text, known_pct integer,
                 top_reasons jsonb, set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean, total bigint,
                 matched_words jsonb, ai_read jsonb)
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
    v_feed_tiers text[] := ARRAY(SELECT jsonb_array_elements_text(app._reco_defaults() -> 'feedTiers'));
    v_ai_trades text[];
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
    -- 0699: "Lu par l'IA" = the notices the shared reader tagged with one of the company's trades (switch on only;
    -- with the switch off the filter keeps nothing).
    IF coalesce(p_ai_only, false) THEN
      v_ai_trades := CASE WHEN app._marches_veille_on(c) THEN (SELECT p.trades FROM public.tender_reco_profiles p WHERE p.company_id = c) END;
      IF v_ai_trades IS NULL OR cardinality(v_ai_trades) = 0 THEN
        RETURN;
      END IF;
    END IF;
    -- The candidates of the scope, narrowed by the filters before any scoring.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_ids
      FROM unnest(app._reco_candidates(p_scope)) u (id)
      JOIN public.tender_notices x ON x.id = u.id
     WHERE (cardinality(coalesce(p_natures, '{}')) = 0 OR x.nature = ANY (p_natures))
       AND (NOT coalesce(p_new_only, false) OR x.first_seen_at > v_prev)
       AND (NOT coalesce(p_due_week, false)
            OR (x.submission_deadline > v_now AND (x.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - v_today <= 7))
       AND (p_alert IS NULL OR x.id = ANY (v_alert_ids))
       AND (v_ai_trades IS NULL OR EXISTS (SELECT 1 FROM app._notice_ai_current(x.id) ai CROSS JOIN LATERAL jsonb_array_elements(ai.items) i (e)
                                            WHERE ai.status IN ('lu', 'tronque') AND i.e ->> 'kind' = 'trade'
                                              AND i.e ->> 'code' = ANY (v_ai_trades)));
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
                     -- 0505: the feed lists the tiers of feedTiers only (faible stays in Avis publiés).
                     WHEN 'pour_vous' THEN s.status = 'classe' AND s.tier = ANY (v_feed_tiers)
                     WHEN 'semaine' THEN s.status = 'classe' AND s.tier = ANY (v_feed_tiers)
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
             f.match_count, f.criteria_count, f.is_new, v_total, f.matched_words, f.ai_read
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
                 shared_words text[], matched_words jsonb, ai_read jsonb)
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
             o.match_count, o.criteria_count, o.is_new, o.shared, o.matched_words, o.ai_read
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

-- ---------------------------------------------------------------------------------------------
-- 3. The Accueil tile (restated from 0180: ia / readAtLocal / rereadAtLocal on the picks, switch on only)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.marches_reco_digest() RETURNS jsonb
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
    v_ids uuid[];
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
      -- 0699: with the tender agent on, each pick says whether an AI trade lifted it, and when the portal page was read.
      IF app._marches_veille_on(c) AND jsonb_array_length(v_picks) > 0 THEN
        v_ids := ARRAY(SELECT (p ->> 'noticeId')::uuid FROM jsonb_array_elements(v_picks) p);
        SELECT jsonb_agg(p.e || jsonb_build_object(
                 'ia', coalesce((SELECT y.e -> 'data' ->> 'support' = 'ia_metier' FROM jsonb_array_elements(f.reasons) y (e)
                                  WHERE y.e ->> 'criterion' = 'mots'), false),
                 'readAtLocal', app.casablanca_local(x.read_at), 'rereadAtLocal', app.casablanca_local(x.reread_at)) ORDER BY p.i)
          INTO v_picks
          FROM jsonb_array_elements(v_picks) WITH ORDINALITY p (e, i)
          JOIN public.tender_notices x ON x.id = (p.e ->> 'noticeId')::uuid
          LEFT JOIN app._reco_score(v_ids, true) f ON f.notice_id = x.id;
      END IF;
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
-- The 8-argument feed kept for its callers (the M1 / M2 e-mails of 0204 / 0406 / 0507, the older tests): the same rows
-- without ai_read and without the AI filter. Same rights (the 9-argument function checks tenders.view).
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tender_recommendations(p_scope text, p_sort text, p_natures text[], p_new_only boolean, p_due_week boolean,
                                           p_alert uuid, p_limit integer, p_offset integer)
  RETURNS TABLE (notice_id uuid, rn integer, status text, tier text, score integer, confidence text, known_pct integer,
                 top_reasons jsonb, set_aside jsonb, mark jsonb, match_count integer, criteria_count integer, is_new boolean, total bigint,
                 matched_words jsonb)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT r.notice_id, r.rn, r.status, r.tier, r.score, r.confidence, r.known_pct, r.top_reasons, r.set_aside, r.mark,
           r.match_count, r.criteria_count, r.is_new, r.total, r.matched_words
      FROM app.tender_recommendations(p_scope, p_sort, p_natures, p_new_only, p_due_week, p_alert, false, p_limit, p_offset) r
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants (as 0505)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  EXECUTE 'ALTER FUNCTION app._reco_summaries(uuid[]) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._reco_summaries(uuid[]) FROM PUBLIC';
  FOREACH f IN ARRAY ARRAY[
    'app.tender_recommendations(text, text, text[], boolean, boolean, uuid, boolean, integer, integer)',
    'app.tender_recommendations(text, text, text[], boolean, boolean, uuid, integer, integer)',
    'app.tender_recommendation_similar(uuid)'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
