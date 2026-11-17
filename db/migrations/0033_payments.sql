-- 0033: payments, allocation to invoices, who owes us / who we owe (Plan 3 Task 12, design D3, D7).
-- The plan calls this file 0030; the lead fixed the number at 0033.
--
-- 1. payments: direction 'in' (a customer pays us) or 'out' (we pay a supplier); method cash,
--    cheque, transfer or LCN; numbered when recorded (series 'payment_in' / 'payment_out', year of
--    the payment date; gap-free, no date guard). CHECKs: exactly the partner of its direction; cash
--    <=> a cash register; cheque / LCN => an instrument number; LCN => a due date.
--    Status: cash and transfer are 'cleared' at once; cheque and LCN start 'recorded'.
--      cheque / LCN: recorded -> deposited | cleared | bounced | cancelled; deposited -> cleared |
--                    bounced.
--      cash / transfer: cleared -> cancelled (cash writes a 'reversal' row in the cash ledger).
--      Anything else -> invalid_transition. bounced / cancelled release every allocation.
--    status_changed_on = the day of the last status (the payment date at recording).
--    IMMUTABLE for every role except status and status_changed_on (app.tg_append_only).
--    Recording IS the human confirmation of a photo-read cheque: its ai_proposals row becomes
--    'confirmed' (one proposal, one payment -> document_linked).
-- 2. payment_allocations: a part of a payment on one document (customer invoice / customer opening
--    balance for 'in'; supplier invoice / supplier opening balance for 'out'). Credit notes take no
--    allocation (invalid_event). Released (released_at, released_by) — never deleted; immutable
--    except that one release.
--    Checks: amount > 0 (invalid_amount); payment bounced / cancelled (invalid_transition);
--    document of the company and of the payment's direction (not_found), posted / confirmed
--    (invalid_transition), of the payment's partner (partner_mismatch); amount above the payment's
--    free amount or above the document's open amount (over_allocated).
--    open amount of a document = TTC - posted (customer) / confirmed (supplier) credit notes that
--    correct it - live allocations (released_at NULL). Paid amounts are never stored on documents.
-- 3. Aging (app.receivables_aging: payments.view; app.payables_aging: supplier_payments.view), one
--    row per partner with something open, pending or unallocated, at p_as_of:
--      documents (invoices and opening balances) dated on or before p_as_of; credit notes dated on
--      or before it; live allocations of payments dated on or before it (statuses are today's).
--      Days late = p_as_of - due date (the document date when there is no due date). Buckets:
--      not due (<= 0), 1-30, 31-60, 61-90, over 90.
--      pending_instruments = live allocations on cheques / LCN not cleared yet ('recorded' or
--      'deposited'): counted as paid, shown apart ("waiting at the bank") [Ali question 3, default
--      2026-11-17]. A bounce releases them, so the document is owed again.
--      unallocated = payments not bounced / cancelled minus their live allocations; for payables also
--      supplier credit notes that correct no invoice [Call: they lower what we owe, like an
--      unallocated payment].
-- 4. app.instruments_due(p_until): cheques / LCN not cleared yet ('recorded', 'deposited') whose due
--    date (or payment date when none) is on or before p_until, of the directions the caller may see
--    (payments.view -> 'in', supplier_payments.view -> 'out'; neither -> forbidden_role).
-- 5. Policies: 'in' rows need payments.view, 'out' rows supplier_payments.view (company term first).
--    Audit on both tables. Permissions payments.view / record (admin, office), supplier_payments.view
--    / record (admin).
--
-- Not encoded [Verify]: any legal rule on cash limits, stamp duty on cash-settled invoices, payment
-- terms or late penalties. LCN discounting at the bank is left for the bank plan.
--
-- Lock order: payment row -> documents (by id) -> counter -> cash register.

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions and templates
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe) VALUES
  ('payments.view',            '{sales.view}', false),
  ('payments.record',          '{payments.view}', false),
  ('supplier_payments.view',   '{purchases.view}', false),
  ('supplier_payments.record', '{supplier_payments.view}', false);

-- Office = customer payments; admin = customer and supplier payments [DECISIONS 2026-11-17 defaults].
INSERT INTO public.template_role_permissions (template_key, permission_code) VALUES
  ('admin',  'payments.view'),
  ('admin',  'payments.record'),
  ('admin',  'supplier_payments.view'),
  ('admin',  'supplier_payments.record'),
  ('office', 'payments.view'),
  ('office', 'payments.record');

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TYPE app.payment_method AS ENUM ('cash', 'cheque', 'transfer', 'lcn');
CREATE TYPE app.payment_status AS ENUM ('recorded', 'deposited', 'cleared', 'bounced', 'cancelled');
ALTER TYPE app.payment_method OWNER TO app_owner;
ALTER TYPE app.payment_status OWNER TO app_owner;

CREATE TABLE public.payments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id        uuid NOT NULL REFERENCES public.companies (id),
  direction         text NOT NULL CHECK (direction IN ('in', 'out')),
  number            integer NOT NULL CHECK (number >= 1),
  year              integer NOT NULL,
  customer_id       uuid,
  supplier_id       uuid,
  method            app.payment_method NOT NULL,
  amount_centimes   bigint NOT NULL CHECK (amount_centimes > 0),
  paid_on           date NOT NULL,
  status            app.payment_status NOT NULL,
  status_changed_on date NOT NULL,
  instrument_number text CHECK (instrument_number IS NULL OR btrim(instrument_number) <> ''),
  bank_name         text CHECK (bank_name IS NULL OR btrim(bank_name) <> ''),
  drawer_name       text CHECK (drawer_name IS NULL OR btrim(drawer_name) <> ''),
  due_date          date,
  photo_path        text CHECK (photo_path IS NULL OR btrim(photo_path) <> ''),
  ai_proposal_id    uuid,
  cash_register_id  uuid,
  note              text CHECK (note IS NULL OR btrim(note) <> ''),
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, direction, year, number),
  CHECK ((direction = 'in') = (customer_id IS NOT NULL)),
  CHECK ((direction = 'out') = (supplier_id IS NOT NULL)),
  CHECK ((method = 'cash') = (cash_register_id IS NOT NULL)),
  CHECK (method NOT IN ('cheque', 'lcn') OR instrument_number IS NOT NULL),
  CHECK (method <> 'lcn' OR due_date IS NOT NULL),
  CHECK (status_changed_on >= paid_on),
  CHECK (CASE WHEN method IN ('cash', 'transfer') THEN status IN ('cleared', 'cancelled') ELSE true END),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, ai_proposal_id) REFERENCES public.ai_proposals (company_id, id),
  FOREIGN KEY (company_id, cash_register_id) REFERENCES public.cash_registers (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE UNIQUE INDEX payments_ai_proposal_uq ON public.payments (company_id, ai_proposal_id) WHERE ai_proposal_id IS NOT NULL;
CREATE INDEX payments_customer_idx ON public.payments (company_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX payments_supplier_idx ON public.payments (company_id, supplier_id) WHERE supplier_id IS NOT NULL;

CREATE TABLE public.payment_allocations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  payment_id          uuid NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('in', 'out')),
  invoice_id          uuid,
  supplier_invoice_id uuid,
  amount_centimes     bigint NOT NULL CHECK (amount_centimes > 0),
  released_at         timestamptz,
  released_by         uuid,
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  CHECK ((direction = 'in') = (invoice_id IS NOT NULL)),
  CHECK ((direction = 'out') = (supplier_invoice_id IS NOT NULL)),
  CHECK ((released_at IS NULL) = (released_by IS NULL)),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, invoice_id) REFERENCES public.invoices (company_id, id),
  FOREIGN KEY (company_id, supplier_invoice_id) REFERENCES public.supplier_invoices (company_id, id),
  FOREIGN KEY (company_id, released_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX payment_allocations_payment_idx ON public.payment_allocations (company_id, payment_id);
CREATE INDEX payment_allocations_invoice_idx ON public.payment_allocations (company_id, invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX payment_allocations_sinv_idx ON public.payment_allocations (company_id, supplier_invoice_id) WHERE supplier_invoice_id IS NOT NULL;

ALTER TABLE public.payments OWNER TO app_owner;
ALTER TABLE public.payment_allocations OWNER TO app_owner;

-- payments: only status / status_changed_on change. Allocations: only the release, once (a released
-- allocation is never "un-released": released_at NULL again -> immutable_row).
CREATE FUNCTION app.tg_allocation_release_once() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF OLD.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_allocation_release_once() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_allocation_release_once() FROM PUBLIC;

CREATE TRIGGER payments_immutable BEFORE UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('status', 'status_changed_on');
CREATE TRIGGER payments_no_truncate BEFORE TRUNCATE ON public.payments
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();
CREATE TRIGGER payment_allocations_immutable BEFORE UPDATE OR DELETE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.tg_append_only('released_at', 'released_by');
CREATE TRIGGER payment_allocations_release_once BEFORE UPDATE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.tg_allocation_release_once();
CREATE TRIGGER payment_allocations_no_truncate BEFORE TRUNCATE ON public.payment_allocations
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_append_only();

ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocations ENABLE ROW LEVEL SECURITY;
CREATE POLICY payments_select ON public.payments FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND ((direction = 'in' AND (SELECT app.has_permission('payments.view')))
              OR (direction = 'out' AND (SELECT app.has_permission('supplier_payments.view')))));
CREATE POLICY payment_allocations_select ON public.payment_allocations FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND ((direction = 'in' AND (SELECT app.has_permission('payments.view')))
              OR (direction = 'out' AND (SELECT app.has_permission('supplier_payments.view')))));
GRANT SELECT ON public.payments, public.payment_allocations TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payments
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 3. Internal helpers
-- ---------------------------------------------------------------------------------------------

-- Open amount of a document today (no date filter): TTC - credit notes that correct it - live
-- allocations. NULL when the document is not one that takes allocations.
CREATE FUNCTION app._document_open(p_direction text, p_document_id uuid) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_direction
      WHEN 'in' THEN (
        SELECT i.ttc_centimes
               - coalesce((SELECT sum(cn.ttc_centimes) FROM public.invoices cn
                            WHERE cn.company_id = i.company_id AND cn.corrects_invoice_id = i.id
                              AND cn.kind = 'credit_note' AND cn.status = 'posted'), 0)
               - coalesce((SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                            WHERE a.company_id = i.company_id AND a.invoice_id = i.id AND a.released_at IS NULL), 0)
          FROM public.invoices i
         WHERE i.company_id = app.current_company_id() AND i.id = p_document_id)
      WHEN 'out' THEN (
        SELECT s.total_centimes
               - coalesce((SELECT sum(cn.total_centimes) FROM public.supplier_invoices cn
                            WHERE cn.company_id = s.company_id AND cn.corrects_id = s.id
                              AND cn.kind = 'credit_note' AND cn.status = 'confirmed'), 0)
               - coalesce((SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                            WHERE a.company_id = s.company_id AND a.supplier_invoice_id = s.id AND a.released_at IS NULL), 0)
          FROM public.supplier_invoices s
         WHERE s.company_id = app.current_company_id() AND s.id = p_document_id)
    END::bigint
  $$;

-- Locks the document (FOR UPDATE: two allocations on one document queue up) and allocates p_amount
-- of payment p_payment_id (which the caller has locked or just created). See the header (2).
CREATE FUNCTION app._allocate(p_payment_id uuid, p_document_id uuid, p_amount bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    p public.payments%ROWTYPE;
    v_kind text;
    v_status text;
    v_partner uuid;
    v_free bigint;
    v_id uuid;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = v_company AND x.id = p_payment_id;
    IF p_amount IS NULL OR p_amount <= 0 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p.status IN ('bounced', 'cancelled') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p.direction = 'in' THEN
      SELECT i.kind::text, i.status::text, i.customer_id INTO v_kind, v_status, v_partner
        FROM public.invoices i WHERE i.company_id = v_company AND i.id = p_document_id FOR UPDATE;
    ELSE
      SELECT s.kind::text, s.status::text, s.supplier_id INTO v_kind, v_status, v_partner
        FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = p_document_id FOR UPDATE;
    END IF;
    IF v_kind IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_kind = 'credit_note' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF v_status NOT IN ('posted', 'confirmed') THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF v_partner IS DISTINCT FROM coalesce(p.customer_id, p.supplier_id) THEN
      RAISE EXCEPTION 'partner_mismatch';
    END IF;
    SELECT p.amount_centimes - coalesce(sum(a.amount_centimes), 0) INTO v_free
      FROM public.payment_allocations a
     WHERE a.company_id = v_company AND a.payment_id = p.id AND a.released_at IS NULL;
    IF p_amount > v_free OR p_amount > app._document_open(p.direction, p_document_id) THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;
    INSERT INTO public.payment_allocations (company_id, payment_id, direction, invoice_id, supplier_invoice_id, amount_centimes,
                                            created_by)
    VALUES (v_company, p.id, p.direction,
            CASE WHEN p.direction = 'in' THEN p_document_id END,
            CASE WHEN p.direction = 'out' THEN p_document_id END,
            p_amount, app.current_user_id())
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- The recording of a payment, both directions (permission checked by the caller). See header (1).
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
  p_ai_proposal_id uuid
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
    v_amounts bigint[] := '{}';
    e jsonb;
    v_status app.payment_status;
    v_seq integer;
    v_id uuid;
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
      PERFORM app._json_keys(e, ARRAY['document_id', 'amount_centimes']);
      IF app._j_uuid(e, 'document_id') IS NULL THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_docs := v_docs || app._j_uuid(e, 'document_id');
      v_amounts := v_amounts || app._j_bigint(e, 'amount_centimes');
    END LOOP;
    IF p_direction = 'in' THEN
      PERFORM 1 FROM public.invoices i WHERE i.company_id = v_company AND i.id = ANY (v_docs) ORDER BY i.id FOR UPDATE;
    ELSE
      PERFORM 1 FROM public.supplier_invoices s WHERE s.company_id = v_company AND s.id = ANY (v_docs) ORDER BY s.id FOR UPDATE;
    END IF;

    v_status := CASE WHEN p_method IN ('cash', 'transfer') THEN 'cleared' ELSE 'recorded' END;
    v_seq := app.next_document_number(v_company, CASE p_direction WHEN 'in' THEN 'payment_in' ELSE 'payment_out' END,
                                      extract(year FROM p_paid_on)::integer);
    INSERT INTO public.payments (company_id, direction, number, year, customer_id, supplier_id, method, amount_centimes, paid_on,
                                 status, status_changed_on, instrument_number, bank_name, drawer_name, due_date, photo_path,
                                 ai_proposal_id, cash_register_id, created_by)
    VALUES (v_company, p_direction, v_seq, extract(year FROM p_paid_on)::integer,
            CASE WHEN p_direction = 'in' THEN p_partner_id END, CASE WHEN p_direction = 'out' THEN p_partner_id END,
            p_method, p_amount_centimes, p_paid_on, v_status, p_paid_on, v_number, v_bank, v_drawer, v_due,
            nullif(btrim(p_photo_path), ''), p_ai_proposal_id, p_cash_register_id, app.current_user_id())
    RETURNING id INTO v_id;

    FOR k IN 1 .. coalesce(cardinality(v_docs), 0) LOOP
      PERFORM app._allocate(v_id, v_docs[k], v_amounts[k]);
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

-- The payment of the company, locked, after the record permission of its direction.
CREATE FUNCTION app._payment_for(p_payment_id uuid) RETURNS public.payments
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
  BEGIN
    SELECT * INTO p FROM public.payments x WHERE x.company_id = app.current_company_id() AND x.id = p_payment_id FOR UPDATE;
    IF NOT FOUND THEN
      -- Still a permission error first for someone with neither right (no existence leak).
      IF NOT (app.has_permission('payments.record') OR app.has_permission('supplier_payments.record')) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p.direction = 'in' THEN
      PERFORM app.require_permission('payments.record');
    ELSE
      PERFORM app.require_permission('supplier_payments.record');
    END IF;
    RETURN p;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Recording, allocating, status
-- ---------------------------------------------------------------------------------------------

-- payments.record. Instrument keys number, bank_name, drawer_name, due_date; allocation keys
-- document_id, amount_centimes. Errors: not_found (customer, register, document, AI proposal),
-- invalid_amount, invalid_date (in the future; instrument due before the payment), invalid_event
-- (keys / types; cheque or LCN without number; LCN without due date; cash without a register or a
-- register on another method), document_linked (AI proposal used), the allocation errors,
-- insufficient_cash (only 'out').
CREATE FUNCTION app.record_customer_payment(
  p_customer_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb DEFAULT '{}',
  p_cash_register_id uuid DEFAULT NULL,
  p_allocations jsonb DEFAULT '[]',
  p_photo_path text DEFAULT NULL,
  p_ai_proposal_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.record');
    RETURN app._record_payment('in', p_customer_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_cash_register_id,
                               p_allocations, p_photo_path, p_ai_proposal_id);
  END
  $$;

-- supplier_payments.record. Same as record_customer_payment, for a supplier.
CREATE FUNCTION app.record_supplier_payment(
  p_supplier_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb DEFAULT '{}',
  p_cash_register_id uuid DEFAULT NULL,
  p_allocations jsonb DEFAULT '[]',
  p_photo_path text DEFAULT NULL,
  p_ai_proposal_id uuid DEFAULT NULL
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    RETURN app._record_payment('out', p_supplier_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_cash_register_id,
                               p_allocations, p_photo_path, p_ai_proposal_id);
  END
  $$;

-- payments.record ('in') / supplier_payments.record ('out'). Lock order: the payment, then the
-- document (in app._allocate).
CREATE FUNCTION app.allocate_payment(p_payment_id uuid, p_document_id uuid, p_amount_centimes bigint) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
  BEGIN
    p := app._payment_for(p_payment_id);
    RETURN app._allocate(p.id, p_document_id, p_amount_centimes);
  END
  $$;

-- Permission of the allocation's direction. Already released -> already_decided.
CREATE FUNCTION app.release_allocation(p_allocation_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    a public.payment_allocations%ROWTYPE;
    p public.payments%ROWTYPE;
  BEGIN
    v_company := app.current_company_id();
    SELECT * INTO a FROM public.payment_allocations x WHERE x.company_id = v_company AND x.id = p_allocation_id;
    IF NOT FOUND THEN
      IF NOT (app.has_permission('payments.record') OR app.has_permission('supplier_payments.record')) THEN
        RAISE EXCEPTION 'forbidden_role';
      END IF;
      RAISE EXCEPTION 'not_found';
    END IF;
    p := app._payment_for(a.payment_id);
    SELECT * INTO a FROM public.payment_allocations x WHERE x.id = p_allocation_id FOR UPDATE;
    IF a.released_at IS NOT NULL THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.payment_allocations SET released_at = now(), released_by = app.current_user_id() WHERE id = a.id;
  END
  $$;

-- Permission of the payment's direction. See header (1). p_on NULL, before the payment date or in
-- the future -> invalid_date.
CREATE FUNCTION app.set_payment_status(p_payment_id uuid, p_status app.payment_status, p_on date) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    p public.payments%ROWTYPE;
    v_ok boolean;
  BEGIN
    p := app._payment_for(p_payment_id);
    IF p_status IS NULL THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_ok := CASE
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'recorded' THEN p_status IN ('deposited', 'cleared', 'bounced', 'cancelled')
      WHEN p.method IN ('cheque', 'lcn') AND p.status = 'deposited' THEN p_status IN ('cleared', 'bounced')
      WHEN p.method IN ('cash', 'transfer') AND p.status = 'cleared' THEN p_status = 'cancelled'
      ELSE false
    END;
    IF NOT v_ok THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF p_on IS NULL OR p_on < p.status_changed_on OR p_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    UPDATE public.payments SET status = p_status, status_changed_on = p_on WHERE id = p.id;
    IF p_status IN ('bounced', 'cancelled') THEN
      UPDATE public.payment_allocations
         SET released_at = now(), released_by = app.current_user_id()
       WHERE company_id = p.company_id AND payment_id = p.id AND released_at IS NULL;
    END IF;
    IF p_status = 'cancelled' AND p.method = 'cash' THEN
      PERFORM app._post_cash(p.cash_register_id, 'reversal',
                             CASE p.direction WHEN 'in' THEN -p.amount_centimes ELSE p.amount_centimes END,
                             p_on, 'payment', p.id);
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Aging and instruments due
-- ---------------------------------------------------------------------------------------------

-- Both directions; the permission is checked by the wrappers. See header (3).
CREATE FUNCTION app._aging(p_direction text, p_as_of date)
  RETURNS TABLE (partner_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH co AS (SELECT app.current_company_id() AS id),
    docs AS (
      SELECT i.id, i.customer_id AS partner, i.ttc_centimes AS ttc, coalesce(i.due_date, i.invoice_date) AS due
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind IN ('invoice', 'opening') AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
      UNION ALL
      SELECT s.id, s.supplier_id, s.total_centimes, coalesce(s.due_date, s.invoice_date)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind IN ('invoice', 'opening') AND s.status = 'confirmed'
         AND s.invoice_date <= p_as_of
    ),
    credits AS (
      SELECT i.corrects_invoice_id AS doc, sum(i.ttc_centimes) AS amt
        FROM public.invoices i, co
       WHERE p_direction = 'in' AND i.company_id = co.id AND i.kind = 'credit_note' AND i.status = 'posted'
         AND i.invoice_date <= p_as_of
       GROUP BY 1
      UNION ALL
      SELECT s.corrects_id, sum(s.total_centimes)
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NOT NULL AND s.invoice_date <= p_as_of
       GROUP BY 1
    ),
    pays AS (
      SELECT p.* FROM public.payments p, co
       WHERE p.company_id = co.id AND p.direction = p_direction AND p.paid_on <= p_as_of
         AND p.status NOT IN ('bounced', 'cancelled')
    ),
    allocs AS (
      SELECT coalesce(a.invoice_id, a.supplier_invoice_id) AS doc, a.amount_centimes, p.status,
             coalesce(p.customer_id, p.supplier_id) AS partner
        FROM public.payment_allocations a JOIN pays p ON p.id = a.payment_id
       WHERE a.released_at IS NULL
    ),
    open_docs AS (
      SELECT d.partner, d.due,
             d.ttc - coalesce((SELECT c.amt FROM credits c WHERE c.doc = d.id), 0)
                   - coalesce((SELECT sum(a.amount_centimes) FROM allocs a WHERE a.doc = d.id), 0) AS open
        FROM docs d
    ),
    lines AS (
      SELECT o.partner, o.open AS total,
             CASE WHEN p_as_of - o.due <= 0 THEN o.open ELSE 0 END AS nd,
             CASE WHEN p_as_of - o.due BETWEEN 1 AND 30 THEN o.open ELSE 0 END AS b1,
             CASE WHEN p_as_of - o.due BETWEEN 31 AND 60 THEN o.open ELSE 0 END AS b2,
             CASE WHEN p_as_of - o.due BETWEEN 61 AND 90 THEN o.open ELSE 0 END AS b3,
             CASE WHEN p_as_of - o.due > 90 THEN o.open ELSE 0 END AS b4,
             0::bigint AS pending, 0::bigint AS unalloc
        FROM open_docs o
      UNION ALL
      SELECT a.partner, 0, 0, 0, 0, 0, 0, a.amount_centimes, 0
        FROM allocs a WHERE a.status IN ('recorded', 'deposited')
      UNION ALL
      SELECT coalesce(p.customer_id, p.supplier_id), 0, 0, 0, 0, 0, 0, 0,
             p.amount_centimes - coalesce((SELECT sum(a.amount_centimes) FROM public.payment_allocations a
                                            WHERE a.company_id = p.company_id AND a.payment_id = p.id AND a.released_at IS NULL), 0)
        FROM pays p
      UNION ALL
      SELECT s.supplier_id, 0, 0, 0, 0, 0, 0, 0, s.total_centimes
        FROM public.supplier_invoices s, co
       WHERE p_direction = 'out' AND s.company_id = co.id AND s.kind = 'credit_note' AND s.status = 'confirmed'
         AND s.corrects_id IS NULL AND s.invoice_date <= p_as_of
    )
    SELECT l.partner, sum(l.total)::bigint, sum(l.nd)::bigint, sum(l.b1)::bigint, sum(l.b2)::bigint, sum(l.b3)::bigint,
           sum(l.b4)::bigint, sum(l.pending)::bigint, sum(l.unalloc)::bigint
      FROM lines l
     GROUP BY l.partner
    HAVING sum(l.total) <> 0 OR sum(l.pending) <> 0 OR sum(l.unalloc) <> 0
     ORDER BY l.partner
  $$;

-- payments.view. Who owes us, by age, at p_as_of (NULL -> invalid_date).
CREATE FUNCTION app.receivables_aging(p_as_of date)
  RETURNS TABLE (customer_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN QUERY SELECT * FROM app._aging('in', p_as_of);
  END
  $$;

-- supplier_payments.view. Who we owe, by age, at p_as_of.
CREATE FUNCTION app.payables_aging(p_as_of date)
  RETURNS TABLE (supplier_id uuid, total_open_centimes bigint, not_due_centimes bigint, d1_30_centimes bigint,
                 d31_60_centimes bigint, d61_90_centimes bigint, d90_plus_centimes bigint,
                 pending_instruments_centimes bigint, unallocated_centimes bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    IF p_as_of IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN QUERY SELECT * FROM app._aging('out', p_as_of);
  END
  $$;

-- payments.view and / or supplier_payments.view. See header (4).
CREATE FUNCTION app.instruments_due(p_until date)
  RETURNS TABLE (payment_id uuid, direction text, method app.payment_method, amount_centimes bigint, due_date date,
                 status app.payment_status)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_in boolean;
    v_out boolean;
  BEGIN
    v_in := app.has_permission('payments.view');
    v_out := app.has_permission('supplier_payments.view');
    IF NOT (v_in OR v_out) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_until IS NULL THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    RETURN QUERY
      SELECT p.id, p.direction, p.method, p.amount_centimes, coalesce(p.due_date, p.paid_on), p.status
        FROM public.payments p
       WHERE p.company_id = app.current_company_id()
         AND p.method IN ('cheque', 'lcn') AND p.status IN ('recorded', 'deposited')
         AND coalesce(p.due_date, p.paid_on) <= p_until
         AND ((p.direction = 'in' AND v_in) OR (p.direction = 'out' AND v_out))
       ORDER BY coalesce(p.due_date, p.paid_on), p.direction, p.year, p.number;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._document_open(text, uuid) OWNER TO app_owner;
ALTER FUNCTION app._allocate(uuid, uuid, bigint) OWNER TO app_owner;
ALTER FUNCTION app._record_payment(text, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app._payment_for(uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) OWNER TO app_owner;
ALTER FUNCTION app.allocate_payment(uuid, uuid, bigint) OWNER TO app_owner;
ALTER FUNCTION app.release_allocation(uuid) OWNER TO app_owner;
ALTER FUNCTION app.set_payment_status(uuid, app.payment_status, date) OWNER TO app_owner;
ALTER FUNCTION app._aging(text, date) OWNER TO app_owner;
ALTER FUNCTION app.receivables_aging(date) OWNER TO app_owner;
ALTER FUNCTION app.payables_aging(date) OWNER TO app_owner;
ALTER FUNCTION app.instruments_due(date) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION app._document_open(text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._allocate(uuid, uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._record_payment(text, uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._payment_for(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.allocate_payment(uuid, uuid, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.release_allocation(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_payment_status(uuid, app.payment_status, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._aging(text, date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.receivables_aging(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.payables_aging(date) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.instruments_due(date) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION app.record_customer_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.record_supplier_payment(uuid, app.payment_method, bigint, date, jsonb, uuid, jsonb, text, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.allocate_payment(uuid, uuid, bigint) TO app_user;
GRANT EXECUTE ON FUNCTION app.release_allocation(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_payment_status(uuid, app.payment_status, date) TO app_user;
GRANT EXECUTE ON FUNCTION app.receivables_aging(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.payables_aging(date) TO app_user;
GRANT EXECUTE ON FUNCTION app.instruments_due(date) TO app_user;
