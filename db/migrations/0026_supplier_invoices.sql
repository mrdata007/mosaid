-- 0026: supplier invoices by photo, supplier credit notes, supplier opening balances
-- (Plan 3 Task 8, design D2, D3, D4).
--
-- supplier_invoices (kind invoice | credit_note | opening) + supplier_invoice_lines.
--   proposed / needs_check -> confirmed / rejected. The AI never posts: a photo gives a proposal
--   (app.propose_supplier_invoice, purchases.draft, shop-safe) that never fails on content (the
--   first problem is stored as check_reason, status needs_check); stock changes only in
--   app.confirm_supplier_invoice (purchases.post), called by a person.
--   Amounts: the TTC total and the VAT amount AS PRINTED, per line and on the header (never
--   recomputed); vat_rate_bp is only an optional label for the TVA summary (Task 13).
--   Our registration number: series 'supplier_invoice' (invoices and credit notes), year of the
--   CONFIRMATION day, given at confirmation. Openings have no number.
--
-- Machine checks at confirmation: supplier and reference set (invalid_event); date set and not in
-- the future (invalid_date); at least one line (empty_document); sum of line totals = header total
-- and sum of line VAT = header VAT (totals_mismatch); same supplier + same reference (trimmed,
-- case-insensitive) + same kind already confirmed (duplicate_document); every project open
-- (project_closed). Effects per line:
--   * invoice, item line matched to a posted receipt line (same supplier, same item, one invoice
--     line per receipt line -> document_linked): the difference between the invoice line on the
--     company basis (TTC, or TTC - VAT for 'ht') and the receipt's ledger value is stored in
--     price_diff_centimes. When the item still has stock it is posted as ONE revaluation movement
--     (qty 0, source 'supplier_invoice_line'; price_diff_posted true). When the stock is gone, or
--     the change would make the item's value negative, it is only stored (false) [D1 risk 4].
--     Difference 0: nothing posted, price_diff_posted NULL.
--   * invoice, item line not matched -> received now: one posted receipt for all such lines, at
--     p_receive_location_id or the default warehouse, dated the invoice date, through the same
--     posting as app.post_receipt (number from 'receipt'); the invoice line is then matched to it.
--     A batch-tracked item cannot be received this way (batch_required: receive it first).
--   * line without an item: no stock; its project (if any) is a job cost (Task 13).
--   * credit note: amounts typed positive; corrects_id optional (a confirmed invoice of the same
--     supplier, else invalid_event); the credit notes on one invoice never exceed its total
--     (over_credit). return_qty on an item line -> a supplier_return movement out of the location at
--     CMUP (batch-tracked -> batch_required). A credit note without return_qty changes no stock
--     value [Call: a price reduction on goods already in stock is not revalued here].
-- Openings: app.set_supplier_opening_balance (purchases.post), one per supplier (already_decided),
--   kind opening, confirmed at once, no lines, no VAT, no number, no photo.
-- app.assign_cost_to_project('supplier_invoice_line', line, project) (projects.assign_run): lines
--   without an item only; the project the line leaves and the one it joins must both be open.
--
-- The revaluation of a price difference is written by app._post_revaluation (internal): it is a
-- value-only row, which app._post_stock_movement refuses by design (0020).
--
-- Confirmed / rejected rows are immutable for every role (app.tg_posted_immutable), except
-- supplier_invoice_lines.project_id. app._receipt_linked (0025) restated: a receipt matched by a
-- confirmed invoice cannot be cancelled (document_linked).
--
-- Lock order: invoice row -> the corrected invoice / matched receipts -> counters -> item_costs ->
-- stock_levels.

-- ---------------------------------------------------------------------------------------------
-- 1. Types and tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.payable_kind AS ENUM ('invoice', 'credit_note', 'opening');
CREATE TYPE app.proposal_doc_status AS ENUM ('proposed', 'needs_check', 'confirmed', 'rejected');
ALTER TYPE app.payable_kind OWNER TO app_owner;
ALTER TYPE app.proposal_doc_status OWNER TO app_owner;

CREATE TABLE public.supplier_invoices (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  kind            app.payable_kind NOT NULL,
  number          integer CHECK (number >= 1),
  year            integer,
  supplier_id     uuid,
  supplier_ref    text CHECK (supplier_ref IS NULL OR btrim(supplier_ref) <> ''),
  invoice_date    date,
  due_date        date,
  total_centimes  bigint CHECK (total_centimes >= 0),
  vat_centimes    bigint CHECK (vat_centimes >= 0),
  status          app.proposal_doc_status NOT NULL DEFAULT 'proposed',
  check_reason    text,
  photo_path      text CHECK (photo_path IS NULL OR btrim(photo_path) <> ''),
  ai_proposal_id  uuid,
  client_event_id uuid,
  corrects_id     uuid,
  proposed_by     uuid NOT NULL,
  proposed_at     timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid,
  decided_at      timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  UNIQUE (company_id, year, number),
  CHECK (vat_centimes <= total_centimes),
  CHECK ((status = 'needs_check') = (check_reason IS NOT NULL)),
  CHECK ((status IN ('confirmed', 'rejected')) = (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK (corrects_id IS NULL OR kind = 'credit_note'),
  CHECK (CASE WHEN kind = 'opening'
              THEN number IS NULL AND photo_path IS NULL AND status = 'confirmed' AND supplier_id IS NOT NULL
                   AND vat_centimes = 0 AND total_centimes > 0 AND invoice_date IS NOT NULL
              ELSE photo_path IS NOT NULL
                   AND (status <> 'confirmed' OR (number IS NOT NULL AND supplier_id IS NOT NULL AND supplier_ref IS NOT NULL
                                                  AND invoice_date IS NOT NULL AND total_centimes IS NOT NULL
                                                  AND vat_centimes IS NOT NULL))
                   AND (status = 'confirmed' OR number IS NULL)
         END),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, corrects_id) REFERENCES public.supplier_invoices (company_id, id),
  FOREIGN KEY (company_id, proposed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id)
);
-- Backstops of duplicate_document and of "one opening per supplier".
CREATE UNIQUE INDEX supplier_invoices_ref_uq ON public.supplier_invoices (company_id, supplier_id, kind, lower(btrim(supplier_ref)))
  WHERE status = 'confirmed' AND kind <> 'opening';
CREATE UNIQUE INDEX supplier_invoices_opening_uq ON public.supplier_invoices (company_id, supplier_id) WHERE kind = 'opening';
CREATE INDEX supplier_invoices_corrects_idx ON public.supplier_invoices (company_id, corrects_id) WHERE corrects_id IS NOT NULL;

CREATE TABLE public.supplier_invoice_lines (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  supplier_invoice_id uuid NOT NULL,
  position            integer NOT NULL CHECK (position >= 1),
  item_id             uuid,
  description         text,
  unit_id             uuid,
  qty                 numeric(14,3) CHECK (qty > 0),
  line_total_centimes bigint CHECK (line_total_centimes >= 0),
  vat_centimes        bigint CHECK (vat_centimes >= 0),
  vat_rate_bp         integer CHECK (vat_rate_bp BETWEEN 0 AND 10000),
  receipt_line_id     uuid,
  return_qty          numeric(14,3) CHECK (return_qty > 0),
  project_id          uuid,
  stock_movement_id   uuid REFERENCES public.stock_movements (id),
  price_diff_centimes bigint,
  price_diff_posted   boolean,
  CHECK (vat_centimes <= line_total_centimes),
  CHECK (project_id IS NULL OR item_id IS NULL),
  CHECK (return_qty IS NULL OR item_id IS NOT NULL),
  UNIQUE (company_id, id),
  UNIQUE (supplier_invoice_id, position),
  FOREIGN KEY (company_id, supplier_invoice_id) REFERENCES public.supplier_invoices (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, unit_id) REFERENCES public.units (company_id, id),
  FOREIGN KEY (company_id, receipt_line_id) REFERENCES public.receipt_lines (company_id, id),
  FOREIGN KEY (company_id, project_id) REFERENCES public.projects (company_id, id)
);
CREATE INDEX supplier_invoice_lines_receipt_idx ON public.supplier_invoice_lines (company_id, receipt_line_id) WHERE receipt_line_id IS NOT NULL;
CREATE INDEX supplier_invoice_lines_project_idx ON public.supplier_invoice_lines (company_id, project_id) WHERE project_id IS NOT NULL;

ALTER TABLE public.supplier_invoices OWNER TO app_owner;
ALTER TABLE public.supplier_invoice_lines OWNER TO app_owner;

CREATE TRIGGER supplier_invoices_immutable BEFORE UPDATE OR DELETE ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check');
CREATE TRIGGER supplier_invoice_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'supplier_invoices', 'supplier_invoice_id', 'proposed,needs_check', 'project_id');

ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_invoice_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY supplier_invoices_select ON public.supplier_invoices FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
CREATE POLICY supplier_invoice_lines_select ON public.supplier_invoice_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view')));
GRANT SELECT ON public.supplier_invoices, public.supplier_invoice_lines TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.supplier_invoice_lines
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helpers
-- ---------------------------------------------------------------------------------------------

-- Value-only correction of one item, owned by a document (not granted). Returns NULL (and writes
-- nothing) when the item has no stock or the change would make its value negative.
CREATE FUNCTION app._post_revaluation(p_item_id uuid, p_delta bigint, p_source_type text, p_source_id uuid, p_reason text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_qty numeric;
    v_value bigint;
    v_id uuid;
  BEGIN
    IF p_delta IS NULL OR p_delta = 0 THEN
      RAISE EXCEPTION 'invalid_movement';
    END IF;
    PERFORM 1 FROM public.companies c WHERE c.id = v_company FOR SHARE;
    SELECT o_qty, o_value INTO v_qty, v_value FROM app._lock_item_costs(v_company, p_item_id);
    IF v_qty = 0 OR v_value + p_delta < 0 THEN
      RETURN NULL;
    END IF;
    UPDATE public.item_costs
       SET total_value_centimes = total_value_centimes + p_delta
     WHERE company_id = v_company AND item_id = p_item_id;
    INSERT INTO public.stock_movements (
      company_id, item_id, location_id, batch_id, movement_type, qty_base, value_centimes, vat_centimes,
      source_type, source_id, project_id, reason, created_by
    ) VALUES (
      v_company, p_item_id, NULL, NULL, 'revaluation', 0, p_delta, 0,
      p_source_type, p_source_id, NULL, p_reason, app.current_user_id()
    ) RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Lines of a supplier document. p_strict = a manager's edit (any problem raises), otherwise a
-- proposal (content problems become NULLs; the first reason is returned). Keys: item_id,
-- description, unit_id, qty, line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id,
-- return_qty, project_id. A wrong json type is always invalid_event.
CREATE FUNCTION app._insert_supplier_invoice_lines(p_invoice_id uuid, p_kind app.payable_kind, p_lines jsonb, p_strict boolean)
  RETURNS text
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    l jsonb;
    pos integer := 0;
    v_reason text;
    v_note text;
    v_item uuid;
    v_unit uuid;
    v_qty numeric;
    v_ret numeric;
    v_total bigint;
    v_vat bigint;
    v_rate integer;
    v_rline uuid;
    v_project uuid;
  BEGIN
    PERFORM app._json_array(p_lines);
    FOR l IN SELECT e FROM jsonb_array_elements(p_lines) AS e LOOP
      pos := pos + 1;
      v_note := NULL;
      PERFORM app._json_keys(l, ARRAY['item_id', 'description', 'unit_id', 'qty', 'line_total_centimes', 'vat_centimes',
                                      'vat_rate_bp', 'receipt_line_id', 'return_qty', 'project_id']);
      v_item := app._j_uuid(l, 'item_id');
      v_unit := app._j_uuid(l, 'unit_id');
      v_qty := app._j_num(l, 'qty');
      v_ret := app._j_num(l, 'return_qty');
      v_total := app._j_bigint(l, 'line_total_centimes');
      v_vat := app._j_bigint(l, 'vat_centimes');
      v_rate := app._j_int(l, 'vat_rate_bp');
      v_rline := app._j_uuid(l, 'receipt_line_id');
      v_project := app._j_uuid(l, 'project_id');

      IF v_item IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.items i WHERE i.company_id = v_company AND i.id = v_item) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_item := NULL;
        v_note := 'unknown_item';
      END IF;
      IF v_unit IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.units u WHERE u.company_id = v_company AND u.id = v_unit) THEN
        IF p_strict THEN RAISE EXCEPTION 'not_found'; END IF;
        v_unit := NULL;
        v_note := coalesce(v_note, 'unknown_unit');
      END IF;
      IF v_unit IS NULL AND v_item IS NOT NULL THEN
        SELECT i.base_unit_id INTO v_unit FROM public.items i WHERE i.company_id = v_company AND i.id = v_item;
      END IF;
      IF v_qty IS NOT NULL AND (v_qty <= 0 OR v_qty >= 100000000000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_quantity'; END IF;
        v_qty := NULL;
        v_note := coalesce(v_note, 'invalid_qty');
      END IF;
      IF v_ret IS NOT NULL AND (v_ret <= 0 OR v_ret >= 100000000000 OR v_item IS NULL OR p_kind <> 'credit_note') THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_ret <= 0 OR v_ret >= 100000000000 THEN 'invalid_quantity' ELSE 'invalid_event' END;
        END IF;
        v_ret := NULL;
        v_note := coalesce(v_note, 'invalid_line');
      END IF;
      IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
         OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_amount'; END IF;
        v_total := NULL;
        v_vat := NULL;
        v_note := coalesce(v_note, 'invalid_amount');
      END IF;
      IF v_rate IS NOT NULL AND (v_rate < 0 OR v_rate > 10000) THEN
        IF p_strict THEN RAISE EXCEPTION 'invalid_rate'; END IF;
        v_rate := NULL;
        v_note := coalesce(v_note, 'invalid_rate');
      END IF;
      IF v_rline IS NOT NULL AND (
           p_kind <> 'invoice' OR v_item IS NULL
           OR NOT EXISTS (SELECT 1 FROM public.receipt_lines rl WHERE rl.company_id = v_company AND rl.id = v_rline)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN p_kind <> 'invoice' OR v_item IS NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_rline := NULL;
        v_note := coalesce(v_note, 'unknown_receipt_line');
      END IF;
      IF v_project IS NOT NULL AND (
           v_item IS NOT NULL
           OR NOT EXISTS (SELECT 1 FROM public.projects p WHERE p.company_id = v_company AND p.id = v_project)) THEN
        IF p_strict THEN
          RAISE EXCEPTION '%', CASE WHEN v_item IS NOT NULL THEN 'invalid_event' ELSE 'not_found' END;
        END IF;
        v_project := NULL;
        v_note := coalesce(v_note, 'invalid_project');
      END IF;

      INSERT INTO public.supplier_invoice_lines (company_id, supplier_invoice_id, position, item_id, description, unit_id, qty,
                                                 line_total_centimes, vat_centimes, vat_rate_bp, receipt_line_id, return_qty, project_id)
      VALUES (v_company, p_invoice_id, pos, v_item, app._j_text(l, 'description'), v_unit, v_qty,
              v_total, v_vat, v_rate, v_rline, v_ret, v_project);
      v_reason := coalesce(v_reason, v_note);
    END LOOP;
    RETURN v_reason;
  END
  $$;

-- The machine checks that do not raise: the first problem of a proposed document, or NULL.
CREATE FUNCTION app._supplier_invoice_reason(p_invoice_id uuid) RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    s public.supplier_invoices%ROWTYPE;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
  BEGIN
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_invoice_id;
    IF s.supplier_id IS NULL THEN
      RETURN 'no_supplier';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RETURN 'invalid_date';
    END IF;
    IF s.supplier_ref IS NULL THEN
      RETURN 'no_reference';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RETURN 'duplicate_document';
    END IF;
    SELECT sum(l.line_total_centimes), sum(l.vat_centimes),
           count(*) FILTER (WHERE l.line_total_centimes IS NULL OR l.vat_centimes IS NULL)
      INTO v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines l WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR coalesce(v_sum, 0) <> s.total_centimes OR coalesce(v_vat, 0) <> s.vat_centimes THEN
      RETURN 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoice_lines l JOIN public.projects p ON p.id = l.project_id
          WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id AND p.status IN ('closed', 'cancelled')) THEN
      RETURN 'project_closed';
    END IF;
    RETURN NULL;
  END
  $$;

-- Restated from 0025: a receipt is linked when a line of a CONFIRMED supplier document points at
-- one of its lines.
CREATE OR REPLACE FUNCTION app._receipt_linked(p_receipt_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.supplier_invoice_lines il
        JOIN public.supplier_invoices si ON si.id = il.supplier_invoice_id
        JOIN public.receipt_lines rl ON rl.id = il.receipt_line_id
       WHERE rl.company_id = app.current_company_id() AND rl.receipt_id = p_receipt_id AND si.status = 'confirmed')
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Proposal, edit, reject
-- ---------------------------------------------------------------------------------------------

-- purchases.draft (shop-safe). Header keys: supplier_id, supplier_ref, invoice_date, due_date,
-- total_centimes, vat_centimes, corrects_id. Photo required (blank -> invalid_event); kind opening
-- -> invalid_event (openings have their own function). Unknown supplier / corrected invoice ->
-- stored NULL with a reason. Idempotent on client_event_id; returns only the id.
CREATE FUNCTION app.propose_supplier_invoice(
  p_client_event_id uuid,
  p_photo_path text,
  p_ai_proposal_id uuid,
  p_header jsonb,
  p_lines jsonb,
  p_kind app.payable_kind DEFAULT 'invoice'
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
    v_supplier uuid;
    v_corrects uuid;
    v_total bigint;
    v_vat bigint;
    v_reason text;
    v_line_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    v_company := app.current_company_id();
    IF p_client_event_id IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT s.id INTO v_id FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.client_event_id = p_client_event_id;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
    IF p_photo_path IS NULL OR btrim(p_photo_path) = '' OR p_kind IS NULL OR p_kind = 'opening' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_header, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                           'vat_centimes', 'corrects_id']);
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;

    SELECT s.id INTO v_supplier FROM public.suppliers s WHERE s.company_id = v_company AND s.id = app._j_uuid(p_header, 'supplier_id');
    IF v_supplier IS NULL THEN
      v_reason := 'no_supplier';
    END IF;
    IF app._j_uuid(p_header, 'corrects_id') IS NOT NULL THEN
      SELECT s.id INTO v_corrects FROM public.supplier_invoices s
       WHERE s.company_id = v_company AND s.id = app._j_uuid(p_header, 'corrects_id') AND s.kind = 'invoice' AND p_kind = 'credit_note';
      IF v_corrects IS NULL THEN
        v_reason := coalesce(v_reason, 'unknown_invoice');
      END IF;
    END IF;
    v_total := app._j_bigint(p_header, 'total_centimes');
    v_vat := app._j_bigint(p_header, 'vat_centimes');
    IF (v_total IS NOT NULL AND v_total < 0) OR (v_vat IS NOT NULL AND v_vat < 0)
       OR (v_total IS NOT NULL AND v_vat IS NOT NULL AND v_vat > v_total) THEN
      v_total := NULL;
      v_vat := NULL;
    END IF;

    INSERT INTO public.supplier_invoices (company_id, kind, supplier_id, supplier_ref, invoice_date, due_date, total_centimes,
                                          vat_centimes, photo_path, ai_proposal_id, client_event_id, corrects_id, proposed_by)
    VALUES (v_company, p_kind, v_supplier, app._j_text(p_header, 'supplier_ref'), app._j_date(p_header, 'invoice_date'),
            app._j_date(p_header, 'due_date'), v_total, v_vat, btrim(p_photo_path), p_ai_proposal_id, p_client_event_id,
            v_corrects, app.current_user_id())
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT s.id INTO v_id FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_supplier_invoice_lines(v_id, p_kind, p_lines, false);
    v_reason := coalesce(v_reason, app._supplier_invoice_reason(v_id), v_line_reason);
    IF v_reason IS NOT NULL THEN
      UPDATE public.supplier_invoices SET status = 'needs_check', check_reason = v_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- purchases.manage. Same header keys (a key given replaces the value; null clears it); p_lines
-- NULL keeps the lines, an array replaces them (strict). Proposed / needs_check only (else
-- already_decided). The status is then recomputed from the machine checks.
CREATE FUNCTION app.update_supplier_invoice(p_id uuid, p_header jsonb, p_lines jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    h jsonb;
    v_id uuid;
    v_reason text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    h := coalesce(p_header, '{}'::jsonb);
    PERFORM app._json_keys(h, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                    'vat_centimes', 'corrects_id']);
    IF h ? 'supplier_id' THEN
      v_id := app._j_uuid(h, 'supplier_id');
      IF v_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.suppliers x WHERE x.company_id = v_company AND x.id = v_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      s.supplier_id := v_id;
    END IF;
    IF h ? 'corrects_id' THEN
      v_id := app._j_uuid(h, 'corrects_id');
      IF v_id IS NOT NULL THEN
        IF s.kind <> 'credit_note' THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = v_id AND x.kind = 'invoice') THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      s.corrects_id := v_id;
    END IF;
    IF h ? 'supplier_ref' THEN s.supplier_ref := app._j_text(h, 'supplier_ref'); END IF;
    IF h ? 'invoice_date' THEN s.invoice_date := app._j_date(h, 'invoice_date'); END IF;
    IF h ? 'due_date' THEN s.due_date := app._j_date(h, 'due_date'); END IF;
    IF h ? 'total_centimes' THEN s.total_centimes := app._j_bigint(h, 'total_centimes'); END IF;
    IF h ? 'vat_centimes' THEN s.vat_centimes := app._j_bigint(h, 'vat_centimes'); END IF;
    IF s.total_centimes < 0 OR s.vat_centimes < 0 OR s.vat_centimes > s.total_centimes THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;

    IF p_lines IS NOT NULL THEN
      PERFORM app._json_array(p_lines);
      DELETE FROM public.supplier_invoice_lines WHERE company_id = v_company AND supplier_invoice_id = p_id;
      PERFORM app._insert_supplier_invoice_lines(p_id, s.kind, p_lines, true);
    END IF;

    UPDATE public.supplier_invoices
       SET supplier_id = s.supplier_id, corrects_id = s.corrects_id, supplier_ref = s.supplier_ref,
           invoice_date = s.invoice_date, due_date = s.due_date, total_centimes = s.total_centimes,
           vat_centimes = s.vat_centimes
     WHERE id = p_id;
    v_reason := app._supplier_invoice_reason(p_id);
    UPDATE public.supplier_invoices
       SET status = CASE WHEN v_reason IS NULL THEN 'proposed' ELSE 'needs_check' END::app.proposal_doc_status,
           check_reason = v_reason
     WHERE id = p_id;
  END
  $$;

-- purchases.manage. proposed / needs_check -> rejected (the AI proposal too).
CREATE FUNCTION app.reject_supplier_invoice(p_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.supplier_invoices
       SET status = 'rejected', check_reason = NULL, decided_by = app.current_user_id(), decided_at = now()
     WHERE id = p_id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Confirmation
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.confirm_supplier_invoice(p_id uuid, p_receive_location_id uuid DEFAULT NULL) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_basis app.cost_basis;
    s public.supplier_invoices%ROWTYPE;
    l public.supplier_invoice_lines%ROWTYPE;
    rl public.receipt_lines%ROWTYPE;
    v_location uuid;
    v_sum bigint;
    v_vat bigint;
    v_nulls integer;
    v_n integer;
    v_corrected_total bigint;
    v_credited bigint;
    v_rc_status app.receipt_status;
    v_rc_supplier uuid;
    v_tracks boolean;
    v_qty_base numeric(14,3);
    v_year integer;
    v_number integer;
    v_receipt uuid;
    v_rline uuid;
    v_rpos integer := 0;
    v_receipt_value bigint;
    v_invoice_value bigint;
    v_diff bigint;
    v_move uuid;
    v_matched uuid[];
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status NOT IN ('proposed', 'needs_check') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_receive_location_id IS NOT NULL THEN
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.id = p_receive_location_id;
      IF v_location IS NULL THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    ELSE
      SELECT x.id INTO v_location FROM public.locations x WHERE x.company_id = v_company AND x.is_default;
    END IF;

    -- Header checks.
    IF s.supplier_id IS NULL OR s.supplier_ref IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.invoice_date IS NULL OR s.invoice_date > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    SELECT count(*), sum(x.line_total_centimes), sum(x.vat_centimes),
           count(*) FILTER (WHERE x.line_total_centimes IS NULL OR x.vat_centimes IS NULL)
      INTO v_n, v_sum, v_vat, v_nulls
      FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id;
    IF v_n = 0 THEN
      RAISE EXCEPTION 'empty_document';
    END IF;
    IF s.total_centimes IS NULL OR s.vat_centimes IS NULL OR v_nulls > 0
       OR v_sum <> s.total_centimes OR v_vat <> s.vat_centimes THEN
      RAISE EXCEPTION 'totals_mismatch';
    END IF;
    IF EXISTS (
         SELECT 1 FROM public.supplier_invoices d
          WHERE d.company_id = v_company AND d.supplier_id = s.supplier_id AND d.kind = s.kind AND d.status = 'confirmed'
            AND d.id <> s.id AND lower(btrim(d.supplier_ref)) = lower(btrim(s.supplier_ref))) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    IF s.corrects_id IS NOT NULL THEN
      SELECT x.total_centimes INTO v_corrected_total FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.id = s.corrects_id AND x.kind = 'invoice' AND x.status = 'confirmed'
         AND x.supplier_id = s.supplier_id
         FOR UPDATE;
      IF v_corrected_total IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      SELECT coalesce(sum(x.total_centimes), 0) INTO v_credited FROM public.supplier_invoices x
       WHERE x.company_id = v_company AND x.corrects_id = s.corrects_id AND x.status = 'confirmed';
      IF v_credited + s.total_centimes > v_corrected_total THEN
        RAISE EXCEPTION 'over_credit';
      END IF;
    END IF;

    -- Line checks (no write yet).
    FOR l IN SELECT * FROM public.supplier_invoice_lines x WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id ORDER BY x.position LOOP
      PERFORM app._require_open_project(l.project_id);
      IF s.kind = 'invoice' AND l.return_qty IS NOT NULL OR s.kind = 'credit_note' AND l.receipt_line_id IS NOT NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      IF l.item_id IS NULL THEN
        CONTINUE;
      END IF;
      SELECT i.tracks_batches INTO v_tracks FROM public.items i WHERE i.company_id = v_company AND i.id = l.item_id;
      IF s.kind = 'invoice' AND l.receipt_line_id IS NOT NULL THEN
        SELECT * INTO rl FROM public.receipt_lines x WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        SELECT rc.status, rc.supplier_id INTO v_rc_status, v_rc_supplier
          FROM public.receipts rc WHERE rc.company_id = v_company AND rc.id = rl.receipt_id
           FOR SHARE;
        IF v_rc_status IS DISTINCT FROM 'posted' OR v_rc_supplier IS DISTINCT FROM s.supplier_id OR rl.item_id IS DISTINCT FROM l.item_id
           OR rl.stock_movement_id IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
        IF EXISTS (
             SELECT 1 FROM public.supplier_invoice_lines o JOIN public.supplier_invoices oi ON oi.id = o.supplier_invoice_id
              WHERE o.company_id = v_company AND o.receipt_line_id = l.receipt_line_id
                AND (oi.status = 'confirmed' OR (o.supplier_invoice_id = s.id AND o.id <> l.id))) THEN
          RAISE EXCEPTION 'document_linked';
        END IF;
      ELSIF s.kind = 'invoice' OR l.return_qty IS NOT NULL THEN
        -- Received now (invoice) or sent back (credit note): needs a quantity, a conversion, no batch.
        IF coalesce(l.return_qty, l.qty) IS NULL OR l.unit_id IS NULL THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, coalesce(l.return_qty, l.qty));
        IF v_qty_base <= 0 THEN
          RAISE EXCEPTION 'invalid_quantity';
        END IF;
        IF v_tracks THEN
          RAISE EXCEPTION 'batch_required';
        END IF;
        IF v_location IS NULL THEN
          RAISE EXCEPTION 'invalid_event';
        END IF;
      END IF;
    END LOOP;

    -- Our number (lock order: document rows -> counters -> item_costs).
    v_year := extract(year FROM app.today())::integer;
    v_number := app.next_document_number(v_company, 'supplier_invoice', v_year);

    -- Effects. First the goods received now (their receipt takes the 'receipt' counter before any
    -- item_costs lock), then the price differences and the returns.
    SELECT coalesce(array_agg(x.id), '{}') INTO v_matched
      FROM public.supplier_invoice_lines x
     WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.receipt_line_id IS NOT NULL;

    IF s.kind = 'invoice' THEN
      FOR l IN SELECT * FROM public.supplier_invoice_lines x
                WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
                  AND x.receipt_line_id IS NULL
                ORDER BY x.position LOOP
        IF v_receipt IS NULL THEN
          INSERT INTO public.receipts (company_id, supplier_id, receipt_date, supplier_ref, location_id, drafted_by)
          VALUES (v_company, s.supplier_id, s.invoice_date, s.supplier_ref, v_location, app.current_user_id())
          RETURNING id INTO v_receipt;
        END IF;
        v_rpos := v_rpos + 1;
        INSERT INTO public.receipt_lines (company_id, receipt_id, position, item_id, description, unit_id, qty,
                                          line_total_centimes, vat_centimes)
        VALUES (v_company, v_receipt, v_rpos, l.item_id, l.description, l.unit_id, l.qty, l.line_total_centimes, l.vat_centimes)
        RETURNING id INTO v_rline;
        UPDATE public.supplier_invoice_lines SET receipt_line_id = v_rline WHERE id = l.id;
      END LOOP;
      IF v_receipt IS NOT NULL THEN
        PERFORM app._post_receipt(v_receipt);
        UPDATE public.supplier_invoice_lines il
           SET stock_movement_id = x.stock_movement_id
          FROM public.receipt_lines x
         WHERE x.id = il.receipt_line_id AND x.receipt_id = v_receipt AND il.supplier_invoice_id = s.id;
      END IF;
    END IF;

    SELECT c.cost_basis INTO v_basis FROM public.companies c WHERE c.id = v_company;
    FOR l IN SELECT * FROM public.supplier_invoice_lines x
              WHERE x.company_id = v_company AND x.supplier_invoice_id = s.id AND x.item_id IS NOT NULL
              ORDER BY x.position LOOP
      IF s.kind = 'invoice' AND l.id = ANY (v_matched) THEN
        SELECT m.value_centimes INTO v_receipt_value
          FROM public.receipt_lines x JOIN public.stock_movements m ON m.id = x.stock_movement_id
         WHERE x.company_id = v_company AND x.id = l.receipt_line_id;
        v_invoice_value := CASE WHEN v_basis = 'ht' THEN l.line_total_centimes - l.vat_centimes ELSE l.line_total_centimes END;
        v_diff := v_invoice_value - v_receipt_value;
        v_move := NULL;
        IF v_diff <> 0 THEN
          v_move := app._post_revaluation(l.item_id, v_diff, 'supplier_invoice_line', l.id, 'supplier_invoice');
        END IF;
        UPDATE public.supplier_invoice_lines
           SET price_diff_centimes = v_diff,
               price_diff_posted = CASE WHEN v_diff = 0 THEN NULL ELSE v_move IS NOT NULL END,
               stock_movement_id = v_move
         WHERE id = l.id;
      ELSIF s.kind = 'credit_note' AND l.return_qty IS NOT NULL THEN
        v_qty_base := app.to_base_qty(l.item_id, l.unit_id, l.return_qty);
        v_move := app._post_stock_movement(
          l.item_id, v_location, NULL, 'supplier_return', v_qty_base, NULL,
          'supplier_invoice_line', l.id, NULL, now(), 0);
        UPDATE public.supplier_invoice_lines SET stock_movement_id = v_move WHERE id = l.id;
      END IF;
    END LOOP;

    UPDATE public.supplier_invoices
       SET status = 'confirmed', check_reason = NULL, number = v_number, year = v_year,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE id = s.id;
    IF s.ai_proposal_id IS NOT NULL THEN
      UPDATE public.ai_proposals
         SET status = 'confirmed', decided_by = app.current_user_id(), decided_at = now()
       WHERE company_id = v_company AND id = s.ai_proposal_id AND status = 'proposed';
    END IF;
    RETURN v_number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Opening balance
-- ---------------------------------------------------------------------------------------------

-- purchases.post. What we owed the supplier before the system started. Amount > 0 (invalid_amount);
-- as-of date set and not in the future (invalid_date); one per supplier (already_decided).
CREATE FUNCTION app.set_supplier_opening_balance(p_supplier_id uuid, p_amount_centimes bigint, p_as_of date, p_due_date date DEFAULT NULL)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('purchases.post');
    v_company := app.current_company_id();
    PERFORM 1 FROM public.suppliers s WHERE s.company_id = v_company AND s.id = p_supplier_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_as_of IS NULL OR p_as_of > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF EXISTS (SELECT 1 FROM public.supplier_invoices x
                WHERE x.company_id = v_company AND x.supplier_id = p_supplier_id AND x.kind = 'opening') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    INSERT INTO public.supplier_invoices (company_id, kind, supplier_id, invoice_date, due_date, total_centimes, vat_centimes,
                                          status, proposed_by, decided_by, decided_at)
    VALUES (v_company, 'opening', p_supplier_id, p_as_of, p_due_date, p_amount_centimes, 0,
            'confirmed', app.current_user_id(), app.current_user_id(), now())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Other project costs
-- ---------------------------------------------------------------------------------------------

-- projects.assign_run. p_source 'supplier_invoice_line' ('expense' comes with Task 13; anything
-- else -> invalid_event). Lines without an item only (invalid_event). p_project_id NULL clears.
CREATE FUNCTION app.assign_cost_to_project(p_source text, p_id uuid, p_project_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    l public.supplier_invoice_lines%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('projects.assign_run');
    v_company := app.current_company_id();
    IF p_source IS DISTINCT FROM 'supplier_invoice_line' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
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
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._post_revaluation(uuid, bigint, text, uuid, text) OWNER TO app_owner;
ALTER FUNCTION app._insert_supplier_invoice_lines(uuid, app.payable_kind, jsonb, boolean) OWNER TO app_owner;
ALTER FUNCTION app._supplier_invoice_reason(uuid) OWNER TO app_owner;
ALTER FUNCTION app.propose_supplier_invoice(uuid, text, uuid, jsonb, jsonb, app.payable_kind) OWNER TO app_owner;
ALTER FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.reject_supplier_invoice(uuid) OWNER TO app_owner;
ALTER FUNCTION app.confirm_supplier_invoice(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_supplier_opening_balance(uuid, bigint, date, date) OWNER TO app_owner;
ALTER FUNCTION app.assign_cost_to_project(text, uuid, uuid) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._post_revaluation(uuid, bigint, text, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._insert_supplier_invoice_lines(uuid, app.payable_kind, jsonb, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._supplier_invoice_reason(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.propose_supplier_invoice(uuid, text, uuid, jsonb, jsonb, app.payable_kind) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.reject_supplier_invoice(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_supplier_opening_balance(uuid, bigint, date, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.assign_cost_to_project(text, uuid, uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.propose_supplier_invoice(uuid, text, uuid, jsonb, jsonb, app.payable_kind) TO app_user;
GRANT EXECUTE ON FUNCTION app.update_supplier_invoice(uuid, jsonb, jsonb) TO app_user;
GRANT EXECUTE ON FUNCTION app.reject_supplier_invoice(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_supplier_invoice(uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_supplier_opening_balance(uuid, bigint, date, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.assign_cost_to_project(text, uuid, uuid) TO app_user;
