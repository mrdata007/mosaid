-- 0075: a supplier bill made by hand WITHOUT a file (Ali's decision 2026-11-18, audit A-10 of
-- docs/superpowers/plans/2026-11-18-web-next-ops-audit.md). REVIEW STOP: money (a confirmed bill is
-- a payable).
--
-- 1. supplier_invoices.photo_path may be NULL for an invoice / credit note made by hand
--    (ai_proposal_id NULL). A bill read by the AI still needs its file. Openings unchanged (no file).
--    "Sans pièce" is not stored: it is kind <> 'opening' AND photo_path IS NULL (bills.list /
--    bills.get answer withoutFile), so it disappears the moment a file is attached.
-- 2. The file can be attached later, in any status but rejected: app.attach_supplier_invoice_file
--    (purchases.manage). Once set, photo_path never changes again (trigger, every role; the same
--    file again is a no-op, another file -> already_decided). The posted-row guard of 0026 is
--    restated with photo_path as its one more allowed column (confirmed bills stay immutable
--    otherwise). The file must be a 'document' file of the company (not_found otherwise) and not
--    already the file of another document (supplier bill, receipt, payment, expense: file_in_use;
--    same rule for bills.propose with a file). [Sonnet review]
--    supplier_invoices.made_without_file (set at proposal, never changed): attaching a file to a
--    bill made without one does NOT lift the Checker gate below; the file id is part of the
--    approved content, so a file attached after the approval needs a new approval.
-- 3. The Checker must confirm a bill made without a file (made_without_file) before it can be
--    confirmed, whether a file was attached since or not:
--    text_checks gains the subject 'supplier_invoice'. app.request_supplier_invoice_check
--    (purchases.manage) opens a check whose snapshot holds the hash of the bill's content
--    (app._supplier_invoice_content_hash: kind, supplier, reference, dates, totals, corrected bill,
--    file; each line's item, description, unit, quantities, amounts, rate, in position order) and
--    what the Checker reads (supplier, reference, date, totals, file attached, and per line:
--    description, qty, unit price = round(line total / qty), VAT, rate, line total). The
--    Checker decides with checks.decide (text.check). A trigger on supplier_invoices refuses the
--    move to 'confirmed' of a bill without a file (check_required) unless an APPROVED check holds
--    the hash of the content at that moment: an edit after the approval needs a new check.
--    Not hashed: receipt_line_id (confirmation may match lines to the receipt it makes), project_id
--    (assignable after confirmation). Self-approval is not blocked (0024 [Call], waits for Ali):
--    app.supplier_invoice_check_state (purchases.view) answers the latest check with who asked,
--    who decided and self_approved, for bills.get.
-- 4. app.propose_supplier_bill_once (purchases.draft): the op path of bills.propose. Permission,
--    then app._event_begin (kind 'bill_propose', 0074), then the file check, then
--    app.propose_supplier_invoice (restated: the only change is (1)). Same event + same content ->
--    the same bill; other content -> invalid_event.
--
-- Error codes: invalid_event, not_found, already_decided, check_required, and the new file_in_use.

-- ---------------------------------------------------------------------------------------------
-- 1. The CHECK of 0026, restated with photo_path optional on hand-made bills
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.supplier_invoices'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%photo_path IS NOT NULL%' LOOP
    EXECUTE format('ALTER TABLE public.supplier_invoices DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0075: expected one photo_path CHECK on supplier_invoices, found %', v_dropped;
  END IF;
END
$$;

ALTER TABLE public.supplier_invoices ADD CONSTRAINT supplier_invoices_kind_shape CHECK (
  CASE WHEN kind = 'opening'
       THEN number IS NULL AND photo_path IS NULL AND status = 'confirmed' AND supplier_id IS NOT NULL
            AND vat_centimes = 0 AND total_centimes > 0 AND invoice_date IS NOT NULL
       ELSE (photo_path IS NOT NULL OR ai_proposal_id IS NULL)
            AND (status <> 'confirmed' OR (number IS NOT NULL AND supplier_id IS NOT NULL AND supplier_ref IS NOT NULL
                                           AND invoice_date IS NOT NULL AND total_centimes IS NOT NULL
                                           AND vat_centimes IS NOT NULL))
            AND (status = 'confirmed' OR number IS NULL)
  END);

ALTER TABLE public.supplier_invoices ADD COLUMN made_without_file boolean NOT NULL DEFAULT false;
ALTER TABLE public.supplier_invoices ADD CONSTRAINT supplier_invoices_made_without_file_kind CHECK (NOT made_without_file OR kind <> 'opening');

-- ---------------------------------------------------------------------------------------------
-- 2. The file, set once
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.tg_supplier_invoice_photo_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.photo_path IS NOT NULL AND NEW.photo_path IS DISTINCT FROM OLD.photo_path THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER supplier_invoices_photo_once BEFORE UPDATE OF photo_path ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_supplier_invoice_photo_once();

DROP TRIGGER supplier_invoices_immutable ON public.supplier_invoices;
CREATE TRIGGER supplier_invoices_immutable BEFORE UPDATE OR DELETE ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_posted_immutable('header', 'proposed,needs_check', 'photo_path');

-- Internal: is this file already the file of a document of the company (other than bill p_except)?
CREATE FUNCTION app._file_in_use(p_company uuid, p_path text, p_except uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = p_company AND x.photo_path = p_path
                      AND x.id IS DISTINCT FROM p_except)
        OR EXISTS (SELECT 1 FROM public.receipts x WHERE x.company_id = p_company AND x.photo_path = p_path)
        OR EXISTS (SELECT 1 FROM public.payments x WHERE x.company_id = p_company AND x.photo_path = p_path)
        OR EXISTS (SELECT 1 FROM public.expenses x WHERE x.company_id = p_company AND x.photo_path = p_path)
  $$;

-- purchases.manage. See the header (2). Returns the bill id.
CREATE FUNCTION app.attach_supplier_invoice_file(p_id uuid, p_file_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_path text;
  BEGIN
    PERFORM app.require_permission('purchases.manage');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NULL OR NOT EXISTS (
         SELECT 1 FROM public.files f WHERE f.company_id = v_company AND f.id = p_file_id AND f.kind = 'document') THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_path := 'file:' || p_file_id::text;
    IF s.kind = 'opening' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.photo_path = v_path THEN
      RETURN s.id;
    END IF;
    IF s.photo_path IS NOT NULL OR s.status = 'rejected' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF app._file_in_use(v_company, v_path, s.id) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    UPDATE public.supplier_invoices SET photo_path = v_path WHERE id = s.id;
    RETURN s.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The Checker gate on a bill without a file
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  r record;
  v_dropped integer := 0;
BEGIN
  FOR r IN SELECT c.conname FROM pg_constraint c
            WHERE c.conrelid = 'public.text_checks'::regclass AND c.contype = 'c'
              AND pg_get_constraintdef(c.oid) LIKE '%subject_type%' LOOP
    EXECUTE format('ALTER TABLE public.text_checks DROP CONSTRAINT %I', r.conname);
    v_dropped := v_dropped + 1;
  END LOOP;
  IF v_dropped <> 1 THEN
    RAISE EXCEPTION '0075: expected one subject_type CHECK on text_checks, found %', v_dropped;
  END IF;
END
$$;
ALTER TABLE public.text_checks ADD CONSTRAINT text_checks_subject_type_check
  CHECK (subject_type IN ('company_legal', 'customer', 'supplier', 'invoice', 'supplier_invoice'));

-- Internal. The content the Checker approves. See the header (3).
CREATE FUNCTION app._supplier_invoice_content_hash(p_id uuid) RETURNS text
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT md5(jsonb_build_array(
             s.kind, s.supplier_id, s.supplier_ref, s.invoice_date, s.due_date, s.total_centimes, s.vat_centimes, s.corrects_id,
             s.photo_path,
             coalesce((SELECT jsonb_agg(jsonb_build_array(l.position, l.item_id, l.description, l.unit_id, l.qty, l.return_qty,
                                                          l.line_total_centimes, l.vat_centimes, l.vat_rate_bp) ORDER BY l.position)
                         FROM public.supplier_invoice_lines l
                        WHERE l.company_id = s.company_id AND l.supplier_invoice_id = s.id), '[]'::jsonb))::text)
      FROM public.supplier_invoices s
     WHERE s.id = p_id
  $$;

CREATE FUNCTION app._supplier_invoice_approved(p_company uuid, p_id uuid, p_hash text) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.text_checks c
       WHERE c.company_id = p_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = p_id
         AND c.status = 'approved' AND c.snapshot ->> 'hash' = p_hash)
  $$;

-- purchases.manage. Opens (or returns) the Checker's check of a hand-made bill without a file, for
-- its current content. Not proposed / needs_check -> already_decided; it has a file, or is an
-- opening -> invalid_event; the check of this same content was rejected -> already_decided (edit
-- the bill first). Another content: a new revision (a waiting older one becomes superseded).
CREATE FUNCTION app.request_supplier_invoice_check(p_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.supplier_invoices%ROWTYPE;
    v_hash text;
    v_id uuid;
    v_status app.check_status;
    v_rev integer;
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
    IF s.kind = 'opening' OR (s.photo_path IS NOT NULL AND NOT s.made_without_file) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_hash := app._supplier_invoice_content_hash(s.id);
    SELECT c.id, c.status INTO v_id, v_status FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id
       AND c.snapshot ->> 'hash' = v_hash
     ORDER BY c.subject_rev DESC LIMIT 1;
    IF v_id IS NOT NULL THEN
      IF v_status IN ('waiting', 'approved') THEN
        RETURN v_id;
      END IF;
      IF v_status = 'rejected' THEN
        RAISE EXCEPTION 'already_decided';
      END IF;
    END IF;
    SELECT coalesce(max(c.subject_rev), 0) + 1 INTO v_rev FROM public.text_checks c
     WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = s.id;
    RETURN app._open_text_check('supplier_invoice', s.id, v_rev,
      jsonb_build_object(
        'hash', v_hash, 'kind', s.kind, 'supplier_id', s.supplier_id,
        'supplier_name', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
        'supplier_ref', s.supplier_ref, 'invoice_date', s.invoice_date, 'due_date', s.due_date,
        'total_centimes', s.total_centimes, 'vat_centimes', s.vat_centimes, 'file_attached', s.photo_path IS NOT NULL,
        'lines', coalesce((
          SELECT jsonb_agg(jsonb_build_object(
                   'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                   'unit_price_centimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                   'vat_centimes', l.vat_centimes, 'vat_rate_bp', l.vat_rate_bp, 'line_total_centimes', l.line_total_centimes)
                 ORDER BY l.position)
            FROM public.supplier_invoice_lines l
            LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
           WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb)));
  END
  $$;

-- Backstop at the moment of confirmation, for every path (app.confirm_supplier_invoice and its
-- 0047 wrapper included). Runs after the lines were matched (confirmation updates lines first).
CREATE FUNCTION app.tg_supplier_invoice_file_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.status = 'confirmed' AND OLD.status IS DISTINCT FROM 'confirmed' AND NEW.kind <> 'opening'
       AND (NEW.photo_path IS NULL OR NEW.made_without_file)
       AND NOT app._supplier_invoice_approved(NEW.company_id, NEW.id, app._supplier_invoice_content_hash(NEW.id)) THEN
      RAISE EXCEPTION 'check_required';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER supplier_invoices_file_check BEFORE UPDATE OF status ON public.supplier_invoices
  FOR EACH ROW EXECUTE FUNCTION app.tg_supplier_invoice_file_check();

-- purchases.view. The latest Checker check of a bill (no row when none): who asked, who decided,
-- self_approved (the same person), and whether it covers the bill's content now.
CREATE FUNCTION app.supplier_invoice_check_state(p_id uuid)
  RETURNS TABLE (check_id uuid, status text, requested_by uuid, requested_by_name text, requested_at timestamptz,
                 decided_by uuid, decided_by_name text, decided_at timestamptz, self_approved boolean, matches_current boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF NOT app.has_permission('purchases.view') THEN
      RETURN;
    END IF;
    RETURN QUERY
      SELECT c.id, c.status::text, c.requested_by, ru.display_name, c.requested_at, c.decided_by, du.display_name, c.decided_at,
             (c.decided_by IS NOT NULL AND c.decided_by = c.requested_by),
             (c.snapshot ->> 'hash') = app._supplier_invoice_content_hash(p_id)
        FROM public.text_checks c
        JOIN public.supplier_invoices s ON s.company_id = c.company_id AND s.id = c.subject_id
        LEFT JOIN public.users ru ON ru.id = c.requested_by
        LEFT JOIN public.users du ON du.id = c.decided_by
       WHERE c.company_id = v_company AND c.subject_type = 'supplier_invoice' AND c.subject_id = p_id
       ORDER BY c.subject_rev DESC
       LIMIT 1;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Proposal: 0030's propose_supplier_invoice, the one change being "a hand-made bill may have no
--    file"; and its replay-safe op path.
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.propose_supplier_invoice(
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
    v_doc_reason text;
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
    -- 0075: no file only on a hand-made bill (no AI proposal); a blank path is still refused.
    IF (p_photo_path IS NULL AND p_ai_proposal_id IS NOT NULL) OR (p_photo_path IS NOT NULL AND btrim(p_photo_path) = '')
       OR p_kind IS NULL OR p_kind = 'opening' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_header, ARRAY['supplier_id', 'supplier_ref', 'invoice_date', 'due_date', 'total_centimes',
                                           'vat_centimes', 'corrects_id']);
    PERFORM app._json_array(p_lines);
    IF p_ai_proposal_id IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.ai_proposals a WHERE a.company_id = v_company AND a.id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.ai_proposal_id = p_ai_proposal_id)
         OR EXISTS (SELECT 1 FROM public.material_usages u WHERE u.company_id = v_company AND u.ai_proposal_id = p_ai_proposal_id) THEN
        RAISE EXCEPTION 'document_linked';
      END IF;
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
                                          vat_centimes, photo_path, ai_proposal_id, client_event_id, corrects_id, proposed_by,
                                          made_without_file)
    VALUES (v_company, p_kind, v_supplier, app._j_text(p_header, 'supplier_ref'), app._j_date(p_header, 'invoice_date'),
            app._j_date(p_header, 'due_date'), v_total, v_vat, btrim(p_photo_path), p_ai_proposal_id, p_client_event_id,
            v_corrects, app.current_user_id(), p_photo_path IS NULL)
    ON CONFLICT (company_id, client_event_id) DO NOTHING
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      SELECT s.id INTO v_id FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.client_event_id = p_client_event_id;
      RETURN v_id;
    END IF;

    v_line_reason := app._insert_supplier_invoice_lines(v_id, p_kind, p_lines, false);
    v_doc_reason := app._supplier_invoice_reason(v_id);
    -- A quantity removed at insertion (invalid_qty) is the better explanation than no_quantity.
    IF v_doc_reason = 'no_quantity' AND v_line_reason IS NOT NULL THEN
      v_doc_reason := NULL;
    END IF;
    v_reason := coalesce(v_reason, v_doc_reason, v_line_reason);
    IF v_reason IS NOT NULL THEN
      UPDATE public.supplier_invoices SET status = 'needs_check', check_reason = v_reason WHERE id = v_id;
    END IF;
    RETURN v_id;
  END
  $$;

-- purchases.draft. See the header (4). p_file_id NULL = a bill without a file ("sans pièce").
CREATE FUNCTION app.propose_supplier_bill_once(p_event uuid, p_file_id uuid, p_kind app.payable_kind, p_header jsonb, p_lines jsonb)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('purchases.draft');
    h := md5(jsonb_build_array(p_file_id, p_kind, p_header, p_lines)::text);
    v := app._event_begin(p_event, 'bill_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_file_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM public.files f WHERE f.company_id = app.current_company_id() AND f.id = p_file_id AND f.kind = 'document') THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_file_id IS NOT NULL AND app._file_in_use(app.current_company_id(), 'file:' || p_file_id::text, NULL) THEN
      RAISE EXCEPTION 'file_in_use';
    END IF;
    -- The bill's own client_event_id is the op's event: a bill made another way with this id is
    -- refused rather than returned.
    IF EXISTS (SELECT 1 FROM public.supplier_invoices s WHERE s.company_id = app.current_company_id() AND s.client_event_id = p_event) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v := app.propose_supplier_invoice(p_event, CASE WHEN p_file_id IS NULL THEN NULL ELSE 'file:' || p_file_id::text END, NULL,
                                      p_header, p_lines, p_kind);
    RETURN app._event_end(p_event, 'bill_propose', h, v);
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app.tg_supplier_invoice_photo_once()',
    'app.tg_supplier_invoice_file_check()',
    'app._supplier_invoice_content_hash(uuid)',
    'app._supplier_invoice_approved(uuid,uuid,text)',
    'app._file_in_use(uuid,text,uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'app.attach_supplier_invoice_file(uuid,uuid)',
    'app.request_supplier_invoice_check(uuid)',
    'app.propose_supplier_bill_once(uuid,uuid,app.payable_kind,jsonb,jsonb)',
    'app.supplier_invoice_check_state(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END
$$;
