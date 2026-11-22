-- 0234: supplier bills and expenses post themselves (plan docs/superpowers/plans/2026-11-20-plan-ledger-cgnc.md, Task 5;
-- REVIEW STOP: money).
--
-- Same pattern as 0233: AFTER trigger `ledger_post` inside the business transaction, a PURE builder
-- app._ledger_lines_<source>(id) that returns the entry as jsonb and writes no ledger row, and a thin poster
-- app._ledger_from_<source>(id) that hands it to app._ledger_post. None is granted. The trigger reads ledger_settings
-- FOR SHARE first (off -> nothing, no source-event row). LOCK RULE: nothing here locks ledger_settings or a fiscal period
-- FOR UPDATE.
--
-- What posts (D4, purchases and expenses). Date = the document's own date, late = slide (a locked month takes the entry on
-- the first open day, doc_date keeps the real date).
--   supplier bill  source `supplier_invoice`, event `confirm`, journal AC, date = invoice_date. One line per bill line:
--                  the line's account (item line: the purchase rule of the item's frozen nature, item scope honoured; line
--                  without item: the account chosen for the line in ledger_line_accounts, else the rule of the SUPPLIER,
--                  else purchase_no_item) for line total minus VAT, and the VAT on vat_deductible (vat_deductible_assets
--                  when the line's account is class 2), one VAT line per rate with its base. Cost basis `ttc`, or a line
--                  / rule that says "VAT not deductible": no VAT line, the account takes the line total. Cr suppliers =
--                  the bill total (supplier on the line).
--   credit note    the bill's accounts with the sides swapped (reason `return`, the default); reason `discount` (kept in
--                  ledger_document_options, target supplier_invoice): purchase_discount_goods for goods items,
--                  purchase_discount_materials for the others.
--   opening        journal AN, origin `opening`, late = refuse (like the sales opening: it never slides to another day):
--                  Dr opening_balance / Cr suppliers.
--   expense        source `expense`, event `confirm`: journal CS (paid from a cash box) or BQ (bank). Dr the account of the
--                  category (rule expense_default scoped by expense category, else the default row) for total minus VAT,
--                  Dr the recoverable VAT when deductible, Cr cash (the box on the line) or bank for the total. VAT is NOT
--                  deductible when the category rule says so, or when the expense has no supplier or a supplier missing
--                  its ICE or its IF (suppliers.tax_id), while ledger_settings.expense_vat_needs_supplier is on.
--   expense cancel event `cancel`, dated the Casablanca day of cancelled_at: the CONFIRM ENTRY'S OWN LINES with the sides
--                  swapped (so a rule changed since cannot make the two differ). A cancel whose confirm event never made an
--                  entry (ledger off or paused then) writes nothing and no source-event row (a replay books confirm,
--                  then cancel).
-- Amounts are the stored ones; nothing is recomputed or rounded here.
--
-- Also: ledger_line_accounts + app.set_bill_line_account_once; app.set_ledger_document_option_once restated from 0233
-- with a fourth target `supplier_invoice` (credit-note reason of a supplier credit note); app._ledger_checks_purchases
-- (rows payables, purchase_vat, and the information row expenses_on_default_account; same columns as app.ledger_checks,
-- which the lead unions later).
--
-- NOTE (integration): purchase_vat is partly circular by design (expected = booked + VAT of documents with no source-event
--   row), so it catches a missing entry, not a wrong one; the document-side totals are the payables row.
-- TODO(lead-merge): union app._ledger_checks_purchases into app.ledger_checks.
-- TODO(lead-merge): payables expects supplier payments not bounced / cancelled, except LCN still in 4415 (recorded /
--   deposited); align with Task 6's treasury rows when they are merged.

-- ---------------------------------------------------------------------------------------------
-- 1. ledger_line_accounts: the account (and VAT deductibility) chosen for one bill line without item
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ledger_line_accounts (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id               uuid NOT NULL REFERENCES public.companies (id),
  supplier_invoice_line_id uuid NOT NULL,
  account_id               uuid NOT NULL,
  vat_deductible           boolean NOT NULL DEFAULT true,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, supplier_invoice_line_id),
  FOREIGN KEY (company_id, supplier_invoice_line_id) REFERENCES public.supplier_invoice_lines (company_id, id),
  FOREIGN KEY (company_id, account_id) REFERENCES public.ledger_accounts (company_id, id)
);
ALTER TABLE public.ledger_line_accounts OWNER TO app_owner;
ALTER TABLE public.ledger_line_accounts ENABLE ROW LEVEL SECURITY;
CREATE POLICY ledger_line_accounts_select ON public.ledger_line_accounts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ledger.view')));
GRANT SELECT ON public.ledger_line_accounts TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.ledger_line_accounts
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. ledger_document_options: a fourth target, the supplier bill (credit-note reason)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.ledger_document_options'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%target_type%' LOOP
    EXECUTE format('ALTER TABLE public.ledger_document_options DROP CONSTRAINT %I', r.conname);
  END LOOP;
END
$$;
ALTER TABLE public.ledger_document_options
  ADD CONSTRAINT ledger_document_options_target_check CHECK (target_type IN ('invoice', 'invoice_line', 'payment', 'supplier_invoice'));
ALTER TABLE public.ledger_document_options
  ADD CONSTRAINT ledger_document_options_shape_check CHECK (
    CASE WHEN target_type IN ('invoice', 'supplier_invoice') THEN credit_note_reason IS NOT NULL AND exemption_kind IS NULL AND advance_vat_rate_bp IS NULL
         WHEN target_type = 'invoice_line' THEN exemption_kind IS NOT NULL AND credit_note_reason IS NULL AND advance_vat_rate_bp IS NULL
         ELSE advance_vat_rate_bp IS NOT NULL AND credit_note_reason IS NULL AND exemption_kind IS NULL
    END);

-- 0233's function, + target `supplier_invoice` (option credit_note_reason; a draft supplier credit note; right purchases.post).
CREATE OR REPLACE FUNCTION app.set_ledger_document_option_once(p_event uuid, p_target_type text, p_target_id uuid, p_option text, p_value text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    v_right   text;
    inv       public.invoices;
    sinv      public.supplier_invoices;
    ln        public.invoice_lines;
    pay       public.payments;
    v_rate    integer;
    v_id      uuid;
  BEGIN
    IF p_target_type IS NULL OR p_option IS NULL OR p_value IS NULL
       OR NOT ((p_target_type = 'invoice' AND p_option = 'credit_note_reason')
            OR (p_target_type = 'supplier_invoice' AND p_option = 'credit_note_reason')
            OR (p_target_type = 'invoice_line' AND p_option = 'exemption_kind')
            OR (p_target_type = 'payment' AND p_option = 'advance_vat_rate_bp')) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_right := CASE p_target_type WHEN 'payment' THEN 'payments.record' WHEN 'supplier_invoice' THEN 'purchases.post' ELSE 'sales.manage' END;
    IF NOT (app.has_permission('ledger.setup') OR app.has_permission(v_right)) THEN
      PERFORM app.require_permission('ledger.setup');
    END IF;
    v_company := app.current_company_id();
    h := md5(jsonb_build_array(p_target_type, p_target_id, p_option, p_value)::text);
    v := app._event_begin(p_event, 'ledger_document_option', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    IF p_target_type = 'invoice' THEN
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = p_target_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF inv.kind <> 'credit_note' OR p_value NOT IN ('return', 'discount') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF inv.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, credit_note_reason)
      VALUES (v_company, 'invoice', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'supplier_invoice' THEN
      SELECT * INTO sinv FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_target_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF sinv.kind <> 'credit_note' OR p_value NOT IN ('return', 'discount') THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF sinv.status::text NOT IN ('proposed', 'needs_check') THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, credit_note_reason)
      VALUES (v_company, 'supplier_invoice', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET credit_note_reason = EXCLUDED.credit_note_reason
      RETURNING id INTO v_id;
    ELSIF p_target_type = 'invoice_line' THEN
      SELECT * INTO ln FROM public.invoice_lines x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF p_value NOT IN ('art92_with_deduction', 'art94_suspension', 'art91_without_deduction', 'out_of_scope') OR ln.vat_rate_bp <> 0 THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT * INTO inv FROM public.invoices x WHERE x.company_id = v_company AND x.id = ln.invoice_id FOR UPDATE;
      IF inv.status <> 'draft' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, exemption_kind)
      VALUES (v_company, 'invoice_line', p_target_id, p_value)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET exemption_kind = EXCLUDED.exemption_kind
      RETURNING id INTO v_id;
    ELSE
      SELECT * INTO pay FROM public.payments x WHERE x.company_id = v_company AND x.id = p_target_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF pay.direction <> 'in' OR p_value !~ '^[0-9]{1,5}$' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      -- Security read M1 / verdict F1 (Task 4): frozen once the payment is bounced / cancelled. No lock on ledger rows.
      IF pay.status IN ('bounced', 'cancelled') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      v_rate := p_value::integer;
      IF NOT EXISTS (SELECT 1 FROM public.vat_rates r WHERE r.company_id = v_company AND r.rate_bp = v_rate AND r.active) THEN
        RAISE EXCEPTION 'invalid_rate';
      END IF;
      -- TODO(Task 13): document_linked once a declared VAT return has counted this payment.
      INSERT INTO public.ledger_document_options (company_id, target_type, target_id, advance_vat_rate_bp)
      VALUES (v_company, 'payment', p_target_id, v_rate)
      ON CONFLICT (company_id, target_type, target_id) DO UPDATE SET advance_vat_rate_bp = EXCLUDED.advance_vat_rate_bp
      RETURNING id INTO v_id;
    END IF;
    RETURN app._event_end(p_event, 'ledger_document_option', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Choosing the account of a bill line without item
-- ---------------------------------------------------------------------------------------------

-- ledger.setup OR purchases.post. Only while the bill is not confirmed; the line must have no item; the account is
-- postable and of class 2 (equipment) or 6 (charges).
CREATE FUNCTION app.set_bill_line_account_once(p_event uuid, p_line_id uuid, p_account_id uuid, p_vat_deductible boolean) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    h         text;
    v         uuid;
    ln        public.supplier_invoice_lines;
    s         public.supplier_invoices;
    acc       public.ledger_accounts;
    v_id      uuid;
  BEGIN
    IF NOT (app.has_permission('ledger.setup') OR app.has_permission('purchases.post')) THEN
      PERFORM app.require_permission('ledger.setup');
    END IF;
    v_company := app.current_company_id();
    IF p_line_id IS NULL OR p_account_id IS NULL OR p_vat_deductible IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    h := md5(jsonb_build_array(p_line_id, p_account_id, p_vat_deductible)::text);
    v := app._event_begin(p_event, 'ledger_bill_line_account', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO ln FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.id = p_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = ln.supplier_invoice_id FOR UPDATE;
    SELECT * INTO acc FROM public.ledger_accounts a WHERE a.company_id = v_company AND a.id = p_account_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status::text NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF ln.item_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF acc.is_group OR NOT acc.active THEN
      RAISE EXCEPTION 'account_not_postable';
    END IF;
    IF left(acc.code, 1) NOT IN ('2', '6') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.ledger_line_accounts (company_id, supplier_invoice_line_id, account_id, vat_deductible)
    VALUES (v_company, p_line_id, p_account_id, p_vat_deductible)
    ON CONFLICT (company_id, supplier_invoice_line_id)
      DO UPDATE SET account_id = EXCLUDED.account_id, vat_deductible = EXCLUDED.vat_deductible
    RETURNING id INTO v_id;
    RETURN app._event_end(p_event, 'ledger_bill_line_account', h, v_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Shared resolvers (read-only; the builders and the checks use the same ones)
-- ---------------------------------------------------------------------------------------------

-- The nature of an item as the ledger would freeze it, WITHOUT writing it (the checks never create rows).
CREATE FUNCTION app._ledger_item_nature_peek(p_item_id uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(
      (SELECT n.nature FROM public.ledger_item_natures n WHERE n.item_id = p_item_id),
      (SELECT CASE WHEN EXISTS (SELECT 1 FROM public.products p WHERE p.company_id = i.company_id AND p.stock_item_id = i.id)
                   THEN 'finished' ELSE s.default_item_nature END
         FROM public.items i JOIN public.ledger_settings s ON s.company_id = i.company_id
        WHERE i.id = p_item_id),
      'goods')
  $$;

-- Account and VAT deductibility of one supplier-bill line.
CREATE FUNCTION app._ledger_bill_line_rule(p_line_id uuid) RETURNS TABLE (acc_id uuid, deductible boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    l       public.supplier_invoice_lines;
    s       public.supplier_invoices;
    r       public.ledger_account_rules;
    la      public.ledger_line_accounts;
    v_key   text;
  BEGIN
    SELECT * INTO l FROM public.supplier_invoice_lines x WHERE x.id = p_line_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = l.company_id AND x.id = l.supplier_invoice_id;
    IF l.item_id IS NOT NULL THEN
      v_key := CASE app._ledger_item_nature_peek(l.item_id)
                 WHEN 'raw_material' THEN 'purchase_raw' WHEN 'consumable' THEN 'purchase_consumable'
                 WHEN 'packaging' THEN 'purchase_packaging' ELSE 'purchase_goods' END;
      r := app._ledger_rule(s.company_id, v_key, 'item', l.item_id);
      RETURN QUERY SELECT r.account_id, r.vat_deductible;
      RETURN;
    END IF;
    SELECT x.* INTO la FROM public.ledger_line_accounts x WHERE x.company_id = s.company_id AND x.supplier_invoice_line_id = l.id;
    IF FOUND THEN
      RETURN QUERY SELECT la.account_id, la.vat_deductible;
      RETURN;
    END IF;
    r := app._ledger_rule(s.company_id, 'purchase_no_item', 'supplier', s.supplier_id);
    RETURN QUERY SELECT r.account_id, r.vat_deductible;
  END
  $$;

-- Account and effective VAT deductibility of one expense: the category's rule, and the supplier condition
-- (ledger_settings.expense_vat_needs_supplier: a supplier with its ICE and its IF).
CREATE FUNCTION app._ledger_expense_rule(p_expense_id uuid) RETURNS TABLE (acc_id uuid, deductible boolean)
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
    r := app._ledger_rule(e.company_id, 'expense_default', 'expense_category', e.category_id);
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

-- ---------------------------------------------------------------------------------------------
-- 5. Builders: supplier bills, credit notes, openings
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ledger_lines_supplier_invoice(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s        public.supplier_invoices;
    l        record;
    v_ht     boolean;
    v_sup    uuid;
    v_open   uuid;
    v_reason text;
    v_swap   boolean;
    v_p      text;    -- side of the supplier line
    v_o      text;    -- side of the charge and VAT lines
    v_lines  jsonb := '[]'::jsonb;
    v_acc    uuid;
    v_ded    boolean;
    v_class2 boolean;
    v_vatacc uuid;
    v_base   bigint;
    v_goods  boolean;
    v_label  text;
  BEGIN
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.id = p_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_sup := (app._ledger_rule(s.company_id, 'suppliers')).account_id;

    IF s.kind = 'opening' THEN
      v_open := (app._ledger_rule(s.company_id, 'opening_balance')).account_id;
      RETURN jsonb_build_object(
        'journal', 'AN', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'opening', 'late', 'refuse',
        'label', 'Solde fournisseur d''ouverture',
        'lines', jsonb_build_array(
          jsonb_build_object('account_id', v_open, 'debit', s.total_centimes, 'label', 'Solde d''ouverture'),
          jsonb_build_object('account_id', v_sup, 'credit', s.total_centimes, 'supplier_id', s.supplier_id, 'label', 'Solde d''ouverture')));
    END IF;

    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = s.company_id;
    v_swap := s.kind = 'credit_note';
    v_p := CASE WHEN v_swap THEN 'debit' ELSE 'credit' END;
    v_o := CASE WHEN v_swap THEN 'credit' ELSE 'debit' END;
    v_reason := 'return';
    IF v_swap THEN
      SELECT o.credit_note_reason INTO v_reason FROM public.ledger_document_options o
       WHERE o.company_id = s.company_id AND o.target_type = 'supplier_invoice' AND o.target_id = s.id;
      v_reason := coalesce(v_reason, 'return');
    END IF;
    v_label := CASE WHEN v_swap THEN 'Avoir fournisseur ' ELSE 'Facture fournisseur ' END || coalesce(s.supplier_ref, '');

    v_lines := v_lines || jsonb_build_array(jsonb_build_object('account_id', v_sup, v_p, s.total_centimes, 'supplier_id', s.supplier_id, 'label', v_label));

    FOR l IN SELECT x.id, x.item_id, x.line_total_centimes AS total, x.vat_centimes AS vat, x.vat_rate_bp AS rate, x.project_id
               FROM public.supplier_invoice_lines x WHERE x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      IF l.item_id IS NOT NULL THEN
        PERFORM app._item_nature(l.item_id);   -- freezes the nature (plan D3), like the sales builder
      END IF;
      SELECT g.acc_id, g.deductible INTO v_acc, v_ded FROM app._ledger_bill_line_rule(l.id) g;
      SELECT left(a.code, 1) = '2' INTO v_class2 FROM public.ledger_accounts a WHERE a.company_id = s.company_id AND a.id = v_acc;
      IF v_swap AND v_reason = 'discount' THEN
        v_goods := l.item_id IS NOT NULL AND app._ledger_item_nature_peek(l.item_id) IN ('goods', 'finished');
        v_acc := (app._ledger_rule(s.company_id, CASE WHEN v_goods THEN 'purchase_discount_goods' ELSE 'purchase_discount_materials' END)).account_id;
      END IF;
      IF v_ht AND v_ded AND l.vat > 0 THEN
        v_base := l.total - l.vat;
        v_vatacc := (app._ledger_rule(s.company_id, CASE WHEN v_class2 THEN 'vat_deductible_assets' ELSE 'vat_deductible' END, NULL, NULL, l.rate)).account_id;
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, v_base, 'project_id', l.project_id, 'label', v_label),
          jsonb_build_object('account_id', v_vatacc, v_o, l.vat, 'vat_rate_bp', l.rate, 'vat_base', v_base, 'label', 'TVA récupérable'));
      ELSE
        v_lines := v_lines || jsonb_build_array(
          jsonb_build_object('account_id', v_acc, v_o, l.total, 'project_id', l.project_id, 'label', v_label));
      END IF;
    END LOOP;

    RETURN jsonb_build_object('journal', 'AC', 'date', s.invoice_date, 'doc_date', s.invoice_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

CREATE FUNCTION app._ledger_from_supplier_invoice(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT s.company_id INTO v_company FROM public.supplier_invoices s WHERE s.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_supplier_invoice(p_id);
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'supplier_invoice', p_id, 'confirm', v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_supplier_invoices_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live boolean;
  BEGIN
    IF NEW.status::text = 'confirmed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'confirmed') THEN
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF coalesce(v_live, false) THEN
        PERFORM app._ledger_from_supplier_invoice(NEW.id);
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT OR UPDATE OF status ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_supplier_invoices_ledger_post();

-- ---------------------------------------------------------------------------------------------
-- 6. Builders: expenses (confirm and cancel)
-- ---------------------------------------------------------------------------------------------

-- p_event 'confirm' or 'cancel'. Returns NULL for a cancel whose confirm never made an entry.
CREATE FUNCTION app._ledger_lines_expense(p_id uuid, p_event text) RETURNS jsonb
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
      IF v_entry IS NULL THEN
        RETURN NULL;
      END IF;
      v_day := app._casablanca_day(e.cancelled_at);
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
      v_pay := (app._ledger_rule(e.company_id, 'bank')).account_id;
      v_journal := 'BQ';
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
      jsonb_build_object('account_id', v_pay, 'credit', e.total_centimes, 'cash_register_id', e.cash_register_id, 'label', v_label));

    RETURN jsonb_build_object('journal', v_journal, 'date', e.expense_date, 'doc_date', e.expense_date, 'origin', 'auto', 'late', 'slide',
                              'label', v_label, 'lines', v_lines);
  END
  $$;

CREATE FUNCTION app._ledger_from_expense(p_id uuid, p_event text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v         jsonb;
  BEGIN
    SELECT x.company_id INTO v_company FROM public.expenses x WHERE x.id = p_id;
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app._ledger_lines_expense(p_id, p_event);
    IF v IS NULL THEN
      -- A cancel whose confirm never made an entry (ledger off or paused then): nothing to reverse, and NO source-event
      -- row, so the event stays "unhandled" and a later replay (confirm first, then cancel) still books both.
      RETURN NULL;
    END IF;
    RETURN app._ledger_post(v_company, v ->> 'journal', (v ->> 'date')::date, (v ->> 'doc_date')::date, v ->> 'origin',
                            'expense', p_id, p_event, v ->> 'label', v -> 'lines', v ->> 'late');
  END
  $$;

CREATE FUNCTION app.tg_expenses_ledger_post() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_live  boolean;
    v_event text;
  BEGIN
    IF NEW.status::text = 'confirmed' AND (TG_OP = 'INSERT' OR OLD.status::text IS DISTINCT FROM 'confirmed') THEN
      v_event := 'confirm';
    ELSIF NEW.status::text = 'cancelled' AND TG_OP = 'UPDATE' AND OLD.status::text = 'confirmed' THEN
      v_event := 'cancel';
    END IF;
    IF v_event IS NOT NULL THEN
      SELECT s.live INTO v_live FROM public.ledger_settings s WHERE s.company_id = NEW.company_id FOR SHARE;
      IF coalesce(v_live, false) THEN
        PERFORM app._ledger_from_expense(NEW.id, v_event);
      END IF;
    END IF;
    RETURN NULL;
  END
  $$;
CREATE TRIGGER ledger_post AFTER INSERT OR UPDATE OF status ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.tg_expenses_ledger_post();

-- ---------------------------------------------------------------------------------------------
-- 7. Checks of this area (the lead unions this into app.ledger_checks)
-- ---------------------------------------------------------------------------------------------

-- Same columns as app.ledger_checks. diff = actual - expected. Nothing for a company whose ledger is off.
--   payables  supplier partner accounts together (credit - debit) vs confirmed bills - credit notes + openings - supplier
--             payments + manual partner lines; accrual lines counted on both sides.
--   purchase_vat  deductible VAT lines (accounts of the VAT rules) of entries made by bills and expenses only, from
--             books_start, vs those lines + the deductible VAT of documents whose event has no source-event row (cost
--             basis ht). So a missing entry shows, a rule changed after posting does not.
--   expenses_on_default_account  information (never blocking, diff 0): confirmed expenses whose category has no rule.
CREATE FUNCTION app._ledger_checks_purchases(p_as_of date DEFAULT NULL)
  RETURNS TABLE (code text, label text, expected_centimes bigint, actual_centimes bigint, diff_centimes bigint, blocking boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
    v_set     public.ledger_settings;
    v_start   date;
    v_ht      boolean;
    v_exp     bigint;
    v_act     bigint;
    v_manual  bigint;
    v_accrual bigint;
    v_n       bigint;
    v_missing bigint := 0;
  BEGIN
    PERFORM app.require_permission('ledger.view');
    SELECT * INTO v_set FROM public.ledger_settings s WHERE s.company_id = v_company;
    IF NOT FOUND OR NOT v_set.live THEN
      RETURN;
    END IF;
    v_start := coalesce(v_set.books_start, date '0001-01-01');
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    -- Payables.
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'manual'), 0),
           coalesce(sum(l.credit_centimes - l.debit_centimes) FILTER (WHERE e.origin = 'accrual'), 0)
      INTO v_manual, v_accrual
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin IN ('manual', 'accrual')
      JOIN public.ledger_accounts a ON a.company_id = l.company_id AND a.id = l.account_id AND a.partner_kind = 'supplier'
     WHERE l.company_id = v_company AND (p_as_of IS NULL OR l.entry_date <= p_as_of);
    SELECT
      coalesce((SELECT sum(CASE WHEN s.kind = 'credit_note' THEN -s.total_centimes ELSE s.total_centimes END)
                  FROM public.supplier_invoices s
                 WHERE s.company_id = v_company AND s.status = 'confirmed' AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)), 0)
      - coalesce((SELECT sum(p.amount_centimes)
                    FROM public.payments p
                   WHERE p.company_id = v_company AND p.direction = 'out' AND p.status NOT IN ('bounced', 'cancelled')
                     AND NOT (p.method = 'lcn' AND p.status IN ('recorded', 'deposited'))
                     AND (p_as_of IS NULL OR p.paid_on <= p_as_of)), 0)
      + v_manual + v_accrual
      INTO v_exp;
    RETURN QUERY SELECT 'payables'::text, 'Fournisseurs : écritures = factures, avoirs, règlements'::text, v_exp, v_act, v_act - v_exp, true;

    -- Deductible VAT of bills and expenses.
    SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0) INTO v_act
      FROM public.ledger_lines l
      JOIN public.ledger_entries e ON e.company_id = l.company_id AND e.id = l.entry_id AND e.origin = 'auto'
                                  AND e.source_type IN ('supplier_invoice', 'expense')
     WHERE l.company_id = v_company
       AND l.account_id IN (SELECT r.account_id FROM public.ledger_account_rules r
                             WHERE r.company_id = v_company AND r.key IN ('vat_deductible', 'vat_deductible_assets'))
       AND e.doc_date >= v_start AND (p_as_of IS NULL OR e.doc_date <= p_as_of);
    -- Expected = what is booked + the deductible VAT of documents whose event was never handled (no source-event row):
    -- a rule, a supplier's IF or a setting changed after posting never makes this row differ, a missing entry does.
    v_exp := v_act;
    IF v_ht THEN
      SELECT coalesce(sum(CASE WHEN s.kind = 'credit_note' THEN -x.vat_centimes ELSE x.vat_centimes END), 0) INTO v_missing
        FROM public.supplier_invoices s
        JOIN public.supplier_invoice_lines x ON x.company_id = s.company_id AND x.supplier_invoice_id = s.id
        CROSS JOIN LATERAL app._ledger_bill_line_rule(x.id) g
       WHERE s.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
         AND s.invoice_date >= v_start AND (p_as_of IS NULL OR s.invoice_date <= p_as_of)
         AND g.deductible
         AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                          WHERE ev.company_id = s.company_id AND ev.source_type = 'supplier_invoice' AND ev.source_id = s.id AND ev.source_event = 'confirm');
      v_missing := v_missing
        + coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text IN ('confirmed', 'cancelled') AND g.deductible
                       AND x.expense_date >= v_start AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'confirm')), 0)
        - coalesce((SELECT sum(x.vat_centimes)
                      FROM public.expenses x CROSS JOIN LATERAL app._ledger_expense_rule(x.id) g
                     WHERE x.company_id = v_company AND x.status::text = 'cancelled' AND g.deductible
                       AND x.expense_date >= v_start
                       AND app._casablanca_day(x.cancelled_at) >= v_start
                       AND (p_as_of IS NULL OR app._casablanca_day(x.cancelled_at) <= p_as_of)
                       AND NOT EXISTS (SELECT 1 FROM public.ledger_source_events ev
                                        WHERE ev.company_id = x.company_id AND ev.source_type = 'expense' AND ev.source_id = x.id AND ev.source_event = 'cancel')), 0);
      v_exp := v_exp + v_missing;
    END IF;
    RETURN QUERY SELECT 'purchase_vat'::text, 'TVA récupérable : écritures = factures et dépenses'::text, v_exp, v_act, v_act - v_exp, true;

    -- Information: expenses booked on the default account because their category is not mapped yet.
    SELECT count(*) INTO v_n
      FROM public.expenses x
     WHERE x.company_id = v_company AND x.status::text = 'confirmed' AND x.expense_date >= v_start
       AND (p_as_of IS NULL OR x.expense_date <= p_as_of)
       AND NOT EXISTS (SELECT 1 FROM public.ledger_account_rules r
                        WHERE r.company_id = x.company_id AND r.key = 'expense_default'
                          AND r.scope_type = 'expense_category' AND r.scope_id = x.category_id);
    RETURN QUERY SELECT 'expenses_on_default_account'::text, 'Dépenses sur le compte par défaut (catégorie non reliée)'::text, v_n, v_n, 0::bigint, false;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.set_ledger_document_option_once(uuid, text, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.set_bill_line_account_once(uuid, uuid, uuid, boolean) OWNER TO app_owner;
ALTER FUNCTION app._ledger_item_nature_peek(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_bill_line_rule(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_expense_rule(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_supplier_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_supplier_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app.tg_supplier_invoices_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app._ledger_lines_expense(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._ledger_from_expense(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.tg_expenses_ledger_post() OWNER TO app_owner;
ALTER FUNCTION app._ledger_checks_purchases(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.set_bill_line_account_once(uuid, uuid, uuid, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_item_nature_peek(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_bill_line_rule(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_expense_rule(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_supplier_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_supplier_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_supplier_invoices_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_lines_expense(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_from_expense(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.tg_expenses_ledger_post() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._ledger_checks_purchases(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.set_bill_line_account_once(uuid, uuid, uuid, boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app._ledger_checks_purchases(date) TO app_user;
