-- 1483: bank letters (F8). Two PDF letters to the company's bank, made from what the books already hold:
--   * « Ordre de virement » OV-YYYY-NNNN: one or several supplier payments of type transfer, all debited from the SAME
--     company bank account, listed with each beneficiary's RIB. It is a DOCUMENT ONLY: it moves no money and changes no
--     payment status.
--   * « Demande de chéquier / carnet d'effets » DC-YYYY-NNNN: asks the bank for a new cheque or LCN book.
-- Numbers: one gap-free series per company, kind and year (app.next_document_number inside the same transaction as the
-- row), given when the letter is first made. A reprint keeps the number and asks a reason; every print is a row.
-- Beneficiary RIBs: suppliers had no bank details, so supplier_bank_details holds one SEALED RIB per supplier (rib_enc +
-- rib_last4, like bank_accounts and employees; the API checks the 24 digits and the MOD 97 key before sealing and
-- unseals only for the preview and the PDF). The company's own debit account stays sealed (bank_accounts.rib_enc) and
-- only a keyed fingerprint (HMAC, made by the API) of it is kept with the letter (a reprint after the RIB changed is
-- refused). The letter's snapshot keeps each line's RIB sealed (blob + last4), never in clear.
-- All four tables: forced RLS, one policy TO app_owner, no app_user privilege (definer functions only), audited
-- (RIBs and letter contents masked in the audit log).

-- ---------------------------------------------------------------------------------------------
-- 1. supplier_bank_details: the RIB we pay a supplier to
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.supplier_bank_details (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  supplier_id uuid NOT NULL,
  rib_key_id  uuid NOT NULL,
  rib_enc     bytea NOT NULL CHECK (
    octet_length(rib_enc) BETWEEN 44 AND 552 AND substring(rib_enc FROM 1 FOR 8) = decode('4d53445256310000', 'hex')),
  rib_last4   text NOT NULL CHECK (rib_last4 ~ '^[0-9]{4}$'),
  bank_name   text CHECK (bank_name IS NULL OR (bank_name = btrim(bank_name) AND char_length(bank_name) BETWEEN 1 AND 120)),
  updated_by  uuid NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, supplier_id),
  FOREIGN KEY (company_id, rib_key_id) REFERENCES public.company_file_keys (company_id, id),
  FOREIGN KEY (company_id, supplier_id) REFERENCES public.suppliers (company_id, id),
  FOREIGN KEY (company_id, updated_by) REFERENCES public.memberships (company_id, user_id)
);
ALTER TABLE public.supplier_bank_details OWNER TO app_owner;
ALTER TABLE public.supplier_bank_details ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supplier_bank_details FORCE ROW LEVEL SECURITY;
CREATE POLICY supplier_bank_details_company ON public.supplier_bank_details FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('supplier_payments.view')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('supplier_payments.record')));
REVOKE ALL ON public.supplier_bank_details FROM PUBLIC, app_user;
CREATE TRIGGER supplier_bank_details_no_delete BEFORE DELETE ON public.supplier_bank_details
  FOR EACH ROW EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER supplier_bank_details_no_truncate BEFORE TRUNCATE ON public.supplier_bank_details
  FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.supplier_bank_details
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('rib_enc');
-- rib_last4 stays visible in the audit log on purpose: a RIB change shows as ...1234 -> ...5678.
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES ('supplier_bank_details', 'supplier_payments.view');

-- ---------------------------------------------------------------------------------------------
-- 2. bank_letters (written once), bank_letter_prints (every print), bank_letter_payments (a payment is in one order)
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.bank_letters (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  kind            text NOT NULL CHECK (kind IN ('transfer_order', 'book_request')),
  year            integer NOT NULL CHECK (year BETWEEN 2000 AND 2200),
  number          integer NOT NULL CHECK (number >= 1),
  display_number  text NOT NULL CHECK (display_number ~ '^(OV|DC)-[0-9]{4}-[0-9]{4,}$'),
  bank_account_id uuid NOT NULL,
  total_centimes  bigint CHECK (total_centimes IS NULL OR total_centimes > 0),
  snapshot        jsonb NOT NULL CHECK (jsonb_typeof(snapshot) = 'object'),
  debit_rib_fp    text NOT NULL CHECK (debit_rib_fp ~ '^[0-9a-f]{64}$'),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, display_number),
  UNIQUE (company_id, kind, year, number),
  CHECK ((kind = 'transfer_order') = (total_centimes IS NOT NULL)),
  FOREIGN KEY (company_id, bank_account_id) REFERENCES public.bank_accounts (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX bank_letters_list_idx ON public.bank_letters (company_id, kind, created_at DESC);

CREATE TABLE public.bank_letter_prints (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  letter_id   uuid NOT NULL,
  printed_by  uuid NOT NULL,
  printed_at  timestamptz NOT NULL DEFAULT now(),
  reason      text CHECK (reason IS NULL OR (reason = btrim(reason) AND char_length(reason) BETWEEN 3 AND 300)),
  sha256      text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, letter_id) REFERENCES public.bank_letters (company_id, id),
  FOREIGN KEY (company_id, printed_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX bank_letter_prints_letter_idx ON public.bank_letter_prints (company_id, letter_id, printed_at);

CREATE TABLE public.bank_letter_payments (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  letter_id  uuid NOT NULL,
  payment_id uuid NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (company_id, payment_id),
  FOREIGN KEY (company_id, letter_id) REFERENCES public.bank_letters (company_id, id),
  FOREIGN KEY (company_id, payment_id) REFERENCES public.payments (company_id, id)
);

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_letters', 'bank_letter_prints', 'bank_letter_payments'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON public.%I FOR ALL TO app_owner
      USING (company_id = (SELECT app.current_company_id()) AND ((SELECT app.has_permission('supplier_payments.view')) OR (SELECT app.has_permission('cheques.issue'))))
      WITH CHECK (company_id = (SELECT app.current_company_id()) AND ((SELECT app.has_permission('supplier_payments.record')) OR (SELECT app.has_permission('cheques.issue'))))$p$,
      t || '_company', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION app.tg_append_only()', t || '_immutable', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON public.%I FOR EACH STATEMENT EXECUTE FUNCTION app.tg_audit_log_immutable()', t || '_no_truncate', t);
  END LOOP;
END $$;
-- The letters carry beneficiary RIBs (sealed): the audit log keeps the fact (who, when, which number), not the content.
CREATE TRIGGER audit_row AFTER INSERT ON public.bank_letters
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('snapshot', 'debit_rib_fp');
CREATE TRIGGER audit_row AFTER INSERT ON public.bank_letter_prints
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row AFTER INSERT ON public.bank_letter_payments
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
INSERT INTO public.audit_read_rules (table_name, permission_code) VALUES
  ('bank_letters', 'supplier_payments.view'), ('bank_letter_prints', 'supplier_payments.view'),
  ('bank_letter_payments', 'supplier_payments.view');

-- ---------------------------------------------------------------------------------------------
-- 3. Helpers (internal)
-- ---------------------------------------------------------------------------------------------

-- The definer functions below read the company's bank account as app_owner. bank_accounts is readable only with
-- cash.manage, so a custom role holding supplier_payments.record (or cheques.issue) but no cash right got 'not_found'
-- on its own order. Read-only lookup for those two rights, company-scoped; writes stay with cash.manage.
CREATE POLICY bank_accounts_letters_lookup ON public.bank_accounts FOR SELECT TO app_owner
  USING (company_id = (SELECT app.current_company_id())
         AND ((SELECT app.has_permission('supplier_payments.record')) OR (SELECT app.has_permission('cheques.issue'))));

-- The company's active data key (a candidate is stored when there is none yet), for sealing a supplier RIB.
-- Same as app.bank_account_key (0262) but for the right that records supplier payments.
CREATE FUNCTION app._bank_letter_supplier_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    IF p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES (p_candidate_id, c, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY SELECT k.id, k.wrapped_key, k.company_id
      FROM public.company_file_keys k WHERE k.company_id = c AND k.retired_at IS NULL;
  END
  $$;

-- The wrapped data keys behind the sealed RIBs of some lines: { keyId: wrappedKey } (the API unwraps them).
CREATE FUNCTION app._bank_letter_wrapped_keys(p_lines jsonb) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_object_agg(k.id::text, k.wrapped_key), '{}'::jsonb)
      FROM public.company_file_keys k
     WHERE k.company_id = app.current_company_id()
       AND k.id::text IN (SELECT DISTINCT x ->> 'ribKeyId' FROM jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) x)
  $$;

CREATE FUNCTION app._bank_letter_legal() RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('legal_name', l.legal_name, 'legal_form', l.legal_form, 'capital', l.capital_text, 'ice', l.ice,
                              'if', l.tax_id, 'rc', l.trade_register, 'trade_register_city', l.trade_register_city,
                              'patente', l.professional_tax, 'cnss', l.cnss_number,
                              'address', l.address, 'city', l.city, 'phone', l.phone, 'email', l.email)
      FROM public.company_legal_details l WHERE l.company_id = app.current_company_id()
  $$;

-- The sealed envelope of the debit account, for the API only (it unseals the RIB for the PDF).
CREATE FUNCTION app._bank_letter_account_envelope(p_account uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    r jsonb;
  BEGIN
    IF NOT (app.has_permission('supplier_payments.record') OR app.has_permission('cheques.issue')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT jsonb_build_object('id', a.id, 'label', a.label, 'bank_name', a.bank_name, 'rib_last4', a.rib_last4,
                              'rib_key_id', a.rib_key_id, 'rib_enc_b64', encode(a.rib_enc, 'base64'), 'wrapped_key', k.wrapped_key)
      INTO r
      FROM public.bank_accounts a
      LEFT JOIN public.company_file_keys k ON k.company_id = a.company_id AND k.id = a.rib_key_id
     WHERE a.company_id = c AND a.id = p_account;
    IF r IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- What the transfer order lists, from the database only (amounts, words, SEALED RIBs as stored). Raises the structural
-- refusals; a missing supplier RIB is NOT raised here (hasRib false) so the screen can show it line by line.
CREATE FUNCTION app._bank_letter_transfer_build(p_payments uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_n integer;
    v_account uuid;
    v_lines jsonb;
    v_total bigint;
    v_existing text;
  BEGIN
    IF NOT app.has_permission('supplier_payments.record') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_payments IS NULL OR cardinality(p_payments) NOT BETWEEN 1 AND 200
       OR cardinality(p_payments) <> (SELECT count(DISTINCT x) FROM unnest(p_payments) x) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT count(*) INTO v_n FROM public.payments p
     WHERE p.company_id = c AND p.id = ANY (p_payments) AND p.direction = 'out';
    IF v_n <> cardinality(p_payments) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.payments p WHERE p.company_id = c AND p.id = ANY (p_payments)
                  AND (p.method <> 'transfer' OR p.status = 'cancelled')) THEN
      RAISE EXCEPTION 'not_a_transfer';
    END IF;
    IF EXISTS (SELECT 1 FROM public.payments p WHERE p.company_id = c AND p.id = ANY (p_payments) AND p.bank_account_id IS NULL) THEN
      RAISE EXCEPTION 'debit_account_missing';
    END IF;
    IF (SELECT count(DISTINCT p.bank_account_id) FROM public.payments p WHERE p.company_id = c AND p.id = ANY (p_payments)) > 1 THEN
      RAISE EXCEPTION 'mixed_debit_accounts';
    END IF;
    SELECT l.display_number INTO v_existing
      FROM public.bank_letter_payments lp JOIN public.bank_letters l ON l.company_id = lp.company_id AND l.id = lp.letter_id
     WHERE lp.company_id = c AND lp.payment_id = ANY (p_payments)
     ORDER BY l.created_at LIMIT 1;
    IF v_existing IS NOT NULL THEN
      RAISE EXCEPTION 'already_in_letter' USING DETAIL = v_existing;
    END IF;
    SELECT p.bank_account_id INTO v_account FROM public.payments p WHERE p.company_id = c AND p.id = ANY (p_payments) LIMIT 1;

    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'paymentId', p.id, 'supplierId', p.supplier_id, 'beneficiary', s.name,
             'bankName', d.bank_name, 'hasRib', d.id IS NOT NULL, 'ribLast4', d.rib_last4,
             'ribKeyId', d.rib_key_id, 'ribEncB64', encode(d.rib_enc, 'base64'),
             'amountCentimes', p.amount_centimes,
             'paymentNumber', p.year::text || '-' || lpad(p.number::text, 4, '0'),
             'reference', left(coalesce(
               (SELECT string_agg(coalesce(si.supplier_ref, 'n° ' || si.year::text || '-' || si.number::text), ', ' ORDER BY si.invoice_date, si.id)
                  FROM public.payment_allocations al
                  JOIN public.supplier_invoices si ON si.company_id = al.company_id AND si.id = al.supplier_invoice_id
                 WHERE al.company_id = p.company_id AND al.payment_id = p.id AND al.released_at IS NULL),
               'Paiement n° ' || p.year::text || '-' || lpad(p.number::text, 4, '0')), 160))
             ORDER BY s.name, p.paid_on, p.id), '[]'::jsonb),
           coalesce(sum(p.amount_centimes), 0)
      INTO v_lines, v_total
      FROM public.payments p
      JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
      LEFT JOIN public.supplier_bank_details d ON d.company_id = p.company_id AND d.supplier_id = p.supplier_id
     WHERE p.company_id = c AND p.id = ANY (p_payments);

    RETURN jsonb_build_object(
      'companyName', (SELECT co.name FROM public.companies co WHERE co.id = c),
      'company', app._bank_letter_legal(),
      'debit', (SELECT jsonb_build_object('id', a.id, 'label', a.label, 'bankName', a.bank_name, 'ribLast4', a.rib_last4)
                  FROM public.bank_accounts a WHERE a.company_id = c AND a.id = v_account),
      'lines', v_lines,
      'totalCentimes', v_total,
      'totalWordsFr', app.amount_in_words(v_total));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Supplier RIB
-- ---------------------------------------------------------------------------------------------

-- Does this supplier already have a RIB? (The API asks for the PIN only to REPLACE one, not to add the first.)
CREATE FUNCTION app.bank_letters_supplier_rib_exists(p_supplier uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    RETURN EXISTS (SELECT 1 FROM public.supplier_bank_details d
                    WHERE d.company_id = app.current_company_id() AND d.supplier_id = p_supplier);
  END
  $$;

-- Stores the SEALED RIB the API made (it checked the 24 digits and the MOD 97 key before sealing).
CREATE FUNCTION app.bank_letters_supplier_rib_set(p_supplier uuid, p_key uuid, p_enc bytea, p_last4 text, p_bank text, p_replace boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_bank text := nullif(btrim(coalesce(p_bank, '')), '');
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    IF p_last4 IS NULL OR p_last4 !~ '^[0-9]{4}$' OR p_enc IS NULL OR octet_length(p_enc) NOT BETWEEN 44 AND 552 OR p_key IS NULL THEN
      RAISE EXCEPTION 'rib_invalid';
    END IF;
    IF v_bank IS NOT NULL AND char_length(v_bank) > 120 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.suppliers s WHERE s.company_id = c AND s.id = p_supplier) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- Replacing an existing RIB is the PIN-gated act: the API passes p_replace = true only once the step-up was met. The
    -- row is locked, so a RIB added by someone else between the API's probe and this call is caught here (no PIN race).
    PERFORM 1 FROM public.supplier_bank_details d WHERE d.company_id = c AND d.supplier_id = p_supplier FOR UPDATE;
    IF FOUND AND p_replace IS NOT TRUE THEN
      RAISE EXCEPTION 'pin_required';
    END IF;
    INSERT INTO public.supplier_bank_details AS d (company_id, supplier_id, rib_key_id, rib_enc, rib_last4, bank_name, updated_by)
    VALUES (c, p_supplier, p_key, p_enc, p_last4, v_bank, app.current_user_id())
    ON CONFLICT (company_id, supplier_id)
    DO UPDATE SET rib_key_id = EXCLUDED.rib_key_id, rib_enc = EXCLUDED.rib_enc, rib_last4 = EXCLUDED.rib_last4,
                  bank_name = EXCLUDED.bank_name, updated_by = EXCLUDED.updated_by, updated_at = now();
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Transfer order: candidates, preview, issue
-- ---------------------------------------------------------------------------------------------

-- The supplier transfers the screen can offer (newest first, at most 300), each with its debit account, whether its
-- supplier has a good RIB, and the order it is already in.
CREATE FUNCTION app.bank_letters_transfer_candidates() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('supplier_payments.view');
    RETURN coalesce((SELECT jsonb_agg(x.j ORDER BY x.paid_on DESC, x.id) FROM (
      SELECT p.id, p.paid_on, jsonb_build_object(
               'paymentId', p.id, 'number', p.year::text || '-' || lpad(p.number::text, 4, '0'), 'paidOn', p.paid_on,
               'supplierId', p.supplier_id, 'supplierName', s.name, 'amountCentimes', p.amount_centimes,
               'bankAccountId', p.bank_account_id, 'bankAccountLabel', a.label,
               'ribOk', d.id IS NOT NULL,
               'letterNumber', l.display_number, 'letterId', l.id) AS j
        FROM public.payments p
        JOIN public.suppliers s ON s.company_id = p.company_id AND s.id = p.supplier_id
        LEFT JOIN public.bank_accounts a ON a.company_id = p.company_id AND a.id = p.bank_account_id
        LEFT JOIN public.supplier_bank_details d ON d.company_id = p.company_id AND d.supplier_id = p.supplier_id
        LEFT JOIN public.bank_letter_payments lp ON lp.company_id = p.company_id AND lp.payment_id = p.id
        LEFT JOIN public.bank_letters l ON l.company_id = lp.company_id AND l.id = lp.letter_id
       WHERE p.company_id = c AND p.direction = 'out' AND p.method = 'transfer' AND p.status <> 'cancelled'
       ORDER BY p.paid_on DESC, p.id LIMIT 300) x), '[]'::jsonb);
  END
  $$;

-- The sealed envelope of the account these payments are debited from, nothing else checked: the API unseals it before
-- it asks for the letter, so a replay of the same event (the letter exists, its payments are linked) still finds it.
CREATE FUNCTION app._bank_letter_transfer_envelope(p_payments uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_accounts uuid[];
    v_found integer;
  BEGIN
    IF NOT app.has_permission('supplier_payments.record') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_payments IS NULL OR cardinality(p_payments) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT count(*), array_agg(DISTINCT p.bank_account_id) INTO v_found, v_accounts
      FROM public.payments p WHERE p.company_id = c AND p.id = ANY (p_payments) AND p.direction = 'out';
    IF v_found = 0 OR v_found < (SELECT count(DISTINCT x) FROM unnest(p_payments) x) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF cardinality(v_accounts) > 1 THEN
      RAISE EXCEPTION 'mixed_debit_accounts';
    END IF;
    IF v_accounts[1] IS NULL THEN
      RAISE EXCEPTION 'debit_account_missing';
    END IF;
    RETURN app._bank_letter_account_envelope(v_accounts[1]);
  END
  $$;

CREATE FUNCTION app._bank_letter_transfer_preview(p_payments uuid[]) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b jsonb := app._bank_letter_transfer_build(p_payments);
  BEGIN
    RETURN b || jsonb_build_object('defaultCity', b #>> '{company,city}',
                                   'envelope', app._bank_letter_account_envelope((b #>> '{debit,id}')::uuid),
                                   'wrappedKeys', app._bank_letter_wrapped_keys(b -> 'lines'));
  END
  $$;

-- Makes the order: number, snapshot (RIBs sealed), links. The API calls it in ONE transaction with the PDF render (which
-- also checks every RIB) and the print record, so a failed render gives the number back (gap-free). Same event again ->
-- the same letter, nothing written (the API records the re-sent PDF as a print with the reason 'renvoi').
CREATE FUNCTION app._bank_letter_issue_transfer(
  p_event uuid, p_payments uuid[], p_city text, p_date date, p_agency text, p_rib_fp text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_ids uuid[];
    v_hash text;
    v_prior uuid;
    v_city text := nullif(btrim(coalesce(p_city, '')), '');
    v_agency text := nullif(btrim(coalesce(p_agency, '')), '');
    v_date date := coalesce(p_date, app.today());
    v_snap jsonb;
    v_year integer;
    v_number integer;
    v_display text;
    v_id uuid;
    l jsonb;
  BEGIN
    PERFORM app.require_permission('supplier_payments.record');
    IF p_payments IS NULL OR cardinality(p_payments) NOT BETWEEN 1 AND 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT array_agg(x ORDER BY x) INTO v_ids FROM unnest(p_payments) x;
    v_hash := md5(jsonb_build_array(v_ids, v_city, v_date, v_agency)::text);
    v_prior := app._event_begin(p_event, 'bank_letter_transfer', v_hash);
    IF v_prior IS NOT NULL THEN
      RETURN jsonb_build_object('id', v_prior, 'replay', true);
    END IF;
    IF v_city IS NULL OR char_length(v_city) > 120 OR (v_agency IS NOT NULL AND char_length(v_agency) > 160)
       OR p_rib_fp IS NULL OR p_rib_fp !~ '^[0-9a-f]{64}$'
       OR v_date < app.today() - 31 OR v_date > app.today() + 60 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM 1 FROM public.payments p WHERE p.company_id = c AND p.id = ANY (v_ids) ORDER BY p.id FOR UPDATE;
    v_snap := app._bank_letter_transfer_build(v_ids);
    FOR l IN SELECT x FROM jsonb_array_elements(v_snap -> 'lines') x LOOP
      IF (l ->> 'hasRib')::boolean IS NOT TRUE THEN
        RAISE EXCEPTION 'rib_missing' USING DETAIL = l ->> 'beneficiary';
      END IF;
    END LOOP;
    v_snap := v_snap || jsonb_build_object('city', v_city, 'letterDate', v_date, 'agency', v_agency);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(c, 'bank_letter_transfer', v_year);
    v_display := 'OV-' || v_year::text || '-' || lpad(v_number::text, greatest(4, length(v_number::text)), '0');
    INSERT INTO public.bank_letters (company_id, kind, year, number, display_number, bank_account_id, total_centimes,
                                     snapshot, debit_rib_fp, created_by)
    VALUES (c, 'transfer_order', v_year, v_number, v_display, (v_snap #>> '{debit,id}')::uuid,
            (v_snap ->> 'totalCentimes')::bigint, v_snap, p_rib_fp, app.current_user_id())
    RETURNING id INTO v_id;
    INSERT INTO public.bank_letter_payments (company_id, letter_id, payment_id)
    SELECT c, v_id, x FROM unnest(v_ids) x;
    PERFORM app._event_end(p_event, 'bank_letter_transfer', v_hash, v_id);
    RETURN jsonb_build_object('id', v_id, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Book request
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._bank_letter_book_build(p_book uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    b public.instrument_books;
  BEGIN
    IF NOT app.has_permission('cheques.issue') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO b FROM public.instrument_books x WHERE x.company_id = c AND x.id = p_book;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN jsonb_build_object(
      'companyName', (SELECT co.name FROM public.companies co WHERE co.id = c),
      'company', app._bank_letter_legal(),
      'debit', (SELECT jsonb_build_object('id', a.id, 'label', a.label, 'bankName', a.bank_name, 'ribLast4', a.rib_last4)
                  FROM public.bank_accounts a WHERE a.company_id = c AND a.id = b.bank_account_id),
      'book', jsonb_build_object('id', b.id, 'kind', b.kind, 'series', b.series, 'firstNumber', b.first_number,
                                 'lastNumber', b.last_number, 'status', b.status),
      'freeLeaves', (SELECT count(*) FROM public.instrument_leaves l WHERE l.company_id = c AND l.book_id = b.id AND l.state = 'free'));
  END
  $$;

CREATE FUNCTION app._bank_letter_book_preview(p_book uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    b jsonb := app._bank_letter_book_build(p_book);
  BEGIN
    RETURN b || jsonb_build_object('defaultCity', b #>> '{company,city}',
                                   'envelope', app._bank_letter_account_envelope((b #>> '{debit,id}')::uuid));
  END
  $$;

CREATE FUNCTION app._bank_letter_issue_book(
  p_event uuid, p_book uuid, p_quantity integer, p_city text, p_date date, p_agency text, p_rib_fp text
) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_hash text;
    v_prior uuid;
    v_city text := nullif(btrim(coalesce(p_city, '')), '');
    v_agency text := nullif(btrim(coalesce(p_agency, '')), '');
    v_date date := coalesce(p_date, app.today());
    v_snap jsonb;
    v_year integer;
    v_number integer;
    v_display text;
    v_id uuid;
  BEGIN
    PERFORM app.require_permission('cheques.issue');
    v_hash := md5(jsonb_build_array(p_book, p_quantity, v_city, v_date, v_agency)::text);
    v_prior := app._event_begin(p_event, 'bank_letter_book', v_hash);
    IF v_prior IS NOT NULL THEN
      RETURN jsonb_build_object('id', v_prior, 'replay', true);
    END IF;
    IF p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 1000 OR v_city IS NULL OR char_length(v_city) > 120
       OR (v_agency IS NOT NULL AND char_length(v_agency) > 160)
       OR p_rib_fp IS NULL OR p_rib_fp !~ '^[0-9a-f]{64}$'
       OR v_date < app.today() - 31 OR v_date > app.today() + 60 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_snap := app._bank_letter_book_build(p_book)
      || jsonb_build_object('quantity', p_quantity, 'city', v_city, 'letterDate', v_date, 'agency', v_agency);
    v_year := extract(year FROM v_date)::integer;
    v_number := app.next_document_number(c, 'bank_letter_book', v_year);
    v_display := 'DC-' || v_year::text || '-' || lpad(v_number::text, greatest(4, length(v_number::text)), '0');
    INSERT INTO public.bank_letters (company_id, kind, year, number, display_number, bank_account_id, total_centimes,
                                     snapshot, debit_rib_fp, created_by)
    VALUES (c, 'book_request', v_year, v_number, v_display, (v_snap #>> '{debit,id}')::uuid, NULL,
            v_snap, p_rib_fp, app.current_user_id())
    RETURNING id INTO v_id;
    PERFORM app._event_end(p_event, 'bank_letter_book', v_hash, v_id);
    RETURN jsonb_build_object('id', v_id, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Read one letter (API: snapshot + sealed envelope), record a print, list
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._bank_letter_get(p_letter uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    l public.bank_letters;
  BEGIN
    SELECT * INTO l FROM public.bank_letters x WHERE x.company_id = c AND x.id = p_letter;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT app.has_permission(CASE l.kind WHEN 'transfer_order' THEN 'supplier_payments.record' ELSE 'cheques.issue' END) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN jsonb_build_object('id', l.id, 'kind', l.kind, 'displayNumber', l.display_number, 'snapshot', l.snapshot,
                              'debitRibFp', l.debit_rib_fp, 'createdAt', l.created_at,
                              'printCount', (SELECT count(*) FROM public.bank_letter_prints p WHERE p.company_id = c AND p.letter_id = l.id),
                              'envelope', app._bank_letter_account_envelope(l.bank_account_id),
                              'wrappedKeys', app._bank_letter_wrapped_keys(l.snapshot -> 'lines'));
  END
  $$;

-- First print: no reason, once. Any later print needs a reason (3 to 300 characters): 'reason_required'.
CREATE FUNCTION app._bank_letter_print_record(p_letter uuid, p_reason text, p_sha text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    l public.bank_letters;
    v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
    v_count integer;
  BEGIN
    SELECT * INTO l FROM public.bank_letters x WHERE x.company_id = c AND x.id = p_letter FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app.require_permission(CASE l.kind WHEN 'transfer_order' THEN 'supplier_payments.record' ELSE 'cheques.issue' END);
    IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT count(*) INTO v_count FROM public.bank_letter_prints p WHERE p.company_id = c AND p.letter_id = l.id;
    IF v_count > 0 AND (v_reason IS NULL OR char_length(v_reason) < 3 OR char_length(v_reason) > 300) THEN
      RAISE EXCEPTION 'reason_required';
    END IF;
    INSERT INTO public.bank_letter_prints (company_id, letter_id, printed_by, reason, sha256)
    VALUES (c, l.id, app.current_user_id(), CASE WHEN v_count = 0 THEN NULL ELSE v_reason END, p_sha);
    RETURN v_count + 1;
  END
  $$;

CREATE FUNCTION app.bank_letters_list(p_kind text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    IF p_kind NOT IN ('transfer_order', 'book_request') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app.require_permission(CASE p_kind WHEN 'transfer_order' THEN 'supplier_payments.view' ELSE 'cheques.issue' END);
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', l.id, 'kind', l.kind, 'displayNumber', l.display_number, 'createdAtLocal', app.casablanca_local(l.created_at),
        'letterDate', l.snapshot ->> 'letterDate', 'bankName', l.snapshot #>> '{debit,bankName}',
        'accountLabel', l.snapshot #>> '{debit,label}', 'ribLast4', l.snapshot #>> '{debit,ribLast4}',
        'totalCentimes', l.total_centimes,
        'lineCount', CASE WHEN l.kind = 'transfer_order' THEN jsonb_array_length(l.snapshot -> 'lines') ELSE NULL END,
        'quantity', (l.snapshot ->> 'quantity')::integer,
        'printCount', (SELECT count(*) FROM public.bank_letter_prints p WHERE p.company_id = l.company_id AND p.letter_id = l.id))
      ORDER BY l.created_at DESC, l.id)
      FROM public.bank_letters l WHERE l.company_id = c AND l.kind = p_kind), '[]'::jsonb);
  END
  $$;


-- Books with their free leaves, for the "few leaves left" suggestion (an active book with 5 free leaves or fewer).
CREATE FUNCTION app.bank_letters_books() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app.require_permission('cheques.issue');
    RETURN coalesce((SELECT jsonb_agg(jsonb_build_object(
        'id', b.id, 'kind', b.kind, 'series', b.series, 'firstNumber', b.first_number, 'lastNumber', b.last_number,
        'status', b.status, 'bankName', a.bank_name, 'accountLabel', a.label,
        'freeLeaves', f.n, 'suggest', b.status = 'active' AND f.n <= 5)
        ORDER BY b.received_on DESC, b.id)
      FROM public.instrument_books b
      JOIN public.bank_accounts a ON a.company_id = b.company_id AND a.id = b.bank_account_id
      CROSS JOIN LATERAL (SELECT count(*)::integer AS n FROM public.instrument_leaves l
                           WHERE l.company_id = b.company_id AND l.book_id = b.id AND l.state = 'free') f
     WHERE b.company_id = c), '[]'::jsonb);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Ownership and grants (definer functions: app_user may call, nobody else; the helper and API-only ones too)
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._bank_letter_legal()',
    'app._bank_letter_account_envelope(uuid)',
    'app._bank_letter_transfer_build(uuid[])',
    'app._bank_letter_supplier_key(uuid, text)',
    'app._bank_letter_wrapped_keys(jsonb)',
    'app.bank_letters_supplier_rib_exists(uuid)',
    'app.bank_letters_supplier_rib_set(uuid, uuid, bytea, text, text, boolean)',
    'app.bank_letters_transfer_candidates()',
    'app._bank_letter_transfer_envelope(uuid[])',
    'app._bank_letter_transfer_preview(uuid[])',
    'app._bank_letter_issue_transfer(uuid, uuid[], text, date, text, text)',
    'app._bank_letter_book_build(uuid)',
    'app._bank_letter_book_preview(uuid)',
    'app._bank_letter_issue_book(uuid, uuid, integer, text, date, text, text)',
    'app._bank_letter_get(uuid)',
    'app._bank_letter_print_record(uuid, text, text)',
    'app.bank_letters_list(text)',
    'app.bank_letters_books()'
  ] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f);
  END LOOP;
END $$;
