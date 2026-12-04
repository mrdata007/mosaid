-- trial_ends_on is the Casablanca date when editing stops. The grace period is 30 calendar days.
CREATE OR REPLACE FUNCTION app._plan_access(p_state app.plan_state, p_trial_ends_on date, p_today date) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE WHEN p_state = 'active' THEN 'full'
                WHEN p_state = 'trial' AND p_today < p_trial_ends_on THEN 'full'
                WHEN p_state = 'trial' AND p_today < p_trial_ends_on + 30 THEN 'read_only'
                ELSE 'blocked' END
  $$;

-- The beneficiary for this company's subscription. A missing row means staff have yet to supply the RIB.
CREATE TABLE app.subscription_transfer_settings (
  company_id uuid PRIMARY KEY REFERENCES public.companies(id) ON DELETE CASCADE,
  rib text NOT NULL CHECK (rib ~ '^[0-9]{24}$')
);
ALTER TABLE app.subscription_transfer_settings OWNER TO app_owner;
REVOKE ALL ON app.subscription_transfer_settings FROM PUBLIC, app_user, app_auth, app_staff;

CREATE FUNCTION app.subscription_transfer_rib() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
    SELECT s.rib FROM app.subscription_transfer_settings s
    WHERE s.company_id = app.current_company_id() AND app.is_owner()
  $$;
ALTER FUNCTION app.subscription_transfer_rib() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.subscription_transfer_rib() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.subscription_transfer_rib() TO app_user;

CREATE FUNCTION staff.set_subscription_rib_once(p_token_hash text, p_event uuid, p_company uuid, p_rib text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = staff, pg_temp AS $$
  DECLARE
    actor uuid := staff._require(p_token_hash, 'admin');
    fingerprint text := staff._sha256(jsonb_build_array(p_company,p_rib,p_reason)::text);
    result jsonb;
    previous text;
  BEGIN
    result := staff._event_begin(p_event,'set_subscription_rib',fingerprint,actor);
    IF result IS NOT NULL THEN RETURN result; END IF;
    IF p_rib IS NOT NULL AND p_rib !~ '^[0-9]{24}$' THEN RAISE EXCEPTION 'invalid_input'; END IF;
    PERFORM 1 FROM public.companies WHERE id=p_company FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
    SELECT right(s.rib,4) INTO previous FROM app.subscription_transfer_settings s WHERE s.company_id=p_company;
    IF p_rib IS NULL THEN
      DELETE FROM app.subscription_transfer_settings WHERE company_id=p_company;
    ELSE
      INSERT INTO app.subscription_transfer_settings(company_id,rib) VALUES (p_company,p_rib)
      ON CONFLICT (company_id) DO UPDATE SET rib=excluded.rib;
    END IF;
    PERFORM staff._audit('staff',actor,'company.set_subscription_rib',p_company,NULL,p_reason,
      jsonb_build_object('last4',previous),jsonb_build_object('last4',right(p_rib,4)),p_event);
    result := jsonb_build_object('companyId',p_company,'last4',right(p_rib,4));
    RETURN staff._event_done(p_event,'set_subscription_rib',fingerprint,actor,result);
  END $$;
ALTER FUNCTION staff.set_subscription_rib_once(text,uuid,uuid,text,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.set_subscription_rib_once(text,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.set_subscription_rib_once(text,uuid,uuid,text,text) TO app_staff;
