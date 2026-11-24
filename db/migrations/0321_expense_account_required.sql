-- Accounting-only routing for a confirmed but unposted expense, including historical rows
-- without a category. The business expense is immutable and retains its original category.
ALTER TABLE public.ledger_account_rules
  DROP CONSTRAINT ledger_account_rules_scope_type_check,
  ADD CONSTRAINT ledger_account_rules_scope_type_check
    CHECK (scope_type IN ('expense_category', 'supplier', 'cash_register', 'item', 'expense')),
  ADD CONSTRAINT ledger_account_rules_expense_scope_check
    CHECK (scope_type IS DISTINCT FROM 'expense' OR (key = 'expense_default' AND vat_rate_bp IS NULL));

-- Restate 0302 to authorize the additional scope and freeze it when the confirmation was handled.
CREATE OR REPLACE FUNCTION app.save_ledger_rule(p_key text, p_scope_type text, p_scope_id uuid, p_vat_rate_bp integer, p_account_id uuid, p_vat_deductible boolean DEFAULT true)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_cur     public.ledger_account_rules;
    v_acc     public.ledger_accounts;
    v_id      uuid;
    v_balance bigint;
    v_ok      boolean;
    v_prefixes text[];
    v_pk      text;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    IF p_key IS NULL OR NOT EXISTS (SELECT 1 FROM public.ledger_rule_defaults d WHERE d.key = p_key)
       OR (p_scope_type IS NULL) <> (p_scope_id IS NULL)
       OR p_scope_type NOT IN ('expense_category', 'supplier', 'cash_register', 'item', 'expense')
       OR (p_scope_type = 'expense' AND (p_key <> 'expense_default' OR p_vat_rate_bp IS NOT NULL))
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

-- Restate 0304 so the actual posting and checks resolve the same accounting-only override.
CREATE OR REPLACE FUNCTION app._ledger_expense_rule(p_expense_id uuid) RETURNS TABLE (acc_id uuid, deductible boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e       public.expenses;
    r       public.ledger_account_rules;
    v_ded   boolean;
    v_needs boolean;
  BEGIN
    SELECT * INTO e FROM public.expenses x WHERE x.id = p_expense_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT x.* INTO r FROM public.ledger_account_rules x
     WHERE x.company_id = e.company_id AND x.key = 'expense_default' AND x.scope_type = 'expense'
       AND x.scope_id = e.id AND x.vat_rate_bp IS NULL;
    IF NOT FOUND THEN
      r := app._ledger_rule(e.company_id, 'expense_default', 'expense_category', e.category_id);
    END IF;
    v_ded := r.vat_deductible;
    IF v_ded THEN
      SELECT s.expense_vat_needs_supplier INTO v_needs FROM public.ledger_settings s WHERE s.company_id = e.company_id;
      IF coalesce(v_needs, true) THEN
        v_ded := e.supplier_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM public.suppliers su
           WHERE su.company_id = e.company_id AND su.id = e.supplier_id
             AND btrim(coalesce(su.ice, '')) <> '' AND btrim(coalesce(su.tax_id, '')) <> '');
      END IF;
    END IF;
    RETURN QUERY SELECT r.account_id, v_ded;
  END
  $$;

-- L2 DEP-02 option A. A live confirmation and every pending expense entering the books
-- require a mapped CGNC category. Existing entries and unrelated pre-start history stay as recorded.
CREATE FUNCTION app._require_expense_category_account(p_company uuid, p_category uuid, p_expense uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    -- The company-wide fallback is not a category mapping. Hold the mapping until the ledger
    -- posts so a concurrent removal cannot make the posting fall back to the default.
    PERFORM 1
      FROM public.ledger_account_rules r
      JOIN public.ledger_accounts a ON a.company_id = r.company_id AND a.id = r.account_id
     WHERE r.company_id = p_company AND r.key = 'expense_default'
       AND ((r.scope_type = 'expense' AND r.scope_id = p_expense)
         OR (r.scope_type = 'expense_category' AND r.scope_id = p_category)) AND r.vat_rate_bp IS NULL
       AND a.active AND NOT a.is_group
     FOR SHARE OF r, a;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'expense_category_account_required';
    END IF;
  END
  $$;
ALTER FUNCTION app._require_expense_category_account(uuid, uuid, uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._require_expense_category_account(uuid, uuid, uuid) FROM PUBLIC;

-- The original confirmation function and its idempotent wrapper share this transition.
CREATE FUNCTION app.tg_expense_confirmation_account() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    -- Settings -> rule -> account follows the same lock order as app.save_ledger_rule.
    SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
    IF v_live THEN
      PERFORM app._require_expense_category_account(NEW.company_id, NEW.category_id, NULL);
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_expense_confirmation_account() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_expense_confirmation_account() FROM PUBLIC;
CREATE TRIGGER expense_confirmation_account
  BEFORE UPDATE OF status ON public.expenses
  FOR EACH ROW WHEN (NEW.status = 'confirmed' AND OLD.status <> 'confirmed')
  EXECUTE FUNCTION app.tg_expense_confirmation_account();

-- First activation carries unrelated pre-start history without replaying its confirmation.
-- Resume also replays late documents dated before the books start. Events already handled by
-- the ledger retain their posting, including a prior carry-in.
CREATE FUNCTION app.tg_expense_activation_accounts() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e record;
  BEGIN
    FOR e IN
      SELECT x.id, x.category_id
        FROM public.expenses x
       WHERE x.company_id = NEW.company_id AND x.status IN ('confirmed', 'cancelled')
         AND (x.expense_date >= NEW.books_start OR OLD.books_start IS NOT NULL)
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = x.company_id AND ev.source_type = 'expense'
                            AND ev.source_id = x.id AND ev.source_event = 'confirm')
       ORDER BY x.expense_date, x.id
    LOOP
      BEGIN
        PERFORM app._require_expense_category_account(NEW.company_id, e.category_id, e.id);
      EXCEPTION WHEN raise_exception THEN
        RAISE EXCEPTION 'expense_category_account_required' USING DETAIL = e.id::text;
      END;
    END LOOP;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_expense_activation_accounts() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.tg_expense_activation_accounts() FROM PUBLIC;
CREATE TRIGGER expense_activation_accounts
  BEFORE UPDATE OF live ON public.ledger_settings
  FOR EACH ROW WHEN (NEW.live AND NOT OLD.live)
  EXECUTE FUNCTION app.tg_expense_activation_accounts();
