-- 1380 (S2 onboarding, plan-auto-onboarding-2026-12-05 §1 / §3 / §5, Ali's decisions 2026-12-05): the activation
-- LINK. Ali reviews a demo request and clicks "Créer le compte"; the person gets an e-mail link, types his phone
-- number and sets Mosaid up alone (e-mail, own password, 6-digit PIN). No access sheet is printed.
--
-- 1. auth.activation_links: one row per link. The token (32 random bytes, made in the admin program) is NEVER
--    here: only its SHA-256. Bound to ONE seat (company + user). 7 days (ADMIN_SHEET_DAYS), single use. The person
--    must type the seat's phone number: wrong_tries is COUNTED BEFORE it is compared, 5 wrong = dead
--    (revoked_reason 'tries'). One LIVE link per seat (partial unique index). Reminders (r1 / r2) and a manual
--    re-send each make a NEW row of the same chain and revoke the previous one; a chain has at most one r1 and one
--    r2 (partial unique index), so a job run twice never mails twice.
--    Owner app_owner, RLS on, no policy, no privilege for anyone (as every auth table): only definer functions.
-- 2. auth._activation_seat_open(user): the seat has not finished its set-up: no PIN and no PERMANENT password, and
--    no access sheet still valid. A link gives the right to choose a first password and PIN, never rights over an
--    existing PIN or password (Fable: first activation only). A seat whose link was used but whose set-up was never
--    finished is still open, so "Renvoyer le lien" works for it.
-- 3. auth.activation_peek(token_hash): is the link alive (marks opened_at, consumes NOTHING: mail scanners open
--    links) and the company name. auth.redeem_activation(token_hash, phone, secret_hash, temp_hash): the single use.
--    A right phone makes this browser a device of the person with must_setup and the 24 h set-up right, exactly
--    what a right access sheet does (0193 finish_password_login): the credentials get a throw-away TEMPORARY
--    password (hash made by the API from random bytes nobody knows, consumed at once), so the existing
--    auth.setup_context / auth.finish_setup / SetupPage walk on unchanged. The link's e-mail is recorded as the
--    seat's e-mail AND marked verified (the person read it in that mailbox); typing another one in the set-up
--    makes it unverified again (finish_setup's own rule). Events credentials_issued + account_activated (+ the
--    admins' notice), as an access sheet. Never raises for a refusal: the wrong-try counter must commit.
-- 4. app.admin_create_company_with_seats / app.admin_create_company_one_seat (0194 / 1360) restated: a NULL password
--    hash = no access sheet (the seat sleeps without credentials until its link is used).
-- 5. staff.create_company_once v3 (1360 restated, two more arguments): p_link_hash + p_link_to ('owner' | 'admin').
--    From a demo request, instead of the sheet, it mints the link for that seat with the REQUEST'S e-mail (read
--    here, never typed) in the same transaction. The answer carries the link's recipient ONCE (never stored in
--    admin_events); the journal holds ids only. Old 10-argument signature dropped.
-- 6. staff.resend_activation_once: "Renvoyer le lien" (admin): revokes the live link, makes a new one (optionally
--    for a corrected e-mail address), at most 5 manual re-sends per seat per 24 h, refuses a seat whose set-up is
--    finished. staff.issue_sheet_once (0209) restated: issuing an access sheet revokes the seat's live link (one
--    way in at a time).
-- 7. staff.activation_statuses(token, company ids): for the admin screens (lecture): Envoyé / Ouvert / Activé /
--    Expiré / Non envoyé / Fiche, from our own records (no tracking pixel); the e-mail masked.
-- 8. Three functions of the reminder job, which has no staff session (as staff.begin_login): activation_job_due,
--    activation_job_remind, activation_job_expired. They only list the links that are due and make the replacement link
--    of a reminder (hash and sealed token from the caller); the 48 h and 24 h before expiry reminders keep the SAME
--    expires_at (the deadline is never stretched).
-- 9. The OUTBOX (lead decision on #382: the admin program has no outbound network, the customer API has). The admin
--    program never sends a mail: with each link it writes one row to auth.activation_outbox. The token travels in that
--    row SEALED: RSA-OAEP (SHA-256) under a PUBLIC key the admin program holds; only the sender holds the private key
--    (customer API, ACTIVATION_OUTBOX_PRIVATE_KEY), so the admin program, a database dump or an operator reading the
--    table cannot read a token. The row holds no address, name or company (the sender joins them from the link at send
--    time) and its sealed token is set to NULL the moment the mail is sent or given up. The sender (app_auth) uses
--    auth.activation_outbox_claim (skips a link that is no longer live, closes a claim older than 10 minutes as
--    "unknown": it may have left, never sent twice, retries a provider refusal 3 times) and auth.activation_outbox_done
--    (records sent_at / send_error on the link: the admin screens read "Envoyé / Non envoyé" from them; "En attente"
--    while the row is pending).
-- Fable review of #382 (all applied here):
--   F1  app._issue_credentials (0625, restated) revokes the seat's live link: a sheet made from Paramètres or the CLI
--       kills it too, not only staff.issue_sheet_once.
--   F2  resend_activation_once takes the same advisory lock as the reminder job (no unique_violation 500 on a race).
--   F3  wherever a link dies (used, revoked by a re-send, a sheet, 5 wrong tries, a reminder replacing it, its expiry)
--       its pending outbox row is closed and the sealed token erased (auth._activation_close_outbox / _sweep_expired),
--       whether or not a sender is running.
--   F4  the re-send audit row names the seat (owner / member).
--   Q1  (lead decision) the DATABASE refuses an owner link when the request says requester_is_owner = false, and a
--       set-up-person link when it says true ('owner_link_refused'); for a request that never said, the choice of Ali's
--       screen is RECORDED on the request in the same transaction (journal: requesterIsOwnerRecorded).
-- Migration range of this work: 1380-1389.

-- ---------------------------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE auth.activation_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  chain_id            uuid NOT NULL,
  kind                text NOT NULL CHECK (kind IN ('first', 'resend', 'r1', 'r2')),
  token_hash          text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  company_id          uuid NOT NULL REFERENCES public.companies (id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
  email               text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
                                           AND email = lower(email)),
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  sent_at             timestamptz,
  send_error          text CHECK (send_error IS NULL OR send_error ~ '^[a-z0-9_:]{1,40}$'),
  opened_at           timestamptz,
  used_at             timestamptz,
  revoked_at          timestamptz,
  revoked_reason      text CHECK (revoked_reason IS NULL OR revoked_reason IN ('replaced', 'sheet', 'tries')),
  wrong_tries         integer NOT NULL DEFAULT 0 CHECK (wrong_tries BETWEEN 0 AND 5),
  expired_notified_at timestamptz,
  made_by             uuid REFERENCES staff.staff_users (id),
  CHECK (expires_at > created_at),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL)),
  CHECK (NOT (used_at IS NOT NULL AND revoked_at IS NOT NULL))
);
-- one LIVE link per seat
CREATE UNIQUE INDEX activation_links_live ON auth.activation_links (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
-- a chain has at most one r1 and one r2 (a job run twice never makes two)
CREATE UNIQUE INDEX activation_links_chain_kind ON auth.activation_links (chain_id, kind) WHERE kind IN ('r1', 'r2');
CREATE INDEX activation_links_user ON auth.activation_links (user_id, created_at DESC);
CREATE INDEX activation_links_company ON auth.activation_links (company_id);

ALTER TABLE auth.activation_links OWNER TO app_owner;
ALTER TABLE auth.activation_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE auth.activation_links FROM PUBLIC;

-- The outbox (header, item 9). Ids only plus the SEALED token; the sealed token never outlives the send.
CREATE TABLE auth.activation_outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('link', 'reminder', 'expired')),
  link_id      uuid NOT NULL REFERENCES auth.activation_links (id) ON DELETE CASCADE,
  sealed_token text CHECK (sealed_token IS NULL OR (length(sealed_token) BETWEEN 100 AND 1000 AND sealed_token ~ '^[A-Za-z0-9+/]+={0,2}$')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  claimed_at   timestamptz,
  next_try_at  timestamptz NOT NULL DEFAULT now(),
  attempts     integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
  done_at      timestamptz,
  outcome      text CHECK (outcome IS NULL OR outcome ~ '^[a-z0-9_:]{1,40}$'),
  -- the "expired" mail carries no link, so no token; a link / reminder row holds its token until it is done
  CHECK ((kind = 'expired') = (sealed_token IS NULL) OR done_at IS NOT NULL),
  CHECK (done_at IS NULL OR sealed_token IS NULL)
);
CREATE INDEX activation_outbox_pending ON auth.activation_outbox (next_try_at) WHERE done_at IS NULL;
CREATE INDEX activation_outbox_link ON auth.activation_outbox (link_id);
ALTER TABLE auth.activation_outbox OWNER TO app_owner;
ALTER TABLE auth.activation_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE auth.activation_outbox FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Seat helpers
-- ---------------------------------------------------------------------------------------------

-- The seat has not finished its set-up (see the header). Internal: no EXECUTE for anyone.
CREATE FUNCTION auth._activation_seat_open(p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM auth.credentials c
       WHERE c.user_id = p_user
         AND c.pin_hash IS NULL
         AND (c.pw_hash IS NULL OR c.pw_temporary)
         -- an access sheet still valid is another way in: the link gives way to it
         AND NOT (c.pw_temporary AND c.pw_expires_at > now())
    )
  $$;

-- The link may still be redeemed: not used, not revoked, not expired, fewer than 5 wrong tries, an open seat that
-- is an active person with an active membership in exactly one company, never a shop account. Internal.
CREATE FUNCTION auth._activation_live(l auth.activation_links) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > now() AND l.wrong_tries < 5
       AND auth._activation_seat_open(l.user_id)
       AND EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = l.company_id AND m.user_id = l.user_id AND m.active AND u.active AND NOT u.is_shop_account)
       AND NOT EXISTS (SELECT 1 FROM public.memberships o WHERE o.user_id = l.user_id AND o.company_id <> l.company_id)
  $$;

-- F3: close the pending outbox rows of a seat whose link is no longer usable (used or revoked): the sealed token is erased
-- at once, whether or not a sender is running. Internal.
CREATE FUNCTION auth._activation_close_outbox(p_user uuid) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.activation_outbox o SET done_at = now(), sealed_token = NULL, outcome = 'skipped'
      FROM auth.activation_links l
     WHERE l.id = o.link_id AND l.user_id = p_user AND o.done_at IS NULL AND (l.used_at IS NOT NULL OR l.revoked_at IS NOT NULL)
  $$;

-- F3: the same for a link that ran out (its reminder / link mail has nothing left to open). Internal.
CREATE FUNCTION auth._activation_sweep_expired() RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    UPDATE auth.activation_outbox o SET done_at = now(), sealed_token = NULL, outcome = 'skipped'
      FROM auth.activation_links l
     WHERE l.id = o.link_id AND o.done_at IS NULL AND o.kind <> 'expired' AND l.expires_at <= now()
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. The person's side (EXECUTE: app_auth)
-- ---------------------------------------------------------------------------------------------

-- Opening the page: alive or not, and the company's name when alive. Consumes nothing; marks opened_at once.
CREATE FUNCTION auth.activation_peek(p_token_hash text) RETURNS TABLE (live boolean, company_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    l auth.activation_links;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO l FROM auth.activation_links x WHERE x.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR NOT auth._activation_live(l) THEN
      RETURN QUERY SELECT false, NULL::text;
      RETURN;
    END IF;
    IF l.opened_at IS NULL THEN
      UPDATE auth.activation_links x SET opened_at = now() WHERE x.id = l.id;
    END IF;
    RETURN QUERY SELECT true, co.name FROM public.companies co WHERE co.id = l.company_id;
  END
  $$;

-- The single use. outcome: 'ok' (this browser is now the person's device, must_setup, 24 h), 'wrong_phone' (the
-- number is not the seat's; counted), 'dead' (unknown, used, revoked, expired, five wrong tries, seat not open):
-- the SAME answer for every dead case. email = the link's address and person_name his name, only with 'ok'.
CREATE FUNCTION auth.redeem_activation(p_token_hash text, p_phone text, p_secret_hash text, p_temp_hash text)
  RETURNS TABLE (outcome text, email text, person_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    l auth.activation_links;
    c auth.credentials;
    n integer;
    v_enrol text;
    v_dev uuid;
  BEGIN
    IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$'
       OR p_secret_hash IS NULL OR p_secret_hash !~ '^[0-9a-f]{64}$' OR NOT auth._pw_hash_ok(p_temp_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- the link row lock makes 20 parallel redeems one after the other: the first wins, the rest see it used
    SELECT * INTO l FROM auth.activation_links x WHERE x.token_hash = p_token_hash FOR UPDATE;
    IF NOT FOUND OR NOT auth._activation_live(l) THEN
      RETURN QUERY SELECT 'dead'::text, NULL::text, NULL::text;
      RETURN;
    END IF;
    -- counted BEFORE compared (as the PIN and the password): committed even when the phone is wrong
    UPDATE auth.activation_links x SET wrong_tries = x.wrong_tries + 1 WHERE x.id = l.id RETURNING x.wrong_tries INTO n;
    SELECT * INTO c FROM auth.credentials cr WHERE cr.user_id = l.user_id FOR UPDATE;
    IF NOT FOUND OR c.phone_e164 IS NULL OR p_phone IS NULL OR c.phone_e164 <> p_phone THEN
      IF n >= 5 THEN
        UPDATE auth.activation_links x SET revoked_at = now(), revoked_reason = 'tries' WHERE x.id = l.id;
        PERFORM auth._activation_close_outbox(l.user_id);
        RETURN QUERY SELECT 'dead'::text, NULL::text, NULL::text;
      ELSE
        RETURN QUERY SELECT 'wrong_phone'::text, NULL::text, NULL::text;
      END IF;
      RETURN;
    END IF;

    -- Right phone. A throw-away temporary password (consumed at once) so the set-up walks on as after a sheet;
    -- no PIN yet (the seat is open); the lock counters start again.
    UPDATE auth.credentials cr
       SET pw_hash = p_temp_hash, pw_set_at = now(), pw_temporary = true, pw_expires_at = now(),
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0,
           pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL,
           failed_count = 0, locked_at = NULL, locked_until = NULL, lock_count = 0
     WHERE cr.user_id = l.user_id;
    -- the link's address: the person read it in that mailbox. Skipped when another account already holds it.
    IF NOT EXISTS (SELECT 1 FROM auth.credentials o WHERE o.email = l.email AND o.user_id <> l.user_id) THEN
      UPDATE auth.credentials cr
         SET email = l.email, email_verified_at = now(), email_code_hash = NULL, email_code_until = NULL, email_code_tries = 0,
             email_claim = NULL
       WHERE cr.user_id = l.user_id AND (cr.email IS DISTINCT FROM l.email OR cr.email_verified_at IS NULL);
    END IF;
    -- an earlier abandoned try of this seat ends here (as app._issue_credentials, 0625)
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = l.user_id AND s.revoked_at IS NULL;
    UPDATE public.enrolled_devices d SET revoked_at = now()
      FROM auth.device_secrets ds
     WHERE ds.device_id = d.id AND d.user_id = l.user_id AND d.revoked_at IS NULL AND ds.confirm_until IS NOT NULL;
    PERFORM auth._event(l.company_id, l.user_id, NULL, 'credentials_issued', NULL);
    -- A one-time enrolment made and redeemed here (never shown to anyone), as 0193's password login.
    v_enrol := encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text || clock_timestamp()::text, 'UTF8')), 'hex');
    INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
      VALUES (l.company_id, v_enrol, l.user_id, false, 'Navigateur', l.user_id, now() + interval '1 minute');
    SELECT x.device_id INTO v_dev FROM auth.redeem_web_enrolment(v_enrol, p_secret_hash) x;
    IF v_dev IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.device_secrets ds
       SET must_setup = true, confirm_until = now() + interval '24 hours', may_set_pin = true
     WHERE ds.device_id = v_dev;
    PERFORM auth._event(l.company_id, l.user_id, v_dev, 'web_device_by_password', NULL);
    PERFORM auth._event(l.company_id, l.user_id, v_dev, 'account_activated', NULL);
    PERFORM auth._notify_admins(l.company_id, l.user_id, 'account_activated', NULL);
    UPDATE auth.activation_links x SET used_at = now() WHERE x.id = l.id;
    PERFORM auth._activation_close_outbox(l.user_id);
    RETURN QUERY SELECT 'ok'::text, l.email, (SELECT u.display_name FROM public.users u WHERE u.id = l.user_id);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Seats without a sheet (0194 / 1360 restated: p_*_pw_hash NULL = no access sheet)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app.admin_create_company_with_seats(
    p_name text, p_owner_name text, p_owner_phone text,
    p_admin_name text, p_admin_phone text, p_admin_pw_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, owner_user_id uuid, admin_user_id uuid, admin_login text,
                 expires_at timestamptz, trial_ends_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_name text := btrim(p_name);
    v_owner_name text := btrim(p_owner_name);
    v_admin_name text := btrim(p_admin_name);
    v_company uuid;
    v_trial date;
    v_owner_role uuid;
    v_admin_role uuid;
    v_owner uuid;
    v_admin uuid;
    v_login text;
    v_until timestamptz;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 120
       OR v_owner_name IS NULL OR v_owner_name = '' OR length(v_owner_name) > 80
       OR v_admin_name IS NULL OR v_admin_name = '' OR length(v_admin_name) > 80
       OR v_name ~ '[[:cntrl:]]' OR v_owner_name ~ '[[:cntrl:]]' OR v_admin_name ~ '[[:cntrl:]]'
       OR p_days IS NULL OR p_days < 1 OR p_days > 7
       -- 1380: a NULL hash = no access sheet (the link mode)
       OR (p_admin_pw_hash IS NOT NULL AND NOT auth._pw_hash_ok(p_admin_pw_hash)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_owner_phone IS NULL OR p_owner_phone !~ '^\+[1-9][0-9]{7,14}$'
       OR p_admin_phone IS NULL OR p_admin_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF p_owner_phone = p_admin_phone THEN
      RAISE EXCEPTION 'same_phone';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 IN (p_owner_phone, p_admin_phone)) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;

    -- 0060: the column defaults start the 30-day trial.
    INSERT INTO public.companies (name) VALUES (v_name) RETURNING id, companies.trial_ends_on INTO v_company, v_trial;
    PERFORM app.create_template_roles(v_company);
    SELECT r.id INTO v_owner_role FROM public.company_roles r WHERE r.company_id = v_company AND r.is_owner;
    SELECT r.id INTO v_admin_role FROM public.company_roles r WHERE r.company_id = v_company AND r.template_key = 'admin';
    IF v_owner_role IS NULL OR v_admin_role IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.users (display_name) VALUES (v_owner_name) RETURNING id INTO v_owner;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_owner, v_owner_role);
    INSERT INTO public.users (display_name) VALUES (v_admin_name) RETURNING id INTO v_admin;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_admin, v_admin_role);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_owner, p_owner_phone);
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_admin, p_admin_phone);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    INSERT INTO auth.events (company_id, user_id, kind, by_user_id, role_id)
      VALUES (v_company, v_owner, 'member_created', NULL, v_owner_role),
             (v_company, v_admin, 'member_created', NULL, v_admin_role);

    IF p_admin_pw_hash IS NOT NULL THEN
      -- The admin's access sheet: the 0193 core (event credentials_issued by NULL = Mosaid staff).
      SELECT x.phone_e164, x.expires_at INTO v_login, v_until
        FROM app._issue_credentials(v_company, v_admin, p_admin_pw_hash, p_days, NULL) x;
    ELSE
      v_login := p_admin_phone;
      v_until := NULL;
    END IF;

    RETURN QUERY SELECT v_company, v_owner, v_admin, v_login, v_until, v_trial;
  END
  $$;

CREATE OR REPLACE FUNCTION app.admin_create_company_one_seat(
    p_name text, p_owner_name text, p_owner_phone text, p_pw_hash text, p_days integer)
  RETURNS TABLE (company_id uuid, owner_user_id uuid, admin_user_id uuid, admin_login text,
                 expires_at timestamptz, trial_ends_on date)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_name text := btrim(p_name);
    v_owner_name text := btrim(p_owner_name);
    v_company uuid;
    v_trial date;
    v_owner_role uuid;
    v_owner uuid;
    v_login text;
    v_until timestamptz;
  BEGIN
    IF v_name IS NULL OR v_name = '' OR length(v_name) > 120
       OR v_owner_name IS NULL OR v_owner_name = '' OR length(v_owner_name) > 80
       OR v_name ~ '[[:cntrl:]]' OR v_owner_name ~ '[[:cntrl:]]'
       -- 1380: a NULL hash = no access sheet (the link mode)
       OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR (p_pw_hash IS NOT NULL AND NOT auth._pw_hash_ok(p_pw_hash)) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_owner_phone IS NULL OR p_owner_phone !~ '^\+[1-9][0-9]{7,14}$' THEN
      RAISE EXCEPTION 'invalid_phone';
    END IF;
    IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.phone_e164 = p_owner_phone) THEN
      RAISE EXCEPTION 'phone_taken';
    END IF;

    -- 0060: the column defaults start the 30-day trial.
    INSERT INTO public.companies (name) VALUES (v_name) RETURNING id, companies.trial_ends_on INTO v_company, v_trial;
    PERFORM app.create_template_roles(v_company);
    SELECT r.id INTO v_owner_role FROM public.company_roles r WHERE r.company_id = v_company AND r.is_owner;
    IF v_owner_role IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;

    INSERT INTO public.users (display_name) VALUES (v_owner_name) RETURNING id INTO v_owner;
    INSERT INTO public.memberships (company_id, user_id, role_id) VALUES (v_company, v_owner, v_owner_role);
    BEGIN
      INSERT INTO auth.credentials (user_id, phone_e164) VALUES (v_owner, p_owner_phone);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'phone_taken';
    END;
    INSERT INTO auth.events (company_id, user_id, kind, by_user_id, role_id)
      VALUES (v_company, v_owner, 'member_created', NULL, v_owner_role);

    IF p_pw_hash IS NOT NULL THEN
      -- The owner's own access sheet at once: the 0193 core (event credentials_issued by NULL = Mosaid staff).
      SELECT x.phone_e164, x.expires_at INTO v_login, v_until
        FROM app._issue_credentials(v_company, v_owner, p_pw_hash, p_days, NULL) x;
    ELSE
      v_login := p_owner_phone;
      v_until := NULL;
    END IF;

    RETURN QUERY SELECT v_company, v_owner, v_owner, v_login, v_until, v_trial;
  END
  $$;

-- F1: app._issue_credentials (0625 body) + the seat's live activation link dies with the new sheet (one way in at a time):
-- the sheet of Paramètres (people.issue_credentials), the CLI and the staff sheet all go through here.
CREATE OR REPLACE FUNCTION app._issue_credentials(p_company uuid, p_user_id uuid, p_pw_hash text, p_days integer, p_by uuid)
  RETURNS TABLE (phone_e164 text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text;
    v_until timestamptz;
  BEGIN
    IF p_company IS NULL OR p_user_id IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 7 OR NOT auth._pw_hash_ok(p_pw_hash) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = p_company AND m.user_id = p_user_id AND m.active AND u.active) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user_id AND u.is_shop_account) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._refuse_other_company(p_company, p_user_id);
    SELECT c.phone_e164 INTO v_phone FROM auth.credentials c WHERE c.user_id = p_user_id FOR UPDATE;
    IF v_phone IS NULL THEN
      RAISE EXCEPTION 'phone_missing';
    END IF;
    v_until := now() + make_interval(days => p_days);
    UPDATE auth.credentials c
       SET pw_hash = p_pw_hash, pw_set_at = now(), pw_temporary = true, pw_expires_at = v_until,
           pw_failed_count = 0, pw_locked_until = NULL, pw_lock_count = 0,
           -- BUG-001 (retest 2026-11-26): the new holder chooses his own PIN at first sign-in. The PIN and its salt go
           -- together (CHECK (pin_hash IS NULL) = (pin_salt IS NULL)); its lock counters go with it.
           pin_hash = NULL, pin_salt = NULL, pin_set_at = NULL,
           failed_count = 0, locked_at = NULL, locked_until = NULL, lock_count = 0
     WHERE c.user_id = p_user_id;
    -- 1380 (Fable F1): the sheet replaces a live activation link of this seat, and the link's pending mail is closed
    UPDATE auth.activation_links l SET revoked_at = now(), revoked_reason = 'sheet'
     WHERE l.user_id = p_user_id AND l.used_at IS NULL AND l.revoked_at IS NULL;
    PERFORM auth._activation_close_outbox(p_user_id);
    -- A new sheet means a possible new holder (Ali 2026-11-26): every session of this person ends now, PIN-confirmed
    -- phones included (as _forget_pin does, 0041). Their enrolled devices stay and unlock again once the new PIN is chosen.
    UPDATE auth.sessions s SET revoked_at = now() WHERE s.user_id = p_user_id AND s.revoked_at IS NULL;
    -- Browsers of an earlier sheet or password, not confirmed by a PIN yet, are revoked too.
    UPDATE public.enrolled_devices d SET revoked_at = now()
      FROM auth.device_secrets ds
     WHERE ds.device_id = d.id AND d.user_id = p_user_id AND d.revoked_at IS NULL AND ds.confirm_until IS NOT NULL;
    PERFORM auth._event(p_company, p_user_id, NULL, 'credentials_issued', p_by);
    RETURN QUERY SELECT v_phone, v_until;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. staff.create_company_once v3: the link instead of the sheet
-- ---------------------------------------------------------------------------------------------

DROP FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean);

CREATE FUNCTION staff.create_company_once(p_token_hash text, p_event uuid, p_name text, p_owner jsonb, p_admin jsonb,
                                          p_pw_hash text, p_days integer, p_demo_request uuid, p_reason text,
                                          p_outside_vat boolean DEFAULT false,
                                          p_link_hash text DEFAULT NULL, p_link_to text DEFAULT NULL,
                                          p_link_sealed text DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    -- the content of the request WITHOUT the password / link hash (a retry makes a new one); the 9-argument call
    -- (outside VAT false, no link) hashes exactly as 0209 / 1360 did, so a replay across them stays a replay.
    h text := staff._sha256((jsonb_build_object('name', p_name, 'owner', p_owner, 'admin', p_admin, 'days', p_days,
                                                'demoRequest', p_demo_request, 'reason', p_reason)
                             || CASE WHEN coalesce(p_outside_vat, false) THEN jsonb_build_object('outsideVat', true)
                                     ELSE '{}'::jsonb END
                             || CASE WHEN p_link_hash IS NOT NULL THEN jsonb_build_object('linkTo', p_link_to)
                                     ELSE '{}'::jsonb END)::text);
    r jsonb;
    x record;
    d_status text;
    d_company uuid;
    d_trade text;
    d_lang text;
    d_is_owner boolean;
    d_ice text;
    d_email text;
    v_sector text;
    v_at timestamptz;
    v_outside boolean := coalesce(p_outside_vat, false);
    v_one boolean := p_admin IS NULL;
    v_link boolean := p_link_hash IS NOT NULL;
    v_link_user uuid;
    v_link_id uuid := gen_random_uuid();
    v_link_until timestamptz;
    v_owner_choice boolean;
    v_recorded boolean := false;
  BEGIN
    r := staff._event_begin(p_event, 'create_company', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF jsonb_typeof(p_owner) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_owner->'name') IS DISTINCT FROM 'string' OR jsonb_typeof(p_owner->'phone') IS DISTINCT FROM 'string'
       OR (NOT v_one AND (jsonb_typeof(p_admin) IS DISTINCT FROM 'object'
                          OR jsonb_typeof(p_admin->'name') IS DISTINCT FROM 'string'
                          OR jsonb_typeof(p_admin->'phone') IS DISTINCT FROM 'string')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- 1380: the link mode needs a demo request (its e-mail), a seat to give it to, a well-formed hash, and no sheet
    IF v_link AND (p_demo_request IS NULL OR p_pw_hash IS NOT NULL OR p_link_hash !~ '^[0-9a-f]{64}$'
                   OR p_link_to IS NULL OR p_link_to NOT IN ('owner', 'admin')
                   OR p_link_sealed IS NULL OR length(p_link_sealed) NOT BETWEEN 100 AND 1000
                   OR p_link_sealed !~ '^[A-Za-z0-9+/]+={0,2}$') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT v_link AND p_link_sealed IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- ... and without a link a sheet is mandatory (a NULL hash now means "no sheet" to the app functions)
    IF NOT v_link AND p_pw_hash IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT (staff._name_ok(p_name) AND staff._name_ok(p_owner->>'name') AND (v_one OR staff._name_ok(p_admin->>'name'))) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_demo_request IS NOT NULL THEN
      SELECT d.status, d.company_id, d.trade, d.lang, d.ice, d.email, d.requester_is_owner
        INTO d_status, d_company, d_trade, d_lang, d_ice, d_email, d_is_owner
        FROM public.demo_requests d WHERE d.id = p_demo_request FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      IF d_company IS NOT NULL THEN
        RAISE EXCEPTION 'already_converted';
      END IF;
      -- 1380 (lead decision on #382, Fable Q1): the link goes to the REQUEST'S mailbox, so the seat it opens must be the
      -- requester's own: an owner link only when the request says he is the owner (or never said: Ali's screen choice is
      -- recorded below), a set-up-person link only when it says he is not. Anything else: refused, nothing made.
      IF v_link THEN
        v_owner_choice := v_one OR p_link_to = 'owner';
        IF d_is_owner IS NOT NULL AND d_is_owner IS DISTINCT FROM v_owner_choice THEN
          RAISE EXCEPTION 'owner_link_refused';
        END IF;
        IF d_is_owner IS NULL THEN
          UPDATE public.demo_requests d SET requester_is_owner = v_owner_choice WHERE d.id = p_demo_request;
          d_is_owner := v_owner_choice;
          v_recorded := true;
        END IF;
      END IF;
      -- 1360: a known ICE or e-mail goes through only when the written reason says so, as a WHOLE word (Fable F1:
      -- the prefilled reason carries the company name, and "Services" / "Office" must not count as "ICE")
      IF EXISTS (SELECT 1 FROM public.demo_requests o WHERE o.ice = d_ice AND o.id <> p_demo_request AND o.company_id IS NOT NULL)
         AND coalesce(p_reason, '') !~* '\mICE\M' THEN
        RAISE EXCEPTION 'reason_must_mention';
      END IF;
      -- e-mails are stored lower-case on both sides (0156 / 0190 CHECKs): the plain comparison uses the index
      IF EXISTS (SELECT 1 FROM auth.credentials c WHERE c.email = d_email)
         AND coalesce(p_reason, '') !~* '\me-?mails?\M' THEN
        RAISE EXCEPTION 'reason_must_mention';
      END IF;
    END IF;
    BEGIN
      IF v_one THEN
        SELECT * INTO x FROM app.admin_create_company_one_seat(p_name, p_owner->>'name', p_owner->>'phone', p_pw_hash, p_days);
      ELSE
        SELECT * INTO x FROM app.admin_create_company_with_seats(p_name, p_owner->>'name', p_owner->>'phone',
                                                                 p_admin->>'name', p_admin->>'phone', p_pw_hash, p_days);
      END IF;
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
      -- 1360: the file's trade -> a sector of the company (0097) when one matches; its language -> the requester's
      v_sector := CASE d_trade WHEN 'btp' THEN 'btp' WHEN 'negoce' THEN 'negoce' WHEN 'atelier' THEN 'fabrication' END;
      IF v_sector IS NOT NULL THEN
        PERFORM app.admin_add_company_sector(x.company_id, v_sector);
      END IF;
      IF d_lang IS NOT NULL THEN
        -- the form's language is the requester's: the set-up person when the requester is not the owner (F3)
        UPDATE public.users u SET preferred_language = d_lang
         WHERE u.id = CASE WHEN d_is_owner IS FALSE THEN x.admin_user_id ELSE x.owner_user_id END;
      END IF;
      v_at := clock_timestamp();
      UPDATE public.demo_requests d
         SET status = 'converted', status_at = v_at, status_by = v, company_id = x.company_id,
             status_note = left(coalesce(staff._clean_reason(p_reason), ''), 300)
       WHERE d.id = p_demo_request;
    END IF;
    IF v_link THEN
      -- 1380: the link for the seat that sets Mosaid up (one person: the owner), to the REQUEST'S e-mail
      v_link_user := CASE WHEN v_one OR p_link_to = 'owner' THEN x.owner_user_id ELSE x.admin_user_id END;
      v_link_until := now() + make_interval(days => p_days);
      INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at, made_by)
        VALUES (v_link_id, v_link_id, 'first', p_link_hash, x.company_id, v_link_user, d_email, v_link_until, v);
      -- the mail is the sender's job (header, item 9): the sealed token waits in the outbox
      INSERT INTO auth.activation_outbox (kind, link_id, sealed_token) VALUES ('link', v_link_id, p_link_sealed);
    END IF;
    PERFORM staff._audit('staff', v, 'company.create', x.company_id, p_demo_request::text, p_reason,
                         CASE WHEN p_demo_request IS NOT NULL THEN jsonb_build_object('demoStatus', d_status) END,
                         jsonb_build_object('companyId', x.company_id, 'name', btrim(p_name), 'ownerUserId', x.owner_user_id,
                                            'adminUserId', x.admin_user_id, 'trialEndsOn', x.trial_ends_on,
                                            'sheetExpiresAt', x.expires_at, 'demoRequestId', p_demo_request,
                                            'costBasis', CASE WHEN v_outside THEN 'ttc' ELSE 'ht' END)
                         || CASE WHEN v_one THEN jsonb_build_object('onePerson', true) ELSE '{}'::jsonb END
                         || CASE WHEN v_sector IS NOT NULL THEN jsonb_build_object('sector', v_sector) ELSE '{}'::jsonb END
                         || CASE WHEN p_demo_request IS NOT NULL AND d_lang IS NOT NULL THEN jsonb_build_object('language', d_lang)
                                 ELSE '{}'::jsonb END
                         -- ids and a date only: never the address, the phone or the token
                         || CASE WHEN v_link THEN jsonb_build_object('activationLinkId', v_link_id, 'activationUserId', v_link_user,
                                                                      'activationExpiresAt', v_link_until)
                                 ELSE '{}'::jsonb END
                         || CASE WHEN v_recorded THEN jsonb_build_object('requesterIsOwnerRecorded', v_owner_choice) ELSE '{}'::jsonb END,
                         p_event);
    r := jsonb_build_object('companyId', x.company_id, 'ownerUserId', x.owner_user_id, 'adminUserId', x.admin_user_id,
                            'trialEndsOn', x.trial_ends_on, 'demoRequestId', p_demo_request);
    PERFORM staff._event_done(p_event, 'create_company', h, v, r);
    RETURN r || jsonb_build_object('login', x.admin_login, 'expiresAt', x.expires_at, 'replay', false)
             -- who the link is for (the address masked): this answer only (never stored in admin_events)
             || CASE WHEN v_link THEN jsonb_build_object('activation', jsonb_build_object(
                  'linkId', v_link_id, 'userId', v_link_user,
                  'emailMasked', left(split_part(d_email, '@', 1), 1) || '***@' || split_part(d_email, '@', 2),
                  'expiresAt', v_link_until))
                     ELSE '{}'::jsonb END;
  END
  $$;

ALTER FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean, text, text, text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION staff.create_company_once(text, uuid, text, jsonb, jsonb, text, integer, uuid, text, boolean, text, text, text) TO app_staff;

-- ---------------------------------------------------------------------------------------------
-- 6. "Renvoyer le lien", and the access sheet that gives way to the link
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.resend_activation_once(p_token_hash text, p_event uuid, p_company uuid, p_user uuid, p_link_hash text,
                                             p_link_sealed text, p_days integer, p_email text, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    -- never the new hash (a retry makes a new token); the corrected address only as part of this hash
    h text := staff._sha256(jsonb_build_object('company', p_company, 'user', p_user, 'days', p_days,
                                               'email', p_email, 'reason', p_reason)::text);
    r jsonb;
    prev auth.activation_links;
    v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
    v_id uuid := gen_random_uuid();
    v_until timestamptz;
    v_owner boolean;
  BEGIN
    r := staff._event_begin(p_event, 'resend_activation', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_company IS NULL OR p_user IS NULL OR p_days IS NULL OR p_days < 1 OR p_days > 7
       OR p_link_hash IS NULL OR p_link_hash !~ '^[0-9a-f]{64}$'
       OR p_link_sealed IS NULL OR length(p_link_sealed) NOT BETWEEN 100 AND 1000 OR p_link_sealed !~ '^[A-Za-z0-9+/]+={0,2}$'
       OR (v_email IS NOT NULL AND (length(v_email) > 254 OR v_email !~ '^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                    WHERE m.company_id = p_company AND m.user_id = p_user AND m.active AND u.active AND NOT u.is_shop_account) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- F2: the reminder job's lock first (a reminder made meanwhile is seen by the revoke below, no unique_violation), then two
    -- clicks on the same seat one after the other
    PERFORM pg_advisory_xact_lock(hashtextextended('activation_job', 1380));
    PERFORM 1 FROM public.memberships m WHERE m.company_id = p_company AND m.user_id = p_user FOR UPDATE;
    SELECT ro.is_owner INTO v_owner FROM public.memberships m JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
     WHERE m.company_id = p_company AND m.user_id = p_user;
    IF NOT auth._activation_seat_open(p_user)
       OR EXISTS (SELECT 1 FROM public.memberships o WHERE o.user_id = p_user AND o.company_id <> p_company) THEN
      RAISE EXCEPTION 'already_activated';
    END IF;
    SELECT * INTO prev FROM auth.activation_links x WHERE x.user_id = p_user AND x.company_id = p_company
     ORDER BY x.created_at DESC, x.id LIMIT 1;
    -- lead decision (Fable's question on #382): a re-send is for a seat that HAD a link; a first link comes only from
    -- create_company_once, with its owner rule. A seat that never had one (made with a sheet, or by hand): refused.
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (SELECT count(*) FROM auth.activation_links x WHERE x.user_id = p_user AND x.kind = 'resend'
                                                       AND x.created_at > now() - interval '24 hours') >= 5 THEN
      RAISE EXCEPTION 'resend_limit';
    END IF;
    UPDATE auth.activation_links x SET revoked_at = now(), revoked_reason = 'replaced'
     WHERE x.user_id = p_user AND x.used_at IS NULL AND x.revoked_at IS NULL;
    PERFORM auth._activation_close_outbox(p_user);
    v_until := now() + make_interval(days => p_days);
    INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at, made_by)
      VALUES (v_id, v_id, 'resend', p_link_hash, p_company, p_user, coalesce(v_email, prev.email), v_until, v);
    INSERT INTO auth.activation_outbox (kind, link_id, sealed_token) VALUES ('link', v_id, p_link_sealed);
    PERFORM staff._audit('staff', v, 'company.activation_resend', p_company, p_user::text, p_reason, NULL,
                         jsonb_build_object('userId', p_user, 'seat', CASE WHEN v_owner THEN 'owner' ELSE 'member' END,
                                            'activationLinkId', v_id, 'activationExpiresAt', v_until,
                                            'addressChanged', v_email IS NOT NULL AND v_email IS DISTINCT FROM prev.email),
                         p_event);
    r := jsonb_build_object('companyId', p_company, 'userId', p_user, 'expiresAt', v_until);
    PERFORM staff._event_done(p_event, 'resend_activation', h, v, r);
    RETURN r || jsonb_build_object('replay', false, 'activation', jsonb_build_object(
             'linkId', v_id, 'userId', p_user,
             'emailMasked', left(split_part(coalesce(v_email, prev.email), '@', 1), 1) || '***@' || split_part(coalesce(v_email, prev.email), '@', 2),
             'expiresAt', v_until));
  END
  $$;

-- 0209 restated (the sheet itself now revokes the seat's live link, in app._issue_credentials).
CREATE OR REPLACE FUNCTION staff.issue_sheet_once(p_token_hash text, p_event uuid, p_company uuid, p_user uuid, p_pw_hash text,
                                                  p_days integer, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('company', p_company, 'user', p_user, 'days', p_days, 'reason', p_reason)::text);
    r jsonb;
    x record;
    v_owner boolean;
  BEGIN
    r := staff._event_begin(p_event, 'issue_sheet', h, v);
    IF r IS NOT NULL THEN
      RETURN r || jsonb_build_object('replay', true);
    END IF;
    IF p_company IS NULL OR p_user IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- for the journal only (owner seat or not); the rules are app.admin_issue_credentials'
    SELECT ro.is_owner INTO v_owner
      FROM public.memberships m JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
     WHERE m.company_id = p_company AND m.user_id = p_user;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    BEGIN
      SELECT * INTO x FROM app.admin_issue_credentials(p_company, p_user, p_pw_hash, p_days);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM = 'invalid_event' THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      RAISE;
    END;
    IF x.phone_e164 IS NULL THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- 1380: one way in at a time: app._issue_credentials (restated above, F1) already ended the seat's live activation link
    PERFORM staff._audit('staff', v, 'company.issue_sheet', p_company, p_user::text, p_reason, NULL,
                         jsonb_build_object('userId', p_user, 'seat', CASE WHEN v_owner THEN 'owner' ELSE 'member' END,
                                            'sheetExpiresAt', x.expires_at),
                         p_event);
    r := jsonb_build_object('companyId', p_company, 'userId', p_user, 'expiresAt', x.expires_at);
    PERFORM staff._event_done(p_event, 'issue_sheet', h, v, r);
    RETURN r || jsonb_build_object('login', x.phone_e164, 'replay', false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. The admin screens' read (lecture): the status of each seat's latest link
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION staff.activation_statuses(p_token_hash text, p_companies uuid[])
  RETURNS TABLE (company_id uuid, user_id uuid, person_name text, is_owner boolean, link_id uuid, kind text, status text,
                 created_at timestamptz, sent_at timestamptz, opened_at timestamptz, used_at timestamptz,
                 expires_at timestamptz, send_failed boolean, email_masked text, setup_done boolean, resends_today integer,
                 seat_open boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'lecture');
  BEGIN
    IF p_companies IS NULL OR cardinality(p_companies) > 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN QUERY
      SELECT l.company_id, l.user_id, u.display_name,
             coalesce((SELECT ro.is_owner FROM public.memberships m JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
                        WHERE m.company_id = l.company_id AND m.user_id = l.user_id), false),
             l.id, l.kind,
             CASE WHEN l.used_at IS NOT NULL THEN 'activated'
                  WHEN l.revoked_reason = 'sheet' THEN 'sheet'
                  WHEN l.revoked_at IS NOT NULL OR l.expires_at <= now() THEN 'expired'
                  -- written to the outbox, the sender has not answered yet (a row older than 30 minutes counts as not sent)
                  WHEN l.sent_at IS NULL AND l.send_error IS NULL
                       AND EXISTS (SELECT 1 FROM auth.activation_outbox o WHERE o.link_id = l.id AND o.done_at IS NULL
                                    AND o.created_at > now() - interval '30 minutes') THEN 'queued'
                  WHEN l.sent_at IS NULL THEN 'not_sent'
                  WHEN l.opened_at IS NOT NULL THEN 'opened'
                  ELSE 'sent' END,
             l.created_at, l.sent_at, l.opened_at, l.used_at, l.expires_at, l.send_error IS NOT NULL,
             left(split_part(l.email, '@', 1), 1) || '***@' || split_part(l.email, '@', 2),
             NOT auth._activation_seat_open(l.user_id),
             (SELECT count(*)::integer FROM auth.activation_links r WHERE r.user_id = l.user_id AND r.kind = 'resend'
                                                                    AND r.created_at > now() - interval '24 hours'),
             auth._activation_seat_open(l.user_id)
        FROM auth.activation_links l
        JOIN public.users u ON u.id = l.user_id
       WHERE l.company_id = ANY (p_companies)
         AND l.id = (SELECT x.id FROM auth.activation_links x WHERE x.user_id = l.user_id AND x.company_id = l.company_id
                      ORDER BY x.created_at DESC, x.id LIMIT 1)
       ORDER BY l.company_id, l.created_at;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. The reminder job (no staff session, as staff.begin_login)
-- ---------------------------------------------------------------------------------------------

-- Links due for a reminder (kind 'r1' = 48 h before expiry, 'r2' = 24 h before) or for the "expired" mail ('expired').
-- The latest link of a seat only, a seat still open, a chain that went out at least once, a link of the last 10 days.
-- r1 is due from expires - 48 h until expires - 24 h, r2 from expires - 24 h until 2 h before the end (a job that was
-- down sends only the later one). 'expired': once, from the expiry to 3 days after.
CREATE FUNCTION staff._activation_due() RETURNS TABLE (link_id uuid, kind text, company_id uuid, user_id uuid, company_name text,
                                                       person_name text, email text, lang text, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT l.id, d.kind, l.company_id, l.user_id, co.name, u.display_name, l.email, coalesce(u.preferred_language, 'fr'), l.expires_at
      FROM auth.activation_links l
      JOIN public.users u ON u.id = l.user_id
      JOIN public.companies co ON co.id = l.company_id
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at > now() + interval '2 hours'
                      AND l.expires_at - interval '24 hours' <= now()
                      AND NOT EXISTS (SELECT 1 FROM auth.activation_links c WHERE c.chain_id = l.chain_id AND c.kind = 'r2') THEN 'r2'
                 WHEN l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at - interval '24 hours' > now()
                      AND l.expires_at - interval '48 hours' <= now()
                      AND NOT EXISTS (SELECT 1 FROM auth.activation_links c WHERE c.chain_id = l.chain_id AND c.kind = 'r1') THEN 'r1'
                 WHEN l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at <= now() AND l.expires_at > now() - interval '3 days'
                      AND l.expired_notified_at IS NULL THEN 'expired'
               END AS kind
      ) d
     WHERE d.kind IS NOT NULL
       AND l.created_at > now() - interval '10 days'
       AND l.id = (SELECT x.id FROM auth.activation_links x WHERE x.user_id = l.user_id ORDER BY x.created_at DESC, x.id LIMIT 1)
       AND EXISTS (SELECT 1 FROM auth.activation_links c WHERE c.chain_id = l.chain_id AND c.sent_at IS NOT NULL)
       AND auth._activation_seat_open(l.user_id)
       AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = l.company_id AND m.user_id = l.user_id AND m.active AND u.active)
  $$;

CREATE FUNCTION staff.activation_job_due() RETURNS TABLE (link_id uuid, kind text, company_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    -- F3: a link that ran out has nothing left for its pending mail to open: close the row, erase the sealed token
    PERFORM auth._activation_sweep_expired();
    RETURN QUERY SELECT d.link_id, d.kind, d.company_name FROM staff._activation_due() d ORDER BY d.expires_at, d.link_id LIMIT 50;
  END
  $$;

-- A reminder: still due (re-checked under the lock) -> the old link ends, a NEW link of the same chain (same expiry)
-- takes its place and its sealed token goes to the outbox. Nothing returned when it is no longer due (another run, an
-- activation, a re-send).
CREATE FUNCTION staff.activation_job_remind(p_link uuid, p_kind text, p_hash text, p_sealed text)
  RETURNS TABLE (link_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    old auth.activation_links;
    d record;
    v_id uuid := gen_random_uuid();
  BEGIN
    IF p_kind IS NULL OR p_kind NOT IN ('r1', 'r2') OR p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
       OR p_sealed IS NULL OR length(p_sealed) NOT BETWEEN 100 AND 1000 OR p_sealed !~ '^[A-Za-z0-9+/]+={0,2}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('activation_job', 1380));
    SELECT * INTO old FROM auth.activation_links x WHERE x.id = p_link FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO d FROM staff._activation_due() x WHERE x.link_id = p_link AND x.kind = p_kind;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    UPDATE auth.activation_links x SET revoked_at = now(), revoked_reason = 'replaced' WHERE x.id = old.id;
    PERFORM auth._activation_close_outbox(old.user_id);
    INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at, made_by)
      VALUES (v_id, old.chain_id, p_kind, p_hash, old.company_id, old.user_id, old.email, old.expires_at, NULL);
    INSERT INTO auth.activation_outbox (kind, link_id, sealed_token) VALUES ('reminder', v_id, p_sealed);
    RETURN QUERY SELECT v_id;
  END
  $$;

-- The "expired" mail: claimed here (expired_notified_at) and written to the outbox in the same transaction, so it is
-- made once (a mail that fails is not retried).
CREATE FUNCTION staff.activation_job_expired(p_link uuid)
  RETURNS TABLE (link_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    d record;
  BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('activation_job', 1380));
    PERFORM 1 FROM auth.activation_links x WHERE x.id = p_link FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO d FROM staff._activation_due() x WHERE x.link_id = p_link AND x.kind = 'expired';
    IF NOT FOUND THEN
      RETURN;
    END IF;
    UPDATE auth.activation_links x SET expired_notified_at = now() WHERE x.id = p_link;
    INSERT INTO auth.activation_outbox (kind, link_id) VALUES ('expired', p_link);
    RETURN QUERY SELECT p_link;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. The sender's side of the outbox (EXECUTE: app_auth, the customer API)
-- ---------------------------------------------------------------------------------------------

-- Hands the sender what to send, at most p_limit mails. Closes first what must not be sent: a claim older than 10 minutes
-- (the sender died or timed out: the mail may have left, it is NEVER sent twice: "unknown"), a row older than a day, and
-- a row whose link is no longer live (replaced, used, revoked, expired; for the "expired" mail: used, revoked or the seat
-- is set up): "skipped". Then claims the due rows (SKIP LOCKED) and returns the recipient joined from the link.
CREATE FUNCTION auth.activation_outbox_claim(p_limit integer)
  RETURNS TABLE (outbox_id uuid, kind text, link_id uuid, token_hash text, sealed_token text, email text, person_name text,
                 company_name text, lang text, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    o auth.activation_outbox;
    l auth.activation_links;
    v_live boolean;
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('activation_outbox', 1380));
    PERFORM auth._activation_sweep_expired();
    FOR o IN SELECT * FROM auth.activation_outbox x
              WHERE x.done_at IS NULL AND ((x.claimed_at IS NOT NULL AND x.claimed_at < now() - interval '10 minutes')
                                           OR x.created_at < now() - interval '1 day') FOR UPDATE LOOP
      UPDATE auth.activation_outbox x SET done_at = now(), sealed_token = NULL,
             outcome = CASE WHEN o.claimed_at IS NOT NULL THEN 'mail_send_unknown' ELSE 'stale_queue' END WHERE x.id = o.id;
      IF o.kind <> 'expired' THEN
        UPDATE auth.activation_links x SET send_error = CASE WHEN o.claimed_at IS NOT NULL THEN 'mail_send_unknown' ELSE 'stale_queue' END
         WHERE x.id = o.link_id AND x.sent_at IS NULL AND x.send_error IS NULL;
      END IF;
    END LOOP;
    FOR o IN SELECT * FROM auth.activation_outbox x
              WHERE x.done_at IS NULL AND x.claimed_at IS NULL AND x.next_try_at <= now()
              ORDER BY x.created_at, x.id LIMIT p_limit FOR UPDATE SKIP LOCKED LOOP
      SELECT * INTO l FROM auth.activation_links x WHERE x.id = o.link_id;
      IF o.kind = 'expired' THEN
        v_live := l.used_at IS NULL AND l.revoked_at IS NULL AND auth._activation_seat_open(l.user_id);
      ELSE
        v_live := auth._activation_live(l);
      END IF;
      IF NOT v_live THEN
        UPDATE auth.activation_outbox x SET done_at = now(), sealed_token = NULL, outcome = 'skipped' WHERE x.id = o.id;
        CONTINUE;
      END IF;
      UPDATE auth.activation_outbox x SET claimed_at = now(), attempts = x.attempts + 1 WHERE x.id = o.id;
      RETURN QUERY
        SELECT o.id, o.kind, o.link_id, l.token_hash, o.sealed_token, l.email, u.display_name, co.name,
               coalesce(u.preferred_language, 'fr'), l.expires_at
          FROM public.users u, public.companies co WHERE u.id = l.user_id AND co.id = l.company_id;
    END LOOP;
  END
  $$;

-- The sender's answer for one claimed row. p_error NULL = the provider took it: the row is done, its sealed token
-- erased, the link says sent_at. A provider refusal (mail_send_status:NNN) is retried up to 3 times (5, 10 minutes);
-- anything else, or the third refusal, closes the row with a short code (never an address or a text) and the link says
-- send_error ("non envoyé"; "Renvoyer le lien" is the way on).
CREATE FUNCTION auth.activation_outbox_done(p_id uuid, p_error text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    o auth.activation_outbox;
    v_error text := nullif(btrim(coalesce(p_error, '')), '');
  BEGIN
    IF v_error IS NOT NULL AND v_error !~ '^[a-z0-9_:]{1,40}$' THEN
      v_error := 'send_failed';
    END IF;
    SELECT * INTO o FROM auth.activation_outbox x WHERE x.id = p_id AND x.done_at IS NULL AND x.claimed_at IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'none';
    END IF;
    IF v_error IS NOT NULL AND v_error ~ '^mail_send_status:[0-9]{3}$' AND o.attempts < 3 THEN
      UPDATE auth.activation_outbox x SET claimed_at = NULL, next_try_at = now() + make_interval(mins => 5 * o.attempts), outcome = v_error
       WHERE x.id = p_id;
      RETURN 'retry';
    END IF;
    UPDATE auth.activation_outbox x SET done_at = now(), sealed_token = NULL, outcome = coalesce(v_error, 'sent') WHERE x.id = p_id;
    IF o.kind <> 'expired' THEN
      UPDATE auth.activation_links x SET sent_at = CASE WHEN v_error IS NULL THEN now() ELSE x.sent_at END,
                                         send_error = CASE WHEN v_error IS NULL THEN x.send_error ELSE v_error END
       WHERE x.id = o.link_id AND x.sent_at IS NULL AND x.send_error IS NULL;
    END IF;
    RETURN CASE WHEN v_error IS NULL THEN 'sent' ELSE 'failed' END;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth._activation_seat_open(uuid) OWNER TO app_owner;
ALTER FUNCTION auth._activation_live(auth.activation_links) OWNER TO app_owner;
ALTER FUNCTION auth._activation_close_outbox(uuid) OWNER TO app_owner;
ALTER FUNCTION auth._activation_sweep_expired() OWNER TO app_owner;
ALTER FUNCTION auth.activation_peek(text) OWNER TO app_owner;
ALTER FUNCTION auth.redeem_activation(text, text, text, text) OWNER TO app_owner;
ALTER FUNCTION staff.resend_activation_once(text, uuid, uuid, uuid, text, text, integer, text, text) OWNER TO app_owner;
ALTER FUNCTION staff.activation_statuses(text, uuid[]) OWNER TO app_owner;
ALTER FUNCTION staff._activation_due() OWNER TO app_owner;
ALTER FUNCTION staff.activation_job_due() OWNER TO app_owner;
ALTER FUNCTION staff.activation_job_remind(uuid, text, text, text) OWNER TO app_owner;
ALTER FUNCTION staff.activation_job_expired(uuid) OWNER TO app_owner;
ALTER FUNCTION auth.activation_outbox_claim(integer) OWNER TO app_owner;
ALTER FUNCTION auth.activation_outbox_done(uuid, text) OWNER TO app_owner;

REVOKE ALL ON FUNCTION auth._activation_seat_open(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth._activation_live(auth.activation_links) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth._activation_close_outbox(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth._activation_sweep_expired() FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.activation_peek(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.redeem_activation(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff.resend_activation_once(text, uuid, uuid, uuid, text, text, integer, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff.activation_statuses(text, uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff._activation_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION staff.activation_job_due() FROM PUBLIC;
REVOKE ALL ON FUNCTION staff.activation_job_remind(uuid, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION staff.activation_job_expired(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.activation_outbox_claim(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth.activation_outbox_done(uuid, text) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.activation_peek(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.redeem_activation(text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION staff.resend_activation_once(text, uuid, uuid, uuid, text, text, integer, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.activation_statuses(text, uuid[]) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.activation_job_due() TO app_staff;
GRANT EXECUTE ON FUNCTION staff.activation_job_remind(uuid, text, text, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.activation_job_expired(uuid) TO app_staff;
GRANT EXECUTE ON FUNCTION auth.activation_outbox_claim(integer) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.activation_outbox_done(uuid, text) TO app_auth;
