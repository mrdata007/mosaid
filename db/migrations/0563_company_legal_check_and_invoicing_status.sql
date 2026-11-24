-- 0563: Company legal verification read + invoicing readiness status (Wave 1 Group C: BUG-008, BUG-018).
--
-- 1. Restates app.text_check_get (0076): when subject_type = 'company_legal', returns a camelCase
--    'companyLegal' payload (asked snapshot, current company_legal_details, legalRev, contentChanged)
--    so a Checker without company.edit can review and approve/reject the card in Vérification.
-- 2. Adds app.company_invoicing_status(): returns mentionsRulesUnverified, missingSellerFields,
--    legalCheckStatus, and waitingCheckId (only when caller has text.check) so Comptabilité >
--    Paramètres explains why "Facturation en service" is blocked and links straight to the card.

CREATE OR REPLACE FUNCTION app.text_check_get(p_check_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    c public.text_checks%ROWTYPE;
    s public.supplier_invoices%ROWTYPE;
    d public.company_legal_details%ROWTYPE;
    v_bill jsonb;
    v_company_legal jsonb;
    v_proposed_by_name text;
  BEGIN
    PERFORM app.require_permission('text.check');
    v_company := app.current_company_id();
    SELECT * INTO c FROM public.text_checks x WHERE x.company_id = v_company AND x.id = p_check_id;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF c.subject_type = 'supplier_invoice' THEN
      SELECT * INTO s FROM public.supplier_invoices x WHERE x.company_id = v_company AND x.id = c.subject_id;
      IF FOUND THEN
        SELECT u.display_name INTO v_proposed_by_name FROM public.users u WHERE u.id = s.proposed_by;
        v_bill := jsonb_build_object(
          'id', s.id, 'kind', s.kind, 'status', s.status,
          'supplierName', (SELECT x.name FROM public.suppliers x WHERE x.company_id = v_company AND x.id = s.supplier_id),
          'supplierRef', s.supplier_ref, 'invoiceDate', s.invoice_date, 'dueDate', s.due_date,
          'totalCentimes', s.total_centimes, 'vatCentimes', s.vat_centimes, 'fileAttached', s.photo_path IS NOT NULL,
          'proposedBy', s.proposed_by, 'proposedByName', v_proposed_by_name,
          'contentChanged', (c.snapshot ->> 'hash') IS DISTINCT FROM app._supplier_invoice_content_hash(s.id),
          'lines', coalesce((
            SELECT jsonb_agg(jsonb_build_object(
                     'position', l.position, 'description', coalesce(l.description, i.name), 'qty', l.qty::text,
                     'unitPriceCentimes', CASE WHEN l.qty > 0 AND l.line_total_centimes IS NOT NULL
                                               THEN round(l.line_total_centimes / l.qty)::bigint END,
                     'vatCentimes', l.vat_centimes, 'vatRateBp', l.vat_rate_bp, 'lineTotalCentimes', l.line_total_centimes)
                   ORDER BY l.position)
              FROM public.supplier_invoice_lines l
              LEFT JOIN public.items i ON i.company_id = l.company_id AND i.id = l.item_id
             WHERE l.company_id = v_company AND l.supplier_invoice_id = s.id), '[]'::jsonb));
      END IF;
    ELSIF c.subject_type = 'company_legal' THEN
      SELECT * INTO d FROM public.company_legal_details x WHERE x.company_id = v_company;
      v_company_legal := jsonb_build_object(
        'legalRev', coalesce(d.legal_rev, 0),
        'contentChanged', coalesce(d.legal_rev, 0) IS DISTINCT FROM c.subject_rev,
        'asked', jsonb_build_object(
          'legalName', c.snapshot ->> 'legal_name',
          'legalForm', c.snapshot ->> 'legal_form',
          'capitalText', c.snapshot ->> 'capital_text',
          'ice', c.snapshot ->> 'ice',
          'taxId', c.snapshot ->> 'tax_id',
          'tradeRegister', c.snapshot ->> 'trade_register',
          'tradeRegisterCity', c.snapshot ->> 'trade_register_city',
          'professionalTax', c.snapshot ->> 'professional_tax',
          'cnssNumber', c.snapshot ->> 'cnss_number',
          'address', c.snapshot ->> 'address',
          'city', c.snapshot ->> 'city',
          'phone', c.snapshot ->> 'phone',
          'email', c.snapshot ->> 'email',
          'bankName', c.snapshot ->> 'bank_name',
          'bankAccount', c.snapshot ->> 'bank_account'
        ),
        'current', jsonb_build_object(
          'legalName', d.legal_name,
          'legalForm', d.legal_form,
          'capitalText', d.capital_text,
          'ice', d.ice,
          'taxId', d.tax_id,
          'tradeRegister', d.trade_register,
          'tradeRegisterCity', d.trade_register_city,
          'professionalTax', d.professional_tax,
          'cnssNumber', d.cnss_number,
          'address', d.address,
          'city', d.city,
          'phone', d.phone,
          'email', d.email,
          'bankName', d.bank_name,
          'bankAccount', d.bank_account
        )
      );
    END IF;
    RETURN jsonb_build_object(
      'id', c.id, 'subjectType', c.subject_type, 'subjectId', c.subject_id, 'subjectRev', c.subject_rev,
      'status', c.status, 'requestedBy', c.requested_by,
      'requestedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.requested_by),
      'requestedAt', c.requested_at, 'decidedBy', c.decided_by,
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = c.decided_by),
      'decidedAt', c.decided_at,
      'selfApproved', c.decided_by IS NOT NULL
                      AND (c.decided_by = c.requested_by OR (c.subject_type = 'supplier_invoice' AND c.decided_by = s.proposed_by)),
      'bill', v_bill,
      'companyLegal', v_company_legal);
  END
  $$;

CREATE FUNCTION app.company_invoicing_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_seller jsonb;
    v_rev integer;
    v_mentions_unverified boolean;
    v_missing_seller text[];
    v_legal_status text := 'none';
    v_waiting_id text := NULL;
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.invoice_mention_rules r WHERE r.required AND NOT r.verified
    ) INTO v_mentions_unverified;

    v_seller := app._seller_legal();
    SELECT coalesce(array_agg(split_part(r.key, '.', 2) ORDER BY r.key), '{}')
      INTO v_missing_seller
      FROM public.invoice_mention_rules r
     WHERE r.required
       AND r.scope = 'seller'
       AND nullif(btrim(v_seller ->> split_part(r.key, '.', 2)), '') IS NULL;

    SELECT d.legal_rev INTO v_rev FROM public.company_legal_details d WHERE d.company_id = v_company;
    IF v_rev IS NOT NULL AND v_rev >= 1 THEN
      SELECT t.status::text,
             CASE WHEN t.status = 'waiting' AND app.has_permission('text.check') THEN t.id::text END
        INTO v_legal_status, v_waiting_id
        FROM public.text_checks t
       WHERE t.company_id = v_company
         AND t.subject_type = 'company_legal'
         AND t.subject_id = v_company
         AND t.subject_rev = v_rev
       ORDER BY t.requested_at DESC
       LIMIT 1;
      v_legal_status := coalesce(v_legal_status, 'none');
    END IF;

    RETURN jsonb_build_object(
      'mentionsRulesUnverified', v_mentions_unverified,
      'missingSellerFields', to_jsonb(v_missing_seller),
      'legalCheckStatus', v_legal_status,
      'waitingCheckId', v_waiting_id
    );
  END
  $$;

ALTER FUNCTION app.text_check_get(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.text_check_get(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.text_check_get(uuid) TO app_user;

ALTER FUNCTION app.company_invoicing_status() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.company_invoicing_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_invoicing_status() TO app_user;

-- Serialize activation with edits to the seller revision. Read readiness after taking
-- the row lock so a settings page opened before a legal edit cannot activate invoicing.
CREATE OR REPLACE FUNCTION app.set_invoicing_live(p_live boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    readiness jsonb;
  BEGIN
    IF NOT app.is_owner() THEN RAISE EXCEPTION 'forbidden_role'; END IF;
    IF p_live IS NULL THEN RAISE EXCEPTION 'invalid_event'; END IF;
    IF p_live THEN
      PERFORM 1 FROM public.company_legal_details WHERE company_id = v_company FOR SHARE;
      readiness := app.company_invoicing_status();
      IF (readiness->>'mentionsRulesUnverified')::boolean THEN RAISE EXCEPTION 'mentions_unverified'; END IF;
      IF readiness->>'legalCheckStatus' <> 'approved' THEN RAISE EXCEPTION 'check_required'; END IF;
      IF jsonb_array_length(readiness->'missingSellerFields') > 0 THEN RAISE EXCEPTION 'missing_mentions'; END IF;
    END IF;
    UPDATE public.companies SET invoicing_live = p_live WHERE id = v_company;
  END
  $$;
