-- 1634: alerts of the assistant on the phone (Boss, 2026-12-29: "Marchés and daily business together").
--
-- REVIEW STOP: the address of a phone, what a locked screen shows, reads made outside a session.
--
-- Three alerts, each at most once a day per person, each only when there is something to say:
--   business   08:00-11:59, not on Sunday: customers late with a payment, items below their minimum, company papers expired or
--              expiring within 30 days. Only when something is new since the last look, or on Monday (a list that never
--              changes does not ring every day).
--   deadlines  08:00-11:59: tenders the company follows whose deadline is in exactly 7 or 2 days.
--   tenders    12:15-17:59 (the notices are collected from 08:05): new recommended notices, or new matches of the person's
--              own saved searches.
-- Plus one "hello" as soon as a phone says yes, so that the person sees that it works.
--
--   * A phone is alerted only after its person said yes on that phone (assistant_phone_set), for that person and company only.
--   * Numbers only: no name of a customer, no amount, no title of a tender (docs/assistant-alerts.md).
--   * The figures are read AS THE PERSON: the server sets the person and the company as a session does and runs
--     assistant_alert_take under app_user, so every right and every row policy applies as on their screen.
--   * auth.assistant_alerts_due / _phones / _hello / _gone work across companies: app_auth only, never the web.
--   * Construction pack off, or a plan without Marchés: no Marchés alert. An account that is not fully open gets none at all.
--   * Not for a shop account, a worker's draft-only role, a connector or an AI.
--
-- Errors: not_member, forbidden_role, invalid_input.
-- Rollback: drop the functions and the two tables; nothing else reads them.

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.assistant_alert_phones (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  user_id    uuid NOT NULL,
  -- the enrolled phone or computer of the session: once revoked, no more alerts there
  device_id  uuid,
  endpoint   text NOT NULL CHECK (length(endpoint) BETWEEN 20 AND 1000 AND endpoint ~ '^https://'),
  p256dh     text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth       text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22}$'),
  lang       text NOT NULL CHECK (lang IN ('fr', 'ar')),
  marches    boolean NOT NULL,
  business   boolean NOT NULL,
  -- the person just said yes: one alert at once, to show that it works
  hello      boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (marches OR business),
  UNIQUE (company_id, endpoint),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id)
);
CREATE INDEX assistant_alert_phones_person_idx ON public.assistant_alert_phones (company_id, user_id, created_at);

-- One row per person and kind: the last day it was looked at, and (business) what was there.
CREATE TABLE public.assistant_alert_state (
  company_id uuid NOT NULL REFERENCES public.companies (id),
  user_id    uuid NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('business', 'deadlines', 'tenders')),
  last_day   date NOT NULL,
  last_at    timestamptz NOT NULL,
  seen       text[] NOT NULL DEFAULT '{}',
  PRIMARY KEY (company_id, user_id, kind),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

DO $tables$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['assistant_alert_phones', 'assistant_alert_state'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()) AND false)', t || '_no_direct', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user, app_auth', t);
  END LOOP;
END $tables$;

-- ---- who may have which alert ------------------------------------------------------------------------

CREATE FUNCTION app.assistant_alert_rights() RETURNS TABLE (marches boolean, late boolean, stock boolean, papers boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH me AS (
      SELECT EXISTS (SELECT 1 FROM public.memberships m JOIN public.users u ON u.id = m.user_id
                      WHERE m.company_id = app.current_company_id() AND m.user_id = app.current_user_id()
                        AND m.active AND u.active AND NOT u.is_shop_account)
             AND NOT app._payroll_ai_channel() AS person
    )
    SELECT me.person AND app.construction_pack_on() AND app.has_permission('tenders.view')
             AND coalesce((SELECT c.plan_tier = 'marches' FROM public.companies c WHERE c.id = app.current_company_id()), false),
           me.person AND app.has_permission('sales.view') AND app.has_permission('payments.view'),
           -- who only reads the stock (checker, outside accountant) can do nothing about it: the alert is for who orders or moves it
           me.person AND app.has_permission('stock.view_movements')
             AND (app.has_permission('purchases.draft') OR app.has_permission('purchases.manage') OR app.has_permission('stock.post') OR app.has_permission('catalog.edit')),
           me.person AND app.has_permission('drive.view')
      FROM me
  $$;

-- What needs a look, as the caller sees it (invoker: the row policies apply). `key` changes when the thing gets worse.
CREATE FUNCTION app._assistant_business(p_day date) RETURNS TABLE (part text, key text, who uuid)
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    SELECT * INTO r FROM app.assistant_alert_rights();
    IF r.late THEN
      RETURN QUERY SELECT 'late'::text, 'late:' || d.document_id, d.partner_id
                     FROM app.document_open('in', NULL, p_day) d WHERE d.open_centimes > 0 AND d.overdue_days > 0;
    END IF;
    IF r.stock THEN
      RETURN QUERY SELECT 'stock'::text, 'stock:' || s.item_id, s.item_id FROM app.low_stock_items() s;
    END IF;
    IF r.papers THEN
      RETURN QUERY SELECT 'papers'::text, CASE WHEN d.expires_on < p_day THEN 'expired:' ELSE 'soon:' END || d.id, d.id
                     FROM public.drive_documents d
                    WHERE d.company_id = app.current_company_id() AND d.trashed_at IS NULL AND d.expires_on <= p_day + 30;
    END IF;
  END
  $$;

-- The followed tenders and how many days are left (Casablanca days), up to a week.
CREATE FUNCTION app._assistant_deadlines(p_day date) RETURNS TABLE (tender_id uuid, days integer)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT t.id, (t.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - p_day
      FROM public.tenders t
     WHERE t.company_id = app.current_company_id() AND t.stage IN ('repere', 'etude', 'preparation')
       AND (t.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date BETWEEN p_day AND p_day + 7
       AND (SELECT x.marches FROM app.assistant_alert_rights() x)
  $$;

-- The assistant's own list ("À voir aujourd'hui"). A part the caller has no right to is null.
CREATE FUNCTION app.assistant_today() RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH g AS MATERIALIZED (SELECT app.require_member() AS ok),
         r AS MATERIALIZED (SELECT x.* FROM g, app.assistant_alert_rights() x),
         b AS MATERIALIZED (SELECT x.* FROM g, app._assistant_business(app.today()) x)
    SELECT jsonb_build_object(
             'late', CASE WHEN r.late THEN (SELECT count(DISTINCT b.who) FROM b WHERE b.part = 'late') END,
             'stock', CASE WHEN r.stock THEN (SELECT count(*) FROM b WHERE b.part = 'stock') END,
             'papers', CASE WHEN r.papers THEN (SELECT count(*) FROM b WHERE b.part = 'papers') END,
             'deadlines', CASE WHEN r.marches THEN (SELECT count(*) FROM app._assistant_deadlines(app.today())) END)
      FROM r
  $$;

-- ---- this phone: yes or no ---------------------------------------------------------------------------

-- What this phone was told, and what the person may ask for. p_endpoint null: a phone that has no address yet.
CREATE FUNCTION app.assistant_phone_get(p_endpoint text)
  RETURNS TABLE (me uuid, company uuid, can_marches boolean, can_business boolean, marches boolean, business boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH g AS MATERIALIZED (SELECT app.require_member() AS ok)
    SELECT app.current_user_id(), app.current_company_id(), r.marches, r.late OR r.stock OR r.papers,
           coalesce(p.marches, false) AND r.marches, coalesce(p.business, false) AND (r.late OR r.stock OR r.papers)
      FROM g CROSS JOIN app.assistant_alert_rights() r
      LEFT JOIN public.assistant_alert_phones p
        ON p.company_id = app.current_company_id() AND p.user_id = app.current_user_id() AND p.endpoint = p_endpoint
  $$;

-- Both false = no more alerts here. The same phone used by somebody else before goes to the caller. Ten phones a person: the
-- oldest goes. p_hello: the person has just tapped yes (not a phone signing in again).
CREATE FUNCTION app.assistant_phone_set(p_endpoint text, p_p256dh text, p_auth text, p_lang text, p_marches boolean, p_business boolean, p_hello boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    r record;
  BEGIN
    PERFORM app.require_member();
    IF p_marches IS NULL OR p_business IS NULL OR p_hello IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF NOT p_marches AND NOT p_business THEN
      DELETE FROM public.assistant_alert_phones p WHERE p.company_id = c AND p.user_id = u AND p.endpoint = p_endpoint;
      RETURN;
    END IF;
    SELECT * INTO r FROM app.assistant_alert_rights();
    IF (p_marches AND NOT r.marches) OR (p_business AND NOT (r.late OR r.stock OR r.papers)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO public.assistant_alert_phones AS p (company_id, user_id, device_id, endpoint, p256dh, auth, lang, marches, business, hello)
      VALUES (c, u, app.current_device_id(), p_endpoint, p_p256dh, p_auth, p_lang, p_marches, p_business, p_hello)
      ON CONFLICT (company_id, endpoint) DO UPDATE
        SET user_id = excluded.user_id, device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang,
            marches = excluded.marches, business = excluded.business, hello = p.hello OR excluded.hello,
            created_at = CASE WHEN p.user_id = excluded.user_id THEN p.created_at ELSE now() END;
    DELETE FROM public.assistant_alert_phones p
     WHERE p.company_id = c AND p.user_id = u AND p.endpoint <> p_endpoint
       AND p.id NOT IN (SELECT x.id FROM public.assistant_alert_phones x
                         WHERE x.company_id = c AND x.user_id = u AND x.endpoint <> p_endpoint ORDER BY x.created_at DESC, x.id LIMIT 9);
  END
  $$;

-- ---- the server's round ------------------------------------------------------------------------------

-- The phones that may ring at all: person still there, account fully open, device not revoked.
CREATE FUNCTION app._assistant_live_phones() RETURNS SETOF public.assistant_alert_phones
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p.*
      FROM public.assistant_alert_phones p
      JOIN public.memberships m ON m.company_id = p.company_id AND m.user_id = p.user_id AND m.active
      JOIN public.users u ON u.id = p.user_id AND u.active AND NOT u.is_shop_account
      LEFT JOIN public.enrolled_devices d ON d.company_id = p.company_id AND d.id = p.device_id
     WHERE d.revoked_at IS NULL AND app._job_access_ok(p.company_id)
  $$;

-- Who is to be looked at now, once a day and kind.
CREATE FUNCTION auth.assistant_alerts_due(p_now timestamptz, p_limit integer) RETURNS TABLE (company_id uuid, user_id uuid, kind text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH t AS (SELECT (p_now AT TIME ZONE 'Africa/Casablanca') AS here),
         k AS (SELECT v.kind FROM t, (VALUES ('business', time '08:00', time '12:00'), ('deadlines', time '08:00', time '12:00'),
                                             ('tenders', time '12:15', time '18:00')) v (kind, starts, ends)
                WHERE t.here::time >= v.starts AND t.here::time < v.ends
                  AND NOT (v.kind = 'business' AND extract(isodow FROM t.here) = 7))
    SELECT p.company_id, p.user_id, k.kind
      FROM k JOIN app._assistant_live_phones() p ON CASE WHEN k.kind = 'business' THEN p.business ELSE p.marches END
     WHERE NOT EXISTS (SELECT 1 FROM public.assistant_alert_state s, t
                        WHERE s.company_id = p.company_id AND s.user_id = p.user_id AND s.kind = k.kind AND s.last_day >= t.here::date)
     GROUP BY p.company_id, p.user_id, k.kind
     ORDER BY k.kind, p.company_id, p.user_id
     LIMIT p_limit
  $$;

-- The day is taken before anything is read: two servers never ring twice. No row = somebody else has it.
CREATE FUNCTION app._assistant_alert_claim(p_kind text, p_now timestamptz) RETURNS TABLE (since timestamptz, seen text[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    v_day date := app._casablanca_day(p_now);
    v_old public.assistant_alert_state;
    v_yes timestamptz;
  BEGIN
    PERFORM app.require_member();
    SELECT min(p.created_at) INTO v_yes FROM public.assistant_alert_phones p WHERE p.company_id = c AND p.user_id = u;
    IF v_yes IS NULL THEN
      RETURN;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('assistant_alert:' || c || u || p_kind, 0));
    SELECT * INTO v_old FROM public.assistant_alert_state s WHERE s.company_id = c AND s.user_id = u AND s.kind = p_kind;
    IF v_old.last_day >= v_day THEN
      RETURN;
    END IF;
    INSERT INTO public.assistant_alert_state (company_id, user_id, kind, last_day, last_at) VALUES (c, u, p_kind, v_day, p_now)
      ON CONFLICT (company_id, user_id, kind) DO UPDATE SET last_day = excluded.last_day, last_at = excluded.last_at;
    -- never further back than the yes on this phone, nor than a week (alerts turned off for months, then on again)
    RETURN QUERY SELECT greatest(coalesce(v_old.last_at, v_yes), v_yes, p_now - interval '7 days'), coalesce(v_old.seen, '{}');
  END
  $$;

CREATE FUNCTION app._assistant_alert_keep(p_seen text[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.assistant_alert_state SET seen = p_seen
     WHERE company_id = app.current_company_id() AND user_id = app.current_user_id() AND kind = 'business'
  $$;

-- Open notices first seen after `since`: the company's recommendations, and the matches of the caller's own saved searches.
-- Definer: the matching functions (0180, 0182) are not open to app_user; both read for the current company and person.
CREATE FUNCTION app._assistant_new_tenders(p_since timestamptz) RETURNS uuid[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT array_agg(x.id)
      FROM (SELECT n.id
              FROM app.tender_recommendations('pour_vous', 'recent', NULL, false, false, NULL, 100, 0) r
              JOIN public.tender_notices n ON n.id = r.notice_id
             WHERE n.first_seen_at > p_since
            UNION
            SELECT m.notice_id
              FROM public.tender_reco_alerts a CROSS JOIN LATERAL app._reco_alert_notices(a) m
             WHERE a.company_id = app.current_company_id() AND a.user_id = app.current_user_id() AND m.first_seen_at > p_since) x
     WHERE (SELECT r.marches FROM app.assistant_alert_rights() r)
  $$;

-- What to say to the caller today, or null: nothing to say, or said already. Run as the person (app_user).
CREATE FUNCTION app.assistant_alert_take(p_kind text, p_now timestamptz) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_day date := (p_now AT TIME ZONE 'Africa/Casablanca')::date;
    w record;
    v jsonb;
    v_keys text[];
    v_ids uuid[];
  BEGIN
    IF p_kind IS NULL OR p_kind NOT IN ('business', 'deadlines', 'tenders') OR p_now IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO w FROM app._assistant_alert_claim(p_kind, p_now);
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    IF p_kind = 'business' THEN
      SELECT coalesce(array_agg(b.key), '{}'),
             jsonb_build_object('late', count(DISTINCT b.who) FILTER (WHERE b.part = 'late'), 'stock', count(*) FILTER (WHERE b.part = 'stock'),
                                'papers', count(*) FILTER (WHERE b.part = 'papers'))
        INTO v_keys, v
        FROM app._assistant_business(v_day) b;
      PERFORM app._assistant_alert_keep(v_keys);
      -- the same list as last time says nothing new, except on Monday
      IF cardinality(v_keys) = 0 OR (v_keys <@ w.seen AND extract(isodow FROM v_day) <> 1) THEN
        RETURN NULL;
      END IF;
      RETURN v;
    END IF;
    IF p_kind = 'deadlines' THEN
      SELECT jsonb_build_object('in2', count(*) FILTER (WHERE d.days = 2), 'in7', count(*) FILTER (WHERE d.days = 7),
                                'tenderId', CASE WHEN count(*) = 1 THEN min(d.tender_id::text) END)
        INTO v
        FROM app._assistant_deadlines(v_day) d
       WHERE d.days IN (2, 7)
      HAVING count(*) > 0;
      RETURN v;
    END IF;
    v_ids := app._assistant_new_tenders(w.since);
    RETURN CASE WHEN cardinality(v_ids) > 0 THEN jsonb_build_object('count', cardinality(v_ids),
                                                                         'noticeId', CASE WHEN cardinality(v_ids) = 1 THEN v_ids[1] END) END;
  END
  $$;

-- Where to send it: that person's phones that asked for this kind.
CREATE FUNCTION auth.assistant_alert_phones(p_company uuid, p_user uuid, p_kind text)
  RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, lang text, company_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p.id, p.endpoint, p.p256dh, p.auth, p.lang, c.name
      FROM app._assistant_live_phones() p JOIN public.companies c ON c.id = p.company_id
     WHERE p.company_id = p_company AND p.user_id = p_user AND CASE WHEN p_kind = 'business' THEN p.business ELSE p.marches END
  $$;

-- The phones that have just said yes; taken once.
CREATE FUNCTION auth.assistant_alert_hello()
  RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, lang text, company_name text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH said AS (
      UPDATE public.assistant_alert_phones p SET hello = false WHERE p.hello RETURNING p.id
    )
    SELECT p.id, p.endpoint, p.p256dh, p.auth, p.lang, c.name
      FROM said JOIN app._assistant_live_phones() p ON p.id = said.id JOIN public.companies c ON c.id = p.company_id
  $$;

-- The phone's own service says that this address is dead.
CREATE FUNCTION auth.assistant_alert_gone(p_id uuid, p_endpoint text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ DELETE FROM public.assistant_alert_phones p WHERE p.id = p_id AND p.endpoint = p_endpoint $$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['assistant_alert_rights()', '_assistant_business(date)', '_assistant_deadlines(date)', 'assistant_today()',
                           'assistant_phone_get(text)', 'assistant_phone_set(text,text,text,text,boolean,boolean,boolean)',
                           '_assistant_alert_claim(text,timestamptz)', '_assistant_alert_keep(text[])', '_assistant_new_tenders(timestamptz)', 'assistant_alert_take(text,timestamptz)'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.%s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['assistant_alerts_due(timestamptz,integer)', 'assistant_alert_phones(uuid,uuid,text)', 'assistant_alert_hello()',
                           'assistant_alert_gone(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION auth.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION auth.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION auth.%s TO app_auth', f);
  END LOOP;
  ALTER FUNCTION app._assistant_live_phones() OWNER TO app_owner;
  REVOKE ALL ON FUNCTION app._assistant_live_phones() FROM PUBLIC;
END $grants$;
