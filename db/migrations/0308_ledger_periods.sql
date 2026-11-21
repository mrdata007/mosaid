-- 0308: fiscal months, legal numbers, year close with accruals and a-nouveaux
-- (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 10, D3 monthly mode, D4 customer advances, D5; REVIEW STOP: money).
--
-- LOCK RULE (plan, Global Constraints; same sentence as 0300 and 0307): the ledger takes ledger_settings (FOR SHARE) and one
-- fiscal_periods row (FOR SHARE) wherever a fact row is written, in the middle of business transactions, not last. So any
-- function that locks ledger_settings or a fiscal period FOR UPDATE (activation, settings save, lock / unlock / close) takes
-- NO other business lock after it. Here, in this order everywhere: ledger_settings (FOR SHARE: a nature change or a settings
-- save holds it FOR UPDATE and then takes a month FOR SHARE, so a lock that held the month first would deadlock with it),
-- then the fiscal year row (close / reopen FOR UPDATE, month lock / unlock FOR SHARE), then the month row FOR UPDATE.
-- Map SQLSTATE 40P01 / 55P03 to a retryable 409 in the API (done in api/src/errors.ts).
-- Lock / unlock / close / reopen of one company also serialise on a per-company advisory lock (taken right after ledger_settings):
-- a lock of month N+1 and an unlock of month N can never run side by side (security read M1).
--
-- What this file adds:
--  1. ledger_period_events: who locked / unlocked / closed / reopened what, with the reason and the count of numbered entries
--     (append-only; its id is what the _once wrappers store in client_events.result_id and rebuild the answer from).
--  2. app.lock_period_once(event, year, month)   periods.close. Oldest open month only (invalid_transition), month finished
--     (invalid_date), a blocking check differs (ledger_mismatch). The checks run first, with no lock, as of the month end; then
--     settings, year, month row; then the month-end entries (stock entry in monthly mode via _ledger_post_stock_month; the move
--     of every customer's unallocated payments to 4421 with its mirror on the next day); then every unnumbered entry of the month
--     gets its legal number per journal and fiscal year, in (date, seq) order, continuing from the highest number given so far
--     (a 'closing' entry may already carry one); then the month flips to locked; then the checks run again as of the month end
--     (never between the stock entry and the flip: in between the stock row shows the whole month as a difference).
--  3. app.unlock_period_once(event, year, month, reason)   owner only. Newest locked month only, never in a closed year
--     (year_closed), never a month whose VAT return is declared (document_linked; app._ledger_period_declared is a stub until
--     Task 13 restates it). Reverses the month's month_end entries (stock month, advances move and its mirror) with the ORIGINAL
--     origin and journal and the same dates; the reversals stay unnumbered until the next lock (the month is open again).
--  4. The month-end entries use a source key of their own per lock: lock:<id of the lock's log row> (ledger_source_events is
--     immutable, so a key burnt by a month that posted nothing or by an unlocked month can never be freed). _ledger_post_stock_month
--     is restated here with an optional third argument (the old two-argument call still works and keeps the key 'lock').
--  5. _ledger_checks_stock restated (verdict-t7 F2 / C3, security read H1): in monthly mode the lock stores on the month
--     (new column fiscal_periods.stock_target, jsonb {stock account id: target}) the target its stock entry brought each stock
--     account to. The check expects exactly that, plus the item-nature reclass entries created after the lock. No snapshot and no
--     xmin test, so a movement created or edited (project_id) after the lock, or committing during the lock, never makes the month
--     differ; the next month entry takes it.
--  6. app.close_fiscal_year_once(event, year) / app.reopen_fiscal_year_once(event, year, reason)  (D5): accrual 4417 for goods
--     received and not billed, the closing entry (classes 6 and 7 into 1191 / 1199), the next fiscal year, the mirror of the
--     accrual, the a-nouveaux pair (zeroing entry on the last day, origin carry_forward; numbered opening entry in journal AN on
--     the first day of the new year, origin opening). The entries that go into a locked month are numbered at once. Reopen reverses
--     them with each entry's own origin (the reports' _ledger_is_pair and the payables check read the origin) and its own number
--     rule (a reversal is numbered at once when the original was).
--  7. app.ledger_periods() and app.ledger_close_checklist(year): reads (no lock, no row created).
--     app._ledger_checks_periods(as_of): rows number_gaps (blocking) and unnumbered_locked (information); the lead unions it into 0313.
--  8. A second writer for REVERSALS only, app._ledger_reverse_entry (it sets reverses_id, which _ledger_post cannot). Task 11's
--     manual reversal is its own function in 0309.
--  9. A guard trigger on ledger_entries: an entry of any source type but the period functions' own can never be inserted into a locked
--     month, even by a writer that read the month as open before waiting for a lock (the concurrent case): it fails period_locked.
--
-- Choices where the plan left room (all in STATUS.md): p_month is the calendar month (the period that contains its first day);
-- the accrual counts only receipts dated on or after books_start (earlier stock is the carry-in); the checklist reads the income
-- tax from the 67 accounts (information only); a reversal at unlock is not numbered at once (the month is open); reopening a year
-- is allowed while a month of the next year is locked (the reversals are numbered at once, "same rule").
-- Error codes raised here that the lead must have in contract/src/errors.ts, api/src/errors.ts and the French labels:
-- ledger_mismatch, ledger_not_live (409 both). No other new code.

-- ---------------------------------------------------------------------------------------------
-- 1. Log of period events
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_period_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  fiscal_year_id uuid NOT NULL,
  period_id      uuid,
  action         text NOT NULL CHECK (action IN ('lock', 'unlock', 'year_close', 'year_reopen')),
  reason         text CHECK (reason IS NULL OR (reason = btrim(reason) AND length(reason) BETWEEN 1 AND 500)),
  numbered_count integer NOT NULL DEFAULT 0 CHECK (numbered_count >= 0),
  "by"           uuid,
  at             timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((action IN ('lock', 'unlock')) = (period_id IS NOT NULL)),
  FOREIGN KEY (company_id, fiscal_year_id) REFERENCES public.fiscal_years (company_id, id),
  FOREIGN KEY (company_id, period_id) REFERENCES public.fiscal_periods (company_id, id),
  FOREIGN KEY (company_id, "by") REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX ledger_period_events_period_idx ON public.ledger_period_events (company_id, period_id, at);
ALTER TABLE public.ledger_period_events OWNER TO app_owner;

CREATE TRIGGER ledger_period_events_immutable BEFORE UPDATE OR DELETE ON public.ledger_period_events
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_period_events_no_truncate BEFORE TRUNCATE ON public.ledger_period_events
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

ALTER TABLE public.ledger_period_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_period_events_select ON public.ledger_period_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_period_events TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Guard: no ordinary entry into a locked month
-- ---------------------------------------------------------------------------------------------

-- _ledger_post reads the month's status, then takes the month FOR SHARE. A lock that commits in between would leave an
-- unnumbered entry in a locked month. This trigger re-reads the status under its own FOR SHARE (the row is re-evaluated after a
-- wait), so the late writer fails period_locked instead. Only the period functions' own source types may enter a locked month
-- (security read M3): an ordinary writer that uses origin 'opening' or 'accrual' is NOT exempt.
CREATE FUNCTION app.tg_ledger_entries_period_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status text;
  BEGIN
    IF NEW.source_type IN ('stock_month', 'advance_move', 'year_close', 'period_reversal') THEN
      RETURN NEW;
    END IF;
    SELECT p.status INTO v_status FROM public.fiscal_periods p
     WHERE p.company_id = NEW.company_id AND NEW.entry_date BETWEEN p.start_date AND p.end_date
       FOR SHARE;
    IF v_status = 'locked' THEN
      RAISE EXCEPTION 'period_locked';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER ledger_entries_period_guard BEFORE INSERT ON public.ledger_entries
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_entries_period_guard();

-- Declared VAT return on a month: none exists before Task 13 (0311), which restates this function.
CREATE FUNCTION app._ledger_period_declared(p_company uuid, p_period_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT false
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Stock: month entry with a key per lock, and the checks (restated from 0306)
-- ---------------------------------------------------------------------------------------------

-- What the month's lock posted for the stock (see header, point 5). NULL for a month locked any other way (test helper).
ALTER TABLE public.fiscal_periods ADD COLUMN stock_target jsonb;
-- The company's highest ledger_entries.seq at the flip: an entry above it was written after the lock (verdict F1b).
ALTER TABLE public.fiscal_periods ADD COLUMN lock_seq bigint;

-- The new third argument changes the signature: the old one goes (nothing depends on it).
DROP FUNCTION app._ledger_post_stock_month(uuid, uuid);

-- Source key (stock_month, period id, lock) when called with two arguments (as before), (stock_month, period id, lock:<log id>)
-- when the month lock passes its log id. Everything else is the 0306 body.

CREATE FUNCTION app._ledger_post_stock_month(p_company uuid, p_period_id uuid, p_lock uuid DEFAULT NULL) RETURNS uuid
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
      -- The target of this stock account: the lock stores it on the month (what the lock posted is what the check expects).
      v_targets := v_targets || jsonb_build_object(r.stock_acc::text, r.target);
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

    PERFORM set_config('app.ledger_stock_target', v_targets::text, true);
    RETURN app._ledger_post(p_company, 'ST', v_per.end_date, v_per.end_date, 'month_end', 'stock_month', p_period_id,
                            CASE WHEN p_lock IS NULL THEN 'lock' ELSE 'lock:' || p_lock::text END,
                            'Stock : écriture de fin de mois ' || to_char(v_per.end_date, 'YYYY-MM'), v_lines,
                            CASE WHEN v_per.status = 'locked' THEN 'closing' ELSE 'refuse' END);
  END
  $$;

-- _ledger_checks_stock: 0306 body, plus the created-after-the-lock filter of the monthly expected value (verdict-t7 F2).
CREATE OR REPLACE FUNCTION app._ledger_checks_stock(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_set     public.ledger_settings;
    v_cut     date;
    v_upto    date := coalesce(p_as_of, 'infinity'::date);
    r         record;
    v_val     bigint;
    v_tgt     jsonb;
    v_lock_seq bigint;
    v_exp     bigint;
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
    -- 0308 (verdict F2 / C3, security read H1): a month locked by app.lock_period_once stores, per stock account, the target its
    -- entry brought the books to. The check expects exactly that (corrected for the item-nature reclass entries made after, and dated after, the lock), so
    -- a movement created later, committing during the lock, or edited afterwards (project_id) never changes the expected value;
    -- the next month entry takes it. A month locked any other way (no stored target) keeps the plain movement rule.
    IF v_set.stock_posting = 'monthly' THEN
      SELECT p.stock_target, p.lock_seq INTO v_tgt, v_lock_seq FROM public.fiscal_periods p
       WHERE p.company_id = v_company AND p.status = 'locked' AND p.end_date = v_cut;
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
      ), mv AS MATERIALIZED (
        -- Speed (Fix A): the Casablanca day of each movement is computed once here, not once per nature and per sum.
        SELECT m.item_id, m.value_centimes, app._casablanca_day(m.occurred_at) AS day
          FROM public.stock_movements m WHERE m.company_id = v_company
      ), val AS (
        SELECT nat.nature,
               CASE WHEN v_cut IS NULL
                    THEN coalesce((SELECT sum(c.total_value_centimes) FROM public.item_costs c
                                    JOIN nat x ON x.item_id = c.item_id WHERE c.company_id = v_company AND x.nature = nat.nature), 0)
                    ELSE coalesce((SELECT sum(m.value_centimes) FROM mv m
                                    JOIN nat x ON x.item_id = m.item_id WHERE x.nature = nat.nature
                                     AND m.day <= v_cut), 0)
               END::bigint AS expected,
               coalesce((SELECT sum(m.value_centimes) FROM mv m
                          JOIN nat x ON x.item_id = m.item_id WHERE x.nature = nat.nature
                           AND m.day <= v_upto), 0)::bigint AS today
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
        FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = r.account_id AND l.entry_date <= v_upto
           AND l.entry_id <> ALL (v_zero);
      v_exp := r.expected;
      IF v_tgt IS NOT NULL THEN
        -- The stored target is by the natures at the lock. A nature change made AFTER the lock (entry seq above the month's lock_seq)
        -- and dated up to the as-of day moved value the target does not hold: add it. One made BEFORE the lock but dated after the
        -- as-of day is in the target and not in the books at that day: take it out.
        SELECT coalesce((v_tgt ->> r.account_id::text)::bigint, 0)
               + coalesce((SELECT sum(l.debit_centimes - l.credit_centimes)
                             FROM public.ledger_lines l
                             JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                            WHERE l.company_id = v_company AND l.account_id = r.account_id AND e.source_type = 'ledger_item_nature'
                              AND e.seq > coalesce(v_lock_seq, 0) AND l.entry_date <= v_upto), 0)
               - coalesce((SELECT sum(l.debit_centimes - l.credit_centimes)
                             FROM public.ledger_lines l
                             JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id
                            WHERE l.company_id = v_company AND l.account_id = r.account_id AND e.source_type = 'ledger_item_nature'
                              AND e.seq <= coalesce(v_lock_seq, 0) AND l.entry_date > v_upto), 0)
          INTO v_exp;
      END IF;
      RETURN QUERY SELECT 'stock:' || r.account_code, 'Stock en comptabilité = valeur du stock (compte ' || r.account_code || ')',
                          v_exp, v_val, v_val - v_exp, true;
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

-- Entries an as-of check leaves out (plan rev 5 M2): the year-end zeroing entry (origin carry_forward) dated exactly on the as-of day,
-- since its opening entry only comes the next day. Empty for any other day. Internal: the check functions call it.
CREATE FUNCTION app._ledger_zeroing_ids(p_company uuid, p_as_of date) RETURNS uuid[]
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(e.id), '{}'::uuid[]) FROM public.ledger_entries e
     WHERE e.company_id = p_company AND e.origin = 'carry_forward' AND e.entry_date = p_as_of
  $$;
ALTER FUNCTION app._ledger_zeroing_ids(uuid, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ledger_zeroing_ids(uuid, date) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 4. Advances: the unallocated part of customer payments moves to 4421 at month end (D4)
-- ---------------------------------------------------------------------------------------------

-- Per customer: the payments the ledger holds on the customer account (a first status entry exists, status on the last day not
-- bounced / cancelled) minus what is allocated to invoices on that day. An allocation made in the same transaction as its
-- payment counts from the payment date (the usual case: a payment recorded with its allocations); a later one from the day it
-- was made; a released one stops counting on its release day. Writes Dr customers / Cr customer_advances (customer on both lines)
-- dated the last day, and the mirror on the next day. Source keys (advance_move, period, lock:<log id>[:mirror]). Returns the
-- month-end entry id (NULL when nobody has an advance). Not granted: called by the month lock only.
CREATE FUNCTION app._ledger_post_advances_month(p_company uuid, p_period_id uuid, p_lock uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_per   public.fiscal_periods;
    v_cust  uuid;
    v_adv   uuid;
    v_lines jsonb;
    v_back  jsonb;
    v_entry uuid;
    v_key   text := 'lock:' || p_lock::text;
    v_month text;
  BEGIN
    SELECT * INTO v_per FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = p_period_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cust := (app._ledger_rule(p_company, 'customers')).account_id;
    v_adv := (app._ledger_rule(p_company, 'customer_advances')).account_id;
    v_month := to_char(v_per.end_date, 'YYYY-MM');
    WITH q AS (
      SELECT p.customer_id, sum(p.amount_centimes - coalesce(a.alloc, 0))::bigint AS adv
        FROM public.payments p
        JOIN LATERAL (SELECT h.status FROM public.payment_status_history h
                       WHERE h.company_id = p.company_id AND h.payment_id = p.id AND h.on_day <= v_per.end_date
                       ORDER BY h.seq DESC LIMIT 1) st ON true
        LEFT JOIN LATERAL (SELECT sum(al.amount_centimes) AS alloc
                             FROM public.payment_allocations al
                            WHERE al.company_id = p.company_id AND al.payment_id = p.id
                              AND CASE WHEN al.created_at = p.created_at THEN p.paid_on ELSE app._casablanca_day(al.created_at) END <= v_per.end_date
                              AND (al.released_at IS NULL OR app._casablanca_day(al.released_at) > v_per.end_date)) a ON true
       WHERE p.company_id = p_company AND p.direction = 'in' AND st.status::text NOT IN ('bounced', 'cancelled')
         AND EXISTS (SELECT 1 FROM public.ledger_entries e
                      WHERE e.company_id = p.company_id AND e.source_type = 'payment' AND e.source_id = p.id AND e.entry_date <= v_per.end_date)
       GROUP BY p.customer_id
      HAVING sum(p.amount_centimes - coalesce(a.alloc, 0)) > 0
    ), r AS (
      -- Plan rev 5 M8: only what is really a credit moves. Per customer the lesser of the unallocated cleared payments and the net
      -- credit balance on the customers account at the month end: a payment not yet matched to an open invoice is not an advance.
      SELECT q.customer_id,
             least(q.adv, coalesce((SELECT -sum(l.debit_centimes - l.credit_centimes) FROM public.ledger_lines l
                                     WHERE l.company_id = p_company AND l.account_id = v_cust AND l.customer_id = q.customer_id
                                       AND l.entry_date <= v_per.end_date), 0))::bigint AS adv
        FROM q
    )
    SELECT coalesce(jsonb_agg(z.j ORDER BY z.ord, z.cid), '[]'::jsonb) INTO v_lines
      FROM (SELECT 1 AS ord, r.customer_id AS cid,
                   jsonb_build_object('account_id', v_cust, 'debit', r.adv, 'customer_id', r.customer_id, 'label', 'Avance client') AS j FROM r WHERE r.adv > 0
            UNION ALL
            SELECT 2, r.customer_id,
                   jsonb_build_object('account_id', v_adv, 'credit', r.adv, 'customer_id', r.customer_id, 'label', 'Avance client') FROM r WHERE r.adv > 0) z;
    v_entry := app._ledger_post(p_company, 'OD', v_per.end_date, v_per.end_date, 'month_end', 'advance_move', p_period_id, v_key,
                                'Avances clients : virement vers 4421, fin ' || v_month, v_lines, 'refuse');
    IF v_entry IS NOT NULL THEN
      SELECT jsonb_agg(jsonb_build_object('account_id', e -> 'account_id', 'debit', e -> 'credit', 'credit', e -> 'debit',
                                          'customer_id', e -> 'customer_id', 'label', e -> 'label'))
        INTO v_back FROM jsonb_array_elements(v_lines) AS e;
      PERFORM app._ledger_post(p_company, 'OD', v_per.end_date + 1, v_per.end_date + 1, 'month_end', 'advance_move', p_period_id,
                               v_key || ':mirror', 'Avances clients : extourne de ' || v_month, v_back, 'refuse');
    END IF;
    RETURN v_entry;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Legal numbers
-- ---------------------------------------------------------------------------------------------

-- Gives every unnumbered entry dated in the month its number: per journal, in (date, seq) order, continuing from the highest
-- number the journal already has in that fiscal year (entries numbered at once by a 'closing' post count). Returns how many.
CREATE FUNCTION app._ledger_number_period(p_company uuid, p_period_id uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_per public.fiscal_periods;
    v_n   integer;
  BEGIN
    SELECT * INTO v_per FROM public.fiscal_periods p WHERE p.company_id = p_company AND p.id = p_period_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    WITH todo AS (
      SELECT e.id, e.journal_id,
             row_number() OVER (PARTITION BY e.journal_id ORDER BY e.entry_date, e.seq) AS rn
        FROM public.ledger_entries e
       WHERE e.company_id = p_company AND e.entry_date BETWEEN v_per.start_date AND v_per.end_date AND e.number IS NULL
    ), base AS (
      SELECT x.journal_id, max(x.number) AS m
        FROM public.ledger_entries x
       WHERE x.company_id = p_company AND x.fiscal_year_id = v_per.fiscal_year_id AND x.number IS NOT NULL
         AND x.journal_id IN (SELECT t.journal_id FROM todo t)
       GROUP BY x.journal_id
    ), upd AS (
      UPDATE public.ledger_entries e
         SET number = coalesce(b.m, 0) + t.rn, fiscal_year_id = v_per.fiscal_year_id
        FROM todo t LEFT JOIN base b ON b.journal_id = t.journal_id
       WHERE e.company_id = p_company AND e.id = t.id
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_n FROM upd;
    RETURN v_n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Reversal of one entry (period functions only)
-- ---------------------------------------------------------------------------------------------

-- Same journal, same ORIGIN, same dates and tags, sides swapped, reverses_id set (_ledger_post cannot set it). Idempotent per
-- original (reverses_id is unique). p_number_if_numbered: the reversal gets the next number of its journal and year at once when
-- the original had one (year-close entries); otherwise it waits for the month lock. The caller manages the lock state.
CREATE FUNCTION app._ledger_reverse_entry(p_company uuid, p_entry uuid, p_source_type text, p_source_id uuid, p_source_event text,
                                          p_label text, p_number_if_numbered boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o      public.ledger_entries;
    v_new  uuid;
    v_year uuid;
  BEGIN
    SELECT * INTO o FROM public.ledger_entries e WHERE e.company_id = p_company AND e.id = p_entry;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.id INTO v_new FROM public.ledger_entries x WHERE x.company_id = p_company AND x.reverses_id = p_entry;
    IF FOUND THEN
      RETURN v_new;
    END IF;
    INSERT INTO public.ledger_entries (company_id, journal_id, entry_date, doc_date, origin, source_type, source_id, source_event,
                                       label, reverses_id, crossed_year, total_centimes, created_by)
    VALUES (p_company, o.journal_id, o.entry_date, o.doc_date, o.origin, p_source_type, p_source_id, p_source_event,
            left(coalesce(p_label, ''), 500), o.id, false, o.total_centimes,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = app.current_user_id()))
    RETURNING id INTO v_new;
    INSERT INTO public.ledger_lines (company_id, entry_id, line_no, account_id, debit_centimes, credit_centimes, label, customer_id,
                                     supplier_id, project_id, cash_register_id, vat_rate_bp, vat_base_centimes, entry_date)
    SELECT l.company_id, v_new, l.line_no, l.account_id, l.credit_centimes, l.debit_centimes, l.label, l.customer_id,
           l.supplier_id, l.project_id, l.cash_register_id, l.vat_rate_bp, l.vat_base_centimes, l.entry_date
      FROM public.ledger_lines l WHERE l.company_id = p_company AND l.entry_id = o.id;
    INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
    VALUES (p_company, p_source_type, p_source_id, p_source_event, v_new, 'posted');
    IF p_number_if_numbered AND o.number IS NOT NULL THEN
      v_year := o.fiscal_year_id;
      UPDATE public.ledger_entries e
         SET number = (SELECT coalesce(max(x.number), 0) + 1 FROM public.ledger_entries x
                        WHERE x.company_id = p_company AND x.journal_id = o.journal_id AND x.fiscal_year_id = v_year),
             fiscal_year_id = v_year
       WHERE e.company_id = p_company AND e.id = v_new;
    END IF;
    RETURN v_new;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Goods received and not billed, as of a day (year-end accrual lines)
-- ---------------------------------------------------------------------------------------------

-- Lines of the accrual: Dr the purchase account of each item nature, Cr supplier_accruals (one line per supplier). Value = the
-- stored value of the movement of each receipt line dated on or before p_as_of and on or after books_start (earlier stock is the
-- carry-in), not covered by a confirmed bill dated on or before p_as_of (a bill without a date counts as covered). A finished
-- item goes to purchase_goods, as the bill would. '[]' when there is nothing.
CREATE FUNCTION app._ledger_unbilled_lines(p_company uuid, p_as_of date) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_set   public.ledger_settings;
    v_acc   uuid;
    v_lines jsonb;
  BEGIN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = p_company;
    IF NOT FOUND THEN
      RETURN '[]'::jsonb;
    END IF;
    v_acc := (app._ledger_rule(p_company, 'supplier_accruals')).account_id;
    WITH nb AS (
      SELECT rc.supplier_id,
             coalesce(n.nature, CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = rl.company_id AND p.stock_item_id = rl.item_id)
                                     THEN 'finished' ELSE v_set.default_item_nature END) AS nature,
             m.value_centimes AS v
        FROM public.receipt_lines rl
        JOIN public.receipts rc ON rc.company_id = rl.company_id AND rc.id = rl.receipt_id AND rc.status = 'posted'
        JOIN public.stock_movements m ON m.id = rl.stock_movement_id
        LEFT JOIN public.ledger_item_natures n ON n.company_id = rl.company_id AND n.item_id = rl.item_id
       WHERE rl.company_id = p_company AND m.value_centimes > 0 AND rc.supplier_id IS NOT NULL
         AND app._casablanca_day(m.occurred_at) <= p_as_of
         AND (v_set.books_start IS NULL OR app._casablanca_day(m.occurred_at) >= v_set.books_start)
         AND NOT EXISTS (SELECT 1 FROM public.supplier_invoice_lines sl
                           JOIN public.supplier_invoices si ON si.company_id = sl.company_id AND si.id = sl.supplier_invoice_id
                          WHERE sl.company_id = rl.company_id AND sl.receipt_line_id = rl.id AND si.status = 'confirmed'
                            AND (si.invoice_date IS NULL OR si.invoice_date <= p_as_of))
    ), dr AS (
      SELECT 1 AS ord, k.pkey AS k1, NULL::uuid AS k2,
             jsonb_build_object('account_id', (app._ledger_rule(p_company, k.pkey)).account_id, 'debit', sum(nb.v), 'label', 'Factures non parvenues') AS j
        FROM nb
        JOIN (VALUES ('goods', 'purchase_goods'), ('raw_material', 'purchase_raw'), ('consumable', 'purchase_consumable'),
                     ('packaging', 'purchase_packaging'), ('finished', 'purchase_goods')) AS k (nature, pkey) ON k.nature = nb.nature
       GROUP BY k.pkey
    ), cr AS (
      SELECT 2 AS ord, NULL AS k1, nb.supplier_id AS k2,
             jsonb_build_object('account_id', v_acc, 'credit', sum(nb.v), 'supplier_id', nb.supplier_id, 'label', 'Factures non parvenues') AS j
        FROM nb GROUP BY nb.supplier_id
    )
    SELECT coalesce(jsonb_agg(z.j ORDER BY z.ord, z.k1, z.k2), '[]'::jsonb) INTO v_lines
      FROM (SELECT d.ord, d.k1, d.k2, d.j FROM dr d UNION ALL SELECT c.ord, c.k1, c.k2, c.j FROM cr c) z;
    RETURN v_lines;
  END
  $$;

-- The blocking checks that differ as of a day, as text for the error detail (at most 8: code, expected, actual). NULL when none.
CREATE FUNCTION app._ledger_mismatch_detail(p_as_of date) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT string_agg(x.code || ' (attendu ' || x.expected_centimes || ', comptabilité ' || x.actual_centimes || ')', '; ' ORDER BY x.code)
      FROM (SELECT c.code, c.expected_centimes, c.actual_centimes FROM app.ledger_checks(p_as_of) c
             WHERE c.blocking AND c.diff_centimes <> 0 ORDER BY c.code LIMIT 8) x
  $$;

-- Speed (Fix A): the check after the flip of a month lock. The gate before the flip runs the full set (_ledger_mismatch_detail);
-- the flip only writes the stock month entry, the advances entries and the numbers, and sets the month to locked, so this runs
-- the areas those can move: the core rows (balance), receivables (advances on the customers accounts), payables, treasury (a
-- rule could alias an instrument account), stock, activation and periods (numbering). VAT rows read vat_returns only, which a lock never writes. Same text format as above.
CREATE FUNCTION app._ledger_mismatch_detail_lock(p_as_of date) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_dr      bigint;
    v_cr      bigint;
    v_bad     bigint;
    v_out     text;
  BEGIN
    SELECT coalesce(sum(l.debit_centimes), 0), coalesce(sum(l.credit_centimes), 0) INTO v_dr, v_cr
      FROM public.ledger_lines l WHERE l.company_id = v_company AND l.entry_date <= p_as_of;
    SELECT count(*) INTO v_bad
      FROM public.ledger_unbalanced u
      JOIN public.ledger_entries e ON e.company_id = u.company_id AND e.id = u.entry_id
     WHERE u.company_id = v_company AND e.entry_date <= p_as_of;
    SELECT string_agg(x.code || ' (attendu ' || x.expected_centimes || ', comptabilité ' || x.actual_centimes || ')', '; ' ORDER BY x.code)
      INTO v_out
      FROM (SELECT z.code, z.expected_centimes, z.actual_centimes
              FROM (SELECT 'balanced'::text AS code, v_dr AS expected_centimes, v_cr AS actual_centimes, v_cr - v_dr AS diff_centimes
                    UNION ALL SELECT 'unbalanced_entries', 0::bigint, v_bad, v_bad
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_sales(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_purchases(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_treasury(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_stock(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_activation(p_as_of) a WHERE a.blocking
                    UNION ALL SELECT a.code, a.expected_centimes, a.actual_centimes, a.diff_centimes FROM app._ledger_checks_periods(p_as_of) a WHERE a.blocking) z
             WHERE z.diff_centimes <> 0 ORDER BY z.code LIMIT 8) x;
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Lock a month
-- ---------------------------------------------------------------------------------------------

-- STEP-UP WRITE: the API op (Task 14) adds the PIN. Returns the log row (the count of numbered entries is read from it).
CREATE FUNCTION app.lock_period_once(p_event uuid, p_year integer, p_month integer) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan   -- the checks it runs must be planned for this company and date, never from a cached generic plan
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    v_day     date;
    v_pid     uuid;
    per       public.fiscal_periods;
    v_ystat   text;
    v_log     uuid := gen_random_uuid();
    v_count   integer;
    v_code    text;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_year, p_month)::text);
    v := app._event_begin(p_event, 'ledger_period_lock', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_year IS NULL OR p_month IS NULL OR p_year NOT BETWEEN 2000 AND 2100 OR p_month NOT BETWEEN 1 AND 12 THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    -- Lock rule: the switch row first (FOR SHARE), then the year, then the month.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_period:' || v_company::text, 0));
    v_day := make_date(p_year, p_month, 1);
    v_pid := app._ledger_ensure_period(v_company, v_day);
    IF v_pid IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT * INTO per FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.id = v_pid;
    IF per.end_date >= app.today() THEN
      RAISE EXCEPTION 'invalid_date';   -- the month is not finished
    END IF;
    IF per.start_date IS DISTINCT FROM (SELECT min(p.start_date) FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.status = 'open') THEN
      RAISE EXCEPTION 'invalid_transition';   -- only the oldest open month
    END IF;

    -- The checks first, with no lock on the month, as of the month end (no stock entry exists yet for this month).
    v_code := app._ledger_mismatch_detail(per.end_date);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    SELECT y.status INTO v_ystat FROM public.fiscal_years y WHERE y.company_id = v_company AND y.id = per.fiscal_year_id FOR SHARE;
    IF v_ystat = 'closed' THEN
      RAISE EXCEPTION 'year_closed';
    END IF;
    SELECT * INTO per FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.id = v_pid FOR UPDATE;
    IF per.status <> 'open' OR per.start_date IS DISTINCT FROM (SELECT min(p.start_date) FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.status = 'open') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;

    -- Month-end entries, then the numbers, then the flip, then the checks again.
    PERFORM set_config('app.ledger_stock_target', '', true);
    PERFORM app._ledger_post_stock_month(v_company, per.id, v_log);
    PERFORM app._ledger_post_advances_month(v_company, per.id, v_log);
    v_count := app._ledger_number_period(v_company, per.id);
    UPDATE public.fiscal_periods p
       SET status = 'locked', locked_at = clock_timestamp(), locked_by = app.current_user_id(),
           stock_target = nullif(current_setting('app.ledger_stock_target', true), '')::jsonb,
           lock_seq = (SELECT max(e.seq) FROM public.ledger_entries e WHERE e.company_id = v_company)
     WHERE p.company_id = v_company AND p.id = per.id;
    v_code := app._ledger_mismatch_detail_lock(per.end_date);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    INSERT INTO public.ledger_period_events (id, company_id, fiscal_year_id, period_id, action, numbered_count, "by")
    VALUES (v_log, v_company, per.fiscal_year_id, per.id, 'lock', v_count,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = app.current_user_id()));
    RETURN app._event_end(p_event, 'ledger_period_lock', h, v_log);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Unlock a month
-- ---------------------------------------------------------------------------------------------

-- Owner only (reason required). STEP-UP WRITE: the API op adds the PIN.
CREATE FUNCTION app.unlock_period_once(p_event uuid, p_year integer, p_month integer, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    v_day     date;
    per       public.fiscal_periods;
    v_ystat   text;
    v_log     uuid := gen_random_uuid();
    v_reason  text := btrim(p_reason);
    r         record;
  BEGIN
    v_company := app.require_owner();
    h := md5(jsonb_build_array(p_year, p_month, v_reason)::text);
    v := app._event_begin(p_event, 'ledger_period_unlock', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF v_reason IS NULL OR v_reason = '' OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_year IS NULL OR p_month IS NULL OR p_year NOT BETWEEN 2000 AND 2100 OR p_month NOT BETWEEN 1 AND 12 THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_period:' || v_company::text, 0));
    v_day := make_date(p_year, p_month, 1);
    SELECT * INTO per FROM public.fiscal_periods p WHERE p.company_id = v_company AND v_day BETWEEN p.start_date AND p.end_date;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT y.status INTO v_ystat FROM public.fiscal_years y WHERE y.company_id = v_company AND y.id = per.fiscal_year_id FOR SHARE;
    IF v_ystat = 'closed' THEN
      RAISE EXCEPTION 'year_closed';
    END IF;
    SELECT * INTO per FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.id = per.id FOR UPDATE;
    IF per.status <> 'locked' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (SELECT 1 FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.status = 'locked' AND p.start_date > per.start_date) THEN
      RAISE EXCEPTION 'invalid_transition';   -- only the newest locked month
    END IF;
    IF app._ledger_period_declared(v_company, per.id) THEN
      RAISE EXCEPTION 'document_linked';
    END IF;

    UPDATE public.fiscal_periods p SET status = 'open', locked_at = NULL, locked_by = NULL, stock_target = NULL, lock_seq = NULL
     WHERE p.company_id = v_company AND p.id = per.id;
    -- The month's month-end entries (stock month, advances move and its mirror): reversed, same origin, same dates. The next lock
    -- writes them again under a new key; the reversals are numbered then, with everything else that is new in the month.
    FOR r IN
      SELECT e.id, e.label FROM public.ledger_entries e
       WHERE e.company_id = v_company AND e.source_type IN ('stock_month', 'advance_move') AND e.source_id = per.id
         AND e.origin = 'month_end' AND e.reverses_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ledger_entries x WHERE x.company_id = e.company_id AND x.reverses_id = e.id)
       ORDER BY e.seq DESC
    LOOP
      PERFORM app._ledger_reverse_entry(v_company, r.id, 'period_reversal', r.id, 'unlock:' || v_log::text,
                                        'Annulation (déverrouillage) : ' || r.label, false);
    END LOOP;

    INSERT INTO public.ledger_period_events (id, company_id, fiscal_year_id, period_id, action, reason, numbered_count, "by")
    VALUES (v_log, v_company, per.fiscal_year_id, per.id, 'unlock', v_reason, 0,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = app.current_user_id()));
    RETURN app._event_end(p_event, 'ledger_period_unlock', h, v_log);
  END
  $$;


-- ---------------------------------------------------------------------------------------------
-- 10. Close a fiscal year
-- ---------------------------------------------------------------------------------------------

-- STEP-UP WRITE: the API op adds the PIN. All months locked, older years closed, 8900 at zero. In one transaction holding the year
-- row FOR UPDATE: (1) accrual, (2) closing entry, (3) next year, (4) mirror of the accrual, (5) the a-nouveaux pair. Entries 1, 2 and
-- 5 go into a locked month (or a new year) and are numbered at once; the mirror is an ordinary entry. Source keys (year_close, year,
-- <step>:<log id>): fresh per close, so a close after a reopen never meets a burnt key.
CREATE FUNCTION app.close_fiscal_year_once(p_event uuid, p_fiscal_year_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  SET plan_cache_mode = force_custom_plan   -- the checks it runs must be planned for this company and date, never from a cached generic plan
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    y         public.fiscal_years;
    v_log     uuid := gen_random_uuid();
    v_next    date;
    v_year    text;
    v_8900    bigint;
    v_alines  jsonb;
    v_blines  jsonb;
    v_clines  jsonb;
    v_zero    jsonb;
    v_again   jsonb;
    v_acc     uuid;
    v_close   uuid;
    v_res     bigint;
    v_sum     bigint;
    v_n       integer := 0;
    v_code    text;
  BEGIN
    PERFORM app.require_permission('periods.close');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_fiscal_year_id)::text);
    v := app._event_begin(p_event, 'ledger_year_close', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_period:' || v_company::text, 0));
    SELECT * INTO y FROM public.fiscal_years x WHERE x.company_id = v_company AND x.id = p_fiscal_year_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF y.status <> 'open' THEN
      RAISE EXCEPTION 'year_closed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.fiscal_year_id = y.id AND p.status <> 'locked')
       OR NOT EXISTS (SELECT 1 FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.fiscal_year_id = y.id AND p.end_date = y.end_date)
       OR EXISTS (SELECT 1 FROM public.fiscal_years o WHERE o.company_id = v_company AND o.start_date < y.start_date AND o.status = 'open') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_next := y.end_date + 1;
    v_year := to_char(y.start_date, 'YYYY');

    -- 8900 must be zero (the accountant's opening entry is complete).
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_8900
      FROM public.ledger_lines l
     WHERE l.company_id = v_company AND l.entry_date <= y.end_date
       AND l.account_id = (app._ledger_rule(v_company, 'opening_balance')).account_id;
    IF v_8900 <> 0 THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = 'opening_balance (compte 8900) : solde ' || v_8900::text || ', attendu 0';
    END IF;

    -- (1) Accrual: goods received and not billed, as of the last day.
    v_alines := app._ledger_unbilled_lines(v_company, y.end_date);
    v_acc := app._ledger_post(v_company, 'OD', y.end_date, y.end_date, 'accrual', 'year_close', y.id, 'accrual:' || v_log::text,
                              'Factures non parvenues ' || v_year, v_alines, 'closing');
    IF v_acc IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;

    -- (2) Closing entry: classes 6 and 7 of the year into result_profit / result_loss.
    WITH b AS (
      SELECT l.account_id, a.code, sum(l.debit_centimes - l.credit_centimes) AS bal
        FROM public.ledger_lines l
        JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
       WHERE l.company_id = v_company AND l.entry_date BETWEEN y.start_date AND y.end_date AND a.code ~ '^[67]'
       GROUP BY l.account_id, a.code
      HAVING sum(l.debit_centimes - l.credit_centimes) <> 0
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', b.account_id, 'debit', greatest(-b.bal, 0), 'credit', greatest(b.bal, 0),
                                                 'label', 'Clôture ' || v_year) ORDER BY b.code), '[]'::jsonb),
           coalesce(sum(b.bal), 0)
      INTO v_blines, v_res FROM b;
    -- v_res = debits - credits of classes 6 and 7: negative = profit (credit balance), positive = loss.
    IF v_res < 0 THEN
      v_blines := v_blines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'result_profit')).account_id,
                                                                   'credit', -v_res, 'label', 'Résultat ' || v_year));
    ELSIF v_res > 0 THEN
      v_blines := v_blines || jsonb_build_array(jsonb_build_object('account_id', (app._ledger_rule(v_company, 'result_loss')).account_id,
                                                                   'debit', v_res, 'label', 'Résultat ' || v_year));
    END IF;
    v_close := app._ledger_post(v_company, 'OD', y.end_date, y.end_date, 'closing', 'year_close', y.id, 'closing:' || v_log::text,
                                'Écriture de clôture ' || v_year, v_blines, 'closing');
    IF v_close IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;

    -- (3) The next fiscal year (and its months) exists.
    IF app._ledger_ensure_period(v_company, v_next) IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- (4) Mirror of the accrual on the first open day of the next year (an ordinary entry, numbered at its month's lock).
    IF v_acc IS NOT NULL THEN
      SELECT jsonb_agg(jsonb_build_object('account_id', e -> 'account_id', 'debit', e -> 'credit', 'credit', e -> 'debit',
                                          'supplier_id', e -> 'supplier_id', 'label', e -> 'label'))
        INTO v_clines FROM jsonb_array_elements(v_alines) AS e;
      PERFORM app._ledger_post(v_company, 'OD', v_next, v_next, 'accrual', 'year_close', y.id, 'mirror:' || v_log::text,
                               'Factures non parvenues ' || v_year || ' : extourne', v_clines, 'slide');
    END IF;

    -- (5) A-nouveaux: every balance-sheet account (classes 1 to 5), per partner and per cash box, to zero on the last day; the
    -- same balances back in a numbered opening entry of journal AN on the first day of the new year. They net to zero.
    SELECT coalesce(jsonb_agg(jsonb_build_object('account_id', x.account_id, 'debit', greatest(-x.bal, 0), 'credit', greatest(x.bal, 0),
                                                 'customer_id', x.customer_id, 'supplier_id', x.supplier_id,
                                                 'cash_register_id', x.cash_register_id, 'label', 'À-nouveaux ' || v_year)
                                     ORDER BY x.code, x.customer_id, x.supplier_id, x.cash_register_id), '[]'::jsonb),
           coalesce(jsonb_agg(jsonb_build_object('account_id', x.account_id, 'debit', greatest(x.bal, 0), 'credit', greatest(-x.bal, 0),
                                                 'customer_id', x.customer_id, 'supplier_id', x.supplier_id,
                                                 'cash_register_id', x.cash_register_id, 'label', 'Ouverture ' || to_char(v_next, 'YYYY'))
                                     ORDER BY x.code, x.customer_id, x.supplier_id, x.cash_register_id), '[]'::jsonb),
           coalesce(sum(x.bal), 0)
      INTO v_zero, v_again, v_sum
      FROM (SELECT l.account_id, a.code, l.customer_id, l.supplier_id, l.cash_register_id,
                   sum(l.debit_centimes - l.credit_centimes) AS bal
              FROM public.ledger_lines l
              JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
             WHERE l.company_id = v_company AND l.entry_date <= y.end_date AND a.code ~ '^[1-5]'
             GROUP BY l.account_id, a.code, l.customer_id, l.supplier_id, l.cash_register_id
            HAVING sum(l.debit_centimes - l.credit_centimes) <> 0) x;
    IF v_sum <> 0 THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = 'classes 1 à 5 : total ' || v_sum::text || ', attendu 0';   -- classes 1 to 5 do not balance: something outside them is not at zero
    END IF;
    IF app._ledger_post(v_company, 'OD', y.end_date, y.end_date, 'carry_forward', 'year_close', y.id, 'carry:' || v_log::text,
                        'À-nouveaux ' || v_year || ' : soldes à zéro', v_zero, 'closing') IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;
    IF app._ledger_post(v_company, 'AN', v_next, v_next, 'opening', 'year_close', y.id, 'opening:' || v_log::text,
                        'À-nouveaux ' || to_char(v_next, 'YYYY') || ' : ouverture', v_again, 'closing') IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;

    UPDATE public.fiscal_years x SET status = 'closed', closing_entry_id = v_close WHERE x.company_id = v_company AND x.id = y.id;

    -- The books must still agree with the documents from the first day of the new year (as of the last day itself the
    -- zeroing entry is in and the opening entry is not, so that one date is never checked).
    v_code := app._ledger_mismatch_detail(v_next);
    IF v_code IS NOT NULL THEN
      RAISE EXCEPTION 'ledger_mismatch' USING DETAIL = v_code;
    END IF;

    INSERT INTO public.ledger_period_events (id, company_id, fiscal_year_id, period_id, action, numbered_count, "by")
    VALUES (v_log, v_company, y.id, NULL, 'year_close', v_n,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = app.current_user_id()));
    RETURN app._event_end(p_event, 'ledger_year_close', h, v_log);
  END
  $$;

-- Owner only, reason required, newest closed year only. Reverses every entry of the close (accrual, closing, mirror, a-nouveaux
-- pair) with the original's origin and journal; a reversal is numbered at once when its original was.
CREATE FUNCTION app.reopen_fiscal_year_once(p_event uuid, p_fiscal_year_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    y         public.fiscal_years;
    v_log     uuid := gen_random_uuid();
    v_reason  text := btrim(p_reason);
    v_n       integer := 0;
    r         record;
    v_rev     uuid;
  BEGIN
    v_company := app.require_owner();
    h := md5(jsonb_build_array(p_fiscal_year_id, v_reason)::text);
    v := app._event_begin(p_event, 'ledger_year_reopen', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF v_reason IS NULL OR v_reason = '' OR length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_period:' || v_company::text, 0));
    SELECT * INTO y FROM public.fiscal_years x WHERE x.company_id = v_company AND x.id = p_fiscal_year_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF y.status <> 'closed'
       OR EXISTS (SELECT 1 FROM public.fiscal_years o WHERE o.company_id = v_company AND o.start_date > y.start_date AND o.status = 'closed') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.fiscal_years x SET status = 'open', closing_entry_id = NULL WHERE x.company_id = v_company AND x.id = y.id;
    FOR r IN
      SELECT e.id, e.label, e.number FROM public.ledger_entries e
       WHERE e.company_id = v_company AND e.source_type = 'year_close' AND e.source_id = y.id AND e.reverses_id IS NULL
         AND NOT EXISTS (SELECT 1 FROM public.ledger_entries x WHERE x.company_id = e.company_id AND x.reverses_id = e.id)
       ORDER BY e.seq DESC
    LOOP
      v_rev := app._ledger_reverse_entry(v_company, r.id, 'period_reversal', r.id, 'reopen:' || v_log::text,
                                         'Annulation (réouverture) : ' || r.label, true);
      IF r.number IS NOT NULL THEN
        v_n := v_n + 1;
      END IF;
    END LOOP;
    INSERT INTO public.ledger_period_events (id, company_id, fiscal_year_id, period_id, action, reason, numbered_count, "by")
    VALUES (v_log, v_company, y.id, NULL, 'year_reopen', v_reason, v_n,
            (SELECT m.user_id FROM public.memberships m WHERE m.company_id = v_company AND m.user_id = app.current_user_id()));
    RETURN app._event_end(p_event, 'ledger_year_reopen', h, v_log);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11. Reads (ledger.view; no lock, no row created)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ledger_periods()
  RETURNS TABLE (period_id uuid, fiscal_year_id uuid, year_start date, year_end date, year_status text, period_no integer,
                 start_date date, end_date date, status text, locked_at timestamptz, entries bigint, unnumbered bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('ledger.view');
    RETURN QUERY
      SELECT p.id, p.fiscal_year_id, y.start_date, y.end_date, y.status, p.period_no::integer, p.start_date, p.end_date, p.status,
             p.locked_at, c.n, c.u
        FROM public.fiscal_periods p
        JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
        CROSS JOIN LATERAL (SELECT count(*)::bigint AS n, count(*) FILTER (WHERE e.number IS NULL)::bigint AS u
                              FROM public.ledger_entries e
                             WHERE e.company_id = p.company_id AND e.entry_date BETWEEN p.start_date AND p.end_date) c
       WHERE p.company_id = v_company
       ORDER BY p.start_date;
  END
  $$;

-- The year-end checklist: information, never blocking. value_centimes is an amount, or a count where the label says so.
CREATE FUNCTION app.ledger_close_checklist(p_fiscal_year_id uuid)
  RETURNS TABLE (code text, label text, value_centimes bigint, done boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    y         public.fiscal_years;
    v         bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO y FROM public.fiscal_years x WHERE x.company_id = v_company AND x.id = p_fiscal_year_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Income tax posted (Dr 6701 / Cr 4453): the 67 accounts of the year [Verify].
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::bigint INTO v
      FROM public.ledger_lines l JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
     WHERE l.company_id = v_company AND l.entry_date BETWEEN y.start_date AND y.end_date AND a.code LIKE '67%';
    RETURN QUERY SELECT 'income_tax'::text, 'Impôt sur les résultats comptabilisé (comptes 67)'::text, v, v <> 0;
    -- Wages: finished production runs of the year (count); the labour of a run is not on the ledger.
    SELECT count(*)::bigint INTO v FROM public.production_runs r
     WHERE r.company_id = v_company AND r.status = 'closed' AND app._casablanca_day(r.closed_at) BETWEEN y.start_date AND y.end_date;
    RETURN QUERY SELECT 'wages'::text, 'Fabrications terminées dans l''année (nombre) : main-d''œuvre à comptabiliser'::text, v, v = 0;
    -- A full stock count dated in the last month (count of adjustment movements).
    SELECT count(*)::bigint INTO v FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.movement_type = 'adjustment'
       AND app._casablanca_day(m.occurred_at) BETWEEN (y.end_date - 30) AND y.end_date;
    RETURN QUERY SELECT 'stock_count'::text, 'Inventaire dans le dernier mois (nombre de lignes d''ajustement)'::text, v, v > 0;
    -- Work in progress: material issued to runs still open.
    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO v
      FROM public.material_usages u
      JOIN public.production_runs pr ON pr.company_id = u.company_id AND pr.id = u.run_id AND pr.status = 'open'
      JOIN public.stock_movements m ON m.id = u.stock_movement_id
     WHERE u.company_id = v_company AND u.status = 'confirmed' AND app._casablanca_day(m.occurred_at) <= y.end_date;
    RETURN QUERY SELECT 'open_runs'::text, 'En-cours : matières sorties pour des fabrications ouvertes'::text, v, v = 0;
    -- Damaged stock: provision.
    SELECT coalesce(sum(m.value_centimes), 0)::bigint INTO v
      FROM public.stock_movements m JOIN public.locations l ON l.company_id = m.company_id AND l.id = m.location_id
     WHERE m.company_id = v_company AND l.kind = 'damaged' AND app._casablanca_day(m.occurred_at) <= y.end_date;
    RETURN QUERY SELECT 'damaged_stock'::text, 'Stock abîmé : provision à constater'::text, v, v = 0;
    -- What the closing will accrue (information).
    SELECT coalesce(sum((e ->> 'debit')::bigint), 0)::bigint INTO v FROM jsonb_array_elements(app._ledger_unbilled_lines(v_company, y.end_date)) AS e;
    RETURN QUERY SELECT 'received_not_billed'::text, 'Réceptions sans facture : factures non parvenues à passer à la clôture'::text, v, v = 0;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 11b. Check rows of this area (the lead adds ONE line to 0313: ... FROM app._ledger_checks_periods(p_as_of) a)
-- ---------------------------------------------------------------------------------------------

-- number_gaps (blocking): journals and years whose legal numbers are not 1..n without a hole. It ignores p_as_of on purpose: after
-- an unlock and a relock the numbers do not follow the dates, so a date cut would show holes that are not there.
-- unnumbered_locked (information): entries dated in a locked month that have no number. The lock function leaves none; a month
-- flipped by the test helper does, so this row never blocks.
CREATE FUNCTION app._ledger_checks_periods(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_gaps    bigint;
    v_un      bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    SELECT count(*) INTO v_gaps
      FROM (SELECT e.journal_id, e.fiscal_year_id
              FROM public.ledger_entries e
             WHERE e.company_id = v_company AND e.number IS NOT NULL
             GROUP BY e.journal_id, e.fiscal_year_id
            HAVING min(e.number) <> 1 OR max(e.number) <> count(*)) g;
    RETURN QUERY SELECT 'number_gaps'::text, 'Numérotation légale sans trou (journaux et exercices en défaut)'::text, 0::bigint, v_gaps, v_gaps, true;
    SELECT count(*) INTO v_un
      FROM public.ledger_entries e
      JOIN public.fiscal_periods p ON p.company_id = e.company_id AND e.entry_date BETWEEN p.start_date AND p.end_date AND p.status = 'locked'
     WHERE e.company_id = v_company AND e.number IS NULL AND (p_as_of IS NULL OR e.entry_date <= p_as_of);
    RETURN QUERY SELECT 'unnumbered_locked'::text, 'Écritures sans numéro dans un mois verrouillé'::text, 0::bigint, v_un, v_un, false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 12. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.tg_ledger_entries_period_guard() OWNER TO app_owner;
ALTER FUNCTION app._ledger_period_declared(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_post_stock_month(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_post_advances_month(uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_number_period(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_mismatch_detail(date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_mismatch_detail_lock(date) OWNER TO app_owner;
ALTER FUNCTION app._ledger_reverse_entry(uuid, uuid, text, uuid, text, text, boolean) OWNER TO app_owner;
ALTER FUNCTION app._ledger_unbilled_lines(uuid, date) OWNER TO app_owner;
ALTER FUNCTION app.lock_period_once(uuid, integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.unlock_period_once(uuid, integer, integer, text) OWNER TO app_owner;
ALTER FUNCTION app.close_fiscal_year_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.reopen_fiscal_year_once(uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_periods(date) OWNER TO app_owner;
ALTER FUNCTION app.ledger_periods() OWNER TO app_owner;
ALTER FUNCTION app.ledger_close_checklist(uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.tg_ledger_entries_period_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_period_declared(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_post_stock_month(uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_post_advances_month(uuid, uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_number_period(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_mismatch_detail(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_mismatch_detail_lock(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_reverse_entry(uuid, uuid, text, uuid, text, text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_unbilled_lines(uuid, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.lock_period_once(uuid, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.unlock_period_once(uuid, integer, integer, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.close_fiscal_year_once(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reopen_fiscal_year_once(uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_periods(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_periods() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ledger_close_checklist(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.lock_period_once(uuid, integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.unlock_period_once(uuid, integer, integer, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.close_fiscal_year_once(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.reopen_fiscal_year_once(uuid, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_periods(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_periods() TO app_user;
GRANT EXECUTE ON FUNCTION app.ledger_close_checklist(uuid) TO app_user;
