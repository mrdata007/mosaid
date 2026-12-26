-- 1627: Marchés > Dossiers (Boss 2026-12-26). One folder per client contract or project: its costs, what was made, its
-- invoices and the money received, in one place.
--
-- NO second set of figures. A folder IS a project (public.projects): the expenses, supplier bills, stock taken, worked
-- hours, production orders and invoices already filed under that project are read where they are. A contract (0130) has its
-- own project, so every contract is a folder with nothing to type: its number, amount (avenants included), dates and state
-- are then the contract's and cannot be typed over.
-- Only what the books do not hold is stored here:
--   marche_folders        the reference and the two dates of a folder without a contract;
--   marche_products       products noted by hand (not made through Fabrication). A note: moves no stock, adds no cost;
--   marche_invoice_links  a posted invoice filed in a folder afterwards (a posted invoice itself never changes).
-- The value of a folder without a contract is the project's sale price (the Bilan shows the same one).
--
-- Status: draft / in_progress / completed / cancelled = project draft / accepted / closed / cancelled; with a contract:
-- solde -> completed, resilie -> cancelled, else in_progress. Archive = the project's filing_state.
--
-- Result: money received - costs, on ONE basis: a company that recovers its VAT (cost_basis 'ht') compares both without VAT
-- (each payment counts for the HT share of its invoice); the others compare both VAT included. Costs = app.project_actuals.
--
-- Rights (no right = null, the screen shows nothing): contracts.view opens a folder; contracts.manage creates, edits,
-- starts, archives, notes products, files invoices; projects.close completes, cancels, reopens; sales.view the invoices;
-- payments.view (+ sales.view) the money received and owed; costs.view the costs, the result and the unit costs;
-- expenses.draft adds an expense (it counts once confirmed as any expense: expenses.confirm); projects.assign_run files an
-- existing cost or production order.
-- Errors: not_found, invalid_event, invalid_amount, invalid_date, duplicate_document (reference taken), partner_mismatch,
-- document_linked, invalid_transition, already_decided, project_closed (completed, cancelled or archived).

SET LOCAL check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.marche_folders (
  project_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  code       text CHECK (code = btrim(code) AND length(code) BETWEEN 1 AND 60),   -- NULL only on a contract's folder (its number is used)
  start_on   date,
  end_on     date,
  removed    boolean NOT NULL DEFAULT false,   -- its project is in the recycle bin: the reference is free for another folder
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, project_id),
  CHECK (end_on >= start_on),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);

CREATE UNIQUE INDEX marche_folders_code_key ON public.marche_folders (company_id, code) WHERE NOT removed;

CREATE TABLE public.marche_products (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  project_id         uuid NOT NULL,
  item_id            uuid,
  label              text NOT NULL CHECK (label = btrim(label) AND length(label) BETWEEN 1 AND 200),
  sku                text CHECK (sku = btrim(sku) AND length(sku) BETWEEN 1 AND 60),
  qty                numeric(18, 3) NOT NULL CHECK (qty > 0),
  unit               text CHECK (unit = btrim(unit) AND length(unit) BETWEEN 1 AND 20),
  made_on            date NOT NULL,
  unit_cost_centimes bigint CHECK (unit_cost_centimes BETWEEN 0 AND 1000000000000),  -- for information: never added to the costs
  status             text NOT NULL CHECK (status IN ('in_production', 'finished', 'delivered')),
  notes              text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  created_by         uuid NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX marche_products_project_idx ON public.marche_products (company_id, project_id, made_on);

CREATE TABLE public.marche_invoice_links (
  invoice_id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  project_id uuid NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, invoice_id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id)
);
CREATE INDEX marche_invoice_links_project_idx ON public.marche_invoice_links (company_id, project_id);

DO $tables$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['marche_folders', 'marche_products', 'marche_invoice_links'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', tb);
    -- read through the functions below only (no grant): a unit cost needs costs.view, a folder its project's visibility
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id())
                      AND (SELECT app.has_permission(''contracts.view'')))', tb || '_select', tb);
    EXECUTE format('INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES (%L, %L)', tb,
                   CASE tb WHEN 'marche_products' THEN 'costs.view' ELSE 'contracts.view' END);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row(%L)', tb,
                   CASE tb WHEN 'marche_folders' THEN 'project_id' WHEN 'marche_products' THEN 'id' ELSE 'invoice_id' END);
  END LOOP;
END $tables$;
CREATE TRIGGER project_link_guard BEFORE INSERT OR UPDATE OF project_id ON public.marche_folders FOR EACH ROW EXECUTE FUNCTION app._project_link_guard();
CREATE TRIGGER project_link_guard BEFORE INSERT OR UPDATE OF project_id ON public.marche_products FOR EACH ROW EXECUTE FUNCTION app._project_link_guard();
CREATE TRIGGER project_link_guard BEFORE INSERT OR UPDATE OF project_id ON public.marche_invoice_links FOR EACH ROW EXECUTE FUNCTION app._project_link_guard();

-- 1562 body with the products and the filed invoices of a folder: a draft that holds one is not removed.
CREATE OR REPLACE FUNCTION app._project_removal_blocked(p_company uuid, p_project uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = app, public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.project_budgets b
     WHERE b.company_id = p_company AND b.project_id = p_project
       AND (b.frozen_at IS NOT NULL OR b.planned_sale_price_centimes IS NOT NULL
         OR b.planned_start IS NOT NULL OR b.planned_end IS NOT NULL)
  )
  OR EXISTS (SELECT 1 FROM public.project_budget_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.production_runs WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.stock_movements WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.supplier_invoice_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.quotes WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.sales_orders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.delivery_notes WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.invoices WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.expenses WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_collaborators WHERE company_id = p_company AND project_id = p_project AND assigned)
  OR EXISTS (SELECT 1 FROM public.project_tasks WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.timesheet_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.tenders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.locations WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.chantiers WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_lots WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.project_cost_lots WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.chantier_members WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.site_requests WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.worker_proposals WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.attendance_sheets WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.attendance_days WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.contracts WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.marche_products WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.marche_invoice_links WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.ledger_lines WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.ledger_source_line_postings WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.finance_alerts WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.cost_basis_switch_project_adjustments WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.calc_project_links WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.purchase_orders WHERE company_id = p_company AND project_id = p_project)
  OR EXISTS (SELECT 1 FROM public.drive_documents
              WHERE company_id = p_company AND linked_type = 'project' AND linked_id = p_project)
$$;

-- A draft folder removed in Projets frees its reference; restored, it takes it back, or "reference (2)" when another folder or contract has it by now.
CREATE FUNCTION app._marche_folder_filing() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_code text;
    v_try text;
    n integer := 1;
  BEGIN
    IF NEW.filing_state = 'removed' THEN
      UPDATE public.marche_folders SET removed = true WHERE company_id = NEW.company_id AND project_id = NEW.id;
      RETURN NULL;
    END IF;
    SELECT f.code INTO v_code FROM public.marche_folders f WHERE f.company_id = NEW.company_id AND f.project_id = NEW.id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    v_try := v_code;
    LOOP
      IF v_try IS NULL OR NOT EXISTS (SELECT 1 FROM public.contracts k WHERE k.company_id = NEW.company_id AND k.number = v_try AND k.project_id <> NEW.id) THEN
        BEGIN
          UPDATE public.marche_folders SET removed = false, code = v_try WHERE company_id = NEW.company_id AND project_id = NEW.id;
          RETURN NULL;
        EXCEPTION WHEN unique_violation THEN
          NULL;
        END;
      END IF;
      n := n + 1;
      v_try := btrim(left(v_code, 54)) || ' (' || n || ')';
    END LOOP;
  END
  $$;
CREATE TRIGGER marche_folder_filing AFTER UPDATE OF filing_state ON public.projects
  FOR EACH ROW WHEN ((OLD.filing_state = 'removed') <> (NEW.filing_state = 'removed')) EXECUTE FUNCTION app._marche_folder_filing();

-- ---------------------------------------------------------------------------------------------
-- 2. Expenses: what it was for, and two more kinds (raw materials and labour paid as an expense)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.expenses
  ADD COLUMN description text CHECK (description = btrim(description) AND length(description) BETWEEN 1 AND 300),
  DROP CONSTRAINT expenses_cost_kind_check,
  ADD CONSTRAINT expenses_cost_kind_check CHECK (cost_kind = ANY (ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other', 'materials', 'labour']));
ALTER TABLE public.supplier_invoice_lines
  DROP CONSTRAINT supplier_invoice_lines_cost_kind_check,
  ADD CONSTRAINT supplier_invoice_lines_cost_kind_check CHECK (cost_kind = ANY (ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other', 'materials', 'labour']));

-- 0404 body with the two new kinds.
CREATE OR REPLACE FUNCTION app.set_project_cost_kind(p_source text, p_id uuid, p_kind text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_project uuid;
    v_item uuid;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    c := app.current_company_id();
    IF p_kind IS NOT NULL AND p_kind NOT IN ('subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other', 'materials', 'labour') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_source IS NOT DISTINCT FROM 'supplier_invoice_line' THEN
      SELECT l.project_id, l.item_id INTO v_project, v_item FROM public.supplier_invoice_lines l
       WHERE l.company_id = c AND l.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF v_item IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF NOT app.can_see_project(v_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.supplier_invoice_lines SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSIF p_source IS NOT DISTINCT FROM 'expense' THEN
      SELECT e.project_id INTO v_project FROM public.expenses e WHERE e.company_id = c AND e.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF NOT app.can_see_project(v_project) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      PERFORM app._require_open_project(v_project);
      UPDATE public.expenses SET cost_kind = p_kind WHERE id = p_id AND cost_kind IS DISTINCT FROM p_kind;
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- 0730 body; the two new kinds are said "other" in the project's Bilan (its six kinds always add up to its "other" total).
CREATE OR REPLACE FUNCTION app.project_other_by_kind(p_project_id uuid) RETURNS TABLE (kind text, amount_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('costs.view');
    IF NOT app.can_see_project(p_project_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      WITH lines AS MATERIALIZED (SELECT * FROM app.project_cost_lines(p_project_id))
      SELECT k.kind, coalesce((SELECT sum(l.amount_centimes) FROM lines l
                                WHERE CASE WHEN l.source <> 'cost_basis_switch' AND l.kind IN ('materials', 'labour') THEN 'other' ELSE l.kind END = k.kind), 0)::bigint
        FROM unnest(ARRAY['subcontracting', 'equipment', 'transport', 'bank_fees', 'penalties', 'other']) WITH ORDINALITY AS k (kind, n)
       ORDER BY k.n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Internal reads (no grant: called by the functions of section 4, which check the rights)
-- ---------------------------------------------------------------------------------------------

-- The folders this person may see (every one, or one). A contract decides the reference, value, dates and state.
-- p_plain: without the contracts' amounts and deadlines, which are worked out one contract at a time (null there).
CREATE FUNCTION app._marche_folder_rows(p_project uuid, p_plain boolean DEFAULT false) RETURNS TABLE (
    project_id uuid, code text, title text, notes text, customer_id uuid, customer_name text, status text, archived boolean,
    start_on date, end_on date, value_centimes bigint, value_vat_centimes bigint, contract_id uuid, contract_count integer, created_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH k AS MATERIALIZED (
      SELECT x.project_id AS pid, count(*)::integer AS n,
             (array_agg(x.id ORDER BY x.created_at, x.id))[1] AS id,
             (array_agg(x.number ORDER BY x.created_at, x.id))[1] AS number,
             (array_agg(x.object ORDER BY x.created_at, x.id))[1] AS object,
             (array_agg(x.customer_id ORDER BY x.created_at, x.id))[1] AS customer,
             sum(am.ttc_centimes)::bigint AS ttc, sum(am.vat_centimes)::bigint AS vat,
             min(coalesce(dl.start_on, x.approval_notified_on)) AS start_on, max(dl.planned_end) AS end_on,
             bool_and(x.status = 'resilie') AS cancelled, bool_and(x.status IN ('solde', 'resilie')) AS done
        FROM public.contracts x
        LEFT JOIN LATERAL app._contract_amount_now(x.id) am ON NOT p_plain
        LEFT JOIN LATERAL app._contract_deadline(x.id, NULL) dl ON NOT p_plain
       WHERE x.company_id = app.current_company_id() AND (p_project IS NULL OR x.project_id = p_project)
       GROUP BY x.project_id
    )
    SELECT p.id, coalesce(k.number, f.code), CASE WHEN f.project_id IS NULL THEN left(k.object, 200) ELSE p.name END, p.description,
           coalesce(k.customer, p.customer_id), cu.name,
           CASE WHEN p.status = 'cancelled' OR k.cancelled THEN 'cancelled'
                WHEN p.status = 'closed' OR k.done THEN 'completed'
                WHEN p.status = 'accepted' OR k.pid IS NOT NULL THEN 'in_progress'
                ELSE 'draft' END,
           p.filing_state = 'archived',
           coalesce(k.start_on, f.start_on), CASE WHEN k.pid IS NULL THEN f.end_on ELSE k.end_on END,
           CASE WHEN k.pid IS NULL THEN p.sale_price_centimes ELSE k.ttc END,
           CASE WHEN k.pid IS NULL THEN CASE WHEN p.sale_price_centimes IS NOT NULL THEN p.sale_vat_centimes END ELSE k.vat END,
           k.id, coalesce(k.n, 0), p.created_at
      FROM public.projects p
      LEFT JOIN public.marche_folders f ON f.company_id = p.company_id AND f.project_id = p.id
      LEFT JOIN k ON k.pid = p.id
      LEFT JOIN public.customers cu ON cu.company_id = p.company_id AND cu.id = coalesce(k.customer, p.customer_id)
     WHERE p.company_id = app.current_company_id() AND (p_project IS NULL OR p.id = p_project)
       AND p.filing_state <> 'removed' AND (f.project_id IS NOT NULL OR k.pid IS NOT NULL)
       -- the same rule twice: app.visible_projects reads it once for all the projects
       AND CASE WHEN p_project IS NULL THEN p.id IN (SELECT app.visible_projects(false)) ELSE app.can_see_project(p.id) END
  $$;

-- The invoices of folders: made for the project, billed by a décompte of its contract, or filed afterwards. Each once.
CREATE FUNCTION app._marche_invoices(p_projects uuid[]) RETURNS TABLE (project_id uuid, invoice_id uuid)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT DISTINCT ON (i.id) x.pid, i.id
      FROM (
        SELECT a.project_id AS pid, a.id, 1 AS o FROM public.invoices a
         WHERE a.company_id = app.current_company_id() AND a.project_id = ANY (p_projects)
        UNION ALL
        SELECT k.project_id, d.invoice_id, 2 FROM public.contracts k JOIN public.decomptes d ON d.company_id = k.company_id AND d.contract_id = k.id
         WHERE k.company_id = app.current_company_id() AND k.project_id = ANY (p_projects) AND d.invoice_id IS NOT NULL
        UNION ALL
        SELECT l.project_id, l.invoice_id, 3 FROM public.marche_invoice_links l
         WHERE l.company_id = app.current_company_id() AND l.project_id = ANY (p_projects)
      ) x
      JOIN public.invoices i ON i.company_id = app.current_company_id() AND i.id = x.id AND i.kind IN ('invoice', 'opening') AND i.status <> 'cancelled'
     ORDER BY i.id, x.o
  $$;

-- One line per invoice: what it is worth after its credit notes, what came in, what is still owed (app._document_open_for:
-- the same figures as the invoice list), and the share without VAT.
CREATE FUNCTION app._marche_invoice_money(p_projects uuid[]) RETURNS TABLE (
    project_id uuid, invoice_id uuid, posted boolean, billed_centimes bigint, billed_ht_centimes bigint, credited_centimes bigint,
    received_centimes bigint, received_ht_centimes bigint, pending_centimes bigint, owed_centimes bigint, overdue_days integer, state text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH v AS MATERIALIZED (SELECT * FROM app._marche_invoices(p_projects)),
    o AS MATERIALIZED (
      SELECT * FROM app._document_open_for(app.current_company_id(), 'in', NULL, ARRAY(SELECT v.invoice_id FROM v), app.today())
    )
    SELECT v.project_id, i.id, i.status = 'posted',
           CASE WHEN i.status = 'posted' THEN i.ttc_centimes - coalesce(o.credited_centimes, 0) ELSE 0 END,
           CASE WHEN i.status <> 'posted' THEN 0
                WHEN i.ttc_centimes = 0 THEN 0
                ELSE round((i.ttc_centimes - coalesce(o.credited_centimes, 0))::numeric * i.ht_centimes / i.ttc_centimes)::bigint END,
           coalesce(o.credited_centimes, 0), coalesce(o.paid_centimes, 0),
           CASE WHEN i.ttc_centimes = 0 THEN 0 ELSE round(coalesce(o.paid_centimes, 0)::numeric * i.ht_centimes / i.ttc_centimes)::bigint END,
           coalesce(o.pending_centimes, 0),
           -- an invoice dated later than today is not read by _document_open_for yet: all of it is owed
           CASE WHEN i.status = 'posted' THEN coalesce(o.open_centimes, i.ttc_centimes) ELSE 0 END,
           o.overdue_days,
           CASE WHEN i.status = 'draft' THEN 'draft'
                WHEN o.document_id IS NULL THEN 'sent'
                WHEN o.open_centimes = 0 AND o.paid_centimes = 0 AND o.credited_centimes > 0 THEN 'credited'
                WHEN o.open_centimes = 0 THEN 'paid'
                WHEN o.overdue_days IS NOT NULL THEN 'overdue'
                WHEN o.paid_centimes > 0 THEN 'partial'
                ELSE 'sent' END
      FROM v
      JOIN public.invoices i ON i.id = v.invoice_id
      LEFT JOIN o ON o.document_id = v.invoice_id
  $$;

CREATE FUNCTION app._marche_money(p_projects uuid[]) RETURNS TABLE (
    project_id uuid, invoice_count integer, draft_count integer, draft_centimes bigint, billed_centimes bigint, billed_ht_centimes bigint,
    received_centimes bigint, received_ht_centimes bigint, pending_centimes bigint, owed_centimes bigint, overdue_centimes bigint, overdue_count integer, state text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH m AS (
      SELECT u.pid, (count(*) FILTER (WHERE x.posted))::integer AS n, (count(*) FILTER (WHERE NOT x.posted))::integer AS drafts,
             coalesce(sum(i.ttc_centimes) FILTER (WHERE NOT x.posted), 0)::bigint AS draft_ttc,
             coalesce(sum(x.billed_centimes), 0)::bigint AS billed, coalesce(sum(x.billed_ht_centimes), 0)::bigint AS billed_ht,
             coalesce(sum(x.received_centimes), 0)::bigint AS received, coalesce(sum(x.received_ht_centimes), 0)::bigint AS received_ht,
             coalesce(sum(x.pending_centimes), 0)::bigint AS pending, coalesce(sum(x.owed_centimes), 0)::bigint AS owed,
             coalesce(sum(x.owed_centimes) FILTER (WHERE x.overdue_days IS NOT NULL), 0)::bigint AS overdue,
             (count(*) FILTER (WHERE x.overdue_days IS NOT NULL))::integer AS overdue_n
        FROM unnest(p_projects) AS u (pid)
        LEFT JOIN app._marche_invoice_money(p_projects) x ON x.project_id = u.pid
        LEFT JOIN public.invoices i ON i.id = x.invoice_id
       GROUP BY u.pid
    )
    SELECT m.pid, m.n, m.drafts, m.draft_ttc, m.billed, m.billed_ht, m.received, m.received_ht, m.pending, m.owed, m.overdue, m.overdue_n,
           CASE WHEN m.n = 0 THEN 'none' WHEN m.overdue_n > 0 THEN 'overdue' WHEN m.owed = 0 THEN 'paid'
                WHEN m.received > 0 THEN 'partial' ELSE 'unpaid' END
      FROM m
  $$;

-- What was made or delivered: production orders of the project (delivered = its delivery notes cover it, oldest first),
-- goods delivered that no order of the project makes, and the lines noted by hand.
CREATE FUNCTION app._marche_products(p_projects uuid[]) RETURNS TABLE (
    project_id uuid, source text, id uuid, item_id uuid, label text, sku text, qty numeric, unit text, made_on date, unit_cost_centimes bigint, status text, notes text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH dl AS MATERIALIZED (
      SELECT n.project_id AS pid, l.item_id, sum(l.qty_base) AS qty, max(n.delivery_date) AS last_on
        FROM public.delivery_notes n
        JOIN public.delivery_note_lines l ON l.company_id = n.company_id AND l.delivery_note_id = n.id
       WHERE n.company_id = app.current_company_id() AND n.project_id = ANY (p_projects) AND n.status = 'posted' AND l.item_id IS NOT NULL
       GROUP BY n.project_id, l.item_id
    ),
    r AS MATERIALIZED (
      SELECT x.project_id AS pid, x.id, pr.stock_item_id AS item, pr.name, x.status, coalesce(x.output_qty, x.quantity) AS qty,
             app._casablanca_day(coalesce(x.closed_at, x.created_at)) AS on_day, x.output_movement_id, x.number, x.year,
             sum(coalesce(x.output_qty, x.quantity)) FILTER (WHERE x.status = 'closed') OVER (PARTITION BY x.project_id, pr.stock_item_id ORDER BY x.closed_at NULLS LAST, x.id) AS upto
        FROM public.production_runs x
        JOIN public.products pr ON pr.company_id = x.company_id AND pr.id = x.product_id
       WHERE x.company_id = app.current_company_id() AND x.project_id = ANY (p_projects) AND x.status <> 'cancelled'
    )
    SELECT r.pid, 'run', r.id, r.item, r.name, it.code, r.qty, un.code, r.on_day,
           CASE WHEN r.qty > 0 AND m.value_centimes IS NOT NULL THEN round(m.value_centimes / r.qty)::bigint END,
           CASE WHEN r.status = 'open' THEN 'in_production'
                WHEN r.item IS NOT NULL AND dl.qty >= r.upto THEN 'delivered'
                ELSE 'finished' END, ''
      FROM r
      LEFT JOIN public.items it ON it.company_id = app.current_company_id() AND it.id = r.item
      LEFT JOIN public.units un ON un.id = it.base_unit_id
      LEFT JOIN public.stock_movements m ON m.company_id = app.current_company_id() AND m.id = r.output_movement_id
      LEFT JOIN dl ON dl.pid = r.pid AND dl.item_id = r.item
    UNION ALL
    SELECT dl.pid, 'delivery', dl.item_id, dl.item_id, it.name, it.code, dl.qty, un.code, dl.last_on, NULL, 'delivered', ''
      FROM dl
      JOIN public.items it ON it.company_id = app.current_company_id() AND it.id = dl.item_id
      LEFT JOIN public.units un ON un.id = it.base_unit_id
     WHERE NOT EXISTS (SELECT 1 FROM r WHERE r.pid = dl.pid AND r.item = dl.item_id)
    UNION ALL
    SELECT h.project_id, 'note', h.id, h.item_id, h.label, h.sku, h.qty, h.unit, h.made_on, h.unit_cost_centimes, h.status, h.notes
      FROM public.marche_products h
     WHERE h.company_id = app.current_company_id() AND h.project_id = ANY (p_projects)
  $$;

-- The figures of one folder for this person (a figure without its right is null). Costs null too on the payroll-walled AI channel.
CREATE FUNCTION app._marche_figures(p_projects uuid[]) RETURNS TABLE (project_id uuid, figures jsonb)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_sales boolean := app.has_permission('sales.view');
    v_paid boolean := app.has_permission('sales.view') AND app.has_permission('payments.view');
    v_costs boolean := app.has_permission('costs.view') AND NOT app._payroll_ai_channel();
    v_basis text := (SELECT co.cost_basis FROM public.companies co WHERE co.id = app.current_company_id());
    r record;
    v_cost bigint;
    v_in bigint;
  BEGIN
    FOR r IN
      SELECT m.*, coalesce(q.made, 0) AS made, coalesce(q.under_way, 0) AS under_way
        FROM app._marche_money(p_projects) m
        LEFT JOIN (SELECT p.project_id AS pid, sum(p.qty) FILTER (WHERE p.status <> 'in_production') AS made,
                          sum(p.qty) FILTER (WHERE p.status = 'in_production') AS under_way
                     FROM app._marche_products(p_projects) p GROUP BY p.project_id) q ON q.pid = m.project_id
    LOOP
      v_cost := CASE WHEN v_costs THEN (app.project_actuals(r.project_id)).total_cost_centimes END;
      v_in := CASE WHEN v_basis = 'ht' THEN r.received_ht_centimes ELSE r.received_centimes END;
      project_id := r.project_id;
      figures := jsonb_build_object(
        'basis', v_basis,
        'invoiceCount', CASE WHEN v_sales THEN r.invoice_count END,
        'draftCount', CASE WHEN v_sales THEN r.draft_count END,
        'draftCentimes', CASE WHEN v_sales THEN r.draft_centimes END,
        'billedCentimes', CASE WHEN v_sales THEN r.billed_centimes END,
        'receivedCentimes', CASE WHEN v_paid THEN r.received_centimes END,
        'pendingCentimes', CASE WHEN v_paid THEN r.pending_centimes END,
        'owedCentimes', CASE WHEN v_paid THEN r.owed_centimes END,
        'overdueCentimes', CASE WHEN v_paid THEN r.overdue_centimes END,
        'overdueCount', CASE WHEN v_paid THEN r.overdue_count END,
        'payment', CASE WHEN v_paid THEN r.state END,
        'costCentimes', v_cost,
        -- received and spent on the same basis (see the header)
        'receivedBasisCentimes', CASE WHEN v_paid AND v_costs THEN v_in END,
        'resultCentimes', CASE WHEN v_paid AND v_costs THEN v_in - v_cost END,
        'resultBp', CASE WHEN v_paid AND v_costs AND v_in > 0 THEN round((v_in - v_cost)::numeric * 10000 / v_in)::bigint END,
        'itemsMade', trim_scale(r.made)::text,
        'itemsUnderWay', trim_scale(r.under_way)::text);
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- One folder this person may open; open_only: completed, cancelled and archived ones refuse a write.
CREATE FUNCTION app._marche_folder_need(p_project uuid, p_open_only boolean) RETURNS void
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    f record;
  BEGIN
    SELECT * INTO f FROM app._marche_folder_rows(p_project) WHERE p_project IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_open_only THEN
      IF f.archived OR f.status IN ('completed', 'cancelled') THEN
        RAISE EXCEPTION 'project_closed';
      END IF;
      PERFORM app._require_open_project(p_project);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Reads
-- ---------------------------------------------------------------------------------------------

-- p: status text[], payment (none | unpaid | overdue | paid), customer_id, from, to (the folder's dates overlap the range; a
-- missing date is open), archived, search (reference, title or client), sort (code | title | value | start | end | created), dir, limit, offset.
CREATE FUNCTION app.marche_folders_list(p jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_status text[] := CASE WHEN jsonb_typeof(p -> 'status') = 'array' THEN ARRAY(SELECT jsonb_array_elements_text(p -> 'status')) ELSE '{}' END;
    v_pay text := p ->> 'payment';
    v_from date := (p ->> 'from')::date;
    v_to date := (p ->> 'to')::date;
    v_q text := nullif(btrim(p ->> 'search'), '');
    v_sort text := coalesce(p ->> 'sort', 'created');
    v_desc boolean := coalesce(p ->> 'dir', 'desc') = 'desc';
    v_rows jsonb;
    v_total integer;
    v_totals jsonb;
    v_paid boolean;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    v_paid := app.has_permission('sales.view') AND app.has_permission('payments.view');
    -- the payment state is itself a figure: without its right the filter answers nothing, never a hint
    IF v_pay IS NOT NULL AND NOT v_paid THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    -- the folders and their money are each read once, in one statement
    WITH f AS MATERIALIZED (
      SELECT x.* FROM app._marche_folder_rows(NULL) x
       WHERE x.archived = coalesce((p ->> 'archived')::boolean, false)
         AND (cardinality(v_status) = 0 OR x.status = ANY (v_status))
         AND (p ->> 'customer_id' IS NULL OR x.customer_id = (p ->> 'customer_id')::uuid)
         AND (v_to IS NULL OR coalesce(x.start_on, app._casablanca_day(x.created_at)) <= v_to)
         AND (v_from IS NULL OR coalesce(x.end_on, 'infinity'::date) >= v_from)
         AND (v_q IS NULL OR strpos(lower(concat_ws(' ', x.code, x.title, x.customer_name)), lower(v_q)) > 0)
    ),
    m AS MATERIALIZED (SELECT * FROM app._marche_money(ARRAY(SELECT f.project_id FROM f))),
    k AS MATERIALIZED (
      SELECT f.*, m.billed_centimes, m.received_centimes, m.owed_centimes, m.overdue_centimes
        FROM f JOIN m ON m.project_id = f.project_id
       WHERE CASE v_pay WHEN 'none' THEN m.state = 'none' WHEN 'overdue' THEN m.overdue_count > 0 WHEN 'paid' THEN m.state = 'paid'
                        WHEN 'unpaid' THEN m.owed_centimes > 0 ELSE true END
    ),
    page AS MATERIALIZED (
      SELECT * FROM (
        SELECT k.*, row_number() OVER (ORDER BY
                 CASE WHEN NOT v_desc THEN CASE v_sort WHEN 'code' THEN lower(k.code) WHEN 'title' THEN lower(k.title) END END,
                 CASE WHEN v_desc THEN CASE v_sort WHEN 'code' THEN lower(k.code) WHEN 'title' THEN lower(k.title) END END DESC NULLS LAST,
                 CASE WHEN NOT v_desc AND v_sort = 'value' THEN k.value_centimes END,
                 CASE WHEN v_desc AND v_sort = 'value' THEN k.value_centimes END DESC NULLS LAST,
                 CASE WHEN NOT v_desc THEN CASE v_sort WHEN 'start' THEN k.start_on WHEN 'end' THEN k.end_on END END,
                 CASE WHEN v_desc THEN CASE v_sort WHEN 'start' THEN k.start_on WHEN 'end' THEN k.end_on END END DESC NULLS LAST,
                 CASE WHEN NOT v_desc THEN k.created_at END, k.created_at DESC, k.project_id) AS n
          FROM k) o
       ORDER BY o.n OFFSET coalesce((p ->> 'offset')::integer, 0) LIMIT coalesce((p ->> 'limit')::integer, 40)
    )
    SELECT (SELECT coalesce(jsonb_agg(jsonb_build_object('id', page.project_id, 'code', page.code, 'title', page.title, 'customerId', page.customer_id, 'customerName', page.customer_name,
                     'status', page.status, 'archived', page.archived, 'startOn', page.start_on, 'endOn', page.end_on, 'valueCentimes', page.value_centimes,
                     'late', coalesce(page.status = 'in_progress' AND page.end_on < app.today(), false), 'contractId', page.contract_id, 'figures', g.figures)
                     ORDER BY page.n), '[]')
              FROM page JOIN app._marche_figures(ARRAY(SELECT page.project_id FROM page)) g ON g.project_id = page.project_id),
           (SELECT count(*)::integer FROM k),
           (SELECT jsonb_build_object('valueCentimes', coalesce(sum(k.value_centimes), 0)::bigint, 'withoutValue', (count(*) FILTER (WHERE k.value_centimes IS NULL))::integer,
                     'billedCentimes', CASE WHEN app.has_permission('sales.view') THEN coalesce(sum(k.billed_centimes), 0)::bigint END,
                     'receivedCentimes', CASE WHEN v_paid THEN coalesce(sum(k.received_centimes), 0)::bigint END,
                     'owedCentimes', CASE WHEN v_paid THEN coalesce(sum(k.owed_centimes), 0)::bigint END,
                     'overdueCentimes', CASE WHEN v_paid THEN coalesce(sum(k.overdue_centimes), 0)::bigint END) FROM k)
      INTO v_rows, v_total, v_totals;
    RETURN jsonb_build_object('rows', v_rows, 'total', v_total, 'totals', v_totals,
      'canCreate', app.has_permission('contracts.manage'));
  END
  $$;

-- The clients who have a folder, for the filter.
CREATE FUNCTION app.marche_folder_clients() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.customer_id, 'name', x.customer_name) ORDER BY x.customer_name), '[]')
              FROM (SELECT DISTINCT f.customer_id, f.customer_name FROM app._marche_folder_rows(NULL, true) f WHERE f.customer_id IS NOT NULL) x);
  END
  $$;

CREATE FUNCTION app.marche_folder_get(p_project uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    f record;
    v_open boolean;
    v_manage boolean;
    v_costs jsonb;
    a app.project_actuals;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    SELECT * INTO f FROM app._marche_folder_rows(p_project) WHERE p_project IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_open := NOT f.archived AND f.status IN ('draft', 'in_progress')
              AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project AND p.status IN ('draft', 'accepted'));
    v_manage := app.has_permission('contracts.manage');
    IF app.has_permission('costs.view') AND NOT app._payroll_ai_channel() THEN
      a := app.project_actuals(p_project);
      -- the kinds add up to project_actuals.total_cost: stock + materials bought as an expense, hours + labour paid as an expense, the rest
      SELECT jsonb_agg(jsonb_build_object('kind', k.kind, 'centimes', k.c) ORDER BY k.n) INTO v_costs FROM (
        SELECT u.kind, u.n, (coalesce((SELECT sum(l.amount_centimes) FROM app.project_cost_lines(p_project) l
                                        WHERE l.kind = u.kind AND NOT (l.source = 'cost_basis_switch' AND l.kind = 'materials')), 0)
               + CASE u.kind WHEN 'materials' THEN a.materials_centimes WHEN 'labour' THEN a.labour_centimes ELSE 0 END)::bigint AS c
          FROM unnest(ARRAY['materials', 'labour', 'transport', 'subcontracting', 'equipment', 'bank_fees', 'penalties', 'other']) WITH ORDINALITY AS u (kind, n)) k;
    END IF;
    RETURN jsonb_build_object('id', f.project_id, 'code', f.code, 'title', f.title, 'notes', f.notes, 'customerId', f.customer_id, 'customerName', f.customer_name,
      'status', f.status, 'archived', f.archived, 'startOn', f.start_on, 'endOn', f.end_on, 'valueCentimes', f.value_centimes, 'valueVatCentimes', f.value_vat_centimes,
      'late', coalesce(f.status = 'in_progress' AND f.end_on < app.today(), false), 'contractId', f.contract_id, 'contractCount', f.contract_count,
      'figures', (SELECT g.figures FROM app._marche_figures(ARRAY[p_project]) g), 'costKinds', v_costs,
      'can', jsonb_build_object(
        'edit', v_manage AND v_open,
        'start', v_manage AND v_open AND f.status = 'draft',
        'complete', v_open AND f.contract_id IS NULL AND f.status = 'in_progress' AND app.has_permission('projects.close'),   -- never a draft
        'cancel', v_open AND f.contract_id IS NULL AND app.has_permission('projects.close'),
        'reopen', NOT f.archived AND f.contract_id IS NULL AND f.status = 'completed' AND app.has_permission('projects.close'),
        'archive', v_manage,
        'addExpense', v_open AND app.has_permission('expenses.draft'),
        'confirmExpense', app.has_permission('expenses.confirm') AND app.has_permission('expenses.view'),
        'addProduct', v_manage AND v_open,
        'invoice', v_open AND f.customer_id IS NOT NULL AND app.has_permission('sales.manage'),
        'pay', app.has_permission('payments.record') AND app.has_permission('payments.view') AND app.has_permission('sales.view'),
        'linkInvoice', v_manage AND NOT f.archived AND app.has_permission('sales.view'),
        'linkCost', v_open AND app.has_permission('projects.assign_run') AND app.has_permission('costs.view'),
        'linkRun', v_open AND app.has_permission('projects.assign_run')));
  END
  $$;

-- costs.view. Every cost line; the confirmed ones and the two sums without a document (stock, hours) add up to the folder's costs.
CREATE FUNCTION app.marche_folder_expenses(p_project uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    a app.project_actuals;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    PERFORM app.require_permission('costs.view');
    PERFORM app._marche_folder_need(p_project, false);
    a := app.project_actuals(p_project);
    RETURN jsonb_build_object('totalCentimes', a.total_cost_centimes, 'stockCentimes', a.materials_centimes, 'hoursCentimes', a.labour_centimes,
      'basis', (SELECT co.cost_basis FROM public.companies co WHERE co.id = app.current_company_id()),
      'rows', (SELECT coalesce(jsonb_agg(x.j ORDER BY x.d DESC NULLS LAST, x.i), '[]') FROM (
        SELECT l.doc_date AS d, l.id AS i, jsonb_build_object('source', l.source, 'id', l.id, 'docId', l.doc_id, 'on', l.doc_date, 'kind', l.kind,
                 'label', coalesce(e.description, l.label), 'supplierName', coalesce(se.name, sb.name), 'centimes', l.amount_centimes, 'counted', true,
                 'receipt', substring(e.photo_path FROM '^file:(.*)$')) AS j
          FROM app.project_cost_lines(p_project) l
          LEFT JOIN public.expenses e ON l.source = 'expense' AND e.company_id = app.current_company_id() AND e.id = l.id
          LEFT JOIN public.suppliers se ON se.company_id = e.company_id AND se.id = e.supplier_id
          LEFT JOIN public.supplier_invoices b ON l.source = 'supplier_invoice_line' AND b.company_id = app.current_company_id() AND b.id = l.doc_id
          LEFT JOIN public.suppliers sb ON sb.company_id = b.company_id AND sb.id = b.supplier_id
         WHERE NOT (l.source = 'cost_basis_switch' AND l.kind = 'materials')   -- already taken off the stock sum
        UNION ALL
        SELECT coalesce(e.expense_date, app._casablanca_day(e.proposed_at)), e.id, jsonb_build_object('source', 'expense', 'id', e.id, 'docId', e.id, 'on', e.expense_date,
                 'kind', coalesce(e.cost_kind, cat.cost_kind, 'other'), 'label', coalesce(e.description, cat.name, s.name), 'supplierName', s.name,
                 'centimes', e.total_centimes, 'counted', false, 'receipt', substring(e.photo_path FROM '^file:(.*)$'))
          FROM public.expenses e
          LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
          LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
         WHERE e.company_id = app.current_company_id() AND e.project_id = p_project AND e.status IN ('proposed', 'needs_check')) x));
  END
  $$;

CREATE FUNCTION app.marche_folder_products(p_project uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.view');
    PERFORM app._marche_folder_need(p_project, false);
    RETURN (SELECT coalesce(jsonb_agg(jsonb_build_object('source', x.source, 'id', x.id, 'itemId', x.item_id, 'label', x.label, 'sku', x.sku, 'qty', trim_scale(x.qty)::text,
                     'unit', x.unit, 'on', x.made_on, 'unitCostCentimes', CASE WHEN app.has_permission('costs.view') THEN x.unit_cost_centimes END,
                     'status', x.status, 'notes', x.notes) ORDER BY x.made_on DESC, x.id), '[]')
              FROM app._marche_products(ARRAY[p_project]) x);
  END
  $$;

-- sales.view. The invoices and their credit notes; payments (one line per allocation still standing) with payments.view, else null.
CREATE FUNCTION app.marche_folder_invoices(p_project uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_paid boolean;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    PERFORM app.require_permission('sales.view');
    PERFORM app._marche_folder_need(p_project, false);
    v_paid := app.has_permission('payments.view');
    RETURN jsonb_build_object(
      'invoices', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'number', coalesce(i.display_number, i.opening_ref), 'on', i.invoice_date, 'dueOn', i.due_date,
            'customerId', i.customer_id, 'customerName', cu.name, 'isDeposit', i.is_deposit, 'opening', i.kind = 'opening',
            'htCentimes', i.ht_centimes, 'vatCentimes', i.vat_centimes, 'ttcCentimes', i.ttc_centimes, 'creditedCentimes', m.credited_centimes,
            'receivedCentimes', CASE WHEN v_paid THEN m.received_centimes END, 'owedCentimes', CASE WHEN v_paid THEN m.owed_centimes END,
            'overdueDays', CASE WHEN v_paid THEN m.overdue_days END,
            'state', CASE WHEN v_paid OR m.state = 'draft' THEN m.state ELSE 'sent' END,
            'situationId', d.id, 'situationNumber', d.number,
            'canUnlink', l.invoice_id IS NOT NULL OR (i.status = 'draft' AND d.id IS NULL AND i.sales_order_id IS NULL))
            ORDER BY i.status = 'draft' DESC, i.invoice_date DESC NULLS FIRST, i.created_at DESC), '[]')
          FROM app._marche_invoice_money(ARRAY[p_project]) m
          JOIN public.invoices i ON i.id = m.invoice_id
          JOIN public.customers cu ON cu.company_id = i.company_id AND cu.id = i.customer_id
          LEFT JOIN public.marche_invoice_links l ON l.company_id = i.company_id AND l.invoice_id = i.id
          LEFT JOIN public.decomptes d ON d.company_id = i.company_id AND d.invoice_id = i.id),
      'payments', CASE WHEN v_paid THEN (SELECT coalesce(jsonb_agg(jsonb_build_object('id', al.id, 'paymentId', p.id, 'on', p.paid_on, 'method', p.method, 'status', p.status,
            'reference', p.instrument_number, 'centimes', coalesce((al.fiscal_evidence ->> 'gross')::bigint, al.amount_centimes),
            'invoiceId', i.id, 'invoiceNumber', coalesce(i.display_number, i.opening_ref)) ORDER BY p.paid_on DESC, al.created_at DESC, al.id), '[]')
          FROM app._marche_invoices(ARRAY[p_project]) v
          JOIN public.invoices i ON i.id = v.invoice_id
          JOIN public.payment_allocations al ON al.company_id = i.company_id AND al.invoice_id = i.id AND al.released_at IS NULL
          JOIN public.payments p ON p.company_id = al.company_id AND p.id = al.payment_id AND p.status NOT IN ('bounced', 'cancelled')) END);
  END
  $$;

-- What can be filed in this folder: records not filed anywhere yet. At most 30, newest first.
CREATE FUNCTION app.marche_folder_candidates(p_project uuid, p_kind text, p_search text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_customer uuid;
    v_q text := lower(coalesce(btrim(p_search), ''));
  BEGIN
    PERFORM app.require_permission('contracts.view');
    PERFORM app._marche_folder_need(p_project, false);
    c := app.current_company_id();
    IF p_kind = 'invoice' THEN
      PERFORM app.require_permission('sales.view');
      SELECT f.customer_id INTO v_customer FROM app._marche_folder_rows(p_project) f;
      RETURN (SELECT coalesce(jsonb_agg(x.j), '[]') FROM (
        SELECT jsonb_build_object('kind', 'invoice', 'id', i.id, 'label', coalesce(i.display_number, i.opening_ref), 'who', cu.name, 'on', i.invoice_date, 'centimes', i.ttc_centimes) AS j
          FROM public.invoices i JOIN public.customers cu ON cu.company_id = i.company_id AND cu.id = i.customer_id
         WHERE i.company_id = c AND i.kind IN ('invoice', 'opening') AND i.status <> 'cancelled' AND i.project_id IS NULL
           AND i.customer_id = v_customer
           AND NOT EXISTS (SELECT 1 FROM public.marche_invoice_links l WHERE l.invoice_id = i.id)
           AND NOT EXISTS (SELECT 1 FROM public.decomptes d WHERE d.company_id = c AND d.invoice_id = i.id)
           AND strpos(lower(concat_ws(' ', i.display_number, i.opening_ref, cu.name)), v_q) > 0
         ORDER BY i.invoice_date DESC NULLS FIRST, i.id LIMIT 30) x);
    ELSIF p_kind = 'cost' THEN
      PERFORM app.require_permission('costs.view');
      RETURN (SELECT coalesce(jsonb_agg(x.j ORDER BY x.d DESC NULLS LAST, x.id), '[]') FROM (
        SELECT * FROM (
          SELECT e.id, e.expense_date AS d, jsonb_build_object('kind', 'expense', 'id', e.id, 'label', coalesce(e.description, cat.name), 'who', s.name, 'on', e.expense_date, 'centimes', e.total_centimes) AS j,
                 concat_ws(' ', e.description, cat.name, s.name) AS words
            FROM public.expenses e
            LEFT JOIN public.expense_categories cat ON cat.company_id = e.company_id AND cat.id = e.category_id
            LEFT JOIN public.suppliers s ON s.company_id = e.company_id AND s.id = e.supplier_id
           WHERE e.company_id = c AND e.status = 'confirmed' AND e.project_id IS NULL
          UNION ALL
          SELECT l.id, b.invoice_date, jsonb_build_object('kind', 'supplier_invoice_line', 'id', l.id, 'label', coalesce(nullif(btrim(l.description), ''), b.supplier_ref), 'who', s.name,
                 'on', b.invoice_date, 'centimes', l.line_total_centimes), concat_ws(' ', l.description, b.supplier_ref, s.name)
            FROM public.supplier_invoice_lines l
            JOIN public.supplier_invoices b ON b.company_id = l.company_id AND b.id = l.supplier_invoice_id
            LEFT JOIN public.suppliers s ON s.company_id = b.company_id AND s.id = b.supplier_id
           WHERE l.company_id = c AND l.item_id IS NULL AND l.project_id IS NULL AND b.status = 'confirmed' AND b.kind = 'invoice') u
         WHERE strpos(lower(u.words), v_q) > 0 ORDER BY u.d DESC NULLS LAST, u.id LIMIT 30) x);
    ELSIF p_kind = 'run' THEN
      RETURN (SELECT coalesce(jsonb_agg(x.j), '[]') FROM (
        SELECT jsonb_build_object('kind', 'run', 'id', r.id, 'label', pr.name, 'who', r.year || '/' || r.number, 'on', app._casablanca_day(r.created_at), 'centimes', NULL) AS j
          FROM public.production_runs r JOIN public.products pr ON pr.company_id = r.company_id AND pr.id = r.product_id
         WHERE r.company_id = c AND r.project_id IS NULL AND r.status <> 'cancelled' AND strpos(lower(concat_ws(' ', pr.name, r.year || '/' || r.number)), v_q) > 0
         ORDER BY r.created_at DESC, r.id LIMIT 30) x);
    END IF;
    RAISE EXCEPTION 'invalid_event';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Writes
-- ---------------------------------------------------------------------------------------------

-- Create (p_project null) or edit. Fields: code, title, customer_id, start_on, end_on, value_centimes (VAT included), vat_rate_bp, notes, start (create only:
-- straight to "in progress"). On an edit a key left out stays. A contract's folder keeps its contract's reference, client, dates and value:
-- only title and notes are edited there.
CREATE FUNCTION app.marche_folder_save_once(p_event uuid, p_project uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    r record;
    fo public.marche_folders%ROWTYPE;
    v_contract uuid;
    v_customer uuid;
    v_value bigint;
    v_rate integer;
    v_vat bigint;
    v_year integer := extract(year FROM app.today())::integer;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_fields)::text);
    v := app._event_begin(p_event, 'marche_folder_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._json_keys(p_fields, ARRAY['code', 'title', 'customer_id', 'start_on', 'end_on', 'value_centimes', 'vat_rate_bp', 'notes', 'start']);
    IF p_project IS NULL THEN
      IF app._j_text(p_fields, 'code') IS NULL OR app._j_text(p_fields, 'title') IS NULL OR app._j_uuid(p_fields, 'customer_id') IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      INSERT INTO public.projects (company_id, number, year, name, photo_path, created_by)
      VALUES (c, app.next_document_number(c, 'project', v_year), v_year, left(app._j_text(p_fields, 'title'), 120), 'placeholder:web', app.current_user_id())
      RETURNING id INTO v;
      fo.project_id := v;
    ELSE
      PERFORM app._marche_folder_need(p_project, true);
      v := p_project;
      SELECT * INTO r FROM app._marche_folder_rows(v);
      v_contract := r.contract_id;
      IF v_contract IS NOT NULL AND p_fields ?| ARRAY['code', 'customer_id', 'start_on', 'end_on', 'value_centimes', 'vat_rate_bp', 'start'] THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      SELECT * INTO fo FROM public.marche_folders x WHERE x.company_id = c AND x.project_id = v FOR UPDATE;
      -- the client stays the one of the invoices already in the folder
      v_customer := app._j_uuid(p_fields, 'customer_id');
      IF p_fields ? 'customer_id' AND v_customer IS DISTINCT FROM r.customer_id AND EXISTS (SELECT 1 FROM app._marche_invoices(ARRAY[v])) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
    END IF;
    PERFORM app._project_apply_fields(v, jsonb_strip_nulls(jsonb_build_object('name', p_fields -> 'title', 'customer_id', p_fields -> 'customer_id', 'description', p_fields -> 'notes')));

    IF p_fields ? 'code' THEN fo.code := app._j_text(p_fields, 'code'); END IF;
    IF p_fields ? 'start_on' THEN fo.start_on := app._j_date(p_fields, 'start_on'); END IF;
    IF p_fields ? 'end_on' THEN fo.end_on := app._j_date(p_fields, 'end_on'); END IF;
    IF fo.end_on < fo.start_on THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF length(fo.code) > 60 OR (fo.code IS NULL AND v_contract IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF fo.code IS NOT NULL AND EXISTS (SELECT 1 FROM public.contracts k WHERE k.company_id = c AND k.number = fo.code AND k.project_id <> v) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    BEGIN
      INSERT INTO public.marche_folders AS m (project_id, company_id, code, start_on, end_on, created_by)
      VALUES (v, c, fo.code, fo.start_on, fo.end_on, app.current_user_id())
      ON CONFLICT (project_id) DO UPDATE SET code = EXCLUDED.code, start_on = EXCLUDED.start_on, end_on = EXCLUDED.end_on, updated_at = now();
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_document';
    END;

    IF p_fields ? 'value_centimes' THEN
      v_value := app._j_bigint(p_fields, 'value_centimes');
      v_rate := coalesce(app._j_int(p_fields, 'vat_rate_bp'), 2000);
      IF v_value < 0 OR v_value > 100000000000000 OR v_rate NOT BETWEEN 0 AND 10000 OR (v_value IS NULL AND EXISTS (SELECT 1 FROM public.projects p WHERE p.id = v AND p.status = 'accepted')) THEN
        RAISE EXCEPTION 'invalid_amount';
      END IF;
      v_vat := coalesce(round(v_value::numeric * v_rate / (10000 + v_rate)), 0)::bigint;
      -- the project's own sale price: its Bilan and this folder always say the same value (the frozen budget keeps the first one)
      UPDATE public.projects SET sale_price_centimes = v_value, sale_vat_centimes = v_vat
       WHERE company_id = c AND id = v AND (sale_price_centimes, sale_vat_centimes) IS DISTINCT FROM (v_value, v_vat);
    END IF;
    IF p_project IS NULL AND coalesce((p_fields ->> 'start')::boolean, false) THEN
      PERFORM app._marche_folder_start(v);
    END IF;
    RETURN app._event_end(p_event, 'marche_folder_save', h, v);
  END
  $$;

-- draft -> in progress: what app.accept_project does (0066), with the value already typed.
CREATE FUNCTION app._marche_folder_start(p_project uuid) RETURNS void
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.projects%ROWTYPE;
  BEGIN
    SELECT * INTO p FROM public.projects x WHERE x.company_id = app.current_company_id() AND x.id = p_project FOR UPDATE;
    IF p.status <> 'draft' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p.sale_price_centimes IS NULL THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    UPDATE public.projects SET status = 'accepted', accepted_at = now() WHERE id = p.id;
    INSERT INTO public.project_budgets AS b (project_id, company_id, planned_sale_price_centimes, planned_sale_vat_centimes, frozen_at)
    VALUES (p.id, p.company_id, p.sale_price_centimes, p.sale_vat_centimes, now())
    ON CONFLICT (project_id) DO UPDATE SET planned_sale_price_centimes = EXCLUDED.planned_sale_price_centimes,
      planned_sale_vat_centimes = EXCLUDED.planned_sale_vat_centimes, frozen_at = EXCLUDED.frozen_at;
  END
  $$;

-- in_progress (start a draft, or reopen a completed one), completed, cancelled (with a reason). A contract's folder follows its contract.
CREATE FUNCTION app.marche_folder_set_status(p_project uuid, p_status text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    f record;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    SELECT * INTO f FROM app._marche_folder_rows(p_project) WHERE p_project IS NOT NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF f.contract_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF f.archived THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
    IF p_status = 'in_progress' AND f.status = 'draft' THEN
      PERFORM app.require_permission('contracts.manage');
      PERFORM app._marche_folder_start(p_project);
    ELSIF p_status = 'in_progress' THEN
      PERFORM app.reopen_project(p_project);
    ELSIF p_status = 'completed' THEN
      PERFORM app.close_project(p_project);
    ELSIF p_status = 'cancelled' THEN
      PERFORM app.cancel_project(p_project, p_reason);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

CREATE FUNCTION app.marche_folder_archive(p_project uuid, p_archived boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    PERFORM app._marche_folder_need(p_project, false);
    UPDATE public.projects SET filing_state = CASE WHEN p_archived THEN 'archived' ELSE 'active' END, filing_version = filing_version + 1
     WHERE company_id = app.current_company_id() AND id = p_project AND filing_state = CASE WHEN p_archived THEN 'active' ELSE 'archived' END;
  END
  $$;

-- An expense of the folder, proposed like any other (it counts, is numbered and takes the money once confirmed). A wrong amount or date is refused here,
-- not left "to check". Same event -> the same expense.
CREATE FUNCTION app.marche_folder_expense_once(p_event uuid, p_project uuid, p_photo text, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    h text;
    v uuid;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_date date;
    v_kind text;
    v_text text;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    PERFORM app.require_permission('expenses.draft');
    h := md5(jsonb_build_array(p_project, p_photo, p_fields)::text);
    v := app._event_begin(p_event, 'marche_folder_expense', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._marche_folder_need(p_project, true);
    PERFORM app._json_keys(p_fields, ARRAY['expense_date', 'kind', 'description', 'total_centimes', 'vat_centimes', 'vat_rate_bp', 'supplier_id']);
    v_total := app._j_bigint(p_fields, 'total_centimes');
    v_vat := coalesce(app._j_bigint(p_fields, 'vat_centimes'), 0);
    v_rate := app._j_int(p_fields, 'vat_rate_bp');
    v_date := app._j_date(p_fields, 'expense_date');
    v_kind := app._j_text(p_fields, 'kind');
    v_text := app._j_text(p_fields, 'description');
    IF v_total IS NULL OR v_total < 1 OR v_vat < 0 OR v_vat > v_total THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF v_date IS NULL OR v_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_kind IS NULL OR v_kind NOT IN ('materials', 'labour', 'transport', 'subcontracting', 'equipment', 'bank_fees', 'penalties', 'other') OR v_text IS NULL OR length(v_text) > 300 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_fields ->> 'supplier_id' IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = app.current_company_id() AND s.id = app._j_uuid(p_fields, 'supplier_id')) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v := app.propose_expense(p_event, coalesce(p_photo, 'placeholder:web'), NULL, jsonb_build_object('total_centimes', v_total, 'vat_centimes', v_vat, 'vat_rate_bp', v_rate,
           'expense_date', v_date, 'supplier_id', app._j_uuid(p_fields, 'supplier_id'), 'project_id', p_project));
    UPDATE public.expenses SET cost_kind = v_kind, description = v_text WHERE company_id = app.current_company_id() AND id = v AND status IN ('proposed', 'needs_check');
    RETURN app._event_end(p_event, 'marche_folder_expense', h, v);
  END
  $$;

-- A product noted by hand: new (p_id null) or changed. unit_cost_centimes is only read from someone who may see costs.
CREATE FUNCTION app.marche_folder_product_once(p_event uuid, p_project uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    h text;
    v uuid;
    x public.marche_products%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_project, p_id, p_fields)::text);
    v := app._event_begin(p_event, 'marche_folder_product', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app._marche_folder_need(p_project, true);
    PERFORM app._json_keys(p_fields, ARRAY['item_id', 'label', 'sku', 'qty', 'unit', 'made_on', 'unit_cost_centimes', 'status', 'notes']);
    IF p_id IS NOT NULL THEN
      SELECT * INTO x FROM public.marche_products m WHERE m.company_id = c AND m.project_id = p_project AND m.id = p_id FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    x.item_id := app._j_uuid(p_fields, 'item_id');
    x.label := app._j_text(p_fields, 'label');
    x.sku := app._j_text(p_fields, 'sku');
    x.qty := app._j_num(p_fields, 'qty');
    x.unit := app._j_text(p_fields, 'unit');
    x.made_on := app._j_date(p_fields, 'made_on');
    x.status := app._j_text(p_fields, 'status');
    x.notes := coalesce(app._j_text(p_fields, 'notes'), '');
    IF p_fields ? 'unit_cost_centimes' AND app.has_permission('costs.view') THEN
      x.unit_cost_centimes := app._j_bigint(p_fields, 'unit_cost_centimes');
    END IF;
    IF x.label IS NULL OR length(x.label) > 200 OR length(x.sku) > 60 OR length(x.unit) > 20 OR length(x.notes) > 2000
       OR x.qty IS NULL OR x.qty <= 0 OR x.qty >= 1000000000000 OR x.qty <> round(x.qty, 3)
       OR x.status IS NULL OR x.status NOT IN ('in_production', 'finished', 'delivered') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF x.made_on IS NULL OR (x.made_on > app.today() AND x.status <> 'in_production') THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF x.unit_cost_centimes NOT BETWEEN 0 AND 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF x.item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = c AND i.id = x.item_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_id IS NULL THEN
      INSERT INTO public.marche_products (company_id, project_id, item_id, label, sku, qty, unit, made_on, unit_cost_centimes, status, notes, created_by)
      VALUES (c, p_project, x.item_id, x.label, x.sku, x.qty, x.unit, x.made_on, x.unit_cost_centimes, x.status, x.notes, app.current_user_id())
      RETURNING id INTO v;
    ELSE
      UPDATE public.marche_products SET item_id = x.item_id, label = x.label, sku = x.sku, qty = x.qty, unit = x.unit, made_on = x.made_on,
             unit_cost_centimes = x.unit_cost_centimes, status = x.status, notes = x.notes, updated_at = now()
       WHERE id = p_id;
      v := p_id;
    END IF;
    RETURN app._event_end(p_event, 'marche_folder_product', h, v);
  END
  $$;

CREATE FUNCTION app.marche_folder_product_delete(p_project uuid, p_id uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('contracts.manage');
    PERFORM app._marche_folder_need(p_project, true);
    DELETE FROM public.marche_products WHERE company_id = app.current_company_id() AND project_id = p_project AND id = p_id;
  END
  $$;

-- File an existing record in the folder (p_on true) or take it out. invoice: a draft changes its project, a posted one gets a link; expense and
-- supplier_invoice_line: app.assign_cost_to_project; run: app.assign_run_to_project (into a folder only). Already there / already out: nothing to do.
CREATE FUNCTION app.marche_folder_file(p_project uuid, p_kind text, p_id uuid, p_on boolean) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    i public.invoices%ROWTYPE;
    v_customer uuid;
    v_now uuid;
  BEGIN
    PERFORM app.require_permission('contracts.view');
    c := app.current_company_id();
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_kind = 'invoice' THEN
      PERFORM app.require_permission('contracts.manage');
      PERFORM app.require_permission('sales.view');
      PERFORM app._marche_folder_need(p_project, false);
      SELECT * INTO i FROM public.invoices x WHERE x.company_id = c AND x.id = p_id AND x.kind IN ('invoice', 'opening') FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      SELECT f.customer_id INTO v_customer FROM app._marche_folder_rows(p_project) f;
      SELECT l.project_id INTO v_now FROM public.marche_invoice_links l WHERE l.company_id = c AND l.invoice_id = i.id;
      IF p_on THEN
        IF p_project IN (i.project_id, v_now) THEN
          RETURN;
        END IF;
        IF i.status = 'cancelled' THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
        IF i.customer_id IS DISTINCT FROM v_customer THEN
          RAISE EXCEPTION 'partner_mismatch';
        END IF;
        IF i.project_id IS NOT NULL OR v_now IS NOT NULL OR EXISTS (SELECT 1 FROM public.decomptes d WHERE d.company_id = c AND d.invoice_id = i.id) THEN
          RAISE EXCEPTION 'document_linked';
        END IF;
        IF i.status = 'draft' THEN
          UPDATE public.invoices SET project_id = p_project WHERE id = i.id;
        ELSE
          INSERT INTO public.marche_invoice_links (invoice_id, company_id, project_id, created_by) VALUES (i.id, c, p_project, app.current_user_id());
        END IF;
      ELSIF v_now = p_project THEN
        DELETE FROM public.marche_invoice_links WHERE company_id = c AND invoice_id = i.id;
      ELSIF i.project_id = p_project THEN
        IF i.status <> 'draft' OR i.sales_order_id IS NOT NULL OR EXISTS (SELECT 1 FROM public.decomptes d WHERE d.company_id = c AND d.invoice_id = i.id) THEN
          RAISE EXCEPTION 'invalid_transition';
        END IF;
        UPDATE public.invoices SET project_id = NULL WHERE id = i.id;
      END IF;
    ELSIF p_kind IN ('expense', 'supplier_invoice_line') THEN
      PERFORM app._marche_folder_need(p_project, true);
      SELECT x.project_id INTO v_now FROM (
        SELECT e.project_id FROM public.expenses e WHERE p_kind = 'expense' AND e.company_id = c AND e.id = p_id
        UNION ALL
        SELECT l.project_id FROM public.supplier_invoice_lines l WHERE p_kind = 'supplier_invoice_line' AND l.company_id = c AND l.id = p_id) x;
      -- never taken from (or out of) another project by this door
      IF v_now IS NOT NULL AND v_now <> p_project THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      PERFORM app.assign_cost_to_project(p_kind, p_id, CASE WHEN p_on THEN p_project END);
    ELSIF p_kind = 'run' AND p_on THEN
      PERFORM app._marche_folder_need(p_project, true);
      SELECT r.project_id INTO v_now FROM public.production_runs r WHERE r.company_id = c AND r.id = p_id;
      IF v_now IS NOT NULL AND v_now <> p_project THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
      PERFORM app.assign_run_to_project(p_id, p_project);
    ELSE
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

-- invoices.create for a project: app.create_invoice_checked_once with the project (null = that function, unchanged).
CREATE FUNCTION app.create_project_invoice_once(p_event uuid, p_customer uuid, p_lines jsonb, p_invoice date, p_due date, p_order uuid, p_expected_ttc boolean, p_project uuid) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('sales.manage');
    IF p_project IS NULL THEN
      RETURN app.create_invoice_checked_once(p_event, p_customer, p_lines, p_invoice, p_due, p_order, p_expected_ttc);
    END IF;
    IF p_order IS NOT NULL THEN   -- an order's invoice takes the order's own project
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app.can_see_project(p_project) IS NOT TRUE THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    h := md5(jsonb_build_array(p_customer, p_lines, p_invoice, p_due, p_project)::text);
    v := app._event_begin(p_event, 'invoice_create', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project AND (p.filing_state <> 'active')) THEN
      RAISE EXCEPTION 'project_closed';
    END IF;
    IF EXISTS (SELECT 1 FROM public.projects p WHERE p.id = p_project AND p.customer_id <> p_customer) THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    v := app.create_invoice(p_customer, p_lines, p_invoice, p_due, NULL, p_project);
    IF p_expected_ttc IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = v AND i.prices_include_vat = p_expected_ttc) THEN
      RAISE EXCEPTION 'price_basis_changed';
    END IF;
    RETURN app._event_end(p_event, 'invoice_create', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------------------------------

DO $grants$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND (p.proname LIKE '\_marche\_folder%' OR p.proname IN ('_marche_invoices', '_marche_invoice_money', '_marche_money', '_marche_products', '_marche_figures')
               OR p.proname LIKE 'marche\_folder%' OR p.proname = 'create_project_invoice_once') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    IF f::text NOT LIKE '%\_marche\_%' OR f::text LIKE 'app.marche%' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
    END IF;
  END LOOP;
END $grants$;
