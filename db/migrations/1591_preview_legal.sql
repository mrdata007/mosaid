-- 1591: S5 in-app Aperçu legal letterhead & partner details, matching the server PDF.
-- Moves the inline WITH...SELECT previously in api/src/registry/core.ts into a SECURITY DEFINER
-- read function app.company_preview_legal(p_kind, p_partner_id, p_invoice_id).
-- Uses 1591 to avoid clashing with #859 (1587), #866 (1588), #867 (1589), #868 (1590).

CREATE FUNCTION app.company_preview_legal(
  p_kind text,
  p_partner_id uuid DEFAULT NULL,
  p_invoice_id uuid DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    v_company_name text;
    v_seller_raw jsonb;
    v_partner_raw jsonb;
    v_seller jsonb;
    v_partner jsonb;
  BEGIN
    IF p_kind NOT IN ('sale', 'purchase') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    IF NOT (app.has_permission('sales.view') OR app.has_permission('purchases.view')) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    -- Reading a specific customer/invoice requires sales.view; a specific supplier requires purchases.view.
    IF p_kind = 'sale' AND (p_partner_id IS NOT NULL OR p_invoice_id IS NOT NULL) AND NOT app.has_permission('sales.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_kind = 'purchase' AND p_partner_id IS NOT NULL AND NOT app.has_permission('purchases.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;

    c := app.current_company_id();
    SELECT co.name INTO v_company_name FROM public.companies co WHERE co.id = c;

    -- Prefer frozen snapshot for a posted sale invoice visible to the caller; fall back to live company legal row.
    IF p_kind = 'sale' AND p_invoice_id IS NOT NULL THEN
      SELECT nullif(i.seller_legal, '{}'::jsonb), nullif(i.buyer_legal, '{}'::jsonb)
        INTO v_seller_raw, v_partner_raw
        FROM public.invoices i
       WHERE i.company_id = c
         AND i.id = p_invoice_id
         AND (NOT app._rep_limited() OR app._rep_customer_ok(i.customer_id));
    END IF;

    IF v_seller_raw IS NULL THEN
      SELECT jsonb_build_object(
        'legal_name', d.legal_name,
        'legal_form', d.legal_form,
        'capital', d.capital_text,
        'ice', d.ice,
        'if', d.tax_id,
        'rc', d.trade_register,
        'trade_register_city', d.trade_register_city,
        'patente', d.professional_tax,
        'cnss', d.cnss_number,
        'address', d.address,
        'city', d.city,
        'phone', d.phone,
        'email', d.email
      )
        INTO v_seller_raw
        FROM public.company_legal_details d
       WHERE d.company_id = c;
    END IF;

    IF v_partner_raw IS NULL AND p_partner_id IS NOT NULL AND app.has_permission('partners.view') THEN
      IF p_kind = 'purchase' THEN
        SELECT jsonb_build_object(
          'name', x.name,
          'legal_name', x.legal_name,
          'ice', x.ice,
          'if', x.tax_id,
          'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
          'patente', x.professional_tax,
          'address', x.address,
          'city', x.city,
          'phone', x.phone
        )
          INTO v_partner_raw
          FROM public.suppliers x
         WHERE x.company_id = c
           AND x.id = p_partner_id;
      ELSE
        SELECT jsonb_build_object(
          'name', x.name,
          'legal_name', x.legal_name,
          'ice', x.ice,
          'if', x.tax_id,
          'rc', CASE WHEN x.trade_register IS NOT NULL THEN concat_ws(' ', x.trade_register, x.trade_register_city) END,
          'patente', x.professional_tax,
          'address', x.address,
          'city', x.city,
          'phone', x.phone
        )
          INTO v_partner_raw
          FROM public.customers x
         WHERE x.company_id = c
           AND x.id = p_partner_id
           AND (NOT app._rep_limited() OR app._rep_customer_ok(x.id));
      END IF;
    END IF;

    -- Normalize both live rows and posted invoice snapshots (which store capital_text, tax_id, trade_register,
    -- professional_tax, cnss_number).
    IF v_seller_raw IS NOT NULL THEN
      v_seller := jsonb_build_object(
        'legalName', nullif(btrim(v_seller_raw ->> 'legal_name'), ''),
        'legalForm', nullif(btrim(v_seller_raw ->> 'legal_form'), ''),
        'capital', nullif(btrim(coalesce(v_seller_raw ->> 'capital', v_seller_raw ->> 'capital_text')), ''),
        'ice', nullif(btrim(v_seller_raw ->> 'ice'), ''),
        'if', nullif(btrim(coalesce(v_seller_raw ->> 'if', v_seller_raw ->> 'tax_id')), ''),
        'rc', nullif(btrim(coalesce(v_seller_raw ->> 'rc', v_seller_raw ->> 'trade_register')), ''),
        'tradeRegisterCity', nullif(btrim(coalesce(v_seller_raw ->> 'trade_register_city', v_seller_raw ->> 'rc_city')), ''),
        'patente', nullif(btrim(coalesce(v_seller_raw ->> 'patente', v_seller_raw ->> 'professional_tax')), ''),
        'cnss', nullif(btrim(coalesce(v_seller_raw ->> 'cnss', v_seller_raw ->> 'cnss_number')), ''),
        'address', nullif(btrim(v_seller_raw ->> 'address'), ''),
        'city', nullif(btrim(v_seller_raw ->> 'city'), ''),
        'phone', nullif(btrim(v_seller_raw ->> 'phone'), ''),
        'email', nullif(btrim(v_seller_raw ->> 'email'), '')
      );
    END IF;

    IF v_partner_raw IS NOT NULL THEN
      v_partner := jsonb_build_object(
        'name', nullif(btrim(v_partner_raw ->> 'name'), ''),
        'legalName', nullif(btrim(v_partner_raw ->> 'legal_name'), ''),
        'ice', nullif(btrim(v_partner_raw ->> 'ice'), ''),
        'if', nullif(btrim(coalesce(v_partner_raw ->> 'if', v_partner_raw ->> 'tax_id')), ''),
        'rc', nullif(btrim(coalesce(v_partner_raw ->> 'rc', v_partner_raw ->> 'trade_register')), ''),
        'patente', nullif(btrim(coalesce(v_partner_raw ->> 'patente', v_partner_raw ->> 'professional_tax')), ''),
        'address', nullif(btrim(v_partner_raw ->> 'address'), ''),
        'city', nullif(btrim(v_partner_raw ->> 'city'), ''),
        'phone', nullif(btrim(v_partner_raw ->> 'phone'), '')
      );
    END IF;

    RETURN jsonb_build_object(
      'companyName', coalesce(v_company_name, ''),
      'seller', v_seller,
      'partner', v_partner
    );
  END
  $$;

ALTER FUNCTION app.company_preview_legal(text, uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.company_preview_legal(text, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.company_preview_legal(text, uuid, uuid) TO app_user;
