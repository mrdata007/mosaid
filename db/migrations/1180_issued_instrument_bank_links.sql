-- W4-7a (B10, MONEY - Fable review): link handed-over issued cheques and LCNs to their bank
-- statement debit lines, clear 51419/4415 -> paying bank 5141x (PR #250) on effective bank debit
-- date (bank_statement_lines.booked_on), and support safe unlink with ledger reversal via
-- app._ledger_reverse_entry (never mutating posted ledger entries).
--
-- Restated functions (APPLIED LAST sources):
--   * app.tg_payment_status_history_ledger_post()                  <- 0305_ledger_post_treasury.sql:222
--   * app.bank_proposals(uuid)                                     <- 1165_ledger_per_bank_account.sql:1798
--   * app._bank_apply_item(bank_statement_lines,text,uuid,bigint,text,uuid,boolean)
--                                                                  <- 1165_ledger_per_bank_account.sql:1872
--   * app.bank_confirm_once(uuid,uuid,jsonb)                       <- 1165_ledger_per_bank_account.sql:1954
--   * app.bank_undo_once(uuid,uuid)                                <- 0270_bank_line_ops.sql:139
--   * app.bank_line_choices(uuid)                                  <- 0270_bank_line_ops.sql:188
--   * app.bank_line_matches(uuid)                                  <- 0270_bank_line_ops.sql:220
--   * app.bank_void_once(uuid,uuid)                                <- 0270_bank_line_ops.sql:242
--   * app.bank_accountant_once(uuid,uuid,boolean)                  <- 0270_bank_line_ops.sql:274
--   * app._issued_summary(public.issued_instruments,text)          <- 0993_live_instrument_print.sql:318
--   * app.issued_get(uuid)                                         <- 0993_live_instrument_print.sql:329

-- ---------------------------------------------------------------------------------------------
-- 1. issued_instrument_bank_links (append-only; unlink sets unlinked_* and reversal_entry_id)
-- ---------------------------------------------------------------------------------------------
CREATE TABLE public.issued_instrument_bank_links (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id            uuid NOT NULL REFERENCES public.companies(id),
  issued_instrument_id  uuid NOT NULL,
  line_id               uuid NOT NULL,
  bank_account_id       uuid NOT NULL,
  bank_match_id         uuid,
  amount_centimes       bigint NOT NULL CHECK (amount_centimes > 0),
  effective_debit_date  date NOT NULL,
  cleared_on_link       boolean NOT NULL DEFAULT false,
  prev_payment_status   app.payment_status,
  ledger_entry_id       uuid,
  reversal_entry_id     uuid,
  linked_by             uuid NOT NULL,
  linked_at             timestamptz NOT NULL DEFAULT now(),
  unlinked_by           uuid,
  unlinked_at           timestamptz,
  unlink_reason         text CHECK (unlink_reason IS NULL OR char_length(btrim(unlink_reason)) BETWEEN 1 AND 500),
  UNIQUE (company_id, id),
  CHECK ((unlinked_at IS NULL) = (unlinked_by IS NULL)),
  CHECK (unlinked_at IS NULL OR unlink_reason IS NOT NULL),
  CHECK (reversal_entry_id IS NULL OR unlinked_at IS NOT NULL),
  CHECK (prev_payment_status IS NULL OR prev_payment_status IN ('recorded', 'deposited')),
  FOREIGN KEY (company_id, issued_instrument_id) REFERENCES public.issued_instruments(company_id, id),
  FOREIGN KEY (company_id, line_id) REFERENCES public.bank_statement_lines(company_id, id),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts(company_id, id),
  FOREIGN KEY (company_id, bank_match_id) REFERENCES public.bank_matches(company_id, id),
  FOREIGN KEY (company_id, ledger_entry_id) REFERENCES public.ledger_entries(company_id, id),
  FOREIGN KEY (company_id, reversal_entry_id) REFERENCES public.ledger_entries(company_id, id),
  FOREIGN KEY (company_id, linked_by) REFERENCES public.memberships(company_id, user_id),
  FOREIGN KEY (company_id, unlinked_by) REFERENCES public.memberships(company_id, user_id)
);

CREATE UNIQUE INDEX issued_instrument_bank_links_active_paper
  ON public.issued_instrument_bank_links(company_id, issued_instrument_id)
  WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX issued_instrument_bank_links_active_line
  ON public.issued_instrument_bank_links(company_id, line_id)
  WHERE unlinked_at IS NULL;
CREATE UNIQUE INDEX issued_instrument_bank_links_active_match
  ON public.issued_instrument_bank_links(company_id, bank_match_id)
  WHERE bank_match_id IS NOT NULL AND unlinked_at IS NULL;
CREATE INDEX issued_instrument_bank_links_paper_date
  ON public.issued_instrument_bank_links(company_id, issued_instrument_id, effective_debit_date);

ALTER TABLE public.issued_instrument_bank_links OWNER TO app_owner;
ALTER TABLE public.issued_instrument_bank_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.issued_instrument_bank_links FORCE ROW LEVEL SECURITY;
CREATE POLICY company_wall ON public.issued_instrument_bank_links FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()))
  WITH CHECK (company_id = (SELECT app.current_company_id()));
REVOKE ALL ON public.issued_instrument_bank_links FROM PUBLIC, app_user;
INSERT INTO public.audit_read_rules (table_name, permission_code)
VALUES ('issued_instrument_bank_links', 'bank.view');
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.issued_instrument_bank_links
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER immutable_link BEFORE UPDATE OR DELETE ON public.issued_instrument_bank_links
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('unlinked_by', 'unlinked_at', 'unlink_reason', 'reversal_entry_id');
CREATE TRIGGER immutable_link_truncate BEFORE TRUNCATE ON public.issued_instrument_bank_links
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();

-- ---------------------------------------------------------------------------------------------
-- 2. Payment status ledger trigger: support clean reversal via app._ledger_reverse_entry
-- ---------------------------------------------------------------------------------------------
-- Restated from 0305_ledger_post_treasury.sql:222 (when issued_unlink_bank_line_once reverts a
-- cleared payment to its prior status, reverses the exact clearing ledger entry via
-- app._ledger_reverse_entry instead of mutating or double-posting; driven strictly by the
-- app_owner-only issued_instrument_bank_links row + cleared -> recorded/deposited transition,
-- with zero caller-writable GUCs).
CREATE OR REPLACE FUNCTION app.tg_payment_status_history_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live          boolean;
    v_prev_status   app.payment_status;
    v_link_id       uuid;
    v_rev_entry     uuid;
    v_unlink_reason text;
    v_rev_id        uuid;
  BEGIN
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF coalesce(v_live, false) THEN
      IF NEW.status IN ('recorded', 'deposited') THEN
        SELECT h.status INTO v_prev_status
          FROM public.payment_status_history h
         WHERE h.company_id = NEW.company_id AND h.payment_id = NEW.payment_id AND h.seq < NEW.seq
         ORDER BY h.seq DESC LIMIT 1;
        IF v_prev_status = 'cleared' THEN
          SELECT bl.id, bl.ledger_entry_id, bl.unlink_reason
            INTO v_link_id, v_rev_entry, v_unlink_reason
            FROM public.issued_instruments ii
            JOIN public.issued_instrument_bank_links bl
              ON bl.company_id = ii.company_id AND bl.issued_instrument_id = ii.id
           WHERE ii.company_id = NEW.company_id AND ii.payment_id = NEW.payment_id
             AND bl.cleared_on_link
             AND bl.unlinked_at IS NOT NULL
             AND bl.reversal_entry_id IS NULL
             AND bl.ledger_entry_id IS NOT NULL
           ORDER BY bl.unlinked_at DESC, bl.id DESC
           LIMIT 1;
          IF v_rev_entry IS NOT NULL AND EXISTS (
            SELECT 1 FROM public.ledger_entries e
             WHERE e.company_id = NEW.company_id AND e.id = v_rev_entry
               AND e.source_type = 'payment' AND e.source_id = NEW.payment_id
               AND e.reverses_id IS NULL
          ) THEN
            v_rev_id := app._ledger_reverse_entry(
              NEW.company_id, v_rev_entry, 'payment', NEW.payment_id, 'status:' || NEW.seq::text,
              'Annulation rapprochement : ' || left(coalesce(v_unlink_reason, ''), 200), false
            );
            UPDATE public.issued_instrument_bank_links
               SET reversal_entry_id = v_rev_id
             WHERE company_id = NEW.company_id AND id = v_link_id;
            RETURN NULL;
          END IF;
        END IF;
      END IF;
      PERFORM app._ledger_from_payment_status(NEW.seq);
    END IF;
    RETURN NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Remaining amount helper & core issued-instrument <-> bank-statement-line link helpers
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app._bank_line_remaining(p_company uuid, p_line uuid) RETURNS numeric
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT abs(l.amount_centimes::numeric)
         - coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
                      WHERE m.company_id = p_company AND m.line_id = l.id AND m.undone_at IS NULL), 0)
         - coalesce((SELECT sum(bl.amount_centimes) FROM public.issued_instrument_bank_links bl
                      WHERE bl.company_id = p_company AND bl.line_id = l.id
                        AND bl.bank_match_id IS NULL AND bl.unlinked_at IS NULL), 0)
      FROM public.bank_statement_lines l
     WHERE l.company_id = p_company AND l.id = p_line
  $$;

CREATE FUNCTION app._issued_bank_link_apply(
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
    v_link_id        uuid;
    v_exp_bank       uuid;
  BEGIN
    i := app._cheque_lock_paper(p_paper_id);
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
        -- Already hand-marked cashed before statement linking: reconcile with action = 'link' (same
        -- policy as 0270/1165 _bank_apply_item) without mutating or reversing the previously booked
        -- clearing entry (which may already sit in a locked fiscal period or declared VAT return).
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
      -- Free-beneficiary issued cheque / LCN (no payment_id, no expense_id): tracking + bank reconciliation link.
      IF i.outcome IS NOT NULL AND i.outcome <> 'cashed' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF l.booked_on < ((i.given_at AT TIME ZONE 'Africa/Casablanca')::date) OR l.booked_on > app.today() THEN
        RAISE EXCEPTION 'invalid_date';
      END IF;
      IF i.outcome IS NULL THEN
        v_cleared_on_lnk := true;
        UPDATE public.issued_instruments
           SET outcome = 'cashed', outcome_on = l.booked_on
         WHERE company_id = c AND id = i.id;
      END IF;
    END IF;

    INSERT INTO public.issued_instrument_bank_links(
      company_id, issued_instrument_id, line_id, bank_account_id, bank_match_id,
      amount_centimes, effective_debit_date, cleared_on_link, prev_payment_status,
      ledger_entry_id, linked_by
    ) VALUES (
      c, i.id, l.id, s.account_id, v_match_id,
      i.amount_centimes, l.booked_on, v_cleared_on_lnk, v_prev_status,
      v_ledger_entry, app.current_user_id()
    ) RETURNING id INTO v_link_id;

    RETURN v_link_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Public ops: issued.link_bank_line, issued.unlink_bank_line, issued.bank_line_candidates
-- ---------------------------------------------------------------------------------------------
CREATE FUNCTION app.issued_link_bank_line_once(p_event uuid, p_paper uuid, p_line uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c       uuid := app.current_company_id();
    h       text := md5(jsonb_build_array(p_paper, p_line)::text);
    v_res   uuid;
    l       public.bank_statement_lines;
    s       public.bank_statements;
    v_link  uuid;
  BEGIN
    PERFORM app._cheque_require('cheques.issue');
    PERFORM app.require_permission('bank.reconcile');
    PERFORM app.require_permission('cash.manage');
    IF p_paper IS NULL OR p_line IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_res := app._event_begin(p_event, 'issued_link_bank_line', h);
    IF v_res IS NOT NULL THEN
      RETURN v_res;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended(c::text, 270));
    SELECT * INTO l FROM public.bank_statement_lines x WHERE x.company_id = c AND x.id = p_line;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM public.bank_statements x WHERE x.company_id = c AND x.id = l.statement_id FOR UPDATE;
    IF s.status <> 'balanced' OR l.accountant_review THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_link := app._issued_bank_link_apply(l, p_paper, false);
    IF NOT EXISTS (
      SELECT 1 FROM public.bank_statement_lines x
       WHERE x.company_id = c AND x.statement_id = s.id AND app._bank_line_remaining(c, x.id) <> 0
    ) THEN
      UPDATE public.bank_statements SET status = 'reconciled' WHERE company_id = c AND id = s.id;
    END IF;
    RETURN app._event_end(p_event, 'issued_link_bank_line', h, v_link);
  END
  $$;

CREATE FUNCTION app.issued_unlink_bank_line_once(p_event uuid, p_paper uuid, p_reason text) RETURNS uuid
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

    -- Mark the link unlinked BEFORE updating public.payments so tg_payment_status_history_ledger_post
    -- can locate the authoritative app_owner-only link row and record reversal_entry_id without GUCs.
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
        -- Update status back to prior holding state (recorded/deposited) on the same effective_debit_date
        -- so payment_status_history.on_day stays monotonic and ledger_checks() has zero drift at every as_of.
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
        UPDATE public.issued_instruments
           SET outcome = NULL, outcome_on = NULL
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

CREATE FUNCTION app.issued_bank_line_candidates(p_paper uuid) RETURNS TABLE (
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
    IF NOT FOUND THEN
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

-- ---------------------------------------------------------------------------------------------
-- 5. Bank matching integration (restated from 1165 and 0270)
-- ---------------------------------------------------------------------------------------------
-- Restated from 1165_ledger_per_bank_account.sql:1798 (uses _bank_line_remaining, adds no-payment
-- handed-over issued_instrument proposals, and matches outgoing cheque/LCN by exact leaf reference
-- even when cashed outside the short default window).
CREATE OR REPLACE FUNCTION app.bank_proposals(p_line uuid) RETURNS TABLE
  (target_kind text,target_id uuid,amount_centimes bigint,reference_hit boolean,partner_hit boolean,days_apart integer)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app, public, pg_temp AS $$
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
    ON (bs.company_id,bs.id)=(bl.company_id,bl.statement_id)
    WHERE bl.company_id=c AND bl.id=p_line AND bs.status='balanced';
  IF NOT FOUND OR l.personal THEN RETURN; END IF;
  SELECT bs.account_id INTO v_bank FROM public.bank_statements bs WHERE bs.company_id=c AND bs.id=l.statement_id;
  remaining := app._bank_line_remaining(c, p_line);
  IF remaining IS NULL OR remaining<=0 THEN RETURN; END IF;
  SELECT bank_match_window_days INTO window_days FROM public.companies WHERE id=c;
  tokens := regexp_split_to_array(lower(l.label),'[^[:alnum:]]+');
  RETURN QUERY
  WITH candidates(kind,id,amount,day,ref,name,allow_ref_outside_window) AS (
    SELECT 'payment',p.id,p.amount_centimes-coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
      WHERE m.company_id=c AND m.payment_id=p.id AND m.action<>'bounce' AND m.undone_at IS NULL),0),
      coalesce(p.due_date,p.paid_on),p.instrument_number,coalesce(buyer.name,seller.name),
      (p.direction='out' AND p.method IN ('cheque','lcn'))
      FROM public.payments p
      LEFT JOIN public.customers buyer ON (buyer.company_id,buyer.id)=(c,p.customer_id)
      LEFT JOIN public.suppliers seller ON (seller.company_id,seller.id)=(c,p.supplier_id)
      WHERE p.company_id=c AND p.method<>'cash' AND p.status NOT IN ('bounced','cancelled')
        AND (p.bank_account_id IS NULL OR p.bank_account_id=v_bank)
        AND NOT EXISTS (
          SELECT 1 FROM public.bank_deposit_lines dl
          JOIN public.bank_deposits bd ON (bd.company_id,bd.id)=(dl.company_id,dl.bank_deposit_id)
          WHERE dl.company_id=c AND dl.payment_id=p.id AND NOT dl.released
            AND bd.bank_account_id IS NOT NULL AND bd.bank_account_id<>v_bank
        )
        AND (p.direction='in')=(l.amount_centimes>0)
        AND (p.status='cleared' OR (p.status_changed_on<=l.booked_on AND NOT EXISTS (
          SELECT FROM public.bank_matches prior JOIN public.bank_statement_lines line
            ON (line.company_id,line.id)=(prior.company_id,prior.line_id)
          WHERE prior.company_id=c AND prior.payment_id=p.id AND prior.undone_at IS NULL AND line.booked_on>l.booked_on
        )))
    UNION ALL
    SELECT 'deposit',d.id,d.total_centimes,d.deposited_on,d.display_number,NULL,false
      FROM public.bank_deposits d WHERE d.company_id=c AND d.status='done' AND l.amount_centimes>0
        AND (d.bank_account_id IS NULL OR d.bank_account_id=v_bank)
        AND NOT EXISTS (SELECT FROM public.bank_deposit_lines dl
          JOIN public.payments p ON (p.company_id,p.id)=(c,dl.payment_id)
          WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND (dl.released OR p.status<>'deposited' OR EXISTS (
            SELECT FROM public.bank_matches m WHERE m.company_id=c AND m.payment_id=p.id AND m.undone_at IS NULL)))
    UNION ALL
    SELECT 'cash_movement',x.id,abs(x.amount_centimes::numeric)-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.movement_id=x.id AND m.undone_at IS NULL),0),
      x.occurred_on,NULL,NULL,false FROM public.cash_movements x WHERE x.company_id=c AND x.kind IN ('to_bank','from_bank')
      AND (x.bank_account_id IS NULL OR x.bank_account_id=v_bank)
      AND (x.kind='to_bank')=(l.amount_centimes>0)
    UNION ALL
    SELECT 'expense',e.id,e.total_centimes-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.expense_id=e.id AND m.undone_at IS NULL),0),
      e.expense_date,NULL,NULL,false FROM public.expenses e WHERE e.company_id=c AND e.status='confirmed'
      AND e.paid_from='bank' AND (e.bank_account_id IS NULL OR e.bank_account_id=v_bank)
      AND l.amount_centimes<0 AND app.has_permission('expenses.view')
    UNION ALL
    SELECT 'issued_instrument',i.id,i.amount_centimes::numeric,
      coalesce(i.due_date,i.issue_date),lf.number,i.payee_name,true
      FROM public.issued_instruments i
      LEFT JOIN public.instrument_leaves lf ON (lf.company_id,lf.id)=(i.company_id,i.leaf_id)
      WHERE i.company_id=c AND i.state='given' AND i.payment_id IS NULL
        AND (i.outcome IS NULL OR i.outcome='cashed')
        AND i.bank_account_id=v_bank
        AND l.amount_centimes<0
        AND l.booked_on>=((i.given_at AT TIME ZONE 'Africa/Casablanca')::date)
        AND l.booked_on<=app.today()
        AND app.has_permission('supplier_payments.view')
        AND NOT app._payroll_ai_channel()
        AND (i.expense_id IS NULL OR (app.has_permission('expenses.view') AND EXISTS (
          SELECT 1 FROM public.expenses e WHERE e.company_id=c AND e.id=i.expense_id AND e.status='confirmed' AND e.paid_from='bank'
            AND e.total_centimes-coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
              WHERE m.company_id=c AND m.expense_id=e.id AND m.undone_at IS NULL),0)>=i.amount_centimes
        )))
        AND NOT EXISTS (SELECT 1 FROM public.issued_instrument_bank_links bl
          WHERE bl.company_id=c AND bl.issued_instrument_id=i.id AND bl.unlinked_at IS NULL)
  ),
  scored AS (
    SELECT x.kind,x.id,x.amount::bigint AS amount,
      coalesce(strpos(' '||array_to_string(tokens,' ')||' ',' '||array_to_string(regexp_split_to_array(lower(x.ref),'[^[:alnum:]]+'),' ')||' ')>0,false) AS ref_hit,
      coalesce(tokens && regexp_split_to_array(lower(x.name),'[^[:alnum:]]+'),false) AS partner_hit,
      abs(l.booked_on-x.day) AS d_apart,
      x.allow_ref_outside_window
      FROM candidates x WHERE x.amount=remaining
  )
  SELECT s.kind,s.id,s.amount,s.ref_hit,s.partner_hit,s.d_apart
    FROM scored s
   WHERE s.d_apart<=window_days OR (s.allow_ref_outside_window AND s.ref_hit)
   ORDER BY 4 DESC,5 DESC,6,1,2;
END $$;

-- Restated from 0270_bank_line_ops.sql:188 (formats reference & action for issued_instrument).
CREATE OR REPLACE FUNCTION app.bank_line_choices(p_line uuid) RETURNS TABLE(target_kind text,target_id uuid,amount_centimes bigint,
  reference_hit boolean,partner_hit boolean,days_apart integer,action text,reference text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id();
BEGIN
  PERFORM app.require_permission('bank.view');
  IF EXISTS (SELECT FROM public.bank_statement_lines l WHERE l.company_id=c AND l.id=p_line AND l.accountant_review) THEN RETURN; END IF;
  RETURN QUERY SELECT x.*,CASE WHEN x.target_kind='deposit'
    OR (x.target_kind='payment' AND p.method IN ('cheque','lcn') AND p.status IN ('recorded','deposited'))
    OR (x.target_kind='issued_instrument' AND ii.outcome IS NULL)
    THEN 'clear' ELSE 'link' END,
    coalesce(d.display_number,p.year||'/'||p.number,e.year||'/'||e.number,m.seq::text,lf.number,ii.payee_name)
    FROM app.bank_proposals(p_line) x
    LEFT JOIN public.payments p ON p.company_id=c AND x.target_kind='payment' AND p.id=x.target_id
    LEFT JOIN public.bank_deposits d ON d.company_id=c AND x.target_kind='deposit' AND d.id=x.target_id
    LEFT JOIN public.expenses e ON e.company_id=c AND x.target_kind='expense' AND e.id=x.target_id
    LEFT JOIN public.cash_movements m ON m.company_id=c AND x.target_kind='cash_movement' AND m.id=x.target_id
    LEFT JOIN public.issued_instruments ii ON ii.company_id=c AND x.target_kind='issued_instrument' AND ii.id=x.target_id
    LEFT JOIN public.instrument_leaves lf ON lf.company_id=c AND lf.id=ii.leaf_id
    ORDER BY x.reference_hit DESC,x.partner_hit DESC,x.days_apart,x.target_kind,x.target_id;
  -- A returned instrument on the opposite side must have an exact amount,
  -- an explicit rejection and its instrument reference on a non-private line.
  RETURN QUERY SELECT 'payment'::text,p.id,p.amount_centimes,true,false,abs(p.status_changed_on-l.booked_on),
    'bounce'::text,p.year||'/'||p.number
    FROM public.bank_statement_lines l JOIN public.bank_statements s ON (s.company_id,s.id)=(c,l.statement_id)
    JOIN public.payments p ON p.company_id=c AND p.method IN ('cheque','lcn') AND p.status IN ('recorded','deposited','cleared')
    JOIN public.companies co ON co.id=c
    WHERE l.company_id=c AND l.id=p_line AND NOT l.personal AND s.status='balanced'
      AND (p.direction='out')=(l.amount_centimes>0) AND abs(l.amount_centimes::numeric)=p.amount_centimes
      AND l.label ~* '\m(rejet|impayé|impaye|retour)\M'
      AND lower(p.instrument_number)=ANY(regexp_split_to_array(lower(l.label),'[^[:alnum:]]+'))
      AND l.booked_on BETWEEN p.status_changed_on AND p.status_changed_on+co.bank_match_window_days
      AND NOT EXISTS(SELECT FROM public.bank_matches bm WHERE bm.company_id=c AND bm.line_id=l.id AND bm.undone_at IS NULL)
      AND NOT EXISTS(SELECT FROM public.issued_instrument_bank_links bl WHERE bl.company_id=c AND bl.line_id=l.id AND bl.unlinked_at IS NULL)
    ORDER BY p.id;
END $$;

-- Restated from 1165_ledger_per_bank_account.sql:1872 (handles kind='issued_instrument' and records
-- issued_instrument_bank_links when reconciling a payment belonging to a handed-over issued instrument).
CREATE OR REPLACE FUNCTION app._bank_apply_item(
  l public.bank_statement_lines, p_kind text, p_id uuid, p_amount bigint, p_action text, p_deposit uuid, p_manual boolean
) RETURNS void LANGUAGE plpgsql VOLATILE SET search_path=app,public,pg_temp AS $$
DECLARE
  p public.payments;
  face bigint;
  available numeric;
  incoming boolean;
  c uuid := app.current_company_id();
  v_stmt_bank uuid;
  v_doc_bank uuid;
  v_match_id uuid;
  v_paper public.issued_instruments;
  v_prev_status app.payment_status := NULL;
  v_hist_seq bigint;
  v_ledger_entry uuid := NULL;
BEGIN
  IF p_id IS NULL OR p_amount IS NULL OR p_amount<=0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_kind='issued_instrument' THEN
    IF p_action NOT IN ('clear','link') THEN RAISE EXCEPTION 'invalid_input'; END IF;
    PERFORM app._cheque_require('cheques.issue');
    SELECT * INTO v_paper FROM public.issued_instruments x WHERE x.company_id=c AND x.id=p_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF p_amount<>v_paper.amount_centimes THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    PERFORM app._issued_bank_link_apply(l, p_id, p_manual);
    RETURN;
  END IF;

  SELECT s.account_id INTO v_stmt_bank FROM public.bank_statements s WHERE s.company_id=c AND s.id=l.statement_id;
  CASE p_kind
  WHEN 'payment' THEN
    p := app._payment_for(p_id);
    IF p.bank_account_id IS NOT NULL AND p.bank_account_id IS DISTINCT FROM v_stmt_bank THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.bank_deposit_lines dl
      JOIN public.bank_deposits bd ON (bd.company_id,bd.id)=(dl.company_id,dl.bank_deposit_id)
      WHERE dl.company_id=c AND dl.payment_id=p.id AND NOT dl.released
        AND bd.bank_account_id IS NOT NULL AND bd.bank_account_id IS DISTINCT FROM v_stmt_bank
    ) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    face := p.amount_centimes;
    incoming := p.direction='in';
    IF p.method='cash' OR p.status IN ('cancelled','bounced') THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    CASE p_action
    WHEN 'link' THEN
      IF p.status<>'cleared' AND (p.method NOT IN ('cheque','lcn') OR p.status NOT IN ('recorded','deposited'))
      THEN RAISE EXCEPTION 'invalid_transition'; END IF;
    WHEN 'clear','bounce' THEN
      IF p.method NOT IN ('cheque','lcn') OR (p_action='bounce' AND p_amount<>face) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      IF p_action='bounce' THEN incoming := NOT incoming; END IF;
    ELSE RAISE EXCEPTION 'invalid_input';
    END CASE;
  WHEN 'cash_movement' THEN
    SELECT abs(x.amount_centimes),x.kind='to_bank',x.bank_account_id INTO face,incoming,v_doc_bank FROM public.cash_movements x
      WHERE x.company_id=c AND x.id=p_id AND x.kind IN ('to_bank','from_bank');
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF v_doc_bank IS NOT NULL AND v_doc_bank IS DISTINCT FROM v_stmt_bank THEN RAISE EXCEPTION 'invalid_input'; END IF;
  WHEN 'expense' THEN
    PERFORM app.require_permission('expenses.view');
    SELECT e.total_centimes,false,e.bank_account_id INTO face,incoming,v_doc_bank FROM public.expenses e
      WHERE e.company_id=c AND e.id=p_id AND e.status='confirmed' AND e.paid_from='bank';
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    IF v_doc_bank IS NOT NULL AND v_doc_bank IS DISTINCT FROM v_stmt_bank THEN RAISE EXCEPTION 'invalid_input'; END IF;
  ELSE RAISE EXCEPTION 'invalid_input';
  END CASE;
  IF p_kind<>'payment' AND p_action IS DISTINCT FROM 'link' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF incoming<>(l.amount_centimes>0) THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  SELECT face-coalesce(sum(m.amount_centimes),0) INTO available FROM public.bank_matches m WHERE m.company_id=c
    AND m.undone_at IS NULL AND (m.action='bounce')=(p_action='bounce')
    AND ((p_kind='payment' AND m.payment_id=p_id) OR (p_kind='expense' AND m.expense_id=p_id)
      OR (p_kind='cash_movement' AND m.movement_id=p_id));
  IF p_amount>available THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_action='clear' AND p_amount<>available THEN RAISE EXCEPTION 'invalid_amount'; END IF;
  IF p_action='clear' AND EXISTS (
    SELECT FROM public.bank_matches prior JOIN public.bank_statement_lines line
      ON (line.company_id,line.id)=(prior.company_id,prior.line_id)
    WHERE prior.company_id=c AND prior.payment_id=p_id AND prior.undone_at IS NULL
      AND line.booked_on>l.booked_on
  ) THEN RAISE EXCEPTION 'invalid_date'; END IF;
  IF p_kind='payment' AND p_action='link' AND p.status<>'cleared' AND p_amount=available
    THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF p_action='clear' THEN
    v_prev_status := p.status;
  END IF;
  IF p_action IN ('clear','bounce') THEN
    PERFORM set_config('app.clearing_bank_account_id', v_stmt_bank::text, true);
    PERFORM app.set_payment_status(p_id,CASE WHEN p_action='clear' THEN 'cleared'::app.payment_status ELSE 'bounced'::app.payment_status END,l.booked_on);
    PERFORM set_config('app.clearing_bank_account_id', '', true);
  END IF;
  INSERT INTO public.bank_matches(company_id,line_id,payment_id,expense_id,movement_id,deposit_id,
    amount_centimes,action,confirmed_by,manual_override,signals)
    VALUES(c,l.id,CASE WHEN p_kind='payment' THEN p_id END,CASE WHEN p_kind='expense' THEN p_id END,
      CASE WHEN p_kind='cash_movement' THEN p_id END,p_deposit,p_amount,p_action,app.current_user_id(),p_manual,
      ARRAY[CASE WHEN p_amount=available THEN 'full_remaining_amount' ELSE 'partial_amount' END])
    RETURNING id INTO v_match_id;

  -- Keep issued_instrument_bank_links in sync when a supplier-linked issued cheque/LCN is cleared or linked via Rapprochement bancaire.
  IF p_kind='payment' AND p_action IN ('clear','link') AND p_amount=face THEN
    SELECT * INTO v_paper FROM public.issued_instruments i
     WHERE i.company_id=c AND i.payment_id=p_id AND i.state='given';
    IF FOUND AND v_paper.bank_account_id=v_stmt_bank
       AND NOT EXISTS (SELECT 1 FROM public.issued_instrument_bank_links x WHERE x.company_id=c AND x.issued_instrument_id=v_paper.id AND x.unlinked_at IS NULL)
       AND NOT EXISTS (SELECT 1 FROM public.issued_instrument_bank_links x WHERE x.company_id=c AND x.line_id=l.id AND x.unlinked_at IS NULL) THEN
      IF p_action='clear' THEN
        SELECT hh.seq INTO v_hist_seq FROM public.payment_status_history hh
         WHERE hh.company_id=c AND hh.payment_id=p_id AND hh.status='cleared'
         ORDER BY hh.seq DESC LIMIT 1;
        IF v_hist_seq IS NOT NULL THEN
          SELECT e.id INTO v_ledger_entry FROM public.ledger_entries e
           WHERE e.company_id=c AND e.source_type='payment' AND e.source_id=p_id
             AND e.source_event='status:'||v_hist_seq::text;
        END IF;
      END IF;
      INSERT INTO public.issued_instrument_bank_links(
        company_id, issued_instrument_id, line_id, bank_account_id, bank_match_id,
        amount_centimes, effective_debit_date, cleared_on_link, prev_payment_status,
        ledger_entry_id, linked_by
      ) VALUES (
        c, v_paper.id, l.id, v_stmt_bank, v_match_id,
        p_amount, l.booked_on, (p_action='clear'), v_prev_status,
        v_ledger_entry, app.current_user_id()
      );
    END IF;
  END IF;
END $$;

-- Restated from 1165_ledger_per_bank_account.sql:1954 (uses _bank_line_remaining so free-beneficiary
-- issued_instrument links count toward remaining and auto-reconcile).
CREATE OR REPLACE FUNCTION app.bank_confirm_once(p_event uuid,p_line uuid,p_items jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := encode(sha256(convert_to(jsonb_build_array(p_line,p_items)::text,'UTF8')),'hex');
  result uuid;
  l public.bank_statement_lines;
  s public.bank_statements;
  remaining numeric;
  item jsonb;
  amount bigint;
  target uuid;
  d public.bank_deposits;
  member record;
  n integer := 0;
  slip_total numeric;
  offered text[];
  manual boolean;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  result := app._event_begin(p_event,'bank_confirm',h);
  IF result IS NOT NULL THEN RETURN result; END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'invalid_input'; END IF;
  IF jsonb_array_length(p_items) NOT BETWEEN 1 AND 50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
  -- Serializes competing lines using the same target, including a payment
  -- reached through a slip. External payment operations use _payment_for.
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO l FROM public.bank_statement_lines x WHERE x.company_id=c AND x.id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO s FROM public.bank_statements x WHERE x.company_id=c AND x.id=l.statement_id FOR UPDATE;
  IF s.status<>'balanced' OR l.accountant_review THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  remaining := app._bank_line_remaining(c, l.id);
  -- Snapshot once, before a split or slip changes the remaining balances.
  SELECT ARRAY(SELECT x.target_kind || ':' || x.target_id FROM app.bank_line_choices(p_line) x) INTO offered;
  FOR item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(item) IS DISTINCT FROM 'object' OR coalesce(item->>'amount','') !~ '^[1-9][0-9]{0,18}$'
       OR (item->>'id') IS NULL OR (item->>'action') IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
    target := (item->>'id')::uuid; amount := (item->>'amount')::bigint;
    IF amount>remaining THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    remaining := remaining-amount;
    manual := NOT ((item->>'kind') || ':' || target = ANY(offered));
    IF item->>'kind'='deposit' THEN
      SELECT * INTO d FROM public.bank_deposits x WHERE x.company_id=c AND x.id=target AND x.status='done';
      IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
      IF d.bank_account_id IS NOT NULL AND d.bank_account_id IS DISTINCT FROM s.account_id THEN RAISE EXCEPTION 'invalid_input'; END IF;
      IF item->>'action'<>'clear' OR amount<>d.total_centimes THEN RAISE EXCEPTION 'invalid_amount'; END IF;
      slip_total:=0;
      FOR member IN SELECT dl.payment_id,dl.amount_centimes FROM public.bank_deposit_lines dl
        WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND NOT dl.released ORDER BY dl.payment_id LOOP
        n:=n+1;
        IF n>50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
        slip_total:=slip_total+member.amount_centimes;
        PERFORM app._bank_apply_item(l,'payment',member.payment_id,member.amount_centimes,'clear',d.id,manual);
      END LOOP;
      IF slip_total<>amount THEN RAISE EXCEPTION 'invalid_amount'; END IF;
    ELSE
      n:=n+1;
      IF n>50 THEN RAISE EXCEPTION 'invalid_input'; END IF;
      PERFORM app._bank_apply_item(l,item->>'kind',target,amount,item->>'action',NULL,manual);
    END IF;
  END LOOP;
  IF remaining=0 AND NOT EXISTS (SELECT FROM public.bank_statement_lines x WHERE x.company_id=c AND x.statement_id=s.id
    AND app._bank_line_remaining(c, x.id)<>0) THEN
    UPDATE public.bank_statements SET status='reconciled' WHERE company_id=c AND id=s.id;
  END IF;
  RETURN app._event_end(p_event,'bank_confirm',h,l.id);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
END $$;

-- Restated from 0270_bank_line_ops.sql:139 (keeps clear/bounce refusal; keeps issued_instrument_bank_links
-- in sync when undoing a link match).
CREATE OR REPLACE FUNCTION app.bank_undo_once(p_event uuid,p_match uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE
  c uuid := app.current_company_id();
  h text := md5(p_match::text);
  v uuid;
  m public.bank_matches;
  bl public.issued_instrument_bank_links;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_undo',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO m FROM public.bank_matches WHERE company_id=c AND id=p_match FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  -- A status-changing undo needs a money decision. Never silently leave a
  -- posted clearance or a released allocation behind a successful undo.
  IF m.undone_at IS NOT NULL OR m.action<>'link' THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  IF m.payment_id IS NOT NULL AND EXISTS (
    SELECT FROM public.bank_matches cleared WHERE cleared.company_id=c AND cleared.payment_id=m.payment_id
      AND cleared.action='clear' AND cleared.undone_at IS NULL
  ) THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  UPDATE public.bank_matches SET undone_at=now(),undone_by=app.current_user_id() WHERE company_id=c AND id=p_match;
  SELECT * INTO bl FROM public.issued_instrument_bank_links x
   WHERE x.company_id=c AND x.bank_match_id=p_match AND x.unlinked_at IS NULL FOR UPDATE;
  IF FOUND THEN
    IF bl.cleared_on_link THEN
      UPDATE public.issued_instruments SET outcome=NULL, outcome_on=NULL
       WHERE company_id=c AND id=bl.issued_instrument_id AND payment_id IS NULL AND outcome='cashed';
    END IF;
    UPDATE public.issued_instrument_bank_links
       SET unlinked_at=now(), unlinked_by=app.current_user_id(), unlink_reason='Annulation rapprochement bancaire'
     WHERE company_id=c AND id=bl.id;
  END IF;
  UPDATE public.bank_statements s SET status='balanced' FROM public.bank_statement_lines l
    WHERE l.company_id=c AND l.id=m.line_id AND s.company_id=c AND s.id=l.statement_id AND s.status='reconciled';
  RETURN app._event_end(p_event,'bank_undo',h,p_match);
END $$;

-- Restated from 0270_bank_line_ops.sql:220 (also exposes active free-beneficiary issued_instrument links).
CREATE OR REPLACE FUNCTION app.bank_line_matches(p_line uuid) RETURNS TABLE(id uuid,target_kind text,target_id uuid,amount_centimes bigint,action text,manual_override boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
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
               coalesce(m.payment_id,m.expense_id,m.movement_id) AS target_id,
               m.amount_centimes,
               m.action,
               m.manual_override,
               m.confirmed_at AS ts
          FROM public.bank_matches m
         WHERE m.company_id=c AND m.line_id=p_line AND m.undone_at IS NULL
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
         WHERE bl.company_id=c AND bl.line_id=p_line AND bl.bank_match_id IS NULL AND bl.unlinked_at IS NULL
           AND app.has_permission('supplier_payments.view') AND NOT app._payroll_ai_channel()
      ) x
     ORDER BY x.ts, x.id;
END $$;

-- Restated from 0270_bank_line_ops.sql:242 (also blocks voiding a statement that has active issued_instrument_bank_links).
CREATE OR REPLACE FUNCTION app.bank_void_once(p_event uuid,p_statement uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); h text:=md5(p_statement::text); v uuid; s public.bank_statements;
BEGIN
  PERFORM app.require_permission('bank.reconcile');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_void',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  SELECT * INTO s FROM public.bank_statements WHERE company_id=c AND id=p_statement FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text||s.account_id::text,268));
  IF s.status='void'
     OR EXISTS(SELECT FROM public.bank_statement_lines l JOIN public.bank_matches m ON (m.company_id,m.line_id)=(c,l.id)
       WHERE l.company_id=c AND l.statement_id=s.id AND m.undone_at IS NULL)
     OR EXISTS(SELECT FROM public.bank_statement_lines l JOIN public.issued_instrument_bank_links bl ON (bl.company_id,bl.line_id)=(c,l.id)
       WHERE l.company_id=c AND l.statement_id=s.id AND bl.unlinked_at IS NULL)
     OR (s.status IN ('balanced','reconciled') AND EXISTS(SELECT FROM public.bank_statements other WHERE other.company_id=c AND other.account_id=s.account_id
       AND other.id<>s.id AND other.period_start>s.period_end AND other.status IN ('balanced','reconciled'))) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  UPDATE public.bank_statements SET status='void' WHERE company_id=c AND id=s.id;
  RETURN app._event_end(p_event,'bank_void',h,s.id);
END $$;

-- Restated from 0270_bank_line_ops.sql:274 (also blocks flagging a line that has an active issued_instrument_bank_links row).
CREATE OR REPLACE FUNCTION app.bank_accountant_once(p_event uuid,p_line uuid,p_flag boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=app,public,pg_temp AS $$
DECLARE c uuid:=app.current_company_id(); h text:=md5(jsonb_build_array(p_line,p_flag)::text); v uuid;
BEGIN
  PERFORM app.require_permission('bank.view');
  PERFORM app.require_permission('cash.manage');
  v:=app._event_begin(p_event,'bank_accountant',h);
  IF v IS NOT NULL THEN RETURN v; END IF;
  IF p_flag IS NULL THEN RAISE EXCEPTION 'invalid_input'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(c::text,270));
  IF EXISTS (SELECT FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=p_line AND m.undone_at IS NULL)
     OR EXISTS (SELECT FROM public.issued_instrument_bank_links bl WHERE bl.company_id=c AND bl.line_id=p_line AND bl.unlinked_at IS NULL) THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF p_flag OR NOT EXISTS (SELECT FROM public.bank_statement_lines l WHERE l.company_id=c AND l.id=p_line
    AND l.keyword_flag) THEN PERFORM app.require_permission('bank.reconcile'); END IF;
  UPDATE public.bank_statement_lines SET accountant_review=p_flag,keyword_flag=false WHERE company_id=c AND id=p_line;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  RETURN app._event_end(p_event,'bank_accountant',h,p_line);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Issued instrument read projections (restated from 0993)
-- ---------------------------------------------------------------------------------------------
-- Restated from 0993_live_instrument_print.sql:318 (adds bankLineId and bankDebitDate from active bank link).
CREATE OR REPLACE FUNCTION app._issued_summary(i public.issued_instruments, p_leaf_number text) RETURNS jsonb
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('id',i.id,'kind',i.kind,'bookId',i.book_id,'leafId',i.leaf_id,'leafNumber',p_leaf_number,
    'bankAccountId',i.bank_account_id,'supplierId',i.supplier_id,'expenseId',i.expense_id,'payeeName',i.payee_name,
    'amountCentimes',i.amount_centimes,'wordsLang',i.words_lang,'place',i.place,'issueDate',i.issue_date,'dueDate',i.due_date,
    'state',i.state,'handwritten',i.handwritten,'outcome',coalesce(i.outcome,
      CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END),
    'outcomeOn',CASE
      WHEN coalesce(i.outcome,
        CASE p.status WHEN 'cleared' THEN 'cashed' WHEN 'bounced' THEN 'rejected' WHEN 'cancelled' THEN 'cancelled' END) = 'cashed'
      THEN coalesce(bl.effective_debit_date,i.outcome_on,CASE WHEN p.status IN ('cleared','bounced','cancelled') THEN p.status_changed_on END)
      ELSE coalesce(i.outcome_on,CASE WHEN p.status IN ('cleared','bounced','cancelled') THEN p.status_changed_on END)
    END,
    'bankLineId',bl.line_id,'bankDebitDate',bl.effective_debit_date)
    FROM (SELECT 1) anchor
    LEFT JOIN public.payments p ON (p.company_id,p.id)=(i.company_id,i.payment_id)
    LEFT JOIN public.issued_instrument_bank_links bl
      ON (bl.company_id,bl.issued_instrument_id)=(i.company_id,i.id) AND bl.unlinked_at IS NULL
$$;

-- Restated from 0993_live_instrument_print.sql:329 (adds bankLink detail object when actively linked).
CREATE OR REPLACE FUNCTION app.issued_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, app, public, pg_temp AS $$
DECLARE i public.issued_instruments; leaf_number text; allocations jsonb; bank_link jsonb;
BEGIN
  PERFORM app._cheque_require('supplier_payments.view');
  SELECT d.* INTO i FROM public.issued_instruments d WHERE d.company_id=app.current_company_id() AND d.id=p_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT l.number INTO leaf_number FROM public.instrument_leaves l WHERE (l.company_id,l.id)=(i.company_id,i.leaf_id);
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'documentId',a.document_id,'amountCentimes',a.amount_centimes,'grossCentimes',a.gross_centimes,
      'fiscal',jsonb_strip_nulls(jsonb_build_object('grossCentimes',a.fiscal->'gross_centimes',
        'certificateRef',a.fiscal->'certificate_ref','cashException',a.fiscal->'cash_exception',
        'exceptionReference',a.fiscal->'exception_reference','betweenTraders',a.fiscal->'between_traders')))
      ORDER BY a.document_id),'[]') INTO allocations
    FROM public.issued_instrument_allocations a WHERE a.company_id=i.company_id AND a.issued_instrument_id=i.id AND NOT a.released;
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
    JOIN public.bank_statement_lines sl ON (sl.company_id,sl.id)=(bl.company_id,bl.line_id)
   WHERE bl.company_id=i.company_id AND bl.issued_instrument_id=i.id AND bl.unlinked_at IS NULL;
  RETURN app._issued_summary(i,leaf_number) || jsonb_build_object('cause',i.cause,'drawerName',i.drawer_name,
    'drawerAddress',i.drawer_address,'wordsText',i.words_text,'paymentId',i.payment_id,'allocations',allocations,
    'preparedBy',i.prepared_by,'preparedAt',i.prepared_at,'cancelledBy',i.cancelled_by,
    'cancelledAt',i.cancelled_at,'cancelReason',i.cancel_reason,'givenTo',i.given_to,
    'rejectReason',i.reject_reason,'noticeReceivedOn',i.notice_received_on,'bankLink',bank_link);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants (restated for every function above)
-- ---------------------------------------------------------------------------------------------
DO $$
DECLARE sig regprocedure;
BEGIN
  FOREACH sig IN ARRAY ARRAY[
    'app.tg_payment_status_history_ledger_post()'::regprocedure,
    'app._bank_line_remaining(uuid,uuid)'::regprocedure,
    'app._issued_bank_link_apply(public.bank_statement_lines,uuid,boolean)'::regprocedure,
    'app.bank_proposals(uuid)'::regprocedure,
    'app._bank_apply_item(public.bank_statement_lines,text,uuid,bigint,text,uuid,boolean)'::regprocedure,
    'app._issued_summary(public.issued_instruments,text)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', sig);
  END LOOP;

  FOREACH sig IN ARRAY ARRAY[
    'app.issued_link_bank_line_once(uuid,uuid,uuid)'::regprocedure,
    'app.issued_unlink_bank_line_once(uuid,uuid,text)'::regprocedure,
    'app.issued_bank_line_candidates(uuid)'::regprocedure,
    'app.bank_confirm_once(uuid,uuid,jsonb)'::regprocedure,
    'app.bank_undo_once(uuid,uuid)'::regprocedure,
    'app.bank_line_choices(uuid)'::regprocedure,
    'app.bank_line_matches(uuid)'::regprocedure,
    'app.bank_void_once(uuid,uuid)'::regprocedure,
    'app.bank_accountant_once(uuid,uuid,boolean)'::regprocedure,
    'app.issued_get(uuid)'::regprocedure
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', sig);
  END LOOP;
END $$;
