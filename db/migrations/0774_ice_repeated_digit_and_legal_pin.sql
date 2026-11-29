-- 0774 (Block B6):
--   1. Refuse repeated single-digit ICE values (e.g. 000000000000000, 111111111111111) in app.is_valid_ice.
--      Restated from 0024_partners_and_checks.sql:228-236.
--   2. Dedicated function app.decide_company_legal_check for the step-up op checks.decide_company_legal
--      so approving a company_legal check requires a fresh PIN without adding a PIN to customer/supplier checks.

CREATE OR REPLACE FUNCTION app.is_valid_ice(p_ice text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_ice ~ '^[0-9]{15}$' AND p_ice !~ '^([0-9])\1{14}$'
  $$;

ALTER FUNCTION app.is_valid_ice(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.is_valid_ice(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.is_valid_ice(text) TO app_user;

CREATE FUNCTION app.decide_company_legal_check(
  p_check_id uuid,
  p_approve boolean,
  p_note text DEFAULT NULL,
  p_expected_rev integer DEFAULT NULL
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
    v_type text;
  BEGIN
    PERFORM app.require_permission('text.check');
    SELECT k.subject_type INTO v_type
      FROM public.text_checks k
     WHERE k.company_id = v_company AND k.id = p_check_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF v_type <> 'company_legal' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app.decide_text_check_at(p_check_id, p_approve, p_note, p_expected_rev);
  END
  $$;

ALTER FUNCTION app.decide_company_legal_check(uuid, boolean, text, integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.decide_company_legal_check(uuid, boolean, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.decide_company_legal_check(uuid, boolean, text, integer) TO app_user;
