-- 1457: lifecycle e-mail events for the n8n workflow « Mosaid 10 - Lifecycle e-mails » (welcome, trial tips, team invite, payment,
-- plan change, plan chosen by transfer, new device, PIN locked, trial lock in 7 days).
--
-- The app never sends these e-mails itself: it writes ONE row per event into an outbox (app.lifecycle_event_outbox) in the
-- SAME transaction as the business action, and a small job (api/src/cli/send-lifecycle-events.ts, a systemd timer every 5
-- minutes) posts the rows to n8n, which picks the Brevo template. Nothing is posted while N8N_LIFECYCLE_URL is empty.
--
-- 1. The outbox: one row per (company, event, recipient) with a UNIQUE dedupe key = at most one event per real occurrence.
--    status: pending -> sending -> done | pending again (retry with backoff, 6 attempts in all) -> failed. A row older than
--    3 days is 'expired' and never sent (a welcome or a "new device" e-mail that late would only confuse). Done / failed /
--    expired rows are deleted after 90 days. Row security forced; only the definer functions (app_owner) see it.
-- 2. app._lifecycle_enqueue: THE gate of every event. Left out THERE: test companies (app.test_companies), shop accounts,
--    inactive people, people without a VERIFIED e-mail. The language is the person's own (users.preferred_language, else fr).
--    The params are cut to the allowlist of the event (app._lifecycle_params_allowed): nothing else can enter the row,
--    whatever a caller passes (never a password, PIN, code, token, phone, ICE or customer bank data).
-- 3. The hooks are TRIGGERS on the tables where the events already happen (no function of an older migration is restated; the
--    login-path hooks (session, auth.events) only note a candidate row and read nothing, so a login never waits: see app.lifecycle_promote;
--    each trigger body catches every error, so an e-mail problem can NEVER fail a login, a payment or a plan change):
--      welcome_first_login   auth.sessions insert: the person's first session ever (not shop accounts)
--      trial_started         auth.sessions insert: the company's OWNER signs in while the company is on trial (< 14 days old), once
--      team_invite           auth.events 'credentials_issued' by a member (an access sheet): to the member, when he has a verified e-mail
--      payment_received      app.subscription_payments insert (a RISMA payment recorded), to the owner
--      plan_changed          public.company_plan_tier_events insert with another tier (deferred; not the one a recorded payment makes)
--      plan_chosen_transfer  app.company_subscriptions insert / new choice (chosen_at changed), to the owner
--      new_device_login      auth.events 'device_enrolled' / 'web_device_by_password': a device that is NOT the person's first one
--      pin_locked            auth.events 'locked' (the PIN lock), at most one per person and hour
--      demo_lead             public.demo_requests insert (a NEW stored request), to the demo-lead webhook; no company, no person
--    Amounts are TTC first (HT and VAT next to it), dates dd/mm/yyyy, digits Western, whatever the language.
-- 4. trial_lock_7d: a new kind of the billing e-mails job (app.billing_mail_log): 7 days before the lock date (trial end + 30),
--    read-only days 23 and 24 of the trial's read-only window (one catch-up day). The due list is restated from 1455; the job
--    claims the log row (idempotent), then queues the event with app.lifecycle_enqueue_billing.

-- 5. The sender's functions (app_mailer, like the billing job; delivery is AT-LEAST-ONCE: if the POST succeeded but the 'finish' call failed, the row is sent again after 15 minutes): app.lifecycle_claim / lifecycle_finish / lifecycle_counts.

-- ---------------------------------------------------------------------------------------------
-- 1. The outbox
-- ---------------------------------------------------------------------------------------------

CREATE TABLE app.lifecycle_event_outbox (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL company and person only for 'demo_lead' (a prospect has neither yet)
  company_id      uuid REFERENCES public.companies (id),
  user_id         uuid,
  event           text NOT NULL CHECK (event IN ('welcome_first_login', 'trial_started', 'team_invite', 'payment_received', 'plan_changed',
                                                 'plan_chosen_transfer', 'new_device_login',  'pin_locked', 'trial_lock_7d', 'demo_lead')),
  recipient       text NOT NULL CHECK (length(recipient) BETWEEN 3 AND 254),
  recipient_name  text NOT NULL DEFAULT '' CHECK (length(recipient_name) <= 200),
  lang            text NOT NULL CHECK (lang IN ('fr', 'ar')),
  params          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(params) = 'object'),
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'done', 'failed', 'expired')),
  attempts        integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 6),
  next_attempt_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_error      text CHECK (last_error IS NULL OR last_error ~ '^[a-z0-9_:]{1,40}$'),
  dedupe_key      text NOT NULL UNIQUE CHECK (length(dedupe_key) BETWEEN 3 AND 200),
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  sent_at         timestamptz,
  CHECK (event = 'demo_lead' OR (company_id IS NOT NULL AND user_id IS NOT NULL))
);
CREATE INDEX lifecycle_event_outbox_due_idx ON app.lifecycle_event_outbox (next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX lifecycle_event_outbox_user_idx ON app.lifecycle_event_outbox (user_id, event, created_at DESC);
ALTER TABLE app.lifecycle_event_outbox OWNER TO app_owner;
REVOKE ALL ON TABLE app.lifecycle_event_outbox FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE app.lifecycle_event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lifecycle_event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY lifecycle_event_outbox_owner ON app.lifecycle_event_outbox FOR ALL TO app_owner USING (true) WITH CHECK (true);

-- ---------------------------------------------------------------------------------------------
-- 2. The gate
-- ---------------------------------------------------------------------------------------------

-- The only params each event may carry (the UPPERCASE names of the Brevo templates).
CREATE FUNCTION app._lifecycle_params_allowed(p_event text) RETURNS text[]
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE p_event
      WHEN 'welcome_first_login' THEN ARRAY['ENTREPRISE', 'NOM']
      WHEN 'trial_started' THEN ARRAY['ENTREPRISE', 'NOM', 'GUIDE_URL', 'TIP1_TITLE', 'TIP1_TEXT', 'TIP2_TITLE', 'TIP2_TEXT', 'TIP3_TITLE', 'TIP3_TEXT']
      WHEN 'team_invite' THEN ARRAY['COMPANY_NAME', 'INVITER_NAME', 'MEMBER_NAME', 'ROLE_NAME']
      WHEN 'payment_received' THEN ARRAY['ENTREPRISE', 'NOM', 'PLAN', 'PAID_UNTIL', 'MONTANT_TTC', 'MONTANT_HT', 'MONTANT_TVA', 'PAYMENT_REF']
      WHEN 'plan_changed' THEN ARRAY['ENTREPRISE', 'NOM', 'OLD_PLAN', 'NEW_PLAN', 'NEW_PRICE_MONTH_TTC', 'NEW_PRICE_MONTH_HT', 'NEW_PRICE_MONTH_TVA',
                                     'NEW_MAX_LOGINS', 'NEW_AI_DOCS', 'EFFECTIVE_DATE', 'IS_DOWNGRADE']
      WHEN 'plan_chosen_transfer' THEN ARRAY['ENTREPRISE', 'NOM', 'PLAN', 'PERIODE', 'MONTANT_TTC', 'MONTANT_HT', 'MONTANT_TVA', 'PAYMENT_REF',
                                             'BENEFICIAIRE', 'BANQUE', 'RIB']
      WHEN 'new_device_login' THEN ARRAY['ENTREPRISE', 'NOM', 'QUAND', 'APPAREIL']
      WHEN 'pin_locked' THEN ARRAY['NOM', 'LOCK_MINUTES']
      WHEN 'trial_lock_7d' THEN ARRAY['ENTREPRISE', 'NOM', 'LOCK_DATE', 'READONLY_LAST_DAY']
      -- the prospect's own file, as the lead asked (phone included): posted to the demo-lead webhook as the body itself
      WHEN 'demo_lead' THEN ARRAY['request_id', 'created_at', 'company', 'name', 'phone', 'email', 'city', 'trade']
      ELSE ARRAY[]::text[]
    END
  $$;
ALTER FUNCTION app._lifecycle_params_allowed(text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_params_allowed(text) FROM PUBLIC;

-- The person's language for these e-mails: 'ar' or 'fr'.
CREATE FUNCTION app._lifecycle_lang(p_user uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT CASE WHEN u.preferred_language = 'ar' THEN 'ar' ELSE 'fr' END FROM public.users u WHERE u.id = p_user), 'fr')
  $$;
ALTER FUNCTION app._lifecycle_lang(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_lang(uuid) FROM PUBLIC;

-- 176400 -> '1 764,00 MAD' (non-breaking spaces, Western digits): the same text as api/src/mail/billing-mails.ts madText.
CREATE FUNCTION app._lifecycle_mad(p_centimes bigint) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT CASE WHEN p_centimes < 0 THEN '-' ELSE '' END
           || regexp_replace((abs(p_centimes) / 100)::text, '(\d)(?=(\d{3})+$)', '\1' || chr(160), 'g')
           || ',' || lpad((abs(p_centimes) % 100)::text, 2, '0') || ' MAD'
  $$;
ALTER FUNCTION app._lifecycle_mad(bigint) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_mad(bigint) FROM PUBLIC;

-- A calendar day as dd/mm/yyyy (Western digits).
CREATE FUNCTION app._lifecycle_day(p_day date) RETURNS text
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
    SELECT to_char(p_day, 'DD/MM/YYYY')
  $$;
ALTER FUNCTION app._lifecycle_day(date) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_day(date) FROM PUBLIC;

-- The company's owner who can be written to (active, verified e-mail); NULL when none.
CREATE FUNCTION app._lifecycle_owner(p_company uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
      JOIN public.users u ON u.id = m.user_id
      JOIN auth.credentials cr ON cr.user_id = m.user_id
     WHERE m.company_id = p_company AND m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
       AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
     ORDER BY m.user_id
     LIMIT 1
  $$;
ALTER FUNCTION app._lifecycle_owner(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_owner(uuid) FROM PUBLIC;

-- Queues ONE event. True = a row was written; false = left out (test company, no verified e-mail, shop account, already queued).
CREATE FUNCTION app._lifecycle_enqueue(p_company uuid, p_user uuid, p_event text, p_dedupe text, p_params jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_email text;
    v_name text;
    v_clean jsonb;
  BEGIN
    IF p_company IS NULL OR p_user IS NULL OR p_event IS NULL OR p_dedupe IS NULL THEN
      RETURN false;
    END IF;
    IF EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = p_company) THEN
      RETURN false;
    END IF;
    SELECT cr.email, u.display_name INTO v_email, v_name
      FROM public.users u
      JOIN auth.credentials cr ON cr.user_id = u.id
     WHERE u.id = p_user AND u.active AND NOT u.is_shop_account
       AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    SELECT coalesce(jsonb_object_agg(x.k, x.v), '{}'::jsonb) INTO v_clean
      FROM jsonb_each(coalesce(p_params, '{}'::jsonb)) AS x (k, v)
     WHERE x.k = ANY (app._lifecycle_params_allowed(p_event)) AND jsonb_typeof(x.v) IN ('string', 'number');
    INSERT INTO app.lifecycle_event_outbox (company_id, user_id, event, recipient, recipient_name, lang, params, dedupe_key)
    VALUES (p_company, p_user, p_event, v_email, left(v_name, 200), app._lifecycle_lang(p_user), v_clean, p_dedupe)
    ON CONFLICT (dedupe_key) DO NOTHING;
    RETURN FOUND;
  END
  $$;
ALTER FUNCTION app._lifecycle_enqueue(uuid, uuid, text, text, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_enqueue(uuid, uuid, text, text, jsonb) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 3. The hooks (triggers; every body catches every error)
-- ---------------------------------------------------------------------------------------------

-- LOGIN-SAFE HOOKS (session, auth events). A login or a PIN attempt must NEVER wait for e-mail work, and PostgreSQL (not PGlite)
-- makes a trigger wait for any lock another transaction holds on a table it reads (users, companies, company_roles,
-- auth.credentials, auth.welcome_reservations, ...; the onboarding tests lock exactly those). So these two triggers read NOTHING:
-- they only write one row from NEW into app.lifecycle_candidates (no foreign key, no unique key to wait on, a 50 ms lock timeout,
-- every error swallowed). The checks (first session ever, verified e-mail, test company, trial window, language, device, lock
-- minutes) run later in app.lifecycle_promote, called by the sender (app_mailer, its own transaction, nobody waits for it).
-- Lost when the candidate row cannot be written (a lock on that table for 50 ms: nobody holds one): that one e-mail only.

CREATE TABLE app.lifecycle_candidates (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('session', 'locked', 'device_enrolled', 'web_device_by_password', 'credentials_issued')),
  company_id uuid NOT NULL,
  user_id    uuid NOT NULL,
  device_id  uuid,
  by_user_id uuid,
  source_id  text NOT NULL,
  at         timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE app.lifecycle_candidates OWNER TO app_owner;
REVOKE ALL ON TABLE app.lifecycle_candidates FROM PUBLIC, app_user, app_auth, app_staff, app_mailer;
ALTER TABLE app.lifecycle_candidates ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.lifecycle_candidates FORCE ROW LEVEL SECURITY;
CREATE POLICY lifecycle_candidates_owner ON app.lifecycle_candidates FOR ALL TO app_owner USING (true) WITH CHECK (true);

CREATE FUNCTION app._lifecycle_note_session() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, pg_temp
  SET lock_timeout = '50ms'
  AS $$
  BEGIN
    BEGIN
      INSERT INTO app.lifecycle_candidates (kind, company_id, user_id, device_id, source_id, at)
      VALUES ('session', NEW.company_id, NEW.user_id, NEW.device_id, NEW.id::text, NEW.created_at);
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_note_session() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_note_session() FROM PUBLIC;
CREATE TRIGGER lifecycle_note_session AFTER INSERT ON auth.sessions FOR EACH ROW EXECUTE FUNCTION app._lifecycle_note_session();

CREATE FUNCTION app._lifecycle_note_event() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, pg_temp
  SET lock_timeout = '50ms'
  AS $$
  BEGIN
    BEGIN
      IF NEW.user_id IS NOT NULL AND NEW.company_id IS NOT NULL THEN
        INSERT INTO app.lifecycle_candidates (kind, company_id, user_id, device_id, by_user_id, source_id, at)
        VALUES (NEW.kind, NEW.company_id, NEW.user_id, NEW.device_id, NEW.by_user_id, NEW.id::text, NEW.at);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_note_event() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_note_event() FROM PUBLIC;
CREATE TRIGGER lifecycle_note_event AFTER INSERT ON auth.events FOR EACH ROW
  WHEN (NEW.kind IN ('locked', 'device_enrolled', 'web_device_by_password', 'credentials_issued'))
  EXECUTE FUNCTION app._lifecycle_note_event();

-- One candidate -> its event(s), with every check. Runs in the sender's transaction.
--   welcome_first_login   the candidate session is the person's EARLIEST session (none before it, none before 1457)
--   trial_started         the person is the company's owner, the company is on trial and was made less than 14 days before that session
--   team_invite / new_device_login / pin_locked   as described in the header
CREATE FUNCTION app._lifecycle_promote_one(c app.lifecycle_candidates) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_name text;
    v_company text;
    v_lang text;
    v_by text;
    v_role text;
    v_until timestamptz;
    v_minutes integer;
    v_session uuid;
    v_session_at timestamptz;
    co public.companies;
  BEGIN
    SELECT u.display_name INTO v_name FROM public.users u WHERE u.id = c.user_id AND NOT u.is_shop_account AND u.active;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    SELECT * INTO co FROM public.companies x WHERE x.id = c.company_id;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    v_company := co.name;
    v_lang := app._lifecycle_lang(c.user_id);

    IF c.kind = 'session' THEN
      v_session := c.source_id::uuid;
      IF NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.user_id = c.user_id AND s.id <> v_session AND (s.created_at, s.id) < (c.at, v_session))
         AND NOT EXISTS (SELECT 1 FROM auth.welcome_reservations r WHERE r.user_id = c.user_id AND r.first_session_id IS NULL) THEN
        PERFORM app._lifecycle_enqueue(c.company_id, c.user_id, 'welcome_first_login', 'welcome_first_login:' || c.user_id::text,
                                       jsonb_build_object('NOM', v_name, 'ENTREPRISE', v_company));
      END IF;
      IF co.plan_state = 'trial' AND co.created_at > c.at - interval '14 days' AND EXISTS (
           SELECT 1 FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
            WHERE m.company_id = c.company_id AND m.user_id = c.user_id AND r.is_owner) THEN
        PERFORM app._lifecycle_enqueue(c.company_id, c.user_id, 'trial_started', 'trial_started:' || c.company_id::text,
          jsonb_build_object(
            'NOM', v_name, 'ENTREPRISE', v_company, 'GUIDE_URL', 'https://app.mosaid.ma',
            'TIP1_TITLE', CASE WHEN v_lang = 'ar' THEN 'أكملوا بطاقة شركتكم' ELSE 'Complétez la fiche de votre entreprise' END,
            'TIP1_TEXT', CASE WHEN v_lang = 'ar' THEN 'الاسم والعنوان وICE وRIB: تظهر في كل عرض ثمن وفاتورة.'
                              ELSE 'Nom, adresse, ICE, RIB : ils apparaissent sur chaque devis et facture.' END,
            'TIP2_TITLE', CASE WHEN v_lang = 'ar' THEN 'أضيفوا زبناءكم وموردّيكم وموادكم' ELSE 'Ajoutez vos clients, fournisseurs et articles' END,
            'TIP2_TEXT', CASE WHEN v_lang = 'ar' THEN 'استوردوا ملف Excel أو أدخلوا الأوائل: كل شيء آخر يعتمد عليهم.'
                              ELSE 'Importez votre fichier Excel ou saisissez les premiers : tout le reste s''appuie dessus.' END,
            'TIP3_TITLE', CASE WHEN v_lang = 'ar' THEN 'أنجزوا أول وثيقة' ELSE 'Faites votre premier devis ou facture' END,
            'TIP3_TEXT', CASE WHEN v_lang = 'ar' THEN 'اختاروا زبونًا وأضيفوا السطور وأرسلوا ملف PDF.'
                              ELSE 'Choisissez un client, ajoutez vos lignes, envoyez le PDF.' END));
      END IF;

    ELSIF c.kind = 'locked' THEN
      -- one e-mail per lock and at most one an hour per person
      IF EXISTS (SELECT 1 FROM app.lifecycle_event_outbox o WHERE o.user_id = c.user_id AND o.event = 'pin_locked'
                  AND o.created_at > now() - interval '1 hour') THEN
        RETURN;
      END IF;
      SELECT cr.locked_until INTO v_until FROM auth.credentials cr WHERE cr.user_id = c.user_id AND cr.locked_at IS NOT NULL;
      IF NOT FOUND THEN
        RETURN; -- unlocked again before this run
      END IF;
      -- an owner or admin is locked until someone unlocks him: the minutes are empty
      v_minutes := CASE WHEN v_until IS NULL THEN NULL ELSE greatest(1, round(extract(epoch FROM v_until - c.at) / 60))::integer END;
      PERFORM app._lifecycle_enqueue(c.company_id, c.user_id, 'pin_locked', 'pin_locked:' || c.source_id,
                                     jsonb_build_object('NOM', v_name, 'LOCK_MINUTES', coalesce(v_minutes::text, '')));

    ELSIF c.kind IN ('device_enrolled', 'web_device_by_password') THEN
      -- not the person's first device, and not the browser of his own activation
      IF NOT EXISTS (SELECT 1 FROM auth.events e WHERE e.user_id = c.user_id AND e.id < c.source_id::bigint
                      AND e.kind IN ('device_enrolled', 'web_device_by_password')) THEN
        RETURN;
      END IF;
      IF EXISTS (SELECT 1 FROM auth.events e WHERE e.user_id = c.user_id AND e.device_id IS NOT DISTINCT FROM c.device_id
                  AND e.kind IN ('account_activated', 'recovered')) THEN
        RETURN;
      END IF;
      PERFORM app._lifecycle_enqueue(c.company_id, c.user_id, 'new_device_login',
        'new_device_login:' || coalesce(c.device_id::text, c.source_id),
        jsonb_build_object(
          'NOM', v_name, 'ENTREPRISE', v_company,
          'QUAND', app._lifecycle_day((c.at AT TIME ZONE 'Africa/Casablanca')::date)
                   || CASE WHEN v_lang = 'ar' THEN '، ' ELSE ' à ' END || to_char(c.at AT TIME ZONE 'Africa/Casablanca', 'HH24:MI'),
          'APPAREIL', CASE WHEN c.kind = 'web_device_by_password' THEN CASE WHEN v_lang = 'ar' THEN 'متصفح الويب' ELSE 'navigateur web' END
                              ELSE CASE WHEN v_lang = 'ar' THEN 'هاتف' ELSE 'téléphone' END END));

    ELSIF c.kind = 'credentials_issued' THEN
      -- an access sheet handed over by a member (a sheet of Mosaid staff has no inviter: nothing)
      IF c.by_user_id IS NULL OR c.by_user_id = c.user_id THEN
        RETURN;
      END IF;
      SELECT u.display_name INTO v_by FROM public.users u WHERE u.id = c.by_user_id;
      SELECT r.name INTO v_role FROM public.memberships m JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = c.company_id AND m.user_id = c.user_id;
      IF v_by IS NULL OR v_role IS NULL THEN
        RETURN;
      END IF;
      PERFORM app._lifecycle_enqueue(c.company_id, c.user_id, 'team_invite', 'team_invite:' || c.company_id::text || ':' || c.user_id::text,
        jsonb_build_object('COMPANY_NAME', v_company, 'INVITER_NAME', v_by, 'MEMBER_NAME', v_name, 'ROLE_NAME', v_role));
    END IF;
  END
  $$;
ALTER FUNCTION app._lifecycle_promote_one(app.lifecycle_candidates) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_promote_one(app.lifecycle_candidates) FROM PUBLIC;

-- The sender calls this before claiming: takes up to p_limit candidates (each once: deleted), drops those older than 3 days,
-- turns the others into outbox rows. One bad candidate never stops the others. Returns the number taken.
CREATE FUNCTION app.lifecycle_promote(p_limit integer DEFAULT 200) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c app.lifecycle_candidates;
    n integer := 0;
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 1000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR c IN
      WITH due AS (SELECT x.id FROM app.lifecycle_candidates x ORDER BY x.id LIMIT p_limit FOR UPDATE SKIP LOCKED)
      DELETE FROM app.lifecycle_candidates d USING due WHERE d.id = due.id RETURNING d.*
    LOOP
      n := n + 1;
      IF c.created_at < now() - interval '3 days' THEN
        CONTINUE;
      END IF;
      BEGIN
        PERFORM app._lifecycle_promote_one(c);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END LOOP;
    RETURN n;
  END
  $$;
ALTER FUNCTION app.lifecycle_promote(integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_promote(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_promote(integer) TO app_mailer;

-- payment_received: a RISMA payment recorded.
CREATE FUNCTION app._lifecycle_on_payment() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
  BEGIN
    BEGIN
      v_owner := app._lifecycle_owner(NEW.company_id);
      IF v_owner IS NOT NULL THEN
        PERFORM app._lifecycle_enqueue(NEW.company_id, v_owner, 'payment_received', 'payment_received:' || NEW.id::text,
          jsonb_build_object(
            'NOM', (SELECT u.display_name FROM public.users u WHERE u.id = v_owner),
            'ENTREPRISE', (SELECT c.name FROM public.companies c WHERE c.id = NEW.company_id),
            'PLAN', NEW.plan_label,
            'PAID_UNTIL', app._lifecycle_day(NEW.period_end),
            'MONTANT_TTC', app._lifecycle_mad(NEW.ttc_centimes),
            'MONTANT_HT', app._lifecycle_mad(NEW.ht_centimes),
            'MONTANT_TVA', app._lifecycle_mad(NEW.vat_centimes),
            'PAYMENT_REF', NEW.reference));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_on_payment() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_on_payment() FROM PUBLIC;
CREATE TRIGGER lifecycle_on_payment AFTER INSERT ON app.subscription_payments FOR EACH ROW EXECUTE FUNCTION app._lifecycle_on_payment();

-- plan_changed: another tier. The tier a recorded payment sets is told by the payment e-mail.
CREATE FUNCTION app._lifecycle_on_tier_event() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
    o public.plan_tiers;
    n public.plan_tiers;
    v_ht bigint;
    v_vat bigint;
  BEGIN
    BEGIN
      v_owner := app._lifecycle_owner(NEW.company_id);
      -- the tier a RECORDED PAYMENT sets (its note is « Paiement <invoice number> », 1392) is told by the payment e-mail; a
      -- staff note that merely looks like it is not enough: the payment row must exist (this trigger runs at the commit)
      IF v_owner IS NOT NULL AND NEW.from_tier <> NEW.to_tier AND NOT EXISTS (
           SELECT 1 FROM app.subscription_payments p WHERE p.company_id = NEW.company_id AND 'Paiement ' || p.invoice_number = NEW.note) THEN
        SELECT * INTO o FROM public.plan_tiers t WHERE t.code = NEW.from_tier;
        SELECT * INTO n FROM public.plan_tiers t WHERE t.code = NEW.to_tier;
        v_ht := n.price_month_dh::bigint * 100;
        v_vat := app._vat_centimes(v_ht, app._platform_vat_bp());
        PERFORM app._lifecycle_enqueue(NEW.company_id, v_owner, 'plan_changed', 'plan_changed:' || NEW.id::text,
          jsonb_strip_nulls(jsonb_build_object(
            'NOM', (SELECT u.display_name FROM public.users u WHERE u.id = v_owner),
            'ENTREPRISE', (SELECT c.name FROM public.companies c WHERE c.id = NEW.company_id),
            'OLD_PLAN', o.label_fr,
            'NEW_PLAN', n.label_fr,
            'NEW_PRICE_MONTH_TTC', app._lifecycle_mad(v_ht + v_vat),
            'NEW_PRICE_MONTH_HT', app._lifecycle_mad(v_ht),
            'NEW_PRICE_MONTH_TVA', app._lifecycle_mad(v_vat),
            'NEW_MAX_LOGINS', n.max_logins,
            'NEW_AI_DOCS', n.monthly_ai_docs,
            'EFFECTIVE_DATE', app._lifecycle_day(app._casablanca_day(NEW.at)),
            'IS_DOWNGRADE', CASE WHEN n.price_month_dh < o.price_month_dh THEN 'oui' END)));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_on_tier_event() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_on_tier_event() FROM PUBLIC;
-- DEFERRED to the commit: the tier event is inserted BEFORE the payment row of the same transaction (1392)
CREATE CONSTRAINT TRIGGER lifecycle_on_tier_event AFTER INSERT ON public.company_plan_tier_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app._lifecycle_on_tier_event();

-- plan_chosen_transfer: a plan choice recorded (the first, or a new one). RISMA's own account is what the client pays to.
CREATE FUNCTION app._lifecycle_on_plan_choice() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
    v_lang text;
    v_vat bigint;
    pa app.platform_payment_account;
  BEGIN
    BEGIN
      v_owner := app._lifecycle_owner(NEW.company_id);
      IF v_owner IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.chosen_at IS DISTINCT FROM OLD.chosen_at) THEN
        v_lang := app._lifecycle_lang(v_owner);
        v_vat := app._vat_centimes(NEW.amount_ht_centimes, app._platform_vat_bp());
        SELECT * INTO pa FROM app.platform_payment_account x LIMIT 1;
        PERFORM app._lifecycle_enqueue(NEW.company_id, v_owner, 'plan_chosen_transfer',
          'plan_chosen_transfer:' || NEW.company_id::text || ':' || extract(epoch FROM NEW.chosen_at)::text,
          jsonb_strip_nulls(jsonb_build_object(
            'NOM', (SELECT u.display_name FROM public.users u WHERE u.id = v_owner),
            'ENTREPRISE', (SELECT c.name FROM public.companies c WHERE c.id = NEW.company_id),
            'PLAN', (SELECT t.label_fr FROM public.plan_tiers t WHERE t.code = NEW.plan_tier),
            'PERIODE', CASE NEW.period
                         WHEN 'yearly' THEN CASE WHEN v_lang = 'ar' THEN 'سنوية (12 شهرًا)' ELSE 'Annuelle (12 mois)' END
                         WHEN 'quarterly' THEN CASE WHEN v_lang = 'ar' THEN 'فصلية (3 أشهر)' ELSE 'Trimestrielle (3 mois)' END
                         ELSE CASE WHEN v_lang = 'ar' THEN 'شهرية' ELSE 'Mensuelle' END END,
            'MONTANT_TTC', app._lifecycle_mad(NEW.amount_ht_centimes + v_vat),
            'MONTANT_HT', app._lifecycle_mad(NEW.amount_ht_centimes),
            'MONTANT_TVA', app._lifecycle_mad(v_vat),
            'PAYMENT_REF', NEW.payment_ref,
            'BENEFICIAIRE', coalesce(pa.account_holder, 'RISMA Technologies SASU'),
            'RIB', CASE WHEN pa.rib IS NOT NULL THEN
                     CASE WHEN pa.rib ~ '^[0-9]{24}$' THEN substr(pa.rib, 1, 3) || ' ' || substr(pa.rib, 4, 3) || ' ' || substr(pa.rib, 7, 16) || ' ' || substr(pa.rib, 23)
                          ELSE pa.rib END END,
            'BANQUE', CASE WHEN pa.rib IS NOT NULL THEN pa.bank_name END)));
      END IF;
    EXCEPTION WHEN OTHERS THEN
      NULL;
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_on_plan_choice() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_on_plan_choice() FROM PUBLIC;
CREATE TRIGGER lifecycle_on_plan_choice AFTER INSERT OR UPDATE ON app.company_subscriptions
  FOR EACH ROW EXECUTE FUNCTION app._lifecycle_on_plan_choice();

-- ---------------------------------------------------------------------------------------------
-- 4. trial_lock_7d, a kind of the billing e-mails job
-- ---------------------------------------------------------------------------------------------

ALTER TABLE app.billing_mail_log DROP CONSTRAINT billing_mail_log_kind_check;
ALTER TABLE app.billing_mail_log ADD CONSTRAINT billing_mail_log_kind_check
  CHECK (kind IN ('trial_7d', 'trial_1d', 'trial_readonly', 'trial_lock_7d', 'renewal_10', 'renewal_3', 'overdue_3', 'grace_end'));

-- Restated from 1455 (its latest definition): ONE new row in the kind list, trial_lock_7d. The lock date is the trial end + 30
-- (the first blocked day); 7 days before = day 23 of the 30 read-only days, day 24 as the one catch-up day. Anchor = the trial end.
CREATE OR REPLACE FUNCTION app._billing_mail_candidates(p_day date, p_company uuid) RETURNS TABLE (
    company_id uuid, kind text, anchor date, company_name text, owner_name text, owner_email text, lang text,
    plan_label text, trial_ends_on date, paid_until date, grace_until date,
    ht_centimes bigint, vat_centimes bigint, ttc_centimes bigint, payment_ref text,
    rib text, holder text, bank text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH base AS (
      SELECT c.id, c.name, c.plan_state, c.trial_ends_on AS tend, c.paid_until, c.grace_until, c.created_at,
             app._plan_access(c.plan_state, c.trial_ends_on, p_day, c.grace_until) AS access
        FROM public.companies c
       WHERE (p_company IS NULL OR c.id = p_company)
         AND NOT EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = c.id)
    ), ev AS (
      SELECT b.id AS cid, k.kind, k.anchor
        FROM base b
        CROSS JOIN LATERAL (VALUES
          ('trial_7d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day IN (6, 7)
                               AND b.tend - app._casablanca_day(b.created_at) > 7),
          ('trial_1d', b.tend, b.plan_state = 'trial' AND b.access = 'full' AND b.tend - p_day = 1),
          ('trial_readonly', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (0, 1)),
          ('trial_lock_7d', b.tend, b.plan_state = 'trial' AND b.access = 'read_only' AND p_day - b.tend IN (23, 24)),
          ('renewal_10', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (9, 10)),
          ('renewal_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until - p_day IN (2, 3)),
          ('overdue_3', b.paid_until, b.plan_state = 'active' AND b.access = 'full' AND p_day - b.paid_until IN (3, 4)),
          ('grace_end', b.grace_until, b.plan_state = 'active' AND b.access = 'full' AND b.paid_until IS NOT NULL
                                       AND p_day - b.paid_until > 4 AND b.grace_until - p_day IN (0, 1))
        ) AS k (kind, anchor, due)
       WHERE k.due AND k.anchor IS NOT NULL
    ), owner AS (
      SELECT DISTINCT ON (m.company_id) m.company_id AS cid, u.display_name AS name, cr.email, coalesce(u.preferred_language, 'fr') AS lang
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.users u ON u.id = m.user_id
        JOIN auth.credentials cr ON cr.user_id = m.user_id
       WHERE m.active AND r.active AND r.is_owner AND u.active AND NOT u.is_shop_account
         AND cr.email IS NOT NULL AND cr.email_verified_at IS NOT NULL
       ORDER BY m.company_id, m.user_id
    )
    SELECT b.id, ev.kind, ev.anchor, b.name, o.name, o.email, o.lang,
           t.label_fr, b.tend, b.paid_until, b.grace_until,
           s.amount_ht_centimes, app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()),
           s.amount_ht_centimes + app._vat_centimes(s.amount_ht_centimes, app._platform_vat_bp()),
           s.payment_ref, pa.rib, pa.account_holder, pa.bank_name
      FROM ev
      JOIN base b ON b.id = ev.cid
      JOIN owner o ON o.cid = ev.cid
      LEFT JOIN app.company_subscriptions s ON s.company_id = ev.cid
      LEFT JOIN public.plan_tiers t ON t.code = s.plan_tier
      LEFT JOIN app.platform_payment_account pa ON true
     -- the paid e-mails state an amount and a reference: no plan choice recorded, no e-mail
     WHERE ev.kind LIKE 'trial\_%' OR s.company_id IS NOT NULL
  $$;

-- The job queues the event of a billing row it has just claimed (app.billing_mail_claim checked the company again). Only
-- trial_lock_7d goes this way (n8n picks its template). The dedupe key = company + kind + anchor: a second call queues nothing.
CREATE FUNCTION app.lifecycle_enqueue_billing(p_company uuid, p_event text, p_anchor date, p_params jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_owner uuid;
  BEGIN
    IF p_company IS NULL OR p_anchor IS NULL OR p_event IS DISTINCT FROM 'trial_lock_7d' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_owner := app._lifecycle_owner(p_company);
    IF v_owner IS NULL THEN
      RETURN false;
    END IF;
    RETURN app._lifecycle_enqueue(p_company, v_owner, p_event, p_event || ':' || p_company::text || ':' || p_anchor::text, p_params);
  END
  $$;
ALTER FUNCTION app.lifecycle_enqueue_billing(uuid, text, date, jsonb) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_enqueue_billing(uuid, text, date, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_enqueue_billing(uuid, text, date, jsonb) TO app_mailer;

-- demo_lead: every NEW stored demo request (public.demo_requests insert: the site form and the chat intake write there; bots
-- and duplicates are never stored, so they never get here). Test companies do not apply. Posted to N8N_DEMO_LEAD_URL.
CREATE FUNCTION app._lifecycle_on_demo_request() RETURNS trigger
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    BEGIN
      INSERT INTO app.lifecycle_event_outbox (company_id, user_id, event, recipient, recipient_name, lang, params, dedupe_key)
      VALUES (NULL, NULL, 'demo_lead', NEW.email, left(NEW.first_name || ' ' || NEW.last_name, 200), coalesce(NEW.lang, 'fr'),
              jsonb_strip_nulls(jsonb_build_object(
                'request_id', NEW.id::text,
                'created_at', to_char(NEW.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
                'company', NEW.company_name,
                'name', NEW.first_name || ' ' || NEW.last_name,
                'phone', NEW.phone,
                'email', NEW.email,
                'city', NEW.city,
                'trade', NEW.trade)),
              'demo_lead:' || NEW.id::text)
      ON CONFLICT (dedupe_key) DO NOTHING;
    EXCEPTION WHEN OTHERS THEN
      NULL; -- a forwarding problem never fails the form
    END;
    RETURN NULL;
  END
  $$;
ALTER FUNCTION app._lifecycle_on_demo_request() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_on_demo_request() FROM PUBLIC;
CREATE TRIGGER lifecycle_on_demo_request AFTER INSERT ON public.demo_requests
  FOR EACH ROW EXECUTE FUNCTION app._lifecycle_on_demo_request();

-- ---------------------------------------------------------------------------------------------
-- 5. The sender's functions (app_mailer only)
-- ---------------------------------------------------------------------------------------------

-- Housekeeping, then takes up to p_limit due rows (pending, due now; only the events of p_events when given): they become 'sending' with one more attempt.
-- A row 'sending' for more than 15 minutes (a crashed sender) goes back to pending, or to failed when it had 6 attempts.
CREATE FUNCTION app.lifecycle_claim(p_limit integer DEFAULT 20, p_events text[] DEFAULT NULL) RETURNS TABLE (
    id uuid, event text, recipient text, recipient_name text, lang text, params jsonb, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    DELETE FROM app.lifecycle_event_outbox o WHERE o.status IN ('done', 'failed', 'expired') AND o.updated_at < now() - interval '90 days';
    UPDATE app.lifecycle_event_outbox o
       SET status = CASE WHEN o.attempts >= 6 THEN 'failed' ELSE 'pending' END, last_error = 'sender_crashed', updated_at = clock_timestamp()
     WHERE o.status = 'sending' AND o.updated_at < now() - interval '15 minutes';
    UPDATE app.lifecycle_event_outbox o
       SET status = 'expired', updated_at = clock_timestamp()
     WHERE o.status = 'pending'
       AND (o.created_at < now() - CASE WHEN o.event = 'demo_lead' THEN interval '14 days' ELSE interval '3 days' END
            OR EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = o.company_id));
    RETURN QUERY
      WITH due AS (
        SELECT x.id FROM app.lifecycle_event_outbox x
         WHERE x.status = 'pending' AND x.next_attempt_at <= clock_timestamp() AND x.attempts < 6
           AND (p_events IS NULL OR x.event = ANY (p_events))
         ORDER BY x.created_at, x.id
         LIMIT p_limit
         FOR UPDATE SKIP LOCKED)
      UPDATE app.lifecycle_event_outbox o
         SET status = 'sending', attempts = o.attempts + 1, updated_at = clock_timestamp()
        FROM due
       WHERE o.id = due.id
      RETURNING o.id, o.event, o.recipient, o.recipient_name, o.lang, o.params, o.attempts;
  END
  $$;
ALTER FUNCTION app.lifecycle_claim(integer, text[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_claim(integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_claim(integer, text[]) TO app_mailer;

-- Closes a claimed row. p_ok: done. Not ok: back to pending with a backoff (10 min, 30 min, 2 h, 6 h, 12 h) while attempts are
-- left and p_retry is true; else failed. p_error is a short code (never an address or a body).
CREATE FUNCTION app.lifecycle_finish(p_id uuid, p_ok boolean, p_error text DEFAULT NULL, p_retry boolean DEFAULT true) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r app.lifecycle_event_outbox;
    v_status text;
  BEGIN
    SELECT * INTO r FROM app.lifecycle_event_outbox o WHERE o.id = p_id AND o.status = 'sending' FOR UPDATE;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p_ok THEN
      v_status := 'done';
    ELSIF p_retry AND r.attempts < 6 THEN
      v_status := 'pending';
    ELSE
      v_status := 'failed';
    END IF;
    UPDATE app.lifecycle_event_outbox o
       SET status = v_status,
           last_error = CASE WHEN p_ok THEN NULL ELSE coalesce(nullif(left(regexp_replace(lower(coalesce(p_error, '')), '[^a-z0-9_:]', '', 'g'), 40), ''), 'send_failed') END,
           sent_at = CASE WHEN p_ok THEN clock_timestamp() END,
           next_attempt_at = CASE WHEN v_status = 'pending'
                                  THEN clock_timestamp() + make_interval(mins => (ARRAY[10, 30, 120, 360, 720])[least(r.attempts, 5)]) ELSE o.next_attempt_at END,
           updated_at = clock_timestamp()
     WHERE o.id = p_id;
    RETURN v_status;
  END
  $$;
ALTER FUNCTION app.lifecycle_finish(uuid, boolean, text, boolean) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_finish(uuid, boolean, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_finish(uuid, boolean, text, boolean) TO app_mailer;

-- Counts by status (for the dry run and the job's summary): no address, no param.
CREATE FUNCTION app.lifecycle_counts() RETURNS TABLE (status text, n bigint, due bigint)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT o.status, count(*), count(*) FILTER (WHERE o.status = 'pending' AND o.next_attempt_at <= clock_timestamp())
      FROM app.lifecycle_event_outbox o GROUP BY o.status ORDER BY o.status
  $$;
ALTER FUNCTION app.lifecycle_counts() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_counts() TO app_mailer;
