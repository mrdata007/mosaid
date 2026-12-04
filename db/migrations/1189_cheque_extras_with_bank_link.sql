-- 1189 (W4-7b x W4-7a, MONEY + SECURITY - Fable review):
-- Integrates W4-7b (1185-1188) with merged PR #303 (1180-1182 issued_instrument_bank_links),
-- PR #250 (1165/1166 per-bank ledger), and 1241 (ledger payroll carry-in):
--
-- 1. Schema:
--    - Adds `clearing_ledger_entry_id uuid` (with composite FK to `public.ledger_entries`) on
--      `public.issued_instruments` to track the 51419/4415 -> paying-bank 5141x clearing entry.
-- 2. Requirement (a) [S1]: Restates `app._issued_summary` (<- 1180:1030) and `app.issued_get`
--    (<- 1180:1051) carrying BOTH #303 bank-link fields (`bankLineId`, `bankDebitDate`, `bankLink`,
--    `outcomeOn` rule on `'cashed'`) AND #300 fields (`nonSupplierCategory`, `accountCode`,
--    `rejectReasonCode`, `ledgerEntryId`, `app._cheque_payroll_allowed` guard).
-- 3. Requirement (b) [S2]: Adds `app._cheque_payroll_allowed(i.non_supplier_category, false)`
--    to #303's four bank read functions (<- 1180:474 `issued_bank_line_candidates`, 1180:559
--    `bank_proposals`, 1180:659 `bank_line_choices`, 1180:942 `bank_line_matches`) and write guard
--    in `_issued_bank_link_apply` (<- 1180:164) & `issued_unlink_bank_line_once` (<- 1180:382).
-- 4. Requirement (c) [S2]: Restates `app.ledger_bank_reconciliation` (<- 1166:276) so active free
--    bank links whose linked category cheque has a non-reversed booked clearing entry on/before
--    `p_as_of` are excluded from `unreconciledStatementLinesCount` / `unreconciledStatementNetCentimes`
--    while truly unbooked free-beneficiary cheques remain unreconciled (#303 S2 preserved).
-- 5. Requirements (d) & (e) [Lead required]:
--    - Always writes `public.ledger_payroll_settlement_events` on payroll cheque handover (even when
--      ledger is NOT live yet, matching 1171:278 `payroll_run_pay_once`) and handles rejection of both
--      live-posted cheques AND 1241-carried pre-start cheques (`carry_in:payroll_reverse`).
--    - Routes non-supplier & payroll cheques through 51419 (`cheques_issued`) / 4415 (`supplier_notes`):
--      * Handover (`instrument_give` <- 1186:386): Dr category account / Cr 51419 (or 4415) in BQn.
--      * Effective bank debit (`_issued_bank_link_apply` or manual `instrument_outcome('cashed')`):
--        Dr 51419 (or 4415) / Cr paying bank 5141x in BQn (neutral label + source_type 'pay_run' for payroll).
--      * Unlink / Rejection / Cancellation: clean reversal via `app._ledger_reverse_entry`.
--    - Restates `app._ledger_checks_treasury` (<- 1166:122) to include uncashed posted non-supplier
--      cheques/LCN on 51419/4415 while hiding payroll entries from AI via `app._ledger_ai_hidden_entries`.
-- 6. Fable re-check 2026-12-04 (section 2b + give / outcome):
--    - Books off or paused at the handover: the payroll settlement row credits the bank (51419 only when live), the
--      replay posts it to 5141x; a rejection / cancellation row is the handover row swapped and the replay posts it
--      (app._ledger_from_pay_run restated); non-payroll category papers are replayed too ('issued_instrument').
--    - The rejection of a replayed handover reverses the replayed entry (app._issued_handover_entry).
--    - No category paper on an LCN book (category_not_on_lcn); PIN rule of 1186:419 restored on the handover.

-- ---------------------------------------------------------------------------------------------
-- 1. Schema: clearing_ledger_entry_id on public.issued_instruments
-- ---------------------------------------------------------------------------------------------
ALTER TABLE public.issued_instruments
  ADD COLUMN clearing_ledger_entry_id uuid,
  ADD FOREIGN KEY (company_id, clearing_ledger_entry_id) REFERENCES public.ledger_entries (company_id, id);

-- Restated from 1186_cheque_non_supplier_categories.sql:141 (allows clearing_ledger_entry_id updates on given papers
-- when clearing 51419/4415 -> 5141x or unlinking, while keeping ledger_entry_id and all handover fields immutable).
CREATE OR REPLACE FUNCTION app._issued_state_transition() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'prepared' AND NEW.state IN ('printed', 'cancelled'))
    OR (OLD.state = 'prepared' AND NEW.state = 'given' AND NEW.handwritten)
    OR (OLD.state = 'printed' AND NEW.state IN ('given', 'cancelled'))
    OR (OLD.state = 'printed' AND NEW.state = 'prepared' AND NEW.leaf_id IS DISTINCT FROM OLD.leaf_id
        AND EXISTS (SELECT 1 FROM public.instrument_leaves WHERE (company_id, id) = (OLD.company_id, OLD.leaf_id) AND state IN ('lost', 'spoiled'))))
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF OLD.state IN ('given', 'cancelled')
     AND (to_jsonb(NEW) - ARRAY['outcome', 'outcome_on', 'reject_reason', 'reject_reason_code', 'notice_received_on', 'clearing_ledger_entry_id'])
         IS DISTINCT FROM
         (to_jsonb(OLD) - ARRAY['outcome', 'outcome_on', 'reject_reason', 'reject_reason_code', 'notice_received_on', 'clearing_ledger_entry_id']) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  IF OLD.words_text IS NOT NULL AND (NEW.book_id, NEW.kind, NEW.payee_name, NEW.amount_centimes, NEW.words_lang, NEW.words_text,
    NEW.place, NEW.issue_date, NEW.due_date, NEW.supplier_id, NEW.expense_id, NEW.non_supplier_category, NEW.account_code,
    NEW.cause, NEW.drawer_name, NEW.drawer_address)
    IS DISTINCT FROM (OLD.book_id, OLD.kind, OLD.payee_name, OLD.amount_centimes, OLD.words_lang, OLD.words_text, OLD.place, OLD.issue_date,
    OLD.due_date, OLD.supplier_id, OLD.expense_id, OLD.non_supplier_category, OLD.account_code, OLD.cause, OLD.drawer_name, OLD.drawer_address) THEN
    RAISE EXCEPTION 'immutable_row';
  END IF;
  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helper: post 51419/4415 -> paying-bank 5141x clearing entry for category cheques
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._issued_non_supplier_clear_entry(
  i public.issued_instruments,
  p_clear_day date,
  p_paying_bank uuid,
  p_source_event text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  DECLARE
    v_set          public.ledger_settings;
    cat            public.cheque_non_supplier_categories;
    v_hold_key     text;
    v_hold_acc     uuid;
    v_bank_acc     uuid;
    v_bank_journal text;
    v_leaf_no      text;
    v_src_type     text;
    v_label        text;
    v_pstatus      text;
    v_ystatus      text;
  BEGIN
    IF i.payment_id IS NOT NULL OR i.expense_id IS NOT NULL OR i.non_supplier_category IS NULL
       OR i.ledger_entry_id IS NULL OR i.clearing_ledger_entry_id IS NOT NULL THEN
      RETURN NULL;
    END IF;
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = i.company_id FOR SHARE;
    SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
    v_hold_key := CASE WHEN i.kind = 'lcn' THEN 'supplier_notes' ELSE 'cheques_issued' END;
    v_hold_acc := (app._ledger_rule(i.company_id, v_hold_key)).account_id;
    SELECT bt.account_id, bt.journal_code INTO v_bank_acc, v_bank_journal
      FROM app._ledger_bank_target(i.company_id, coalesce(p_paying_bank, i.bank_account_id)) bt;
    IF v_hold_acc = v_bank_acc THEN
      -- Company mapped cheques_issued directly to bank: handover already credited the bank account.
      RETURN NULL;
    END IF;
    IF NOT coalesce(v_set.live, false) THEN
      -- Paused (Fable re-check of eacc930f): the resume replays this clearing with 'refuse' on p_clear_day, so the day
      -- is refused now exactly as the live posting would refuse it (before books_start / locked month: period_locked;
      -- closed year: year_closed). Otherwise the capture is accepted and the resume fails for good.
      SELECT p.status, y.status INTO v_pstatus, v_ystatus
        FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
       WHERE p.company_id = i.company_id AND p_clear_day BETWEEN p.start_date AND p.end_date;
      IF v_set.books_start IS NOT NULL AND p_clear_day < v_set.books_start THEN
        RAISE EXCEPTION 'period_locked';
      ELSIF v_ystatus = 'closed' THEN
        RAISE EXCEPTION 'year_closed';
      ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
        RAISE EXCEPTION 'period_locked';
      END IF;
      RETURN NULL;
    END IF;
    SELECT lf.number INTO v_leaf_no
      FROM public.instrument_leaves lf
     WHERE lf.company_id = i.company_id AND lf.id = i.leaf_id;
    v_src_type := CASE WHEN cat.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END;
    IF cat.is_payroll THEN
      v_label := left('Encaissement ' || cat.label_fr || ' — '
        || CASE WHEN i.kind = 'lcn' THEN 'LCN' ELSE 'chèque' END
        || ' n° ' || coalesce(v_leaf_no, ''), 200);
    ELSE
      v_label := left('Encaissement ' || cat.label_fr || ' — ' || i.payee_name
        || ' (' || coalesce(v_leaf_no, '') || ')', 200);
    END IF;
    RETURN app._ledger_post(
      i.company_id, v_bank_journal, p_clear_day, p_clear_day, 'auto',
      v_src_type, i.id, p_source_event, v_label,
      jsonb_build_array(
        jsonb_build_object('account_id', v_hold_acc, 'debit', i.amount_centimes, 'label', v_label),
        jsonb_build_object('account_id', v_bank_acc, 'credit', i.amount_centimes, 'label', v_label)
      ),
      'refuse'
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 2b. Books off / paused at handover (Fable re-check 2026-12-04, items 1-4)
-- ---------------------------------------------------------------------------------------------
-- Lines of a stored event with debit and credit swapped (the mirror of a payroll cheque handover row).
CREATE FUNCTION app._ledger_swap_lines(p_lines jsonb) RETURNS jsonb
  LANGUAGE sql IMMUTABLE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT CASE WHEN p_lines IS NULL THEN NULL ELSE coalesce((
      SELECT jsonb_agg((x - 'debit' - 'credit')
                       || jsonb_build_object('debit', coalesce((x ->> 'credit')::bigint, 0),
                                             'credit', coalesce((x ->> 'debit')::bigint, 0)) ORDER BY n)
        FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t (x, n)), '[]'::jsonb) END
  $$;

-- The entry of a category paper's handover: its ledger_entry_id when the books were live at the handover, else the
-- entry the activation / resume replayed for it ('issued_instrument' / 'give', or 'pay_run' / 'pay' | 'advance').
CREATE FUNCTION app._issued_handover_entry(p_company uuid, p_paper uuid, p_entry uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(p_entry, (
      SELECT ev.entry_id FROM public.ledger_source_events ev
       WHERE ev.company_id = p_company AND ev.source_id = p_paper AND ev.entry_id IS NOT NULL
         AND ((ev.source_type = 'issued_instrument' AND ev.source_event = 'give')
           OR (ev.source_type = 'pay_run' AND ev.source_event IN ('pay', 'advance')))
       ORDER BY ev.source_event LIMIT 1))
  $$;

-- Item 3 (lead decision): a category paper is never written on an LCN book. The LCN holding account (4415,
-- supplier_notes) is a supplier partner account and a category paper has no supplier, so its handover could not post.
CREATE FUNCTION app._issued_category_not_on_lcn() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app, public, pg_temp AS $$
BEGIN
  IF NEW.non_supplier_category IS NOT NULL AND NEW.kind = 'lcn' THEN
    RAISE EXCEPTION 'category_not_on_lcn';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issued_instruments_category_not_on_lcn
  BEFORE INSERT OR UPDATE OF non_supplier_category, kind ON public.issued_instruments
  FOR EACH ROW EXECUTE FUNCTION app._issued_category_not_on_lcn();

-- Restated from 1165_ledger_per_bank_account.sql:2353 (APPLIED LAST definition of app._ledger_from_pay_run).
-- Item 1: also posts a payroll cheque's rejection / cancellation ('cheque_rejected' / 'cheque_cancelled', written by
-- app.instrument_outcome while the books were off or paused) at the replay: the reversal of the handover entry when it
-- was posted, else the stored (swapped) lines like a payment. Before, the replay raised invalid_event and the
-- activation or resume aborted.
CREATE OR REPLACE FUNCTION app._ledger_from_pay_run(p_run uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_pay_run_events;
  se public.ledger_payroll_settlement_events;
  v jsonb;
  v_lines jsonb;
  v_journal text;
  v_set public.ledger_settings;
  v_orig uuid;
  v_found boolean;
  v_pstatus text;
  v_ystatus text;
BEGIN
  IF p_event NOT IN ('post', 'reverse', 'pay', 'advance', 'cheque_rejected', 'cheque_cancelled') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  IF p_event IN ('pay', 'advance', 'cheque_rejected', 'cheque_cancelled') THEN
    SELECT * INTO se FROM public.ledger_payroll_settlement_events x
     WHERE x.source_id = p_run AND x.source_event = p_event;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
     WHERE ev.company_id = se.company_id AND ev.source_type = 'pay_run'
       AND ev.source_id = p_run AND ev.source_event = p_event;
    IF coalesce(v_found, false) THEN
      RETURN v_orig;
    END IF;
    IF p_event IN ('cheque_rejected', 'cheque_cancelled') THEN
      -- The cheque's handover ('pay' / 'advance', same paper id) was posted (live or earlier in this replay): reverse it.
      SELECT ev.entry_id INTO v_orig FROM public.ledger_source_events ev
       WHERE ev.company_id = se.company_id AND ev.source_type = 'pay_run' AND ev.source_id = p_run
         AND ev.source_event IN ('pay', 'advance') AND ev.entry_id IS NOT NULL
       ORDER BY ev.source_event LIMIT 1;
      IF v_orig IS NOT NULL THEN
        RETURN app._ledger_reverse_entry(se.company_id, v_orig, 'pay_run', p_run, p_event, se.label, false);
      END IF;
      -- Otherwise its stored lines (the handover's, swapped) are posted below like a payment.
    END IF;
    SELECT jsonb_agg(
      CASE WHEN l.cash_register_id IS NOT NULL THEN
        jsonb_build_object(
          'account_id', (app._ledger_rule(se.company_id, l.key, 'cash_register', l.cash_register_id)).account_id,
          'debit', l.debit, 'credit', l.credit, 'cash_register_id', l.cash_register_id, 'label', se.label
        )
      WHEN l.key = 'bank' THEN
        jsonb_build_object(
          'account_id', (app._ledger_bank_target(se.company_id, l.bank_account_id)).account_id,
          'debit', l.debit, 'credit', l.credit, 'label', se.label
        )
      ELSE
        jsonb_build_object(
          'account_id', (app._ledger_rule(se.company_id, l.key)).account_id,
          'debit', l.debit, 'credit', l.credit, 'label', se.label
        )
      END ORDER BY el.n)
      INTO v_lines
      FROM jsonb_array_elements(se.lines) WITH ORDINALITY AS el (elem, n),
           LATERAL jsonb_to_record(el.elem) AS l (key text, debit bigint, credit bigint, cash_register_id uuid, bank_account_id uuid);
    IF se.journal_code = 'CS' THEN
      v_journal := 'CS';
    ELSE
      SELECT (app._ledger_bank_target(se.company_id, (x ->> 'bank_account_id')::uuid)).journal_code
        INTO v_journal
        FROM jsonb_array_elements(se.lines) x
       WHERE x ->> 'key' = 'bank'
       LIMIT 1;
      v_journal := coalesce(v_journal, se.journal_code);
    END IF;
    RETURN app._ledger_post(se.company_id, v_journal, se.event_date, se.event_date, 'auto',
                            'pay_run', p_run, p_event, se.label, v_lines, 'refuse');
  END IF;

  SELECT * INTO e FROM public.ledger_pay_run_events x WHERE x.run_id = p_run AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_event = 'post' THEN
    v := app._ledger_lines_pay_run(p_run, 'post');
    RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'pay_run', p_run, 'post', v ->> 'label', v -> 'lines', v ->> 'late');
  END IF;
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = e.company_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF EXISTS (SELECT 1 FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
                AND ev.source_id = p_run AND ev.source_event = 'reverse') THEN
    RETURN (SELECT ev.entry_id FROM public.ledger_source_events ev WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run'
               AND ev.source_id = p_run AND ev.source_event = 'reverse');
  END IF;
  IF v_set.books_start IS NOT NULL AND e.event_date < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = e.company_id AND e.event_date BETWEEN p.start_date AND p.end_date
     FOR SHARE OF p;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS DISTINCT FROM 'open' AND v_pstatus IS NOT NULL THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
   WHERE ev.company_id = e.company_id AND ev.source_type = 'pay_run' AND ev.source_id = p_run AND ev.source_event = 'post';
  IF v_orig IS NOT NULL THEN
    RETURN app._ledger_reverse_entry(e.company_id, v_orig, 'pay_run', p_run, 'reverse', e.label, false);
  END IF;
  IF coalesce(v_found, false) THEN
    PERFORM app._ledger_skip(e.company_id, 'pay_run', p_run, 'reverse', 'zero');
    RETURN NULL;
  END IF;
  v := app._ledger_lines_pay_run(p_run, 'reverse');
  RETURN app._ledger_post(e.company_id, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                          'pay_run', p_run, 'reverse', v ->> 'label', v -> 'lines', v ->> 'late');
END $$;

-- Item 4: a non-payroll category paper handed over (and maybe rejected / cancelled) while the books were off or paused,
-- posted by the replay. 'give': Dr category account / Cr the paper's bank 5141x (journal BQn), on the handover day; the
-- 51419 step is for live handovers only, so nothing waits on 51419 and the bank link has nothing left to clear.
-- 'cheque_rejected' / 'cheque_cancelled': the reversal of that entry (a handover skipped before the start: skipped too).
CREATE FUNCTION app._ledger_from_issued_instrument(p_paper uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  i public.issued_instruments;
  cat public.cheque_non_supplier_categories;
  v_orig uuid;
  v_found boolean;
  v_debit_acc uuid;
  v_bank_acc uuid;
  v_bank_journal text;
  v_leaf_no text;
  v_label text;
BEGIN
  SELECT * INTO i FROM public.issued_instruments x WHERE x.id = p_paper;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
  IF NOT FOUND OR cat.is_payroll OR i.payment_id IS NOT NULL OR i.expense_id IS NOT NULL OR i.state <> 'given'
     OR p_event NOT IN ('give', 'cheque_rejected', 'cheque_cancelled') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  SELECT ev.entry_id, true INTO v_orig, v_found FROM public.ledger_source_events ev
   WHERE ev.company_id = i.company_id AND ev.source_type = 'issued_instrument' AND ev.source_id = i.id AND ev.source_event = p_event;
  IF coalesce(v_found, false) THEN
    RETURN v_orig;
  END IF;

  IF p_event = 'give' THEN
    SELECT a.id INTO v_debit_acc FROM public.ledger_accounts a
     WHERE a.company_id = i.company_id AND a.code = cat.account_code AND a.active AND NOT a.is_group;
    IF v_debit_acc IS NULL THEN
      RAISE EXCEPTION 'rule_missing';
    END IF;
    SELECT bt.account_id, bt.journal_code INTO v_bank_acc, v_bank_journal
      FROM app._ledger_bank_target(i.company_id, i.bank_account_id) bt;
    SELECT lf.number INTO v_leaf_no FROM public.instrument_leaves lf WHERE lf.company_id = i.company_id AND lf.id = i.leaf_id;
    v_label := left(cat.label_fr || ' — ' || i.payee_name || ' (' || coalesce(v_leaf_no, '') || ')', 200);
    RETURN app._ledger_post(
      i.company_id, v_bank_journal, app._casablanca_day(i.given_at), i.issue_date, 'auto',
      'issued_instrument', i.id, 'give', v_label,
      jsonb_build_array(
        jsonb_build_object('account_id', v_debit_acc, 'debit', i.amount_centimes, 'label', v_label),
        jsonb_build_object('account_id', v_bank_acc, 'credit', i.amount_centimes, 'label', v_label)
      ),
      'slide'
    );
  END IF;

  SELECT ev.entry_id INTO v_orig FROM public.ledger_source_events ev
   WHERE ev.company_id = i.company_id AND ev.source_type = 'issued_instrument' AND ev.source_id = i.id AND ev.source_event = 'give';
  IF v_orig IS NULL THEN
    PERFORM app._ledger_skip(i.company_id, 'issued_instrument', i.id, p_event, 'no_give_entry');
    RETURN NULL;
  END IF;
  RETURN app._ledger_reverse_entry(i.company_id, v_orig, 'issued_instrument', i.id, p_event,
    left((CASE WHEN p_event = 'cheque_rejected' THEN 'Rejet ' ELSE 'Annulation ' END) || cat.label_fr, 200), false);
END $$;

-- Lead follow-up (2026-12-04): a category paper handed over live (on 51419 / 4415), then cashed or bank-linked during
-- a pause, got no clearing (app._issued_non_supplier_clear_entry posts only when live). The resume replays it:
-- Dr 51419 / 4415 / Cr the paying bank 5141x on the outcome day, event 'cheque_clear:<link id>' (the live bank-link
-- name, so the unlink finds it) or 'cheque_clear:manual'. Source type 'pay_run' for payroll (AI wall), as live.
CREATE FUNCTION app._issued_replay_clear(p_paper uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  i public.issued_instruments;
  cat public.cheque_non_supplier_categories;
  lk public.issued_instrument_bank_links;
  v_type text;
  v_entry uuid;
  v_found boolean;
BEGIN
  SELECT * INTO i FROM public.issued_instruments x WHERE x.id = p_paper FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT * INTO cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
  IF NOT FOUND OR i.state <> 'given' OR i.outcome IS DISTINCT FROM 'cashed' OR p_event NOT LIKE 'cheque_clear:%' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  v_type := CASE WHEN cat.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END;
  SELECT ev.entry_id, true INTO v_entry, v_found FROM public.ledger_source_events ev
   WHERE ev.company_id = i.company_id AND ev.source_type = v_type AND ev.source_id = i.id AND ev.source_event = p_event;
  IF coalesce(v_found, false) THEN
    RETURN v_entry;
  END IF;
  SELECT * INTO lk FROM public.issued_instrument_bank_links x
   WHERE x.company_id = i.company_id AND x.issued_instrument_id = i.id AND x.unlinked_at IS NULL;
  v_entry := app._issued_non_supplier_clear_entry(i, i.outcome_on, coalesce(lk.bank_account_id, i.bank_account_id), p_event);
  IF v_entry IS NULL THEN
    PERFORM app._ledger_skip(i.company_id, v_type, i.id, p_event, 'no_clearing');
    RETURN NULL;
  END IF;
  UPDATE public.issued_instruments SET clearing_ledger_entry_id = v_entry WHERE company_id = i.company_id AND id = i.id;
  RETURN v_entry;
END $$;

-- Restated from 1035_payroll_c8_shared_hooks.sql:236 / :300 (APPLIED LAST definitions of app._ledger_pending_events and
-- app._ledger_event_post; same 0329 guard). Item 4: adds the non-payroll category papers ('issued_instrument': 'give' on
-- the handover day, then their rejection / cancellation). Payroll category papers stay on 'pay_run' (settlement rows).
DO $replay$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '0329') THEN RETURN; END IF;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_pending_events(p_company uuid)
  RETURNS TABLE (source_type text, source_id uuid, source_event text, event_date date, rnk integer, ord1 timestamptz, ord2 bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.source_type, x.source_id, x.source_event, x.event_date, x.rnk, x.ord1, x.ord2
      FROM (
        SELECT 'invoice'::text AS source_type, i.id AS source_id, 'post'::text AS source_event, i.invoice_date AS event_date,
               0 AS rnk, i.posted_at AS ord1, 0::bigint AS ord2
          FROM public.invoices i WHERE i.company_id = p_company AND i.status = 'posted'
        UNION ALL
        SELECT 'invoice_holdback', h.id, 'release', h.released_on, 0, h.created_at, 0
          FROM public.invoice_holdbacks h
         WHERE h.company_id = p_company AND h.kind = 'retenue_garantie' AND h.released_on IS NOT NULL
        UNION ALL
        SELECT 'supplier_invoice', s.id, 'confirm', s.invoice_date, 0, s.decided_at, 0
          FROM public.supplier_invoices s WHERE s.company_id = p_company AND s.status::text = 'confirmed'
        UNION ALL
        SELECT 'expense', e.id, 'confirm', e.expense_date, 0, e.decided_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text IN ('confirmed', 'cancelled')
        UNION ALL
        SELECT 'expense', e.id, 'cancel', app._casablanca_day(e.cancelled_at), 1, e.cancelled_at, 0
          FROM public.expenses e WHERE e.company_id = p_company AND e.status::text = 'cancelled'
        UNION ALL
        SELECT 'payment', h.payment_id, 'status:' || h.seq::text, h.on_day, 0, h.changed_at, h.seq
          FROM public.payment_status_history h WHERE h.company_id = p_company
        UNION ALL
        SELECT 'cash_movement', m.id, 'move', m.occurred_on, 0, m.created_at, m.seq
          FROM public.cash_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'stock_movement', m.id, 'move', app._casablanca_day(m.occurred_at),
               CASE WHEN m.movement_type::text = 'reversal' THEN 1 ELSE 0 END, m.created_at, 0
          FROM public.stock_movements m WHERE m.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'record', w.withheld_on, 0, w.created_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company
        UNION ALL
        SELECT 'vat_withholding', w.id, 'cancel', w.cancelled_on, 1, w.cancelled_at, 0
          FROM public.ledger_vat_withholdings w WHERE w.company_id = p_company AND w.cancelled_at IS NOT NULL
        UNION ALL
        SELECT 'fiscal_allocation', a.id, z.event, z.day, z.rank, z.ts, 0
          FROM public.payment_allocations a JOIN public.payments p ON (p.company_id,p.id)=(a.company_id,a.payment_id)
          CROSS JOIN LATERAL (VALUES ('record',(a.fiscal_evidence->>'applied_on')::date,0,a.created_at),('release',a.released_on,1,a.released_at)) z(event,day,rank,ts)
         WHERE a.company_id=p_company AND a.direction='out' AND z.day IS NOT NULL
           AND ((a.fiscal_evidence->>'ras')::bigint>0 OR (a.fiscal_evidence->>'lost')::bigint>0)
        UNION ALL
        -- C6 (0960): a posted pay run and its reversal (aggregated lines kept in ledger_pay_run_events).
        SELECT 'pay_run', pr.run_id, pr.event, pr.event_date, CASE pr.event WHEN 'post' THEN 0 ELSE 1 END, pr.created_at, 0
          FROM public.ledger_pay_run_events pr WHERE pr.company_id = p_company
        UNION ALL
        -- C8 (1000/1035): pay run payments and mid-month salary advances (lines kept in ledger_payroll_settlement_events);
        -- 1189: also payroll category cheques, their rejection / cancellation.
        SELECT 'pay_run', pe.source_id, pe.source_event, pe.event_date, 2, pe.created_at, 0
          FROM public.ledger_payroll_settlement_events pe WHERE pe.company_id = p_company
        UNION ALL
        -- W4-4 (1031): a confirmed occasional payment and its reversal (lines kept in ledger_occasional_payment_events).
        SELECT 'occasional_payment', op.payment_id, op.event, op.event_date, CASE op.event WHEN 'post' THEN 0 ELSE 1 END, op.created_at, 0
          FROM public.ledger_occasional_payment_events op WHERE op.company_id = p_company
        UNION ALL
        -- 1189 (W4-7b): a non-payroll category paper handed over, then its rejection / cancellation (same day, after it).
        SELECT 'issued_instrument', ii.id, z.event, app._casablanca_day(ii.given_at), z.rank, ii.given_at, 0
          FROM public.issued_instruments ii
          JOIN public.cheque_non_supplier_categories k ON k.code = ii.non_supplier_category AND NOT k.is_payroll
          CROSS JOIN LATERAL (VALUES ('give', 0), ('cheque_' || ii.outcome, 1)) z(event, rank)
         WHERE ii.company_id = p_company AND ii.state = 'given' AND ii.payment_id IS NULL AND ii.expense_id IS NULL
           AND (z.event = 'give' OR ii.outcome IN ('rejected', 'cancelled'))
        UNION ALL
        -- 1189 (lead follow-up): the 51419 / 4415 -> 5141x clearing of a category paper handed over live, cashed or
        -- bank-linked during a pause (live, the clearing is posted at once; a holding account mapped to the bank has none).
        SELECT CASE WHEN k.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END, ii.id,
               'cheque_clear:' || coalesce(lk.id::text, 'manual'), ii.outcome_on, 3, ii.given_at, 0
          FROM public.issued_instruments ii
          JOIN public.cheque_non_supplier_categories k ON k.code = ii.non_supplier_category
          LEFT JOIN public.issued_instrument_bank_links lk
            ON lk.company_id = ii.company_id AND lk.issued_instrument_id = ii.id AND lk.unlinked_at IS NULL AND lk.cleared_on_link
         WHERE ii.company_id = p_company AND ii.state = 'given' AND ii.outcome = 'cashed'
           AND ii.payment_id IS NULL AND ii.expense_id IS NULL
           AND ii.ledger_entry_id IS NOT NULL AND ii.clearing_ledger_entry_id IS NULL
           -- same test as the handover / app._issued_non_supplier_clear_entry (no ledger line read: AI scan 0971)
           AND (app._ledger_rule(ii.company_id, CASE WHEN ii.kind = 'lcn' THEN 'supplier_notes' ELSE 'cheques_issued' END)).account_id
               IS DISTINCT FROM (app._ledger_bank_target(ii.company_id, ii.bank_account_id)).account_id
      ) x
     WHERE NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = p_company AND ev.source_type = x.source_type AND ev.source_id = x.source_id
                          AND ev.source_event = x.source_event)
  $$
  $ddl$;
  EXECUTE $ddl$
CREATE OR REPLACE FUNCTION app._ledger_event_post(p_type text, p_id uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_type='fiscal_allocation' THEN
      PERFORM app._cgi_post_allocation(p_id,p_event);
    ELSIF p_type = 'invoice' THEN
      PERFORM app._ledger_from_invoice(p_id);
    ELSIF p_type = 'invoice_holdback' THEN
      PERFORM app._ledger_from_holdback_release(p_id);
    ELSIF p_type = 'supplier_invoice' THEN
      PERFORM app._ledger_from_supplier_invoice(p_id);
    ELSIF p_type = 'expense' THEN
      PERFORM app._ledger_from_expense(p_id, p_event);
    ELSIF p_type = 'payment' THEN
      PERFORM app._ledger_from_payment_status(substr(p_event, 8)::bigint);
    ELSIF p_type = 'cash_movement' THEN
      PERFORM app._ledger_from_cash_movement(p_id);
    ELSIF p_type = 'stock_movement' THEN
      PERFORM app._ledger_from_stock_movement(p_id);
    ELSIF p_type = 'vat_withholding' THEN
      PERFORM app._ledger_from_vat_withholding(p_id, p_event);
    ELSIF p_type IN ('pay_run', 'issued_instrument') AND p_event LIKE 'cheque\_clear:%' THEN
      PERFORM app._issued_replay_clear(p_id, p_event);
    ELSIF p_type = 'pay_run' THEN
      PERFORM app._ledger_from_pay_run(p_id, p_event);
    ELSIF p_type = 'occasional_payment' THEN
      PERFORM app._ledger_from_occasional_payment(p_id, p_event);
    ELSIF p_type = 'issued_instrument' THEN
      PERFORM app._ledger_from_issued_instrument(p_id, p_event);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$
  $ddl$;
  EXECUTE 'ALTER FUNCTION app._ledger_pending_events(uuid) OWNER TO app_owner';
  EXECUTE 'ALTER FUNCTION app._ledger_event_post(text, uuid, text) OWNER TO app_owner';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_pending_events(uuid) FROM PUBLIC';
  EXECUTE 'REVOKE EXECUTE ON FUNCTION app._ledger_event_post(text, uuid, text) FROM PUBLIC';
END
$replay$;

-- ---------------------------------------------------------------------------------------------
-- 3. Handover & Outcome (Requirements d & e: always-written payroll settlement + 51419 routing)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1186_cheque_non_supplier_categories.sql:386 (APPLIED LAST definition of app.instrument_give).
CREATE OR REPLACE FUNCTION app.instrument_give(
  p_event uuid, p_paper uuid, p_number text, p_handwritten boolean, p_to text, p_receipt uuid
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  i public.issued_instruments;
  l public.instrument_leaves;
  result uuid;
  payment uuid;
  v_entry uuid := NULL;
  cat public.cheque_non_supplier_categories;
  v_set public.ledger_settings;
  v_debit_acc uuid;
  v_hold_key text;
  v_hold_acc uuid;
  v_credit_acc uuid;
  v_bank_acc uuid;
  v_bank_journal text;
  v_label text;
  v_src_ev text;
  v_pay_kind text;
  v_lines jsonb;
  h text := md5(jsonb_build_array(p_paper, p_number, p_handwritten, p_to, p_receipt)::text);
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  IF p_number IS NULL OR p_handwritten IS NULL OR length(p_to) > 200 THEN RAISE EXCEPTION 'invalid_event'; END IF;
  i := app._cheque_lock_paper(p_paper);
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  -- PIN rule of 0993:382 / 1186:419 (Fable 2026-12-04 item 6): only a printed paper, a supplier paper or a
  -- category paper asks it; a handwritten free or expense cheque needs none. Checked after the paper is locked.
  IF NOT p_handwritten OR i.supplier_id IS NOT NULL OR i.non_supplier_category IS NOT NULL THEN PERFORM app._cheque_pin(); END IF;
  -- Lead decision (Fable 2026-12-04 item 3): no category paper on an LCN book (4415 needs a supplier).
  IF i.non_supplier_category IS NOT NULL AND i.kind = 'lcn' THEN RAISE EXCEPTION 'category_not_on_lcn'; END IF;
  result := app._event_begin(p_event, 'instrument_give', h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF i.state = 'given' THEN RAISE EXCEPTION 'already_decided'; END IF;
  PERFORM app._cheque_check_book(i);
  PERFORM app._cheque_photo(p_receipt);
  IF p_handwritten AND i.state = 'prepared' AND i.leaf_id IS NULL THEN
    SELECT * INTO l FROM public.instrument_leaves WHERE company_id = i.company_id AND book_id = i.book_id AND state = 'free'
      ORDER BY number COLLATE "C" LIMIT 1 FOR UPDATE;
  ELSE
    SELECT * INTO l FROM public.instrument_leaves WHERE (company_id, id) = (i.company_id, i.leaf_id);
  END IF;
  IF l.id IS NULL OR l.number IS DISTINCT FROM p_number THEN RAISE EXCEPTION 'instrument_unavailable'; END IF;
  IF p_handwritten THEN
    IF i.state <> 'prepared' OR l.state NOT IN ('free', 'reserved') OR l.sent_to_printer
      OR i.words_text IS NOT NULL THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  ELSIF i.state <> 'printed' OR l.state <> 'printed' THEN RAISE EXCEPTION 'invalid_transition'; END IF;

  IF i.supplier_id IS NOT NULL THEN
    payment := app._cheque_supplier_payment(i, l.number, app.today());
  ELSIF i.expense_id IS NULL AND i.non_supplier_category IS NOT NULL THEN
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = i.company_id FOR SHARE;
    SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
    v_hold_key := CASE WHEN i.kind = 'lcn' THEN 'supplier_notes' ELSE 'cheques_issued' END;
    SELECT bt.account_id, bt.journal_code INTO v_bank_acc, v_bank_journal
      FROM app._ledger_bank_target(i.company_id, i.bank_account_id) bt;
    v_hold_acc := (app._ledger_rule(i.company_id, v_hold_key)).account_id;

    IF cat.is_payroll THEN
      -- Requirement (d): always write ledger_payroll_settlement_events on handover (even when ledger is OFF),
      -- matching 1171:278 payroll_run_pay_once so 1241 carry-in includes pre-start payroll cheques.
      -- Requirement (e): route through 51419 (cheques_issued) / 4415 (supplier_notes) until bank debit.
      v_src_ev := CASE WHEN cat.code = 'avance_personnel' THEN 'advance' ELSE 'pay' END;
      v_pay_kind := CASE cat.code
        WHEN 'salaires' THEN 'wages'
        WHEN 'cnss' THEN 'cnss'
        WHEN 'ir' THEN 'ir'
        WHEN 'cimr' THEN 'cimr'
        WHEN 'avance_personnel' THEN 'advance'
      END;
      v_label := left('Paiement ' || cat.label_fr || ' — '
        || CASE WHEN i.kind = 'lcn' THEN 'LCN' ELSE 'chèque' END || ' n° ' || l.number, 200);
      -- Fable 2026-12-04 item 2: 51419 / 4415 only when the books are live at the handover (the clearing to 5141x
      -- then follows the paper's ledger_entry_id). Books off or paused: the stored line is the bank itself (as 1186),
      -- so the replay at activation / resume posts Dr payroll / Cr 5141x and nothing waits on 51419 for ever.
      v_lines := jsonb_build_array(
        jsonb_build_object('key', cat.payroll_rule_key, 'debit', i.amount_centimes, 'credit', 0),
        CASE WHEN coalesce(v_set.live, false) AND v_hold_acc IS DISTINCT FROM v_bank_acc THEN
          jsonb_build_object('key', v_hold_key, 'debit', 0, 'credit', i.amount_centimes)
        ELSE
          jsonb_build_object('key', 'bank', 'bank_account_id', i.bank_account_id, 'debit', 0, 'credit', i.amount_centimes)
        END
      );
      INSERT INTO public.ledger_payroll_settlement_events (
        company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
      ) VALUES (
        i.company_id, i.id, v_src_ev, v_pay_kind, app.today(), v_bank_journal, v_label, v_lines, i.amount_centimes
      ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;

      IF coalesce(v_set.live, false) THEN
        v_entry := app._ledger_from_pay_run(i.id, v_src_ev);
      END IF;
    ELSIF coalesce(v_set.live, false) THEN
      SELECT a.id INTO v_debit_acc FROM public.ledger_accounts a
       WHERE a.company_id = i.company_id AND a.code = cat.account_code AND a.active AND NOT a.is_group;
      IF v_debit_acc IS NULL THEN RAISE EXCEPTION 'rule_missing'; END IF;
      v_credit_acc := CASE WHEN v_hold_acc IS DISTINCT FROM v_bank_acc THEN v_hold_acc ELSE v_bank_acc END;
      v_label := left(cat.label_fr || ' — ' || i.payee_name || ' (' || l.number || ')', 200);
      v_entry := app._ledger_post(
        i.company_id, v_bank_journal, app.today(), i.issue_date, 'auto',
        'issued_instrument', i.id, 'give', v_label,
        jsonb_build_array(
          jsonb_build_object('account_id', v_debit_acc, 'debit', i.amount_centimes, 'label', v_label),
          jsonb_build_object('account_id', v_credit_acc, 'credit', i.amount_centimes, 'label', v_label)
        ),
        'refuse'
      );
    END IF;
    -- Books off or paused: nothing posted now; app._ledger_pending_events lists the paper ('issued_instrument' /
    -- 'give') and the activation / resume replays it as Dr category / Cr 5141x (Fable 2026-12-04 item 4).
  END IF;

  UPDATE public.instrument_leaves SET state = 'used', issued_instrument_id = i.id WHERE id = l.id;
  UPDATE public.issued_instruments
     SET state = 'given', handwritten = p_handwritten, leaf_id = l.id, payment_id = payment,
         ledger_entry_id = v_entry,
         given_by = app.current_user_id(), given_at = now(), given_to = nullif(btrim(p_to), ''),
         receipt_file_id = p_receipt
   WHERE id = i.id;
  PERFORM app._cheque_refresh_book(i.company_id, i.book_id);
  RETURN app._event_end(p_event, 'instrument_give', h, i.id);
END $$;

-- Restated from 1186_cheque_non_supplier_categories.sql:473 (APPLIED LAST definition of app.instrument_outcome).
-- Handles 51419/4415 -> 5141x clearing on manual 'cashed', live reversal on 'rejected'/'cancelled',
-- and 1241 pre-start payroll cheque carry-in reversal ('carry_in:payroll_reverse') + pre-live offsetting events.
CREATE OR REPLACE FUNCTION app.instrument_outcome(
  p_event uuid,
  p_paper uuid,
  p_outcome text,
  p_day date,
  p_reason text,
  p_notice date,
  p_reason_code text DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE
  i public.issued_instruments;
  prior uuid;
  current_status app.payment_status;
  status_day date;
  target app.payment_status;
  cat public.cheque_non_supplier_categories;
  v_set public.ledger_settings;
  h text := CASE
    WHEN p_reason_code IS NULL THEN md5(jsonb_build_array(p_paper, p_outcome, p_day, p_reason, p_notice)::text)
    ELSE md5(jsonb_build_array(p_paper, p_outcome, p_day, p_reason, p_notice, p_reason_code)::text)
  END;
  rejection text;
  rev_source text;
  rev_label text;
  v_rev uuid;
  v_rev_day date;
  v_rev_journal text;
  v_pay_kind text;
  v_src_ev text;
  v_hold_key text;
  v_hold_acc uuid;
  v_bank_acc uuid;
  v_clear_entry uuid := NULL;
  v_orig_se public.ledger_payroll_settlement_events;
  v_open_acc uuid;
  v_cat_acc uuid;
  v_carry_day date;
  v_rev_lines jsonb;
  v_hand uuid;
BEGIN
  PERFORM app._cheque_require('cheques.issue');
  prior := app._event_begin(p_event, 'instrument_outcome', h);
  IF prior IS NOT NULL THEN RETURN prior; END IF;
  i := app._cheque_lock_paper(p_paper);
  IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN RAISE EXCEPTION 'forbidden_role'; END IF;
  IF i.state <> 'given' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_day IS NULL OR p_day < ((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR p_day > app.today()
      OR p_notice > app.today() OR p_notice < p_day THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF p_outcome IS NULL OR p_outcome NOT IN ('cashed', 'rejected', 'cancelled') OR length(p_reason) > 500
      OR (p_outcome <> 'rejected' AND (p_notice IS NOT NULL OR p_reason_code IS NOT NULL)) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_outcome = 'rejected' THEN
    rejection := app._resolve_rejection_reason(i.kind, p_reason_code, p_reason);
    IF rejection IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
  END IF;

  IF i.payment_id IS NULL THEN
    IF i.outcome IS NOT NULL AND NOT (i.outcome = 'rejected' AND p_outcome = i.outcome AND p_day = i.outcome_on
        AND i.reject_reason = rejection
        AND (p_reason_code IS NULL OR i.reject_reason_code IS NOT DISTINCT FROM p_reason_code)
        AND i.notice_received_on IS NULL AND p_notice IS NOT NULL) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;

    IF i.outcome IS NULL AND p_outcome = 'cashed' AND i.non_supplier_category IS NOT NULL
       AND i.ledger_entry_id IS NOT NULL AND i.clearing_ledger_entry_id IS NULL THEN
      PERFORM app._cheque_pin();
      v_clear_entry := app._issued_non_supplier_clear_entry(i, p_day, i.bank_account_id, 'cheque_clear:' || p_event::text);
    ELSIF i.outcome IS NULL AND p_outcome IN ('rejected', 'cancelled') AND i.non_supplier_category IS NOT NULL THEN
      SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
      SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = i.company_id FOR SHARE;
      rev_source := CASE WHEN cat.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END;
      rev_label := left((CASE WHEN p_outcome = 'rejected' THEN 'Rejet ' ELSE 'Annulation ' END) || cat.label_fr, 200);
      -- Fable 2026-12-04 item 2: the handover entry is the paper's ledger_entry_id when it was posted live, else the
      -- entry the activation / resume replayed for it (found by its source event).
      v_hand := app._issued_handover_entry(i.company_id, i.id, i.ledger_entry_id);

      IF cat.is_payroll THEN
        v_src_ev := CASE WHEN cat.code = 'avance_personnel' THEN 'advance' ELSE 'pay' END;
        v_pay_kind := CASE cat.code
          WHEN 'salaires' THEN 'wages'
          WHEN 'cnss' THEN 'cnss'
          WHEN 'ir' THEN 'ir'
          WHEN 'cimr' THEN 'cimr'
          WHEN 'avance_personnel' THEN 'advance'
        END;
        SELECT * INTO v_orig_se
          FROM public.ledger_payroll_settlement_events x
         WHERE x.company_id = i.company_id AND x.source_id = i.id AND x.source_event = v_src_ev;
        -- Fable 2026-12-04 item 1: the mirror row is the handover row with debit and credit swapped (never recomputed),
        -- so it nets the handover whatever account it used (51419 / 4415 when live, the bank when replayed).
        v_rev_lines := app._ledger_swap_lines(v_orig_se.lines);

        IF v_hand IS NOT NULL THEN
          PERFORM app._cheque_pin();
          v_rev := app._ledger_reverse_entry(i.company_id, v_hand, rev_source, i.id, 'cheque_' || p_outcome, rev_label, false);
          SELECT e.entry_date, j.code INTO STRICT v_rev_day, v_rev_journal
            FROM public.ledger_entries e
            JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
           WHERE e.company_id = i.company_id AND e.id = v_rev;
          IF v_orig_se.source_id IS NOT NULL THEN
            INSERT INTO public.ledger_payroll_settlement_events (
              company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
            ) VALUES (
              i.company_id, i.id, 'cheque_' || p_outcome, v_pay_kind, v_rev_day, v_rev_journal, rev_label,
              v_rev_lines, i.amount_centimes
            ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;
          END IF;
        ELSIF v_orig_se.source_id IS NOT NULL THEN
          IF coalesce(v_set.live, false)
             AND EXISTS (
               SELECT 1 FROM public.ledger_source_events ev
                WHERE ev.company_id = i.company_id AND ev.source_type = 'pay_run'
                  AND ev.source_id = i.id AND ev.source_event = v_src_ev
                  AND ev.reason = 'before_start' AND ev.entry_id IS NULL
             )
             AND EXISTS (
               SELECT 1 FROM public.ledger_entries ce
                WHERE ce.company_id = i.company_id AND ce.source_type = 'ledger_carry_in'
                  AND ce.source_id = i.company_id AND ce.source_event = 'carry_in:payroll'
             ) THEN
            -- 1241 carried this pre-start payroll cheque into books_start: post carry_in:payroll_reverse
            -- against opening_balance (8900) so 1241 _ledger_checks_payroll & AI wall stay exact.
            PERFORM app._cheque_pin();
            v_open_acc := (app._ledger_rule(i.company_id, 'opening_balance')).account_id;
            v_cat_acc := (app._ledger_rule(i.company_id, cat.payroll_rule_key)).account_id;
            v_carry_day := greatest(v_set.books_start, p_day);
            PERFORM app._ledger_post(
              i.company_id, 'OD', v_carry_day, p_day, 'auto',
              'ledger_carry_in', i.id, 'carry_in:payroll_reverse',
              left('Report de paie annulé : ' || rev_label, 200),
              jsonb_build_array(
                jsonb_build_object('account_id', v_open_acc, 'debit', i.amount_centimes, 'label', 'Report de paie annulé'),
                jsonb_build_object('account_id', v_cat_acc, 'credit', i.amount_centimes, 'label', 'Report de paie annulé')
              ),
              'slide'
            );
            -- Mirror settlement row stamped on the pre-start handover date and marked before_start
            -- so _ledger_pending_events never double-posts it and _ledger_checks_payroll (>= v_start) never double-counts.
            INSERT INTO public.ledger_payroll_settlement_events (
              company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
            ) VALUES (
              i.company_id, i.id, 'cheque_' || p_outcome, v_pay_kind, v_orig_se.event_date, v_orig_se.journal_code,
              rev_label, v_rev_lines, i.amount_centimes
            ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;
            INSERT INTO public.ledger_source_events (company_id, source_type, source_id, source_event, entry_id, reason)
            VALUES (i.company_id, 'pay_run', i.id, 'cheque_' || p_outcome, NULL, 'before_start')
            ON CONFLICT (company_id, source_type, source_id, source_event) DO NOTHING;
          ELSIF NOT coalesce(v_set.live, false) THEN
            -- Books off or paused: the mirror row, dated like the handover row so both fall on the same side of any
            -- start (a carry-in nets them; a replay posts the handover then reverses it, app._ledger_from_pay_run).
            INSERT INTO public.ledger_payroll_settlement_events (
              company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
            ) VALUES (
              i.company_id, i.id, 'cheque_' || p_outcome, v_pay_kind, v_orig_se.event_date, v_orig_se.journal_code,
              rev_label, v_rev_lines, i.amount_centimes
            ) ON CONFLICT (company_id, source_id, source_event) DO NOTHING;
          END IF;
        END IF;
      ELSIF v_hand IS NOT NULL THEN
        PERFORM app._cheque_pin();
        PERFORM app._ledger_reverse_entry(i.company_id, v_hand, rev_source, i.id, 'cheque_' || p_outcome, rev_label, false);
      ELSIF coalesce(v_set.live, false) AND EXISTS (
          SELECT 1 FROM public.ledger_source_events ev
           WHERE ev.company_id = i.company_id AND ev.source_type = 'issued_instrument'
             AND ev.source_id = i.id AND ev.source_event = 'give' AND ev.entry_id IS NULL) THEN
        -- Handed over before books_start (skipped 'before_start'): nothing to reverse; the outcome is handled too.
        PERFORM app._ledger_skip(i.company_id, 'issued_instrument', i.id, 'cheque_' || p_outcome, 'before_start');
      END IF;
      -- Non-payroll, books off or paused, handover not posted: app._ledger_pending_events lists this outcome and the
      -- replay reverses the replayed handover (app._ledger_from_issued_instrument).
    END IF;

    UPDATE public.issued_instruments
       SET outcome = p_outcome,
           outcome_on = p_day,
           clearing_ledger_entry_id = coalesce(v_clear_entry, clearing_ledger_entry_id),
           reject_reason = rejection,
           reject_reason_code = CASE WHEN p_outcome = 'rejected' THEN coalesce(p_reason_code, i.reject_reason_code) END,
           notice_received_on = p_notice
     WHERE id = i.id;
  ELSE
    target := CASE p_outcome WHEN 'cashed' THEN 'cleared' WHEN 'rejected' THEN 'bounced' ELSE 'cancelled' END;
    SELECT status, status_changed_on INTO STRICT current_status, status_day
      FROM public.payments WHERE (company_id, id) = (i.company_id, i.payment_id) FOR UPDATE;
    IF current_status <> target THEN
      PERFORM app._cheque_pin();
      PERFORM app.set_payment_status(i.payment_id, target, p_day,
        CASE WHEN target = 'bounced' THEN p_reason_code END,
        CASE WHEN target = 'bounced' THEN rejection END);
    ELSIF p_outcome <> 'rejected' OR p_day <> status_day OR (i.reject_reason IS NOT NULL AND
        (i.reject_reason IS DISTINCT FROM rejection
         OR (p_reason_code IS NOT NULL AND i.reject_reason_code IS DISTINCT FROM p_reason_code)
         OR i.notice_received_on IS NOT NULL OR p_notice IS NULL)) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.issued_instruments
       SET reject_reason = rejection,
           reject_reason_code = CASE WHEN p_outcome = 'rejected' THEN coalesce(p_reason_code, i.reject_reason_code) END,
           notice_received_on = p_notice
     WHERE id = i.id;
  END IF;
  RETURN app._event_end(p_event, 'instrument_outcome', h, i.id);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Bank-link apply & unlink (Requirements b & e: payroll write guard + 51419 -> 5141x clear/unlink)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1180_issued_instrument_bank_links.sql:164 (APPLIED LAST definition of app._issued_bank_link_apply).
CREATE OR REPLACE FUNCTION app._issued_bank_link_apply(
  l public.bank_statement_lines, p_paper_id uuid, p_manual boolean
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c                uuid := app.current_company_id();
    i                public.issued_instruments;
    s                public.bank_statements;
    p                public.payments;
    v_rem            numeric;
    v_exp_avail      numeric;
    v_action         text;
    v_cleared_on_lnk boolean := false;
    v_prev_status    app.payment_status := NULL;
    v_hist_seq       bigint;
    v_ledger_entry   uuid := NULL;
    v_match_id       uuid := NULL;
    v_link_id        uuid := gen_random_uuid();
    v_exp_bank       uuid;
  BEGIN
    i := app._cheque_lock_paper(p_paper_id);
    IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF i.state <> 'given' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.issued_instrument_bank_links x
       WHERE x.company_id = c AND x.issued_instrument_id = i.id AND x.unlinked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.issued_instrument_bank_links x
       WHERE x.company_id = c AND x.line_id = l.id AND x.unlinked_at IS NULL
    ) THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    SELECT * INTO s FROM public.bank_statements x WHERE x.company_id = c AND x.id = l.statement_id;
    IF NOT FOUND OR s.status <> 'balanced' OR l.accountant_review THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    -- Bank account match (PR #250 per-bank account rule).
    IF s.account_id IS DISTINCT FROM i.bank_account_id THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- Issued cheques/LCN clear as a bank debit (negative amount_centimes) for the exact centime amount.
    IF l.amount_centimes >= 0 OR abs(l.amount_centimes::numeric) <> i.amount_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    v_rem := app._bank_line_remaining(c, l.id);
    IF v_rem IS NULL OR v_rem < i.amount_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    IF i.payment_id IS NOT NULL THEN
      p := app._payment_for(i.payment_id);
      IF p.direction <> 'out' OR p.method NOT IN ('cheque', 'lcn') OR p.status IN ('bounced', 'cancelled') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF p.bank_account_id IS NOT NULL AND p.bank_account_id IS DISTINCT FROM s.account_id THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.bank_matches m
         WHERE m.company_id = c AND m.payment_id = p.id AND m.action <> 'bounce' AND m.undone_at IS NULL
      ) THEN
        RAISE EXCEPTION 'already_decided';
      END IF;

      IF p.status IN ('recorded', 'deposited') THEN
        v_action := 'clear';
        v_cleared_on_lnk := true;
        v_prev_status := p.status;
        PERFORM set_config('app.clearing_bank_account_id', s.account_id::text, true);
        PERFORM app.set_payment_status(p.id, 'cleared'::app.payment_status, l.booked_on);
        PERFORM set_config('app.clearing_bank_account_id', '', true);
        SELECT hh.seq INTO v_hist_seq
          FROM public.payment_status_history hh
         WHERE hh.company_id = c AND hh.payment_id = p.id AND hh.status = 'cleared'
         ORDER BY hh.seq DESC LIMIT 1;
        IF v_hist_seq IS NOT NULL THEN
          SELECT e.id INTO v_ledger_entry
            FROM public.ledger_entries e
           WHERE e.company_id = c AND e.source_type = 'payment' AND e.source_id = p.id
             AND e.source_event = 'status:' || v_hist_seq::text;
        END IF;
      ELSIF p.status = 'cleared' THEN
        IF l.booked_on < p.paid_on OR l.booked_on > app.today() THEN
          RAISE EXCEPTION 'invalid_date';
        END IF;
        v_action := 'link';
      ELSE
        RAISE EXCEPTION 'invalid_transition';
      END IF;

      INSERT INTO public.bank_matches(
        company_id, line_id, payment_id, amount_centimes, action, confirmed_by, manual_override, signals
      ) VALUES (
        c, l.id, p.id, i.amount_centimes, v_action, app.current_user_id(), p_manual, ARRAY['full_remaining_amount']
      ) RETURNING id INTO v_match_id;

    ELSIF i.expense_id IS NOT NULL THEN
      PERFORM app.require_permission('expenses.view');
      IF i.outcome IS NOT NULL AND i.outcome <> 'cashed' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF l.booked_on < ((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR l.booked_on > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      SELECT e.total_centimes - coalesce((
               SELECT sum(m.amount_centimes) FROM public.bank_matches m
                WHERE m.company_id = c AND m.expense_id = e.id AND m.undone_at IS NULL
             ), 0),
             e.bank_account_id
        INTO v_exp_avail, v_exp_bank
        FROM public.expenses e
       WHERE e.company_id = c AND e.id = i.expense_id AND e.status = 'confirmed' AND e.paid_from = 'bank';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_exp_bank IS NOT NULL AND v_exp_bank IS DISTINCT FROM s.account_id THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF i.amount_centimes > v_exp_avail THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      IF i.outcome IS NULL THEN
        v_cleared_on_lnk := true;
        UPDATE public.issued_instruments
           SET outcome = 'cashed', outcome_on = l.booked_on
         WHERE company_id = c AND id = i.id;
      END IF;
      INSERT INTO public.bank_matches(
        company_id, line_id, expense_id, amount_centimes, action, confirmed_by, manual_override, signals
      ) VALUES (
        c, l.id, i.expense_id, i.amount_centimes, 'link', app.current_user_id(), p_manual, ARRAY['full_remaining_amount']
      ) RETURNING id INTO v_match_id;

    ELSE
      -- Non-supplier category cheque or free-beneficiary issued cheque / LCN.
      IF i.outcome IS NOT NULL AND i.outcome <> 'cashed' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF l.booked_on < ((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR l.booked_on > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      IF i.outcome IS NULL THEN
        v_cleared_on_lnk := true;
        IF i.non_supplier_category IS NOT NULL AND i.ledger_entry_id IS NOT NULL AND i.clearing_ledger_entry_id IS NULL THEN
          v_ledger_entry := app._issued_non_supplier_clear_entry(i, l.booked_on, s.account_id, 'cheque_clear:' || v_link_id::text);
        END IF;
        UPDATE public.issued_instruments
           SET outcome = 'cashed',
               outcome_on = l.booked_on,
               clearing_ledger_entry_id = coalesce(v_ledger_entry, clearing_ledger_entry_id)
         WHERE company_id = c AND id = i.id;
      END IF;
    END IF;

    INSERT INTO public.issued_instrument_bank_links(
      id, company_id, issued_instrument_id, line_id, bank_account_id, bank_match_id,
      amount_centimes, effective_debit_date, cleared_on_link, prev_payment_status,
      ledger_entry_id, linked_by
    ) VALUES (
      v_link_id, c, i.id, l.id, s.account_id, v_match_id,
      i.amount_centimes, l.booked_on, v_cleared_on_lnk, v_prev_status,
      v_ledger_entry, app.current_user_id()
    );

    RETURN v_link_id;
  END
  $$;

-- Restated from 1180_issued_instrument_bank_links.sql:382 (APPLIED LAST definition of app.issued_unlink_bank_line_once).
CREATE OR REPLACE FUNCTION app.issued_unlink_bank_line_once(p_event uuid, p_paper uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c            uuid := app.current_company_id();
    v_reason     text := nullif(btrim(p_reason), '');
    h            text;
    v_res        uuid;
    i            public.issued_instruments;
    v_link       public.issued_instrument_bank_links;
    l            public.bank_statement_lines;
    s            public.bank_statements;
    p            public.payments;
    cat          public.cheque_non_supplier_categories;
    v_rev_source text;
    v_rev_id     uuid;
    v_clr        uuid;
  BEGIN
    PERFORM app._cheque_require('cheques.issue');
    PERFORM app.require_permission('bank.reconcile');
    PERFORM app.require_permission('cash.manage');
    IF p_paper IS NULL OR v_reason IS NULL OR char_length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_paper, v_reason)::text);
    v_res := app._event_begin(p_event, 'issued_unlink_bank_line', h);
    IF v_res IS NOT NULL THEN
      RETURN v_res;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text, 270));
    i := app._cheque_lock_paper(p_paper);
    IF NOT app._cheque_payroll_allowed(i.non_supplier_category, true) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO v_link
      FROM public.issued_instrument_bank_links x
     WHERE x.company_id = c AND x.issued_instrument_id = i.id AND x.unlinked_at IS NULL
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Refuse unlink once a VAT return has been declared through the link's effective bank debit date.
    IF app._ledger_vat_declared_through(c) >= v_link.effective_debit_date THEN
      RAISE EXCEPTION 'document_linked';
    END IF;
    SELECT * INTO STRICT l FROM public.bank_statement_lines x WHERE x.company_id = c AND x.id = v_link.line_id;
    SELECT * INTO STRICT s FROM public.bank_statements x WHERE x.company_id = c AND x.id = l.statement_id FOR UPDATE;

    UPDATE public.issued_instrument_bank_links
       SET unlinked_at = now(),
           unlinked_by = app.current_user_id(),
           unlink_reason = v_reason
     WHERE company_id = c AND id = v_link.id;

    IF i.payment_id IS NOT NULL THEN
      p := app._payment_for(i.payment_id);
      IF v_link.cleared_on_link THEN
        IF p.status <> 'cleared' THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
        UPDATE public.payments
           SET status = coalesce(v_link.prev_payment_status, 'recorded'::app.payment_status),
               status_changed_on = v_link.effective_debit_date
         WHERE company_id = c AND id = p.id;
      END IF;
      IF v_link.bank_match_id IS NOT NULL THEN
        UPDATE public.bank_matches
           SET undone_at = now(), undone_by = app.current_user_id()
         WHERE company_id = c AND id = v_link.bank_match_id AND undone_at IS NULL;
      END IF;
    ELSE
      IF v_link.cleared_on_link THEN
        IF i.outcome IS DISTINCT FROM 'cashed' THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
        -- The clearing posted by the link, or replayed for it at a resume (same event name, lead follow-up 2026-12-04).
        v_clr := coalesce(v_link.ledger_entry_id, (
          SELECT ev.entry_id FROM public.ledger_source_events ev
           WHERE ev.company_id = c AND ev.source_id = i.id AND ev.source_type IN ('issued_instrument', 'pay_run')
             AND ev.source_event = 'cheque_clear:' || v_link.id::text));
        IF v_clr IS NOT NULL THEN
          SELECT * INTO STRICT cat FROM public.cheque_non_supplier_categories x WHERE x.code = i.non_supplier_category;
          v_rev_source := CASE WHEN cat.is_payroll THEN 'pay_run' ELSE 'issued_instrument' END;
          v_rev_id := app._ledger_reverse_entry(
            c, v_clr, v_rev_source, i.id, 'cheque_unlink:' || v_link.id::text,
            left('Annulation rapprochement : ' || v_reason, 200), false
          );
          UPDATE public.issued_instrument_bank_links
             SET reversal_entry_id = v_rev_id
           WHERE company_id = c AND id = v_link.id;
        END IF;
        UPDATE public.issued_instruments
           SET outcome = NULL,
               outcome_on = NULL,
               clearing_ledger_entry_id = CASE WHEN v_clr IS NOT NULL THEN NULL ELSE clearing_ledger_entry_id END
         WHERE company_id = c AND id = i.id;
      END IF;
      IF v_link.bank_match_id IS NOT NULL THEN
        UPDATE public.bank_matches
           SET undone_at = now(), undone_by = app.current_user_id()
         WHERE company_id = c AND id = v_link.bank_match_id AND undone_at IS NULL;
      END IF;
    END IF;

    IF s.status = 'reconciled' THEN
      UPDATE public.bank_statements SET status = 'balanced' WHERE company_id = c AND id = s.id;
    END IF;

    RETURN app._event_end(p_event, 'issued_unlink_bank_line', h, v_link.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Requirement (b) [S2]: Payroll filter on #303's four bank read functions
-- ---------------------------------------------------------------------------------------------
-- Restated from 1180_issued_instrument_bank_links.sql:474 (APPLIED LAST definition of app.issued_bank_line_candidates).
CREATE OR REPLACE FUNCTION app.issued_bank_line_candidates(p_paper uuid) RETURNS TABLE (
  line_id uuid, statement_id uuid, booked_on date, label text, amount_centimes bigint,
  reference_hit boolean, days_apart integer
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c          uuid := app.current_company_id();
    i          public.issued_instruments;
    p          public.payments;
    v_leaf_no  text;
    v_min_day  date;
    v_payroll  boolean;
  BEGIN
    PERFORM app._payroll_wall();
    PERFORM app._cheque_require('supplier_payments.view');
    PERFORM app.require_permission('bank.view');
    SELECT * INTO i FROM public.issued_instruments x WHERE x.company_id = c AND x.id = p_paper;
    IF NOT FOUND OR NOT app._cheque_payroll_allowed(i.non_supplier_category, false) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF i.state <> 'given' THEN
      RETURN;
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.issued_instrument_bank_links x
       WHERE x.company_id = c AND x.issued_instrument_id = i.id AND x.unlinked_at IS NULL
    ) THEN
      RETURN;
    END IF;
    SELECT lf.number INTO v_leaf_no
      FROM public.instrument_leaves lf
     WHERE lf.company_id = c AND lf.id = i.leaf_id;
    IF i.payment_id IS NOT NULL THEN
      SELECT * INTO p FROM public.payments x WHERE x.company_id = c AND x.id = i.payment_id;
      IF p.status IN ('bounced', 'cancelled') THEN
        RETURN;
      END IF;
      v_min_day := CASE WHEN p.status = 'cleared' THEN p.paid_on ELSE p.status_changed_on END;
    ELSE
      IF i.outcome IS NOT NULL AND i.outcome <> 'cashed' THEN
        RETURN;
      END IF;
      v_min_day := (i.given_at AT TIME ZONE 'Africa/Casablanca')::date;
    END IF;
    v_payroll := app.payroll_enabled() AND app.has_permission('payroll.view');

    RETURN QUERY
      SELECT l.id,
             l.statement_id,
             l.booked_on,
             CASE WHEN l.personal AND NOT v_payroll THEN 'Virement — masqué' ELSE l.label END,
             l.amount_centimes,
             CASE WHEN l.personal OR v_leaf_no IS NULL THEN false
                  ELSE strpos(
                    ' ' || array_to_string(regexp_split_to_array(lower(l.label), '[^[:alnum:]]+'), ' ') || ' ',
                    ' ' || array_to_string(regexp_split_to_array(lower(v_leaf_no), '[^[:alnum:]]+'), ' ') || ' '
                  ) > 0
             END AS ref_hit,
             abs(l.booked_on - coalesce(i.due_date, i.issue_date))::integer AS d_apart
        FROM public.bank_statement_lines l
        JOIN public.bank_statements s ON s.company_id = l.company_id AND s.id = l.statement_id
       WHERE l.company_id = c
         AND s.account_id = i.bank_account_id
         AND s.status = 'balanced'
         AND NOT l.accountant_review
         AND l.amount_centimes = -i.amount_centimes
         AND l.booked_on >= v_min_day
         AND l.booked_on <= app.today()
         AND app._bank_line_remaining(c, l.id) >= i.amount_centimes
         AND NOT EXISTS (
           SELECT 1 FROM public.issued_instrument_bank_links bl
            WHERE bl.company_id = c AND bl.line_id = l.id AND bl.unlinked_at IS NULL
         )
       ORDER BY ref_hit DESC, d_apart ASC, l.booked_on DESC, l.id;
  END
  $$;

-- Restated from 1180_issued_instrument_bank_links.sql:559 (APPLIED LAST definition of app.bank_proposals).
CREATE OR REPLACE FUNCTION app.bank_proposals(p_line uuid) RETURNS TABLE
  (target_kind text, target_id uuid, amount_centimes bigint, reference_hit boolean, partner_hit boolean, days_apart integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  l public.bank_statement_lines;
  v_bank uuid;
  remaining numeric;
  window_days integer;
  tokens text[];
BEGIN
  PERFORM app.require_permission('bank.view');
  SELECT bl.* INTO l FROM public.bank_statement_lines bl JOIN public.bank_statements bs
    ON (bs.company_id, bs.id) = (bl.company_id, bl.statement_id)
    WHERE bl.company_id = c AND bl.id = p_line AND bs.status = 'balanced';
  IF NOT FOUND OR l.personal THEN RETURN; END IF;
  SELECT bs.account_id INTO v_bank FROM public.bank_statements bs WHERE bs.company_id = c AND bs.id = l.statement_id;
  remaining := app._bank_line_remaining(c, p_line);
  IF remaining IS NULL OR remaining <= 0 THEN RETURN; END IF;
  SELECT bank_match_window_days INTO window_days FROM public.companies WHERE id = c;
  tokens := regexp_split_to_array(lower(l.label), '[^[:alnum:]]+');
  RETURN QUERY
  WITH candidates(kind, id, amount, day, ref, name, allow_ref_outside_window) AS (
    SELECT 'payment', p.id, p.amount_centimes - coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
      WHERE m.company_id = c AND m.payment_id = p.id AND m.action <> 'bounce' AND m.undone_at IS NULL), 0),
      coalesce(p.due_date, p.paid_on), p.instrument_number, coalesce(buyer.name, seller.name),
      (p.direction = 'out' AND p.method IN ('cheque', 'lcn'))
      FROM public.payments p
      LEFT JOIN public.customers buyer ON (buyer.company_id, buyer.id) = (c, p.customer_id)
      LEFT JOIN public.suppliers seller ON (seller.company_id, seller.id) = (c, p.supplier_id)
      WHERE p.company_id = c AND p.method <> 'cash' AND p.status NOT IN ('bounced', 'cancelled')
        AND (p.bank_account_id IS NULL OR p.bank_account_id = v_bank)
        AND NOT EXISTS (
          SELECT 1 FROM public.bank_deposit_lines dl
          JOIN public.bank_deposits bd ON (bd.company_id, bd.id) = (dl.company_id, dl.bank_deposit_id)
          WHERE dl.company_id = c AND dl.payment_id = p.id AND NOT dl.released
            AND bd.bank_account_id IS NOT NULL AND bd.bank_account_id <> v_bank
        )
        AND (p.direction = 'in') = (l.amount_centimes > 0)
        AND (p.status = 'cleared' OR (p.status_changed_on <= l.booked_on AND NOT EXISTS (
          SELECT FROM public.bank_matches prior JOIN public.bank_statement_lines line
            ON (line.company_id, line.id) = (prior.company_id, prior.line_id)
          WHERE prior.company_id = c AND prior.payment_id = p.id AND prior.undone_at IS NULL AND line.booked_on > l.booked_on
        )))
    UNION ALL
    SELECT 'deposit', d.id, d.total_centimes, d.deposited_on, d.display_number, NULL, false
      FROM public.bank_deposits d WHERE d.company_id = c AND d.status = 'done' AND l.amount_centimes > 0
        AND (d.bank_account_id IS NULL OR d.bank_account_id = v_bank)
        AND NOT EXISTS (SELECT FROM public.bank_deposit_lines dl
          JOIN public.payments p ON (p.company_id, p.id) = (c, dl.payment_id)
          WHERE dl.company_id = c AND dl.bank_deposit_id = d.id AND (dl.released OR p.status <> 'deposited' OR EXISTS (
            SELECT FROM public.bank_matches m WHERE m.company_id = c AND m.payment_id = p.id AND m.undone_at IS NULL)))
    UNION ALL
    SELECT 'cash_movement', x.id, abs(x.amount_centimes::numeric) - coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id = c AND m.movement_id = x.id AND m.undone_at IS NULL), 0),
      x.occurred_on, NULL, NULL, false FROM public.cash_movements x WHERE x.company_id = c AND x.kind IN ('to_bank', 'from_bank')
      AND (x.bank_account_id IS NULL OR x.bank_account_id = v_bank)
      AND (x.kind = 'to_bank') = (l.amount_centimes > 0)
    UNION ALL
    SELECT 'expense', e.id, e.total_centimes - coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id = c AND m.expense_id = e.id AND m.undone_at IS NULL), 0),
      e.expense_date, NULL, NULL, false FROM public.expenses e WHERE e.company_id = c AND e.status = 'confirmed'
      AND e.paid_from = 'bank' AND (e.bank_account_id IS NULL OR e.bank_account_id = v_bank)
      AND l.amount_centimes < 0 AND app.has_permission('expenses.view')
    UNION ALL
    SELECT 'issued_instrument', i.id, i.amount_centimes::numeric,
      coalesce(i.due_date, i.issue_date), lf.number, i.payee_name, true
      FROM public.issued_instruments i
      LEFT JOIN public.instrument_leaves lf ON (lf.company_id, lf.id) = (i.company_id, i.leaf_id)
      WHERE i.company_id = c AND i.state = 'given' AND i.payment_id IS NULL
        AND (i.outcome IS NULL OR i.outcome = 'cashed')
        AND i.bank_account_id = v_bank
        AND l.amount_centimes < 0
        AND l.booked_on >= ((i.given_at AT TIME ZONE 'Africa/Casablanca')::date)
        AND l.booked_on <= app.today()
        AND app.has_permission('supplier_payments.view')
        AND NOT app._payroll_ai_channel()
        AND app._cheque_payroll_allowed(i.non_supplier_category, false)
        AND (i.expense_id IS NULL OR (app.has_permission('expenses.view') AND EXISTS (
          SELECT 1 FROM public.expenses e WHERE e.company_id = c AND e.id = i.expense_id AND e.status = 'confirmed' AND e.paid_from = 'bank'
            AND e.total_centimes - coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
              WHERE m.company_id = c AND m.expense_id = e.id AND m.undone_at IS NULL), 0) >= i.amount_centimes
        )))
        AND NOT EXISTS (SELECT 1 FROM public.issued_instrument_bank_links bl
          WHERE bl.company_id = c AND bl.issued_instrument_id = i.id AND bl.unlinked_at IS NULL)
  ),
  scored AS (
    SELECT x.kind, x.id, x.amount::bigint AS amount,
      coalesce(strpos(' ' || array_to_string(tokens, ' ') || ' ', ' ' || array_to_string(regexp_split_to_array(lower(x.ref), '[^[:alnum:]]+'), ' ') || ' ') > 0, false) AS ref_hit,
      coalesce(tokens && regexp_split_to_array(lower(x.name), '[^[:alnum:]]+'), false) AS partner_hit,
      abs(l.booked_on - x.day) AS d_apart,
      x.allow_ref_outside_window
      FROM candidates x WHERE x.amount = remaining
  )
  SELECT s.kind, s.id, s.amount, s.ref_hit, s.partner_hit, s.d_apart
    FROM scored s
   WHERE s.d_apart <= window_days OR (s.allow_ref_outside_window AND s.ref_hit)
   ORDER BY 4 DESC, 5 DESC, 6, 1, 2;
END $$;

-- Restated from 1180_issued_instrument_bank_links.sql:659 (APPLIED LAST definition of app.bank_line_choices).
CREATE OR REPLACE FUNCTION app.bank_line_choices(p_line uuid) RETURNS TABLE(
  target_kind text, target_id uuid, amount_centimes bigint,
  reference_hit boolean, partner_hit boolean, days_apart integer, action text, reference text
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE c uuid := app.current_company_id();
BEGIN
  PERFORM app.require_permission('bank.view');
  IF EXISTS (SELECT FROM public.bank_statement_lines l WHERE l.company_id = c AND l.id = p_line AND l.accountant_review) THEN RETURN; END IF;
  RETURN QUERY SELECT x.*, CASE WHEN x.target_kind = 'deposit'
    OR (x.target_kind = 'payment' AND p.method IN ('cheque', 'lcn') AND p.status IN ('recorded', 'deposited'))
    OR (x.target_kind = 'issued_instrument' AND ii.outcome IS NULL)
    THEN 'clear' ELSE 'link' END,
    coalesce(d.display_number, p.year || '/' || p.number, e.year || '/' || e.number, m.seq::text, lf.number, ii.payee_name)
    FROM app.bank_proposals(p_line) x
    LEFT JOIN public.payments p ON p.company_id = c AND x.target_kind = 'payment' AND p.id = x.target_id
    LEFT JOIN public.bank_deposits d ON d.company_id = c AND x.target_kind = 'deposit' AND d.id = x.target_id
    LEFT JOIN public.expenses e ON e.company_id = c AND x.target_kind = 'expense' AND e.id = x.target_id
    LEFT JOIN public.cash_movements m ON m.company_id = c AND x.target_kind = 'cash_movement' AND m.id = x.target_id
    LEFT JOIN public.issued_instruments ii ON ii.company_id = c AND x.target_kind = 'issued_instrument' AND ii.id = x.target_id
    LEFT JOIN public.instrument_leaves lf ON lf.company_id = c AND lf.id = ii.leaf_id
   WHERE x.target_kind <> 'issued_instrument' OR app._cheque_payroll_allowed(ii.non_supplier_category, false)
   ORDER BY x.reference_hit DESC, x.partner_hit DESC, x.days_apart, x.target_kind, x.target_id;
  -- A returned instrument on the opposite side must have an exact amount,
  -- an explicit rejection and its instrument reference on a non-private line.
  RETURN QUERY SELECT 'payment'::text, p.id, p.amount_centimes, true, false, abs(p.status_changed_on - l.booked_on),
    'bounce'::text, p.year || '/' || p.number
    FROM public.bank_statement_lines l JOIN public.bank_statements s ON (s.company_id, s.id) = (c, l.statement_id)
    JOIN public.payments p ON p.company_id = c AND p.method IN ('cheque', 'lcn') AND p.status IN ('recorded', 'deposited', 'cleared')
    JOIN public.companies co ON co.id = c
    WHERE l.company_id = c AND l.id = p_line AND NOT l.personal AND s.status = 'balanced'
      AND (p.direction = 'out') = (l.amount_centimes > 0) AND abs(l.amount_centimes::numeric) = p.amount_centimes
      AND l.label ~* '\m(rejet|impayé|impaye|retour)\M'
      AND lower(p.instrument_number) = ANY(regexp_split_to_array(lower(l.label), '[^[:alnum:]]+'))
      AND l.booked_on BETWEEN p.status_changed_on AND p.status_changed_on + co.bank_match_window_days
      AND NOT EXISTS(SELECT FROM public.bank_matches bm WHERE bm.company_id = c AND bm.line_id = l.id AND bm.undone_at IS NULL)
      AND NOT EXISTS(SELECT FROM public.issued_instrument_bank_links bl WHERE bl.company_id = c AND bl.line_id = l.id AND bl.unlinked_at IS NULL)
    ORDER BY p.id;
END $$;

-- Restated from 1180_issued_instrument_bank_links.sql:942 (APPLIED LAST definition of app.bank_line_matches).
CREATE OR REPLACE FUNCTION app.bank_line_matches(p_line uuid) RETURNS TABLE(
  id uuid, target_kind text, target_id uuid, amount_centimes bigint, action text, manual_override boolean
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = app, public, pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
BEGIN
  PERFORM app.require_permission('bank.view');
  RETURN QUERY
    SELECT x.id, x.target_kind, x.target_id, x.amount_centimes, x.action, x.manual_override
      FROM (
        SELECT m.id,
               CASE WHEN m.payment_id IS NOT NULL THEN 'payment'
                    WHEN m.expense_id IS NOT NULL THEN 'expense'
                    ELSE 'cash_movement' END AS target_kind,
               coalesce(m.payment_id, m.expense_id, m.movement_id) AS target_id,
               m.amount_centimes,
               m.action,
               m.manual_override,
               m.confirmed_at AS ts
          FROM public.bank_matches m
         WHERE m.company_id = c AND m.line_id = p_line AND m.undone_at IS NULL
           AND (m.expense_id IS NULL OR app.has_permission('expenses.view'))
        UNION ALL
        SELECT bl.id,
               'issued_instrument'::text AS target_kind,
               bl.issued_instrument_id AS target_id,
               bl.amount_centimes,
               CASE WHEN bl.cleared_on_link THEN 'clear'::text ELSE 'link'::text END AS action,
               false AS manual_override,
               bl.linked_at AS ts
          FROM public.issued_instrument_bank_links bl
          JOIN public.issued_instruments ii
            ON (ii.company_id, ii.id) = (bl.company_id, bl.issued_instrument_id)
         WHERE bl.company_id = c AND bl.line_id = p_line AND bl.bank_match_id IS NULL AND bl.unlinked_at IS NULL
           AND app.has_permission('supplier_payments.view') AND NOT app._payroll_ai_channel()
           AND app._cheque_payroll_allowed(ii.non_supplier_category, false)
      ) x
     ORDER BY x.ts, x.id;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Requirement (a) [S1]: Merged _issued_summary & issued_get (both #303 bank link + #300 fields)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1180_issued_instrument_bank_links.sql:1030 (APPLIED LAST definition of app._issued_summary).
CREATE OR REPLACE FUNCTION app._issued_summary(i public.issued_instruments, p_leaf_number text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object(
    'id', i.id,
    'kind', i.kind,
    'bookId', i.book_id,
    'leafId', i.leaf_id,
    'leafNumber', p_leaf_number,
    'bankAccountId', i.bank_account_id,
    'supplierId', i.supplier_id,
    'expenseId', i.expense_id,
    'nonSupplierCategory', i.non_supplier_category,
    'accountCode', i.account_code,
    'payeeName', i.payee_name,
    'amountCentimes', i.amount_centimes,
    'wordsLang', i.words_lang,
    'place', i.place,
    'issueDate', i.issue_date,
    'dueDate', i.due_date,
    'state', i.state,
    'handwritten', i.handwritten,
    'outcome', coalesce(i.outcome,
      CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END),
    'outcomeOn', CASE
      WHEN coalesce(i.outcome,
        CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END) = 'cashed'
      THEN coalesce(bl.effective_debit_date, i.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
      ELSE coalesce(i.outcome_on, CASE WHEN p.status IN ('cleared', 'bounced', 'cancelled') THEN p.status_changed_on END)
    END,
    'rejectReasonCode', coalesce(i.reject_reason_code, p.reject_reason_code),
    'bankLineId', bl.line_id,
    'bankDebitDate', bl.effective_debit_date
  )
    FROM (SELECT 1) anchor
    LEFT JOIN public.payments p ON (p.company_id, p.id) = (i.company_id, i.payment_id)
    LEFT JOIN public.issued_instrument_bank_links bl
      ON (bl.company_id, bl.issued_instrument_id) = (i.company_id, i.id) AND bl.unlinked_at IS NULL
$$;

-- Restated from 1180_issued_instrument_bank_links.sql:1051 (APPLIED LAST definition of app.issued_get).
CREATE OR REPLACE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE i public.issued_instruments; leaf_number text; allocations jsonb; bank_link jsonb; pay_reason text;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT d.* INTO i FROM public.issued_instruments d WHERE d.company_id = app.current_company_id() AND d.id = p_id;
  IF NOT FOUND OR NOT app._cheque_payroll_allowed(i.non_supplier_category, false) THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT l.number INTO leaf_number FROM public.instrument_leaves l WHERE (l.company_id, l.id) = (i.company_id, i.leaf_id);
  IF i.payment_id IS NOT NULL THEN
    SELECT p.reject_reason INTO pay_reason FROM public.payments p WHERE (p.company_id, p.id) = (i.company_id, i.payment_id);
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'documentId', a.document_id, 'amountCentimes', a.amount_centimes, 'grossCentimes', a.gross_centimes,
      'fiscal', jsonb_strip_nulls(jsonb_build_object('grossCentimes', a.fiscal -> 'gross_centimes',
        'certificateRef', a.fiscal -> 'certificate_ref', 'cashException', a.fiscal -> 'cash_exception',
        'exceptionReference', a.fiscal -> 'exception_reference', 'betweenTraders', a.fiscal -> 'between_traders')))
      ORDER BY a.document_id), '[]') INTO allocations
    FROM public.issued_instrument_allocations a WHERE a.company_id = i.company_id AND a.issued_instrument_id = i.id AND NOT a.released;
  SELECT jsonb_build_object(
           'linkId', bl.id,
           'lineId', bl.line_id,
           'statementId', sl.statement_id,
           'bankAccountId', bl.bank_account_id,
           'effectiveDebitDate', bl.effective_debit_date,
           'bankMatchId', bl.bank_match_id,
           'ledgerEntryId', bl.ledger_entry_id,
           'clearedOnLink', bl.cleared_on_link
         )
    INTO bank_link
    FROM public.issued_instrument_bank_links bl
    JOIN public.bank_statement_lines sl ON (sl.company_id, sl.id) = (bl.company_id, bl.line_id)
   WHERE bl.company_id = i.company_id AND bl.issued_instrument_id = i.id AND bl.unlinked_at IS NULL;
  RETURN app._issued_summary(i, leaf_number) || jsonb_build_object(
    'cause', i.cause, 'drawerName', i.drawer_name,
    'drawerAddress', i.drawer_address, 'wordsText', i.words_text, 'paymentId', i.payment_id,
    'ledgerEntryId', i.ledger_entry_id, 'allocations', allocations,
    'preparedBy', i.prepared_by, 'preparedAt', i.prepared_at, 'cancelledBy', i.cancelled_by,
    'cancelledAt', i.cancelled_at, 'cancelReason', i.cancel_reason, 'givenTo', i.given_to,
    'rejectReason', coalesce(i.reject_reason, pay_reason), 'noticeReceivedOn', i.notice_received_on, 'bankLink', bank_link
  );
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Requirement (c) [S2]: Bank reconciliation report (no double-count for linked category cheques)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1166_ledger_per_bank_reports.sql:276 (APPLIED LAST definition of app.ledger_bank_reconciliation).
CREATE OR REPLACE FUNCTION app.ledger_bank_reconciliation(p_as_of date DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_as_of   date := coalesce(p_as_of, app.today());
    v_set     public.ledger_settings;
    v_live    boolean;
    v_multi   boolean;
    v_hide_ai boolean;
    v_hidden  uuid[];
    v_zero    uuid[];
    v_base_id uuid;
    v_legacy_bank_id uuid;
    v_accounts jsonb := '[]'::jsonb;
    v_legacy_bal bigint := 0;
    v_legacy_cnt bigint := 0;
    v_total_ledger bigint := 0;
    v_total_stmt bigint;
    v_total_unrec_cnt bigint := 0;
    v_total_unrec_net bigint;
    v_total_typed bigint;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    v_live := coalesce(v_set.live, false);
    v_hidden := app._ledger_ai_hidden_entries(v_company);
    v_zero := app._ledger_zeroing_ids(v_company, v_as_of);
    v_hide_ai := app._payroll_ai_channel()
      AND (EXISTS (SELECT 1 FROM public.ledger_occasional_payment_events oe WHERE oe.company_id = v_company)
           OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company));

    SELECT (app._ledger_rule(v_company, 'bank')).account_id INTO v_base_id;
    SELECT count(*) > 1 INTO v_multi FROM public.bank_accounts b WHERE b.company_id = v_company;

    IF NOT EXISTS (SELECT 1 FROM public.bank_accounts b WHERE b.company_id = v_company) THEN
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_legacy_bal
        FROM public.ledger_lines l
       WHERE v_live AND l.company_id = v_company AND l.account_id = v_base_id
         AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden);

      SELECT jsonb_build_array(jsonb_build_object(
        'bankAccountId', NULL,
        'bankLabel', 'Banque (5141)',
        'bankName', NULL,
        'ribLast4', NULL,
        'isDefault', true,
        'active', true,
        'isLegacy', true,
        'accountId', v_base_id,
        'accountCode', coalesce((SELECT a.code FROM public.ledger_accounts a WHERE a.id = v_base_id), '5141'),
        'journalCode', 'BQ',
        'ledgerBalanceCentimes', v_legacy_bal::text,
        'legacyBalanceCentimes', NULL,
        'legacyLabel', NULL,
        'latestStatementId', NULL,
        'latestStatementEnd', NULL,
        'statementBalanceCentimes', NULL,
        'unreconciledStatementLinesCount', 0,
        'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE '0' END,
        'typedBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE (
          SELECT x.amount_centimes::text FROM public.bank_balance_entries x
           WHERE x.company_id = v_company AND x.as_of <= v_as_of
           ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1) END,
        'typedBalanceAsOf', CASE WHEN v_hide_ai THEN NULL ELSE (
          SELECT x.as_of FROM public.bank_balance_entries x
           WHERE x.company_id = v_company AND x.as_of <= v_as_of
           ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1) END,
        'varianceCentimes', NULL
      )) INTO v_accounts;
    ELSE
      IF v_multi THEN
        SELECT j.bank_account_id INTO v_legacy_bank_id
          FROM public.ledger_journals j
         WHERE j.company_id = v_company AND j.carries_legacy_5141
         LIMIT 1;
        IF v_live THEN
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0), count(*)
            INTO v_legacy_bal, v_legacy_cnt
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.account_id = v_base_id
             AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden);
        END IF;
      END IF;

      WITH banks AS (
        SELECT b.id AS bank_account_id,
               b.label AS bank_label,
               b.bank_name,
               b.rib_last4,
               b.is_default,
               b.active,
               false AS is_legacy,
               coalesce(r.account_id, v_base_id) AS account_id,
               a.code AS account_code,
               coalesce(j.code, 'BQ') AS journal_code,
               (v_multi AND v_legacy_bank_id = b.id) AS carries_legacy,
               (CASE WHEN v_live THEN coalesce((
                 SELECT sum(l.debit_centimes - l.credit_centimes)::bigint
                   FROM public.ledger_lines l
                  WHERE l.company_id = v_company AND l.account_id = coalesce(r.account_id, v_base_id)
                    AND l.entry_date <= v_as_of AND l.entry_id <> ALL (v_zero) AND l.entry_id <> ALL (v_hidden)
               ), 0) ELSE 0 END)
               + (CASE WHEN v_multi AND v_live AND v_legacy_bank_id = b.id THEN v_legacy_bal ELSE 0 END) AS ledger_balance,
               st.id AS latest_statement_id,
               st.period_end AS latest_statement_end,
               st.closing_centimes AS statement_balance,
               coalesce(unrec.cnt, 0)::bigint AS unrec_cnt,
               coalesce(unrec.net, 0)::bigint AS unrec_net,
               typed.amount_centimes AS typed_balance,
               typed.as_of AS typed_as_of
          FROM public.bank_accounts b
          LEFT JOIN public.ledger_account_rules r
            ON r.company_id = b.company_id AND r.key = 'bank' AND r.scope_type = 'bank_account' AND r.scope_id = b.id
           AND v_multi
          LEFT JOIN public.ledger_accounts a
            ON a.company_id = b.company_id AND a.id = coalesce(r.account_id, v_base_id)
          LEFT JOIN public.ledger_journals j
            ON j.company_id = b.company_id AND j.bank_account_id = b.id
           AND v_multi
          LEFT JOIN LATERAL (
            SELECT s.id, s.period_end, s.closing_centimes
              FROM public.bank_statements s
             WHERE s.company_id = b.company_id AND s.account_id = b.id
               AND s.status IN ('balanced', 'reconciled') AND s.period_end <= v_as_of
             ORDER BY s.period_end DESC, s.created_at DESC, s.id DESC LIMIT 1
          ) st ON true
          LEFT JOIN LATERAL (
            SELECT count(*)::bigint AS cnt,
                   coalesce(sum(CASE WHEN bl.amount_centimes >= 0 THEN rem ELSE -rem END), 0)::bigint AS net
              FROM (
                SELECT bl.amount_centimes,
                       abs(bl.amount_centimes::numeric)
                       - coalesce((
                           SELECT sum(m.amount_centimes) FROM public.bank_matches m
                            WHERE m.company_id = v_company AND m.line_id = bl.id AND m.undone_at IS NULL
                         ), 0)
                       - coalesce((
                           -- Exclude active free-link category cheques whose clearing/bank entry is booked
                           -- and non-reversed on/before v_as_of (truly unbooked free-beneficiary cheques stay unreconciled).
                           SELECT sum(ibl.amount_centimes)
                             FROM public.issued_instrument_bank_links ibl
                             JOIN public.issued_instruments ii
                               ON ii.company_id = ibl.company_id AND ii.id = ibl.issued_instrument_id
                             JOIN public.ledger_entries clr
                               ON clr.company_id = ibl.company_id
                              AND clr.id = coalesce(
                                    ibl.ledger_entry_id,
                                    ii.clearing_ledger_entry_id,
                                    -- The handover entry when it hit the bank itself (cheques_issued mapped to the
                                    -- bank, or replayed after books off / pause: Fable 2026-12-04 item 2).
                                    (SELECT he.id
                                       FROM (SELECT app._issued_handover_entry(ii.company_id, ii.id, ii.ledger_entry_id) AS id) he
                                      WHERE ii.non_supplier_category IS NOT NULL
                                        AND EXISTS (
                                          SELECT 1 FROM public.ledger_lines ll
                                          JOIN public.ledger_account_rules lr
                                            ON lr.company_id = ll.company_id AND lr.account_id = ll.account_id AND lr.key = 'bank'
                                           WHERE ll.company_id = v_company AND ll.entry_id = he.id
                                        ))
                                  )
                            WHERE ibl.company_id = v_company AND ibl.line_id = bl.id
                              AND ibl.bank_match_id IS NULL AND ibl.unlinked_at IS NULL
                              AND v_live AND clr.entry_date <= v_as_of
                              AND NOT EXISTS (
                                SELECT 1 FROM public.ledger_entries rev
                                 WHERE rev.company_id = v_company AND rev.reverses_id = clr.id AND rev.entry_date <= v_as_of
                              )
                         ), 0) AS rem
                  FROM public.bank_statement_lines bl
                  JOIN public.bank_statements s ON s.company_id = bl.company_id AND s.id = bl.statement_id
                 WHERE bl.company_id = v_company AND s.account_id = b.id
                   AND s.status IN ('balanced', 'reconciled') AND s.period_end <= v_as_of
                   AND NOT bl.personal
              ) bl
             WHERE bl.rem > 0
          ) unrec ON true
          LEFT JOIN LATERAL (
            SELECT e.amount_centimes, e.as_of
              FROM public.bank_balance_entries e
             WHERE e.company_id = v_company AND e.as_of <= v_as_of
               AND (e.bank_account_id = b.id OR (NOT v_multi AND e.bank_account_id IS NULL))
             ORDER BY (e.bank_account_id = b.id) DESC, e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1
          ) typed ON true
         WHERE b.company_id = v_company
      )
      SELECT coalesce(jsonb_agg(jsonb_build_object(
               'bankAccountId', bank_account_id,
               'bankLabel', bank_label,
               'bankName', bank_name,
               'ribLast4', rib_last4,
               'isDefault', is_default,
               'active', active,
               'isLegacy', false,
               'accountId', account_id,
               'accountCode', account_code,
               'journalCode', journal_code,
               'ledgerBalanceCentimes', ledger_balance::text,
               'legacyBalanceCentimes', CASE WHEN carries_legacy AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN v_legacy_bal::text END,
               'legacyLabel', CASE WHEN carries_legacy AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN 'Historique 5141 inclus' END,
               'latestStatementId', latest_statement_id,
               'latestStatementEnd', latest_statement_end,
               'statementBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE statement_balance::text END,
               'unreconciledStatementLinesCount', unrec_cnt,
               'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE unrec_net::text END,
               'typedBalanceCentimes', CASE WHEN v_hide_ai THEN NULL ELSE typed_balance::text END,
               'typedBalanceAsOf', CASE WHEN v_hide_ai THEN NULL ELSE typed_as_of END,
               'varianceCentimes', CASE WHEN NOT v_hide_ai AND statement_balance IS NOT NULL THEN (ledger_balance - statement_balance)::text END
             ) ORDER BY active DESC, is_default DESC, bank_label, bank_account_id), '[]'::jsonb)
        INTO v_accounts
        FROM banks;

      IF v_multi AND v_live AND v_legacy_bank_id IS NULL AND (v_legacy_cnt > 0 OR v_legacy_bal <> 0) THEN
        v_accounts := v_accounts || jsonb_build_array(jsonb_build_object(
          'bankAccountId', NULL,
          'bankLabel', 'Historique commun (5141)',
          'bankName', NULL,
          'ribLast4', NULL,
          'isDefault', false,
          'active', true,
          'isLegacy', true,
          'accountId', v_base_id,
          'accountCode', coalesce((SELECT a.code FROM public.ledger_accounts a WHERE a.id = v_base_id), '5141'),
          'journalCode', 'BQ',
          'ledgerBalanceCentimes', v_legacy_bal::text,
          'legacyBalanceCentimes', v_legacy_bal::text,
          'legacyLabel', 'Historique commun (5141)',
          'latestStatementId', NULL,
          'latestStatementEnd', NULL,
          'statementBalanceCentimes', NULL,
          'unreconciledStatementLinesCount', 0,
          'unreconciledStatementNetCentimes', CASE WHEN v_hide_ai THEN NULL ELSE '0' END,
          'typedBalanceCentimes', NULL,
          'typedBalanceAsOf', NULL,
          'varianceCentimes', NULL
        ));
      END IF;
    END IF;

    SELECT coalesce(sum((r ->> 'ledgerBalanceCentimes')::bigint), 0),
           CASE WHEN NOT v_hide_ai AND count(r ->> 'statementBalanceCentimes') > 0
                THEN sum((r ->> 'statementBalanceCentimes')::bigint) END,
           coalesce(sum((r ->> 'unreconciledStatementLinesCount')::bigint), 0),
           CASE WHEN NOT v_hide_ai
                THEN coalesce(sum((r ->> 'unreconciledStatementNetCentimes')::bigint), 0) END,
           CASE WHEN NOT v_hide_ai AND count(r ->> 'typedBalanceCentimes') > 0
                THEN sum((r ->> 'typedBalanceCentimes')::bigint) END
      INTO v_total_ledger, v_total_stmt, v_total_unrec_cnt, v_total_unrec_net, v_total_typed
      FROM jsonb_array_elements(v_accounts) AS r;

    RETURN jsonb_build_object(
      'asOf', v_as_of,
      'live', v_live,
      'accounts', v_accounts,
      'total', jsonb_build_object(
        'ledgerBalanceCentimes', v_total_ledger::text,
        'statementBalanceCentimes', v_total_stmt::text,
        'unreconciledStatementLinesCount', v_total_unrec_cnt,
        'unreconciledStatementNetCentimes', v_total_unrec_net::text,
        'typedBalanceCentimes', v_total_typed::text,
        'varianceCentimes', CASE WHEN NOT v_hide_ai AND v_total_stmt IS NOT NULL THEN (v_total_ledger - v_total_stmt)::text END
      )
    );
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Requirement (e): Treasury checks (51419/4415 parity for category cheques + AI wall)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1166_ledger_per_bank_reports.sql:122 (APPLIED LAST definition of app._ledger_checks_treasury).
-- Includes uncashed posted non-supplier category cheques/LCN on cheques_issued (51419) and
-- supplier_notes (4415), and excludes AI-hidden payroll entries via app._ledger_ai_hidden_entries
-- so AI callers never see payroll cheque balances on 51419/4415 while keeping diff_centimes = 0.
CREATE OR REPLACE FUNCTION app._ledger_checks_treasury(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_zero    uuid[] := app._ledger_zeroing_ids(app.current_company_id(), p_as_of);
    v_hidden  uuid[] := app._ledger_ai_hidden_entries(app.current_company_id());
    v_set     public.ledger_settings;
    v_start   date;
    v_cutoff  date := coalesce(p_as_of, app.today());
    v_exp     bigint;
    v_extra   bigint;
    v_act     bigint;
    v_multi   boolean;
    v_g_as_of date;
    v_g_amt   bigint;
    v_hide_ai boolean;
    r         record;
    b         record;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');

    -- Cash boxes.
    FOR r IN SELECT x.id, x.name FROM public.cash_registers x WHERE x.company_id = v_company ORDER BY x.created_at, x.id LOOP
      SELECT coalesce(sum(m.amount_centimes), 0) INTO v_exp
        FROM public.cash_movements m
       WHERE m.company_id = v_company AND m.register_id = r.id AND (p_as_of IS NULL OR greatest(m.occurred_on, v_start) <= p_as_of);
      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company AND l.cash_register_id = r.id AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)));
      RETURN QUERY SELECT ('cash:' || r.id::text)::text, ('Caisse ' || r.name || ' : écritures = mouvements')::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    -- Instruments: (code, label, rule key, direction, method, statuses, sign of the balance).
    FOR b IN
      SELECT * FROM (VALUES
        ('cheques_in_hand',   'Chèques en portefeuille',           'cheques_in_hand',   'in',  'cheque', ARRAY['recorded']::text[],               1),
        ('cheques_deposited', 'Chèques à l''encaissement',         'cheques_deposited', 'in',  'cheque', ARRAY['deposited']::text[],              1),
        ('notes',             'Effets à recevoir en portefeuille', 'customer_notes',    'in',  'lcn',    ARRAY['recorded']::text[],               1),
        ('notes_deposited',   'Effets à l''encaissement',          'notes_deposited',   'in',  'lcn',    ARRAY['deposited']::text[],              1),
        ('cheques_issued',    'Chèques émis non débités',          'cheques_issued',    'out', 'cheque', ARRAY['recorded', 'deposited']::text[], -1),
        ('notes_issued',      'Effets à payer',                    'supplier_notes',    'out', 'lcn',    ARRAY['recorded', 'deposited']::text[], -1)
      ) AS q (code, label, key, direction, method, statuses, sign)
    LOOP
      IF b.key = 'cheques_issued' AND EXISTS (
           SELECT 1 FROM public.ledger_account_rules x
             JOIN public.ledger_account_rules y ON y.company_id = x.company_id AND y.account_id = x.account_id AND y.key = 'bank'
            WHERE x.company_id = v_company AND x.key = 'cheques_issued') THEN
        CONTINUE;
      END IF;
      SELECT coalesce(sum(p.amount_centimes), 0) INTO v_exp
        FROM (SELECT DISTINCT ON (hh.payment_id) hh.payment_id, hh.status
                FROM public.payment_status_history hh
               WHERE hh.company_id = v_company AND (p_as_of IS NULL OR hh.on_day <= p_as_of)
               ORDER BY hh.payment_id, hh.seq DESC) lst
        JOIN public.payments p ON p.company_id = v_company AND p.id = lst.payment_id
       WHERE p.direction = b.direction AND p.method::text = b.method AND lst.status::text = ANY (b.statuses);

      v_extra := 0;
      IF b.key IN ('cheques_issued', 'supplier_notes') THEN
        SELECT coalesce(sum(ii.amount_centimes), 0) INTO v_extra
          FROM public.issued_instruments ii
          JOIN public.ledger_entries he
            ON he.company_id = ii.company_id AND he.id = ii.ledger_entry_id
         WHERE ii.company_id = v_company
           AND ii.payment_id IS NULL
           AND ii.non_supplier_category IS NOT NULL
           AND ii.kind = b.method
           AND ii.state = 'given'
           AND (p_as_of IS NULL OR (he.entry_date <= p_as_of AND he.id <> ALL (v_zero)))
           AND he.id <> ALL (v_hidden)
           AND NOT EXISTS (
             SELECT 1 FROM public.ledger_entries rev
              WHERE rev.company_id = v_company AND rev.reverses_id = he.id
                AND (p_as_of IS NULL OR rev.entry_date <= p_as_of)
           )
           AND NOT EXISTS (
             SELECT 1 FROM public.ledger_entries clr
              WHERE clr.company_id = v_company
                AND clr.source_type IN ('issued_instrument', 'pay_run')
                AND clr.source_id = ii.id
                AND clr.source_event LIKE 'cheque_clear:%'
                AND clr.reverses_id IS NULL
                AND (p_as_of IS NULL OR clr.entry_date <= p_as_of)
                AND NOT EXISTS (
                  SELECT 1 FROM public.ledger_entries urev
                   WHERE urev.company_id = v_company AND urev.reverses_id = clr.id
                     AND (p_as_of IS NULL OR urev.entry_date <= p_as_of)
                )
           );
        v_exp := v_exp + v_extra;
      END IF;

      SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) * b.sign INTO v_act
        FROM public.ledger_lines l
       WHERE l.company_id = v_company
         AND (p_as_of IS NULL OR (l.entry_date <= p_as_of AND l.entry_id <> ALL (v_zero)))
         AND (b.key NOT IN ('cheques_issued', 'supplier_notes') OR l.entry_id <> ALL (v_hidden))
         AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = b.key);
      RETURN QUERY SELECT b.code::text, b.label::text, v_exp, v_act, v_act - v_exp, true;
    END LOOP;

    v_hide_ai := app._payroll_ai_channel()
      AND (EXISTS (SELECT 1 FROM public.ledger_occasional_payment_events oe WHERE oe.company_id = v_company)
           OR EXISTS (SELECT 1 FROM public.ledger_payroll_settlement_events se WHERE se.company_id = v_company));

    IF NOT v_hide_ai THEN
      -- Information: per-bank manual balance (when multi-bank and typed per account) and total bank vs typed.
      SELECT count(*) > 1 INTO v_multi FROM public.bank_accounts ba WHERE ba.company_id = v_company;
      IF v_multi THEN
        FOR r IN
          SELECT ba.id, ba.label, e.as_of, e.amount_centimes,
                 coalesce(j.carries_legacy_5141, false) AS carries_legacy_5141,
                 (SELECT r0.account_id FROM public.ledger_account_rules r0
                   WHERE r0.company_id = v_company AND r0.key = 'bank' AND r0.scope_type IS NULL) AS base_account_id,
                 coalesce(
                   (SELECT r2.account_id FROM public.ledger_account_rules r2
                     WHERE r2.company_id = v_company AND r2.key = 'bank' AND r2.scope_type = 'bank_account' AND r2.scope_id = ba.id),
                   (SELECT r0.account_id FROM public.ledger_account_rules r0
                     WHERE r0.company_id = v_company AND r0.key = 'bank' AND r0.scope_type IS NULL)
                 ) AS account_id
            FROM public.bank_accounts ba
            LEFT JOIN public.ledger_journals j
              ON j.company_id = ba.company_id AND j.bank_account_id = ba.id
            JOIN LATERAL (
              SELECT x.as_of, x.amount_centimes FROM public.bank_balance_entries x
               WHERE x.company_id = v_company AND x.bank_account_id = ba.id AND x.as_of <= v_cutoff
               ORDER BY x.as_of DESC, x.entered_at DESC, x.id DESC LIMIT 1
            ) e ON true
           WHERE ba.company_id = v_company
           ORDER BY ba.is_default DESC, ba.label, ba.id
        LOOP
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.entry_date <= r.as_of
             AND (l.account_id = r.account_id OR (r.carries_legacy_5141 AND l.account_id = r.base_account_id));
          RETURN QUERY SELECT ('bank_vs_typed:' || r.id::text)::text,
                              ('Banque ' || r.label || ' : écritures vs solde saisi (information)')::text,
                              r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
        END LOOP;
      END IF;

      SELECT e.as_of, e.amount_centimes INTO v_g_as_of, v_g_amt
        FROM public.bank_balance_entries e
       WHERE e.company_id = v_company AND e.bank_account_id IS NULL AND e.as_of <= v_cutoff
       ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1;

      IF v_multi AND EXISTS (
        SELECT 1 FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.bank_account_id IS NOT NULL AND e.as_of <= v_cutoff
      ) AND (v_g_as_of IS NULL OR EXISTS (
        SELECT 1 FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.bank_account_id IS NOT NULL AND e.as_of <= v_cutoff AND e.as_of > v_g_as_of
      )) THEN
        SELECT coalesce(sum(e.amount_centimes), 0)::bigint INTO v_exp
          FROM (SELECT DISTINCT ON (x.bank_account_id) x.amount_centimes
                  FROM public.bank_balance_entries x
                 WHERE x.company_id = v_company AND x.bank_account_id IS NOT NULL AND x.as_of <= v_cutoff
                 ORDER BY x.bank_account_id, x.as_of DESC, x.entered_at DESC, x.id DESC) e;
        SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
          FROM public.ledger_lines l
         WHERE l.company_id = v_company AND l.entry_date <= v_cutoff
           AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
        RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                            v_exp, v_act, v_act - v_exp, false;
      ELSE
        SELECT e.as_of, e.amount_centimes INTO r
          FROM public.bank_balance_entries e
         WHERE e.company_id = v_company AND e.as_of <= v_cutoff
         ORDER BY e.as_of DESC, e.entered_at DESC, e.id DESC LIMIT 1;
        IF FOUND THEN
          SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
            FROM public.ledger_lines l
           WHERE l.company_id = v_company AND l.entry_date <= r.as_of
             AND l.account_id IN (SELECT x.account_id FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.key = 'bank');
          RETURN QUERY SELECT 'bank_vs_typed'::text, 'Banque : écritures vs solde saisi (information)'::text,
                              r.amount_centimes::bigint, v_act, v_act - r.amount_centimes::bigint, false;
        END IF;
      END IF;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners, revokes, grants (restated for every function above)
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app._issued_state_transition()'::regprocedure,
    'app._issued_non_supplier_clear_entry(public.issued_instruments,date,uuid,text)'::regprocedure,
    'app._issued_bank_link_apply(public.bank_statement_lines,uuid,boolean)'::regprocedure,
    'app.bank_proposals(uuid)'::regprocedure,
    'app._issued_summary(public.issued_instruments,text)'::regprocedure,
    'app._ledger_swap_lines(jsonb)'::regprocedure,
    'app._issued_handover_entry(uuid,uuid,uuid)'::regprocedure,
    'app._issued_category_not_on_lcn()'::regprocedure,
    'app._ledger_from_pay_run(uuid,text)'::regprocedure,
    'app._ledger_from_issued_instrument(uuid,text)'::regprocedure,
    'app._issued_replay_clear(uuid,text)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;

  FOREACH sig IN ARRAY ARRAY[
    'app.instrument_give(uuid,uuid,text,boolean,text,uuid)'::regprocedure,
    'app.instrument_outcome(uuid,uuid,text,date,text,date,text)'::regprocedure,
    'app.issued_unlink_bank_line_once(uuid,uuid,text)'::regprocedure,
    'app.issued_bank_line_candidates(uuid)'::regprocedure,
    'app.bank_line_choices(uuid)'::regprocedure,
    'app.bank_line_matches(uuid)'::regprocedure,
    'app.issued_get(uuid)'::regprocedure,
    'app.ledger_bank_reconciliation(date)'::regprocedure,
    'app._ledger_checks_treasury(date)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;
