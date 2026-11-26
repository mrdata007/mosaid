-- 0590: L3 Stock, inventory count sheets and supplier returns: the tables (docs/specs/2026-11-25/L3-stock.md).
--
-- 1. stock_counts / stock_count_lines (count sheet, "Ajustements"):
--      one sheet = one location (a depot: warehouse / vehicle / damaged; never a site store), status
--      draft | posted | cancelled. number + year are given at POST (series 'stock_count', gap-free:
--      app.next_document_number in the posting transaction). At most ONE draft sheet per location
--      (partial unique index). Lines: item, batch (null for an untracked item), the quantity expected
--      at the start (or at the last refresh), the counted quantity (null = not counted, left alone),
--      reason (count / breakage / loss / theft / expiry / entry_error / other; 'other' needs a note,
--      checked at post), the adjustment movement once posted, and a stale flag set by a post that found
--      the stock moved since the start. One line per (sheet, item, batch).
-- 2. supplier_returns / supplier_return_lines (return to the supplier from a POSTED receipt):
--      status draft | posted | cancelled, the receipt, its supplier, the location the goods leave from
--      (default the receipt's), number + year at POST (series 'supplier_return'). Lines: the receipt line,
--      its item, the batch that leaves, the base quantity, the 'supplier_return' movement once posted.
-- 3. supplier_invoice_lines.supplier_return_line_id: a credit-note line linked to a POSTED return line
--      posts no second stock movement at confirmation (0593).
--
-- Every table: company wall by composite foreign keys, RLS read = own company + stock.view_movements
-- (count sheets, plus the location the caller may see) / purchases.view (returns); no direct write for
-- app_user (functions only, 0591 / 0592); posted rows immutable for every role (app.tg_posted_immutable,
-- which fires for app_owner and superuser too); audited. No *_centimes column: values are read from
-- the movements, with stock_value.view.

-- ---------------------------------------------------------------------------------------------
-- 1. Count sheets
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.stock_counts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  number          integer CHECK (number >= 1),
  year            integer,
  location_id     uuid NOT NULL,
  scope           text NOT NULL CHECK (scope IN ('all', 'chosen')),
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  note            text CHECK (note IS NULL OR (note = btrim(note) AND note <> '' AND length(note) <= 500)),
  client_event_id uuid,
  started_by      uuid NOT NULL,
  started_at      timestamptz NOT NULL DEFAULT now(),
  posted_by       uuid,
  posted_at       timestamptz,
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, client_event_id),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (posted_by IS NULL AND posted_at IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status <> 'posted' OR number IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, started_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
-- One open sheet per location.
CREATE UNIQUE INDEX stock_counts_one_open ON public.stock_counts (company_id, location_id) WHERE status = 'draft';
CREATE INDEX stock_counts_location_idx ON public.stock_counts (company_id, location_id);

CREATE TABLE public.stock_count_lines (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  count_id          uuid NOT NULL,
  item_id           uuid NOT NULL,
  batch_id          uuid,
  expected_qty_base numeric(14,3) NOT NULL CHECK (expected_qty_base >= 0),
  counted_qty_base  numeric(14,3) CHECK (counted_qty_base >= 0 AND counted_qty_base < 100000000000),
  reason            text CHECK (reason IN ('count', 'breakage', 'loss', 'theft', 'expiry', 'entry_error', 'other')),
  note              text CHECK (note IS NULL OR (note = btrim(note) AND note <> '' AND length(note) <= 500)),
  -- true: found during the count, not on the sheet at the start.
  added             boolean NOT NULL DEFAULT false,
  -- true: a post found the level different from expected_qty_base ("le stock a bougé, recompter").
  stale             boolean NOT NULL DEFAULT false,
  movement_id       uuid REFERENCES public.stock_movements (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CONSTRAINT stock_count_lines_key UNIQUE NULLS NOT DISTINCT (count_id, item_id, batch_id),
  FOREIGN KEY (company_id, count_id) REFERENCES public.stock_counts (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id)
);
CREATE INDEX stock_count_lines_count_idx ON public.stock_count_lines (company_id, count_id);
CREATE INDEX stock_count_lines_movement_idx ON public.stock_count_lines (movement_id) WHERE movement_id IS NOT NULL;

CREATE TRIGGER stock_counts_immutable BEFORE UPDATE OR DELETE ON public.stock_counts
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft');
CREATE TRIGGER stock_count_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.stock_count_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'stock_counts', 'count_id', 'draft');

-- ---------------------------------------------------------------------------------------------
-- 2. Supplier returns
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.supplier_returns (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  number          integer CHECK (number >= 1),
  year            integer,
  receipt_id      uuid NOT NULL,
  supplier_id     uuid NOT NULL,
  location_id     uuid NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  return_date     date NOT NULL,
  note            text CHECK (note IS NULL OR (note = btrim(note) AND note <> '' AND length(note) <= 500)),
  client_event_id uuid,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  posted_by       uuid,
  posted_at       timestamptz,
  cancel_reason   text CHECK (cancel_reason IS NULL OR (cancel_reason = btrim(cancel_reason) AND cancel_reason <> '' AND length(cancel_reason) <= 500)),
  cancelled_by    uuid,
  cancelled_at    timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, year, number),
  UNIQUE (company_id, client_event_id),
  CHECK ((number IS NULL) = (year IS NULL)),
  CHECK ((number IS NULL) = (posted_by IS NULL AND posted_at IS NULL)),
  CHECK (status <> 'draft' OR number IS NULL),
  CHECK (status <> 'posted' OR number IS NOT NULL),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL)),
  FOREIGN KEY (company_id, receipt_id) REFERENCES public.receipts (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, location_id) REFERENCES public.locations (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, posted_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, cancelled_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX supplier_returns_receipt_idx ON public.supplier_returns (company_id, receipt_id);

CREATE TABLE public.supplier_return_lines (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id         uuid NOT NULL REFERENCES public.companies (id),
  supplier_return_id uuid NOT NULL,
  position           integer NOT NULL CHECK (position >= 1),
  receipt_line_id    uuid NOT NULL,
  item_id            uuid NOT NULL,
  batch_id           uuid,
  qty_base           numeric(14,3) NOT NULL CHECK (qty_base > 0),
  movement_id        uuid REFERENCES public.stock_movements (id),
  UNIQUE (company_id, id),
  UNIQUE (supplier_return_id, position),
  CONSTRAINT supplier_return_lines_key UNIQUE NULLS NOT DISTINCT (supplier_return_id, receipt_line_id, batch_id),
  FOREIGN KEY (company_id, supplier_return_id) REFERENCES public.supplier_returns (company_id, id),
  FOREIGN KEY (company_id, receipt_line_id) REFERENCES public.receipt_lines (company_id, id),
  FOREIGN KEY (company_id, item_id) REFERENCES public.items (company_id, id),
  FOREIGN KEY (company_id, item_id, batch_id) REFERENCES public.batches (company_id, item_id, id)
);
CREATE INDEX supplier_return_lines_receipt_line_idx ON public.supplier_return_lines (company_id, receipt_line_id);
CREATE INDEX supplier_return_lines_movement_idx ON public.supplier_return_lines (movement_id) WHERE movement_id IS NOT NULL;

-- A posted return changes only to cancelled (its cancel columns); a draft changes freely.
CREATE TRIGGER supplier_returns_immutable BEFORE UPDATE OR DELETE ON public.supplier_returns
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'draft', 'status', 'cancel_reason', 'cancelled_by', 'cancelled_at');
CREATE TRIGGER supplier_return_lines_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.supplier_return_lines
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('lines', 'supplier_returns', 'supplier_return_id', 'draft');

-- ---------------------------------------------------------------------------------------------
-- 3. The credit-note link
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.supplier_invoice_lines
  ADD COLUMN supplier_return_line_id uuid,
  ADD FOREIGN KEY (company_id, supplier_return_line_id) REFERENCES public.supplier_return_lines (company_id, id);
CREATE INDEX supplier_invoice_lines_return_line_idx
  ON public.supplier_invoice_lines (company_id, supplier_return_line_id) WHERE supplier_return_line_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4. Owner, RLS, grants, audit
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['stock_counts', 'stock_count_lines', 'supplier_returns', 'supplier_return_lines'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC', tb);
    EXECUTE format('GRANT SELECT ON public.%I TO app_user', tb);
    EXECUTE format('CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.audit_row()', tb);
  END LOOP;
END $$;

-- Count sheets: the stock ledger readers, and only for a location the caller may see (site stores, 0170).
CREATE POLICY stock_counts_select ON public.stock_counts FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('stock.view_movements'))
         AND NOT (location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));
CREATE POLICY stock_count_lines_select ON public.stock_count_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('stock.view_movements'))
         AND EXISTS (SELECT 1 FROM public.stock_counts c WHERE c.company_id = stock_count_lines.company_id AND c.id = stock_count_lines.count_id));
-- Returns: the purchase readers (receipts are purchases.view), and not out of a hidden site store (0170).
CREATE POLICY supplier_returns_select ON public.supplier_returns FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view'))
         AND NOT (location_id = ANY ((SELECT app.hidden_stock_locations())::uuid[])));
CREATE POLICY supplier_return_lines_select ON public.supplier_return_lines FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('purchases.view'))
         AND EXISTS (SELECT 1 FROM public.supplier_returns r
                      WHERE r.company_id = supplier_return_lines.company_id AND r.id = supplier_return_lines.supplier_return_id));
