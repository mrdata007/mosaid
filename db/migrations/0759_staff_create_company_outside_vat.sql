-- 0759 (S5): the back office asks "Hors TVA ?" when it creates a company (until now only the create-company CLI
-- flag --outside-vat could put a company on cost basis 'ttc', see 0727).
-- staff.create_company_once gets a 10th argument p_outside_vat: the 0209 body (latest, no later redefinition) plus,
-- right after app.admin_create_company_with_seats and before any stock movement can exist, cost_basis = 'ttc' for an
-- outside-VAT company (auto-entrepreneur, exempt activity without a right to deduct). Absent / false = the column
-- default 'ht' (0727). The answer is part of the request hash (a retry with another answer is a different request:
-- invalid_event) and of the audit detail. The 9-argument function stays as a call with false (an older API keeps
-- working). Same checks, same owner and grant.

DROP FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text);

CREATE FUNCTION staff.create_company_once(p_token_hash text, p_event uuid, p_name text, p_owner jsonb, p_admin jsonb,
                                          p_pw_hash text, p_days integer, p_demo_request uuid, p_reason text,
                                          p_outside_vat boolean DEFAULT false) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    -- the content of the request WITHOUT the password hash (a retry makes a new password); the 9-argument call
    -- (outside VAT false) hashes exactly as 0209 did, so a replay across the two stays a replay
    h text := staff._sha256((jsonb_build_object('name', p_name, 'owner', p_owner, 'admin', p_admin, 'days', p_days,
                                                'demoRequest', p_demo_request, 'reason', p_reason)
                             || CASE WHEN coalesce(p_outside_vat, false) THEN jsonb_build_object('outsideVat', true)
                                     ELSE '{}'::jsonb END)::text);
    r jsonb;
    x record;
    d_status text;
    d_company uuid;
    v_at timestamptz;
    v_outside boolean := coalesce(p_outside_vat, false);
  BEGIN
    r := staff._event_begin(p_event, 'create_company', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF jsonb_typeof(p_owner) IS DISTINCT FROM 'object' OR jsonb_typeof(p_admin) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_owner->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_owner->'phone') IS DISTINCT FROM 'string'
       OR jsonb_typeof(p_admin->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_admin->'phone') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT (staff._name_ok(p_name) AND staff._name_ok(p_owner->>'name') AND staff._name_ok(p_admin->>'name')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_demo_request IS NOT NULL THEN
      SELECT d.status, d.company_id INTO d_status, d_company FROM public.demo_requests d WHERE d.id = p_demo_request FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF d_company IS NOT NULL THEN
        RAISE EXCEPTION 'already_converted';
      END IF;
    END IF;
    BEGIN
      SELECT * INTO x FROM app.admin_create_company_with_seats(p_name, p_owner->>'name', p_owner->>'phone',
                                                               p_admin->>'name', p_admin->>'phone', p_pw_hash, p_days);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM = 'invalid_event' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      RAISE;
    END;
    IF v_outside THEN
      -- a brand-new company has no movement and no ledger: the basis can be set without the 0017 / 0727 guards
      UPDATE public.companies c SET cost_basis = 'ttc' WHERE c.id = x.company_id;
    END IF;
    IF p_demo_request IS NOT NULL THEN
      v_at := clock_timestamp();
      UPDATE public.demo_requests d
         SET status = 'converted', status_at = v_at, status_by = v, company_id = x.company_id,
             status_note = left(coalesce(staff._clean_reason(p_reason), ''), 300)
       WHERE d.id = p_demo_request;
    END IF;
    PERFORM staff._audit('staff', v, 'company.create', x.company_id, p_demo_request::text, p_reason,
                         CASE WHEN p_demo_request IS NOT NULL THEN jsonb_build_object('demoStatus', d_status) END,
                         jsonb_build_object('companyId', x.company_id, 'name', btrim(p_name), 'ownerUserId', x.owner_user_id,
                                            'adminUserId', x.admin_user_id, 'trialEndsOn', x.trial_ends_on,
                                            'sheetExpiresAt', x.expires_at, 'demoRequestId', p_demo_request,
                                            'costBasis', CASE WHEN v_outside THEN 'ttc' ELSE 'ht' END),
                         p_event);
    r := jsonb_build_object('companyId', x.company_id, 'ownerUserId', x.owner_user_id, 'adminUserId', x.admin_user_id,
                            'trialEndsOn', x.trial_ends_on, 'demoRequestId', p_demo_request);
    PERFORM staff._event_done(p_event, 'create_company', h, v, r);
    RETURN r || jsonb_build_object('login', x.admin_login, 'expiresAt', x.expires_at, 'replay', false);
  END
  $$;

ALTER FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean) TO app_staff;
