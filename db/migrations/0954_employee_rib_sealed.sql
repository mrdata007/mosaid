-- Payroll C2 (spec §3.2, lead decision: PIN on RIB change): the employee's RIB, sealed like 0262.
-- The API encrypts the 24 digits with the company file key (context mosaid-employee-rib-v1) and sends
-- the envelope, the key id, the last four digits and a keyed replay fingerprint; the database never
-- sees the plain RIB and no function returns the envelope. The API op asks for the PIN (stepUp); this
-- is the only writer of the RIB columns of employee_pay_facts.

-- Same key lifecycle and conflict target as app.bank_account_key (0262) / app.drive_upload_key (0064),
-- behind the payroll guard instead of cash.manage. Only the API's RIB write preparation calls it.
CREATE FUNCTION app.payroll_rib_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
  BEGIN
    PERFORM app._payroll_guard('payroll.prepare');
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

-- The new RIB applies from the current month: the row in effect this month (made from the row before
-- it when the month has none) and every later-dated row. Earlier months keep the RIB they had, so a
-- later transfer list can say "RIB changed since the last paid run" from rib_changed_at.
CREATE FUNCTION app.employee_rib_set_once(
  p_event uuid, p_employee uuid, p_key_id uuid, p_rib_enc bytea, p_last4 text, p_fingerprint text
) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    k CONSTANT text := 'employee_rib_set';
    m date := date_trunc('month', current_date)::date;
    h text;
    v uuid;
    v_new uuid;
    prev public.employee_pay_facts%ROWTYPE;
  BEGIN
    PERFORM app._payroll_guard('payroll.prepare');
    IF p_employee IS NULL OR p_key_id IS NULL OR p_rib_enc IS NULL
       OR p_last4 IS NULL OR p_last4 !~ '^[0-9]{4}$' OR p_fingerprint IS NULL OR p_fingerprint !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- The fingerprint is keyed and deterministic; the fresh ciphertext never takes part in the retry identity.
    h := encode(sha256(convert_to(jsonb_build_array(p_employee, p_last4, p_fingerprint)::text, 'UTF8')), 'hex');
    v := app._event_begin(p_event, k, h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM 1 FROM public.employees e WHERE e.company_id = c AND e.id = p_employee FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.company_file_keys fk WHERE fk.company_id = c AND fk.id = p_key_id AND fk.retired_at IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO prev FROM public.employee_pay_facts f
     WHERE f.company_id = c AND f.employee_id = p_employee AND f.valid_from <= m
     ORDER BY f.valid_from DESC LIMIT 1;
    BEGIN
      IF NOT FOUND OR prev.valid_from < m THEN
        -- This month has no row yet: carry the facts of the row before it (or the defaults).
        INSERT INTO public.employee_pay_facts (company_id, employee_id, valid_from, dependents, marital_status, address,
          pay_method, rib_key_id, rib_enc, rib_last4, rib_changed_at, created_by)
        VALUES (c, p_employee, m, coalesce(prev.dependents, 0), prev.marital_status, prev.address,
          coalesce(prev.pay_method, 'virement'), p_key_id, p_rib_enc, p_last4, now(), app.current_user_id())
        RETURNING id INTO v_new;
        v := v_new;
      ELSE
        v := prev.id;
      END IF;
      UPDATE public.employee_pay_facts f
         SET rib_key_id = p_key_id, rib_enc = p_rib_enc, rib_last4 = p_last4, rib_changed_at = now(), updated_at = now()
       WHERE f.company_id = c AND f.employee_id = p_employee AND f.valid_from >= m AND f.id IS DISTINCT FROM v_new;
    EXCEPTION
      WHEN check_violation THEN RAISE EXCEPTION 'invalid_input';
    END;
    RETURN app._event_end(p_event, k, h, v);
  END
  $$;

ALTER FUNCTION app.payroll_rib_key(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.employee_rib_set_once(uuid, uuid, uuid, bytea, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.payroll_rib_key(uuid, text), app.employee_rib_set_once(uuid, uuid, uuid, bytea, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.payroll_rib_key(uuid, text), app.employee_rib_set_once(uuid, uuid, uuid, bytea, text, text) TO app_user;
