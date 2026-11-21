-- 0302: posting rules, frozen item nature, company settings (plan 2026-11-20, Task 3; REVIEW STOP of Block A:
-- the nature change posts money; the accountant signs the defaults).
--
-- LOCK RULE (plan): app.save_ledger_settings locks ledger_settings FOR UPDATE and takes no other business lock after it.
--
-- 1. ledger_rule_defaults (global): the default account (by code) of every rule key, [Verify] with the accountant.
--    Account numbers live in this table, in cgnc.csv / ledger_extra_accounts (0301) and nowhere in a function body.
-- 2. ledger_account_rules (company): key -> account, optionally narrowed by scope (expense category, supplier, cash
--    register, item) or by VAT rate; vat_deductible on purchase / expense rules. Seeded per company (trigger + back-fill).
--    The fixed list of keys is a CHECK. QA additions to the plan: keys customer_advances (4421) and supplier_advances
--    (3411) for the month-end move of advances; vat_lost_charge defaults to 6165 (impots et taxes indirectes, [Verify]).
-- 3. app._ledger_rule(company, key, scope_type, scope_id, rate): most specific first (scope, then rate), then the
--    company default; none -> rule_missing. app._ledger_is_control(account): true when a control key points at it
--    (stock_*, cash, cheques_in_hand, cheques_deposited, notes_deposited, customer_notes, supplier_notes, and
--    cheques_issued unless its account is also the bank account, QA T7).
-- 4. app.save_ledger_rule: ledger.setup; the default row of a key cannot be removed or blanked (invalid_event); the target
--    must be a postable, active account; a control key cannot be re-pointed while its current account has a balance
--    (account_in_use); stock keys take no item scope. A scoped rule is removed by passing a NULL account.
-- 5. app.save_ledger_account restated from 0301 (+ an account used by a rule cannot be deactivated: account_in_use).
-- 6. ledger_item_natures + app._item_nature(item): the nature of each stock item, frozen at its first use (D3).
--    app.set_item_ledger_nature_once(event, item, nature): ledger.setup (the API adds the PIN); the only way to change
--    it; posts the reclass entry (Dr new stock account / Cr old one) when the ledger is live and the item has value.
--    Both stock modes post it (QA T9): per_move = the item's stock value now; monthly = the value the books hold, i.e.
--    the item's stored movement values up to the last locked month end (up to the day before books_start when no month
--    is locked yet: that is what the opening carried in). Dated today (slides to the first open day), journal ST.
--    client_events kind ledger_item_nature.
-- 7. app.save_ledger_settings: ledger.setup; every key of D1 except live and books_start; values checked (invalid_event);
--    fiscal_start_month is locked once an entry exists; stock_posting can change freely while the ledger is off, and
--    when live only if no stock movement is dated on or after the first day of the oldest open month (QA T8)
--    (invalid_transition), so no month is ever half one way and half the other.

-- ---------------------------------------------------------------------------------------------
-- 1. Defaults
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_rule_defaults (
  key            text PRIMARY KEY,
  code           text NOT NULL CHECK (code ~ '^[0-9]{1,10}$'),
  vat_deductible boolean NOT NULL DEFAULT true,
  -- Security read M3: the account classes a key may point at (NULL = any postable account) and the partner kind the
  -- account must carry. Data, so no account number sits in a function body.
  allowed_prefixes text[],
  partner_kind     text CHECK (partner_kind IN ('customer', 'supplier'))
);
ALTER TABLE public.ledger_rule_defaults OWNER TO app_owner;
ALTER TABLE public.ledger_rule_defaults ENABLE ROW LEVEL SECURITY;

INSERT INTO public.ledger_rule_defaults (key, code) VALUES
  ('customers', '3421'), ('customer_notes', '3425'), ('customer_holdbacks', '3423'),
  ('suppliers', '4411'), ('supplier_notes', '4415'), ('supplier_accruals', '4417'),
  ('customer_advances', '4421'), ('supplier_advances', '3411'),
  ('vat_collected', '4455'), ('vat_deductible', '34552'), ('vat_deductible_assets', '34551'),
  ('vat_due', '4456'), ('vat_credit', '3456'), ('vat_withheld', '34581'), ('vat_on_advances', '34582'),
  ('vat_lost_charge', '6165'),
  ('bank', '5141'), ('cash', '5161'),
  ('cheques_in_hand', '51111'), ('cheques_deposited', '51112'), ('notes_deposited', '51132'), ('cheques_issued', '51419'),
  ('sales_goods', '7111'), ('sales_finished', '7121'), ('sales_no_item', '7124'),
  ('sales_discount_goods', '7119'), ('sales_discount_other', '7129'),
  ('purchase_discount_goods', '6119'), ('purchase_discount_materials', '6129'),
  ('purchase_goods', '6111'), ('purchase_raw', '6121'), ('purchase_consumable', '6122'), ('purchase_packaging', '6123'),
  ('purchase_no_item', '6126'),
  ('stock_goods', '3111'), ('stock_raw', '3121'), ('stock_consumable', '3122'), ('stock_packaging', '3123'), ('stock_finished', '3151'),
  ('var_goods', '6114'), ('var_raw', '61241'), ('var_consumable', '61242'), ('var_packaging', '61243'), ('var_finished', '71321'),
  ('expense_default', '61251'), ('contract_penalties', '6581'), ('holdback_other', '3497'),
  ('cash_shortage', '3497'), ('cash_surplus', '4497'), ('opening_balance', '8900'),
  ('result_profit', '1191'), ('result_loss', '1199');

UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{342}', partner_kind = 'customer' WHERE key IN ('customers', 'customer_notes', 'customer_holdbacks');
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{442}', partner_kind = 'customer' WHERE key = 'customer_advances';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{441}', partner_kind = 'supplier' WHERE key IN ('suppliers', 'supplier_notes', 'supplier_accruals');
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{341}', partner_kind = 'supplier' WHERE key = 'supplier_advances';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{516}' WHERE key = 'cash';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{514}' WHERE key IN ('bank', 'cheques_issued');
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{511}' WHERE key IN ('cheques_in_hand', 'cheques_deposited', 'notes_deposited');
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{31}' WHERE key LIKE 'stock\_%';
-- Verdict A3: variation keys take a class 6 or 7 account (stock keys a 31x stock account, above).
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{6,7}' WHERE key LIKE 'var\_%';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{34,44}' WHERE key LIKE 'vat\_%' AND key <> 'vat_lost_charge';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{6}' WHERE key = 'vat_lost_charge';
-- Integration (Task 4 / 5 verdicts): the revenue and charge keys take only the classes the checks count, so a wrong
-- mapping cannot turn a blocking check red. (The defaults table is immutable, so this is edited here, not in 0313.)
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{71}' WHERE key LIKE 'sales\_%';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{6}' WHERE key = 'contract_penalties';
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{61}'
 WHERE key IN ('purchase_goods', 'purchase_raw', 'purchase_consumable', 'purchase_packaging', 'purchase_discount_goods', 'purchase_discount_materials');
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{2,6}' WHERE key IN ('purchase_no_item', 'expense_default');
-- Speed A review: the month lock credits the opening account for opening stock, so it takes a class 8 account only (never a
-- cheque / bank account the treasury checks read).
UPDATE public.ledger_rule_defaults SET allowed_prefixes = '{8}' WHERE key = 'opening_balance';

-- Never edited after the migration (like the CGNC tables).
CREATE FUNCTION app.tg_rule_defaults_immutable() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER ledger_rule_defaults_immutable BEFORE UPDATE OR DELETE ON public.ledger_rule_defaults
  FOR EACH ROW EXECUTE FUNCTION app.tg_rule_defaults_immutable();

-- ---------------------------------------------------------------------------------------------
-- 2. Company rules
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_account_rules (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  key            text NOT NULL CHECK (key IN (
    'customers', 'customer_notes', 'customer_holdbacks', 'suppliers', 'supplier_notes', 'supplier_accruals',
    'customer_advances', 'supplier_advances',
    'vat_collected', 'vat_deductible', 'vat_deductible_assets', 'vat_due', 'vat_credit', 'vat_withheld', 'vat_on_advances',
    'vat_lost_charge', 'bank', 'cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'cheques_issued',
    'sales_goods', 'sales_finished', 'sales_no_item', 'sales_discount_goods', 'sales_discount_other',
    'purchase_discount_goods', 'purchase_discount_materials', 'purchase_goods', 'purchase_raw', 'purchase_consumable',
    'purchase_packaging', 'purchase_no_item', 'stock_goods', 'stock_raw', 'stock_consumable', 'stock_packaging',
    'stock_finished', 'var_goods', 'var_raw', 'var_consumable', 'var_packaging', 'var_finished', 'expense_default',
    'contract_penalties', 'holdback_other', 'cash_shortage', 'cash_surplus', 'opening_balance', 'result_profit', 'result_loss')),
  scope_type     text CHECK (scope_type IN ('expense_category', 'supplier', 'cash_register', 'item')),
  scope_id       uuid,
  vat_rate_bp    integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  account_id     uuid NOT NULL,
  vat_deductible boolean NOT NULL DEFAULT true,
  from_seed      boolean NOT NULL DEFAULT false,
  UNIQUE (company_id, id),
  CHECK ((scope_type IS NULL) = (scope_id IS NULL)),
  CHECK (key NOT LIKE 'stock\_%' OR scope_type IS DISTINCT FROM 'item'),
  FOREIGN KEY (company_id, account_id) REFERENCES public.ledger_accounts (company_id, id)
);
CREATE UNIQUE INDEX ledger_account_rules_uq ON public.ledger_account_rules
  (company_id, key, coalesce(scope_type, ''), coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid), coalesce(vat_rate_bp, -1));
CREATE INDEX ledger_account_rules_account_idx ON public.ledger_account_rules (company_id, account_id);

CREATE TABLE public.ledger_item_natures (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  item_id    uuid NOT NULL,
  nature     text NOT NULL CHECK (nature IN ('goods', 'raw_material', 'consumable', 'packaging', 'finished')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, item_id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id)
);

ALTER TABLE public.ledger_account_rules OWNER TO app_owner;
ALTER TABLE public.ledger_item_natures OWNER TO app_owner;
ALTER TABLE public.ledger_account_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ledger_item_natures ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_account_rules_select ON public.ledger_account_rules FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
CREATE POLICY ledger_item_natures_select ON public.ledger_item_natures FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_account_rules, public.ledger_item_natures TO app_user;

-- Rules are seeds that people edit: audit changes (not the seeding).
-- Security read H1: every write of a rule is audited, its creation too (old and new row are in the audit line); only
-- the seeding (from_seed, set by app._seed_ledger_rules, never by a caller) stays quiet.
CREATE TRIGGER audit_row_ins AFTER INSERT ON public.ledger_account_rules
  FOR EACH ROW WHEN (NOT NEW.from_seed) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.ledger_account_rules
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER UPDATE OR DELETE ON public.ledger_item_natures
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- A nature row is never deleted; it changes only inside set_item_ledger_nature_once (nature only).
CREATE FUNCTION app.tg_ledger_item_natures_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    -- Security read M6: the function sets the row id AND the current transaction id; a setting left over from
    -- another transaction does not match. A role that can UPDATE the table can also drop this trigger, so this is
    -- defence in depth, not a wall.
    IF TG_OP = 'UPDATE' AND current_setting('app.ledger_nature_set', true) = NEW.id::text || ':' || txid_current()::text
       AND (to_jsonb(OLD) - 'nature') = (to_jsonb(NEW) - 'nature') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER ledger_item_natures_guard BEFORE UPDATE OR DELETE ON public.ledger_item_natures
  FOR EACH ROW EXECUTE FUNCTION app.tg_ledger_item_natures_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. Seed, resolution, control accounts
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._seed_ledger_rules(p_company uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    INSERT INTO public.ledger_account_rules (company_id, key, account_id, vat_deductible, from_seed)
    SELECT p_company, d.key, a.id, d.vat_deductible, true
      FROM public.ledger_rule_defaults d
      JOIN public.ledger_accounts a ON a.company_id = p_company AND a.code = d.code
    ON CONFLICT DO NOTHING
  $$;

CREATE FUNCTION app.tg_company_ledger_rules() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._seed_ledger_rules(NEW.id);
    RETURN NULL;
  END
  $$;
-- Fires after company_ledger_accounts (AFTER triggers run in name order): the chart exists when it runs.
CREATE TRIGGER company_ledger_rules AFTER INSERT ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.tg_company_ledger_rules();

SELECT app._seed_ledger_rules(c.id) FROM public.companies c;

CREATE FUNCTION app._ledger_rule(p_company uuid, p_key text, p_scope_type text DEFAULT NULL, p_scope_id uuid DEFAULT NULL, p_rate integer DEFAULT NULL)
  RETURNS public.ledger_account_rules
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r public.ledger_account_rules;
  BEGIN
    SELECT x.* INTO r
      FROM public.ledger_account_rules x
     WHERE x.company_id = p_company AND x.key = p_key
       AND (x.scope_type IS NULL OR (x.scope_type = p_scope_type AND x.scope_id = p_scope_id))
       AND (x.vat_rate_bp IS NULL OR x.vat_rate_bp = p_rate)
     ORDER BY (x.scope_type IS NOT NULL) DESC, (x.vat_rate_bp IS NOT NULL) DESC
     LIMIT 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'rule_missing';
    END IF;
    RETURN r;
  END
  $$;

CREATE FUNCTION app._ledger_is_control(p_account_id uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.ledger_account_rules r
       WHERE r.account_id = p_account_id
         AND (r.key LIKE 'stock\_%' OR r.key IN ('cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'customer_notes', 'supplier_notes')
              OR (r.key = 'cheques_issued'
                  AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules b
                                   WHERE b.company_id = r.company_id AND b.key = 'bank' AND b.account_id = r.account_id)))
    )
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Saving a rule
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.save_ledger_rule(p_key text, p_scope_type text, p_scope_id uuid, p_vat_rate_bp integer, p_account_id uuid, p_vat_deductible boolean DEFAULT true)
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
       OR p_scope_type NOT IN ('expense_category', 'supplier', 'cash_register', 'item')
       OR (p_vat_rate_bp IS NOT NULL AND p_vat_rate_bp NOT BETWEEN 0 AND 10000)
       OR p_vat_deductible IS NULL
       OR (p_key LIKE 'stock\_%' AND p_scope_type = 'item')
       OR (NOT p_vat_deductible AND NOT (p_key LIKE 'purchase\_%' OR p_key = 'expense_default')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_scope_type IS NOT NULL THEN
      IF p_scope_type = 'expense_category' THEN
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

-- 0301's function, + an account used by a rule cannot be deactivated.
CREATE OR REPLACE FUNCTION app.save_ledger_account(p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_acc     public.ledger_accounts;
    v_code    text;
    v_name    text;
    v_active  boolean;
    v_parent  public.ledger_accounts;
    v_id      uuid;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(p_fields) k WHERE k NOT IN ('code', 'name', 'active')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ? 'code' THEN
      IF jsonb_typeof(p_fields -> 'code') <> 'string' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_code := p_fields ->> 'code';
      IF v_code !~ '^[0-9]{1,10}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'name' THEN
      IF jsonb_typeof(p_fields -> 'name') <> 'string' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_name := btrim(p_fields ->> 'name');
      IF length(v_name) NOT BETWEEN 1 AND 200 OR v_name ~ '[[:cntrl:]]' THEN RAISE EXCEPTION 'invalid_event'; END IF;
    END IF;
    IF p_fields ? 'active' THEN
      IF jsonb_typeof(p_fields -> 'active') <> 'boolean' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_active := (p_fields ->> 'active')::boolean;
    END IF;

    IF p_id IS NULL THEN
      IF v_code IS NULL OR v_name IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
      SELECT a.* INTO v_parent
        FROM generate_series(length(v_code) - 1, 1, -1) AS g (n)
        JOIN public.ledger_accounts a ON a.company_id = v_company AND a.code = left(v_code, g.n)
       ORDER BY g.n DESC LIMIT 1;
      IF EXISTS (SELECT 1 FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.code = v_code) THEN
        RAISE EXCEPTION 'code_taken';
      END IF;
      IF NOT FOUND OR length(v_parent.code) < 4 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.ledger_accounts (company_id, code, name, parent_id, is_group, from_template, technical, active, partner_kind)
      VALUES (v_company, v_code, v_name, v_parent.id, false, false, false, coalesce(v_active, true), v_parent.partner_kind)
      RETURNING id INTO v_id;
      RETURN v_id;
    END IF;

    SELECT * INTO v_acc FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_acc.from_template OR v_acc.technical THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF v_active IS NOT NULL AND NOT v_active AND v_acc.active
       AND EXISTS (SELECT 1 FROM public.ledger_account_rules r WHERE r.company_id = v_company AND r.account_id = v_acc.id) THEN
      RAISE EXCEPTION 'account_in_use';
    END IF;
    -- Security read L3: an account that still has a balance cannot be switched off.
    IF v_active IS NOT NULL AND NOT v_active AND v_acc.active
       AND (SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) FROM public.ledger_lines l
             WHERE l.company_id = v_company AND l.account_id = v_acc.id) <> 0 THEN
      RAISE EXCEPTION 'account_in_use';
    END IF;
    IF v_code IS NOT NULL AND v_code <> v_acc.code THEN
      IF EXISTS (SELECT 1 FROM public.ledger_lines l WHERE l.company_id = v_company AND l.account_id = v_acc.id)
         OR EXISTS (SELECT 1 FROM public.ledger_accounts c WHERE c.company_id = v_company AND c.parent_id = v_acc.id) THEN
        RAISE EXCEPTION 'account_in_use';
      END IF;
      SELECT a.* INTO v_parent FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.id = v_acc.parent_id;
      IF v_parent.id IS NULL OR left(v_code, length(v_parent.code)) <> v_parent.code OR length(v_code) = length(v_parent.code) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF EXISTS (SELECT 1 FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.code = v_code) THEN
        RAISE EXCEPTION 'code_taken';
      END IF;
    END IF;
    UPDATE public.ledger_accounts a
       SET code = coalesce(v_code, a.code), name = coalesce(v_name, a.name), active = coalesce(v_active, a.active)
     WHERE a.company_id = v_company AND a.id = p_id;
    RETURN p_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Frozen item nature
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._item_nature(p_item_id uuid) RETURNS public.ledger_item_natures
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_nature  text;
    r         public.ledger_item_natures;
  BEGIN
    SELECT i.company_id INTO v_company FROM public.items i WHERE i.id = p_item_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT n.* INTO r FROM public.ledger_item_natures n WHERE n.company_id = v_company AND n.item_id = p_item_id;
    IF FOUND THEN
      RETURN r;
    END IF;
    SELECT CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = v_company AND p.stock_item_id = p_item_id)
                THEN 'finished' ELSE s.default_item_nature END
      INTO v_nature FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF v_nature IS NULL THEN
      v_nature := 'goods';
    END IF;
    -- Two first movements at once agree: insert, then read back whatever won.
    INSERT INTO public.ledger_item_natures (company_id, item_id, nature) VALUES (v_company, p_item_id, v_nature)
    ON CONFLICT (company_id, item_id) DO NOTHING;
    SELECT n.* INTO r FROM public.ledger_item_natures n WHERE n.company_id = v_company AND n.item_id = p_item_id;
    RETURN r;
  END
  $$;

CREATE FUNCTION app._ledger_nature_key(p_prefix text, p_nature text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_prefix || CASE p_nature WHEN 'goods' THEN 'goods' WHEN 'raw_material' THEN 'raw' WHEN 'consumable' THEN 'consumable'
                                     WHEN 'packaging' THEN 'packaging' WHEN 'finished' THEN 'finished' END
  $$;

CREATE FUNCTION app.set_item_ledger_nature_once(p_event uuid, p_item_id uuid, p_nature text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    r         public.ledger_item_natures;
    v_set     public.ledger_settings;
    v_value   bigint;
    v_cutoff  date;
    v_from    uuid;
    v_to      uuid;
  BEGIN
    PERFORM app.require_permission('ledger.setup');
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_item_id, p_nature)::text);
    v := app._event_begin(p_event, 'ledger_item_nature', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_nature IS NULL OR p_nature NOT IN ('goods', 'raw_material', 'consumable', 'packaging', 'finished') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = p_item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Security read M2: FOR UPDATE (not SHARE) so the value read below cannot race a posting; _ledger_post then takes
    -- its own SHARE lock on the same row in this transaction. STEP-UP WRITE: the API op (Task 14) adds the PIN.
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company FOR UPDATE;
    -- Integration (verdict-t10): while the ledger is PAUSED (started, not live) a nature change would post nothing and the
    -- resume replay would never book the move, so it is refused until the resume.
    IF v_set.books_start IS NOT NULL AND NOT v_set.live THEN
      RAISE EXCEPTION 'ledger_not_live';
    END IF;
    r := app._item_nature(p_item_id);
    IF r.nature <> p_nature THEN
      -- value the books hold for this item
      IF v_set.live THEN
        IF v_set.stock_posting = 'per_move' THEN
          SELECT coalesce(c.total_value_centimes, 0) INTO v_value FROM public.item_costs c WHERE c.company_id = v_company AND c.item_id = p_item_id;
        ELSE
          SELECT greatest(coalesce(max(p.end_date) FILTER (WHERE p.status = 'locked'), v_set.books_start - 1), v_set.books_start - 1) INTO v_cutoff
            FROM public.fiscal_periods p WHERE p.company_id = v_company;
          SELECT coalesce(sum(m.value_centimes), 0) INTO v_value FROM public.stock_movements m
           WHERE m.company_id = v_company AND m.item_id = p_item_id AND app._casablanca_day(m.occurred_at) <= v_cutoff;
        END IF;
        v_value := coalesce(v_value, 0);
      END IF;
      PERFORM set_config('app.ledger_nature_set', r.id::text || ':' || txid_current()::text, true);
      UPDATE public.ledger_item_natures n SET nature = p_nature WHERE n.company_id = v_company AND n.id = r.id;
      PERFORM set_config('app.ledger_nature_set', '', true);
      IF v_set.live AND v_value > 0 THEN
        v_from := (app._ledger_rule(v_company, app._ledger_nature_key('stock_', r.nature))).account_id;
        v_to := (app._ledger_rule(v_company, app._ledger_nature_key('stock_', p_nature))).account_id;
        PERFORM app._ledger_post(v_company, 'ST', app.today(), app.today(), 'auto', 'ledger_item_nature', r.id, 'set:' || p_event::text,
                                 'Changement de nature de l''article', jsonb_build_array(
                                   jsonb_build_object('account_id', v_to, 'debit', v_value),
                                   jsonb_build_object('account_id', v_from, 'credit', v_value)), 'slide');
      END IF;
    END IF;
    RETURN app._event_end(p_event, 'ledger_item_nature', h, r.id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Settings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.save_ledger_settings(p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    s         public.ledger_settings;
    k         text;
    v         jsonb;
    n         bigint;
    v_from    date;
    o         public.ledger_settings;
    v_has_return boolean := false;
  BEGIN
    -- STEP-UP WRITE (Task 14: ledger.settings_save must be stepUp: true). Every change is audited with old and new row.
    PERFORM app.require_permission('ledger.setup');
    IF p_fields IS NULL OR jsonb_typeof(p_fields) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- Last lock taken by this function: the company's switch row. No other business lock follows.
    SELECT * INTO s FROM public.ledger_settings x WHERE x.company_id = v_company FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    o := s;
    -- Security read H2: once a VAT return exists the VAT settings are frozen (plan D7). TODO Task 13: vat_returns is
    -- created there (company_id column); until then the guard is dormant, and Task 13 must keep it.
    IF to_regclass('public.vat_returns') IS NOT NULL THEN
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.vat_returns WHERE company_id = $1)' INTO v_has_return USING v_company;
    END IF;
    FOR k, v IN SELECT * FROM jsonb_each(p_fields) LOOP
      CASE k
        WHEN 'fiscal_start_month' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,2}$' OR (v #>> '{}')::int NOT BETWEEN 1 AND 12 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          IF (v #>> '{}')::int <> s.fiscal_start_month AND EXISTS (SELECT 1 FROM public.ledger_entries e WHERE e.company_id = v_company) THEN
            RAISE EXCEPTION 'invalid_transition';
          END IF;
          s.fiscal_start_month := (v #>> '{}')::int;
        WHEN 'stock_posting' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('monthly', 'per_move') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          -- Verdict A4: keyed on "entries exist" (or live), not on live alone: a paused ledger cannot switch with entries booked.
          IF (v #>> '{}') <> s.stock_posting AND (s.live OR EXISTS (SELECT 1 FROM public.ledger_entries e WHERE e.company_id = v_company)) THEN
            SELECT coalesce(min(p.start_date), s.books_start) INTO v_from
              FROM public.fiscal_periods p WHERE p.company_id = v_company AND p.status = 'open';
            IF v_from IS NULL OR EXISTS (SELECT 1 FROM public.stock_movements m
                                          WHERE m.company_id = v_company AND app._casablanca_day(m.occurred_at) >= v_from) THEN
              RAISE EXCEPTION 'invalid_transition';
            END IF;
          END IF;
          s.stock_posting := v #>> '{}';
        WHEN 'vat_regime' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('encaissement', 'debit') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_regime := v #>> '{}';
        WHEN 'vat_period' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('monthly', 'quarterly') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_period := v #>> '{}';
        WHEN 'instrument_vat_date' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('cleared', 'recorded') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.instrument_vat_date := v #>> '{}';
        WHEN 'vat_prorata_bp' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,5}$' OR (v #>> '{}')::int > 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.vat_prorata_bp := (v #>> '{}')::int;
        WHEN 'advance_vat_rate_bp' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,5}$' OR (v #>> '{}')::int > 10000 THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.advance_vat_rate_bp := (v #>> '{}')::int;
        WHEN 'default_exemption_kind' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.default_exemption_kind := v #>> '{}';
        WHEN 'cash_deduction_mode' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('excess', 'all', 'off') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.cash_deduction_mode := v #>> '{}';
        WHEN 'cash_deduction_day_limit_centimes' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,15}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          n := (v #>> '{}')::bigint;
          s.cash_deduction_day_limit_centimes := n;
        WHEN 'cash_deduction_month_limit_centimes' THEN
          IF jsonb_typeof(v) <> 'number' OR (v #>> '{}') !~ '^[0-9]{1,15}$' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          n := (v #>> '{}')::bigint;
          s.cash_deduction_month_limit_centimes := n;
        WHEN 'penalty_vat_due' THEN
          IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.penalty_vat_due := (v #>> '{}')::boolean;
        WHEN 'expense_vat_needs_supplier' THEN
          IF jsonb_typeof(v) <> 'boolean' THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.expense_vat_needs_supplier := (v #>> '{}')::boolean;
        WHEN 'default_item_nature' THEN
          IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') NOT IN ('goods', 'raw_material', 'consumable', 'packaging', 'finished') THEN RAISE EXCEPTION 'invalid_event'; END IF;
          s.default_item_nature := v #>> '{}';
        ELSE
          RAISE EXCEPTION 'invalid_event';
      END CASE;
    END LOOP;
    IF v_has_return AND (s.vat_regime, s.vat_period, s.instrument_vat_date, s.vat_prorata_bp, s.advance_vat_rate_bp,
                         s.default_exemption_kind, s.cash_deduction_mode, s.cash_deduction_day_limit_centimes,
                         s.cash_deduction_month_limit_centimes, s.penalty_vat_due)
       IS DISTINCT FROM (o.vat_regime, o.vat_period, o.instrument_vat_date, o.vat_prorata_bp, o.advance_vat_rate_bp,
                         o.default_exemption_kind, o.cash_deduction_mode, o.cash_deduction_day_limit_centimes,
                         o.cash_deduction_month_limit_centimes, o.penalty_vat_due) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.ledger_settings x SET
      fiscal_start_month = s.fiscal_start_month, stock_posting = s.stock_posting, vat_regime = s.vat_regime,
      vat_period = s.vat_period, instrument_vat_date = s.instrument_vat_date, vat_prorata_bp = s.vat_prorata_bp,
      advance_vat_rate_bp = s.advance_vat_rate_bp, default_exemption_kind = s.default_exemption_kind,
      cash_deduction_mode = s.cash_deduction_mode, cash_deduction_day_limit_centimes = s.cash_deduction_day_limit_centimes,
      cash_deduction_month_limit_centimes = s.cash_deduction_month_limit_centimes, penalty_vat_due = s.penalty_vat_due,
      expense_vat_needs_supplier = s.expense_vat_needs_supplier, default_item_nature = s.default_item_nature,
      updated_at = now()
     WHERE x.company_id = v_company;
  END
  $$;

ALTER FUNCTION app.tg_ledger_item_natures_guard() OWNER TO app_owner;
ALTER FUNCTION app.tg_rule_defaults_immutable() OWNER TO app_owner;
ALTER FUNCTION app._seed_ledger_rules(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_company_ledger_rules() OWNER TO app_owner;
ALTER FUNCTION app._ledger_rule(uuid, text, text, uuid, integer) OWNER TO app_owner;
ALTER FUNCTION app._ledger_is_control(uuid) OWNER TO app_owner;
ALTER FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app.save_ledger_account(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app._item_nature(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_nature_key(text, text) OWNER TO app_owner;
ALTER FUNCTION app.set_item_ledger_nature_once(uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.save_ledger_settings(jsonb) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.tg_ledger_item_natures_guard() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_rule_defaults_immutable() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._seed_ledger_rules(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_company_ledger_rules() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_rule(uuid, text, text, uuid, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_is_control(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_ledger_account(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._item_nature(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_nature_key(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_item_ledger_nature_once(uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.save_ledger_settings(jsonb) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.save_ledger_rule(text, text, uuid, integer, uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_ledger_account(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_item_ledger_nature_once(uuid, uuid, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.save_ledger_settings(jsonb) TO app_user;
