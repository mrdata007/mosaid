-- 1626: Marchés > Analyse, the full picture (Boss 2026-12-26). Three reads, no table, no write:
--   app.marches_overview(months, nature)          tenders.view    our tenders and results over a period
--   app.marches_market(months, nature, regions)   tenders.view    the public notices everybody can bid on
--   app.marches_contracts_overview()              contracts.view  the contracts won: billed, late, unpaid
--
-- Period: from the first day of the month (months - 1) months ago to today, Casablanca days. "previous" = the same
-- length just before, stopped at the same day (a month under way is compared with the same part of a month).
-- Results come from app._reco_results() (1213): decided tenders, old results typed in, public contracts without a tender.
-- Money: TTC only. A result on an HT basis or without an amount is counted in the "unknown" counters, never added.
-- A won tender counts the lots won only (a lot marked perdu is left out). No cost and no margin anywhere here.
-- A rate is null under historyMin (5) decided, a median under 3 rows, as in 0181.

SET LOCAL check_function_bodies = off;

-- Internal: the won amount of our tenders, TTC (lots we bid on and did not lose).
CREATE FUNCTION app._marches_won_ttc(p_tenders uuid[]) RETURNS TABLE (tender_id uuid, ttc_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT t.id, nullif(sum(a.ht_centimes + a.vat_centimes), 0)::bigint
      FROM public.tenders t
      CROSS JOIN LATERAL app.tender_amounts(t.id) a
      LEFT JOIN public.tender_lots l ON l.id = a.lot_id
     WHERE t.company_id = app.current_company_id() AND t.id = ANY (p_tenders)
       AND (a.lot_id IS NULL OR (l.we_bid AND l.result IS DISTINCT FROM 'perdu'))
     GROUP BY t.id
  $$;

CREATE FUNCTION app.marches_overview(p_months integer, p_nature text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_today date := app._casablanca_day(now());
    v_from date;
    v_prev_from date;
    v_prev_to date;
    v_min integer := (app._reco_defaults() ->> 'historyMin')::int;
    v_won uuid[];
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF p_months IS NULL OR p_months NOT BETWEEN 1 AND 60 OR (p_nature IS NOT NULL AND p_nature NOT IN ('travaux', 'fournitures', 'services')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    c := app.current_company_id();
    v_from := (date_trunc('month', v_today) - make_interval(months => p_months - 1))::date;
    v_prev_from := (v_from - make_interval(months => p_months))::date;
    v_prev_to := (v_today - make_interval(months => p_months))::date;
    SELECT coalesce(array_agg(t.id), '{}') INTO v_won FROM public.tenders t WHERE t.company_id = c AND t.stage = 'gagne';

    WITH t AS MATERIALIZED (
      SELECT x.id, x.reference, x.object, x.buyer_name, app._notice_key(x.buyer_name) AS buyer_key, x.nature, x.stage, x.go_decision,
             x.estimate_centimes, x.submission_deadline, x.submitted_at, x.result_at, x.responsible_user_id, x.winner_name, x.lost_reason,
             app._casablanca_day(x.created_at) AS created_on, app._casablanca_day(x.submitted_at) AS filed_on,
             app._casablanca_day(x.result_at) AS result_on, app._casablanca_day(x.submission_deadline) AS deadline_on
        FROM public.tenders x
       WHERE x.company_id = c AND (p_nature IS NULL OR x.nature = p_nature)
    ),
    r AS MATERIALIZED (
      SELECT z.source, z.id, z.decided_on, z.nature, z.object, z.result, z.our_rank, z.winning_amount, z.amounts_basis,
             CASE WHEN z.source = 'tender' AND z.result = 'gagne' THEN w.ttc_centimes ELSE z.our_amount END AS our_amount,
             coalesce(t.buyer_name, h.buyer_name, cu.name, '') AS buyer_name,
             app._notice_key(coalesce(t.buyer_name, h.buyer_name, cu.name, '')) AS buyer_key,
             t.reference, t.winner_name, t.lost_reason, t.responsible_user_id,
             CASE WHEN z.result = 'perdu' AND z.our_amount > 0 AND z.winning_amount > 0
                  THEN 100.0 * (z.our_amount - z.winning_amount) / z.winning_amount END AS gap
        FROM app._reco_results() z
        LEFT JOIN t ON z.source = 'tender' AND t.id = z.id
        LEFT JOIN app._marches_won_ttc(v_won) w ON z.source = 'tender' AND w.tender_id = z.id
        LEFT JOIN public.tender_history_entries h ON z.source = 'history' AND h.company_id = c AND h.id = z.id
        LEFT JOIN public.contracts k ON z.source = 'contract' AND k.company_id = c AND k.id = z.id
        LEFT JOIN public.customers cu ON cu.company_id = c AND cu.id = k.customer_id
       WHERE (p_nature IS NULL OR z.nature = p_nature) AND z.decided_on BETWEEN v_prev_from AND v_today
    ),
    cur AS MATERIALIZED (SELECT r.*, CASE WHEN r.amounts_basis = 'ttc' THEN r.our_amount END AS ours_ttc FROM r WHERE r.decided_on >= v_from),
    win AS (
      SELECT p.k,
             (SELECT count(*)::int FROM t WHERE t.created_on BETWEEN p.a AND p.b) AS followed,
             (SELECT count(*)::int FROM t WHERE t.filed_on BETWEEN p.a AND p.b) AS submitted,
             (SELECT count(*)::int FROM r WHERE r.result = 'gagne' AND r.decided_on BETWEEN p.a AND p.b) AS won,
             (SELECT count(*)::int FROM r WHERE r.result = 'perdu' AND r.decided_on BETWEEN p.a AND p.b) AS lost,
             (SELECT coalesce(sum(r.our_amount), 0)::bigint FROM r
               WHERE r.result = 'gagne' AND r.amounts_basis = 'ttc' AND r.decided_on BETWEEN p.a AND p.b) AS won_centimes,
             (SELECT coalesce(sum(r.our_amount), 0)::bigint FROM r
               WHERE r.result = 'perdu' AND r.amounts_basis = 'ttc' AND r.decided_on BETWEEN p.a AND p.b) AS lost_centimes,
             (SELECT count(*)::int FROM r
               WHERE (r.our_amount IS NULL OR r.amounts_basis <> 'ttc') AND r.decided_on BETWEEN p.a AND p.b) AS unknown_amounts
        FROM (VALUES ('now', v_from, v_today), ('before', v_prev_from, v_prev_to)) p (k, a, b)
    ),
    figures AS (
      SELECT w.k, jsonb_build_object('followed', w.followed, 'submitted', w.submitted, 'won', w.won, 'lost', w.lost,
                                     'ratePct', CASE WHEN w.won + w.lost >= v_min THEN round(100.0 * w.won / (w.won + w.lost))::int END,
                                     'wonCentimes', w.won_centimes, 'lostCentimes', w.lost_centimes, 'unknownAmounts', w.unknown_amounts) AS j
        FROM win w
    ),
    cohort AS (SELECT * FROM t WHERE t.created_on >= v_from),
    open_t AS MATERIALIZED (SELECT * FROM t WHERE t.stage IN ('repere', 'etude', 'preparation', 'depose')),
    open_bid AS (
      SELECT o.id, a.ttc_centimes FROM open_t o
        LEFT JOIN app.tender_bid_amounts((SELECT coalesce(array_agg(y.id), '{}') FROM open_t y WHERE y.stage = 'depose')) a ON a.tender_id = o.id
    ),
    months AS (SELECT m::date AS m, (m + interval '1 month')::date AS n FROM generate_series(v_from::timestamp, v_today::timestamp, interval '1 month') m),
    activity AS (
      SELECT t.buyer_key AS k, t.buyer_name AS name, t.nature, t.responsible_user_id AS person, t.created_on AS on_day, 1 AS f, 0 AS s, 0 AS w, 0 AS l, NULL::bigint AS won
        FROM t WHERE t.created_on >= v_from
      UNION ALL SELECT t.buyer_key, t.buyer_name, t.nature, t.responsible_user_id, t.filed_on, 0, 1, 0, 0, NULL FROM t WHERE t.filed_on >= v_from
      UNION ALL SELECT x.buyer_key, x.buyer_name, x.nature, x.responsible_user_id, x.decided_on, 0, 0,
                       (x.result = 'gagne')::int, (x.result = 'perdu')::int, CASE WHEN x.result = 'gagne' THEN x.ours_ttc END FROM cur x
    ),
    natures AS (
      SELECT a.nature AS k, sum(a.f)::int AS f, sum(a.s)::int AS s, sum(a.w)::int AS w, sum(a.l)::int AS l, coalesce(sum(a.won), 0)::bigint AS won
        FROM activity a GROUP BY a.nature
    ),
    buyers AS (
      SELECT a.k, min(a.name) AS name, sum(a.f)::int AS f, sum(a.s)::int AS s, sum(a.w)::int AS w, sum(a.l)::int AS l,
             coalesce(sum(a.won), 0)::bigint AS won, max(a.on_day) AS last_on
        FROM activity a WHERE a.k IS NOT NULL GROUP BY a.k
    ),
    team AS (
      SELECT a.person, sum(a.f)::int AS f, sum(a.s)::int AS s, sum(a.w)::int AS w, sum(a.l)::int AS l, coalesce(sum(a.won), 0)::bigint AS won
        FROM activity a WHERE a.person IS NOT NULL GROUP BY a.person
    ),
    rivals AS (
      SELECT app._notice_key(x.winner_name) AS k, min(x.winner_name) AS name, count(*)::int AS n,
             coalesce(sum(x.winning_amount), 0)::bigint AS total, array_agg(x.gap) FILTER (WHERE x.gap IS NOT NULL) AS gaps, max(x.decided_on) AS last_on
        FROM cur x WHERE x.result = 'perdu' AND app._notice_key(x.winner_name) IS NOT NULL
       GROUP BY app._notice_key(x.winner_name)
    ),
    weeks AS (SELECT (date_trunc('week', v_today) + make_interval(weeks => i))::date AS w, i FROM generate_series(0, 7) i),
    g AS MATERIALIZED (SELECT * FROM public.guarantees x WHERE x.company_id = c),
    gb AS (SELECT * FROM g WHERE g.status IN ('active', 'a_liberer', 'mainlevee_demandee'))
    SELECT jsonb_build_object(
      'from', to_char(v_from, 'YYYY-MM-DD'), 'to', to_char(v_today, 'YYYY-MM-DD'),
      'current', (SELECT f.j FROM figures f WHERE f.k = 'now'),
      'previous', (SELECT f.j FROM figures f WHERE f.k = 'before'),
      'open', jsonb_build_object(
        'preparing', (SELECT count(*)::int FROM open_t o WHERE o.stage <> 'depose'),
        'preparingEstimateCentimes', (SELECT coalesce(sum(o.estimate_centimes), 0)::bigint FROM open_t o WHERE o.stage <> 'depose'),
        'waiting', (SELECT count(*)::int FROM open_t o WHERE o.stage = 'depose'),
        'waitingBidCentimes', (SELECT coalesce(sum(b.ttc_centimes), 0)::bigint FROM open_bid b)),
      'funnel', (SELECT jsonb_build_object('followed', count(*)::int, 'go', (count(*) FILTER (WHERE x.go_decision = 'go' OR x.submitted_at IS NOT NULL))::int,
                                           'submitted', (count(*) FILTER (WHERE x.submitted_at IS NOT NULL))::int,
                                           'won', (count(*) FILTER (WHERE x.stage = 'gagne'))::int, 'lost', (count(*) FILTER (WHERE x.stage = 'perdu'))::int,
                                           'noGo', (count(*) FILTER (WHERE x.go_decision = 'no_go'))::int, 'cancelled', (count(*) FILTER (WHERE x.stage = 'annule'))::int)
                   FROM cohort x),
      'months', (SELECT jsonb_agg(jsonb_build_object(
                   'month', to_char(m.m, 'YYYY-MM'),
                   'followed', (SELECT count(*)::int FROM t WHERE t.created_on >= m.m AND t.created_on < m.n),
                   'submitted', (SELECT count(*)::int FROM t WHERE t.filed_on >= m.m AND t.filed_on < m.n),
                   'won', (SELECT count(*)::int FROM cur x WHERE x.result = 'gagne' AND x.decided_on >= m.m AND x.decided_on < m.n),
                   'lost', (SELECT count(*)::int FROM cur x WHERE x.result = 'perdu' AND x.decided_on >= m.m AND x.decided_on < m.n),
                   'wonCentimes', (SELECT coalesce(sum(x.ours_ttc), 0)::bigint FROM cur x WHERE x.result = 'gagne' AND x.decided_on >= m.m AND x.decided_on < m.n))
                   ORDER BY m.m) FROM months m),
      'natures', coalesce((SELECT jsonb_agg(app._reco_cut(n.k, n.w + n.l, n.w) || jsonb_build_object('followed', n.f, 'submitted', n.s, 'wonCentimes', n.won)
                                            ORDER BY n.f + n.s + n.w + n.l DESC, n.k) FROM natures n), '[]'),
      'buyersTotal', (SELECT count(*)::int FROM buyers),
      'buyers', coalesce((SELECT jsonb_agg(app._reco_cut(b.name, b.w + b.l, b.w)
                                           || jsonb_build_object('followed', b.f, 'submitted', b.s, 'wonCentimes', b.won, 'lastOn', to_char(b.last_on, 'YYYY-MM-DD')) ORDER BY b.rn)
                            FROM (SELECT y.*, row_number() OVER (ORDER BY y.won DESC, y.w DESC, y.f + y.s + y.l DESC, y.name) AS rn FROM buyers y) b
                           WHERE b.rn <= 15), '[]'),
      'team', coalesce((SELECT jsonb_agg(app._reco_cut(coalesce(u.display_name, ''), p.w + p.l, p.w)
                                         || jsonb_build_object('followed', p.f, 'submitted', p.s, 'wonCentimes', p.won,
                                                               'openNow', (SELECT count(*)::int FROM open_t o WHERE o.responsible_user_id = p.person))
                                         ORDER BY p.f + p.s DESC, u.display_name)
                          FROM team p LEFT JOIN public.users u ON u.id = p.person), '[]'),
      'rivals', coalesce((SELECT jsonb_agg(jsonb_build_object('name', q.name, 'count', q.n, 'totalCentimes', q.total, 'lastOn', to_char(q.last_on, 'YYYY-MM-DD'),
                                                              'medianGapPct', CASE WHEN cardinality(q.gaps) >= 3 THEN
                                                                (SELECT round(percentile_cont(0.5) WITHIN GROUP (ORDER BY y)::numeric, 1) FROM unnest(q.gaps) y) END) ORDER BY q.rn)
                            FROM (SELECT y.*, row_number() OVER (ORDER BY y.n DESC, y.total DESC, y.name) AS rn FROM rivals y) q WHERE q.rn <= 15), '[]'),
      'gaps', (SELECT jsonb_build_object('under', (count(*) FILTER (WHERE x.gap <= 0))::int, 'to2', (count(*) FILTER (WHERE x.gap > 0 AND x.gap <= 2))::int,
                                         'to5', (count(*) FILTER (WHERE x.gap > 2 AND x.gap <= 5))::int, 'to10', (count(*) FILTER (WHERE x.gap > 5 AND x.gap <= 10))::int,
                                         'to20', (count(*) FILTER (WHERE x.gap > 10 AND x.gap <= 20))::int, 'over20', (count(*) FILTER (WHERE x.gap > 20))::int)
                 FROM cur x WHERE x.gap IS NOT NULL),
      'second', (SELECT count(*)::int FROM cur x WHERE x.result = 'perdu' AND x.our_rank = 2),
      'speed', jsonb_build_object(
        'toFileDays', (SELECT CASE WHEN count(*) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.filed_on - t.created_on))::int END
                         FROM t WHERE t.filed_on >= v_from AND t.filed_on >= t.created_on),
        'beforeDeadlineDays', (SELECT CASE WHEN count(*) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.deadline_on - t.filed_on))::int END
                                 FROM t WHERE t.filed_on >= v_from AND t.deadline_on >= t.filed_on),
        'toResultDays', (SELECT CASE WHEN count(*) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY t.result_on - t.filed_on))::int END
                           FROM t WHERE t.result_on >= v_from AND t.result_on >= t.filed_on)),
      'weeks', (SELECT jsonb_agg(jsonb_build_object('from', to_char(w.w, 'YYYY-MM-DD'), 'count', (SELECT count(*)::int FROM open_t o
                   WHERE o.stage <> 'depose' AND o.go_decision IS DISTINCT FROM 'no_go' AND o.submission_deadline > now()
                     AND o.deadline_on BETWEEN w.w AND w.w + 6)) ORDER BY w.i) FROM weeks w),
      'cautions', jsonb_build_object(
        'blockedCentimes', (SELECT coalesce(sum(gb.amount_centimes), 0)::bigint FROM gb), 'blockedCount', (SELECT count(*)::int FROM gb),
        'toSetUpCentimes', (SELECT coalesce(sum(g.amount_centimes), 0)::bigint FROM g WHERE g.status = 'a_constituer'),
        'overdueCentimes', (SELECT coalesce(sum(gb.amount_centimes), 0)::bigint FROM gb WHERE gb.expected_release_on < v_today),
        'overdueCount', (SELECT count(*)::int FROM gb WHERE gb.expected_release_on < v_today),
        'kinds', coalesce((SELECT jsonb_agg(jsonb_build_object('key', y.kind, 'count', y.n, 'centimes', y.s) ORDER BY y.s DESC, y.kind)
                             FROM (SELECT gb.kind, count(*)::int AS n, sum(gb.amount_centimes)::bigint AS s FROM gb GROUP BY gb.kind) y), '[]'),
        'banks', coalesce((SELECT jsonb_agg(jsonb_build_object('key', y.bank, 'count', y.n, 'centimes', y.s) ORDER BY y.s DESC, y.bank)
                             FROM (SELECT gb.bank, count(*)::int AS n, sum(gb.amount_centimes)::bigint AS s FROM gb WHERE gb.bank IS NOT NULL
                                    GROUP BY gb.bank ORDER BY s DESC, gb.bank LIMIT 10) y), '[]')),
      'results', coalesce((SELECT jsonb_agg(jsonb_build_object(
                               'source', x.source, 'id', x.id, 'decidedOn', to_char(x.decided_on, 'YYYY-MM-DD'), 'reference', x.reference, 'object', x.object,
                               'buyerName', x.buyer_name, 'result', x.result, 'ourRank', x.our_rank, 'ourCentimes', x.our_amount, 'winnerCentimes', x.winning_amount,
                               'basis', x.amounts_basis, 'gapPct', round(x.gap, 1), 'winnerName', x.winner_name, 'lostReason', x.lost_reason)
                               ORDER BY x.decided_on DESC, x.id)
                             FROM (SELECT * FROM cur ORDER BY cur.decided_on DESC, cur.id LIMIT 20) x), '[]'))
      INTO v;
    RETURN v;
  END
  $$;

-- The public notices. p_regions = [{"code", "words": [..]}] (the 12 regions, contract/src/ops/reco-geo.ts). A notice whose
-- place names two regions counts in both; one that names none counts in 'inconnue'. "Published" = first read by Mosaid.
CREATE FUNCTION app.marches_market(p_months integer, p_nature text, p_regions jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_today date := app._casablanca_day(now());
    v_from date;
    v jsonb;
  BEGIN
    PERFORM app.require_permission('tenders.view');
    IF p_months IS NULL OR p_months NOT BETWEEN 1 AND 60 OR (p_nature IS NOT NULL AND p_nature NOT IN ('travaux', 'fournitures', 'services'))
       OR jsonb_typeof(p_regions) IS DISTINCT FROM 'array' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    c := app.current_company_id();
    v_from := (date_trunc('month', v_today) - make_interval(months => p_months - 1))::date;

    WITH n AS MATERIALIZED (
      SELECT x.id, coalesce(x.nature, 'inconnue') AS nature, coalesce(x.procedure, 'inconnue') AS procedure, x.buyer_name, x.buyer_key, x.place,
             x.estimate_centimes AS est, coalesce(app._reco_band(x.estimate_centimes), 'inconnue') AS band,
             app._casablanca_day(x.first_seen_at) AS seen_on, app._casablanca_day(x.submission_deadline) AS deadline_on,
             coalesce(x.submission_deadline > now(), false) AS is_open,
             EXISTS (SELECT 1 FROM public.tenders t WHERE t.company_id = c AND t.notice_id = x.id) AS followed
        FROM public.tender_notices x
       WHERE x.first_seen_at >= (v_from::timestamp AT TIME ZONE 'Africa/Casablanca') AND (p_nature IS NULL OR x.nature = p_nature)
    ),
    reg AS MATERIALIZED (
      SELECT y.e ->> 'code' AS code, app._reco_pattern(ARRAY(SELECT app._reco_words(w) FROM jsonb_array_elements_text(y.e -> 'words') w)) AS pattern
        FROM jsonb_array_elements(p_regions) y (e)
    ),
    places AS MATERIALIZED (SELECT DISTINCT n.place FROM n WHERE n.place IS NOT NULL),
    where_ AS MATERIALIZED (SELECT p.place, r.code FROM places p JOIN reg r ON ' ' || app._reco_words(p.place) || ' ' ~ r.pattern),
    keyed AS (
      SELECT 'nature' AS cut, n.nature AS key, n.est, n.is_open, n.followed FROM n
      UNION ALL SELECT 'band', n.band, n.est, n.is_open, n.followed FROM n
      UNION ALL SELECT 'procedure', n.procedure, n.est, n.is_open, n.followed FROM n
      UNION ALL SELECT 'region', coalesce(w.code, 'inconnue'), n.est, n.is_open, n.followed FROM n LEFT JOIN where_ w ON w.place = n.place
    ),
    cuts AS (
      SELECT k.cut, k.key, jsonb_build_object('key', k.key, 'count', count(*)::int, 'open', (count(*) FILTER (WHERE k.is_open))::int,
                                              'followed', (count(*) FILTER (WHERE k.followed))::int, 'estimateCentimes', coalesce(sum(k.est), 0)::bigint) AS j, count(*) AS n
        FROM keyed k GROUP BY k.cut, k.key
    ),
    buyers AS (
      SELECT min(n.buyer_name) AS name, count(*)::int AS n, (count(*) FILTER (WHERE n.is_open))::int AS o, (count(*) FILTER (WHERE n.followed))::int AS f,
             coalesce(sum(n.est), 0)::bigint AS s FROM n WHERE n.buyer_key IS NOT NULL GROUP BY n.buyer_key
    ),
    months AS (SELECT m::date AS m, (m + interval '1 month')::date AS n FROM generate_series(v_from::timestamp, v_today::timestamp, interval '1 month') m),
    mon AS (SELECT date_trunc('month', n.seen_on)::date AS m, count(*)::int AS n, coalesce(sum(n.est), 0)::bigint AS s, (count(*) FILTER (WHERE n.followed))::int AS f FROM n GROUP BY 1)
    SELECT jsonb_build_object(
      'from', to_char(v_from, 'YYYY-MM-DD'), 'to', to_char(v_today, 'YYYY-MM-DD'),
      'total', (SELECT count(*)::int FROM n), 'open', (SELECT count(*)::int FROM n WHERE n.is_open),
      'closingWeek', (SELECT count(*)::int FROM n WHERE n.is_open AND n.deadline_on <= v_today + 7),
      'followed', (SELECT count(*)::int FROM n WHERE n.followed),
      'estimateCentimes', (SELECT coalesce(sum(n.est), 0)::bigint FROM n), 'withoutEstimate', (SELECT count(*)::int FROM n WHERE n.est IS NULL),
      'medianEstimateCentimes', (SELECT CASE WHEN count(n.est) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY n.est))::bigint END FROM n),
      'medianDaysToBid', (SELECT CASE WHEN count(*) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY n.deadline_on - n.seen_on))::int END
                            FROM n WHERE n.deadline_on >= n.seen_on),
      'months', (SELECT jsonb_agg(jsonb_build_object('month', to_char(m.m, 'YYYY-MM'), 'count', coalesce(x.n, 0), 'followed', coalesce(x.f, 0),
                                                     'estimateCentimes', coalesce(x.s, 0)) ORDER BY m.m) FROM months m LEFT JOIN mon x ON x.m = m.m),
      'natures', coalesce((SELECT jsonb_agg(x.j ORDER BY x.n DESC, x.key) FROM cuts x WHERE x.cut = 'nature'), '[]'),
      'bands', coalesce((SELECT jsonb_agg(x.j ORDER BY x.key) FROM cuts x WHERE x.cut = 'band'), '[]'),
      'procedures', coalesce((SELECT jsonb_agg(x.j ORDER BY x.n DESC, x.key) FROM cuts x WHERE x.cut = 'procedure'), '[]'),
      'regions', coalesce((SELECT jsonb_agg(x.j ORDER BY x.key = 'inconnue', x.n DESC, x.key) FROM cuts x WHERE x.cut = 'region'), '[]'),
      'buyersTotal', (SELECT count(*)::int FROM buyers),
      'buyers', coalesce((SELECT jsonb_agg(jsonb_build_object('key', b.name, 'count', b.n, 'open', b.o, 'followed', b.f, 'estimateCentimes', b.s) ORDER BY b.rn)
                            FROM (SELECT y.*, row_number() OVER (ORDER BY y.n DESC, y.s DESC, y.name) AS rn FROM buyers y) b WHERE b.rn <= 15), '[]'))
      INTO v;
    RETURN v;
  END
  $$;

-- The contracts (as Marchés > Contrats: public and private). billed = the décomptes invoiced and not cancelled.
CREATE FUNCTION app.marches_contracts_overview() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v jsonb;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    c := app.current_company_id();
    WITH k AS MATERIALIZED (
      SELECT x.id, x.number, x.object, x.status, coalesce(cu.name, '') AS customer_name, x.initial_ttc_centimes AS initial, am.ttc_centimes AS now_ttc,
             app.contract_invoiced_ttc(x.id) AS billed, dl.planned_end, coalesce(dl.days_late, 0) AS days_late,
             x.status IN ('notifie', 'en_cours', 'ajourne') AS running
        FROM public.contracts x
        LEFT JOIN public.customers cu ON cu.company_id = x.company_id AND cu.id = x.customer_id
        CROSS JOIN LATERAL app._contract_amount_now(x.id) am
        LEFT JOIN LATERAL app.contract_deadline(x.id) dl ON true
       WHERE x.company_id = c
    ),
    p AS MATERIALIZED (
      SELECT y.base_centimes, y.paid_on, coalesce(y.days_late, 0) AS late, y.interest_centimes, coalesce(y.filed_on, y.invoice_date) AS filed
        FROM app.public_payments() y
       WHERE y.due_on IS NOT NULL AND coalesce(y.filed_on, y.invoice_date) IS NOT NULL AND y.base_centimes IS NOT NULL
    )
    SELECT jsonb_build_object(
      'total', (SELECT count(*)::int FROM k), 'running', (SELECT count(*)::int FROM k WHERE k.running),
      'runningCentimes', (SELECT coalesce(sum(k.now_ttc), 0)::bigint FROM k WHERE k.running),
      'runningBilledCentimes', (SELECT coalesce(sum(k.billed), 0)::bigint FROM k WHERE k.running),
      'amendmentsCentimes', (SELECT coalesce(sum(k.now_ttc - k.initial), 0)::bigint FROM k WHERE k.running),
      'lateCount', (SELECT count(*)::int FROM k WHERE k.running AND k.days_late > 0),
      'worstLateDays', (SELECT coalesce(max(k.days_late), 0)::int FROM k WHERE k.running),
      'payments', jsonb_build_object(
        'waitingCount', (SELECT count(*)::int FROM p WHERE p.paid_on IS NULL AND p.late = 0),
        'waitingCentimes', (SELECT coalesce(sum(p.base_centimes), 0)::bigint FROM p WHERE p.paid_on IS NULL AND p.late = 0),
        'lateCount', (SELECT count(*)::int FROM p WHERE p.paid_on IS NULL AND p.late > 0),
        'lateCentimes', (SELECT coalesce(sum(p.base_centimes), 0)::bigint FROM p WHERE p.paid_on IS NULL AND p.late > 0),
        'worstLateDays', (SELECT coalesce(max(p.late), 0)::int FROM p WHERE p.paid_on IS NULL),
        'interestCentimes', (SELECT coalesce(sum(p.interest_centimes), 0)::bigint FROM p WHERE p.paid_on IS NULL),
        'medianDaysToPay', (SELECT CASE WHEN count(*) >= 3 THEN round(percentile_cont(0.5) WITHIN GROUP (ORDER BY p.paid_on - p.filed))::int END
                              FROM p WHERE p.paid_on >= p.filed)),
      'statuses', coalesce((SELECT jsonb_agg(jsonb_build_object('key', s.status, 'count', s.n, 'centimes', s.s) ORDER BY s.n DESC, s.status)
                              FROM (SELECT k.status, count(*)::int AS n, sum(k.now_ttc)::bigint AS s FROM k GROUP BY k.status) s), '[]'),
      'rows', coalesce((SELECT jsonb_agg(jsonb_build_object(
                            'id', y.id, 'number', y.number, 'object', y.object, 'customerName', y.customer_name, 'status', y.status, 'initialCentimes', y.initial,
                            'currentCentimes', y.now_ttc, 'billedCentimes', y.billed, 'plannedEnd', to_char(y.planned_end, 'YYYY-MM-DD'), 'daysLate', y.days_late) ORDER BY y.rn)
                          FROM (SELECT k.*, row_number() OVER (ORDER BY k.running DESC, k.now_ttc DESC, k.number) AS rn FROM k) y WHERE y.rn <= 20), '[]'))
      INTO v;
    RETURN v;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  ALTER FUNCTION app._marches_won_ttc(uuid[]) OWNER TO app_owner;
  REVOKE EXECUTE ON FUNCTION app._marches_won_ttc(uuid[]) FROM PUBLIC;
  FOREACH f IN ARRAY ARRAY['app.marches_overview(integer, text)', 'app.marches_market(integer, text, jsonb)', 'app.marches_contracts_overview()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;

SET LOCAL check_function_bodies = on;
