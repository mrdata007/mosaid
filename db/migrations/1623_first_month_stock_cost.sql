-- 1623 The first month's cost of goods sold (REVIEW STOP: money; stock).
--
-- Monthly stock posting (the default): when goods entered as opening stock were sold in that same month, the month entry credited
-- 8900 with what was LEFT of the opening, not with the opening. The cost of the goods sold never reached the variation account:
-- the month's profit was too high by that amount and 8900 kept the same gap. The posting per movement was always right.
-- An opening cancelled in the month now leaves 8900 too, as in the posting per movement.
-- Restated from 0308 (its only live body). No entry is rewritten: a month already locked keeps its entry until it is unlocked and
-- locked again.

CREATE OR REPLACE FUNCTION app._ledger_post_stock_month(p_company uuid, p_period_id uuid, p_lock uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'public', 'pg_temp'
AS $function$
  DECLARE
    v_set    public.ledger_settings;
    v_per    public.fiscal_periods;
    v_from   date;
    v_open   uuid;
    v_lines  jsonb := '[]'::jsonb;
    r        record;
    v_bal    bigint;
    v_diff   bigint;
    v_seen   timestamptz;
    v_var    bigint;
    v_targets jsonb := '{}'::jsonb;
  BEGIN
    SELECT * INTO v_per FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = p_period_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = p_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live OR v_set.stock_posting <> 'monthly' THEN
      RETURN NULL;
    END IF;
    -- Items whose first movement the ledger has not seen yet get their nature now (frozen).
    PERFORM app._item_nature(x.item_id)
      FROM (SELECT DISTINCT m.item_id
              FROM public.stock_movements m
              LEFT JOIN public.ledger_item_natures n ON n.company_id = m.company_id AND n.item_id = m.item_id
             WHERE m.company_id = p_company AND n.id IS NULL AND app._casablanca_day(m.occurred_at) <= v_per.end_date) x;
    v_open := (app._ledger_rule(p_company, 'opening_balance')).account_id;
    -- Stock dated before books_start belongs to the carry-in (Task 8), both modes: only opening movements dated on or
    -- after books_start (and in this month) go against the opening account. The target still counts every movement; the
    -- balance already holds the carry-in, so the difference is only what happened since.
    v_from := greatest(v_per.start_date, coalesce(v_set.books_start, v_per.start_date));
    -- Openings a month entry still in force has already taken are not taken again (an unlock reverses that entry).
    SELECT max(e.created_at) INTO v_seen FROM public.ledger_entries e
     WHERE e.company_id = p_company AND e.source_type = 'stock_month' AND e.source_id = p_period_id AND e.origin = 'month_end'
       AND e.reverses_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.ledger_entries x WHERE x.company_id = e.company_id AND x.reverses_id = e.id);

    FOR r IN
      WITH map AS (
        SELECT n.nature, n.ord,
               (app._ledger_rule(p_company, n.skey)).account_id AS stock_acc,
               (app._ledger_rule(p_company, n.vkey)).account_id AS var_acc
          FROM (VALUES ('goods', 1, 'stock_goods', 'var_goods'), ('raw_material', 2, 'stock_raw', 'var_raw'),
                       ('consumable', 3, 'stock_consumable', 'var_consumable'), ('packaging', 4, 'stock_packaging', 'var_packaging'),
                       ('finished', 5, 'stock_finished', 'var_finished')) AS n (nature, ord, skey, vkey)
      ), val AS (
        SELECT n.nature,
               coalesce(sum(m.value_centimes), 0)::bigint AS target,
               coalesce(sum(m.value_centimes) FILTER (
                 WHERE (m.movement_type = 'opening' OR (m.movement_type = 'reversal' AND o.movement_type = 'opening'))
                   AND app._casablanca_day(m.occurred_at) >= v_from AND (v_seen IS NULL OR m.created_at > v_seen)), 0)::bigint AS opened
          FROM public.ledger_item_natures n
          JOIN public.stock_movements m ON m.company_id = n.company_id AND m.item_id = n.item_id
          LEFT JOIN public.stock_movements o ON o.company_id = m.company_id AND o.id = m.reverses_id
         WHERE n.company_id = p_company AND app._casablanca_day(m.occurred_at) <= v_per.end_date
         GROUP BY n.nature
      )
      SELECT map.stock_acc,
             (array_agg(map.var_acc ORDER BY map.ord))[1] AS var_acc,
             sum(coalesce(val.target, 0))::bigint AS target,
             sum(coalesce(val.opened, 0))::bigint AS opened
        FROM map LEFT JOIN val ON val.nature = map.nature
       GROUP BY map.stock_acc
       ORDER BY min(map.ord)
    LOOP
      -- The target of this stock account: the lock stores it on the month (what the lock posted is what the check expects).
      v_targets := v_targets || jsonb_build_object(r.stock_acc::text, r.target);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_bal
        FROM public.ledger_lines l WHERE l.company_id = p_company AND l.account_id = r.stock_acc;
      v_diff := r.target - v_bal;
      -- The opening account takes the openings whole; the variation is what is left, whatever its sign. Stock sold in the
      -- month it was entered is a cost of that month (1623: it used to shrink the opening instead).
      v_var := v_diff - r.opened;
      IF v_diff <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', r.stock_acc,
                                                CASE WHEN v_diff > 0 THEN 'debit' ELSE 'credit' END, abs(v_diff)));
      END IF;
      IF r.opened <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_open,
                                                CASE WHEN r.opened > 0 THEN 'credit' ELSE 'debit' END, abs(r.opened)));
      END IF;
      IF v_var <> 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', r.var_acc,
                                                CASE WHEN v_var > 0 THEN 'credit' ELSE 'debit' END, abs(v_var)));
      END IF;
    END LOOP;

    PERFORM set_config('app.ledger_stock_target', v_targets::text, true);
    RETURN app._ledger_post(p_company, 'ST', v_per.end_date, v_per.end_date, 'month_end', 'stock_month', p_period_id,
                            CASE WHEN p_lock IS NULL THEN 'lock' ELSE 'lock:' || p_lock::text END,
                            'Stock : écriture de fin de mois ' || to_char(v_per.end_date, 'YYYY-MM'), v_lines,
                            CASE WHEN v_per.status = 'locked' THEN 'closing' ELSE 'refuse' END);
  END
  $function$;
