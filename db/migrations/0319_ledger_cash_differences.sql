-- CAI-01: observations keep their original suspense accounts. Fiscal year close writes the
-- unsubstantiated remainder of each observation to OD, with its own source and close id.
-- [Verify] The unsigned 22 Nov reference supplies the 6589 and 7589 labels and the IS flags.

ALTER TABLE public.ledger_extra_accounts
  ADD COLUMN cash_close_kind text UNIQUE CHECK (cash_close_kind IN ('shortage', 'surplus'));
ALTER TABLE public.ledger_accounts
  ADD COLUMN is_non_deductible boolean NOT NULL DEFAULT false;

INSERT INTO public.ledger_extra_accounts (code, name, cash_close_kind) VALUES
  ('6589', 'Autres charges non courantes', 'shortage'),
  ('7589', 'Autres produits non courants', 'surplus');

-- [Verify] This provisional leaf is available for explicit account setup under art. 117.
-- The default RAS rule and historical entries keep their current account.
INSERT INTO public.ledger_extra_accounts (code, name) VALUES
  ('34553', 'État – RAS de TVA subie (art. 117)');

-- The ordinary chart seed applies the account flag on insertion for new companies.
CREATE OR REPLACE FUNCTION app._seed_ledger_accounts(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH src AS (
      SELECT gen_random_uuid() AS id, c.code, c.name, c.level > 3 AS postable, true AS from_template, false AS technical, c.partner_kind, false AS is_non_deductible
        FROM public.cgnc_accounts c
      UNION ALL
      SELECT gen_random_uuid(), x.code, x.name, true, false, true, x.partner_kind, coalesce(x.cash_close_kind = 'shortage', false)
        FROM public.ledger_extra_accounts x
       WHERE NOT EXISTS (SELECT 1 FROM public.cgnc_accounts c WHERE c.code = x.code)
    )
    INSERT INTO public.ledger_accounts (id, company_id, code, name, parent_id, is_group, from_template, technical, partner_kind, is_non_deductible)
    SELECT s.id, p_company, s.code, s.name,
           (SELECT p.id FROM generate_series(length(s.code) - 1, 1, -1) AS g (n) JOIN src p ON p.code = left(s.code, g.n) ORDER BY g.n DESC LIMIT 1),
           NOT s.postable, s.from_template, s.technical, s.partner_kind, s.is_non_deductible
      FROM src s
    ON CONFLICT (company_id, code) DO NOTHING
  $$;

-- Existing companies get the new pilot accounts with their existing parent ids.
INSERT INTO public.ledger_accounts AS a
  (company_id, code, name, parent_id, technical, is_non_deductible)
SELECT p.company_id, x.code, x.name, p.id, true, x.cash_close_kind = 'shortage'
  FROM public.ledger_extra_accounts x
  JOIN public.ledger_accounts p ON p.code = left(x.code, length(x.code) - 1)
 WHERE x.cash_close_kind IS NOT NULL
ON CONFLICT (company_id, code) DO UPDATE
  SET is_non_deductible = excluded.is_non_deductible
  WHERE a.is_non_deductible IS DISTINCT FROM excluded.is_non_deductible;

-- Preserve a company's own account when this code is already occupied.
INSERT INTO public.ledger_accounts (company_id, code, name, parent_id, technical)
SELECT p.company_id, x.code, x.name, p.id, true
  FROM public.ledger_extra_accounts x
  JOIN public.ledger_accounts p ON p.code = left(x.code, length(x.code) - 1)
 WHERE x.code = '34553'
ON CONFLICT (company_id, code) DO NOTHING;

-- Private, append-only link between a supporting OD entry and just one cash observation.
-- The accountant uses the existing manual journal workflow and its permission and PIN.
CREATE TABLE app.ledger_cash_count_explanations (
  company_id uuid NOT NULL,
  count_id uuid NOT NULL,
  entry_id uuid NOT NULL,
  amount_centimes bigint NOT NULL CHECK (amount_centimes > 0),
  PRIMARY KEY (company_id, entry_id),
  FOREIGN KEY (company_id, count_id) REFERENCES public.cash_movements (company_id, id),
  FOREIGN KEY (company_id, entry_id) REFERENCES public.ledger_entries (company_id, id)
);
ALTER TABLE app.ledger_cash_count_explanations OWNER TO app_owner;
ALTER TABLE app.ledger_cash_count_explanations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.ledger_cash_count_explanations FROM PUBLIC;
CREATE INDEX ledger_cash_count_explanations_count_idx ON app.ledger_cash_count_explanations (company_id, count_id);
CREATE TRIGGER ledger_cash_count_explanations_immutable BEFORE UPDATE OR DELETE ON app.ledger_cash_count_explanations
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_immutable();
CREATE TRIGGER ledger_cash_count_explanations_no_truncate BEFORE TRUNCATE ON app.ledger_cash_count_explanations
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_ledger_immutable();

-- Read the actual posted suspense line, rather than today's rule, so changing a rule cannot
-- redirect a historical reclassification. The cash line is the one tagged with the register.
CREATE FUNCTION app._ledger_open_cash_counts(p_company uuid, p_through date, p_count uuid DEFAULT NULL)
  RETURNS TABLE (count_id uuid, observed_on date, suspense_id uuid, shortage boolean, remaining bigint)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$
    SELECT m.id, e.entry_date, l.account_id, m.amount_centimes < 0,
           abs(m.amount_centimes) - coalesce((
             SELECT sum(x.amount_centimes)::bigint
               FROM app.ledger_cash_count_explanations x
               JOIN public.ledger_entries supporting ON supporting.company_id = x.company_id AND supporting.id = x.entry_id
              WHERE x.company_id = p_company AND x.count_id = m.id AND supporting.entry_date <= p_through
                AND NOT EXISTS (SELECT 1 FROM public.ledger_entries r
                                 WHERE r.company_id = p_company AND r.reverses_id = x.entry_id AND r.entry_date <= p_through)
           ), 0)
      FROM public.cash_movements m
      JOIN public.ledger_entries e ON e.company_id = m.company_id AND e.source_type = 'cash_movement'
                                  AND e.source_id = m.id AND e.source_event = 'move'
      JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id AND l.cash_register_id IS NULL
     WHERE m.company_id = p_company AND m.kind = 'count_adjustment' AND e.entry_date <= p_through
       AND (p_count IS NULL OR m.id = p_count)
       AND NOT EXISTS (
         SELECT 1 FROM public.ledger_entries c
          WHERE c.company_id = p_company AND c.source_type = 'cash_count_close' AND c.source_id = m.id
            AND NOT EXISTS (SELECT 1 FROM public.ledger_entries r WHERE r.company_id = p_company AND r.reverses_id = c.id)
       )
  $$;

CREATE FUNCTION app._ledger_close_cash_counts(p_company uuid, p_start date, p_end date, p_close uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
    final_account uuid;
    posted integer := 0;
  BEGIN
    FOR r IN SELECT * FROM app._ledger_open_cash_counts(p_company, p_end)
              WHERE remaining > 0 AND observed_on >= p_start ORDER BY observed_on, count_id
    LOOP
      SELECT a.id INTO final_account
        FROM public.ledger_extra_accounts x
        JOIN public.ledger_accounts a ON a.company_id = p_company AND a.code = x.code
       WHERE x.cash_close_kind = CASE WHEN r.shortage THEN 'shortage' ELSE 'surplus' END
         AND a.is_non_deductible = r.shortage;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'rule_missing';
      END IF;
      -- No cash-register tag here. The close never changes physical cash, whose check
      -- sums tagged lines. The source is the movement that identifies the cash register.
      IF app._ledger_post(p_company, 'OD', p_end, p_end, 'month_end', 'cash_count_close', r.count_id,
        'close:' || p_close::text, 'Régularisation d’un écart de caisse non justifié',
        jsonb_build_array(
          jsonb_build_object('account_id', CASE WHEN r.shortage THEN final_account ELSE r.suspense_id END, 'debit', r.remaining),
          jsonb_build_object('account_id', CASE WHEN r.shortage THEN r.suspense_id ELSE final_account END, 'credit', r.remaining)
        ), 'closing') IS NOT NULL THEN
        posted := posted + 1;
      END IF;
    END LOOP;
    RETURN posted;
  END
  $$;

-- A linked explanation may be reversed while its fiscal year is open. A later fiscal
-- year cannot undo an explanation after the observation went through the annual close.
CREATE FUNCTION app.tg_cash_count_explanation_reversal() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    explanation_year uuid;
  BEGIN
    SELECT y.id INTO explanation_year
      FROM app.ledger_cash_count_explanations x
      JOIN public.ledger_entries e ON e.company_id = x.company_id AND e.id = x.entry_id
      JOIN public.fiscal_years y ON y.company_id = e.company_id AND e.entry_date BETWEEN y.start_date AND y.end_date
     WHERE x.company_id = NEW.company_id AND x.entry_id = NEW.reverses_id;
    IF FOUND THEN
      IF NOT EXISTS (SELECT 1 FROM public.fiscal_years y
                      WHERE y.company_id = NEW.company_id AND y.id = explanation_year
                        AND NEW.entry_date BETWEEN y.start_date AND y.end_date) THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      PERFORM 1 FROM public.fiscal_periods p WHERE p.company_id = NEW.company_id AND p.fiscal_year_id = explanation_year
        AND p.status = 'open' AND NEW.entry_date BETWEEN p.start_date AND p.end_date FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'period_locked';
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;

CREATE TRIGGER ledger_cash_count_explanation_reversal AFTER INSERT ON public.ledger_entries
  FOR EACH ROW WHEN (NEW.source_type = 'ledger_reversal' AND NEW.reverses_id IS NOT NULL)
  EXECUTE FUNCTION app.tg_cash_count_explanation_reversal();

ALTER FUNCTION app._ledger_open_cash_counts(uuid, date, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_close_cash_counts(uuid, date, date, uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_cash_count_explanation_reversal() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._ledger_open_cash_counts(uuid, date, uuid), app._ledger_close_cash_counts(uuid, date, date, uuid),
  app.tg_cash_count_explanation_reversal() FROM PUBLIC;

-- Only the internal annual adjustment is allowed to write to the last locked month.
CREATE OR REPLACE FUNCTION app.tg_ledger_entries_period_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status text;
  BEGIN
    IF NEW.source_type IN ('stock_month', 'advance_move', 'year_close', 'period_reversal')
       OR (NEW.source_type = 'cash_count_close' AND NEW.origin = 'month_end') THEN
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

-- Restate the current public fiscal-year close and reopen entry points from 0308.
CREATE OR REPLACE FUNCTION app.close_fiscal_year_once(p_event uuid, p_fiscal_year_id uuid) RETURNS uuid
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

    -- CAI-01 contributes to this year's result before the result and carry-forward are computed.
    v_n := v_n + app._ledger_close_cash_counts(v_company, y.start_date, y.end_date, v_log);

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

CREATE OR REPLACE FUNCTION app.reopen_fiscal_year_once(p_event uuid, p_fiscal_year_id uuid, p_reason text) RETURNS uuid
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
       WHERE e.company_id = v_company AND ((e.source_type = 'year_close' AND e.source_id = y.id)
           OR (e.source_type = 'cash_count_close' AND e.fiscal_year_id = y.id))
         AND e.reverses_id IS NULL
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

-- Extend the existing manual entry function from 0309 with a typed observation link.
CREATE FUNCTION app.post_ledger_entry_once(p_event uuid, p_journal text, p_date date, p_label text, p_ref text, p_lines jsonb, p_cash_count_id uuid)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_set     public.ledger_settings;
    v_lines   jsonb := '[]'::jsonb;
    r         record;
    a         public.ledger_accounts;
    v_ds      text;
    v_cs      text;
    v_d       bigint;
    v_c       bigint;
    v_acc     text;
    v_cust    uuid;
    v_sup     uuid;
    v_proj    uuid;
    v_lab     text;
    v_label   text;
    v_entry   uuid;
    v_count   record;
    v_per     public.fiscal_periods;
    v_count_date date;
    v_year public.fiscal_years;
    v_period_id uuid;
    v_clear   bigint;
  BEGIN
    PERFORM app.require_permission('ledger.post_manual');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_journal, p_date, p_label, coalesce(p_ref, ''), p_lines)::text);
    IF p_cash_count_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_cash_count_id)::text);
    END IF;
    v := app._event_begin(p_event, 'ledger_manual', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR SHARE;
    IF NOT FOUND OR NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;

    IF p_journal IS NULL OR p_journal NOT IN ('OD', 'BQ', 'AN') OR p_date IS NULL OR p_date > app.today()
       OR nullif(btrim(coalesce(p_label, '')), '') IS NULL OR length(btrim(p_label)) > 200
       OR length(btrim(coalesce(p_ref, ''))) > 100
       OR jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) < 2 OR jsonb_array_length(p_lines) > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    -- AN by hand is the go-live opening only, inside the first fiscal year (0240 _ledger_is_pair would hide a later one).
    IF p_journal = 'AN' AND p_date >= (app._ledger_year_start(v_set.fiscal_start_month, v_set.books_start) + interval '1 year')::date THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    FOR r IN SELECT el.elem, el.ord FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS el (elem, ord) ORDER BY el.ord LOOP
      IF jsonb_typeof(r.elem) <> 'object'
         OR EXISTS (SELECT 1 FROM jsonb_object_keys(r.elem) k
                     WHERE k NOT IN ('account', 'account_id', 'debit', 'credit', 'label', 'customer_id', 'supplier_id', 'project_id')) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Amounts: positive integer centimes, exactly one side.
      IF (r.elem ? 'debit' AND jsonb_typeof(r.elem -> 'debit') <> 'number')
         OR (r.elem ? 'credit' AND jsonb_typeof(r.elem -> 'credit') <> 'number') THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_ds := coalesce(r.elem ->> 'debit', '0');
      v_cs := coalesce(r.elem ->> 'credit', '0');
      IF v_ds !~ '^[0-9]{1,15}$' OR v_cs !~ '^[0-9]{1,15}$' THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_d := v_ds::bigint;
      v_c := v_cs::bigint;
      IF (v_d > 0) = (v_c > 0) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      -- Account: by code or by id, of this company.
      IF (r.elem ? 'account') = (r.elem ? 'account_id') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF r.elem ? 'account' THEN
        v_acc := r.elem ->> 'account';
        IF jsonb_typeof(r.elem -> 'account') <> 'string' OR v_acc !~ '^[0-9]{1,10}$' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT * INTO a FROM public.ledger_accounts x WHERE x.company_id = v_company AND x.code = v_acc;
      ELSE
        v_acc := r.elem ->> 'account_id';
        IF jsonb_typeof(r.elem -> 'account_id') <> 'string' OR v_acc !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        SELECT * INTO a FROM public.ledger_accounts x WHERE x.company_id = v_company AND x.id = v_acc::uuid;
      END IF;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF app._ledger_is_control(a.id) THEN
        RAISE EXCEPTION 'control_account';
      END IF;
      -- Tags: the partner the account asks for (and no other), the project.
      v_cust := NULL;
      v_sup := NULL;
      v_proj := NULL;
      IF (r.elem ? 'customer_id' AND jsonb_typeof(r.elem -> 'customer_id') <> 'string')
         OR (r.elem ? 'supplier_id' AND jsonb_typeof(r.elem -> 'supplier_id') <> 'string')
         OR (r.elem ? 'project_id' AND jsonb_typeof(r.elem -> 'project_id') <> 'string')
         OR (r.elem ? 'label' AND jsonb_typeof(r.elem -> 'label') <> 'string')
         OR coalesce(r.elem ->> 'customer_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         OR coalesce(r.elem ->> 'supplier_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
         OR coalesce(r.elem ->> 'project_id', '00000000-0000-0000-0000-000000000000') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_cust := (r.elem ->> 'customer_id')::uuid;
      v_sup := (r.elem ->> 'supplier_id')::uuid;
      v_proj := (r.elem ->> 'project_id')::uuid;
      v_lab := left(nullif(btrim(coalesce(r.elem ->> 'label', '')), ''), 500);
      IF a.partner_kind IS NOT NULL THEN
        IF p_journal = 'AN' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF (a.partner_kind = 'customer' AND (v_cust IS NULL OR v_sup IS NOT NULL))
           OR (a.partner_kind = 'supplier' AND (v_sup IS NULL OR v_cust IS NOT NULL)) THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      ELSIF v_cust IS NOT NULL OR v_sup IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF v_cust IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = v_cust) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_sup IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers c WHERE c.company_id = v_company AND c.id = v_sup) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_proj IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects c WHERE c.company_id = v_company AND c.id = v_proj) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'account_id', a.id, 'debit', v_d, 'credit', v_c, 'label', v_lab,
        'customer_id', v_cust, 'supplier_id', v_sup, 'project_id', v_proj));
    END LOOP;

    IF p_cash_count_id IS NOT NULL THEN
      IF p_journal <> 'OD' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- A private link cannot be made by a journal reference or by posting to suspense alone.
      -- Serialize explanations for this observation, including on retries.
      SELECT e.entry_date INTO v_count_date
        FROM public.cash_movements m JOIN public.ledger_entries e
          ON e.company_id = m.company_id AND e.source_type = 'cash_movement' AND e.source_id = m.id AND e.source_event = 'move'
       WHERE m.company_id = v_company AND m.id = p_cash_count_id AND m.kind = 'count_adjustment'
       FOR UPDATE OF m;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT * INTO v_year FROM public.fiscal_years y
       WHERE y.company_id = v_company AND v_count_date BETWEEN y.start_date AND y.end_date;
      IF NOT FOUND OR v_year.status <> 'open' OR p_date < v_count_date OR p_date > v_year.end_date THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_period_id := app._ledger_ensure_period(v_company, p_date);
      SELECT * INTO v_per FROM public.fiscal_periods p
       WHERE p.company_id = v_company AND p.id = v_period_id AND p.fiscal_year_id = v_year.id
       FOR SHARE;
      IF NOT FOUND OR v_per.status <> 'open' THEN
        RAISE EXCEPTION 'period_locked';
      END IF;
      SELECT * INTO v_count FROM app._ledger_open_cash_counts(v_company, v_year.end_date, p_cash_count_id);
      IF NOT FOUND THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      SELECT coalesce(sum(CASE WHEN v_count.shortage THEN l.credit - l.debit ELSE l.debit - l.credit END), 0)::bigint
        INTO v_clear FROM jsonb_to_recordset(v_lines) AS l (account_id uuid, debit bigint, credit bigint)
       WHERE l.account_id = v_count.suspense_id;
      IF v_clear <= 0 OR v_clear > v_count.remaining THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
    END IF;

    v_label := left(btrim(p_label) || CASE WHEN nullif(btrim(coalesce(p_ref, '')), '') IS NOT NULL THEN ' - réf. ' || btrim(p_ref) ELSE '' END, 500);
    v_entry := app._ledger_post(v_company, p_journal, p_date, p_date, CASE WHEN p_journal = 'AN' THEN 'opening' ELSE 'manual' END,
                                'ledger_manual', p_event, 'post', v_label, v_lines, 'refuse');
    IF v_entry IS NULL THEN
      RAISE EXCEPTION 'invalid_event'; -- the lines net to nothing
    END IF;
    IF p_cash_count_id IS NOT NULL THEN
      INSERT INTO app.ledger_cash_count_explanations (company_id, count_id, entry_id, amount_centimes)
      VALUES (v_company, p_cash_count_id, v_entry, v_clear);
    END IF;
    RETURN app._event_end(p_event, 'ledger_manual', h, v_entry);
  END
  $$;

-- Keep existing SQL callers and the previous hash shape for an ordinary manual entry.
CREATE OR REPLACE FUNCTION app.post_ledger_entry_once(p_event uuid, p_journal text, p_date date, p_label text, p_ref text, p_lines jsonb)
  RETURNS uuid LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = app, public, pg_temp
  AS $$
    SELECT app.post_ledger_entry_once(p_event, p_journal, p_date, p_label, p_ref, p_lines, NULL)
  $$;

ALTER FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) TO app_user;

-- Expose the typed explanation link to the same ledger readers as the manual entry.
CREATE OR REPLACE FUNCTION app.ledger_entry(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_out     jsonb;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT jsonb_build_object(
             'id', e.id, 'seq', e.seq, 'journal', j.code, 'number', e.number, 'fiscal_year_start', y.start_date,
             'entry_date', e.entry_date, 'doc_date', e.doc_date, 'origin', e.origin, 'label', e.label,
             'total_centimes', e.total_centimes, 'source_type', e.source_type, 'source_id', e.source_id,
             'source_event', e.source_event, 'reverses_id', e.reverses_id, 'crossed_year', e.crossed_year,
             'created_at', e.created_at, 'cash_count_id', link.count_id,
             'lines', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'line_no', l.line_no, 'account_id', l.account_id, 'account_code', a.code, 'account_name', a.name,
                        'debit_centimes', l.debit_centimes, 'credit_centimes', l.credit_centimes, 'label', l.label,
                        'customer_id', l.customer_id, 'supplier_id', l.supplier_id, 'project_id', l.project_id,
                        'cash_register_id', l.cash_register_id, 'vat_rate_bp', l.vat_rate_bp,
                        'vat_base_centimes', l.vat_base_centimes) ORDER BY l.line_no)
                 FROM public.ledger_lines l
                 JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id
                WHERE l.company_id = e.company_id AND l.entry_id = e.id), '[]'::jsonb))
      INTO v_out
      FROM public.ledger_entries e
      JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
      LEFT JOIN public.fiscal_years y ON y.company_id = e.company_id AND y.id = e.fiscal_year_id
      LEFT JOIN app.ledger_cash_count_explanations link ON link.company_id = e.company_id AND link.entry_id = coalesce(e.reverses_id, e.id)
     WHERE e.company_id = v_company AND e.id = p_id;
    IF v_out IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN v_out;
  END
  $$;
