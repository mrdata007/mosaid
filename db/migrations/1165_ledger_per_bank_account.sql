-- W4-5: One 5141x ledger sub-account and one BQn bank journal per bank account (loi 9-88, CGNC, B5).
--
-- Policy:
--   - Companies with 0 or 1 bank account stay completely unchanged on '5141' and journal 'BQ'.
--   - Once a company has more than 1 bank account, every bank account receives its own '5141x'
--     sub-account under '5141' (skipping '51419' reserved for 'Chèques émis non débités'), its own
--     'BQn' journal in ledger_journals, and a scoped 'bank' rule (scope_type = 'bank_account').
--   - Existing '5141' / 'BQ' history stays untouched. New postings resolve the document's bank
--     account (or company default when omitted); reversals/bounces/cancellations stay on the exact
--     sub-account and journal of the original posting.

-- ---------------------------------------------------------------------------------------------
-- 1. Schema extensions
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ledger_journals
  ADD COLUMN bank_account_id uuid,
  ADD COLUMN carries_legacy_5141 boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT ledger_journals_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id);

DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.ledger_journals'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%VT%'
  LOOP
    EXECUTE format('ALTER TABLE public.ledger_journals DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.ledger_journals
  ADD CONSTRAINT ledger_journals_code_check
    CHECK (code IN ('VT', 'AC', 'BQ', 'CS', 'ST', 'OD', 'AN') OR code ~ '^BQ[1-9][0-9]*$'),
  ADD CONSTRAINT ledger_journals_bank_code_check
    CHECK ((bank_account_id IS NULL) = (code !~ '^BQ[1-9][0-9]*$')),
  ADD CONSTRAINT ledger_journals_legacy_bank_check
    CHECK (NOT carries_legacy_5141 OR bank_account_id IS NOT NULL);

CREATE UNIQUE INDEX ledger_journals_bank_account_uniq
  ON public.ledger_journals (company_id, bank_account_id)
  WHERE bank_account_id IS NOT NULL;

CREATE UNIQUE INDEX ledger_journals_legacy_5141_uniq
  ON public.ledger_journals (company_id)
  WHERE carries_legacy_5141;

ALTER TABLE public.ledger_account_rules
  DROP CONSTRAINT IF EXISTS ledger_account_rules_scope_type_check,
  ADD CONSTRAINT ledger_account_rules_scope_type_check CHECK (
    (scope_type IS NULL AND scope_id IS NULL)
    OR (scope_type IN ('expense_category', 'supplier', 'cash_register', 'bank_account', 'item', 'expense')
        AND scope_id IS NOT NULL)
  ),
  ADD CONSTRAINT ledger_account_rules_bank_scope_check CHECK (
    scope_type IS DISTINCT FROM 'bank_account' OR (key = 'bank' AND vat_rate_bp IS NULL)
  );

ALTER TABLE public.payments
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT payments_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  ADD CONSTRAINT payments_bank_method_check
    CHECK (method <> 'cash' OR bank_account_id IS NULL);

ALTER TABLE public.expenses
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT expenses_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  ADD CONSTRAINT expenses_bank_paid_from_check
    CHECK (paid_from = 'bank' OR bank_account_id IS NULL);

ALTER TABLE public.cash_movements
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT cash_movements_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  ADD CONSTRAINT cash_movements_bank_kind_check
    CHECK (kind IN ('to_bank', 'from_bank') OR bank_account_id IS NULL);

ALTER TABLE public.bank_deposits
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT bank_deposits_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id);

ALTER TABLE public.bank_balance_entries
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT bank_balance_entries_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id);

CREATE INDEX bank_balance_entries_bank_idx
  ON public.bank_balance_entries (company_id, bank_account_id, as_of DESC, entered_at DESC, id DESC);

-- Widen ledger_payroll_settlement_events.journal_code (1000:17) to allow per-bank BQn journals.
DO $$
DECLARE
  c record;
BEGIN
  FOR c IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'public.ledger_payroll_settlement_events'::regclass AND contype = 'c'
       AND pg_get_constraintdef(oid) LIKE '%journal_code%'
  LOOP
    EXECUTE format('ALTER TABLE public.ledger_payroll_settlement_events DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE public.ledger_payroll_settlement_events
  ADD CONSTRAINT ledger_payroll_settlement_events_journal_code_check
    CHECK (journal_code IN ('BQ', 'CS') OR journal_code ~ '^BQ[1-9][0-9]*$');

ALTER TABLE public.occasional_payments
  ADD COLUMN bank_account_id uuid,
  ADD CONSTRAINT occasional_payments_bank_fk
    FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id);

-- ---------------------------------------------------------------------------------------------
-- 2. Provisioning and resolution helpers
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_ensure_bank_accounts(p_company uuid, p_legacy_bank_id uuid DEFAULT NULL) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_parent     public.ledger_accounts;
    v_cnt        bigint;
    b            record;
    v_n          integer;
    v_sub_n      integer;
    v_j_code     text;
    v_a_code     text;
    v_acc_id     uuid;
    v_has_j      boolean;
    v_has_r      boolean;
    v_has_legacy boolean;
  BEGIN
    IF p_company IS NULL THEN
      RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('ledger_bank_acc:' || p_company::text, 0));

    SELECT * INTO v_parent FROM public.ledger_accounts a
     WHERE a.company_id = p_company AND a.code = '5141';
    IF NOT FOUND THEN
      RETURN;
    END IF;

    SELECT count(*) INTO v_cnt FROM public.bank_accounts x WHERE x.company_id = p_company;
    IF v_cnt <= 1 THEN
      RETURN;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.ledger_journals j
       WHERE j.company_id = p_company AND j.carries_legacy_5141
    ) INTO v_has_legacy;

    FOR b IN
      SELECT x.id, x.label, x.active
        FROM public.bank_accounts x
       WHERE x.company_id = p_company
       ORDER BY x.is_default DESC, x.active DESC, x.label, x.id
    LOOP
      SELECT EXISTS (
        SELECT 1 FROM public.ledger_journals j
         WHERE j.company_id = p_company AND j.bank_account_id = b.id
      ) INTO v_has_j;

      SELECT EXISTS (
        SELECT 1 FROM public.ledger_account_rules r
         WHERE r.company_id = p_company AND r.key = 'bank'
           AND r.scope_type = 'bank_account' AND r.scope_id = b.id
      ) INTO v_has_r;

      IF NOT v_has_j THEN
        v_n := 1;
        LOOP
          v_j_code := 'BQ' || v_n::text;
          EXIT WHEN NOT EXISTS (
            SELECT 1 FROM public.ledger_journals j
             WHERE j.company_id = p_company AND j.code = v_j_code
          );
          v_n := v_n + 1;
        END LOOP;

        INSERT INTO public.ledger_journals (company_id, code, name, bank_account_id, carries_legacy_5141)
        VALUES (
          p_company, v_j_code, left('Banque — ' || b.label, 100), b.id,
          (NOT v_has_legacy AND p_legacy_bank_id IS NOT NULL AND b.id = p_legacy_bank_id)
        );
        IF NOT v_has_legacy AND p_legacy_bank_id IS NOT NULL AND b.id = p_legacy_bank_id THEN
          v_has_legacy := true;
        END IF;
      ELSIF NOT v_has_legacy AND p_legacy_bank_id IS NOT NULL AND b.id = p_legacy_bank_id THEN
        UPDATE public.ledger_journals j
           SET carries_legacy_5141 = true
         WHERE j.company_id = p_company AND j.bank_account_id = b.id;
        v_has_legacy := true;
      END IF;

      IF NOT v_has_r THEN
        SELECT coalesce(
          nullif(substring(j.code FROM '^BQ([0-9]+)$'), '')::integer,
          1
        ) INTO v_sub_n
          FROM public.ledger_journals j
         WHERE j.company_id = p_company AND j.bank_account_id = b.id;

        IF v_sub_n IS NULL OR v_sub_n < 1 THEN
          v_sub_n := 1;
        END IF;

        LOOP
          -- 51419 is reserved by CGNC template for 'Chèques émis non débités'.
          IF v_sub_n = 9 THEN
            v_sub_n := 10;
          END IF;
          v_a_code := '5141' || v_sub_n::text;
          EXIT WHEN NOT EXISTS (
            SELECT 1 FROM public.ledger_accounts a
             WHERE a.company_id = p_company AND a.code = v_a_code
          );
          v_sub_n := v_sub_n + 1;
        END LOOP;

        INSERT INTO public.ledger_accounts (
          company_id, code, name, parent_id, is_group, from_template, technical, active, partner_kind
        )
        VALUES (
          p_company, v_a_code, left('Banque — ' || b.label, 200), v_parent.id,
          false, false, false, true, v_parent.partner_kind
        )
        RETURNING id INTO v_acc_id;

        INSERT INTO public.ledger_account_rules (
          company_id, key, scope_type, scope_id, vat_rate_bp, account_id, vat_deductible
        )
        VALUES (p_company, 'bank', 'bank_account', b.id, NULL, v_acc_id, true);
      END IF;
    END LOOP;
  END
  $$;

CREATE FUNCTION app.tg_bank_account_ledger_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cnt         bigint;
    v_legacy_bank uuid;
  BEGIN
    IF TG_OP = 'INSERT' THEN
      -- When the company transitions from 1 bank to 2, mark the bank that existed alone before the switch
      -- so historical 5141 entries stay attributed to it without rewriting ledger_lines.
      SELECT count(*) INTO v_cnt FROM public.bank_accounts x WHERE x.company_id = NEW.company_id;
      IF v_cnt = 2 THEN
        SELECT x.id INTO v_legacy_bank
          FROM public.bank_accounts x
         WHERE x.company_id = NEW.company_id AND x.id <> NEW.id
         LIMIT 1;
      END IF;
    END IF;
    PERFORM app._ledger_ensure_bank_accounts(NEW.company_id, v_legacy_bank);
    IF TG_OP = 'UPDATE' AND NEW.label IS DISTINCT FROM OLD.label THEN
      UPDATE public.ledger_journals j
         SET name = CASE WHEN j.name = left('Banque — ' || OLD.label, 100)
                         THEN left('Banque — ' || NEW.label, 100) ELSE j.name END
       WHERE j.company_id = NEW.company_id AND j.bank_account_id = NEW.id;

      -- Keep 5141x active so prior cleared cheques / confirmed expenses can still reverse after bank deactivation;
      -- _resolve_bank_account blocks new documents on inactive bank accounts.
      UPDATE public.ledger_accounts a
         SET name = CASE WHEN a.name = left('Banque — ' || OLD.label, 200)
                         THEN left('Banque — ' || NEW.label, 200) ELSE a.name END
        FROM public.ledger_account_rules r
       WHERE r.company_id = NEW.company_id AND r.key = 'bank'
         AND r.scope_type = 'bank_account' AND r.scope_id = NEW.id
         AND a.company_id = r.company_id AND a.id = r.account_id
         AND NOT a.from_template AND NOT a.technical;
    END IF;
    RETURN NULL;
  END
  $$;

CREATE TRIGGER bank_account_ledger_sync
  AFTER INSERT OR UPDATE OF label, active ON public.bank_accounts
  FOR EACH ROW EXECUTE FUNCTION app.tg_bank_account_ledger_sync();

-- Backfill existing companies that already have more than one bank account.
SELECT app._ledger_ensure_bank_accounts(c.id)
  FROM public.companies c
 WHERE (SELECT count(*) FROM public.bank_accounts b WHERE b.company_id = c.id) > 1;

CREATE FUNCTION app._ledger_bank_target(
  p_company uuid,
  p_bank_account_id uuid DEFAULT NULL,
  OUT bank_account_id uuid,
  OUT account_id uuid,
  OUT journal_code text
)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_cnt  bigint;
    v_bank uuid;
  BEGIN
    SELECT count(*) INTO v_cnt FROM public.bank_accounts b WHERE b.company_id = p_company;
    IF v_cnt <= 1 THEN
      bank_account_id := p_bank_account_id;
      account_id := (app._ledger_rule(p_company, 'bank')).account_id;
      journal_code := 'BQ';
      RETURN;
    END IF;

    v_bank := p_bank_account_id;
    IF v_bank IS NULL THEN
      SELECT b.id INTO v_bank
        FROM public.bank_accounts b
       WHERE b.company_id = p_company
       ORDER BY b.active DESC, b.is_default DESC, b.label, b.id
       LIMIT 1;
    END IF;
    bank_account_id := v_bank;

    SELECT j.code INTO journal_code
      FROM public.ledger_journals j
     WHERE j.company_id = p_company AND j.bank_account_id = v_bank;
    IF journal_code IS NULL THEN
      journal_code := 'BQ';
    END IF;
    account_id := (app._ledger_rule(p_company, 'bank', 'bank_account', v_bank)).account_id;
  END
  $$;

CREATE FUNCTION app._resolve_bank_account(p_company uuid, p_bank_account_id uuid) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b    public.bank_accounts;
    v_id uuid;
  BEGIN
    IF p_bank_account_id IS NOT NULL THEN
      SELECT * INTO b FROM public.bank_accounts x
       WHERE x.company_id = p_company AND x.id = p_bank_account_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT b.active THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      RETURN b.id;
    END IF;

    SELECT x.id INTO v_id
      FROM public.bank_accounts x
     WHERE x.company_id = p_company AND x.active
     ORDER BY x.is_default DESC, x.label, x.id
     LIMIT 1;
    RETURN v_id;
  END
  $$;

CREATE FUNCTION app._payment_bank_account(p_payment public.payments) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_bank uuid := p_payment.bank_account_id;
    v_ctx  text;
  BEGIN
    IF v_bank IS NOT NULL THEN
      RETURN v_bank;
    END IF;

    SELECT d.bank_account_id INTO v_bank
      FROM public.bank_deposit_lines dl
      JOIN public.bank_deposits d ON d.company_id = dl.company_id AND d.id = dl.bank_deposit_id
     WHERE dl.company_id = p_payment.company_id AND dl.payment_id = p_payment.id
       AND NOT dl.released AND d.bank_account_id IS NOT NULL
     ORDER BY dl.created_at DESC LIMIT 1;
    IF v_bank IS NOT NULL THEN
      RETURN v_bank;
    END IF;

    SELECT s.account_id INTO v_bank
      FROM public.bank_matches m
      JOIN public.bank_statement_lines l ON l.company_id = m.company_id AND l.id = m.line_id
      JOIN public.bank_statements s ON s.company_id = l.company_id AND s.id = l.statement_id
     WHERE m.company_id = p_payment.company_id AND m.payment_id = p_payment.id
       AND m.undone_at IS NULL AND m.action = 'clear'
     ORDER BY m.confirmed_at DESC, m.id DESC LIMIT 1;
    IF v_bank IS NOT NULL THEN
      RETURN v_bank;
    END IF;

    v_ctx := nullif(current_setting('app.clearing_bank_account_id', true), '');
    IF v_ctx IS NOT NULL THEN
      RETURN v_ctx::uuid;
    END IF;

    RETURN NULL;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Rules and manual entries (restated from 0321 and 0319)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0321_expense_account_required.sql:11 (adds scope_type 'bank_account' for key 'bank').
CREATE OR REPLACE FUNCTION app.save_ledger_rule(
  p_key text, p_scope_type text, p_scope_id uuid, p_vat_rate_bp integer, p_account_id uuid, p_vat_deductible boolean DEFAULT true
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company  uuid := app.current_company_id();
    v_cur      public.ledger_account_rules;
    v_acc      public.ledger_accounts;
    v_id       uuid;
    v_balance  bigint;
    v_ok       boolean;
    v_prefixes text[];
    v_pk       text;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    IF p_key IS NULL OR NOT EXISTS (SELECT 1 FROM public.ledger_rule_defaults d WHERE d.key = p_key)
       OR (p_scope_type IS NULL) <> (p_scope_id IS NULL)
       OR p_scope_type NOT IN ('expense_category', 'supplier', 'cash_register', 'bank_account', 'item', 'expense')
       OR (p_scope_type = 'expense' AND (p_key <> 'expense_default' OR p_vat_rate_bp IS NOT NULL))
       OR (p_scope_type = 'bank_account' AND (p_key <> 'bank' OR p_vat_rate_bp IS NOT NULL))
       OR (p_vat_rate_bp IS NOT NULL AND p_vat_rate_bp NOT BETWEEN 0 AND 10000)
       OR p_vat_deductible IS NULL
       OR (p_key LIKE 'stock\_%' AND p_scope_type = 'item')
       OR (NOT p_vat_deductible AND NOT (p_key LIKE 'purchase\_%' OR p_key = 'expense_default')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_scope_type IS NOT NULL THEN
      IF p_scope_type = 'expense' THEN
        v_ok := EXISTS (SELECT 1 FROM public.expenses e WHERE e.company_id = v_company AND e.id = p_scope_id
                          AND e.category_id IS NULL AND e.status IN ('confirmed', 'cancelled'));
      ELSIF p_scope_type = 'expense_category' THEN
        v_ok := EXISTS (SELECT 1 FROM public.expense_categories s WHERE s.company_id = v_company AND s.id = p_scope_id);
      ELSIF p_scope_type = 'supplier' THEN
        v_ok := EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_scope_id);
      ELSIF p_scope_type = 'cash_register' THEN
        v_ok := EXISTS (SELECT 1 FROM public.cash_registers s WHERE s.company_id = v_company AND s.id = p_scope_id);
      ELSIF p_scope_type = 'bank_account' THEN
        v_ok := EXISTS (SELECT 1 FROM public.bank_accounts s WHERE s.company_id = v_company AND s.id = p_scope_id);
      ELSE
        v_ok := EXISTS (SELECT 1 FROM public.items s WHERE s.company_id = v_company AND s.id = p_scope_id);
      END IF;
      IF NOT v_ok THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;

    -- Security read M2 + H2: the company's switch row FOR UPDATE first (postings in flight finish, new ones wait), so the
    -- balance check below cannot race a posting; no other business lock follows. STEP-UP WRITE: the API op
    -- (ledger.rule_save, Task 14) must be stepUp: true; this function only checks ledger.setup. Every change is audited
    -- with old and new row (audit_row).
    PERFORM 1 FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    IF p_scope_type = 'expense' AND EXISTS (
      SELECT 1 FROM public.ledger_source_events e
       WHERE e.company_id = v_company AND e.source_type = 'expense' AND e.source_id = p_scope_id AND e.source_event = 'confirm'
    ) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    SELECT x.* INTO v_cur FROM public.ledger_account_rules x
     WHERE x.company_id = v_company AND x.key = p_key
       AND coalesce(x.scope_type, '') = coalesce(p_scope_type, '')
       AND coalesce(x.scope_id, '00000000-0000-0000-0000-000000000000'::uuid) = coalesce(p_scope_id, '00000000-0000-0000-0000-000000000000'::uuid)
       AND coalesce(x.vat_rate_bp, -1) = coalesce(p_vat_rate_bp, -1)
     FOR UPDATE;

    IF p_account_id IS NULL THEN
      -- remove a narrowed rule; the default row of a key never goes
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_cur.scope_type IS NULL AND v_cur.vat_rate_bp IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      DELETE FROM public.ledger_account_rules x WHERE x.company_id = v_company AND x.id = v_cur.id;
      RETURN v_cur.id;
    END IF;

    SELECT a.* INTO v_acc FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.id = p_account_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_acc.is_group OR NOT v_acc.active THEN
      RAISE EXCEPTION 'account_not_postable';
    END IF;
    -- Security read M3: the account must be of the key's class (and carry the partner kind the key needs).
    SELECT d.allowed_prefixes, d.partner_kind INTO v_prefixes, v_pk FROM public.ledger_rule_defaults d WHERE d.key = p_key;
    IF (v_prefixes IS NOT NULL AND NOT EXISTS (SELECT 1 FROM unnest(v_prefixes) AS pf WHERE left(v_acc.code, length(pf)) = pf))
       OR (v_pk IS NOT NULL AND v_acc.partner_kind IS DISTINCT FROM v_pk) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF v_cur.id IS NOT NULL THEN
      -- re-pointing a control key away from an account that has a balance (cheques_issued is a control key
      -- only while its account is not also the bank account)
      IF v_cur.account_id <> p_account_id
         AND (p_key LIKE 'stock\_%' OR p_key IN ('cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'customer_notes', 'supplier_notes')
              OR (p_key = 'cheques_issued' AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules b
                                                             WHERE b.company_id = v_company AND b.key = 'bank' AND b.account_id = v_cur.account_id))) THEN
        SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_balance
          FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_cur.account_id;
        IF v_balance <> 0 THEN
          RAISE EXCEPTION 'account_in_use';
        END IF;
      END IF;
      UPDATE public.ledger_account_rules x SET account_id = p_account_id, vat_deductible = p_vat_deductible
       WHERE x.company_id = v_company AND x.id = v_cur.id;
      RETURN v_cur.id;
    END IF;

    INSERT INTO public.ledger_account_rules (company_id, key, scope_type, scope_id, vat_rate_bp, account_id, vat_deductible)
    VALUES (v_company, p_key, p_scope_type, p_scope_id, p_vat_rate_bp, p_account_id, p_vat_deductible)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Restated from 0319_ledger_cash_differences.sql:429 (allows manual entries on per-account BQn journals).
CREATE OR REPLACE FUNCTION app.post_ledger_entry_once(
  p_event uuid, p_journal text, p_date date, p_label text, p_ref text, p_lines jsonb, p_cash_count_id uuid
) RETURNS uuid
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

    IF p_journal IS NULL
       OR NOT (p_journal IN ('OD', 'BQ', 'AN') OR p_journal ~ '^BQ[1-9][0-9]*$')
       OR NOT EXISTS (SELECT 1 FROM public.ledger_journals j WHERE j.company_id = v_company AND j.code = p_journal)
       OR p_date IS NULL OR p_date > app.today()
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

-- ---------------------------------------------------------------------------------------------
-- 4. Payments write path (restated from 0328, 0033, 0565, 0626, 0329)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION IF EXISTS app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb);
DROP FUNCTION IF EXISTS app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb);
DROP FUNCTION IF EXISTS app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb);
DROP FUNCTION IF EXISTS app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb);
DROP FUNCTION IF EXISTS app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid);
DROP FUNCTION IF EXISTS app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid);
DROP FUNCTION IF EXISTS app._record_payment(text, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid);

-- Restated from 0328_locked_payment_settlement.sql:550 (persists bank_account_id on non-cash payments).
CREATE FUNCTION app._record_payment(
  p_direction text,
  p_partner_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_number text;
    v_bank text;
    v_drawer text;
    v_due date;
    v_docs uuid[] := '{}';
    v_fiscal jsonb[] := '{}';
    v_amounts bigint[] := '{}';
    e jsonb;
    v_status app.payment_status;
    v_seq integer;
    v_id uuid;
    v_bank_id uuid;
    k integer;
  BEGIN
    IF p_direction = 'in' THEN
      PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_partner_id;
    ELSE
      PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_partner_id;
    END IF;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_method IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Instrument (fixed keys).
    p_instrument := coalesce(p_instrument, '{}'::jsonb);
    PERFORM app._json_keys(p_instrument, ARRAY['number', 'bank_name', 'drawer_name', 'due_date']);
    v_number := app._j_text(p_instrument, 'number');
    v_bank := app._j_text(p_instrument, 'bank_name');
    v_drawer := app._j_text(p_instrument, 'drawer_name');
    v_due := app._j_date(p_instrument, 'due_date');
    IF p_method IN ('cheque', 'lcn') AND v_number IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_method = 'lcn' AND v_due IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_due IS NOT NULL AND v_due < p_paid_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;

    -- Cash <=> a register (active, of the company).
    IF (p_method = 'cash') <> (p_cash_register_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_cash_register_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_cash_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    IF p_method = 'cash' THEN
      IF p_bank_account_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_bank_id := NULL;
    ELSIF p_direction = 'in' AND p_method IN ('cheque', 'lcn') AND p_bank_account_id IS NULL THEN
      -- Incoming cheque/LCN not bound to a specific bank yet; deposit slip or statement clearance sets its destination bank.
      v_bank_id := NULL;
    ELSE
      v_bank_id := app._resolve_bank_account(v_company, p_bank_account_id);
    END IF;

    -- AI proposal: of the company, not already used by a payment.
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.payments x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;

    -- Allocations (fixed keys), then the documents locked in id order before the counter.
    PERFORM app._json_array(coalesce(p_allocations, '[]'::jsonb));
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_allocations, '[]'::jsonb)) AS x LOOP
      PERFORM app._json_keys(e, ARRAY['document_id', 'amount_centimes','fiscal']);
      IF app._j_uuid(e, 'document_id') IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_fiscal := array_append(v_fiscal,coalesce(e->'fiscal','{}'::jsonb));
      v_docs := v_docs || app._j_uuid(e, 'document_id');
      v_amounts := v_amounts || app._j_bigint(e, 'amount_centimes');
    END LOOP;
    IF cardinality(v_docs)>0 OR (p_method='cash' AND p_direction='out' AND p_paid_on>=DATE '2026-01-01') THEN
      PERFORM app._cgi_lock_document_months(v_company,p_partner_id,p_direction,p_paid_on,v_docs);
    END IF;
    v_status := CASE WHEN p_method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END;
    v_seq := app.next_document_number(v_company, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                                      extract(year FROM p_paid_on)::integer);
    INSERT INTO public.payments (company_id, direction, number, year, customer_id, supplier_id, method, amount_centimes, paid_on,
                                 status, status_changed_on, instrument_number, bank_name, drawer_name, due_date, photo_path,
                                 ai_proposal_id, cash_register_id, bank_account_id, created_by)
    VALUES (v_company, p_direction, v_seq, extract(year FROM p_paid_on)::integer,
            CASE WHEN p_direction = 'in' THEN p_partner_id END, CASE WHEN p_direction = 'out' THEN p_partner_id END,
            p_method, p_amount_centimes, p_paid_on, v_status, p_paid_on, v_number, v_bank, v_drawer, v_due,
            nullif(btrim(p_photo_path), ''), p_ai_proposal_id, p_cash_register_id, v_bank_id, app.current_user_id())
    RETURNING id INTO v_id;

    FOR k IN 1 .. coalesce(cardinality(v_docs), 0) LOOP
      PERFORM app._allocate(v_id, v_docs[k], v_amounts[k], v_fiscal[k]);
    END LOOP;

    IF p_method = 'cash' THEN
      PERFORM app._post_cash(p_cash_register_id, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                             CASE p_direction WHEN 'in' THEN p_amount_centimes ELSE -p_amount_centimes END,
                             p_paid_on, 'payment', v_id);
    END IF;

    IF p_ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = p_ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_id;
  END
  $$;

-- Restated from 0033_payments.sql:450.
CREATE FUNCTION app.record_customer_payment(
  p_customer_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb DEFAULT '{}',
  p_cash_register_id uuid DEFAULT NULL,
  p_allocations jsonb DEFAULT '[]',
  p_photo_path text DEFAULT NULL,
  p_ai_proposal_id uuid DEFAULT NULL,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.record');
    RETURN app._record_payment('in', p_customer_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_cash_register_id,
                               p_allocations, p_photo_path, p_ai_proposal_id, p_bank_account_id);
  END
  $$;

-- Restated from 0033_payments.sql:472.
CREATE FUNCTION app.record_supplier_payment(
  p_supplier_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb DEFAULT '{}',
  p_cash_register_id uuid DEFAULT NULL,
  p_allocations jsonb DEFAULT '[]',
  p_photo_path text DEFAULT NULL,
  p_ai_proposal_id uuid DEFAULT NULL,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    RETURN app._record_payment('out', p_supplier_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_cash_register_id,
                               p_allocations, p_photo_path, p_ai_proposal_id, p_bank_account_id);
  END
  $$;

-- Restated from 0565_small_dead_ends.sql:261.
CREATE FUNCTION app.record_customer_payment_once(
  p_event uuid,
  p_customer_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_reg uuid := p_cash_register_id;
    active_count integer;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    IF p_bank_account_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_bank_account_id)::text);
    END IF;
    v := app._event_begin(p_event, 'customer_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_method = 'cash' AND v_reg IS NULL THEN
      PERFORM app._lock_cash_registers();
      SELECT count(*), (array_agg(r.id ORDER BY r.is_default DESC, r.id))[1] INTO active_count, v_reg
        FROM public.cash_registers r WHERE r.company_id = v_company AND r.active;
      IF active_count = 0 THEN
        INSERT INTO public.cash_registers (company_id, name, active, is_default, created_by)
        VALUES (v_company, 'Caisse principale', true, true, app.current_user_id()) RETURNING id INTO v_reg;
      ELSIF active_count > 1 AND NOT EXISTS (
        SELECT 1 FROM public.cash_registers WHERE company_id = v_company AND id = v_reg AND is_default
      ) THEN
        RAISE EXCEPTION 'cash_default_required';
      END IF;
    END IF;
    v := app.record_customer_payment(p_customer_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     v_reg, coalesce(p_allocations, '[]'::jsonb), NULL, NULL, p_bank_account_id);
    RETURN app._event_end(p_event, 'customer_payment', h, v);
  END
  $$;

-- Restated from 0626_supplier_cash_default_register.sql:10.
CREATE FUNCTION app.record_supplier_payment_once(
  p_event uuid,
  p_supplier_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_cash_register_id uuid,
  p_allocations jsonb,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_reg uuid := p_cash_register_id;
    active_count integer;
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb), p_cash_register_id, coalesce(p_allocations, '[]'::jsonb))::text);
    IF p_bank_account_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_bank_account_id)::text);
    END IF;
    v := app._event_begin(p_event, 'supplier_payment', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_method = 'cash' AND v_reg IS NULL THEN
      PERFORM app._lock_cash_registers();
      SELECT count(*), (array_agg(r.id ORDER BY r.is_default DESC, r.id))[1] INTO active_count, v_reg
        FROM public.cash_registers r WHERE r.company_id = v_company AND r.active;
      IF active_count = 0 THEN
        INSERT INTO public.cash_registers (company_id, name, active, is_default, created_by)
        VALUES (v_company, 'Caisse principale', true, true, app.current_user_id()) RETURNING id INTO v_reg;
      ELSIF active_count > 1 AND NOT EXISTS (
        SELECT 1 FROM public.cash_registers WHERE company_id = v_company AND id = v_reg AND is_default
      ) THEN
        RAISE EXCEPTION 'cash_default_required';
      END IF;
    END IF;
    v := app.record_supplier_payment(p_supplier_id, p_method, p_amount_centimes, p_paid_on, coalesce(p_instrument, '{}'::jsonb),
                                     v_reg, coalesce(p_allocations, '[]'::jsonb), NULL, NULL, p_bank_account_id);
    RETURN app._event_end(p_event, 'supplier_payment', h, v);
  END
  $$;

-- Restated from 0329_settlement_journals_and_vat.sql:1242 & 1248.
CREATE FUNCTION app.record_customer_payment_noted(
  p_event uuid, p_customer uuid, p_method app.payment_method, p_amount bigint,
  p_paid_on date, p_instrument jsonb, p_register uuid, p_allocations jsonb,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT app.record_customer_payment_once(p_event, p_customer, p_method, p_amount, p_paid_on, p_instrument, p_register, p_allocations, p_bank_account_id)
  $$;

CREATE FUNCTION app.record_supplier_payment_noted(
  p_event uuid, p_supplier uuid, p_method app.payment_method, p_amount bigint,
  p_paid_on date, p_instrument jsonb, p_register uuid, p_allocations jsonb,
  p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE sql VOLATILE SET search_path = app, public, pg_temp AS $$
    SELECT app.record_supplier_payment_once(p_event, p_supplier, p_method, p_amount, p_paid_on, p_instrument, p_register, p_allocations, p_bank_account_id)
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Cash movements & bank balance entries (restated from 0032 & 0312)
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION IF EXISTS app.post_cash_movement_once(uuid, uuid, text, bigint, date, text);
DROP FUNCTION IF EXISTS app.post_cash_movement(uuid, text, bigint, date, text);
DROP FUNCTION IF EXISTS app._post_cash(uuid, text, bigint, date, text, uuid, text);
DROP FUNCTION IF EXISTS app.set_bank_balance_once(uuid, date, bigint);
DROP FUNCTION IF EXISTS app.set_bank_balance(date, bigint);

-- Restated from 0032_cash.sql:180 (persists bank_account_id on INSERT so ledger trigger sees it).
CREATE FUNCTION app._post_cash(
  p_register_id uuid, p_kind text, p_signed_centimes bigint, p_on date,
  p_source_type text, p_source_id uuid, p_note text DEFAULT NULL, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_active boolean;
    v_balance bigint;
    v_id uuid;
  BEGIN
    IF p_signed_centimes IS NULL OR p_signed_centimes = 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT r.active INTO v_active FROM public.cash_registers r
     WHERE r.company_id = v_company AND r.id = p_register_id
       FOR UPDATE;
    IF v_active IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_active THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT coalesce(sum(m.amount_centimes), 0) INTO v_balance
      FROM public.cash_movements m WHERE m.company_id = v_company AND m.register_id = p_register_id;
    IF v_balance + p_signed_centimes < 0 THEN
      RAISE EXCEPTION 'insufficient_cash';
    END IF;
    INSERT INTO public.cash_movements (company_id, register_id, kind, amount_centimes, occurred_on, source_type, source_id,
                                       note, bank_account_id, created_by)
    VALUES (v_company, p_register_id, p_kind, p_signed_centimes, p_on, p_source_type, p_source_id,
            nullif(btrim(p_note), ''), p_bank_account_id, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Restated from 0032_cash.sql:246.
CREATE FUNCTION app.post_cash_movement(
  p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date,
  p_note text DEFAULT NULL, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_bank_id uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    v_company := app.current_company_id();
    IF NOT EXISTS (SELECT 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_kind IS NULL OR p_kind NOT IN ('opening', 'to_bank', 'from_bank') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_occurred_on IS NULL OR p_occurred_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_kind NOT IN ('to_bank', 'from_bank') AND p_bank_account_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind IN ('to_bank', 'from_bank') THEN
      v_bank_id := app._resolve_bank_account(v_company, p_bank_account_id);
    END IF;
    IF p_kind = 'opening' THEN
      -- Under the register lock (taken by _post_cash) a second opening cannot slip in; the unique
      -- index is the backstop.
      PERFORM 1 FROM public.cash_registers r WHERE r.company_id = v_company AND r.id = p_register_id FOR UPDATE;
      IF EXISTS (SELECT 1 FROM public.cash_movements m
                  WHERE m.company_id = v_company AND m.register_id = p_register_id AND m.kind = 'opening') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    RETURN app._post_cash(p_register_id, p_kind,
                          CASE WHEN p_kind = 'to_bank' THEN -p_amount_centimes ELSE p_amount_centimes END,
                          p_occurred_on, 'manual', NULL, p_note, v_bank_id);
  END
  $$;

-- Restated from 0312_expense_cash_events.sql:60.
CREATE FUNCTION app.post_cash_movement_once(
  p_event uuid, p_register_id uuid, p_kind text, p_amount_centimes bigint, p_occurred_on date,
  p_note text, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_register_id, p_kind, p_amount_centimes, p_occurred_on, p_note)::text);
    IF p_bank_account_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_bank_account_id)::text);
    END IF;
    v := app._event_begin(p_event, 'cash_move', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.post_cash_movement(p_register_id, p_kind, p_amount_centimes, p_occurred_on, p_note, p_bank_account_id);
    RETURN app._event_end(p_event, 'cash_move', h, v);
  END
  $$;

-- Restated from 0032_cash.sql:316.
CREATE FUNCTION app.set_bank_balance(
  p_as_of date, p_amount_centimes bigint, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_bank_id uuid;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    IF p_as_of IS NULL OR p_as_of > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF p_amount_centimes IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_bank_account_id IS NOT NULL THEN
      v_bank_id := app._resolve_bank_account(v_company, p_bank_account_id);
    ELSIF (SELECT count(*) FROM public.bank_accounts x WHERE x.company_id = v_company AND x.active) = 1 THEN
      v_bank_id := app._resolve_bank_account(v_company, NULL);
    END IF;
    INSERT INTO public.bank_balance_entries (company_id, as_of, amount_centimes, bank_account_id, entered_by)
    VALUES (v_company, p_as_of, p_amount_centimes, v_bank_id, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Restated from 0312_expense_cash_events.sql:110.
CREATE FUNCTION app.set_bank_balance_once(
  p_event uuid, p_as_of date, p_amount_centimes bigint, p_bank_account_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('cash.manage');
    h := md5(jsonb_build_array(p_as_of, p_amount_centimes)::text);
    IF p_bank_account_id IS NOT NULL THEN
      h := md5(jsonb_build_array(h, p_bank_account_id)::text);
    END IF;
    v := app._event_begin(p_event, 'bank_balance_set', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.set_bank_balance(p_as_of, p_amount_centimes, p_bank_account_id);
    RETURN app._event_end(p_event, 'bank_balance_set', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Expenses (restated from 0034)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0034_expenses_and_vat_summary.sql:281 (adds optional bank_account_id field).
CREATE OR REPLACE FUNCTION app.confirm_expense(p_expense_id uuid, p_fields jsonb) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    e public.expenses%ROWTYPE;
    v_year integer;
    v_number integer;
  BEGIN
    PERFORM app.require_permission('expenses.confirm');
    v_company := app.current_company_id();
    SELECT * INTO e FROM public.expenses x WHERE x.company_id = v_company AND x.id = p_expense_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    p_fields := coalesce(p_fields, '{}'::jsonb);
    PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'vat_rate_bp', 'expense_date', 'category_id',
                                           'supplier_id', 'paid_from', 'cash_register_id', 'bank_account_id', 'project_id']);
    IF p_fields ? 'total_centimes' THEN e.total_centimes := app._j_bigint(p_fields, 'total_centimes'); END IF;
    IF p_fields ? 'vat_centimes' THEN e.vat_centimes := app._j_bigint(p_fields, 'vat_centimes'); END IF;
    IF p_fields ? 'vat_rate_bp' THEN e.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp'); END IF;
    IF p_fields ? 'expense_date' THEN e.expense_date := app._j_date(p_fields, 'expense_date'); END IF;
    IF p_fields ? 'category_id' THEN e.category_id := app._j_uuid(p_fields, 'category_id'); END IF;
    IF p_fields ? 'supplier_id' THEN e.supplier_id := app._j_uuid(p_fields, 'supplier_id'); END IF;
    IF p_fields ? 'paid_from' THEN e.paid_from := app._j_text(p_fields, 'paid_from'); END IF;
    IF p_fields ? 'cash_register_id' THEN e.cash_register_id := app._j_uuid(p_fields, 'cash_register_id'); END IF;
    IF p_fields ? 'bank_account_id' THEN e.bank_account_id := app._j_uuid(p_fields, 'bank_account_id'); END IF;
    IF p_fields ? 'project_id' THEN e.project_id := app._j_uuid(p_fields, 'project_id'); END IF;

    IF e.total_centimes IS NULL OR e.total_centimes <= 0 OR e.vat_centimes IS NULL OR e.vat_centimes < 0
       OR e.vat_centimes > e.total_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF e.vat_rate_bp IS NOT NULL AND e.vat_rate_bp NOT BETWEEN 0 AND 10000 THEN
      RAISE EXCEPTION 'invalid_rate';
    END IF;
    IF e.expense_date IS NULL OR e.expense_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF e.paid_from IS NULL OR e.paid_from NOT IN ('cash', 'bank')
       OR (e.paid_from = 'cash') <> (e.cash_register_id IS NOT NULL)
       OR (e.paid_from <> 'bank' AND e.bank_account_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF e.paid_from = 'bank' THEN
      e.bank_account_id := app._resolve_bank_account(v_company, e.bank_account_id);
    END IF;
    IF e.category_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.expense_categories x WHERE x.company_id = v_company AND x.id = e.category_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.supplier_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = e.supplier_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF e.cash_register_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.cash_registers x WHERE x.company_id = v_company AND x.id = e.cash_register_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_open_project(e.project_id);

    v_year := extract(year FROM e.expense_date)::integer;
    v_number := app.next_document_number(v_company, 'expense', v_year);
    UPDATE public.expenses
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           total_centimes = e.total_centimes, vat_centimes = e.vat_centimes, vat_rate_bp = e.vat_rate_bp,
           expense_date = e.expense_date, category_id = e.category_id, supplier_id = e.supplier_id, paid_from = e.paid_from,
           cash_register_id = e.cash_register_id, bank_account_id = e.bank_account_id, project_id = e.project_id,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = e.id;
    IF e.paid_from = 'cash' THEN
      PERFORM app._post_cash(e.cash_register_id, 'expense', -e.total_centimes, e.expense_date, 'expense', e.id);
    END IF;
    IF e.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = e.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Ledger posting builders (restated from 0305 and 0307)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0305_ledger_post_treasury.sql:91.
CREATE OR REPLACE FUNCTION app._ledger_holding_account(p_payment public.payments, p_status app.payment_status) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_key  text;
    v_bank uuid;
  BEGIN
    IF p_status IS NULL OR p_status IN ('bounced', 'cancelled') THEN
      RETURN (app._ledger_rule(p_payment.company_id, CASE p_payment.direction WHEN 'in' THEN 'customers' ELSE 'suppliers' END)).account_id;
    END IF;
    v_key := CASE
      WHEN p_status = 'cleared' AND p_payment.method = 'cash' THEN 'cash'
      WHEN p_status = 'cleared' THEN 'bank'
      WHEN p_payment.direction = 'in' AND p_payment.method = 'cheque' THEN CASE p_status WHEN 'recorded' THEN 'cheques_in_hand' ELSE 'cheques_deposited' END
      WHEN p_payment.direction = 'in' AND p_payment.method = 'lcn' THEN CASE p_status WHEN 'recorded' THEN 'customer_notes' ELSE 'notes_deposited' END
      WHEN p_payment.direction = 'out' AND p_payment.method = 'cheque' THEN 'cheques_issued'
      WHEN p_payment.direction = 'out' AND p_payment.method = 'lcn' THEN 'supplier_notes'
      ELSE NULL
    END;
    IF v_key IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_key = 'cash' THEN
      RETURN (app._ledger_rule(p_payment.company_id, 'cash', 'cash_register', p_payment.cash_register_id)).account_id;
    END IF;
    IF v_key = 'bank' THEN
      v_bank := app._payment_bank_account(p_payment);
      RETURN (app._ledger_bank_target(p_payment.company_id, v_bank)).account_id;
    END IF;
    RETURN (app._ledger_rule(p_payment.company_id, v_key)).account_id;
  END
  $$;

-- Restated from 0305_ledger_post_treasury.sql:144 (routes cleared entries and reversals to the matching BQn journal & 5141x sub-account).
CREATE OR REPLACE FUNCTION app._ledger_lines_payment_status(p_history_seq bigint) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h              public.payment_status_history;
    p              public.payments;
    v_prev         app.payment_status;
    v_from         uuid;
    v_to           uuid;
    v_label        text;
    v_box          uuid;
    v_fline        jsonb;
    v_found        boolean := false;
    v_prev_journal text;
    v_journal      text;
    v_bank         uuid;
    v_target       record;
  BEGIN
    SELECT * INTO h FROM public.payment_status_history x WHERE x.seq = p_history_seq;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO p FROM public.payments x WHERE x.company_id = h.company_id AND x.id = h.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.status INTO v_prev FROM public.payment_status_history x
     WHERE x.company_id = h.company_id AND x.payment_id = h.payment_id AND x.seq < h.seq
     ORDER BY x.seq DESC LIMIT 1;
    v_from := app._ledger_holding_account(p, v_prev);   -- fallback: today's rule (first row = the partner account)
    -- The account that ACTUALLY holds the money is the one the last previous entry of this payment put it on
    -- (its debit line for money in, its credit line for money out), with its cash-box tag: re-pointing a rule
    -- later never credits an account that never held it.
    IF v_prev IS NOT NULL THEN
      SELECT l.account_id, l.cash_register_id, j.code, true
        INTO v_from, v_box, v_prev_journal, v_found
        FROM public.ledger_entries e
        JOIN public.ledger_journals j ON j.company_id = e.company_id AND j.id = e.journal_id
        JOIN public.ledger_lines l ON l.company_id = e.company_id AND l.entry_id = e.id
                                  AND ((p.direction = 'in' AND l.debit_centimes > 0) OR (p.direction = 'out' AND l.credit_centimes > 0))
       WHERE e.company_id = h.company_id AND e.source_type = 'payment' AND e.source_id = h.payment_id
         AND e.source_event LIKE 'status:%' AND substr(e.source_event, 8)::bigint < h.seq
       ORDER BY substr(e.source_event, 8)::bigint DESC, l.line_no LIMIT 1;
      IF NOT FOUND THEN
        v_from := app._ledger_holding_account(p, v_prev);
        v_prev_journal := NULL;
        v_found := false;
      END IF;
    END IF;

    IF p.method = 'cash' THEN
      v_to := app._ledger_holding_account(p, h.status);
      v_journal := 'CS';
    ELSE
      v_bank := app._payment_bank_account(p);
      IF h.status = 'cleared' THEN
        SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
        v_to := v_target.account_id;
        v_journal := v_target.journal_code;
      ELSIF h.status IN ('bounced', 'cancelled') THEN
        v_to := app._ledger_holding_account(p, h.status);
        IF v_prev_journal IS NOT NULL THEN
          v_journal := v_prev_journal;
        ELSIF v_bank IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
          v_journal := v_target.journal_code;
        ELSE
          v_journal := 'BQ';
        END IF;
      ELSE
        v_to := app._ledger_holding_account(p, h.status);
        IF h.status = 'deposited' AND v_bank IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, v_bank);
          v_journal := v_target.journal_code;
        ELSIF p.bank_account_id IS NOT NULL THEN
          SELECT * INTO v_target FROM app._ledger_bank_target(h.company_id, p.bank_account_id);
          v_journal := v_target.journal_code;
        ELSE
          v_journal := 'BQ';
        END IF;
      END IF;
    END IF;

    v_label := CASE p.direction WHEN 'in' THEN 'Règlement client ' ELSE 'Règlement fournisseur ' END
               || p.year::text || '/' || p.number::text || ' (' || h.status::text || ')';
    v_fline := app._ledger_pay_line(p, v_from, CASE p.direction WHEN 'in' THEN 'credit' ELSE 'debit' END, v_label);
    IF v_found THEN
      v_fline := (v_fline - 'cash_register_id') || CASE WHEN v_box IS NOT NULL THEN jsonb_build_object('cash_register_id', v_box) ELSE '{}'::jsonb END;
    END IF;
    RETURN jsonb_build_object(
      'journal', v_journal,
      'date', h.on_day, 'doc_date', h.on_day, 'origin', 'auto', 'late', 'refuse', 'label', v_label,
      'lines', CASE p.direction
                 WHEN 'in'  THEN jsonb_build_array(app._ledger_pay_line(p, v_to, 'debit', v_label), v_fline)
                 ELSE            jsonb_build_array(v_fline, app._ledger_pay_line(p, v_to, 'credit', v_label))
               END);
  END
  $$;

-- Restated from 1035_payroll_c8_shared_hooks.sql:52 (preserves covered_by_pay_run skip; routes to_bank/from_bank bank leg to the movement's 5141x sub-account).
CREATE OR REPLACE FUNCTION app._ledger_lines_cash_movement(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    m        public.cash_movements;
    v_cash   uuid;
    v_other  uuid;
    v_amount bigint;
    v_label  text;
    v_dr     jsonb;
    v_cr     jsonb;
    v_origin text := 'auto';
  BEGIN
    SELECT * INTO m FROM public.cash_movements x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.kind IN ('payment_in', 'payment_out') OR (m.kind = 'reversal' AND m.source_type = 'payment') THEN
      RETURN jsonb_build_object('skip', 'covered_by_payment');
    END IF;
    IF m.kind IN ('expense', 'reversal') THEN
      RETURN jsonb_build_object('skip', 'covered_by_expense');
    END IF;
    IF m.kind IN ('payroll_advance', 'payroll_wage') THEN
      RETURN jsonb_build_object('skip', 'covered_by_pay_run');
    END IF;
    v_cash := (app._ledger_rule(m.company_id, 'cash', 'cash_register', m.register_id)).account_id;
    v_amount := abs(m.amount_centimes);
    IF m.kind = 'opening' THEN
      v_label := 'Ouverture de caisse';
      v_origin := 'opening';
      v_other := (app._ledger_rule(m.company_id, 'opening_balance')).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'to_bank' THEN
      v_label := 'Versement de la caisse en banque';
      v_other := (app._ledger_bank_target(m.company_id, m.bank_account_id)).account_id;
      v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
    ELSIF m.kind = 'from_bank' THEN
      v_label := 'Retrait de banque en caisse';
      v_other := (app._ledger_bank_target(m.company_id, m.bank_account_id)).account_id;
      v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
    ELSIF m.kind = 'count_adjustment' THEN
      IF m.amount_centimes < 0 THEN
        v_label := 'Écart de caisse en moins';
        v_other := (app._ledger_rule(m.company_id, 'cash_shortage')).account_id;
        v_dr := jsonb_build_object('account_id', v_other, 'debit', v_amount, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_cash, 'credit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
      ELSE
        v_label := 'Écart de caisse en plus';
        v_other := (app._ledger_rule(m.company_id, 'cash_surplus')).account_id;
        v_dr := jsonb_build_object('account_id', v_cash, 'debit', v_amount, 'cash_register_id', m.register_id, 'label', v_label);
        v_cr := jsonb_build_object('account_id', v_other, 'credit', v_amount, 'label', v_label);
      END IF;
    ELSE
      RETURN jsonb_build_object('skip', 'skipped_kind');
    END IF;
    RETURN jsonb_build_object('journal', 'CS', 'date', m.occurred_on, 'doc_date', m.occurred_on, 'origin', v_origin, 'late', 'refuse',
                              'label', v_label, 'lines', jsonb_build_array(v_dr, v_cr));
  END
  $$;

-- Restated from 0307_ledger_activation.sql:275 (routes bank expenses to e.bank_account_id's 5141x sub-account & BQn journal; cancel keeps confirm's).
CREATE OR REPLACE FUNCTION app._ledger_lines_expense(p_id uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e         public.expenses;
    v_ht      boolean;
    v_acc     uuid;
    v_ded     boolean;
    v_class2  boolean;
    v_vatacc  uuid;
    v_pay     uuid;
    v_label   text;
    v_base    bigint;
    v_lines   jsonb;
    v_journal text;
    v_entry   uuid;
    v_day     date;
    v_conf    jsonb;
    v_target  record;
  BEGIN
    SELECT * INTO e FROM public.expenses x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_event NOT IN ('confirm', 'cancel') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_label := 'Dépense ' || coalesce(e.year::text || '/' || e.number::text, '');

    IF p_event = 'cancel' THEN
      SELECT en.id, j.code INTO v_entry, v_journal
        FROM public.ledger_entries en JOIN public.ledger_journals j ON j.company_id = en.company_id AND j.id = en.journal_id
       WHERE en.company_id = e.company_id AND en.source_type = 'expense' AND en.source_id = e.id AND en.source_event = 'confirm';
      v_day := app._casablanca_day(e.cancelled_at);
      IF v_entry IS NULL THEN
        -- Task 8: the confirm was carried in at activation (before books_start, no entry): the cancel reverses what the
        -- confirm builder returns now. Any other missing confirm keeps the 0234 answer (NULL: nothing to reverse yet).
        IF NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                        WHERE ev.company_id = e.company_id AND ev.source_type = 'expense' AND ev.source_id = e.id
                          AND ev.source_event = 'confirm' AND ev.reason = 'before_start') THEN
          RETURN NULL;
        END IF;
        v_conf := app._ledger_lines_expense(p_id, 'confirm');
        SELECT jsonb_agg(jsonb_build_object('account_id', l.elem -> 'account_id', 'debit', coalesce(l.elem -> 'credit', '0'::jsonb),
                                            'credit', coalesce(l.elem -> 'debit', '0'::jsonb),
                                            'supplier_id', l.elem -> 'supplier_id', 'project_id', l.elem -> 'project_id',
                                            'cash_register_id', l.elem -> 'cash_register_id',
                                            'vat_rate_bp', l.elem -> 'vat_rate_bp', 'vat_base', l.elem -> 'vat_base',
                                            'label', 'Annulation ' || v_label) ORDER BY l.ord)
          INTO v_lines
          FROM jsonb_array_elements(v_conf -> 'lines') WITH ORDINALITY AS l (elem, ord);
        RETURN jsonb_build_object('journal', v_conf ->> 'journal', 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'slide',
                                  'label', 'Annulation ' || v_label, 'lines', v_lines);
      END IF;
      SELECT jsonb_agg(jsonb_build_object('account_id', l.account_id, 'debit', l.credit_centimes, 'credit', l.debit_centimes,
                                          'supplier_id', l.supplier_id, 'project_id', l.project_id, 'cash_register_id', l.cash_register_id,
                                          'vat_rate_bp', l.vat_rate_bp, 'vat_base', l.vat_base_centimes, 'label', 'Annulation ' || v_label)
                       ORDER BY l.line_no)
        INTO v_lines
        FROM public.ledger_lines l WHERE l.company_id = e.company_id AND l.entry_id = v_entry;
      RETURN jsonb_build_object('journal', v_journal, 'date', v_day, 'doc_date', v_day, 'origin', 'auto', 'late', 'slide',
                                'label', 'Annulation ' || v_label, 'lines', v_lines);
    END IF;

    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = e.company_id;
    SELECT g.acc_id, g.deductible INTO v_acc, v_ded FROM app._ledger_expense_rule(e.id) g;
    SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = e.company_id AND a.id = v_acc;
    IF e.paid_from = 'cash' THEN
      v_pay := (app._ledger_rule(e.company_id, 'cash', 'cash_register', e.cash_register_id)).account_id;
      v_journal := 'CS';
    ELSE
      SELECT * INTO v_target FROM app._ledger_bank_target(e.company_id, e.bank_account_id);
      v_pay := v_target.account_id;
      v_journal := v_target.journal_code;
    END IF;

    IF v_ht AND v_ded AND e.vat_centimes > 0 THEN
      v_base := e.total_centimes - e.vat_centimes;
      v_vatacc := (app._ledger_rule(e.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, e.vat_rate_bp)).account_id;
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_acc, 'debit', v_base, 'project_id', e.project_id, 'supplier_id', e.supplier_id, 'label', v_label),
        jsonb_build_object('account_id', v_vatacc, 'debit', e.vat_centimes, 'vat_rate_bp', e.vat_rate_bp, 'vat_base', v_base,
                           'supplier_id', e.supplier_id, 'label', 'TVA récupérable'));
    ELSE
      v_lines := jsonb_build_array(
        jsonb_build_object('account_id', v_acc, 'debit', e.total_centimes, 'project_id', e.project_id, 'supplier_id', e.supplier_id, 'label', v_label));
    END IF;
    v_lines := v_lines || jsonb_build_array(
      CASE WHEN e.paid_from = 'cash' THEN jsonb_build_object('account_id', v_pay, 'credit', e.total_centimes, 'cash_register_id', e.cash_register_id, 'label', v_label)
           ELSE                           jsonb_build_object('account_id', v_pay, 'credit', e.total_centimes, 'label', v_label) END);

    RETURN jsonb_build_object('journal', v_journal, 'date', e.expense_date, 'doc_date', e.expense_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Bank deposit slips and statement matching (restated from 0167, 0269, 0270)
-- ---------------------------------------------------------------------------------------------

-- Restated from 0167_instrument_portfolio.sql:144 (supports bank_account_id on deposit slips and validates cheques).
CREATE OR REPLACE FUNCTION app.save_bank_deposit(p jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_id uuid;
    v_status text;
    v_ids uuid[];
    v_pid uuid;
    pay public.payments%ROWTYPE;
    v_bank text;
    v_account text;
    v_bank_id uuid;
    v_cur_bank_id uuid;
    v_eff_bank_id uuid;
    ba public.bank_accounts;
    v_on date;
    v_note text;
  BEGIN
    PERFORM app.require_permission('payments.record');
    IF p IS NULL OR jsonb_typeof(p) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p) k WHERE k NOT IN ('id', 'bank_name', 'bank_account', 'bank_account_id', 'deposited_on', 'note', 'payment_ids'))
       OR (p ? 'payment_ids' AND jsonb_typeof(p -> 'payment_ids') <> 'array') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    BEGIN
      v_ids := coalesce(ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(coalesce(p -> 'payment_ids', '[]'::jsonb)) x), '{}');
      v_on := (p ->> 'deposited_on')::date;
      v_id := (p ->> 'id')::uuid;
      v_bank_id := (p ->> 'bank_account_id')::uuid;
    EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN
      RAISE EXCEPTION 'invalid_event';
    END;
    IF cardinality(v_ids) > 500 OR cardinality(v_ids) <> (SELECT count(DISTINCT x) FROM unnest(v_ids) x) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_bank := nullif(btrim(p ->> 'bank_name'), '');
    v_account := nullif(btrim(p ->> 'bank_account'), '');
    v_note := nullif(btrim(p ->> 'note'), '');
    IF length(v_bank) > 100 OR length(v_account) > 60 OR length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_bank_id IS NOT NULL THEN
      v_bank_id := app._resolve_bank_account(v_company, v_bank_id);
      SELECT * INTO ba FROM public.bank_accounts x WHERE x.company_id = v_company AND x.id = v_bank_id;
    END IF;

    IF v_id IS NULL THEN
      IF NOT (p ? 'bank_account_id') AND NOT (p ? 'bank_name') AND NOT (p ? 'bank_account') THEN
        v_bank_id := app._resolve_bank_account(v_company, NULL);
        IF v_bank_id IS NOT NULL THEN
          SELECT * INTO ba FROM public.bank_accounts x WHERE x.company_id = v_company AND x.id = v_bank_id;
        END IF;
      END IF;
      IF v_bank_id IS NOT NULL THEN
        IF NOT (p ? 'bank_name') THEN v_bank := ba.bank_name; END IF;
        IF NOT (p ? 'bank_account') THEN v_account := '•••• ' || ba.rib_last4; END IF;
      END IF;
      IF NOT (p ? 'bank_name') AND v_bank IS NULL THEN
        SELECT nullif(btrim(d.bank_name), '') INTO v_bank FROM public.company_legal_details d WHERE d.company_id = v_company;
      END IF;
      IF NOT (p ? 'bank_account') AND v_account IS NULL THEN
        SELECT nullif(btrim(d.bank_account), '') INTO v_account FROM public.company_legal_details d WHERE d.company_id = v_company;
      END IF;
      INSERT INTO public.bank_deposits (company_id, bank_name, bank_account, bank_account_id, deposited_on, note, created_by)
      VALUES (v_company, left(v_bank, 100), left(v_account, 60), v_bank_id, v_on, v_note, app.current_user_id())
      RETURNING id INTO v_id;
      v_eff_bank_id := v_bank_id;
    ELSE
      SELECT d.status, d.bank_account_id INTO v_status, v_cur_bank_id
        FROM public.bank_deposits d WHERE d.company_id = v_company AND d.id = v_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_status <> 'draft' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_eff_bank_id := CASE WHEN p ? 'bank_account_id' THEN v_bank_id ELSE v_cur_bank_id END;
      IF v_bank_id IS NOT NULL THEN
        IF NOT (p ? 'bank_name') THEN v_bank := ba.bank_name; END IF;
        IF NOT (p ? 'bank_account') THEN v_account := '•••• ' || ba.rib_last4; END IF;
      END IF;
      UPDATE public.bank_deposits d
         SET bank_name = CASE WHEN p ? 'bank_name' OR (v_bank_id IS NOT NULL AND v_bank IS NOT NULL) THEN left(v_bank, 100) ELSE d.bank_name END,
             bank_account = CASE WHEN p ? 'bank_account' OR (v_bank_id IS NOT NULL AND v_account IS NOT NULL) THEN left(v_account, 60) ELSE d.bank_account END,
             bank_account_id = v_eff_bank_id,
             deposited_on = CASE WHEN p ? 'deposited_on' THEN v_on ELSE d.deposited_on END,
             note = CASE WHEN p ? 'note' THEN v_note ELSE d.note END
       WHERE d.id = v_id;
    END IF;
    IF p ? 'payment_ids' OR (p ->> 'id') IS NULL THEN
      PERFORM 1 FROM public.payments x WHERE x.company_id = v_company AND x.id = ANY (v_ids) ORDER BY x.id FOR UPDATE;
      DELETE FROM public.bank_deposit_lines l WHERE l.company_id = v_company AND l.bank_deposit_id = v_id;
      FOREACH v_pid IN ARRAY v_ids LOOP
        pay := app._deposit_check(v_pid, v_id);
        IF v_eff_bank_id IS NOT NULL AND pay.bank_account_id IS NOT NULL AND pay.bank_account_id IS DISTINCT FROM v_eff_bank_id THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        INSERT INTO public.bank_deposit_lines (company_id, bank_deposit_id, payment_id, amount_centimes)
        VALUES (v_company, v_id, pay.id, pay.amount_centimes);
      END LOOP;
      UPDATE public.bank_deposits d
         SET total_centimes = coalesce((SELECT sum(l.amount_centimes) FROM public.bank_deposit_lines l
                                         WHERE l.company_id = v_company AND l.bank_deposit_id = v_id AND NOT l.released), 0)
       WHERE d.id = v_id;
    ELSIF v_eff_bank_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.bank_deposit_lines l
        JOIN public.payments x ON x.company_id = l.company_id AND x.id = l.payment_id
       WHERE l.company_id = v_company AND l.bank_deposit_id = v_id AND NOT l.released
         AND x.bank_account_id IS NOT NULL AND x.bank_account_id IS DISTINCT FROM v_eff_bank_id
    ) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v_id;
  END
  $$;

-- Restated from 0167_instrument_portfolio.sql:379.
CREATE OR REPLACE FUNCTION app.bank_deposit_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r jsonb;
  BEGIN
    PERFORM app.require_permission('payments.view');
    SELECT jsonb_build_object(
             'id', d.id, 'status', d.status, 'displayNumber', d.display_number, 'bankName', d.bank_name,
             'bankAccount', d.bank_account, 'bankAccountId', d.bank_account_id,
             'depositedOn', d.deposited_on, 'totalCentimes', d.total_centimes, 'note', d.note,
             'createdAtLocal', app.casablanca_local(d.created_at), 'doneAtLocal', app.casablanca_local(d.done_at),
             'cancelledAtLocal', app.casablanca_local(d.cancelled_at),
             'lines', coalesce((
               SELECT jsonb_agg(jsonb_build_object(
                        'paymentId', x.id, 'method', x.method, 'instrumentNumber', x.instrument_number, 'bankName', x.bank_name,
                        'drawerName', x.drawer_name, 'dueDate', x.due_date, 'paidOn', x.paid_on,
                        'amountCentimes', l.amount_centimes, 'status', x.status,
                        'customerId', x.customer_id, 'customerName', c.name)
                      ORDER BY coalesce(x.due_date, x.paid_on), x.year, x.number)
                 FROM public.bank_deposit_lines l
                 JOIN public.payments x ON x.company_id = l.company_id AND x.id = l.payment_id
                 JOIN public.customers c ON c.company_id = x.company_id AND c.id = x.customer_id
                WHERE l.company_id = d.company_id AND l.bank_deposit_id = d.id
                  AND (NOT l.released OR d.status = 'cancelled')), '[]'::jsonb))
      INTO r
      FROM public.bank_deposits d
     WHERE d.company_id = app.current_company_id() AND d.id = p_id;
    IF r IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- Restated from 0269_bank_matching.sql:51 (scopes proposals to statement's bank_account_id when set).
-- Only masked/public line text may contribute to ranking. Never return the raw
-- line, a partner name, or an instrument number as a match signal.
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
  SELECT abs(l.amount_centimes::numeric)-coalesce(sum(m.amount_centimes),0) INTO remaining
    FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=p_line AND m.undone_at IS NULL;
  IF remaining<=0 THEN RETURN; END IF;
  SELECT bank_match_window_days INTO window_days FROM public.companies WHERE id=c;
  tokens := regexp_split_to_array(lower(l.label),'[^[:alnum:]]+');
  RETURN QUERY
  WITH candidates(kind,id,amount,day,ref,name) AS (
    SELECT 'payment',p.id,p.amount_centimes-coalesce((SELECT sum(m.amount_centimes) FROM public.bank_matches m
      WHERE m.company_id=c AND m.payment_id=p.id AND m.action<>'bounce' AND m.undone_at IS NULL),0),
      coalesce(p.due_date,p.paid_on),p.instrument_number,coalesce(buyer.name,seller.name)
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
    SELECT 'deposit',d.id,d.total_centimes,d.deposited_on,d.display_number,NULL
      FROM public.bank_deposits d WHERE d.company_id=c AND d.status='done' AND l.amount_centimes>0
        AND (d.bank_account_id IS NULL OR d.bank_account_id=v_bank)
        AND NOT EXISTS (SELECT FROM public.bank_deposit_lines dl
          JOIN public.payments p ON (p.company_id,p.id)=(c,dl.payment_id)
          WHERE dl.company_id=c AND dl.bank_deposit_id=d.id AND (dl.released OR p.status<>'deposited' OR EXISTS (
            SELECT FROM public.bank_matches m WHERE m.company_id=c AND m.payment_id=p.id AND m.undone_at IS NULL)))
    UNION ALL
    SELECT 'cash_movement',x.id,abs(x.amount_centimes::numeric)-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.movement_id=x.id AND m.undone_at IS NULL),0),
      x.occurred_on,NULL,NULL FROM public.cash_movements x WHERE x.company_id=c AND x.kind IN ('to_bank','from_bank')
      AND (x.bank_account_id IS NULL OR x.bank_account_id=v_bank)
      AND (x.kind='to_bank')=(l.amount_centimes>0)
    UNION ALL
    SELECT 'expense',e.id,e.total_centimes-coalesce((SELECT sum(m.amount_centimes)
      FROM public.bank_matches m WHERE m.company_id=c AND m.expense_id=e.id AND m.undone_at IS NULL),0),
      e.expense_date,NULL,NULL FROM public.expenses e WHERE e.company_id=c AND e.status='confirmed'
      AND e.paid_from='bank' AND (e.bank_account_id IS NULL OR e.bank_account_id=v_bank)
      AND l.amount_centimes<0 AND app.has_permission('expenses.view')
  )
  SELECT x.kind,x.id,x.amount::bigint,
    coalesce(strpos(' '||array_to_string(tokens,' ')||' ',' '||array_to_string(regexp_split_to_array(lower(x.ref),'[^[:alnum:]]+'),' ')||' ')>0,false),
    coalesce(tokens && regexp_split_to_array(lower(x.name),'[^[:alnum:]]+'),false),
    abs(l.booked_on-x.day)
    FROM candidates x WHERE x.amount=remaining AND abs(l.booked_on-x.day)<=window_days
    ORDER BY 4 DESC,5 DESC,6,1,2;
END $$;

-- Restated from 0270_bank_line_ops.sql:6 (enforces matching statement bank account & routes clearance to statement's bank).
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
BEGIN
  IF p_id IS NULL OR p_amount IS NULL OR p_amount<=0 THEN RAISE EXCEPTION 'invalid_amount'; END IF;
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
  IF p_action IN ('clear','bounce') THEN
    PERFORM set_config('app.clearing_bank_account_id', v_stmt_bank::text, true);
    PERFORM app.set_payment_status(p_id,CASE WHEN p_action='clear' THEN 'cleared'::app.payment_status ELSE 'bounced'::app.payment_status END,l.booked_on);
    PERFORM set_config('app.clearing_bank_account_id', '', true);
  END IF;
  INSERT INTO public.bank_matches(company_id,line_id,payment_id,expense_id,movement_id,deposit_id,
    amount_centimes,action,confirmed_by,manual_override,signals)
    VALUES(c,l.id,CASE WHEN p_kind='payment' THEN p_id END,CASE WHEN p_kind='expense' THEN p_id END,
      CASE WHEN p_kind='cash_movement' THEN p_id END,p_deposit,p_amount,p_action,app.current_user_id(),p_manual,
      ARRAY[CASE WHEN p_amount=available THEN 'full_remaining_amount' ELSE 'partial_amount' END]);
END $$;

-- Restated from 0270_bank_line_ops.sql:68 (checks deposit slip bank_account_id matches statement account).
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
  SELECT abs(l.amount_centimes::numeric)-coalesce(sum(m.amount_centimes),0) INTO remaining
    FROM public.bank_matches m WHERE m.company_id=c AND m.line_id=l.id AND m.undone_at IS NULL;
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
    AND abs(x.amount_centimes::numeric)<>(SELECT coalesce(sum(m.amount_centimes),0) FROM public.bank_matches m
      WHERE m.company_id=c AND m.line_id=x.id AND m.undone_at IS NULL)) THEN
    UPDATE public.bank_statements SET status='reconciled' WHERE company_id=c AND id=s.id;
  END IF;
  RETURN app._event_end(p_event,'bank_confirm',h,l.id);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN RAISE EXCEPTION 'invalid_input';
END $$;

-- ---------------------------------------------------------------------------------------------
-- 8b. Payroll settlement & occasional payment bank routing (restated from 1000, 1001, 1030, 1031, 1035)
-- ---------------------------------------------------------------------------------------------

-- Restated from 1000_payroll_advances.sql:170 (puts bank_account_id on bank line & resolves journal via _ledger_bank_target).
CREATE OR REPLACE FUNCTION app.salary_advance_give_once(
  p_event uuid,
  p_employee uuid,
  p_amount_centimes bigint,
  p_given_on date,
  p_method text,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_recover_mode text DEFAULT 'next',
  p_recover_centimes bigint DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'salary_advance_give';
  v_mode text := coalesce(p_recover_mode, 'next');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  emp public.employees%ROWTYPE;
  v_bactive boolean;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_no integer;
  v_disp text;
  v_id uuid;
  v_mv uuid;
  v_target record;
  v_target_bank uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_employee IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 100000000 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_given_on IS NULL OR p_given_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF p_method IS NULL OR p_method NOT IN ('virement', 'especes', 'cheque') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode NOT IN ('next', 'fixed') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_mode = 'fixed' AND (p_recover_centimes IS NULL OR p_recover_centimes <= 0 OR p_recover_centimes > p_amount_centimes) THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF v_mode = 'next' AND p_recover_centimes IS NOT NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_employee, p_amount_centimes, p_given_on, p_method, p_bank_account, p_cash_register,
    v_mode, p_recover_centimes, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: employees -> bank_accounts -> ledger_settings -> counter -> cash_register -> ledger.
  SELECT * INTO emp FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF NOT emp.active THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_given_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_given_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_no := app.next_document_number(c, 'salary_advance', extract(year FROM p_given_on)::int);
  v_disp := 'AV-' || extract(year FROM p_given_on)::int::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  v_id := gen_random_uuid();

  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_advance', -p_amount_centimes, p_given_on, 'salary_advance', v_id, v_disp);
  END IF;

  INSERT INTO public.salary_advances (
    id, company_id, employee_id, number, display_number, given_on, amount_centimes, method,
    bank_account_id, cash_register_id, cash_movement_id, recover_mode, recover_centimes, note, created_by
  ) VALUES (
    v_id, c, p_employee, v_no, v_disp, p_given_on, p_amount_centimes, p_method,
    p_bank_account, p_cash_register, v_mv, v_mode, p_recover_centimes, v_note, app.current_user_id()
  );

  IF p_method = 'especes' THEN
    v_journal := 'CS';
  ELSE
    SELECT * INTO v_target FROM app._ledger_bank_target(c, p_bank_account);
    v_target_bank := v_target.bank_account_id;
    v_journal := v_target.journal_code;
  END IF;
  v_label := 'Avance sur salaire ' || v_disp;
  v_lines := jsonb_build_array(
    jsonb_build_object('key', 'payroll_advances', 'debit', p_amount_centimes, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      WHEN v_target_bank IS NOT NULL
      THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target_bank, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'advance', 'advance', p_given_on, v_journal, v_label, v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'advance');
    UPDATE public.salary_advances SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

-- Restated from 1001_payroll_payments.sql:74 (puts bank_account_id on bank line & resolves journal via _ledger_bank_target).
CREATE OR REPLACE FUNCTION app.payroll_run_pay_once(
  p_event uuid,
  p_run uuid,
  p_kind text,
  p_method text,
  p_paid_on date,
  p_amount_centimes bigint,
  p_bank_account uuid DEFAULT NULL,
  p_cash_register uuid DEFAULT NULL,
  p_reference text DEFAULT NULL,
  p_note text DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'pay_run_pay';
  v_ref text := nullif(btrim(p_reference), '');
  v_note text := nullif(btrim(p_note), '');
  h text;
  v uuid;
  r public.pay_runs%ROWTYPE;
  v_bactive boolean;
  v_rule_key text;
  v_due bigint;
  v_paid bigint;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_id uuid;
  v_mv uuid;
  v_target record;
  v_target_bank uuid;
  v_journal text;
  v_label text;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF p_run IS NULL OR p_kind IS NULL OR p_kind NOT IN ('wages', 'cnss', 'ir', 'cimr')
     OR p_method IS NULL OR p_method NOT IN ('virement', 'cheque', 'especes') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF p_kind <> 'wages' AND p_method = 'especes' THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
    RAISE EXCEPTION 'invalid_amount';
  END IF;
  IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  IF (p_method = 'especes') <> (p_cash_register IS NOT NULL) OR (p_method = 'especes' AND p_bank_account IS NOT NULL) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  IF (v_ref IS NOT NULL AND char_length(v_ref) > 80) OR (v_note IS NOT NULL AND char_length(v_note) > 300) THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;

  h := encode(sha256(convert_to(jsonb_build_array(
    p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account, p_cash_register, v_ref, v_note
  )::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;

  -- Lock order: pay_runs -> bank_accounts -> ledger_settings -> cash_register -> ledger.
  SELECT * INTO r FROM public.pay_runs x WHERE x.company_id = c AND x.id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF r.status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;

  v_rule_key := CASE p_kind
    WHEN 'wages' THEN 'payroll_net'
    WHEN 'cnss'  THEN 'payroll_cnss'
    WHEN 'ir'    THEN 'payroll_ir'
    WHEN 'cimr'  THEN 'payroll_retirement'
  END;
  SELECT coalesce(sum(coalesce((x ->> 'credit')::bigint, 0) - coalesce((x ->> 'debit')::bigint, 0)), 0) INTO v_due
    FROM public.ledger_pay_run_events e
    CROSS JOIN LATERAL jsonb_array_elements(e.lines) x
   WHERE e.company_id = c AND e.run_id = p_run AND e.event = 'post' AND x ->> 'key' = v_rule_key;
  SELECT coalesce(sum(p.amount_centimes), 0) INTO v_paid
    FROM public.pay_run_payments p
   WHERE p.company_id = c AND p.run_id = p_run AND p.kind = p_kind;
  IF p_amount_centimes > v_due - v_paid THEN
    RAISE EXCEPTION 'over_allocated';
  END IF;

  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p_paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT p.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods p JOIN public.fiscal_years y ON y.company_id = p.company_id AND y.id = p.fiscal_year_id
   WHERE p.company_id = c AND p_paid_on BETWEEN p.start_date AND p.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_id := gen_random_uuid();
  IF p_method = 'especes' THEN
    v_mv := app._post_cash(p_cash_register, 'payroll_wage', -p_amount_centimes, p_paid_on, 'pay_run_payment', v_id, r.number);
  END IF;

  INSERT INTO public.pay_run_payments (
    id, company_id, run_id, kind, method, paid_on, amount_centimes, bank_account_id,
    cash_register_id, cash_movement_id, reference, note, created_by
  ) VALUES (
    v_id, c, p_run, p_kind, p_method, p_paid_on, p_amount_centimes, p_bank_account,
    p_cash_register, v_mv, v_ref, v_note, app.current_user_id()
  );

  IF p_method = 'especes' THEN
    v_journal := 'CS';
  ELSE
    SELECT * INTO v_target FROM app._ledger_bank_target(c, p_bank_account);
    v_target_bank := v_target.bank_account_id;
    v_journal := v_target.journal_code;
  END IF;
  v_label := CASE p_kind
    WHEN 'wages' THEN 'Paiement salaires '
    WHEN 'cnss'  THEN 'Paiement CNSS '
    WHEN 'ir'    THEN 'Paiement IR '
    WHEN 'cimr'  THEN 'Paiement CIMR '
  END || coalesce(r.number, to_char(make_date(r.year, r.month, 1), 'YYYY-MM'));

  v_lines := jsonb_build_array(
    jsonb_build_object('key', v_rule_key, 'debit', p_amount_centimes, 'credit', 0),
    CASE WHEN p_method = 'especes'
      THEN jsonb_build_object('key', 'cash', 'cash_register_id', p_cash_register, 'debit', 0, 'credit', p_amount_centimes)
      WHEN v_target_bank IS NOT NULL
      THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target_bank, 'debit', 0, 'credit', p_amount_centimes)
      ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', p_amount_centimes)
    END
  );
  INSERT INTO public.ledger_payroll_settlement_events (
    company_id, source_id, source_event, kind, event_date, journal_code, label, lines, total_centimes
  ) VALUES (
    c, v_id, 'pay', p_kind, p_paid_on, v_journal, left(v_label, 200), v_lines, p_amount_centimes
  );

  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_pay_run(v_id, 'pay');
    UPDATE public.pay_run_payments SET ledger_entry_id = v_entry WHERE company_id = c AND id = v_id;
  END IF;

  RETURN app._event_end(p_event, k, h, v_id);
END $$;

-- Restated from 1035_payroll_c8_shared_hooks.sql:133 (routes pay/advance bank lines through _ledger_bank_target).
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
  IF p_event NOT IN ('post', 'reverse', 'pay', 'advance') THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  IF p_event IN ('pay', 'advance') THEN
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

DROP FUNCTION IF EXISTS app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text);

-- Restated from 1030_payroll_occasional.sql:335 (adds optional paying bank_account_id).
-- The date is the payment's (never after today, Casablanca server date). The rate row of that date may be unsigned for
-- a draft; confirming reads it again signed (1031).
CREATE FUNCTION app.payroll_occasional_create_once(
  p_event uuid, p_payee uuid, p_paid_on date, p_gross bigint, p_description text, p_method text,
  p_bank_account uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_create';
  h text;
  v uuid;
  v_desc text := btrim(p_description);
  v_bactive boolean;
  v_rate public.legal_parameters;
  v_bp integer;
  a record;
BEGIN
  PERFORM app._payroll_guard('payroll.prepare');
  IF p_payee IS NULL OR p_paid_on IS NULL OR p_gross IS NULL OR p_gross < 1 OR p_gross > 100000000
     OR v_desc IS NULL OR v_desc = '' OR char_length(v_desc) > 300 OR p_method IS NULL OR p_method NOT IN ('virement', 'cheque') THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  -- A cheque is a known method, refused in words until the cheque register (0991) carries it.
  IF p_method = 'cheque' THEN
    RAISE EXCEPTION 'occasional_cheque_unsupported';
  END IF;
  IF p_paid_on > app.today() OR p_paid_on < DATE '2000-01-01' THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payee, p_paid_on, p_gross, v_desc, p_method)::text, 'UTF8')), 'hex');
  IF p_bank_account IS NOT NULL THEN
    h := encode(sha256(convert_to(jsonb_build_array(h, p_bank_account)::text, 'UTF8')), 'hex');
  END IF;
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.occasional_payees x WHERE x.company_id = c AND x.id = p_payee) THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p_bank_account IS NOT NULL THEN
    SELECT b.active INTO v_bactive FROM public.bank_accounts b WHERE b.company_id = c AND b.id = p_bank_account;
    IF v_bactive IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT v_bactive THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END IF;
  v_rate := app._occasional_rate(p_paid_on, false);
  v_bp := (v_rate.value ->> 'rate_bp')::integer;
  SELECT x.withholding, x.net INTO a FROM app._occasional_amounts(p_gross, v_bp) x;
  INSERT INTO public.occasional_payments (company_id, payee_id, paid_on, description, method, bank_account_id,
                                          gross_centimes, rate_bp, withholding_centimes, net_centimes, rate_valid_from, created_by)
  VALUES (c, p_payee, p_paid_on, v_desc, p_method, p_bank_account,
          p_gross, v_bp, a.withholding, a.net, v_rate.valid_from, app.current_user_id())
  RETURNING id INTO v;
  RETURN app._event_end(p_event, k, h, v);
END $$;

-- Restated from 1031_payroll_occasional_ledger.sql:115 (resolves bank line and journal via _ledger_bank_target).
-- Same shape as app._ledger_lines_pay_run (0960); journal BQ or paying bank's BQn.
CREATE OR REPLACE FUNCTION app._ledger_lines_occasional_payment(p_payment uuid, p_event text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  e public.ledger_occasional_payment_events;
  v_lines jsonb;
  v_journal text;
BEGIN
  SELECT * INTO e FROM public.ledger_occasional_payment_events x WHERE x.payment_id = p_payment AND x.event = p_event;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  SELECT jsonb_agg(jsonb_build_object(
           'account_id', CASE WHEN l.key = 'bank'
                              THEN (app._ledger_bank_target(e.company_id, l.bank_account_id)).account_id
                              ELSE (app._ledger_rule(e.company_id, l.key)).account_id END,
           'debit', l.debit, 'credit', l.credit, 'label', e.label) ORDER BY el.n)
    INTO v_lines
    FROM jsonb_array_elements(e.lines) WITH ORDINALITY AS el (elem, n),
         LATERAL jsonb_to_record(el.elem) AS l (key text, debit bigint, credit bigint, bank_account_id uuid);
  SELECT (app._ledger_bank_target(e.company_id, (x ->> 'bank_account_id')::uuid)).journal_code
    INTO v_journal
    FROM jsonb_array_elements(e.lines) x
   WHERE x ->> 'key' = 'bank'
   LIMIT 1;
  v_journal := coalesce(v_journal, 'BQ');
  RETURN jsonb_build_object('journal', v_journal, 'date', e.event_date, 'doc_date', e.event_date, 'origin', 'auto', 'late', 'refuse',
                            'label', e.label, 'lines', v_lines);
END $$;

-- Restated from 1031_payroll_occasional_ledger.sql:325 (puts bank_account_id on the bank line via _ledger_bank_target).
CREATE OR REPLACE FUNCTION app.payroll_occasional_confirm_once(p_event uuid, p_payment uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_confirm';
  h text;
  v uuid;
  p public.occasional_payments;
  v_rate public.legal_parameters;
  v_bp integer;
  a record;
  v_set public.ledger_settings;
  v_pstatus text;
  v_ystatus text;
  v_year integer;
  v_no integer;
  v_number text;
  v_label text;
  v_target record;
  v_lines jsonb;
  v_entry uuid;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app._ledger_occasional_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT * INTO p FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  END IF;
  IF p.status IN ('valide', 'annule') THEN
    RAISE EXCEPTION 'already_decided';
  END IF;

  -- The signed legal row of the payment date, and the amounts from it.
  v_rate := app._occasional_rate(p.paid_on, true);
  v_bp := (v_rate.value ->> 'rate_bp')::integer;
  SELECT x.withholding, x.net INTO a FROM app._occasional_amounts(p.gross_centimes, v_bp) x;

  -- The three accounts exist now (rule_missing), live or not: a ledger resumed later never meets a missing rule.
  PERFORM app._ledger_rule(c, 'occasional_pay');
  PERFORM app._ledger_rule(c, 'payroll_ir');
  SELECT * INTO v_target FROM app._ledger_bank_target(c, p.bank_account_id);

  -- The ledger month: never before the books start, never a locked month or a closed year (live or paused).
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  IF v_set.books_start IS NOT NULL AND p.paid_on < v_set.books_start THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT fp.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods fp JOIN public.fiscal_years y ON y.company_id = fp.company_id AND y.id = fp.fiscal_year_id
   WHERE fp.company_id = c AND p.paid_on BETWEEN fp.start_date AND fp.end_date;
  IF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  v_year := extract(year FROM p.paid_on)::integer;
  v_no := app.next_document_number(c, 'occasional_payment', v_year);
  v_number := 'OCC-' || v_year::text || '-' || lpad(v_no::text, greatest(4, length(v_no::text)), '0');
  v_label := 'Paiement occasionnel ' || v_number;
  -- Debits first, then credits; a zero withholding leaves its line out.
  v_lines := jsonb_build_array(jsonb_build_object('key', 'occasional_pay', 'debit', p.gross_centimes, 'credit', 0));
  IF a.withholding > 0 THEN
    v_lines := v_lines || jsonb_build_array(jsonb_build_object('key', 'payroll_ir', 'debit', 0, 'credit', a.withholding));
  END IF;
  IF a.net > 0 THEN
    v_lines := v_lines || jsonb_build_array(
      CASE WHEN v_target.bank_account_id IS NOT NULL
        THEN jsonb_build_object('key', 'bank', 'bank_account_id', v_target.bank_account_id, 'debit', 0, 'credit', a.net)
        ELSE jsonb_build_object('key', 'bank', 'debit', 0, 'credit', a.net)
      END);
  END IF;
  INSERT INTO public.ledger_occasional_payment_events (company_id, payment_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_payment, 'post', p.paid_on, v_label, v_lines, p.gross_centimes);
  IF coalesce(v_set.live, false) THEN
    v_entry := app._ledger_from_occasional_payment(p_payment, 'post');
  END IF;

  UPDATE public.occasional_payments x
     SET status = 'valide', rate_bp = v_bp, withholding_centimes = a.withholding, net_centimes = a.net,
         rate_valid_from = v_rate.valid_from, number = v_number, confirmed_by = app.current_user_id(), confirmed_at = now(),
         ledger_entry_id = v_entry, updated_at = now()
   WHERE x.company_id = c AND x.id = p_payment;
  RETURN app._event_end(p_event, k, h, p_payment);
END $$;

-- Restated from 1031_payroll_occasional_ledger.sql:421 (preserves bank_account_id when mirroring post lines on reversal).
CREATE OR REPLACE FUNCTION app.payroll_occasional_reverse_once(p_event uuid, p_payment uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
DECLARE
  c uuid := app.current_company_id();
  k CONSTANT text := 'occasional_payment_reverse';
  h text;
  v uuid;
  v_reason text := btrim(p_reason);
  v_status text;
  v_set public.ledger_settings;
  v_post public.ledger_occasional_payment_events;
  v_pstatus text;
  v_ystatus text;
  v_before boolean;
BEGIN
  PERFORM app._payroll_guard('payroll.pay');
  IF NOT app.is_owner() THEN
    RAISE EXCEPTION 'forbidden_role';
  END IF;
  IF NOT app._ledger_occasional_wired() THEN
    RAISE EXCEPTION 'invalid_event' USING DETAIL = 'ledger_upgrade_pending';
  END IF;
  IF p_payment IS NULL THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  IF v_reason IS NULL OR v_reason = '' THEN
    RAISE EXCEPTION 'reason_required';
  END IF;
  IF char_length(v_reason) > 300 THEN
    RAISE EXCEPTION 'invalid_input';
  END IF;
  h := encode(sha256(convert_to(jsonb_build_array(p_payment, v_reason)::text, 'UTF8')), 'hex');
  v := app._event_begin(p_event, k, h);
  IF v IS NOT NULL THEN
    RETURN v;
  END IF;
  SELECT x.status INTO v_status FROM public.occasional_payments x WHERE x.company_id = c AND x.id = p_payment FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found';
  ELSIF v_status = 'annule' THEN
    RAISE EXCEPTION 'already_decided';
  ELSIF v_status <> 'valide' THEN
    RAISE EXCEPTION 'invalid_transition';
  END IF;
  SELECT * INTO v_post FROM public.ledger_occasional_payment_events x
   WHERE x.company_id = c AND x.payment_id = p_payment AND x.event = 'post';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;

  -- The 0960 rule: a post carried in before the books start reverses with the same skip; else the month must be open.
  SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = c FOR SHARE;
  v_before := v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start
              AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                               WHERE ev.company_id = c AND ev.source_type = 'occasional_payment' AND ev.source_id = p_payment
                                 AND ev.source_event = 'post' AND ev.entry_id IS NOT NULL);
  IF v_set.books_start IS NOT NULL AND v_post.event_date < v_set.books_start AND NOT v_before THEN
    RAISE EXCEPTION 'period_locked';
  END IF;
  SELECT fp.status, y.status INTO v_pstatus, v_ystatus
    FROM public.fiscal_periods fp JOIN public.fiscal_years y ON y.company_id = fp.company_id AND y.id = fp.fiscal_year_id
   WHERE fp.company_id = c AND v_post.event_date BETWEEN fp.start_date AND fp.end_date;
  IF v_before THEN
    NULL;
  ELSIF v_ystatus = 'closed' THEN
    RAISE EXCEPTION 'year_closed';
  ELSIF v_pstatus IS NOT NULL AND v_pstatus <> 'open' THEN
    RAISE EXCEPTION 'period_locked';
  END IF;

  INSERT INTO public.ledger_occasional_payment_events (company_id, payment_id, event, event_date, label, lines, total_centimes)
  VALUES (c, p_payment, 'reverse', v_post.event_date, left('Annulation ' || v_post.label, 200),
          (SELECT jsonb_agg(
             CASE WHEN x ? 'bank_account_id'
               THEN jsonb_build_object('key', x ->> 'key', 'bank_account_id', x ->> 'bank_account_id', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint)
               ELSE jsonb_build_object('key', x ->> 'key', 'debit', (x ->> 'credit')::bigint, 'credit', (x ->> 'debit')::bigint)
             END ORDER BY n)
             FROM jsonb_array_elements(v_post.lines) WITH ORDINALITY AS l (x, n)),
          v_post.total_centimes);
  IF v_before THEN
    PERFORM app._ledger_skip(c, 'occasional_payment', p_payment, 'reverse', 'before_start');
  ELSIF coalesce(v_set.live, false) THEN
    PERFORM app._ledger_from_occasional_payment(p_payment, 'reverse');
  END IF;
  UPDATE public.occasional_payments x
     SET status = 'annule', cancelled_by = app.current_user_id(), cancelled_at = now(), cancel_reason = v_reason, updated_at = now()
   WHERE x.company_id = c AND x.id = p_payment;
  RETURN app._event_end(p_event, k, h, p_payment);
END $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners, revokes, grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._ledger_ensure_bank_accounts(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_bank_account_ledger_sync() OWNER TO app_owner;
ALTER FUNCTION app._ledger_bank_target(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._resolve_bank_account(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._payment_bank_account(public.payments) OWNER TO app_owner;
ALTER FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app._record_payment(text, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) OWNER TO app_owner;
ALTER FUNCTION app._post_cash(uuid, text, bigint, date, text, uuid, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_cash_movement(uuid, text, bigint, date, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.post_cash_movement_once(uuid, uuid, text, bigint, date, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_bank_balance(date, bigint, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_bank_balance_once(uuid, date, bigint, uuid) OWNER TO app_owner;
ALTER FUNCTION app.confirm_expense(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._ledger_holding_account(public.payments, app.payment_status) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_payment_status(bigint) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_cash_movement(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_expense(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.save_bank_deposit(jsonb) OWNER TO app_owner;
ALTER FUNCTION app.bank_deposit_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.bank_proposals(uuid) OWNER TO app_owner;
ALTER FUNCTION app._bank_apply_item(public.bank_statement_lines, text, uuid, bigint, text, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.bank_confirm_once(uuid, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_pay_run(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_occasional_payment(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_confirm_once(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.payroll_occasional_reverse_once(uuid, uuid, text) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._ledger_ensure_bank_accounts(uuid, uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app.tg_bank_account_ledger_sync() FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_bank_target(uuid, uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._resolve_bank_account(uuid, uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._payment_bank_account(public.payments) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._record_payment(text, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._post_cash(uuid, text, bigint, date, text, uuid, text, uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_holding_account(public.payments, app.payment_status) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_lines_payment_status(bigint) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_lines_cash_movement(uuid) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_lines_expense(uuid, text) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._bank_apply_item(public.bank_statement_lines, text, uuid, bigint, text, uuid, boolean) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_from_pay_run(uuid, text) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app._ledger_lines_occasional_payment(uuid, text) FROM PUBLIC, app_user;

REVOKE EXECUTE ON FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) TO app_user;

REVOKE EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_ledger_entry_once(uuid, text, date, text, text, jsonb, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) TO app_user;

REVOKE ALL ON FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_customer_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) TO app_user;

REVOKE ALL ON FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment_noted(uuid, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.post_cash_movement(uuid, text, bigint, date, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_cash_movement(uuid, text, bigint, date, text, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.post_cash_movement_once(uuid, uuid, text, bigint, date, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.post_cash_movement_once(uuid, uuid, text, bigint, date, text, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.set_bank_balance(date, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_bank_balance(date, bigint, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.set_bank_balance_once(uuid, date, bigint, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_bank_balance_once(uuid, date, bigint, uuid) TO app_user;

REVOKE EXECUTE ON FUNCTION app.confirm_expense(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.confirm_expense(uuid, jsonb) TO app_user;

REVOKE EXECUTE ON FUNCTION app.save_bank_deposit(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.save_bank_deposit(jsonb) TO app_user;

REVOKE ALL ON FUNCTION app.bank_deposit_get(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bank_deposit_get(uuid) TO app_user;

REVOKE ALL ON FUNCTION app.bank_proposals(uuid) FROM PUBLIC, app_user;

REVOKE ALL ON FUNCTION app.bank_confirm_once(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.bank_confirm_once(uuid, uuid, jsonb) TO app_user;

REVOKE ALL ON FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.salary_advance_give_once(uuid, uuid, bigint, date, text, uuid, uuid, text, bigint, text) TO app_user;

REVOKE ALL ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_run_pay_once(uuid, uuid, text, text, date, bigint, uuid, uuid, text, text) TO app_user;

REVOKE ALL ON FUNCTION app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_occasional_create_once(uuid, uuid, date, bigint, text, text, uuid) TO app_user;

REVOKE ALL ON FUNCTION app.payroll_occasional_confirm_once(uuid, uuid), app.payroll_occasional_reverse_once(uuid, uuid, text) FROM PUBLIC, app_user;
GRANT EXECUTE ON FUNCTION app.payroll_occasional_confirm_once(uuid, uuid), app.payroll_occasional_reverse_once(uuid, uuid, text) TO app_user;
