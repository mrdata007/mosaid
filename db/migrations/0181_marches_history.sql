-- 0181: Marchés recommendations, slice R3 — old results, win / loss patterns, price position (plan
-- docs/superpowers/plans/2026-11-19-marches-recommendations.md §3.3 "0181"). REVIEW STOP: prices shown,
-- who reads them (Q3: everyone with tenders.view, as the bid lines), HT / TTC basis (Q4: TTC unless said).
--
-- 1. tender_history_entries: the company's old results typed one by one or pasted from a spreadsheet
--    (decided on, nature, procedure, reference, public body and its type, place, object, estimate, our
--    amount, the winner's amount, their basis ht | ttc, result gagne | perdu, our rank, note). No
--    person's name column. Company wall, RLS (tenders.view), SELECT only for app_user, audited.
--    app.tender_history_save_once (client_events kind tender_history_save; result = the entry id),
--    app.tender_history_import_once (kind tender_history_import, <= 500 rows, all or nothing; result =
--    the imported count, coded as 00000000-0000-4000-8000-<count, 12 digits>), app.tender_history_delete (audited
--    delete).
-- 2. app._reco_results restated (DROP + CREATE: one column more, amounts_basis): the company's tenders at
--    gagne / perdu (our amount = the bid TTC, the winner's amount as typed = TTC per Q4) UNION ALL the
--    old results. app._reco_score (0180) reads it unchanged: old results now count in the historique
--    criterion; 0182 does not touch it.
-- 3. app.marches_patterns() (tenders.view): win / loss per cut — nature × amount band, buyer type, trade
--    family (the company's domaine words on the object), zone (its zone words on the place), procedure;
--    ratePct null under 5 decided; dismissReasons = the company's masque marks per reason.
-- 4. app.marches_price_position() (tenders.view): lost results with our amount and the winner's (> 0):
--    gap = (ours − winner) / winner in %, one decimal (within one row: the basis cancels). Per cut (trade
--    family, nature × band, buyer type): n, median / min / max (null under 3 rows). The % of the estimate
--    (TTC) on TTC rows with an estimate only; the HT rows among the lost-with-both-amounts are counted in
--    notComparable. A win never enters. Rows listed newest first (<= 200).
--
-- Error codes: forbidden_role, not_member, not_found, invalid_event.

-- ---------------------------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.tender_history_entries (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id              uuid NOT NULL REFERENCES public.companies (id),
  decided_on              date NOT NULL CHECK (decided_on >= DATE '2000-01-01'),
  nature                  text NOT NULL CHECK (nature IN ('travaux', 'fournitures', 'services')),
  procedure               text CHECK (procedure IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre')),
  reference               text CHECK (reference IS NULL OR (reference = btrim(reference) AND length(reference) BETWEEN 1 AND 120)),
  buyer_name              text NOT NULL CHECK (buyer_name = btrim(buyer_name) AND length(buyer_name) BETWEEN 1 AND 200),
  buyer_type              text CHECK (buyer_type IN ('etat', 'collectivite', 'etablissement_public', 'autre')),
  place                   text CHECK (place IS NULL OR (place = btrim(place) AND length(place) BETWEEN 1 AND 200)),
  object                  text NOT NULL CHECK (object = btrim(object) AND length(object) BETWEEN 1 AND 2000),
  estimate_centimes       bigint CHECK (estimate_centimes BETWEEN 0 AND 100000000000000),
  our_amount_centimes     bigint CHECK (our_amount_centimes BETWEEN 0 AND 100000000000000),
  winning_amount_centimes bigint CHECK (winning_amount_centimes BETWEEN 0 AND 100000000000000),
  amounts_basis           text NOT NULL DEFAULT 'ttc' CHECK (amounts_basis IN ('ht', 'ttc')),
  result                  text NOT NULL CHECK (result IN ('gagne', 'perdu')),
  our_rank                integer CHECK (our_rank BETWEEN 1 AND 999),
  note                    text CHECK (note IS NULL OR (note = btrim(note) AND length(note) BETWEEN 1 AND 500)),
  import_batch_id         uuid,
  created_by              uuid NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK (result <> 'gagne' OR our_rank IS NULL OR our_rank = 1),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX tender_history_entries_company_idx ON public.tender_history_entries (company_id, decided_on DESC);
CREATE INDEX tender_history_entries_batch_idx ON public.tender_history_entries (company_id, import_batch_id) WHERE import_batch_id IS NOT NULL;

ALTER TABLE public.tender_history_entries OWNER TO app_owner;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.tender_history_entries
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
ALTER TABLE public.tender_history_entries ENABLE ROW LEVEL SECURITY;
CREATE POLICY tender_history_entries_select ON public.tender_history_entries FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
REVOKE ALL ON public.tender_history_entries FROM PUBLIC;
GRANT SELECT ON public.tender_history_entries TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Writes (tenders.manage)
-- ---------------------------------------------------------------------------------------------

-- Internal: one old result's fields checked (keys snake_case, see the header); invalid_event otherwise.
-- Returns the row to write (id / company / created_* not set).
CREATE FUNCTION app._history_fields(p jsonb) RETURNS public.tender_history_entries
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.tender_history_entries%ROWTYPE;
    k text;
  BEGIN
    PERFORM app._json_keys(p, ARRAY['decided_on', 'nature', 'procedure', 'reference', 'buyer_name', 'buyer_type', 'place', 'object',
                                    'estimate_centimes', 'our_amount_centimes', 'winning_amount_centimes', 'amounts_basis', 'result',
                                    'our_rank', 'note']);
    -- text fields: string or null (absent = null)
    FOREACH k IN ARRAY ARRAY['decided_on', 'nature', 'procedure', 'reference', 'buyer_name', 'buyer_type', 'place', 'object', 'amounts_basis',
                             'result', 'note'] LOOP
      IF jsonb_typeof(coalesce(p -> k, 'null'::jsonb)) NOT IN ('null', 'string') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END LOOP;
    IF coalesce(p ->> 'decided_on', '') !~ '^\d{4}-\d{2}-\d{2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      r.decided_on := (p ->> 'decided_on')::date;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    IF r.decided_on > (now() AT TIME ZONE 'Africa/Casablanca')::date OR r.decided_on < DATE '2000-01-01' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    r.nature := p ->> 'nature';
    r.procedure := p ->> 'procedure';
    r.reference := nullif(btrim(p ->> 'reference'), '');
    r.buyer_name := btrim(p ->> 'buyer_name');
    r.buyer_type := p ->> 'buyer_type';
    r.place := nullif(btrim(p ->> 'place'), '');
    r.object := btrim(regexp_replace(p ->> 'object', '\s+', ' ', 'g'));
    r.amounts_basis := coalesce(p ->> 'amounts_basis', 'ttc');
    r.result := p ->> 'result';
    r.note := nullif(btrim(p ->> 'note'), '');
    IF r.nature IS NULL OR r.nature NOT IN ('travaux', 'fournitures', 'services')
       OR (r.procedure IS NOT NULL AND r.procedure NOT IN ('aoo', 'aor', 'concours', 'consultation', 'bon_de_commande', 'autre'))
       OR (r.buyer_type IS NOT NULL AND r.buyer_type NOT IN ('etat', 'collectivite', 'etablissement_public', 'autre'))
       OR r.result IS NULL OR r.result NOT IN ('gagne', 'perdu') OR r.amounts_basis NOT IN ('ht', 'ttc')
       OR coalesce(length(r.buyer_name), 0) NOT BETWEEN 1 AND 200 OR coalesce(length(r.object), 0) NOT BETWEEN 1 AND 2000
       OR length(r.reference) > 120 OR length(r.place) > 200 OR length(r.note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p ? 'estimate_centimes' THEN r.estimate_centimes := app._reco_amount(p, 'estimate_centimes'); END IF;
    IF p ? 'our_amount_centimes' THEN r.our_amount_centimes := app._reco_amount(p, 'our_amount_centimes'); END IF;
    IF p ? 'winning_amount_centimes' THEN r.winning_amount_centimes := app._reco_amount(p, 'winning_amount_centimes'); END IF;
    IF jsonb_typeof(coalesce(p -> 'our_rank', 'null'::jsonb)) <> 'null' THEN
      r.our_rank := app._reco_int(p, 'our_rank', 1, 999);
    END IF;
    IF r.result = 'gagne' AND coalesce(r.our_rank, 1) <> 1 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN r;
  END
  $$;

-- tenders.manage. Creates (p_id NULL) or replaces one old result. Same event -> same id; same event,
-- other content -> invalid_event; another company's / unknown p_id -> not_found.
CREATE FUNCTION app.tender_history_save_once(p_event uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r public.tender_history_entries%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_id, p_fields)::text);
    v := app._event_begin(p_event, 'tender_history_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    r := app._history_fields(p_fields);
    IF p_id IS NULL THEN
      INSERT INTO public.tender_history_entries (company_id, decided_on, nature, procedure, reference, buyer_name, buyer_type, place, object,
                                                 estimate_centimes, our_amount_centimes, winning_amount_centimes, amounts_basis, result,
                                                 our_rank, note, created_by)
      VALUES (c, r.decided_on, r.nature, r.procedure, r.reference, r.buyer_name, r.buyer_type, r.place, r.object, r.estimate_centimes,
              r.our_amount_centimes, r.winning_amount_centimes, r.amounts_basis, r.result, r.our_rank, r.note, app.current_user_id())
      RETURNING id INTO v;
    ELSE
      UPDATE public.tender_history_entries
         SET decided_on = r.decided_on, nature = r.nature, procedure = r.procedure, reference = r.reference, buyer_name = r.buyer_name,
             buyer_type = r.buyer_type, place = r.place, object = r.object, estimate_centimes = r.estimate_centimes,
             our_amount_centimes = r.our_amount_centimes, winning_amount_centimes = r.winning_amount_centimes,
             amounts_basis = r.amounts_basis, result = r.result, our_rank = r.our_rank, note = r.note
       WHERE id = p_id AND company_id = c
       RETURNING id INTO v;
      IF v IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    RETURN app._event_end(p_event, 'tender_history_save', h, v);
  END
  $$;

-- tenders.manage. Pasted rows (1 … 500), all or nothing (one bad row -> invalid_event, nothing written).
-- Same event -> the same count as the first time (kept in the client_events result, coded as the uuid
-- 00000000-0000-4000-8000-<count on 12 digits>: exact even after some rows were deleted); other
-- content -> invalid_event.
CREATE FUNCTION app.tender_history_import_once(p_event uuid, p_rows jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    e jsonb;
    r public.tender_history_entries%ROWTYPE;
    n integer := 0;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(coalesce(p_rows, 'null'::jsonb)::text);
    v := app._event_begin(p_event, 'tender_history_import', h);
    IF v IS NOT NULL THEN
      RETURN right(v::text, 12)::int;
    END IF;
    IF jsonb_typeof(p_rows) IS DISTINCT FROM 'array' OR jsonb_array_length(p_rows) NOT BETWEEN 1 AND 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := gen_random_uuid();
    FOR e IN SELECT y.e FROM jsonb_array_elements(p_rows) WITH ORDINALITY y (e, i) ORDER BY y.i LOOP
      r := app._history_fields(e);
      INSERT INTO public.tender_history_entries (company_id, decided_on, nature, procedure, reference, buyer_name, buyer_type, place, object,
                                                 estimate_centimes, our_amount_centimes, winning_amount_centimes, amounts_basis, result,
                                                 our_rank, note, import_batch_id, created_by)
      VALUES (c, r.decided_on, r.nature, r.procedure, r.reference, r.buyer_name, r.buyer_type, r.place, r.object, r.estimate_centimes,
              r.our_amount_centimes, r.winning_amount_centimes, r.amounts_basis, r.result, r.our_rank, r.note, v, app.current_user_id());
      n := n + 1;
    END LOOP;
    PERFORM app._event_end(p_event, 'tender_history_import', h, ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid);
    RETURN n;
  END
  $$;

-- tenders.manage. Deletes one old result (the audit keeps the row). Unknown -> not_found.
CREATE FUNCTION app.tender_history_delete(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    DELETE FROM public.tender_history_entries x WHERE x.id = p_id AND x.company_id = app.current_company_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Results = tenders + old results (restated from 0180, one column more)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION app._reco_results();
CREATE FUNCTION app._reco_results()
  RETURNS TABLE (source text, id uuid, decided_on date, nature text, procedure text, buyer_type text, place text, object text,
                 estimate bigint, our_amount bigint, winning_amount bigint, amounts_basis text, result text, our_rank integer)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
  BEGIN
    SELECT array_agg(t.id) INTO v_ids FROM public.tenders t WHERE t.company_id = c AND t.stage IN ('gagne', 'perdu');
    RETURN QUERY
      SELECT 'tender'::text, t.id, app._casablanca_day(t.result_at), t.nature, t.procedure, cu.buyer_type, t.place, t.object,
             t.estimate_centimes, nullif(a.ttc_centimes, 0), t.winning_amount_centimes, 'ttc'::text, t.stage, t.our_rank
        FROM public.tenders t
        LEFT JOIN public.customers cu ON cu.company_id = t.company_id AND cu.id = t.buyer_customer_id
        LEFT JOIN app.tender_bid_amounts(coalesce(v_ids, '{}')) a ON a.tender_id = t.id
       WHERE t.company_id = c AND t.id = ANY (coalesce(v_ids, '{}'))
      UNION ALL
      SELECT 'history'::text, x.id, x.decided_on, x.nature, x.procedure, x.buyer_type, x.place, x.object,
             x.estimate_centimes, x.our_amount_centimes, x.winning_amount_centimes, x.amounts_basis, x.result, x.our_rank
        FROM public.tender_history_entries x
       WHERE x.company_id = c;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Analyse (tenders.view)
-- ---------------------------------------------------------------------------------------------

-- Internal: the company's word lists of one kind as (label, pattern) for app._reco_pattern matching.
CREATE FUNCTION app._reco_label_patterns(p_kind text) RETURNS TABLE (label text, pattern text, pos integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT t.label, app._reco_pattern(ARRAY(SELECT app._reco_words(w) FROM unnest(t.words) w)), t.position
      FROM public.tender_reco_terms t
     WHERE t.company_id = (SELECT app.current_company_id()) AND t.kind = p_kind
  $$;

-- Win / loss per cut (see the header). Cuts sorted by decided count, then key.
CREATE FUNCTION app.marches_patterns() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    c := app.current_company_id();
    WITH r AS MATERIALIZED (
      SELECT x.*, ' ' || app._reco_words(x.object) || ' ' AS ow, ' ' || app._reco_words(x.place) || ' ' AS pw
        FROM app._reco_results() x
    ),
    fam AS MATERIALIZED (SELECT * FROM app._reco_label_patterns('domaine')),
    zon AS MATERIALIZED (SELECT * FROM app._reco_label_patterns('zone')),
    keyed AS (
      SELECT 'natureBand' AS cut, r.nature || '|' || coalesce(app._reco_band(r.estimate), 'inconnue') AS key, r.result FROM r
      UNION ALL SELECT 'buyerType', coalesce(r.buyer_type, 'inconnu'), r.result FROM r
      UNION ALL SELECT 'procedure', coalesce(r.procedure, 'inconnue'), r.result FROM r
      UNION ALL
      SELECT 'family', coalesce(f.label, 'autre'), r.result
        FROM r LEFT JOIN LATERAL (SELECT DISTINCT y.label FROM fam y WHERE r.ow ~ y.pattern) f ON true
      UNION ALL
      SELECT 'zone', coalesce(z.label, 'autre'), r.result
        FROM r LEFT JOIN LATERAL (SELECT DISTINCT y.label FROM zon y WHERE r.pw ~ y.pattern) z ON true
    ),
    cuts AS (
      SELECT k.cut, k.key, count(*)::int AS decided, (count(*) FILTER (WHERE k.result = 'gagne'))::int AS won
        FROM keyed k GROUP BY k.cut, k.key
    )
    SELECT jsonb_build_object(
             'total', (SELECT count(*)::int FROM r),
             'won', (SELECT count(*)::int FROM r WHERE r.result = 'gagne'),
             'natureBand', coalesce((SELECT jsonb_agg(app._reco_cut(x.key, x.decided, x.won) ORDER BY x.decided DESC, x.key) FROM cuts x WHERE x.cut = 'natureBand'), '[]'),
             'buyerType', coalesce((SELECT jsonb_agg(app._reco_cut(x.key, x.decided, x.won) ORDER BY x.decided DESC, x.key) FROM cuts x WHERE x.cut = 'buyerType'), '[]'),
             'family', coalesce((SELECT jsonb_agg(app._reco_cut(x.key, x.decided, x.won) ORDER BY x.decided DESC, x.key) FROM cuts x WHERE x.cut = 'family'), '[]'),
             'zone', coalesce((SELECT jsonb_agg(app._reco_cut(x.key, x.decided, x.won) ORDER BY x.decided DESC, x.key) FROM cuts x WHERE x.cut = 'zone'), '[]'),
             'procedure', coalesce((SELECT jsonb_agg(app._reco_cut(x.key, x.decided, x.won) ORDER BY x.decided DESC, x.key) FROM cuts x WHERE x.cut = 'procedure'), '[]'),
             'dismissReasons', coalesce((SELECT jsonb_agg(jsonb_build_object('reason', m.reason, 'count', m.n) ORDER BY m.n DESC, m.reason)
                                           FROM (SELECT mk.reason, count(*)::int AS n FROM public.tender_notice_marks mk
                                                  WHERE mk.company_id = c AND mk.mark = 'masque' AND mk.reason IS NOT NULL
                                                  GROUP BY mk.reason) m), '[]'))
      INTO v;
    RETURN v;
  END
  $$;

-- Internal: one pattern cut; ratePct = round(100 × won / decided), null under historyMin decided.
CREATE FUNCTION app._reco_cut(p_key text, p_decided integer, p_won integer) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('key', p_key, 'decided', p_decided, 'won', p_won, 'lost', p_decided - p_won,
                              'ratePct', CASE WHEN p_decided >= (app._reco_defaults() ->> 'historyMin')::int
                                              THEN round(100.0 * p_won / p_decided)::int END)
  $$;

-- Internal: one price cut; median / min / max of the gaps (one decimal), null under 3 rows.
CREATE FUNCTION app._reco_price_cut(p_key text, p_gaps numeric[]) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
             'key', p_key, 'n', cardinality(p_gaps),
             'medianGapPct', CASE WHEN cardinality(p_gaps) >= 3
                                  THEN (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY g)::numeric, 1) FROM unnest(p_gaps) g) END,
             'minGapPct', CASE WHEN cardinality(p_gaps) >= 3 THEN (SELECT round(min(g), 1) FROM unnest(p_gaps) g) END,
             'maxGapPct', CASE WHEN cardinality(p_gaps) >= 3 THEN (SELECT round(max(g), 1) FROM unnest(p_gaps) g) END)
  $$;

-- Our price against the winner's (see the header).
CREATE FUNCTION app.marches_price_position() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    WITH r AS MATERIALIZED (
      SELECT x.*, 100.0 * (x.our_amount - x.winning_amount) / nullif(x.winning_amount, 0) AS gap, ' ' || app._reco_words(x.object) || ' ' AS ow
        FROM app._reco_results() x
       WHERE x.result = 'perdu' AND x.our_amount > 0 AND x.winning_amount > 0
    ),
    fam AS MATERIALIZED (SELECT * FROM app._reco_label_patterns('domaine')),
    keyed AS (
      SELECT 'family' AS cut, coalesce(f.label, 'autre') AS key, r.gap
        FROM r LEFT JOIN LATERAL (SELECT DISTINCT y.label FROM fam y WHERE r.ow ~ y.pattern) f ON true
      UNION ALL SELECT 'natureBand', r.nature || '|' || coalesce(app._reco_band(r.estimate), 'inconnue'), r.gap FROM r
      UNION ALL SELECT 'buyerType', coalesce(r.buyer_type, 'inconnu'), r.gap FROM r
    ),
    cuts AS (SELECT k.cut, k.key, array_agg(k.gap) AS gaps FROM keyed k GROUP BY k.cut, k.key),
    est AS (SELECT r.* FROM r WHERE r.amounts_basis = 'ttc' AND r.estimate > 0)
    SELECT jsonb_build_object(
             'family', coalesce((SELECT jsonb_agg(app._reco_price_cut(x.key, x.gaps) ORDER BY cardinality(x.gaps) DESC, x.key) FROM cuts x WHERE x.cut = 'family'), '[]'),
             'natureBand', coalesce((SELECT jsonb_agg(app._reco_price_cut(x.key, x.gaps) ORDER BY cardinality(x.gaps) DESC, x.key) FROM cuts x WHERE x.cut = 'natureBand'), '[]'),
             'buyerType', coalesce((SELECT jsonb_agg(app._reco_price_cut(x.key, x.gaps) ORDER BY cardinality(x.gaps) DESC, x.key) FROM cuts x WHERE x.cut = 'buyerType'), '[]'),
             'rows', coalesce((SELECT jsonb_agg(z.j ORDER BY z.decided_on DESC NULLS LAST, z.id)
                                 FROM (SELECT r.decided_on, r.id, jsonb_build_object(
                                                'source', r.source, 'id', r.id, 'decidedOn', to_char(r.decided_on, 'YYYY-MM-DD'), 'nature', r.nature,
                                                'object', r.object, 'ourAmountCentimes', r.our_amount, 'winningAmountCentimes', r.winning_amount,
                                                'amountsBasis', r.amounts_basis, 'gapPct', round(r.gap, 1)) AS j
                                         FROM r ORDER BY r.decided_on DESC NULLS LAST, r.id LIMIT 200) z), '[]'),
             'oursPctOfEstimate', (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY 100.0 * e.our_amount / e.estimate)::numeric, 1) FROM est e),
             'winnerPctOfEstimate', (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY 100.0 * e.winning_amount / e.estimate)::numeric, 1) FROM est e),
             'notComparable', (SELECT count(*)::int FROM r WHERE r.amounts_basis = 'ht'))
      INTO v;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._history_fields(jsonb)',
    'app._reco_results()',
    'app._reco_label_patterns(text)',
    'app._reco_cut(text, integer, integer)',
    'app._reco_price_cut(text, numeric[])'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.tender_history_save_once(uuid, uuid, jsonb)',
    'app.tender_history_import_once(uuid, jsonb)',
    'app.tender_history_delete(uuid)',
    'app.marches_patterns()',
    'app.marches_price_position()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
