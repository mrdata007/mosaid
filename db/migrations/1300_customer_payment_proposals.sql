-- 1300: proposed customer payments (Mosaid IA / MCP draft tool « proposer_encaissement_client »).
-- REVIEW STOP: MONEY. A proposal touches NOTHING in the books: no payment row, no number, no cash or bank
-- movement, no ledger entry, no allocation. A person confirms it in Mosaid (payments.record, PIN: the op is
-- stepUp) and only then the existing app.record_customer_payment_noted runs, with the proposal's figures; or
-- rejects it (payments.record, no PIN: nothing moves).
--
-- 1. public.customer_payment_proposals: one proposed payment (customer, method, amount, date, cheque / LCN
--    details, invoices to allocate, note), status proposed -> confirmed (payment_id set) | rejected.
--    Read with payments.view (RLS policy + definer reads); audited.
-- 2. Permission payments.propose (requires payments.view; connector_safe, like the draft codes purchases.draft /
--    site_requests.draft of 0098): templates = those holding payments.record (admin, ventes, finance, legacy
--    office); existing roles that hold payments.record get it too (additive, nothing removed). payments.record
--    stays NOT connector_safe: an assistant can never record, confirm or reject a payment, only propose one
--    with the person's own rights.
-- 3. app.propose_customer_payment_once(event, ...): replay-safe (client_events kind 'payment_propose':
--    same event + same content -> the same proposal; other content -> invalid_event). Checks what can be
--    checked without writing: customer of the company, amount, date not in the future, cheque / LCN number,
--    LCN due date, allocations on POSTED invoices of that customer (never above the payment in total).
-- 4. app.confirm_customer_payment_proposal_once(event, proposal, register, bank account): payments.record
--    (through has_permission: refused through a connector), the proposal locked, then the existing
--    app.record_customer_payment_noted(event, ...) (its own permission, event and rules: over_allocated,
--    invalid_transition, ledger). Replay with the same event -> the same payment id (confirm_event_id on the
--    proposal; the payment itself is the client_events kind 'customer_payment' of that event).
-- 5. app.reject_customer_payment_proposal(proposal): payments.record; proposed -> rejected; else already_decided.
-- 6. Reads: app.customer_payment_proposals_list(status) / app.customer_payment_proposal_get(id), payments.view.

-- ---------------------------------------------------------------------------------------------
-- 0. Permission
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('payments.propose', '{payments.view}', false, true);

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT t.template_key, 'payments.propose'
  FROM public.template_role_permissions t
 WHERE t.permission_code = 'payments.record'
ON CONFLICT DO NOTHING;

INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT rp.company_id, rp.role_id, 'payments.propose'
  FROM public.role_permissions rp
 WHERE rp.permission_code = 'payments.record'
ON CONFLICT DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- 1. Table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.customer_payment_proposals (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  client_event_id  uuid NOT NULL,
  customer_id      uuid NOT NULL,
  method           app.payment_method NOT NULL,
  amount_centimes  bigint NOT NULL CHECK (amount_centimes BETWEEN 1 AND 1000000000000),
  paid_on          date NOT NULL,
  instrument       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(instrument) = 'object'),
  allocations      jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(allocations) = 'array'),
  note             text CHECK (note IS NULL OR (btrim(note) <> '' AND length(note) <= 500)),
  status           text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'confirmed', 'rejected')),
  payment_id       uuid,
  confirm_event_id uuid,
  proposed_by      uuid NOT NULL,
  proposed_at      timestamptz NOT NULL DEFAULT now(),
  decided_by       uuid,
  decided_at       timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id),
  FOREIGN KEY (company_id, proposed_by) REFERENCES app.company_record_actors (company_id, user_id),
  CHECK ((status = 'confirmed') = (payment_id IS NOT NULL AND confirm_event_id IS NOT NULL)),
  CHECK ((status = 'proposed') = (decided_by IS NULL AND decided_at IS NULL))
);

CREATE INDEX customer_payment_proposals_company_idx ON public.customer_payment_proposals (company_id, status, proposed_at DESC);
-- One proposal per payment: two proposals can never point at the same booked payment.
CREATE UNIQUE INDEX customer_payment_proposals_payment_uq ON public.customer_payment_proposals (company_id, payment_id) WHERE payment_id IS NOT NULL;
ALTER TABLE public.customer_payment_proposals OWNER TO app_owner;
ALTER TABLE public.customer_payment_proposals ENABLE ROW LEVEL SECURITY;

CREATE POLICY customer_payment_proposals_select ON public.customer_payment_proposals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('payments.view')));
GRANT SELECT ON public.customer_payment_proposals TO app_user;

CREATE TRIGGER audit_row AFTER INSERT OR UPDATE OR DELETE ON public.customer_payment_proposals
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- ---------------------------------------------------------------------------------------------
-- 3. Propose
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.propose_customer_payment_once(
  p_event uuid,
  p_customer_id uuid,
  p_method app.payment_method,
  p_amount_centimes bigint,
  p_paid_on date,
  p_instrument jsonb,
  p_allocations jsonb,
  p_note text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v uuid;
    h text;
    v_number text;
    v_due date;
    v_sum bigint := 0;
    v_note text := nullif(btrim(coalesce(p_note, '')), '');
    e jsonb;
    v_doc uuid;
    v_amount bigint;
    v_docs uuid[] := '{}';
  BEGIN
    PERFORM app.require_permission('payments.propose');
    v_company := app.current_company_id();
    p_instrument := coalesce(p_instrument, '{}'::jsonb);
    p_allocations := coalesce(p_allocations, '[]'::jsonb);
    h := md5(jsonb_build_array(p_customer_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_allocations, v_note)::text);
    v := app._event_begin(p_event, 'payment_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;

    PERFORM 1 FROM public.customers c WHERE c.company_id = v_company AND c.id = p_customer_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_method IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_amount_centimes IS NULL OR p_amount_centimes <= 0 OR p_amount_centimes > 1000000000000 THEN
      RAISE EXCEPTION 'invalid_amount';
    END IF;
    IF p_paid_on IS NULL OR p_paid_on > app.today() THEN
      RAISE EXCEPTION 'invalid_date';
    END IF;
    IF v_note IS NOT NULL AND length(v_note) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;

    PERFORM app._json_keys(p_instrument, ARRAY['number', 'bank_name', 'drawer_name', 'due_date']);
    v_number := app._j_text(p_instrument, 'number');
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

    IF jsonb_typeof(p_allocations) <> 'array' OR jsonb_array_length(p_allocations) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_allocations) x LOOP
      IF jsonb_typeof(e) <> 'object' THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      PERFORM app._json_keys(e, ARRAY['document_id', 'amount_centimes']);
      BEGIN
        v_doc := (e ->> 'document_id')::uuid;
        v_amount := (e ->> 'amount_centimes')::bigint;
      EXCEPTION WHEN others THEN
        RAISE EXCEPTION 'invalid_event';
      END;
      IF v_doc IS NULL OR v_amount IS NULL OR v_amount <= 0 OR v_doc = ANY (v_docs) THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      v_docs := v_docs || v_doc;
      -- A posted invoice of this customer (a draft, a credit note or another customer's: not here).
      PERFORM 1 FROM public.invoices i
        WHERE i.company_id = v_company AND i.id = v_doc AND i.customer_id = p_customer_id AND i.kind = 'invoice' AND i.status = 'posted';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      v_sum := v_sum + v_amount;
    END LOOP;
    IF v_sum > p_amount_centimes THEN
      RAISE EXCEPTION 'over_allocated';
    END IF;

    INSERT INTO public.customer_payment_proposals
      (company_id, client_event_id, customer_id, method, amount_centimes, paid_on, instrument, allocations, note, proposed_by)
    VALUES (v_company, p_event, p_customer_id, p_method, p_amount_centimes, p_paid_on, p_instrument, p_allocations, v_note, app.current_user_id())
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'payment_propose', h, v);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Confirm (PIN at the API: stepUp) and reject
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.confirm_customer_payment_proposal_once(
  p_event uuid,
  p_proposal_id uuid,
  p_cash_register_id uuid,
  p_bank_account_id uuid
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.customer_payment_proposals%ROWTYPE;
    v_payment uuid;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    IF p_event IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO s FROM public.customer_payment_proposals x WHERE x.company_id = v_company AND x.id = p_proposal_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status = 'confirmed' AND s.confirm_event_id = p_event THEN
      RETURN s.payment_id;
    END IF;
    IF s.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF s.method = 'cash' AND p_bank_account_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF s.method <> 'cash' AND p_cash_register_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- An event already used (another proposal's confirm, a payments.record, any other write): its replay would hand
    -- back the OLD payment and this proposal would point at it with nothing booked. Refused (Fable, #324).
    IF EXISTS (SELECT 1 FROM public.client_events e WHERE e.company_id = v_company AND e.client_event_id = p_event) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_payment := app.record_customer_payment_noted(p_event, s.customer_id, s.method, s.amount_centimes, s.paid_on, s.instrument,
                                                   p_cash_register_id, s.allocations, p_bank_account_id);
    UPDATE public.customer_payment_proposals
       SET status = 'confirmed', payment_id = v_payment, confirm_event_id = p_event,
           decided_by = app.current_user_id(), decided_at = now()
     WHERE company_id = v_company AND id = p_proposal_id;
    RETURN v_payment;
  END
  $$;

CREATE FUNCTION app.reject_customer_payment_proposal(p_proposal_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    s public.customer_payment_proposals%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('payments.record');
    v_company := app.current_company_id();
    SELECT * INTO s FROM public.customer_payment_proposals x WHERE x.company_id = v_company AND x.id = p_proposal_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF s.status <> 'proposed' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.customer_payment_proposals
       SET status = 'rejected', decided_by = app.current_user_id(), decided_at = now()
     WHERE company_id = v_company AND id = p_proposal_id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Reads (payments.view)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._customer_payment_proposal_json(s public.customer_payment_proposals) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', s.id,
      'status', s.status,
      'customerId', s.customer_id,
      'customerName', (SELECT c.name FROM public.customers c WHERE c.company_id = s.company_id AND c.id = s.customer_id),
      'method', s.method,
      'amountCentimes', s.amount_centimes,
      'paidOn', s.paid_on,
      'instrumentNumber', s.instrument ->> 'number',
      'bankName', s.instrument ->> 'bank_name',
      'drawerName', s.instrument ->> 'drawer_name',
      'dueDate', s.instrument ->> 'due_date',
      'note', s.note,
      'allocations', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'documentId', (a ->> 'document_id')::uuid,
                 'displayNumber', (SELECT i.display_number FROM public.invoices i WHERE i.company_id = s.company_id AND i.id = (a ->> 'document_id')::uuid),
                 'amountCentimes', (a ->> 'amount_centimes')::bigint) ORDER BY o)
          FROM jsonb_array_elements(s.allocations) WITH ORDINALITY AS t (a, o)), '[]'::jsonb),
      'paymentId', s.payment_id,
      'proposedAtLocal', app.casablanca_local(s.proposed_at),
      'decidedAtLocal', CASE WHEN s.decided_at IS NULL THEN NULL ELSE app.casablanca_local(s.decided_at) END
    )
  $$;

CREATE FUNCTION app.customer_payment_proposals_list(p_status text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('payments.view');
    IF p_status IS NOT NULL AND p_status NOT IN ('proposed', 'confirmed', 'rejected') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(app._customer_payment_proposal_json(x) ORDER BY x.proposed_at DESC, x.id)
        FROM (SELECT * FROM public.customer_payment_proposals s
               WHERE s.company_id = app.current_company_id() AND (p_status IS NULL OR s.status = p_status)
               ORDER BY s.proposed_at DESC, s.id
               LIMIT 200) x), '[]'::jsonb);
  END
  $$;

CREATE FUNCTION app.customer_payment_proposal_get(p_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.customer_payment_proposals%ROWTYPE;
  BEGIN
    PERFORM app.require_permission('payments.view');
    SELECT * INTO s FROM public.customer_payment_proposals x WHERE x.company_id = app.current_company_id() AND x.id = p_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN app._customer_payment_proposal_json(s);
  END
  $$;

ALTER FUNCTION app.propose_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app.confirm_customer_payment_proposal_once(uuid, uuid, uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app.reject_customer_payment_proposal(uuid) OWNER TO app_owner;
ALTER FUNCTION app._customer_payment_proposal_json(public.customer_payment_proposals) OWNER TO app_owner;
ALTER FUNCTION app.customer_payment_proposals_list(text) OWNER TO app_owner;
ALTER FUNCTION app.customer_payment_proposal_get(uuid) OWNER TO app_owner;

REVOKE ALL ON FUNCTION app._customer_payment_proposal_json(public.customer_payment_proposals) FROM PUBLIC, app_user;
REVOKE ALL ON FUNCTION app.propose_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.confirm_customer_payment_proposal_once(uuid, uuid, uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.reject_customer_payment_proposal(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.customer_payment_proposals_list(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION app.customer_payment_proposal_get(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.propose_customer_payment_once(uuid, uuid, app.payment_method, bigint, date, jsonb, jsonb, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.confirm_customer_payment_proposal_once(uuid, uuid, uuid, uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.reject_customer_payment_proposal(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_payment_proposals_list(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.customer_payment_proposal_get(uuid) TO app_user;
