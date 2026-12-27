-- 1628: Messages (team chat), step 1 of the plan Boss approved on 2026-12-27: people of one company write to each other,
-- one to one or in groups, with photos and PDF files.
--
-- REVIEW STOP: private content, who may read it, the wall between companies.
--
-- Boss's rules (2026-12-27):
--   * office staff only. team_chat.use is not shop-safe, so a draft-only role (worker, magasin, a shop phone) can never
--     hold it; drivers, reps and site chiefs do not get it by template (the owner may tick it for them).
--   * the owner may read every chat, and so may a person the owner gives team_chat.monitor to, as the administrator of a
--     company mail service. The screen says so to everyone, all the time. Each look is written in
--     team_chat_monitor_log (who, which chat, when); that list is read with the same right and nobody can change it.
-- One switch per company (companies.team_chat), OFF at first, owner only.
--
-- The tables have NO privilege for app_user: every read and write goes through the app.team_chat_* functions, whose first
-- step is app._team_chat_require (switch on, right held, not an AI connector). A chat the caller is not in answers
-- not_found, exactly as one that does not exist or belongs to another company.
--
-- Order: a message takes the next number (seq) of its chat under the lock of the chat's row: no gap, no double, one order for
-- everybody. A person added to a group reads from that moment on (joined_seq), not what was said before.
-- A deleted message (its author, 24 hours) shows as deleted to the people of the chat. Its text stays readable to a monitor
-- only (the screen says so), as in the mail services Boss named.
-- Nothing of a chat goes to audit_log (audit.view must not read it), to Mosaid IA or to a connector.
--
-- Errors: team_chat_off, not_found, forbidden_role, invalid_event, team_chat_person_gone, quota_exceeded.

SET LOCAL check_function_bodies = off;

-- ---------------------------------------------------------------------------------------------
-- 1. Rights and the company switch
-- ---------------------------------------------------------------------------------------------

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('team_chat.use', '{}', false, false),
  ('team_chat.monitor', '{team_chat.use}', false, false);

INSERT INTO public.template_role_permissions (template_key, permission_code)
SELECT k, 'team_chat.use' FROM unnest(ARRAY['admin', 'achats', 'ventes', 'finance', 'rh', 'production', 'checker', 'office']) AS k;

-- Existing companies too: the switch is off everywhere, so nobody sees anything before their owner turns it on.
INSERT INTO public.role_permissions (company_id, role_id, permission_code)
SELECT r.company_id, r.id, 'team_chat.use'
  FROM public.company_roles r
 WHERE r.template_key IN (SELECT t.template_key FROM public.template_role_permissions t WHERE t.permission_code = 'team_chat.use')
   AND NOT r.is_owner AND NOT r.draft_only
ON CONFLICT DO NOTHING;

ALTER TABLE public.companies ADD COLUMN team_chat boolean NOT NULL DEFAULT false;
GRANT SELECT (team_chat) ON public.companies TO app_user;

-- ---------------------------------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.team_chats (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  kind            text NOT NULL CHECK (kind IN ('direct', 'group')),
  title           text CHECK (title = btrim(title) AND length(title) BETWEEN 1 AND 80),
  -- direct: the two people, smaller id first: one chat per pair
  person_a        uuid,
  person_b        uuid,
  -- group: who may rename it and take people out
  admin_user_id   uuid,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_seq        bigint NOT NULL DEFAULT 0,
  last_at         timestamptz NOT NULL DEFAULT now(),
  version         bigint NOT NULL DEFAULT 1,   -- moves with every change a member can see: the screens ask again only then
  client_event_id uuid,
  UNIQUE (company_id, id),
  UNIQUE (company_id, person_a, person_b),
  UNIQUE (company_id, created_by, client_event_id),
  CHECK ((kind = 'direct') = (person_a IS NOT NULL AND person_b IS NOT NULL)),
  CHECK (kind = 'group' OR (person_a < person_b AND title IS NULL AND admin_user_id IS NULL)),
  CHECK (kind = 'direct' OR title IS NOT NULL),
  FOREIGN KEY (company_id, person_a) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, person_b) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, admin_user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX team_chats_recent_idx ON public.team_chats (company_id, last_at DESC, id);

CREATE TABLE public.team_chat_members (
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  chat_id       uuid NOT NULL,
  user_id       uuid NOT NULL,
  added_by      uuid NOT NULL,
  joined_at     timestamptz NOT NULL DEFAULT now(),
  joined_seq    bigint NOT NULL DEFAULT 0,
  last_read_seq bigint NOT NULL DEFAULT 0,
  left_at       timestamptz,
  PRIMARY KEY (chat_id, user_id),
  FOREIGN KEY (company_id, chat_id) REFERENCES public.team_chats (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, added_by) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX team_chat_members_mine_idx ON public.team_chat_members (company_id, user_id) WHERE left_at IS NULL;

CREATE TABLE public.team_chat_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  chat_id         uuid NOT NULL,
  seq             bigint NOT NULL CHECK (seq > 0),
  author_user_id  uuid NOT NULL,
  body            text NOT NULL CHECK (length(body) <= 4000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  client_event_id uuid NOT NULL,
  UNIQUE (company_id, id),
  UNIQUE (chat_id, seq),
  UNIQUE (company_id, author_user_id, client_event_id),
  FOREIGN KEY (company_id, chat_id) REFERENCES public.team_chats (company_id, id),
  FOREIGN KEY (company_id, author_user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.team_chat_files (
  file_id    uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES public.companies (id),
  message_id uuid NOT NULL,
  position   smallint NOT NULL CHECK (position BETWEEN 1 AND 10),
  name       text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 200),
  UNIQUE (message_id, position),
  FOREIGN KEY (company_id, file_id) REFERENCES public.files (company_id, id),
  FOREIGN KEY (company_id, message_id) REFERENCES public.team_chat_messages (company_id, id)
);

CREATE TABLE public.team_chat_monitor_log (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  chat_id        uuid NOT NULL,
  viewer_user_id uuid NOT NULL,
  at             timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, chat_id) REFERENCES public.team_chats (company_id, id),
  FOREIGN KEY (company_id, viewer_user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX team_chat_monitor_log_idx ON public.team_chat_monitor_log (company_id, at DESC, id);

DO $tables$
DECLARE
  tb text;
BEGIN
  FOREACH tb IN ARRAY ARRAY['team_chats', 'team_chat_members', 'team_chat_messages', 'team_chat_files', 'team_chat_monitor_log'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', tb);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tb);
    -- forced: even the functions below (owner app_owner) see the caller's company only
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tb);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user', tb);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR ALL TO app_owner USING (company_id = (SELECT app.current_company_id()))
                      WITH CHECK (company_id = (SELECT app.current_company_id()))', tb || '_company', tb);
  END LOOP;
END $tables$;

-- The log is written once and never changed.
CREATE FUNCTION app.tg_team_chat_log_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RAISE EXCEPTION 'immutable_row';
  END
  $$;
CREATE TRIGGER team_chat_monitor_log_guard BEFORE UPDATE OR DELETE ON public.team_chat_monitor_log
  FOR EACH ROW EXECUTE FUNCTION app.tg_team_chat_log_guard();

-- ---------------------------------------------------------------------------------------------
-- 3. The wall
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.team_chat_on() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce((SELECT c.team_chat FROM public.companies c WHERE c.id = app.current_company_id()), false)
  $$;

-- The company of the call. Raises unless the switch is on and the caller holds the right. Never for an AI: neither a
-- connector device nor a call Mosaid IA makes for the user (_payroll_ai_channel, 0950, tells both).
CREATE FUNCTION app._team_chat_require(p_code text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission(p_code);
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app.team_chat_on() THEN
      RAISE EXCEPTION 'team_chat_off';
    END IF;
    RETURN app.current_company_id();
  END
  $$;

-- The people who may write to each other: active, not a shop account, holding team_chat.use (the owner holds every code).
CREATE FUNCTION app._team_chat_users() RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = app.current_company_id() AND m.active AND u.active AND NOT u.is_shop_account AND r.active
       AND (r.is_owner OR EXISTS (SELECT 1 FROM public.role_permissions p
                                   WHERE p.company_id = r.company_id AND p.role_id = r.id AND p.permission_code = 'team_chat.use'))
  $$;

-- The caller's own seat in a chat; not_found when he has none.
CREATE FUNCTION app._team_chat_seat(p_chat uuid) RETURNS public.team_chat_members
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    s public.team_chat_members;
  BEGIN
    SELECT * INTO s FROM public.team_chat_members m
     WHERE m.company_id = app.current_company_id() AND m.chat_id = p_chat AND m.user_id = app.current_user_id() AND m.left_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN s;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Switch, state, people
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.set_company_team_chat(p_on boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_on IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET team_chat = p_on WHERE id = app.current_company_id() AND team_chat IS DISTINCT FROM p_on;
    RETURN p_on;
  END
  $$;

-- What the bar and the open screen ask again and again: how many unread, and two marks that move only when something changed.
CREATE FUNCTION app.team_chat_state(p_chat uuid)
  RETURNS TABLE (enabled boolean, unread bigint, list_mark text, chat_mark text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
  BEGIN
    PERFORM app.require_permission('team_chat.use');
    IF app._payroll_ai_channel() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT app.team_chat_on() THEN
      RETURN QUERY SELECT false, 0::bigint, ''::text, NULL::text;
      RETURN;
    END IF;
    RETURN QUERY
      SELECT true,
             coalesce(sum((SELECT count(*) FROM public.team_chat_messages x
                            WHERE x.chat_id = m.chat_id AND x.seq > m.last_read_seq AND x.author_user_id <> u AND x.deleted_at IS NULL)), 0)::bigint,
             concat_ws('.', count(*), coalesce(sum(t.version), 0), coalesce(sum(m.last_read_seq), 0)),
             max(t.version::text) FILTER (WHERE t.id = p_chat)
        FROM public.team_chat_members m
        JOIN public.team_chats t ON t.company_id = m.company_id AND t.id = m.chat_id
       WHERE m.company_id = c AND m.user_id = u AND m.left_at IS NULL;
  END
  $$;

CREATE FUNCTION app.team_chat_people(p_q text)
  RETURNS TABLE (user_id uuid, display_name text, face_photo_path text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._team_chat_require('team_chat.use');
    RETURN QUERY
      SELECT u.id, u.display_name, u.face_photo_path
        FROM app._team_chat_users() AS x(id) JOIN public.users u ON u.id = x.id
       WHERE u.id <> app.current_user_id() AND (p_q IS NULL OR strpos(lower(u.display_name), lower(btrim(p_q))) > 0)
       ORDER BY lower(u.display_name), u.id
       LIMIT 100;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. My chats, one chat
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.team_chat_list()
  RETURNS TABLE (id uuid, kind text, title text, person_id uuid, person_name text, person_face text, members integer,
                 last_at timestamptz, last_author_id uuid, last_author_name text, last_body text, last_deleted boolean, last_files integer, unread bigint)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
  BEGIN
    RETURN QUERY
      SELECT t.id, t.kind, t.title, o.id, o.display_name, o.face_photo_path,
             (SELECT count(*)::integer FROM public.team_chat_members x WHERE x.chat_id = t.id AND x.left_at IS NULL),
             t.last_at, l.author_user_id, a.display_name,
             CASE WHEN l.deleted_at IS NULL THEN left(l.body, 140) END, l.deleted_at IS NOT NULL,
             (SELECT count(*)::integer FROM public.team_chat_files f WHERE f.message_id = l.id AND l.deleted_at IS NULL),
             (SELECT count(*) FROM public.team_chat_messages x
               WHERE x.chat_id = t.id AND x.seq > m.last_read_seq AND x.author_user_id <> u AND x.deleted_at IS NULL)
        FROM public.team_chat_members m
        JOIN public.team_chats t ON t.company_id = m.company_id AND t.id = m.chat_id
        LEFT JOIN public.users o ON t.kind = 'direct' AND o.id = CASE WHEN t.person_a = u THEN t.person_b ELSE t.person_a END
        LEFT JOIN LATERAL (SELECT x.* FROM public.team_chat_messages x
                            WHERE x.chat_id = t.id AND x.seq > m.joined_seq ORDER BY x.seq DESC LIMIT 1) l ON true
        LEFT JOIN public.users a ON a.id = l.author_user_id
       WHERE m.company_id = c AND m.user_id = u AND m.left_at IS NULL
         -- a one-to-one chat opened by the other person and still empty is not shown
         AND (t.last_seq > 0 OR t.kind = 'group' OR t.created_by = u)
       ORDER BY t.last_at DESC, t.id
       LIMIT 200;
  END
  $$;

CREATE FUNCTION app._team_chat_people_of(p_chat uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(jsonb_agg(jsonb_build_object('userId', u.id, 'displayName', u.display_name, 'facePhotoPath', u.face_photo_path)
                              ORDER BY lower(u.display_name), u.id), '[]'::jsonb)
      FROM public.team_chat_members m JOIN public.users u ON u.id = m.user_id
     WHERE m.company_id = app.current_company_id() AND m.chat_id = p_chat AND m.left_at IS NULL
  $$;

-- Who runs a group: the person written on it while still in the office staff; when gone, the oldest seat still there.
CREATE FUNCTION app._team_chat_admin(p_chat uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.user_id
      FROM public.team_chats t
      JOIN public.team_chat_members m ON m.company_id = t.company_id AND m.chat_id = t.id AND m.left_at IS NULL
     WHERE t.company_id = app.current_company_id() AND t.id = p_chat AND t.kind = 'group'
       AND m.user_id IN (SELECT app._team_chat_users())
     ORDER BY m.user_id IS DISTINCT FROM t.admin_user_id, m.joined_at, m.user_id
     LIMIT 1
  $$;

CREATE FUNCTION app.team_chat_get(p_chat uuid)
  RETURNS TABLE (id uuid, kind text, title text, person_id uuid, admin_user_id uuid, people jsonb, can_write boolean, version text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
  BEGIN
    PERFORM app._team_chat_seat(p_chat);
    RETURN QUERY
      SELECT t.id, t.kind, t.title, CASE WHEN t.person_a = u THEN t.person_b ELSE t.person_a END, app._team_chat_admin(t.id),
             app._team_chat_people_of(t.id),
             t.kind = 'group' OR CASE WHEN t.person_a = u THEN t.person_b ELSE t.person_a END IN (SELECT app._team_chat_users()),
             t.version::text
        FROM public.team_chats t WHERE t.company_id = c AND t.id = p_chat;
  END
  $$;

-- Newest first, below p_before; more: an older one is there. p_monitor: the text of a deleted message too.
CREATE FUNCTION app._team_chat_page(p_chat uuid, p_from bigint, p_before bigint, p_limit integer, p_monitor boolean)
  RETURNS TABLE (id uuid, seq bigint, author_id uuid, author_name text, author_face text, body text, at timestamptz, deleted boolean, files jsonb, more boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT x.id, x.seq, u.id, u.display_name, u.face_photo_path,
           CASE WHEN p_monitor OR x.deleted_at IS NULL THEN x.body END, x.created_at, x.deleted_at IS NOT NULL,
           CASE WHEN p_monitor OR x.deleted_at IS NULL THEN
             (SELECT coalesce(jsonb_agg(jsonb_build_object('fileId', f.file_id, 'name', f.name, 'mime', g.mime, 'bytes', g.bytes) ORDER BY f.position), '[]'::jsonb)
                FROM public.team_chat_files f JOIN public.files g ON g.company_id = f.company_id AND g.id = f.file_id
               WHERE f.message_id = x.id)
           ELSE '[]'::jsonb END,
           EXISTS (SELECT 1 FROM public.team_chat_messages o WHERE o.chat_id = p_chat AND o.seq > p_from AND o.seq < x.seq)
      FROM public.team_chat_messages x JOIN public.users u ON u.id = x.author_user_id
     WHERE x.company_id = app.current_company_id() AND x.chat_id = p_chat AND x.seq > p_from AND (p_before IS NULL OR x.seq < p_before)
     ORDER BY x.seq DESC
     LIMIT least(greatest(p_limit, 1), 100)
  $$;

CREATE FUNCTION app.team_chat_thread(p_chat uuid, p_before bigint, p_limit integer)
  RETURNS TABLE (id uuid, seq bigint, author_id uuid, author_name text, author_face text, body text, at timestamptz, deleted boolean, files jsonb, more boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    s public.team_chat_members;
  BEGIN
    PERFORM app._team_chat_require('team_chat.use');
    s := app._team_chat_seat(p_chat);
    RETURN QUERY SELECT * FROM app._team_chat_page(p_chat, s.joined_seq, p_before, p_limit, false);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Write
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.team_chat_open(p_person uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
    v uuid;
  BEGIN
    IF p_person IS NULL OR p_person = u THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT t.id INTO v FROM public.team_chats t WHERE t.company_id = c AND t.person_a = least(u, p_person) AND t.person_b = greatest(u, p_person);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF p_person NOT IN (SELECT app._team_chat_users()) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    INSERT INTO public.team_chats (company_id, kind, person_a, person_b, created_by)
      VALUES (c, 'direct', least(u, p_person), greatest(u, p_person), u)
      ON CONFLICT (company_id, person_a, person_b) DO NOTHING RETURNING id INTO v;
    IF v IS NULL THEN   -- the other person opened it at the same moment
      SELECT t.id INTO STRICT v FROM public.team_chats t WHERE t.company_id = c AND t.person_a = least(u, p_person) AND t.person_b = greatest(u, p_person);
      RETURN v;
    END IF;
    INSERT INTO public.team_chat_members (company_id, chat_id, user_id, added_by) VALUES (c, v, u, u), (c, v, p_person, u);
    RETURN v;
  END
  $$;

CREATE FUNCTION app._team_chat_seat_people(p_chat uuid, p_people uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_seq bigint;
  BEGIN
    IF p_people IS NULL OR array_position(p_people, NULL) IS NOT NULL OR cardinality(p_people) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(p_people) AS p(id) WHERE p.id NOT IN (SELECT app._team_chat_users())) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT t.last_seq INTO v_seq FROM public.team_chats t WHERE t.company_id = c AND t.id = p_chat;
    INSERT INTO public.team_chat_members AS m (company_id, chat_id, user_id, added_by, joined_seq, last_read_seq)
      SELECT DISTINCT c, p_chat, p.id, app.current_user_id(), v_seq, v_seq FROM unnest(p_people) AS p(id)
      -- somebody who left and comes back reads from now on
      ON CONFLICT (chat_id, user_id) DO UPDATE
        SET left_at = NULL, joined_at = now(), joined_seq = excluded.joined_seq, last_read_seq = excluded.last_read_seq, added_by = excluded.added_by
        WHERE m.left_at IS NOT NULL;
    IF (SELECT count(*) FROM public.team_chat_members m WHERE m.chat_id = p_chat AND m.left_at IS NULL) > 100 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
  END
  $$;

CREATE FUNCTION app.team_chat_group_create(p_event uuid, p_title text, p_people uuid[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
    v uuid;
  BEGIN
    IF p_event IS NULL OR p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.team_chats (company_id, kind, title, admin_user_id, created_by, client_event_id)
      VALUES (c, 'group', btrim(p_title), u, u, p_event)
      ON CONFLICT (company_id, created_by, client_event_id) DO NOTHING RETURNING id INTO v;
    IF v IS NULL THEN   -- the same press sent twice
      SELECT t.id INTO STRICT v FROM public.team_chats t WHERE t.company_id = c AND t.created_by = u AND t.client_event_id = p_event;
      RETURN v;
    END IF;
    PERFORM app._team_chat_seat_people(v, array_append(array_remove(p_people, u), u));
    RETURN v;
  END
  $$;

-- The group's row, locked. p_admin: only the person who runs the group.
CREATE FUNCTION app._team_chat_group(p_chat uuid, p_admin boolean) RETURNS public.team_chats
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.team_chats;
  BEGIN
    PERFORM app._team_chat_require('team_chat.use');
    SELECT * INTO t FROM public.team_chats x WHERE x.company_id = app.current_company_id() AND x.id = p_chat FOR UPDATE;
    PERFORM app._team_chat_seat(p_chat);
    IF t.kind <> 'group' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_admin AND app._team_chat_admin(p_chat) IS DISTINCT FROM app.current_user_id() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN t;
  END
  $$;

CREATE FUNCTION app.team_chat_group_rename(p_chat uuid, p_title text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._team_chat_group(p_chat, true);
    IF p_title IS NULL OR length(btrim(p_title)) NOT BETWEEN 1 AND 80 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.team_chats SET title = btrim(p_title), version = version + 1 WHERE id = p_chat;
  END
  $$;

CREATE FUNCTION app.team_chat_group_add(p_chat uuid, p_people uuid[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._team_chat_group(p_chat, true);
    PERFORM app._team_chat_seat_people(p_chat, p_people);
    UPDATE public.team_chats SET version = version + 1 WHERE id = p_chat;
  END
  $$;

-- The person who runs the group takes somebody out; anybody takes himself out (then the oldest seat runs the group).
CREATE FUNCTION app.team_chat_group_remove(p_chat uuid, p_person uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.team_chats;
  BEGIN
    t := app._team_chat_group(p_chat, p_person IS DISTINCT FROM app.current_user_id());
    UPDATE public.team_chat_members SET left_at = now() WHERE chat_id = p_chat AND user_id = p_person AND left_at IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE public.team_chats
       SET version = version + 1,
           admin_user_id = CASE WHEN t.admin_user_id = p_person
                                THEN (SELECT m.user_id FROM public.team_chat_members m WHERE m.chat_id = p_chat AND m.left_at IS NULL
                                       ORDER BY m.joined_at, m.user_id LIMIT 1)
                                ELSE admin_user_id END
     WHERE id = p_chat;
  END
  $$;

CREATE FUNCTION app.team_chat_send(p_chat uuid, p_event uuid, p_body text, p_files uuid[], p_names text[]) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    u uuid := app.current_user_id();
    v_body text := btrim(coalesce(p_body, ''), E' \t\r\n');
    v_n integer := coalesce(cardinality(p_files), 0);
    v_seq bigint;
    v uuid;
    m public.team_chat_messages;
    t public.team_chats;
  BEGIN
    PERFORM app._team_chat_seat(p_chat);
    IF p_event IS NULL OR length(v_body) > 4000 OR (v_body = '' AND v_n = 0) OR v_n > 10 OR v_n <> coalesce(cardinality(p_names), 0) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- the lock that puts the messages of a chat in one order; the seat is read again under it (taken out meanwhile)
    SELECT * INTO t FROM public.team_chats x WHERE x.company_id = c AND x.id = p_chat FOR UPDATE;
    PERFORM app._team_chat_seat(p_chat);
    SELECT * INTO m FROM public.team_chat_messages x WHERE x.company_id = c AND x.author_user_id = u AND x.client_event_id = p_event;
    IF FOUND THEN   -- sent again after a lost answer
      IF m.chat_id <> p_chat OR m.body <> v_body THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
      RETURN m.id;
    END IF;
    IF t.kind = 'direct' AND (CASE WHEN t.person_a = u THEN t.person_b ELSE t.person_a END) NOT IN (SELECT app._team_chat_users()) THEN
      RAISE EXCEPTION 'team_chat_person_gone';
    END IF;
    v_seq := t.last_seq + 1;
    INSERT INTO public.team_chat_messages (company_id, chat_id, seq, author_user_id, body, client_event_id)
      VALUES (c, p_chat, v_seq, u, v_body, p_event) RETURNING id INTO v;
    IF v_n > 0 THEN
      INSERT INTO public.team_chat_files (file_id, company_id, message_id, position, name)
        SELECT f.id, c, v, x.n::smallint, left(coalesce(nullif(btrim(x.name), ''), 'fichier'), 200)
          FROM unnest(p_files, p_names) WITH ORDINALITY AS x(id, name, n)
          JOIN public.files f ON f.company_id = c AND f.id = x.id AND f.kind = 'chat' AND f.created_by = u
         WHERE NOT EXISTS (SELECT 1 FROM public.team_chat_files y WHERE y.file_id = f.id);
      IF (SELECT count(*) FROM public.team_chat_files y WHERE y.message_id = v) <> v_n THEN
        RAISE EXCEPTION 'invalid_event';
      END IF;
    END IF;
    UPDATE public.team_chats SET last_seq = v_seq, last_at = now(), version = version + 1 WHERE id = p_chat;
    UPDATE public.team_chat_members SET last_read_seq = v_seq WHERE chat_id = p_chat AND user_id = u;
    RETURN v;
  END
  $$;

CREATE FUNCTION app.team_chat_delete(p_message uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
    m public.team_chat_messages;
  BEGIN
    SELECT * INTO m FROM public.team_chat_messages x WHERE x.company_id = c AND x.id = p_message;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._team_chat_seat(m.chat_id);
    IF m.author_user_id <> app.current_user_id() OR m.created_at < now() - interval '24 hours' THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM 1 FROM public.team_chats t WHERE t.id = m.chat_id FOR UPDATE;
    UPDATE public.team_chat_messages SET deleted_at = now() WHERE id = p_message AND deleted_at IS NULL;
    IF FOUND THEN
      UPDATE public.team_chats SET version = version + 1 WHERE id = m.chat_id;
    END IF;
  END
  $$;

CREATE FUNCTION app.team_chat_read(p_chat uuid, p_seq bigint) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._team_chat_require('team_chat.use');
    PERFORM app._team_chat_seat(p_chat);
    UPDATE public.team_chat_members m
       SET last_read_seq = least(p_seq, (SELECT t.last_seq FROM public.team_chats t WHERE t.id = p_chat))
     WHERE m.chat_id = p_chat AND m.user_id = app.current_user_id() AND m.last_read_seq < p_seq;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Monitoring (team_chat.monitor): the list says who talks with whom, never a word; opening a chat is logged
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.team_chat_monitor_list(p_q text, p_limit integer)
  RETURNS TABLE (id uuid, kind text, title text, people jsonb, messages bigint, last_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.monitor');
  BEGIN
    RETURN QUERY
      SELECT t.id, t.kind, t.title, app._team_chat_people_of(t.id), t.last_seq, t.last_at
        FROM public.team_chats t
       WHERE t.company_id = c AND t.last_seq > 0
         AND (p_q IS NULL OR strpos(lower(coalesce(t.title, '')), lower(btrim(p_q))) > 0
              OR EXISTS (SELECT 1 FROM public.team_chat_members m JOIN public.users u ON u.id = m.user_id
                          WHERE m.chat_id = t.id AND strpos(lower(u.display_name), lower(btrim(p_q))) > 0))
       ORDER BY t.last_at DESC, t.id
       LIMIT least(greatest(p_limit, 1), 201);
  END
  $$;

CREATE FUNCTION app.team_chat_monitor_thread(p_chat uuid, p_before bigint, p_limit integer)
  RETURNS TABLE (id uuid, seq bigint, author_id uuid, author_name text, author_face text, body text, at timestamptz, deleted boolean, files jsonb, more boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.monitor');
    u uuid := app.current_user_id();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.team_chats t WHERE t.company_id = c AND t.id = p_chat) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- one line per look: the older pages of the same look (10 minutes) add none
    INSERT INTO public.team_chat_monitor_log (company_id, chat_id, viewer_user_id)
      SELECT c, p_chat, u
       WHERE NOT EXISTS (SELECT 1 FROM public.team_chat_monitor_log l
                          WHERE l.company_id = c AND l.chat_id = p_chat AND l.viewer_user_id = u AND l.at > now() - interval '10 minutes');
    RETURN QUERY SELECT * FROM app._team_chat_page(p_chat, 0, p_before, p_limit, true);
  END
  $$;

CREATE FUNCTION app.team_chat_monitor_log(p_limit integer)
  RETURNS TABLE (id uuid, at timestamptz, viewer_name text, chat_id uuid, kind text, title text, people jsonb)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.monitor');
  BEGIN
    RETURN QUERY
      SELECT l.id, l.at, u.display_name, t.id, t.kind, t.title, app._team_chat_people_of(t.id)
        FROM public.team_chat_monitor_log l
        JOIN public.team_chats t ON t.company_id = l.company_id AND t.id = l.chat_id
        JOIN public.users u ON u.id = l.viewer_user_id
       WHERE l.company_id = c
       ORDER BY l.at DESC, l.id
       LIMIT least(greatest(p_limit, 1), 200);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Files: kind 'chat', a photo or a PDF, encrypted at rest like the inbox (0115)
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.files DROP CONSTRAINT files_kind_check;
ALTER TABLE public.files ADD CONSTRAINT files_kind_check
  CHECK (kind IN ('catalog', 'material', 'document', 'drive', 'face', 'inbox', 'stock_destruction', 'chat'));
ALTER TABLE public.files DROP CONSTRAINT files_check;
ALTER TABLE public.files ADD CONSTRAINT files_check
  CHECK (mime <> 'application/pdf' OR kind IN ('document', 'drive', 'inbox', 'stock_destruction', 'chat'));
ALTER TABLE public.files ADD CONSTRAINT files_chat_encrypted CHECK (kind <> 'chat' OR enc = 'aesgcm-v1');

-- Mine and not sent yet; or in a message I can read; or I monitor and my look at that chat is in the log since less than
-- an hour (the address of a photo kept from an old look opens nothing without a new line).
CREATE FUNCTION app._team_chat_file_visible(p_file uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT app.has_permission('team_chat.use') AND app.team_chat_on() AND NOT app._payroll_ai_channel() AND (
      EXISTS (SELECT 1 FROM public.team_chat_files f
                JOIN public.team_chat_messages x ON x.company_id = f.company_id AND x.id = f.message_id
               WHERE f.company_id = app.current_company_id() AND f.file_id = p_file
                 AND ((app.has_permission('team_chat.monitor')
                          AND EXISTS (SELECT 1 FROM public.team_chat_monitor_log l
                                       WHERE l.company_id = f.company_id AND l.chat_id = x.chat_id AND l.viewer_user_id = app.current_user_id()
                                         AND l.at > now() - interval '1 hour'))
                      OR (x.deleted_at IS NULL
                          AND EXISTS (SELECT 1 FROM public.team_chat_members m
                                       WHERE m.chat_id = x.chat_id AND m.user_id = app.current_user_id() AND m.left_at IS NULL AND x.seq > m.joined_seq))))
      OR EXISTS (SELECT 1 FROM public.files g
                  WHERE g.company_id = app.current_company_id() AND g.id = p_file AND g.kind = 'chat' AND g.created_by = app.current_user_id()
                    AND NOT EXISTS (SELECT 1 FROM public.team_chat_files f WHERE f.file_id = g.id)))
  $$;

CREATE POLICY files_team_chat_select ON public.files FOR SELECT TO app_user
  USING (kind = 'chat' AND company_id = (SELECT app.current_company_id()) AND app._team_chat_file_visible(id));

CREATE FUNCTION app.team_chat_upload_key(p_candidate_id uuid, p_candidate_wrapped text)
  RETURNS TABLE (key_id uuid, wrapped_key text, company_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
  BEGIN
    IF p_candidate_id IS NULL OR p_candidate_wrapped IS NULL
       OR p_candidate_wrapped !~ '^[A-Za-z0-9_-]{1,32}:[A-Za-z0-9+/]{40,200}={0,2}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    INSERT INTO public.company_file_keys (id, company_id, wrapped_key) VALUES (p_candidate_id, c, p_candidate_wrapped)
      ON CONFLICT (company_id) WHERE retired_at IS NULL DO NOTHING;
    RETURN QUERY SELECT k.id, k.wrapped_key, k.company_id FROM public.company_file_keys k WHERE k.company_id = c AND k.retired_at IS NULL;
  END
  $$;

-- 0115's register_inbox_file for a chat: the same daily caps, under the same lock.
CREATE FUNCTION app.register_team_chat_file(p_id uuid, p_mime text, p_bytes integer, p_sha256 text, p_key_id uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app._team_chat_require('team_chat.use');
    f public.files%ROWTYPE;
    v_n integer;
    v_total bigint;
    v_un integer;
    v_utotal bigint;
  BEGIN
    IF p_id IS NULL OR p_mime IS NULL OR p_mime NOT IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')
       OR p_bytes IS NULL OR p_bytes < 1 OR p_bytes > 5242880 OR p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-f]{64}$'
       OR p_key_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.company_file_keys k WHERE k.company_id = v_company AND k.id = p_key_id AND k.retired_at IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    IF NOT FOUND THEN
      PERFORM pg_advisory_xact_lock(hashtext('files_quota'), hashtext(v_company::text));
      SELECT count(*)::integer, coalesce(sum(x.bytes), 0)::bigint,
             (count(*) FILTER (WHERE x.created_by = app.current_user_id()))::integer,
             coalesce(sum(x.bytes) FILTER (WHERE x.created_by = app.current_user_id()), 0)::bigint
        INTO v_n, v_total, v_un, v_utotal
        FROM public.files x
       WHERE x.company_id = v_company AND x.created_at > now() - interval '24 hours' AND x.kind <> 'drive';
      IF v_n >= 500 OR v_total + p_bytes > 1073741824 OR v_un >= 100 OR v_utotal + p_bytes > 209715200 THEN
        RAISE EXCEPTION 'quota_exceeded';
      END IF;
      INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by, enc, key_id)
        VALUES (p_id, v_company, 'chat', p_mime, p_bytes, p_sha256, app.current_user_id(), 'aesgcm-v1', p_key_id)
        ON CONFLICT (id) DO NOTHING;
      IF FOUND THEN
        RETURN p_id;
      END IF;
      SELECT * INTO f FROM public.files x WHERE x.id = p_id;
    END IF;
    IF f.company_id IS DISTINCT FROM v_company OR f.created_by IS DISTINCT FROM app.current_user_id() OR f.kind <> 'chat'
       OR f.mime <> p_mime OR f.bytes <> p_bytes OR f.sha256 <> p_sha256 OR f.key_id IS DISTINCT FROM p_key_id THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN p_id;
  END
  $$;

CREATE FUNCTION app.team_chat_open_file(p_file uuid) RETURNS TABLE (key_id uuid, wrapped_key text, name text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c uuid := app._team_chat_require('team_chat.use');
  BEGIN
    IF NOT app._team_chat_file_visible(p_file) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN QUERY
      SELECT k.id, k.wrapped_key, coalesce((SELECT t.name FROM public.team_chat_files t WHERE t.company_id = c AND t.file_id = f.id), 'fichier')
        FROM public.files f JOIN public.company_file_keys k ON k.company_id = f.company_id AND k.id = f.key_id
       WHERE f.company_id = c AND f.id = p_file AND f.kind = 'chat';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Grants: the app calls the functions without a leading underscore
-- ---------------------------------------------------------------------------------------------

DO $grants$
DECLARE
  f record;
BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'app' AND (p.proname LIKE 'team\_chat\_%' OR p.proname LIKE '\_team\_chat\_%'
               OR p.proname IN ('set_company_team_chat', 'register_team_chat_file', 'tg_team_chat_log_guard')) LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f.sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.sig);
    -- the one internal function the files policy runs as the caller
    IF (f.proname NOT LIKE '\_%' AND f.proname NOT LIKE 'tg\_%') OR f.proname = '_team_chat_file_visible' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_user', f.sig);
    END IF;
  END LOOP;
END $grants$;
