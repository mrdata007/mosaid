-- 1629: Messages, step 2 of the plan Boss approved on 2026-12-27: an alert on the phone when a colleague writes.
--
-- REVIEW STOP: the address of a phone, who is alerted.
--
--   * A phone is alerted only after its person said yes on that phone (team_chat_push_on), for that person only.
--   * The alert says who wrote, never what (Boss, plan). The server (api/src/team-chat/alerts.ts) sends it a few seconds after
--     the message, only to the people of the chat who have not read it by then.
--   * Saying no, or signing out, ends the address in the phone itself; the next alert then finds it dead and forgets it.
--   * One alert per chat until the person reads, then at most one a minute.
--   * Same wall as the messages: company switch on, person still in the office staff and in the chat, phone not revoked.
--   * The table has no privilege for app_user. The addresses leave the database only through team_chat_alerts, an internal
--     operation the web can never call, and only for a message the caller wrote.
--
-- Errors: team_chat_off, forbidden_role, not_found, invalid_event.

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.team_chat_push (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES public.companies (id),
  user_id    uuid NOT NULL,
  -- the enrolled phone or computer of the session: once revoked, no more alerts there
  device_id  uuid,
  endpoint   text NOT NULL CHECK (length(endpoint) BETWEEN 20 AND 1000 AND endpoint ~ '^https://'),
  p256dh     text NOT NULL CHECK (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth       text NOT NULL CHECK (auth ~ '^[A-Za-z0-9_-]{22}$'),
  lang       text NOT NULL CHECK (lang IN ('fr', 'ar')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, endpoint),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id)
);
CREATE INDEX team_chat_push_person_idx ON public.team_chat_push (company_id, user_id, created_at);

ALTER TABLE public.team_chat_push OWNER TO app_owner;
ALTER TABLE public.team_chat_push ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.team_chat_push FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.team_chat_push FROM PUBLIC, app_user;
CREATE POLICY team_chat_push_company ON public.team_chat_push FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id())) WITH CHECK (company_id = (SELECT app.current_company_id()));

ALTER TABLE public.team_chat_members ADD COLUMN alerted_seq bigint NOT NULL DEFAULT 0, ADD COLUMN alerted_at timestamptz;

-- This phone, for the caller. The same phone used by somebody else before goes to the caller. Ten phones a person: the oldest goes.
CREATE FUNCTION app.team_chat_push_on(p_endpoint text, p_p256dh text, p_auth text, p_lang text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM app._team_chat_users() x WHERE x = u) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    INSERT INTO public.team_chat_push AS p (company_id, user_id, device_id, endpoint, p256dh, auth, lang)
      VALUES (c, u, app.current_device_id(), p_endpoint, p_p256dh, p_auth, p_lang)
      ON CONFLICT (company_id, endpoint) DO UPDATE
        SET user_id = excluded.user_id, device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth, lang = excluded.lang;
    DELETE FROM public.team_chat_push p
     WHERE p.company_id = c AND p.user_id = u AND p.endpoint <> p_endpoint
       AND p.id NOT IN (SELECT x.id FROM public.team_chat_push x
                         WHERE x.company_id = c AND x.user_id = u AND x.endpoint <> p_endpoint ORDER BY x.created_at DESC, x.id LIMIT 9);
  END
  $$;

-- The phones to alert for a message the caller just wrote, and the note that they were. Nobody who read it meanwhile.
CREATE FUNCTION app.team_chat_alerts(p_message uuid)
  RETURNS TABLE (id uuid, endpoint text, p256dh text, auth text, lang text, chat_id uuid, title text, author_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    m public.team_chat_messages;
  BEGIN
    SELECT * INTO m FROM public.team_chat_messages x
     WHERE x.company_id = c AND x.id = p_message AND x.author_user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF m.deleted_at IS NOT NULL THEN
      RETURN;
    END IF;
    RETURN QUERY
      WITH told AS (
        UPDATE public.team_chat_members s SET alerted_seq = m.seq, alerted_at = clock_timestamp()
         WHERE s.company_id = c AND s.chat_id = m.chat_id AND s.left_at IS NULL AND s.user_id <> m.author_user_id
           AND s.joined_seq < m.seq AND s.last_read_seq < m.seq AND s.alerted_seq < m.seq
           AND (s.alerted_seq <= s.last_read_seq OR s.alerted_at < clock_timestamp() - interval '1 minute')
           AND s.user_id IN (SELECT app._team_chat_users())
           AND EXISTS (SELECT 1 FROM public.team_chat_push p WHERE p.company_id = c AND p.user_id = s.user_id)
        RETURNING s.user_id)
      SELECT p.id, p.endpoint, p.p256dh, p.auth, p.lang, t.id, t.title, a.display_name
        FROM told
        JOIN public.team_chat_push p ON p.company_id = c AND p.user_id = told.user_id
        LEFT JOIN public.enrolled_devices d ON d.company_id = c AND d.id = p.device_id
        JOIN public.team_chats t ON t.company_id = c AND t.id = m.chat_id
        JOIN public.users a ON a.id = m.author_user_id
       WHERE d.revoked_at IS NULL;
  END
  $$;

-- The phone's own service says that this address is dead (app removed, alerts refused in the settings).
CREATE FUNCTION app.team_chat_push_gone(p_id uuid, p_endpoint text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
  BEGIN
    DELETE FROM public.team_chat_push p WHERE p.company_id = c AND p.id = p_id AND p.endpoint = p_endpoint;
  END
  $$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['team_chat_push_on(text,text,text,text)', 'team_chat_alerts(uuid)', 'team_chat_push_gone(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.%s TO app_user', f);
  END LOOP;
END $grants$;
