-- Supplier tax regularity certificates (accountant reference, point 7).
-- Existing suppliers have no recorded certificate. This date is separate from the identity
-- Checker snapshot. Keep the existing partner write path, permissions and single audit row.
ALTER TABLE public.suppliers
  ADD COLUMN tax_certificate_date date;

CREATE FUNCTION app._supplier_tax_certificate_date(p_fields jsonb) RETURNS date
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_date date := app._j_date(p_fields, 'tax_certificate_date');
  BEGIN
    IF (v_date IS NULL AND p_fields -> 'tax_certificate_date' <> 'null'::jsonb)
        OR v_date > app._casablanca_day(now()) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN v_date;
  END
  $$;
ALTER FUNCTION app._supplier_tax_certificate_date(jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._supplier_tax_certificate_date(jsonb) FROM PUBLIC;

-- The text requires a certificate issued less than six months ago. The anniversary
-- is the first expired day. PostgreSQL clips an end-of-month anniversary to the
-- last day of the target month. This function reads no tenant data.
CREATE FUNCTION app.supplier_tax_certificate(p_issued_on date, p_today date)
  RETURNS TABLE (expires_on date, status text)
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT expiry, CASE WHEN p_issued_on IS NULL THEN 'missing'
                        WHEN p_today >= expiry THEN 'expired'
                        ELSE 'valid' END
      FROM (SELECT (p_issued_on + interval '6 months')::date AS expiry) d
  $$;
ALTER FUNCTION app.supplier_tax_certificate(date, date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.supplier_tax_certificate(date, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.supplier_tax_certificate(date, date) TO app_user;

-- The latest shared writers are from 0197. Separate the supplier-only field before
-- normalizing shared fields, and include it in the same INSERT or UPDATE.
CREATE OR REPLACE FUNCTION app._partner_create(p_type text, p_name text, p_photo_path text, p_legal jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid;
    v_table text;
    f jsonb;
    v_row jsonb;
    v_id uuid;
    v_dup boolean;
    v_certificate_date date;
  BEGIN
    IF p_type NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_table := p_type || 's';
    v_company := app.current_company_id();
    IF p_name IS NULL OR btrim(p_name) = '' OR p_photo_path IS NULL OR btrim(p_photo_path) = '' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    p_legal := coalesce(p_legal, '{}'::jsonb);
    IF p_type = 'supplier' AND p_legal ? 'tax_certificate_date' THEN
      v_certificate_date := app._supplier_tax_certificate_date(p_legal);
      p_legal := p_legal - 'tax_certificate_date';
    END IF;
    f := app._partner_fields(p_legal, false);
    IF f ->> 'ice' IS NOT NULL THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1 AND ice = $2)', v_table)
        INTO v_dup USING v_company, f ->> 'ice';
      IF v_dup THEN
        RAISE EXCEPTION 'duplicate_partner';
      END IF;
    END IF;
    BEGIN
      EXECUTE format(
        'INSERT INTO public.%I (company_id, name, photo_path, legal_name, ice, tax_id, trade_register,
                                trade_register_city, professional_tax, address, city, phone,
                                is_company, payment_terms_days, legal_rev, created_by%s)
         VALUES ($1, $2, $3, $4 ->> ''legal_name'', $4 ->> ''ice'', $4 ->> ''tax_id'', $4 ->> ''trade_register'',
                 $4 ->> ''trade_register_city'', $4 ->> ''professional_tax'', $4 ->> ''address'',
                 $4 ->> ''city'', $4 ->> ''phone'', coalesce(($4 ->> ''is_company'')::boolean, true),
                 ($4 ->> ''payment_terms_days'')::integer, 1, $5%s)
         RETURNING id, to_jsonb(%I.*)', v_table,
         CASE WHEN p_type = 'supplier' THEN ', tax_certificate_date' ELSE '' END,
         CASE WHEN p_type = 'supplier' THEN ', $6' ELSE '' END, v_table)
        INTO v_id, v_row USING v_company, btrim(p_name), btrim(p_photo_path), f, app.current_user_id(), v_certificate_date;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_partner';
    END;
    PERFORM app._open_text_check(p_type, v_id, 1, app._partner_snapshot(v_row));
    RETURN v_id;
  END
  $$;

CREATE OR REPLACE FUNCTION app._partner_update(p_type text, p_id uuid, p_fields jsonb) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    legal constant text[] := ARRAY['legal_name', 'ice', 'tax_id', 'trade_register', 'trade_register_city',
                                   'professional_tax', 'address', 'city', 'is_company'];
    v_company uuid;
    v_table text;
    f jsonb;
    v_old jsonb;
    v_new jsonb;
    v_rev integer;
    v_dup boolean;
    v_legal_changed boolean;
    v_certificate jsonb := '{}'::jsonb;
  BEGIN
    IF p_type NOT IN ('customer', 'supplier') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_table := p_type || 's';
    v_company := app.current_company_id();
    EXECUTE format('SELECT to_jsonb(p) FROM public.%I p WHERE p.company_id = $1 AND p.id = $2 FOR UPDATE', v_table)
      INTO v_old USING v_company, p_id;
    IF v_old IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_type = 'supplier' AND p_fields ? 'tax_certificate_date' THEN
      v_certificate := jsonb_build_object('tax_certificate_date', app._supplier_tax_certificate_date(p_fields));
      p_fields := p_fields - 'tax_certificate_date';
    END IF;
    f := app._partner_fields(p_fields, true);
    v_new := v_old || f || v_certificate;
    IF v_new = v_old THEN
      RETURN;
    END IF;
    v_legal_changed := EXISTS (SELECT 1 FROM unnest(legal) AS k WHERE v_new -> k IS DISTINCT FROM v_old -> k);
    IF v_new ->> 'ice' IS NOT NULL AND v_new -> 'ice' IS DISTINCT FROM v_old -> 'ice' THEN
      EXECUTE format('SELECT EXISTS (SELECT 1 FROM public.%I WHERE company_id = $1 AND ice = $2 AND id <> $3)', v_table)
        INTO v_dup USING v_company, v_new ->> 'ice', p_id;
      IF v_dup THEN
        RAISE EXCEPTION 'duplicate_partner';
      END IF;
    END IF;
    v_rev := (v_old ->> 'legal_rev')::integer + CASE WHEN v_legal_changed THEN 1 ELSE 0 END;
    BEGIN
      EXECUTE format(
        'UPDATE public.%I SET name = $3 ->> ''name'', photo_path = $3 ->> ''photo_path'',
                legal_name = $3 ->> ''legal_name'', ice = $3 ->> ''ice'', tax_id = $3 ->> ''tax_id'',
                trade_register = $3 ->> ''trade_register'', trade_register_city = $3 ->> ''trade_register_city'',
                professional_tax = $3 ->> ''professional_tax'',
                address = $3 ->> ''address'', city = $3 ->> ''city'', phone = $3 ->> ''phone'',
                is_company = ($3 ->> ''is_company'')::boolean,
                payment_terms_days = ($3 ->> ''payment_terms_days'')::integer,
                active = ($3 ->> ''active'')::boolean, legal_rev = $4%s
          WHERE company_id = $1 AND id = $2', v_table,
          CASE WHEN p_type = 'supplier' THEN ', tax_certificate_date = ($3 ->> ''tax_certificate_date'')::date' ELSE '' END)
        USING v_company, p_id, v_new, v_rev;
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'duplicate_partner';
    END;
    IF v_legal_changed THEN
      PERFORM app._open_text_check(p_type, p_id, v_rev, app._partner_snapshot(v_new));
    END IF;
  END
  $$;
