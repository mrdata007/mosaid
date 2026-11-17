-- 0034: expenses by photo, other project costs, monthly TVA summary (Plan 3 Task 13, design D2, D7).
-- The plan calls this file 0031; the lead fixed the number at 0034.
--
-- 1. expense_categories (name, icon — picked by picture): read by every member; written (INSERT /
--    UPDATE through RLS) with expenses.confirm. Audited.
-- 2. expenses: proposed / needs_check -> confirmed / rejected (app.proposal_doc_status of 0026). An
--    expense is paid on the spot, from a cash register or the bank; an unpaid bill is a supplier
--    invoice. Amounts: the TTC total and the VAT amount AS PRINTED (never recomputed); vat_rate_bp
--    is only an optional label for the TVA summary. Numbered at confirmation (series 'expense', year
--    of the expense date). SELECT policy expenses.view. Confirmed / rejected rows immutable for every
--    role except project_id (app.tg_posted_immutable). In COST_TABLES (project_id -> projects).
--    * app.propose_expense (expenses.draft, shop-safe): photo required, client_event_id required,
--      idempotent on it; p_fields keys total_centimes, vat_centimes, vat_rate_bp, expense_date,
--      category_id, supplier_id, paid_from, cash_register_id, project_id (an unknown key or a non-
--      object -> invalid_event). Never fails on CONTENT: a value of the wrong type -> NULL +
--      'unreadable'; amounts below 0 or VAT above total -> NULL + 'invalid_amount'; a rate outside
--      0..10000 or paid_from not cash / bank -> 'unreadable'; a future date -> 'invalid_date'; an id
--      not of the company -> 'unknown_category' / 'unknown_supplier' / 'unknown_register' /
--      'unknown_project' (first reason kept, status needs_check). What was sent is kept in `sent`.
--      Moves no cash. The drafting role cannot read it back. One AI proposal, one document
--      (document_linked).
--    * app.confirm_expense (expenses.confirm): p_fields (same keys, strict: wrong type ->
--      invalid_event) override the proposal; then total > 0 and 0 <= VAT <= total (invalid_amount),
--      rate 0..10000 (invalid_rate), date set and not in the future (invalid_date), paid_from cash
--      (with a register) or bank (without one) (invalid_event), category / supplier / register of
--      the company (not_found), project open (project_closed); number; cash -> cash ledger
--      ('expense', -total; insufficient_cash). The AI proposal becomes confirmed.
--      app.reject_expense (expenses.confirm). Not a proposal any more -> already_decided.
-- 3. app.assign_cost_to_project accepts 'expense' (a confirmed expense; else invalid_transition).
-- 4. app.project_actuals restated: other_centimes = confirmed supplier-invoice lines without an item
--    on the project (invoices +, credit notes -) + confirmed expenses on the project, each on the
--    company basis (TTC, or TTC - VAT under 'ht'); total and margin follow (D2).
-- 5. TVA summary — two NEUTRAL tables, no regime encoded. Which one is declared, and when purchase
--    VAT is deductible, is [Verify with the accountant]. vat.view.
--    * app.vat_summary(year, month), by document date: collected = posted invoices and credit notes
--      (credit notes negative) per line rate; deductible = confirmed supplier invoices, supplier
--      credit notes (negative) and expenses per printed rate (NULL when not known); base = TTC -
--      VAT. Opening balances excluded. Rows ordered by side, source, rate.
--    * app.vat_settled_summary(year, month), by the day money really moved: allocations of cleared
--      payments (cash / transfer: paid_on; cheque / LCN: status_changed_on of 'cleared'); VAT share
--      of an allocation = round(allocation x document VAT / document total) on the document net of
--      its credit notes; the allocation that finishes the document takes the remainder (allocations
--      ordered by that day, then recording time). Expenses on their date (deductible). Opening
--      balances carry no VAT and are left out. VAT rounding of these shares is [Verify].
-- 6. Permissions expenses.draft (shop-safe: admin, office, driver), expenses.view, expenses.confirm,
--    vat.view (admin). Audit on expenses and expense_categories.
--
-- Lock order: expense row -> project (share) -> counter -> cash register.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('expenses.draft',   '{}', true),
  ('expenses.view',    '{}', false),
  ('expenses.confirm', '{expenses.view}', false),
  ('vat.view',         '{sales.view,purchases.view,expenses.view}', false);

-- Expenses and the VAT sheet sit on admin; office and driver send expense photos
-- [DECISIONS 2026-11-17 defaults].
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',  'expenses.draft'),
  ('admin',  'expenses.view'),
  ('admin',  'expenses.confirm'),
  ('admin',  'vat.view'),
  ('office', 'expenses.draft'),
  ('driver', 'expenses.draft');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.expense_categories (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  name       text NOT NULL CHECK (btrim(name) <> ''),
  icon       text NOT NULL CHECK (btrim(icon) <> ''),
  active     boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, id)
);
ALTER TABLE public.expense_categories OWNER TO app_owner;
ALTER TABLE public.expense_categories ENABLE ROW LEVEL SECURITY;
CREATE POLICY expense_categories_select ON public.expense_categories FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
CREATE POLICY expense_categories_insert ON public.expense_categories FOR INSERT TO app_user
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('expenses.confirm')));
CREATE POLICY expense_categories_update ON public.expense_categories FOR UPDATE TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('expenses.confirm')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('expenses.confirm')));
GRANT SELECT ON public.expense_categories TO app_user;
GRANT INSERT (company_id, name, icon, active) ON public.expense_categories TO app_user;
GRANT UPDATE (name, icon, active) ON public.expense_categories TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.expense_categories
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE TABLE public.expenses (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  client_event_id  uuid NOT NULL,
  number           integer CHECK (number >= 1),
  year             integer,
  status           app.proposal_doc_status NOT NULL DEFAULT 'proposed',
  check_reason     text,
  photo_path       text NOT NULL CHECK (btrim(photo_path) <> ''),
  ai_proposal_id   uuid,
  sent             jsonb NOT NULL DEFAULT '{}',
  category_id      uuid,
  supplier_id      uuid,
  expense_date     date,
  total_centimes   bigint CHECK (total_centimes >= 0),
  vat_centimes     bigint CHECK (vat_centimes >= 0),
  vat_rate_bp      integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  paid_from        text CHECK (paid_from IN ('cash', 'bank')),
  cash_register_id uuid,
  project_id       uuid,
  proposed_by      uuid NOT NULL,
  proposed_at      timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid,
  decided_at       timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  UNIQUE (company_id, year, number),
  CHECK (vat_centimes <= total_centimes),
  CHECK ((status = 'needs_check') = (check_reason IS NOT NULL)),
  CHECK ((status IN ('confirmed', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((status = 'confirmed') = (number IS NOT NULL)),
  CHECK (cash_register_id IS NULL OR paid_from = 'cash'),
  CHECK (status <> 'confirmed' OR (total_centimes > 0 AND vat_centimes IS NOT NULL AND expense_date IS NOT NULL
                                   AND paid_from IS NOT NULL AND (paid_from = 'bank' OR cash_register_id IS NOT NULL))),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, category_id) REFERENCES public.expense_categories (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, proposed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX expenses_ai_proposal_uq ON public.expenses (company_id, ai_proposal_id) WHERE ai_proposal_id IS NOT NULL;
CREATE INDEX expenses_project_idx ON public.expenses (company_id, project_id) WHERE project_id IS NOT NULL;
CREATE INDEX expenses_date_idx ON public.expenses (company_id, expense_date) WHERE status = 'confirmed';
ALTER TABLE public.expenses OWNER TO app_owner;

CREATE TRIGGER expenses_immutable BEFORE UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check', 'project_id');

ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
CREATE POLICY expenses_select ON public.expenses FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('expenses.view')));
GRANT SELECT ON public.expenses TO app_user;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 3. Proposal, confirmation, rejection
-- ---------------------------------------------------------------------------------------------

-- expenses.draft (shop-safe). See the header (2).
CREATE FUNCTION app.propose_expense(p_client_event_id uuid, p_photo_path text, p_ai_proposal_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_reason text;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_date date;
    v_category uuid;
    v_supplier uuid;
    v_paid text;
    v_register uuid;
    v_project uuid;
  BEGIN
    PERFORM app.require_permission('expenses.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT e.id INTO v_id FROM public.expenses e WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    IF p_photo_path IS NULL OR btrim(p_photo_path) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    p_fields := coalesce(p_fields, '{}'::jsonb);
    PERFORM app._json_keys(p_fields, ARRAY['total_centimes', 'vat_centimes', 'vat_rate_bp', 'expense_date', 'category_id',
                                           'supplier_id', 'paid_from', 'cash_register_id', 'project_id']);
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id)
         OR EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id)
         OR EXISTS (SELECT 1 FROM public.material_usages u WHERE u.company_id = v_company AND u.ai_proposal_id = p_ai_proposal_id)
         OR EXISTS (SELECT 1 FROM public.payments x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;

    -- Each value read on its own: a wrong type is content (unreadable), never an error.
    BEGIN v_total := app._j_bigint(p_fields, 'total_centimes');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_vat := app._j_bigint(p_fields, 'vat_centimes');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_rate := app._j_int(p_fields, 'vat_rate_bp');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_date := app._j_date(p_fields, 'expense_date');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_category := app._j_uuid(p_fields, 'category_id');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_supplier := app._j_uuid(p_fields, 'supplier_id');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_paid := app._j_text(p_fields, 'paid_from');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_register := app._j_uuid(p_fields, 'cash_register_id');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;
    BEGIN v_project := app._j_uuid(p_fields, 'project_id');
    EXCEPTION WHEN raise_exception THEN v_reason := coalesce(v_reason, 'unreadable'); END;

    IF v_rate IS NOT NULL AND v_rate NOT BETWEEN 0 AND 10000 THEN
      v_rate := NULL;
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;
    IF v_paid IS NOT NULL AND v_paid NOT IN ('cash', 'bank') THEN
      v_paid := NULL;
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;
    IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
       OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
      v_total := NULL;
      v_vat := NULL;
      v_reason := coalesce(v_reason, 'invalid_amount');
    END IF;
    IF v_date IS NOT NULL AND v_date > app.today() THEN
      v_date := NULL;
      v_reason := coalesce(v_reason, 'invalid_date');
    END IF;
    IF v_category IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.expense_categories x WHERE x.company_id = v_company AND x.id = v_category) THEN
      v_category := NULL;
      v_reason := coalesce(v_reason, 'unknown_category');
    END IF;
    IF v_supplier IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = v_supplier) THEN
      v_supplier := NULL;
      v_reason := coalesce(v_reason, 'unknown_supplier');
    END IF;
    IF v_register IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.cash_registers x WHERE x.company_id = v_company AND x.id = v_register) THEN
      v_register := NULL;
      v_reason := coalesce(v_reason, 'unknown_register');
    END IF;
    IF v_register IS NOT NULL AND v_paid IS DISTINCT FROM 'cash' THEN
      -- A register only goes with cash; keep the paid_from read, drop the register.
      v_register := NULL;
      v_reason := coalesce(v_reason, 'unreadable');
    END IF;
    IF v_project IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.projects x WHERE x.company_id = v_company AND x.id = v_project) THEN
      v_project := NULL;
      v_reason := coalesce(v_reason, 'unknown_project');
    END IF;

    INSERT INTO public.expenses (company_id, client_event_id, status, check_reason, photo_path, ai_proposal_id, sent, category_id,
                                 supplier_id, expense_date, total_centimes, vat_centimes, vat_rate_bp, paid_from, cash_register_id,
                                 project_id, proposed_by)
    VALUES (v_company, p_client_event_id, CASE WHEN v_reason IS NULL THEN 'proposed' ELSE 'needs_check' END::app.proposal_doc_status,
            v_reason, btrim(p_photo_path), p_ai_proposal_id, p_fields, v_category, v_supplier, v_date, v_total, v_vat, v_rate, v_paid,
            v_register, v_project, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT e.id INTO v_id FROM public.expenses e WHERE e.company_id = v_company AND e.client_event_id = p_client_event_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- expenses.confirm. See the header (2). Returns the number.
CREATE FUNCTION app.confirm_expense(p_expense_id uuid, p_fields jsonb) RETURNS integer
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
                                           'supplier_id', 'paid_from', 'cash_register_id', 'project_id']);
    IF p_fields ? 'total_centimes' THEN e.total_centimes := app._j_bigint(p_fields, 'total_centimes'); END IF;
    IF p_fields ? 'vat_centimes' THEN e.vat_centimes := app._j_bigint(p_fields, 'vat_centimes'); END IF;
    IF p_fields ? 'vat_rate_bp' THEN e.vat_rate_bp := app._j_int(p_fields, 'vat_rate_bp'); END IF;
    IF p_fields ? 'expense_date' THEN e.expense_date := app._j_date(p_fields, 'expense_date'); END IF;
    IF p_fields ? 'category_id' THEN e.category_id := app._j_uuid(p_fields, 'category_id'); END IF;
    IF p_fields ? 'supplier_id' THEN e.supplier_id := app._j_uuid(p_fields, 'supplier_id'); END IF;
    IF p_fields ? 'paid_from' THEN e.paid_from := app._j_text(p_fields, 'paid_from'); END IF;
    IF p_fields ? 'cash_register_id' THEN e.cash_register_id := app._j_uuid(p_fields, 'cash_register_id'); END IF;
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
       OR (e.paid_from = 'cash') <> (e.cash_register_id IS NOT NULL) THEN
      RAISE EXCEPTION 'invalid_event';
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
           cash_register_id = e.cash_register_id, project_id = e.project_id,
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

-- expenses.confirm. A proposal -> rejected (counts nowhere); its AI proposal too.
CREATE FUNCTION app.reject_expense(p_expense_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    e public.expenses%ROWTYPE;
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
    UPDATE public.expenses SET status = 'rejected', check_reason = NULL, decided_by = app.current_user_id(), decided_at = now()
     WHERE id = e.id;
    IF e.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = e.ai_proposal_id AND status = 'proposed';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Other project costs
-- ---------------------------------------------------------------------------------------------

-- projects.assign_run. Same contract as 0026 for 'supplier_invoice_line'; 'expense': a confirmed
-- expense (else invalid_transition). Anything else -> invalid_event. The project the cost leaves
-- and the one it joins must both be open. p_project_id NULL clears.
CREATE OR REPLACE FUNCTION app.assign_cost_to_project(p_source text, p_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    l public.supplier_invoice_lines%ROWTYPE;
    e public.expenses%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    v_company := app.current_company_id();
    IF p_source IS NOT DISTINCT FROM 'supplier_invoice_line' THEN
      SELECT * INTO l FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF l.item_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.project_id IS NOT DISTINCT FROM p_project_id THEN
        RETURN;
      END IF;
      PERFORM app._require_open_project(l.project_id);
      PERFORM app._require_open_project(p_project_id);
      UPDATE public.supplier_invoice_lines SET project_id = p_project_id WHERE id = l.id;
    ELSIF p_source IS NOT DISTINCT FROM 'expense' THEN
      SELECT * INTO e FROM public.expenses x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF e.status <> 'confirmed' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      IF e.project_id IS NOT DISTINCT FROM p_project_id THEN
        RETURN;
      END IF;
      PERFORM app._require_open_project(e.project_id);
      PERFORM app._require_open_project(p_project_id);
      UPDATE public.expenses SET project_id = p_project_id WHERE id = e.id;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- costs.view. Same body as 0021, plus other_centimes (header 4).
CREATE OR REPLACE FUNCTION app.project_actuals(p_project_id uuid) RETURNS app.project_actuals
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    res app.project_actuals;
    v_company uuid;
    v_found boolean;
    v_base bigint;
    v_ht boolean;
  BEGIN
    PERFORM app.require_permission('costs.view');
    v_company := app.current_company_id();
    SELECT true, p.sale_price_centimes, p.sale_vat_centimes
      INTO v_found, res.sale_price_centimes, res.sale_vat_centimes
      FROM public.projects p WHERE p.company_id = v_company AND p.id = p_project_id;
    IF v_found IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT c.cost_basis = 'ht' INTO v_ht FROM public.companies c WHERE c.id = v_company;

    SELECT coalesce(-sum(m.value_centimes), 0)::bigint INTO res.materials_centimes
      FROM public.stock_movements m
     WHERE m.company_id = v_company AND m.project_id = p_project_id;

    SELECT coalesce(round(sum(i.minutes), 3), 0),
           coalesce(sum(i.labour_centimes), 0)::bigint
      INTO res.labour_minutes, res.labour_centimes
      FROM app._run_minutes(v_company) i
      JOIN public.production_runs r ON r.company_id = v_company AND r.id = i.run_id
     WHERE r.project_id = p_project_id;

    SELECT coalesce(sum(x.amount), 0)::bigint INTO res.other_centimes
      FROM (
        SELECT CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END
               * (coalesce(l.line_total_centimes, 0) - CASE WHEN v_ht THEN coalesce(l.vat_centimes, 0) ELSE 0 END) AS amount
          FROM public.supplier_invoice_lines l
          JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
         WHERE l.company_id = v_company AND l.project_id = p_project_id AND l.item_id IS NULL
           AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
        UNION ALL
        SELECT e.total_centimes - CASE WHEN v_ht THEN e.vat_centimes ELSE 0 END
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.project_id = p_project_id AND e.status = 'confirmed'
      ) x;

    res.total_cost_centimes := res.materials_centimes + res.labour_centimes + res.other_centimes;
    v_base := res.sale_price_centimes - res.sale_vat_centimes;   -- NULL when no sale price
    res.gross_margin_centimes := v_base - res.total_cost_centimes;
    IF v_base > 0 THEN
      res.gross_margin_bp := round(res.gross_margin_centimes::numeric * 10000 / v_base)::integer;
    END IF;
    RETURN res;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. TVA summary [Verify: regime, deductibility, rounding]
-- ---------------------------------------------------------------------------------------------

-- Month bounds; month outside 1..12 or year outside 1..9999 or NULL -> invalid_event.
CREATE FUNCTION app._month_start(p_year integer, p_month integer) RETURNS date
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_year IS NULL OR p_month IS NULL OR p_month NOT BETWEEN 1 AND 12 OR p_year NOT BETWEEN 1 AND 9999 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN make_date(p_year, p_month, 1);
  END
  $$;

-- vat.view. By document date. See the header (5).
CREATE FUNCTION app.vat_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, source text, vat_rate_bp integer, base_ht_centimes bigint, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_company := app.current_company_id();
    v_from := app._month_start(p_year, p_month);
    v_to := (v_from + interval '1 month')::date;
    RETURN QUERY
      SELECT x.side, x.source, x.rate, sum(x.base)::bigint, sum(x.vat)::bigint
        FROM (
          SELECT 'collected'::text AS side, i.kind::text AS source, l.vat_rate_bp AS rate,
                 CASE i.kind WHEN 'credit_note' THEN -l.ht_centimes ELSE l.ht_centimes END AS base,
                 CASE i.kind WHEN 'credit_note' THEN -l.vat_centimes ELSE l.vat_centimes END AS vat
            FROM public.invoice_lines l
            JOIN public.invoices i ON i.id = l.invoice_id
           WHERE l.company_id = v_company AND i.status = 'posted' AND i.kind IN ('invoice', 'credit_note')
             AND i.invoice_date >= v_from AND i.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', CASE s.kind WHEN 'credit_note' THEN 'supplier_credit_note' ELSE 'supplier_invoice' END, l.vat_rate_bp,
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * (coalesce(l.line_total_centimes, 0) - coalesce(l.vat_centimes, 0)),
                 CASE s.kind WHEN 'credit_note' THEN -1 ELSE 1 END * coalesce(l.vat_centimes, 0)
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices s ON s.id = l.supplier_invoice_id
           WHERE l.company_id = v_company AND s.status = 'confirmed' AND s.kind IN ('invoice', 'credit_note')
             AND s.invoice_date >= v_from AND s.invoice_date < v_to
          UNION ALL
          SELECT 'deductible', 'expense', e.vat_rate_bp, e.total_centimes - e.vat_centimes, e.vat_centimes
            FROM public.expenses e
           WHERE e.company_id = v_company AND e.status = 'confirmed'
             AND e.expense_date >= v_from AND e.expense_date < v_to
        ) x
       GROUP BY x.side, x.source, x.rate
       ORDER BY x.side, x.source, x.rate NULLS LAST;
  END
  $$;

-- vat.view. By the day money moved. See the header (5).
CREATE FUNCTION app.vat_settled_summary(p_year integer, p_month integer)
  RETURNS TABLE (side text, vat_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_from date;
    v_to date;
  BEGIN
    PERFORM app.require_permission('vat.view');
    v_company := app.current_company_id();
    v_from := app._month_start(p_year, p_month);
    v_to := (v_from + interval '1 month')::date;
    RETURN QUERY
      WITH settled AS (
        SELECT a.id, a.direction, a.amount_centimes AS amt, a.created_at,
               coalesce(a.invoice_id, a.supplier_invoice_id) AS doc,
               CASE WHEN p.method IN ('cash', 'transfer') THEN p.paid_on ELSE p.status_changed_on END AS on_day
          FROM public.payment_allocations a
          JOIN public.payments p ON p.id = a.payment_id
         WHERE a.company_id = v_company AND a.released_at IS NULL AND p.status = 'cleared'
      ),
      docs AS (
        SELECT i.id, 'in'::text AS dir,
               i.ttc_centimes - coalesce(sum(cn.ttc_centimes), 0) AS ttc,
               i.vat_centimes - coalesce(sum(cn.vat_centimes), 0) AS vat
          FROM public.invoices i
          LEFT JOIN public.invoices cn ON cn.corrects_invoice_id = i.id AND cn.kind = 'credit_note' AND cn.status = 'posted'
         WHERE i.company_id = v_company AND i.kind = 'invoice' AND i.status = 'posted'
         GROUP BY i.id
        UNION ALL
        SELECT s.id, 'out',
               s.total_centimes - coalesce(sum(cn.total_centimes), 0),
               s.vat_centimes - coalesce(sum(cn.vat_centimes), 0)
          FROM public.supplier_invoices s
          LEFT JOIN public.supplier_invoices cn ON cn.corrects_id = s.id AND cn.kind = 'credit_note' AND cn.status = 'confirmed'
         WHERE s.company_id = v_company AND s.kind = 'invoice' AND s.status = 'confirmed'
         GROUP BY s.id
      ),
      shares AS (
        SELECT st.direction, st.on_day, st.doc, st.created_at, st.id, d.ttc, d.vat,
               sum(st.amt) OVER (PARTITION BY st.doc ORDER BY st.on_day, st.created_at, st.id) AS cum,
               coalesce(round(st.amt::numeric * d.vat / nullif(d.ttc, 0)), 0) AS r
          FROM settled st
          JOIN docs d ON d.id = st.doc AND d.dir = st.direction
      ),
      final AS (
        SELECT CASE sh.direction WHEN 'in' THEN 'collected' ELSE 'deductible' END AS side, sh.on_day,
               CASE WHEN sh.cum >= sh.ttc
                    THEN sh.vat - coalesce(sum(sh.r) OVER (PARTITION BY sh.doc ORDER BY sh.on_day, sh.created_at, sh.id
                                                          ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)
                    ELSE sh.r
               END AS share
          FROM shares sh
        UNION ALL
        SELECT 'deductible', e.expense_date, e.vat_centimes
          FROM public.expenses e
         WHERE e.company_id = v_company AND e.status = 'confirmed'
      )
      SELECT f.side, sum(f.share)::bigint
        FROM final f
       WHERE f.on_day >= v_from AND f.on_day < v_to
       GROUP BY f.side
       ORDER BY f.side;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app.propose_expense(uuid, text, uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.confirm_expense(uuid, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.reject_expense(uuid) OWNER TO app_owner;
ALTER FUNCTION app._month_start(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.vat_summary(integer, integer) OWNER TO app_owner;
ALTER FUNCTION app.vat_settled_summary(integer, integer) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app.propose_expense(uuid, text, uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.confirm_expense(uuid, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reject_expense(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._month_start(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.vat_summary(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.vat_settled_summary(integer, integer) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.propose_expense(uuid, text, uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_expense(uuid, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.reject_expense(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.vat_summary(integer, integer) TO app_user;
GRANT EXECUTE ON FUNCTION app.vat_settled_summary(integer, integer) TO app_user;
