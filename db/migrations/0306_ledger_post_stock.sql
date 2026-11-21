-- 0306: stock and production post to the ledger (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 7, D3 + D4).
--
-- Pure builder + thin poster + trigger, like every ledger source:
--  1. app._ledger_lines_stock_movement(id) returns jsonb - PURE as to the books (writes nothing in the ledger; the only
--     write is the first-use freeze of the item's nature, app._item_nature, which is the one place the plan freezes it).
--     It ignores the stock mode and answers either {"skip": reason} (transfer legs, a movement worth 0) or the entry:
--     journal, date, doc_date, label, origin, late, lines. One rule for every movement, read from the SIGN of the stored
--     value (never recomputed): value in -> Dr stock account of the item / Cr its variation account; value out -> the
--     opposite; project on the variation line. 'opening' -> counter = key opening_balance, journal AN. A 'reversal' row
--     copies the accounts of the entry of the row it reverses (found by source key), sides swapped, EXCEPT that its stock
--     side goes to the item's CURRENT stock account (a reclass may have moved the value there since; copying the old stock
--     account would make the books drift from the item's value); when that row has no entry (before books_start, or
--     monthly mode) it uses the frozen nature.
--  2. app._ledger_from_stock_movement(id) - the poster. Ledger off -> nothing. Applies the mode: before books_start ->
--     source-event reason 'before_start'; `monthly` -> reason 'monthly_stock' (the entry is written at month lock by
--     app._ledger_post_stock_month); `per_move` -> app._ledger_post. The activation replay calls the poster; the carry-in
--     (Task 8) calls the pure part.
--  3. trigger ledger_post on stock_movements (AFTER INSERT, fires between audit_row and stock_movements_site_direct).
--  4. app._ledger_post_stock_month(company, period) - the `monthly` entry (D3). Not granted. Called by the month lock of
--     Task 10, in the lock's transaction, BEFORE the lock numbers the month's entries and flips the month to locked
--     (then the entry is posted into the still-open month, dated the last day, and numbered with the others), or on an
--     already locked month (then it goes in as a month_end entry and is numbered at once).
--  5. app._ledger_checks_stock(as_of) - the stock rows of ledger_checks, same columns (the lead unions every area function
--     into ledger_checks later). One row per stock account `stock:<code>`; monthly mode also `stock_today:<code>`
--     (information); information rows damaged_stock_value, open_runs_value, received_not_billed, bought_finished_items.
--
-- Choices where the plan left room: month-end split of the credit side = the opening movements dated in the month go
-- against the opening account (capped to the difference), the rest against the variation account; two natures that
-- share one stock account use the variation account of the first of goods / raw / consumable / packaging / finished;
-- the month entry compares the TARGET with the whole balance of the stock account (so a reclass posted by
-- set_item_ledger_nature_once is never counted twice); a stock opening in per_move mode is origin 'auto', journal AN.
-- No new error code.

-- ---------------------------------------------------------------------------------------------
-- 1. The pure builder
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_lines_stock_movement(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m          public.stock_movements;
    v_code     text;
    v_nature   text;
    v_stock    uuid;
    v_var      uuid;
    v_counter  uuid;
    v_is_open  boolean := false;
    v_orig     public.stock_movements;
    v_entry    uuid;
    v_lines    jsonb;
    v_abs      bigint;
  BEGIN
    SELECT * INTO m FROM public.stock_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.movement_type IN ('transfer_out', 'transfer_in', 'to_damaged') THEN
      RETURN jsonb_build_object('skip', 'transfer');
    END IF;
    IF m.value_centimes = 0 THEN
      RETURN jsonb_build_object('skip', 'zero');
    END IF;
    SELECT i.code INTO v_code FROM public.items i WHERE i.company_id = m.company_id AND i.id = m.item_id;
    v_nature := (app._item_nature(m.item_id)).nature;
    v_stock := (app._ledger_rule(m.company_id, app._ledger_nature_key('stock_', v_nature))).account_id;
    v_var := (app._ledger_rule(m.company_id, app._ledger_nature_key('var_', v_nature))).account_id;
    v_abs := abs(m.value_centimes);

    IF m.movement_type = 'reversal' THEN
      SELECT * INTO v_orig FROM public.stock_movements o WHERE o.company_id = m.company_id AND o.id = m.reverses_id;
      v_is_open := coalesce(v_orig.movement_type = 'opening', false);
      SELECT e.id INTO v_entry FROM public.ledger_entries e
       WHERE e.company_id = m.company_id AND e.source_type = 'stock_movement' AND e.source_id = m.reverses_id AND e.source_event = 'move';
      IF v_entry IS NOT NULL THEN
        -- The variation (P and L) side is copied as it was; the stock side goes to the stock account of the item's CURRENT
        -- frozen nature, because a reclass (set_item_ledger_nature_once) may have moved the value there since.
        SELECT jsonb_agg(jsonb_build_object('account_id',
                                            CASE WHEN EXISTS (SELECT 1 FROM public.ledger_account_rules r
                                                               WHERE r.company_id = m.company_id AND r.account_id = l.account_id AND r.key LIKE 'stock\_%')
                                                 THEN v_stock ELSE l.account_id END,
                                            'debit', l.credit_centimes, 'credit', l.debit_centimes,
                                            'label', l.label, 'project_id', l.project_id) ORDER BY l.line_no)
          INTO v_lines
          FROM public.ledger_lines l WHERE l.company_id = m.company_id AND l.entry_id = v_entry;
        RETURN jsonb_build_object('journal', CASE WHEN v_is_open THEN 'AN' ELSE 'ST' END,
                                  'date', app._casablanca_day(m.occurred_at), 'doc_date', app._casablanca_day(m.occurred_at),
                                  'label', left('Stock : annulation ' || coalesce(v_code, ''), 500),
                                  'origin', 'auto', 'late', 'slide', 'lines', v_lines);
      END IF;
    END IF;

    -- Generic rule, by the sign of the stored value.
    IF m.movement_type = 'opening' OR v_is_open THEN
      v_counter := (app._ledger_rule(m.company_id, 'opening_balance')).account_id;
    ELSE
      v_counter := v_var;
    END IF;
    IF m.value_centimes > 0 THEN
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_stock, 'debit', v_abs, 'label', coalesce(v_code, '')),
        jsonb_build_object('account_id', v_counter, 'credit', v_abs, 'label', coalesce(v_code, ''),
                           'project_id', CASE WHEN v_counter = v_var THEN m.project_id END));
    ELSE
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_counter, 'debit', v_abs, 'label', coalesce(v_code, ''),
                           'project_id', CASE WHEN v_counter = v_var THEN m.project_id END),
        jsonb_build_object('account_id', v_stock, 'credit', v_abs, 'label', coalesce(v_code, '')));
    END IF;
    RETURN jsonb_build_object('journal', CASE WHEN m.movement_type = 'opening' OR v_is_open THEN 'AN' ELSE 'ST' END,
                              'date', app._casablanca_day(m.occurred_at), 'doc_date', app._casablanca_day(m.occurred_at),
                              'label', left('Stock : ' || m.movement_type::text || ' ' || coalesce(v_code, ''), 500),
                              'origin', 'auto', 'late', 'slide', 'lines', v_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2. The poster and the trigger
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_from_stock_movement(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m     public.stock_movements;
    v_set public.ledger_settings;
    j     jsonb;
  BEGIN
    SELECT * INTO m FROM public.stock_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    -- Lock rule: the switch row first, FOR SHARE. Off -> nothing at all.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = m.company_id FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN NULL;
    END IF;
    j := app._ledger_lines_stock_movement(p_id);
    IF j ? 'skip' THEN
      PERFORM app._ledger_skip(m.company_id, 'stock_movement', m.id, 'move', j ->> 'skip');
      RETURN NULL;
    END IF;
    IF (j ->> 'date')::date < v_set.books_start THEN
      PERFORM app._ledger_skip(m.company_id, 'stock_movement', m.id, 'move', 'before_start');
      RETURN NULL;
    END IF;
    IF v_set.stock_posting = 'monthly' THEN
      PERFORM app._ledger_skip(m.company_id, 'stock_movement', m.id, 'move', 'monthly_stock');
      RETURN NULL;
    END IF;
    RETURN app._ledger_post(m.company_id, j ->> 'journal', (j ->> 'date')::date, (j ->> 'doc_date')::date, j ->> 'origin',
                            'stock_movement', m.id, 'move', j ->> 'label', j -> 'lines', j ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_ledger_post_stock_movement() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._ledger_from_stock_movement(NEW.id);
    RETURN NULL;
  END
  $$;

CREATE TRIGGER ledger_post AFTER INSERT ON public.stock_movements
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_post_stock_movement();

-- ---------------------------------------------------------------------------------------------
-- 3. The month-end entry (monthly mode)
-- ---------------------------------------------------------------------------------------------

-- Source key (stock_month, period id, lock). Brings every stock account to its target: the stored value of all stock
-- movements dated up to the month's last day, by frozen nature. Returns the entry id; NULL when there is nothing to
-- post (ledger off, per_move mode, or no difference). Calling it again returns the same entry.
CREATE FUNCTION app._ledger_post_stock_month(p_company uuid, p_period_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_set    public.ledger_settings;
    v_per    public.fiscal_periods;
    v_from   date;
    v_open   uuid;
    v_lines  jsonb := '[]'::jsonb;
    r        record;
    v_bal    bigint;
    v_diff   bigint;
    v_op     bigint;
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
               coalesce(sum(m.value_centimes) FILTER (WHERE m.movement_type = 'opening' AND app._casablanca_day(m.occurred_at) >= v_from), 0)::bigint AS opened
          FROM public.ledger_item_natures n
          JOIN public.stock_movements m ON m.company_id = n.company_id AND m.item_id = n.item_id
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
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_bal
        FROM public.ledger_lines l WHERE l.company_id = p_company AND l.account_id = r.stock_acc;
      v_diff := r.target - v_bal;
      IF v_diff > 0 THEN
        v_op := least(greatest(r.opened, 0), v_diff);
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', r.stock_acc, 'debit', v_diff));
        IF v_op > 0 THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_open, 'credit', v_op));
        END IF;
        IF v_diff - v_op > 0 THEN
          v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', r.var_acc, 'credit', v_diff - v_op));
        END IF;
      ELSIF v_diff < 0 THEN
        v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', r.var_acc, 'debit', -v_diff),
                                                jsonb_build_object('account_id', r.stock_acc, 'credit', -v_diff));
      END IF;
    END LOOP;

    RETURN app._ledger_post(p_company, 'ST', v_per.end_date, v_per.end_date, 'month_end', 'stock_month', p_period_id, 'lock',
                            'Stock : écriture de fin de mois ' || to_char(v_per.end_date, 'YYYY-MM'), v_lines,
                            CASE WHEN v_per.status = 'locked' THEN 'closing' ELSE 'refuse' END);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Checks (area function; same columns as app.ledger_checks)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_checks_stock(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_cut     date;
    v_upto    date := coalesce(p_as_of, 'infinity'::date);
    r         record;
    v_val     bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    -- Date up to which the stock movements are compared. NULL = per_move without a date: item_costs, as stored.
    IF v_set.stock_posting = 'monthly' THEN
      SELECT greatest(coalesce(max(p.end_date) FILTER (WHERE p.status = 'locked' AND p.end_date <= v_upto), v_set.books_start - 1), v_set.books_start - 1)
        INTO v_cut FROM public.fiscal_periods p WHERE p.company_id = v_company;
    ELSE
      v_cut := p_as_of;
    END IF;

    FOR r IN
      WITH nat AS (
        SELECT i.id AS item_id,
               coalesce(n.nature, CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = i.company_id AND p.stock_item_id = i.id)
                                       THEN 'finished' ELSE v_set.default_item_nature END) AS nature
          FROM public.items i
          LEFT JOIN public.ledger_item_natures n ON n.company_id = i.company_id AND n.item_id = i.id
         WHERE i.company_id = v_company
      ), map AS (
        SELECT n.nature, n.ord, (app._ledger_rule(v_company, n.skey)).account_id AS stock_acc
          FROM (VALUES ('goods', 1, 'stock_goods'), ('raw_material', 2, 'stock_raw'), ('consumable', 3, 'stock_consumable'),
                       ('packaging', 4, 'stock_packaging'), ('finished', 5, 'stock_finished')) AS n (nature, ord, skey)
      ), val AS (
        SELECT nat.nature,
               CASE WHEN v_cut IS NULL
                    THEN coalesce((SELECT sum(c.total_value_centimes) FROM public.item_costs c
                                    JOIN nat x ON x.item_id = c.item_id WHERE c.company_id = v_company AND x.nature = nat.nature), 0)
                    ELSE coalesce((SELECT sum(m.value_centimes) FROM public.stock_movements m
                                    JOIN nat x ON x.item_id = m.item_id WHERE m.company_id = v_company AND x.nature = nat.nature
                                     AND app._casablanca_day(m.occurred_at) <= v_cut), 0)
               END::bigint AS expected,
               coalesce((SELECT sum(m.value_centimes) FROM public.stock_movements m
                          JOIN nat x ON x.item_id = m.item_id WHERE m.company_id = v_company AND x.nature = nat.nature
                           AND app._casablanca_day(m.occurred_at) <= v_upto), 0)::bigint AS today
          FROM (SELECT DISTINCT nature FROM nat) nat
      )
      SELECT a.id AS account_id, a.code AS account_code, sum(coalesce(val.expected, 0))::bigint AS expected,
             sum(coalesce(val.today, 0))::bigint AS today
        FROM map
        JOIN public.ledger_accounts a ON a.company_id = v_company AND a.id = map.stock_acc
        LEFT JOIN val ON val.nature = map.nature
       GROUP BY a.id, a.code
       ORDER BY a.code
    LOOP
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v_val
        FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = r.account_id AND l.entry_date <= v_upto;
      RETURN QUERY SELECT 'stock:' || r.account_code, 'Stock en comptabilité = valeur du stock (compte ' || r.account_code || ')',
                          r.expected, v_val, v_val - r.expected, true;
      IF v_set.stock_posting = 'monthly' THEN
        -- Information: today's value of this account's items, not yet in the books until the month is locked.
        RETURN QUERY SELECT 'stock_today:' || r.account_code, 'Valeur du stock aujourd''hui (compte ' || r.account_code || ', information)',
                            r.today, r.today, 0::bigint, false;
      END IF;
    END LOOP;

    -- Information rows (never blocking): expected = actual = the figure, difference 0.
    SELECT coalesce(sum(m.value_centimes), 0)::bigint INTO v_val
      FROM public.stock_movements m JOIN public.locations l ON l.company_id = m.company_id AND l.id = m.location_id
     WHERE m.company_id = v_company AND l.kind = 'damaged' AND app._casablanca_day(m.occurred_at) <= v_upto;
    RETURN QUERY SELECT 'damaged_stock_value'::text, 'Valeur du stock dans le magasin des abîmés'::text, v_val, v_val, 0::bigint, false;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO v_val
      FROM public.material_usages u
      JOIN public.production_runs pr ON pr.company_id = u.company_id AND pr.id = u.run_id AND pr.status = 'open'
      JOIN public.stock_movements m ON m.id = u.stock_movement_id
     WHERE u.company_id = v_company AND u.status = 'confirmed' AND app._casablanca_day(m.occurred_at) <= v_upto;
    RETURN QUERY SELECT 'open_runs_value'::text, 'Matières sorties pour des fabrications ouvertes'::text, v_val, v_val, 0::bigint, false;

    SELECT coalesce(sum(m.value_centimes), 0)::bigint INTO v_val
      FROM public.receipt_lines rl
      JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id AND rc.status = 'posted'
      JOIN public.stock_movements m ON m.id = rl.stock_movement_id
     WHERE rl.company_id = v_company AND app._casablanca_day(m.occurred_at) <= v_upto
       AND NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines sl
                         JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
                        WHERE sl.company_id = rl.company_id AND sl.receipt_line_id = rl.id AND si.status = 'confirmed'
                          AND (si.invoice_date IS NULL OR si.invoice_date <= v_upto));
    RETURN QUERY SELECT 'received_not_billed'::text, 'Réceptions sans facture fournisseur'::text, v_val, v_val, 0::bigint, false;

    SELECT coalesce(sum(sl.line_total_centimes - sl.vat_centimes), 0)::bigint INTO v_val
      FROM public.supplier_invoice_lines sl
      JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
     WHERE sl.company_id = v_company AND si.status = 'confirmed' AND si.kind = 'invoice' AND sl.item_id IS NOT NULL
       AND (si.invoice_date IS NULL OR si.invoice_date <= v_upto)
       AND coalesce((SELECT n.nature FROM public.ledger_item_natures n WHERE n.company_id = sl.company_id AND n.item_id = sl.item_id),
                    CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = sl.company_id AND p.stock_item_id = sl.item_id)
                         THEN 'finished' ELSE v_set.default_item_nature END) = 'finished';
    RETURN QUERY SELECT 'bought_finished_items'::text, 'Achats d''articles marqués fabriqués'::text, v_val, v_val, 0::bigint, false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Owners and grants (internals are not granted; the check function is read by ledger.view holders)
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_lines_stock_movement(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_stock_movement(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_ledger_post_stock_movement() OWNER TO app_owner;
ALTER FUNCTION app._ledger_post_stock_month(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_stock(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_lines_stock_movement(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_stock_movement(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_ledger_post_stock_movement() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_post_stock_month(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_stock(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app._ledger_checks_stock(date) TO app_user;
