-- 0221: a verified e-mail is the owner's recovery route by default (lead's call, 2026-11-20, for Ali:
-- "we will use email only for now"; the e-mail is the safer channel, so this only tightens).
--   (a) Once an owner has a verified e-mail, recovery goes by e-mail unless he explicitly chose SMS AND
--       the server has an SMS provider. Back-fill: every verified e-mail becomes the route. A newly
--       verified e-mail becomes the route again (auth._recovery_channel_follows_email, a trigger, so the
--       writers of 0157 / 0193 / 0194 that put the choice back on SMS are not restated one by one).
--   (b) Changing the e-mail no longer puts the choice back on SMS: the choice stays, and an e-mail route
--       waits for the new address to be verified (until then, no route: Paramètres says so). Clearing the
--       e-mail of an account with a phone puts it on SMS (nothing else is left). The 0157 check "e-mail
--       chosen = verified e-mail there" goes: the lookup itself only ever uses a verified e-mail.
--   (c) auth.start_owner_recovery(contact, request, code, sms_on): the API says whether the server can
--       send SMS. sms_on = false: only a verified e-mail starts a recovery (whatever the stored choice),
--       a phone number never matches. The 3-argument form stays as the SMS-on case (old callers, tests).
-- Anti-enumeration unchanged: a contact that is no owner's route returns no row, as an unknown one.

-- (a) back-fill
UPDATE auth.credentials SET recovery_channel = 'email'
 WHERE email IS NOT NULL AND email_verified_at IS NOT NULL AND recovery_channel <> 'email';

-- (b) the old check would refuse an e-mail route waiting for its verification
ALTER TABLE auth.credentials DROP CONSTRAINT credentials_recovery_channel_ready_check;

CREATE FUNCTION auth._recovery_channel_follows_email() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF NEW.email IS NOT NULL AND NEW.email_verified_at IS NOT NULL
       AND (TG_OP = 'INSERT' OR OLD.email_verified_at IS NULL OR OLD.email IS DISTINCT FROM NEW.email) THEN
      -- A newly verified e-mail is the route.
      NEW.recovery_channel := 'email';
    ELSIF TG_OP = 'UPDATE' AND NEW.email IS DISTINCT FROM OLD.email THEN
      -- A new (unverified) or cleared e-mail keeps the choice; cleared with a phone left: SMS.
      NEW.recovery_channel := CASE WHEN NEW.email IS NULL AND NEW.phone_e164 IS NOT NULL THEN 'sms' ELSE OLD.recovery_channel END;
    END IF;
    RETURN NEW;
  END
  $$;

CREATE TRIGGER credentials_recovery_channel_follows_email
  BEFORE INSERT OR UPDATE OF email, email_verified_at, recovery_channel ON auth.credentials
  FOR EACH ROW EXECUTE FUNCTION auth._recovery_channel_follows_email();

-- (c) 0194's _owner_by_contact + the server's SMS flag.
CREATE FUNCTION auth._owner_by_contact(p_contact text, p_sms_on boolean)
  RETURNS TABLE (user_id uuid, company_id uuid, channel text, destination text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.user_id, m.company_id,
           CASE WHEN p_sms_on AND c.recovery_channel = 'sms' THEN 'sms' ELSE 'email' END,
           CASE WHEN p_sms_on AND c.recovery_channel = 'sms' THEN c.phone_e164 ELSE c.email END
      FROM auth.credentials c
      JOIN public.users u ON u.id = c.user_id
      JOIN public.memberships m ON m.user_id = u.id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE ((p_sms_on AND c.recovery_channel = 'sms' AND c.phone_e164 = p_contact)
            OR ((c.recovery_channel = 'email' OR NOT p_sms_on) AND c.email = p_contact AND c.email_verified_at IS NOT NULL))
       AND u.active AND NOT u.is_shop_account
       AND m.active AND r.active AND r.is_owner
       AND app._seat_activated(m.company_id, c.user_id)
     ORDER BY m.created_at, m.company_id
     LIMIT 1
  $$;

-- 0194's start_owner_recovery body (limits unchanged) on the lookup above.
CREATE FUNCTION auth.start_owner_recovery(p_contact text, p_request_hash text, p_code_hash text, p_sms_on boolean)
  RETURNS TABLE (channel text, destination text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    o record;
  BEGIN
    IF p_request_hash IS NULL OR p_request_hash !~ '^[0-9a-f]{64}$' OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$'
       OR p_sms_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO o FROM auth._owner_by_contact(p_contact, p_sms_on);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.credentials c WHERE c.user_id = o.user_id FOR UPDATE;
    IF (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 hour') >= 3
       OR (SELECT count(*) FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 day') >= 6
       OR (SELECT coalesce(sum(CASE WHEN r.used_at IS NULL OR r.purpose = 'password' THEN r.attempts ELSE r.attempts - 1 END), 0)
             FROM auth.recoveries r WHERE r.user_id = o.user_id AND r.created_at > now() - interval '1 day') >= 10 THEN
      RETURN;
    END IF;
    INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at)
      VALUES (o.company_id, o.user_id, o.channel, p_request_hash, p_code_hash, now() + interval '10 minutes');
    PERFORM auth._event(o.company_id, o.user_id, NULL, 'recovery_requested', NULL);
    RETURN QUERY SELECT o.channel, o.destination;
  END
  $$;

-- The 3-argument form: the SMS-on case (one body for the limits).
CREATE OR REPLACE FUNCTION auth.start_owner_recovery(p_contact text, p_request_hash text, p_code_hash text)
  RETURNS TABLE (channel text, destination text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT * FROM auth.start_owner_recovery(p_contact, p_request_hash, p_code_hash, true)
  $$;

ALTER FUNCTION auth._recovery_channel_follows_email() OWNER TO app_owner;
ALTER FUNCTION auth._owner_by_contact(text, boolean) OWNER TO app_owner;
ALTER FUNCTION auth.start_owner_recovery(text, text, text, boolean) OWNER TO app_owner;
ALTER FUNCTION auth.start_owner_recovery(text, text, text) OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth._recovery_channel_follows_email() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._owner_by_contact(text, boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.start_owner_recovery(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth.start_owner_recovery(text, text, text, boolean) TO app_auth;
