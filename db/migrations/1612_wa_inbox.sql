-- 1612: the WhatsApp inbox of the Mosaid back office (Ali, 2026-12-23): the messages exchanged on Mosaid's own WhatsApp
-- number, read and answered from the admin site. New objects only; no existing function is restated.
-- REVIEW STOP: personal data (names, numbers, messages, files), an outbound queue, a deletion for good.
--
-- 1. Tables (schema staff, the rules of 0205: owner app_owner, RLS enabled + forced, one policy TO app_owner, no
--    privilege for anyone):
--      staff.wa_conversations  one row per WhatsApp contact: a phone, a WhatsApp user ID, or both
--      staff.wa_messages       every message, in / bot / staff. body carries a short CODE for two kinds:
--                              company_document -> 'passed' | 'capture_off' | 'not_kept'; other -> 'number_changed' | NULL
--      staff.wa_media          the file of a photo, document or voice note. The bytes live in the database: the admin
--                              program has neither a volume nor a file key.
-- 2. The customer API (app_auth) writes through auth.wa_*: it receives, downloads the files and sends the answers.
--    The admin program (app_staff) reads and QUEUES an answer through staff.wa_*; it never sends (model: the 1380 outbox).
-- 3. ONE lock (staff._wa_lock) is taken first by every function that writes here: two webhooks for one new sender, a
--    merge, a cap and a claim never race, and created_at (clock_timestamp() under the lock) follows the commit order, so
--    "read up to this message" never covers a message that was not on the screen.
-- 4. An answer leaves at most once: claimed (sending) -> sent | failed | unknown. A claim older than 2 minutes is closed as
--    unknown (it may have left) and nothing sends it again by itself.
-- 5. Who a conversation is: the newest information wins, by Meta's own time, whatever the order of arrival (_wa_set_phone).
--    A row remembers when its phone was learned, and one step back (the phone and the IDs it had before).
--    That is the display: which thread a message lands in. An answer belongs to ONE incoming message (answers_id) and goes only
--    to the address that message came from (_wa_reply_to), and to nobody once a later notice or another thread shows that this number is no longer his.
-- 6. A photo sent before its number was linked to a company was sent to Mosaid's team: it stays in the inbox.
-- 7. app.purge_wa_inbox: files 90 days, messages 12 months, then the empty conversations; those that hold only a change of number,
--    30 days (admin login, nightly CLI).
-- Every time comes from the database clock; Meta's time of a message is kept in "at", never later than now.

-- ---------------------------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE staff.wa_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164      text UNIQUE CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  wa_user_id      text UNIQUE CHECK (wa_user_id ~ '^[A-Z]{2}\.[A-Za-z0-9._-]{1,140}$'),
  profile_name    text CHECK (length(profile_name) BETWEEN 1 AND 120),
  last_message_at timestamptz NOT NULL,
  read_at         timestamptz,
  waiting_at      timestamptz,   -- created_at of the last message that waits for a reader: unread = later than read_at
  alerted_at      timestamptz,
  bot_paused      boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp(),
  identity_at     timestamptz,   -- Meta's time of the newest message or change that told the phone (or that there is none now)
  phone_since     timestamptz,   -- the phone came with a change of number at that time: before it, it was someone else's
  old_phone       text,          -- the phone before, or one that had already passed to someone else...
  old_phone_at    timestamptz,   -- ...and the last time it is known to have been this contact's
  old_user_ids    text[] NOT NULL DEFAULT '{}'
);
CREATE INDEX wa_conversations_last_idx ON staff.wa_conversations (last_message_at DESC, id);
CREATE INDEX wa_conversations_old_phone_idx ON staff.wa_conversations (old_phone) WHERE old_phone IS NOT NULL;
CREATE INDEX wa_conversations_old_ids_idx ON staff.wa_conversations USING gin (old_user_ids);

CREATE TABLE staff.wa_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id     uuid NOT NULL REFERENCES staff.wa_conversations (id) ON DELETE CASCADE,
  direction           text NOT NULL CHECK (direction IN ('in', 'bot', 'staff')),
  kind                text NOT NULL CHECK (kind IN ('text', 'button', 'image', 'document', 'audio', 'video', 'sticker',
                                                    'location', 'contacts', 'reaction', 'company_document', 'other')),
  body                text CHECK (length(body) <= 4096),
  provider_message_id text UNIQUE CHECK (length(provider_message_id) BETWEEN 1 AND 256),
  status              text CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'unknown')),
  error_code          text CHECK (error_code ~ '^[a-z0-9_]{1,40}$'),
  staff_id            uuid REFERENCES staff.staff_users (id),
  at                  timestamptz NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT clock_timestamp(),
  claimed_at          timestamptz,
  -- who, as Meta gave it, never rewritten: the sender of a message; the OLD phone and ID of a 'number_changed' line, and in
  -- to_* its new ones (the ID that did not change stands in to_user_id only)
  from_phone          text,
  from_user_id        text,
  to_phone            text,
  to_user_id          text,
  answers_id          uuid REFERENCES staff.wa_messages (id) ON DELETE SET NULL,   -- the incoming message an answer (bot, staff) is for
  CHECK (direction <> 'in' OR answers_id IS NULL),
  CHECK (direction = 'in' OR num_nonnulls(from_phone, from_user_id, to_phone, to_user_id) = 0),
  CHECK ((direction = 'in') = (status IS NULL)),
  CHECK ((direction = 'staff') = (staff_id IS NOT NULL)),
  CHECK (kind <> 'company_document' OR (direction = 'in' AND body IN ('passed', 'capture_off', 'not_kept'))),
  CHECK (kind <> 'other' OR body IS NULL OR body = 'number_changed')
);
CREATE INDEX wa_messages_thread_idx ON staff.wa_messages (conversation_id, at DESC, created_at DESC, id DESC);
CREATE INDEX wa_messages_in_idx ON staff.wa_messages (conversation_id, created_at) WHERE direction = 'in';
CREATE INDEX wa_messages_out_idx ON staff.wa_messages (created_at) WHERE status IN ('queued', 'sending');
CREATE INDEX wa_messages_from_idx ON staff.wa_messages (from_phone, at) WHERE from_phone IS NOT NULL;
CREATE INDEX wa_messages_answers_idx ON staff.wa_messages (answers_id) WHERE answers_id IS NOT NULL;
CREATE INDEX wa_messages_notice_idx ON staff.wa_messages (at) WHERE kind = 'other' AND body = 'number_changed';
CREATE INDEX wa_messages_created_idx ON staff.wa_messages (created_at);

CREATE TABLE staff.wa_media (
  message_id        uuid PRIMARY KEY REFERENCES staff.wa_messages (id) ON DELETE CASCADE,
  provider_media_id text CHECK (length(provider_media_id) BETWEEN 1 AND 256),
  file_name         text CHECK (length(file_name) BETWEEN 1 AND 200),
  mime              text CHECK (mime IN ('image/jpeg', 'image/png', 'image/webp', 'application/pdf',
                                         'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/amr')),
  bytes             integer CHECK (bytes BETWEEN 1 AND 5242880),
  sha256            text CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  data              bytea,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'stored', 'refused', 'failed', 'expired')),
  reason            text CHECK (reason IN ('type', 'too_big', 'virus', 'gone', 'limit', 'unavailable')),
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 8),
  next_attempt_at   timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'stored') = (data IS NOT NULL)),
  CHECK (status <> 'stored' OR (mime IS NOT NULL AND bytes = octet_length(data) AND sha256 IS NOT NULL)),
  CHECK ((status IN ('refused', 'failed')) = (reason IS NOT NULL))
);
-- a photo or a voice note is already compressed: no second compression, and reading a part stays cheap
ALTER TABLE staff.wa_media ALTER COLUMN data SET STORAGE EXTERNAL;
CREATE INDEX wa_media_due_idx ON staff.wa_media (next_attempt_at) WHERE status = 'pending';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['wa_conversations', 'wa_messages', 'wa_media'] LOOP
    EXECUTE format('ALTER TABLE staff.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE staff.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE staff.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON staff.%I FOR ALL TO app_owner USING (true) WITH CHECK (true)', t || '_owner', t);
    EXECUTE format('REVOKE ALL ON staff.%I FROM PUBLIC', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Internal helpers (no EXECUTE for anyone but their owner)
-- ---------------------------------------------------------------------------------------------

-- The one lock of this feature, held to the end of the transaction (header, item 3).
CREATE FUNCTION staff._wa_lock() RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT pg_advisory_xact_lock(hashtextextended('wa_inbox', 1612))
  $$;

-- One line of someone else's text (a WhatsApp name, a file name): no control or direction character, at most p_max long,
-- NULL when nothing visible is left.
CREATE FUNCTION staff._wa_line(p text, p_max integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT CASE WHEN staff._visible_length(x.v) > 0 THEN x.v END
      FROM (SELECT btrim(left(btrim(regexp_replace(p, '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]', '', 'g')), p_max)) AS v) x
  $$;

-- A message that waits for a reader: incoming, not a reaction, not a document that went to the company's own inbox, not the
-- "changed number" line.
CREATE FUNCTION staff._wa_waits(p_direction text, p_kind text, p_body text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$
    SELECT p_direction = 'in' AND p_kind <> 'reaction'
       AND NOT (p_kind = 'company_document' AND p_body = 'passed')
       AND NOT (p_kind = 'other' AND p_body IS NOT DISTINCT FROM 'number_changed')
  $$;

-- Does a conversation wait for a reader? From its own row, without reading its messages.
CREATE FUNCTION staff._wa_is_unread(p_waiting_at timestamptz, p_read_at timestamptz) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$ SELECT coalesce(p_waiting_at > coalesce(p_read_at, '-infinity'::timestamptz), false) $$;

CREATE FUNCTION staff._wa_unread(p_conversation uuid, p_read_at timestamptz) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT count(*)::integer FROM staff.wa_messages m
     WHERE m.conversation_id = p_conversation AND m.direction = 'in'
       AND m.created_at > coalesce(p_read_at, '-infinity'::timestamptz)
       AND staff._wa_waits(m.direction, m.kind, m.body)
  $$;

-- The companies of a phone: its verified WhatsApp link (1581) first, else the login phone of an account. [{id, name}]
CREATE FUNCTION staff._wa_companies(p_phone text) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    r jsonb;
  BEGIN
    IF p_phone IS NULL THEN
      RETURN '[]'::jsonb;
    END IF;
    SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name, c.id) INTO r
      FROM auth.whatsapp_resolve_sender(p_phone) s JOIN public.companies c ON c.id = s.company_id;
    IF r IS NULL THEN
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name) ORDER BY c.name, c.id) INTO r
        FROM auth.credentials k
        JOIN public.users u ON u.id = k.user_id AND u.active
        JOIN public.memberships m ON m.user_id = k.user_id AND m.active
        JOIN public.companies c ON c.id = m.company_id
       WHERE k.phone_e164 = p_phone;
    END IF;
    RETURN coalesce(r, '[]'::jsonb);
  END
  $$;

-- Photos and documents already kept in a conversation whose phone turns out to be a customer's verified link: they become
-- company documents ('not_kept': they did not reach the company's inbox), without caption, name or file. p_message = this one
-- only. true = the phone is such a link.
CREATE FUNCTION staff._wa_company_files(p_conversation uuid, p_message uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM staff.wa_conversations c, LATERAL auth.whatsapp_resolve_sender(c.phone_e164) s WHERE c.id = p_conversation) THEN
      RETURN false;
    END IF;
    WITH changed AS (
      UPDATE staff.wa_messages m SET kind = 'company_document', body = 'not_kept'
       WHERE m.conversation_id = p_conversation AND m.kind IN ('image', 'document') AND (p_message IS NULL OR m.id = p_message)
       RETURNING m.id)
    DELETE FROM staff.wa_media f USING changed x WHERE f.message_id = x.id;
    RETURN true;
  END
  $$;

-- Two rows are one contact: p_from's messages go to p_into, p_from goes. What was unread stays unread. The phone and the ID
-- are those of the row that learned its phone last; the other ones are remembered as the ones before.
CREATE FUNCTION staff._wa_merge(p_from uuid, p_into uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    f staff.wa_conversations;
    i staff.wa_conversations;
    n staff.wa_conversations;   -- the newer of the two
    o staff.wa_conversations;
    v_from boolean;
    v_into boolean;
    v_old_phone text;
    v_old_at timestamptz;
  BEGIN
    SELECT * INTO STRICT f FROM staff.wa_conversations c WHERE c.id = p_from;
    SELECT * INTO STRICT i FROM staff.wa_conversations c WHERE c.id = p_into;
    IF coalesce(f.identity_at, '-infinity') > coalesce(i.identity_at, '-infinity') THEN
      n := f; o := i;
    ELSE
      n := i; o := f;
    END IF;
    SELECT x.p, x.t INTO v_old_phone, v_old_at
      FROM (VALUES (o.phone_e164, o.identity_at), (n.old_phone, n.old_phone_at), (o.old_phone, o.old_phone_at)) x(p, t)
     WHERE x.p IS NOT NULL AND x.p IS DISTINCT FROM n.phone_e164 ORDER BY x.t DESC LIMIT 1;
    v_from := staff._wa_is_unread(f.waiting_at, f.read_at);
    v_into := staff._wa_is_unread(i.waiting_at, i.read_at);
    UPDATE staff.wa_messages m SET conversation_id = i.id WHERE m.conversation_id = f.id;
    DELETE FROM staff.wa_conversations c WHERE c.id = f.id;
    UPDATE staff.wa_conversations c
       SET phone_e164 = n.phone_e164,
           identity_at = n.identity_at,
           phone_since = n.phone_since,
           old_phone = v_old_phone,
           old_phone_at = v_old_at,
           wa_user_id = coalesce(n.wa_user_id, o.wa_user_id),
           old_user_ids = array_remove(n.old_user_ids || o.old_user_ids || CASE WHEN n.wa_user_id <> o.wa_user_id THEN o.wa_user_id END, NULL),
           profile_name = CASE WHEN f.last_message_at > i.last_message_at THEN coalesce(f.profile_name, i.profile_name)
                               ELSE coalesce(i.profile_name, f.profile_name) END,
           last_message_at = greatest(i.last_message_at, f.last_message_at),
           read_at = CASE WHEN v_from AND v_into THEN CASE WHEN f.read_at IS NULL OR i.read_at IS NULL THEN NULL ELSE least(f.read_at, i.read_at) END
                          WHEN v_from THEN f.read_at
                          WHEN v_into THEN i.read_at
                          ELSE greatest(f.read_at, i.read_at) END,
           waiting_at = greatest(i.waiting_at, f.waiting_at),
           alerted_at = greatest(i.alerted_at, f.alerted_at),
           bot_paused = i.bot_paused OR f.bot_paused,
           created_at = least(i.created_at, f.created_at)
     WHERE c.id = i.id;
  END
  $$;

-- The one rule. At p_at, this contact had this phone (NULL: a change that does not say the new one).
--   Older than what the row knows: its phone does not move; a different one is only remembered as the one before.
--   Newer: it becomes the phone of the row, unless someone else is known to have had it later: then the row has none.
--   In both cases a row that learned the same phone earlier has lost it.
-- p_change: told by a change event (the phone was not theirs before), not by a message.
CREATE FUNCTION staff._wa_set_phone(p_conversation uuid, p_phone text, p_at timestamptz, p_change boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    c staff.wa_conversations;
    v_phone text := p_phone;
  BEGIN
    UPDATE staff.wa_conversations x
       SET phone_e164 = NULL, phone_since = NULL, old_phone = p_phone, old_phone_at = x.identity_at
     WHERE x.phone_e164 = p_phone AND x.id <> p_conversation AND x.identity_at < p_at;
    SELECT * INTO STRICT c FROM staff.wa_conversations x WHERE x.id = p_conversation;
    -- two notices of one change may carry the same time: the one without the phone takes nothing away
    IF c.identity_at > p_at OR (p_phone IS NULL AND c.identity_at = p_at) THEN
      UPDATE staff.wa_conversations x SET old_phone = p_phone, old_phone_at = p_at
       WHERE x.id = c.id AND p_phone IS DISTINCT FROM c.phone_e164 AND p_phone IS NOT NULL AND p_at > coalesce(c.old_phone_at, '-infinity');
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM staff.wa_conversations x
                WHERE x.id <> c.id AND ((x.phone_e164 = p_phone AND x.identity_at >= p_at) OR (x.old_phone = p_phone AND x.old_phone_at >= p_at))) THEN
      v_phone := NULL;
    END IF;
    UPDATE staff.wa_conversations x
       SET phone_e164 = v_phone,
           identity_at = p_at,
           phone_since = CASE WHEN v_phone = c.phone_e164 THEN c.phone_since WHEN p_change AND v_phone IS NOT NULL THEN p_at END,
           old_phone = CASE WHEN v_phone IS DISTINCT FROM p_phone THEN p_phone WHEN c.phone_e164 IS DISTINCT FROM v_phone THEN coalesce(c.phone_e164, c.old_phone) ELSE c.old_phone END,
           old_phone_at = CASE WHEN v_phone IS DISTINCT FROM p_phone THEN p_at WHEN c.phone_e164 <> v_phone OR v_phone IS NULL AND c.phone_e164 IS NOT NULL THEN c.identity_at ELSE c.old_phone_at END
     WHERE x.id = c.id;
    IF v_phone IS DISTINCT FROM c.phone_e164 THEN
      PERFORM staff._wa_company_files(c.id, NULL);
    END IF;
  END
  $$;

-- A phone / WhatsApp ID as given by the caller, or NULL when malformed.
CREATE FUNCTION staff._wa_phone(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$ SELECT CASE WHEN p ~ '^\+[1-9][0-9]{7,14}$' THEN p END $$;
CREATE FUNCTION staff._wa_user_id(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = staff, pg_catalog, pg_temp
  AS $$ SELECT CASE WHEN p ~ '^[A-Z]{2}\.[A-Za-z0-9._-]{1,140}$' THEN p END $$;

-- The message a conversation waits an answer for: the newest incoming one by Meta's time; reactions and 'number_changed' lines
-- are not messages of the person.
CREATE FUNCTION staff._wa_to_answer(p_conversation uuid) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT m.id FROM staff.wa_messages m
     WHERE m.conversation_id = p_conversation AND m.direction = 'in' AND m.kind <> 'reaction'
       AND NOT (m.kind = 'other' AND m.body IS NOT DISTINCT FROM 'number_changed')
     ORDER BY m.at DESC, m.created_at DESC, m.id DESC LIMIT 1
  $$;

-- Where the answer to a message goes: a fact of that message, never a deduction from its conversation.
--   phone    the one it came from, unless something as recent says it is not his any more: a notice with that phone (left by
--            someone, or taken by someone) or about his ID, or a message from that phone in another conversation or with another ID,
--            or a message of his, same ID, from another phone
--   user_id  the one it came from, unless a notice as recent replaces it
--   at       its time, from which WhatsApp's 24 hours count
-- One row, NULL everywhere when it is not a message of a person. Both addresses NULL: no answer until the person writes again.
CREATE FUNCTION staff._wa_reply_to(p_message uuid, OUT phone text, OUT user_id text, OUT at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    m staff.wa_messages;
  BEGIN
    SELECT x.* INTO m FROM staff.wa_messages x
     WHERE x.id = p_message AND x.direction = 'in' AND x.kind <> 'reaction'
       AND NOT (x.kind = 'other' AND x.body IS NOT DISTINCT FROM 'number_changed');
    at := m.at;
    user_id := m.from_user_id;
    phone := m.from_phone;
    IF EXISTS (SELECT 1 FROM staff.wa_messages n WHERE n.kind = 'other' AND n.body = 'number_changed' AND n.at >= m.at
                AND n.from_user_id = m.from_user_id) THEN
      user_id := NULL;
    END IF;
    IF EXISTS (SELECT 1 FROM staff.wa_messages n WHERE n.kind = 'other' AND n.body = 'number_changed' AND n.at >= m.at
                AND (m.from_phone IN (n.from_phone, n.to_phone) OR m.from_user_id IN (n.from_user_id, n.to_user_id)))
       OR EXISTS (SELECT 1 FROM staff.wa_messages n WHERE n.from_phone = m.from_phone AND n.at >= m.at AND n.id <> m.id
                   AND n.direction = 'in' AND NOT (n.kind = 'other' AND n.body IS NOT DISTINCT FROM 'number_changed')
                   AND (n.conversation_id <> m.conversation_id OR n.from_user_id IS DISTINCT FROM m.from_user_id))
       OR EXISTS (SELECT 1 FROM staff.wa_messages n WHERE n.conversation_id = m.conversation_id AND n.direction = 'in'
                   AND n.body IS DISTINCT FROM 'number_changed' AND n.at >= m.at
                   AND n.from_user_id = m.from_user_id AND n.from_phone <> m.from_phone) THEN
      phone := NULL;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Receiving (EXECUTE: app_auth, the signed webhook)
-- ---------------------------------------------------------------------------------------------

-- One incoming message. outcome: 'new', 'duplicate' (known provider id: nothing else happens), 'capped' (more than 300
-- incoming messages of this contact in 24 h: not stored), 'invalid' (nobody to attach it to).
--   p_kind          a kind of the table; anything else is stored as 'other'
--   p_no_bot        the caller knows the bot must stay silent (a masked link code)
--   p_media_id      Meta's id of the file of an image / document / audio
-- A photo or document from a phone linked and verified by a customer (1581) is a company document: it goes to the company's
-- own inbox by its own path (phone = the contact's phone when known, for that path), and here it is one line without caption, file name or file.
CREATE FUNCTION auth.wa_inbox_receive(p_provider_message_id text, p_phone text, p_user_id text, p_profile_name text,
                                      p_kind text, p_body text, p_at timestamptz, p_media_id text, p_file_name text,
                                      p_no_bot boolean)
  RETURNS TABLE (outcome text, conversation_id uuid, message_id uuid, alert boolean, known_customer boolean,
                 bot_allowed boolean, media_pending boolean, phone text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_phone text := staff._wa_phone(p_phone);
    v_uid text := staff._wa_user_id(p_user_id);
    v_from text := v_phone;
    v_name text := staff._wa_line(p_profile_name, 120);
    v_kind text := p_kind;
    v_body text := nullif(left(regexp_replace(p_body, '[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]', '', 'g'), 4096), '');
    v_now timestamptz;
    v_at timestamptz;
    c staff.wa_conversations;
    v_id uuid;
    v_msg uuid;
    v_capture boolean;
    v_waits boolean;
    v_alert boolean := false;
    v_media text;
    v_same uuid;
  BEGIN
    IF p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 1 AND 256
       OR (v_phone IS NULL AND v_uid IS NULL) THEN
      RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::uuid, false, false, false, false, v_phone;
      RETURN;
    END IF;
    PERFORM staff._wa_lock();
    v_now := clock_timestamp();
    IF EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.provider_message_id = p_provider_message_id) THEN
      RETURN QUERY SELECT 'duplicate'::text, NULL::uuid, NULL::uuid, false, false, false, false, v_phone;
      RETURN;
    END IF;
    v_at := least(coalesce(p_at, v_now), v_now);
    IF v_kind IS NULL OR v_kind NOT IN ('text', 'button', 'image', 'document', 'audio', 'video', 'sticker', 'location', 'contacts', 'reaction') THEN
      v_kind := 'other';
    END IF;

    -- whose conversation: the WhatsApp ID first (the one it has, one it had), then the phone at the time of the message
    IF v_uid IS NOT NULL THEN
      SELECT x.id INTO v_id FROM staff.wa_conversations x
       WHERE x.wa_user_id = v_uid OR x.old_user_ids @> ARRAY[v_uid] ORDER BY (x.wa_user_id = v_uid) DESC NULLS LAST, x.id LIMIT 1;
      -- a row without an ID, on that phone at that time: the same person
      SELECT x.id INTO v_same FROM staff.wa_conversations x
       WHERE x.wa_user_id IS NULL AND x.id IS DISTINCT FROM v_id
         AND ((x.phone_e164 = v_phone AND x.identity_at <= v_at) OR (v_id IS NULL AND x.old_phone = v_phone AND x.old_phone_at >= v_at))
       ORDER BY x.phone_e164 = v_phone DESC NULLS LAST, x.id LIMIT 1;
      IF v_same IS NOT NULL AND v_id IS NOT NULL THEN
        PERFORM staff._wa_merge(v_id, v_same);
      END IF;
      v_id := coalesce(v_same, v_id);
    ELSE
      SELECT x.id INTO v_id
        FROM (SELECT y.id, y.identity_at AS until FROM staff.wa_conversations y
               WHERE y.phone_e164 = v_phone AND (y.phone_since IS NULL OR y.phone_since <= v_at)
              UNION ALL
              SELECT y.id, y.old_phone_at FROM staff.wa_conversations y WHERE y.old_phone = v_phone AND y.old_phone_at >= v_at) x
       ORDER BY x.until < v_at, x.until, x.id LIMIT 1;
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO staff.wa_conversations (wa_user_id, profile_name, last_message_at, created_at)
        VALUES (v_uid, v_name, v_at, v_now) RETURNING id INTO v_id;
    ELSIF v_uid IS NOT NULL THEN
      -- an ID the row does not have yet: its own when the message is the newest, else one it had
      UPDATE staff.wa_conversations x
         SET wa_user_id = CASE WHEN v_at >= coalesce(x.identity_at, '-infinity') THEN v_uid END,
             old_user_ids = CASE WHEN v_at >= coalesce(x.identity_at, '-infinity') THEN array_remove(x.old_user_ids, v_uid)
                                 WHEN x.old_user_ids @> ARRAY[v_uid] THEN x.old_user_ids ELSE x.old_user_ids || v_uid END
       WHERE x.id = v_id AND x.wa_user_id IS NULL;
    END IF;
    IF v_phone IS NOT NULL THEN
      PERFORM staff._wa_set_phone(v_id, v_phone, v_at, false);
    END IF;
    SELECT * INTO STRICT c FROM staff.wa_conversations x WHERE x.id = v_id;
    v_phone := coalesce(v_phone, c.phone_e164);   -- the phone of this message: what decides for its files

    IF (SELECT count(*) FROM staff.wa_messages m
         WHERE m.conversation_id = v_id AND m.direction = 'in' AND m.created_at > v_now - interval '24 hours') >= 300 THEN
      RETURN QUERY SELECT 'capped'::text, v_id, NULL::uuid, false, false, false, false, v_phone;
      RETURN;
    END IF;

    IF v_kind IN ('image', 'document') AND v_phone IS NOT NULL THEN
      SELECT s.capture_on INTO v_capture FROM auth.whatsapp_resolve_sender(v_phone) s LIMIT 1;
      IF FOUND THEN
        v_kind := 'company_document';
        v_body := CASE WHEN coalesce(v_capture, false) THEN 'passed' ELSE 'capture_off' END;
      END IF;
    END IF;
    IF v_kind IN ('other', 'video', 'sticker') THEN
      v_body := CASE WHEN v_kind = 'video' THEN v_body END;
    END IF;

    INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, provider_message_id, at, created_at, from_phone, from_user_id)
      VALUES (v_id, 'in', v_kind, v_body, p_provider_message_id, v_at, v_now, v_from, v_uid) RETURNING id INTO v_msg;

    IF v_kind IN ('image', 'document', 'audio') THEN
      v_media := nullif(btrim(p_media_id), '');
      IF v_media IS NULL OR length(v_media) > 256 THEN
        INSERT INTO staff.wa_media (message_id, file_name, status, reason)
          VALUES (v_msg, staff._wa_line(regexp_replace(p_file_name, '[/\\]', '_', 'g'), 200), 'failed', 'gone');
        v_media := NULL;
      ELSIF (SELECT count(*) FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id
              WHERE m.conversation_id = v_id AND m.created_at > v_now - interval '24 hours'
                AND f.reason IS DISTINCT FROM 'limit') >= 20
         OR (SELECT count(*) >= 300 OR coalesce(sum(f.bytes) FILTER (WHERE f.status = 'stored'), 0) >= 314572800
               FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id
              WHERE m.created_at > v_now - interval '24 hours' AND f.reason IS DISTINCT FROM 'limit')
         OR (SELECT coalesce(sum(f.bytes::bigint), 0) >= 2147483648 FROM staff.wa_media f WHERE f.status = 'stored') THEN
        INSERT INTO staff.wa_media (message_id, file_name, status, reason)
          VALUES (v_msg, staff._wa_line(regexp_replace(p_file_name, '[/\\]', '_', 'g'), 200), 'refused', 'limit');
        v_media := NULL;
      ELSE
        INSERT INTO staff.wa_media (message_id, provider_media_id, file_name)
          VALUES (v_msg, v_media, staff._wa_line(regexp_replace(p_file_name, '[/\\]', '_', 'g'), 200));
      END IF;
    END IF;

    v_waits := staff._wa_waits('in', v_kind, v_body);
    IF v_waits THEN
      -- never alerted, or more than 2 minutes ago, or the message of the last alert has been read
      v_alert := c.alerted_at IS NULL OR c.alerted_at < v_now - interval '2 minutes' OR coalesce(c.read_at >= c.alerted_at, false);
    END IF;
    UPDATE staff.wa_conversations x
       SET profile_name = coalesce(v_name, x.profile_name),
           last_message_at = CASE WHEN v_kind = 'reaction' THEN x.last_message_at ELSE greatest(x.last_message_at, v_at) END,
           waiting_at = CASE WHEN v_waits THEN v_now ELSE x.waiting_at END,
           alerted_at = CASE WHEN v_alert THEN v_now ELSE x.alerted_at END
     WHERE x.id = v_id;

    RETURN QUERY SELECT 'new'::text, v_id, v_msg, v_alert,
                        staff._wa_companies(v_phone) <> '[]'::jsonb,
                        v_kind IN ('text', 'button') AND NOT coalesce(p_no_bot, false) AND NOT c.bot_paused
                          AND NOT auth.whatsapp_has_any_link(v_phone),
                        v_media IS NOT NULL, v_phone;
  END
  $$;

-- WhatsApp says a contact changed number or ID. Any of the four may be missing (Meta leaves a number out when it cannot be
-- shared, an old ID when it no longer has it). It reads as two facts, both under the rule of _wa_set_phone: the contact had
-- the old phone until then, and has the new one, or none that is known, from then on. This decides
-- the thread and what it shows; where an answer goes is _wa_reply_to's, which reads the line left here.
-- Who it was: by the old or new ID; by the old phone when no old ID is given or the row has none, and only the last row known
-- to have it before the change; by the new phone when it was heard after the change and nothing says it is someone else.
-- One line is left in the conversation (no alert, not unread). Never touches the customers' WhatsApp links. A contact not
-- known yet gets a row that the list does not show: his messages may come after. Returns true when the line was written.
CREATE FUNCTION auth.wa_identity_changed(p_provider_message_id text, p_old_phone text, p_old_user_id text,
                                         p_new_phone text, p_new_user_id text, p_at timestamptz) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_new_uid text := staff._wa_user_id(p_new_user_id);
    v_old_uid text := nullif(staff._wa_user_id(p_old_user_id), v_new_uid);
    v_phone text := staff._wa_phone(p_new_phone);
    v_old_phone text := nullif(staff._wa_phone(p_old_phone), v_phone);
    v_ids text[] := array_remove(ARRAY[v_old_uid, v_new_uid], NULL);
    v_now timestamptz;
    v_at timestamptz;
    v_after timestamptz;
    v_uid text := v_new_uid;
    v_held uuid;
    v_id uuid;
    x record;
  BEGIN
    IF p_provider_message_id IS NULL OR length(p_provider_message_id) NOT BETWEEN 1 AND 256
       OR coalesce(v_new_uid, v_old_uid, v_old_phone) IS NULL THEN
      RETURN false;
    END IF;
    PERFORM staff._wa_lock();
    v_now := clock_timestamp();
    v_at := least(coalesce(p_at, v_now), v_now);
    -- Meta counts in seconds: a message of the same second comes before the change
    v_after := v_at + interval '1 microsecond';
    IF EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.provider_message_id = p_provider_message_id) THEN
      RETURN false;
    END IF;
    -- the last one known to have the old phone before the change
    SELECT h.id INTO v_held
      FROM (SELECT y.id, y.wa_user_id, CASE WHEN y.phone_e164 = v_old_phone THEN y.identity_at ELSE y.old_phone_at END AS t
              FROM staff.wa_conversations y
             WHERE y.phone_e164 = v_old_phone OR (y.old_phone = v_old_phone AND y.identity_at > v_at)) h
     WHERE h.t <= v_at ORDER BY h.t DESC, h.id LIMIT 1;
    -- the new ID has itself been replaced since: the row keeps the one it has
    SELECT c.wa_user_id INTO x FROM staff.wa_conversations c WHERE c.old_user_ids @> ARRAY[v_new_uid] LIMIT 1;
    IF FOUND THEN
      v_uid := x.wa_user_id;
    END IF;
    FOR x IN SELECT c.id FROM staff.wa_conversations c
              WHERE c.wa_user_id = ANY (v_ids) OR c.old_user_ids && v_ids
                 OR (c.id = v_held AND (c.wa_user_id IS NULL OR v_old_uid IS NULL))
                 OR (c.phone_e164 = v_phone AND c.identity_at > v_after AND (c.wa_user_id IS NULL OR v_new_uid IS NULL))
              ORDER BY (c.wa_user_id = v_old_uid) DESC NULLS LAST, (c.wa_user_id = v_new_uid) DESC NULLS LAST, c.id LOOP
      IF v_id IS NULL THEN
        v_id := x.id;
      ELSE
        PERFORM staff._wa_merge(x.id, v_id);
      END IF;
    END LOOP;
    IF v_id IS NULL THEN
      INSERT INTO staff.wa_conversations (last_message_at, created_at) VALUES (v_at, v_now) RETURNING id INTO v_id;
    END IF;
    IF v_old_phone IS NOT NULL THEN
      PERFORM staff._wa_set_phone(v_id, v_old_phone, v_at, false);
    END IF;
    PERFORM staff._wa_set_phone(v_id, v_phone, v_after, true);
    -- the ID: the new one; without any, the one it has stays only when the row was heard after the change
    UPDATE staff.wa_conversations c
       SET wa_user_id = n.uid,
           old_user_ids = ARRAY(SELECT DISTINCT u FROM unnest(c.old_user_ids || c.wa_user_id || v_ids) u WHERE u IS NOT NULL AND u IS DISTINCT FROM n.uid)
      FROM (SELECT y.id, CASE WHEN v_new_uid IS NULL AND y.identity_at > v_after THEN y.wa_user_id ELSE v_uid END AS uid
              FROM staff.wa_conversations y WHERE y.id = v_id) n
     WHERE c.id = n.id;
    INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, provider_message_id, at, created_at,
                                   from_phone, from_user_id, to_phone, to_user_id)
      VALUES (v_id, 'in', 'other', 'number_changed', p_provider_message_id, v_at, v_now, v_old_phone, v_old_uid, v_phone, v_new_uid);
    RETURN true;
  END
  $$;

-- A delivery status from Meta, for our own id (sent back to us) or else Meta's id. Never backwards: sending / unknown < sent
-- < delivered < read; 'failed' only while not delivered; a proof of delivery wins over 'failed'. true = something changed.
CREATE FUNCTION auth.wa_status(p_message text, p_provider_message_id text, p_status text, p_error text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    m staff.wa_messages;
    v_status text := CASE p_status WHEN 'played' THEN 'read' ELSE p_status END;
    v_rank jsonb := '{"queued":0,"sending":0,"unknown":0,"sent":1,"failed":1,"delivered":2,"read":3}';
  BEGIN
    IF v_status IS NULL OR v_status NOT IN ('sent', 'delivered', 'read', 'failed') THEN
      RETURN false;
    END IF;
    PERFORM staff._wa_lock();
    IF p_message ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT * INTO m FROM staff.wa_messages x WHERE x.id = p_message::uuid AND x.direction <> 'in';
    END IF;
    IF m.id IS NULL THEN
      SELECT * INTO m FROM staff.wa_messages x WHERE x.provider_message_id = p_provider_message_id AND x.direction <> 'in';
    END IF;
    IF m.id IS NULL OR (v_rank ->> m.status)::integer >= (CASE v_status WHEN 'failed' THEN 2 ELSE (v_rank ->> v_status)::integer END)
       OR m.status = v_status THEN
      RETURN false;
    END IF;
    UPDATE staff.wa_messages x
       SET status = v_status,
           error_code = CASE WHEN v_status = 'failed' THEN CASE WHEN p_error ~ '^[a-z0-9_]{1,40}$' THEN p_error ELSE 'send_failed' END END,
           provider_message_id = coalesce(x.provider_message_id,
             CASE WHEN length(p_provider_message_id) BETWEEN 1 AND 256
                   AND NOT EXISTS (SELECT 1 FROM staff.wa_messages o WHERE o.provider_message_id = p_provider_message_id)
                  THEN p_provider_message_id END)
     WHERE x.id = m.id;
    RETURN true;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Files (EXECUTE: app_auth, the download worker)
-- ---------------------------------------------------------------------------------------------

-- The next file to fetch, its next try already planned (a worker that dies loses one try, not the file). 8 tries at most,
-- within the 7 days Meta keeps the file.
CREATE FUNCTION auth.wa_media_claim() RETURNS TABLE (message_id uuid, provider_media_id text, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_id uuid;
    v_conversation uuid;
  BEGIN
    PERFORM staff._wa_lock();
    UPDATE staff.wa_media f SET status = 'failed', reason = CASE WHEN f.attempts >= 8 THEN 'unavailable' ELSE 'gone' END
      FROM staff.wa_messages m
     WHERE m.id = f.message_id AND f.status = 'pending' AND f.next_attempt_at <= now()
       AND (f.attempts >= 8 OR m.created_at < now() - interval '7 days');
    LOOP
      SELECT f.message_id, m.conversation_id INTO v_id, v_conversation FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id
       WHERE f.status = 'pending' AND f.next_attempt_at <= now() ORDER BY f.next_attempt_at, f.message_id LIMIT 1;
      IF v_id IS NULL THEN
        RETURN;
      END IF;
      -- a photo or document whose sender is known by now as a linked customer is not fetched; a voice note is
      PERFORM staff._wa_company_files(v_conversation, v_id);
      EXIT WHEN EXISTS (SELECT 1 FROM staff.wa_media f WHERE f.message_id = v_id);
    END LOOP;
    RETURN QUERY
      UPDATE staff.wa_media f
         SET attempts = f.attempts + 1,
             next_attempt_at = now() + (ARRAY['2 minutes', '5 minutes', '15 minutes', '1 hour', '3 hours', '12 hours', '24 hours', '1 hour'])[f.attempts + 1]::interval
       WHERE f.message_id = v_id
       RETURNING f.message_id, f.provider_media_id, f.attempts;
  END
  $$;

-- The checked file (type read from its bytes, scanned). 'stored', 'limit' (300 MB in 24 h or 2 GB in all), 'none' (the
-- message is gone, its sender is a linked customer, or the file is already settled).
CREATE FUNCTION auth.wa_media_store(p_message uuid, p_mime text, p_sha256 text, p_data bytea) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v_n integer := octet_length(p_data);
  BEGIN
    PERFORM staff._wa_lock();
    PERFORM staff._wa_company_files(m.conversation_id, m.id) FROM staff.wa_messages m WHERE m.id = p_message;
    IF NOT EXISTS (SELECT 1 FROM staff.wa_media f WHERE f.message_id = p_message AND f.status = 'pending') THEN
      RETURN 'none';
    END IF;
    IF (SELECT coalesce(sum(f.bytes::bigint), 0) + v_n > 2147483648 FROM staff.wa_media f WHERE f.status = 'stored')
       OR (SELECT coalesce(sum(f.bytes::bigint), 0) + v_n > 314572800
             FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id
            WHERE f.status = 'stored' AND m.created_at > now() - interval '24 hours') THEN
      UPDATE staff.wa_media f SET status = 'refused', reason = 'limit' WHERE f.message_id = p_message;
      RETURN 'limit';
    END IF;
    UPDATE staff.wa_media f SET status = 'stored', mime = p_mime, bytes = v_n, sha256 = p_sha256, data = p_data
     WHERE f.message_id = p_message;
    RETURN 'stored';
  END
  $$;

-- A file that will not come: p_reason 'type' | 'too_big' | 'virus' | 'gone' closes it. NULL = try again later (after the 8th
-- try: 'unavailable'). Returns the status it is left in.
CREATE FUNCTION auth.wa_media_fail(p_message uuid, p_reason text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    PERFORM staff._wa_lock();
    UPDATE staff.wa_media f
       SET status = CASE WHEN p_reason IN ('type', 'too_big', 'virus') THEN 'refused'
                         WHEN p_reason IS NOT NULL OR f.attempts >= 8 THEN 'failed' ELSE 'pending' END,
           reason = CASE WHEN p_reason IN ('type', 'too_big', 'virus', 'gone') THEN p_reason
                         WHEN p_reason IS NOT NULL OR f.attempts >= 8 THEN 'unavailable' END
     WHERE f.message_id = p_message AND f.status = 'pending'
     RETURNING f.status INTO v;
    RETURN coalesce(v, 'none');
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 5. Sending (EXECUTE: app_auth, the only program that holds the WhatsApp access)
-- ---------------------------------------------------------------------------------------------

-- An automatic answer about to leave, written down with its exact text. p_trigger = Meta's id of the message it answers. No
-- row when the bot must stay silent: switched off meanwhile, a phone with a WhatsApp link, a conversation
-- deleted, neither number nor ID left.
CREATE FUNCTION auth.wa_bot_begin(p_trigger text, p_body text) RETURNS TABLE (message_id uuid, phone text, wa_user_id text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    c staff.wa_conversations;
    v_id uuid;
    v_trigger uuid;
    v_now timestamptz;
    a record;
  BEGIN
    PERFORM staff._wa_lock();
    v_now := clock_timestamp();
    SELECT m.id INTO v_trigger FROM staff.wa_messages m WHERE m.provider_message_id = p_trigger AND m.direction = 'in';
    SELECT x.* INTO c FROM staff.wa_messages m JOIN staff.wa_conversations x ON x.id = m.conversation_id WHERE m.id = v_trigger;
    IF c.id IS NULL OR c.bot_paused THEN
      RETURN;
    END IF;
    SELECT * INTO a FROM staff._wa_reply_to(v_trigger);
    IF (a.phone IS NULL AND a.user_id IS NULL) OR auth.whatsapp_has_any_link(a.phone) OR auth.whatsapp_has_any_link(c.phone_e164) THEN
      RETURN;
    END IF;
    INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, status, at, created_at, claimed_at, answers_id)
      VALUES (c.id, 'bot', 'text', left(p_body, 4096), 'sending', v_now, v_now, v_now, v_trigger) RETURNING id INTO v_id;
    UPDATE staff.wa_conversations x SET last_message_at = greatest(x.last_message_at, v_now) WHERE x.id = c.id;
    RETURN QUERY SELECT v_id, a.phone, a.user_id;
  END
  $$;

-- The next answer to send, oldest first, one at a time. Closes first: a claim older than 2 minutes (unknown: it may have
-- left) and an answer whose message can no longer be answered: its address is gone, or its 24 h are over. It leaves for the
-- address of the message it answers, whatever arrived since.
CREATE FUNCTION auth.wa_reply_claim() RETURNS TABLE (message_id uuid, phone text, wa_user_id text, body text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_id uuid;
  BEGIN
    -- the usual pass finds nothing: no lock then
    IF NOT EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.status IN ('queued', 'sending')) THEN
      RETURN;
    END IF;
    PERFORM staff._wa_lock();
    UPDATE staff.wa_messages m SET status = 'unknown' WHERE m.status = 'sending' AND m.claimed_at < now() - interval '2 minutes';
    UPDATE staff.wa_messages m SET status = 'failed',
           error_code = CASE WHEN q.phone IS NULL AND q.user_id IS NULL THEN 'no_address' ELSE 'window_closed' END
      FROM (SELECT x.id, a.phone, a.user_id, a.at FROM staff.wa_messages x, LATERAL staff._wa_reply_to(x.answers_id) a
             WHERE x.status = 'queued') q
     WHERE q.id = m.id AND ((q.phone IS NULL AND q.user_id IS NULL) OR q.at IS NULL OR q.at <= now() - interval '24 hours');
    SELECT m.id INTO v_id FROM staff.wa_messages m WHERE m.status = 'queued' ORDER BY m.created_at, m.id LIMIT 1;
    IF v_id IS NULL THEN
      RETURN;
    END IF;
    UPDATE staff.wa_messages m SET status = 'sending', claimed_at = clock_timestamp() WHERE m.id = v_id;
    RETURN QUERY SELECT m.id, a.phone, a.user_id, m.body
                   FROM staff.wa_messages m, LATERAL staff._wa_reply_to(m.answers_id) a WHERE m.id = v_id;
  END
  $$;

-- What came of a send: 'sent' (with Meta's id), 'failed' (a refusal, with a short code), 'unknown' (cut: it may have left). A
-- status that Meta reported first is kept.
CREATE FUNCTION auth.wa_send_done(p_message uuid, p_outcome text, p_provider_message_id text, p_error text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'failed', 'unknown') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM staff._wa_lock();
    UPDATE staff.wa_messages m
       SET status = CASE WHEN m.status IN ('sending', 'unknown') THEN p_outcome ELSE m.status END,
           error_code = CASE WHEN m.status IN ('sending', 'unknown') AND p_outcome = 'failed'
                             THEN CASE WHEN p_error ~ '^[a-z0-9_]{1,40}$' THEN p_error ELSE 'send_failed' END
                             ELSE m.error_code END,
           provider_message_id = coalesce(m.provider_message_id,
             CASE WHEN length(p_provider_message_id) BETWEEN 1 AND 256
                   AND NOT EXISTS (SELECT 1 FROM staff.wa_messages o WHERE o.provider_message_id = p_provider_message_id)
                  THEN p_provider_message_id END)
     WHERE m.id = p_message AND m.direction <> 'in';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. The admin site: reads (EXECUTE: app_staff; role exploitation: people's messages)
-- ---------------------------------------------------------------------------------------------

-- How many conversations wait for a reader (the menu badge).
CREATE FUNCTION staff.wa_unread(p_token_hash text) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
  BEGIN
    RETURN (SELECT count(*)::integer FROM staff.wa_conversations c WHERE staff._wa_is_unread(c.waiting_at, c.read_at));
  END
  $$;

-- filter 'all' (without the contacts of whom only a change of number is known) | 'unread'; 50 per page, the last message first. { total, rows }. preview: at most 160 characters.
CREATE FUNCTION staff.wa_list(p_token_hash text, p_filter text, p_page integer) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    pg integer := coalesce(p_page, 1);
  BEGIN
    IF pg < 1 OR pg > 10000 OR p_filter IS NULL OR p_filter NOT IN ('all', 'unread') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN (
      WITH hits AS (
        SELECT c.*, count(*) OVER () AS total
          FROM staff.wa_conversations c
         WHERE CASE p_filter WHEN 'all' THEN EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.conversation_id = c.id
                                                       AND (m.kind <> 'other' OR m.body IS NULL))
                             ELSE staff._wa_is_unread(c.waiting_at, c.read_at) END
         ORDER BY c.last_message_at DESC, c.id
         LIMIT 50 OFFSET (pg - 1) * 50)
      SELECT jsonb_build_object(
               'total', coalesce(max(h.total), 0),
               'rows', coalesce(jsonb_agg(jsonb_build_object(
                 'id', h.id, 'name', h.profile_name, 'phone', h.phone_e164, 'companies', staff._wa_companies(h.phone_e164),
                 'lastMessageAt', h.last_message_at, 'unread', staff._wa_unread(h.id, h.read_at),
                 'preview', (SELECT jsonb_build_object('direction', m.direction, 'kind', m.kind, 'body', left(m.body, 160), 'status', m.status)
                               FROM staff.wa_messages m
                              WHERE m.conversation_id = h.id AND m.kind <> 'reaction' AND NOT (m.kind = 'other' AND m.body IS NOT NULL)
                              ORDER BY m.at DESC, m.created_at DESC, m.id DESC LIMIT 1))
                 ORDER BY h.last_message_at DESC, h.id), '[]'::jsonb))
        FROM hits h);
  END
  $$;

-- One conversation: who, the bot, until when an answer is accepted (NULL = no longer), and 50 messages, the oldest first:
-- the last ones, or those before the message p_before. createdAt keeps its microseconds: the page hands it back to
-- staff.wa_mark_read. answersId = the message an answer written now is for, the one 'reachable' and 'replyUntil' speak of: the page
-- hands it back to staff.wa_reply_once.
CREATE FUNCTION staff.wa_thread(p_token_hash text, p_conversation uuid, p_before uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    c staff.wa_conversations;
    b staff.wa_messages;
    v_answers uuid;
    a record;
  BEGIN
    SELECT * INTO c FROM staff.wa_conversations x WHERE x.id = p_conversation;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_before IS NOT NULL THEN
      SELECT * INTO b FROM staff.wa_messages m WHERE m.id = p_before AND m.conversation_id = c.id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'not_found';
      END IF;
    END IF;
    v_answers := staff._wa_to_answer(c.id);
    SELECT * INTO a FROM staff._wa_reply_to(v_answers);
    RETURN jsonb_build_object(
             'id', c.id, 'name', c.profile_name, 'phone', c.phone_e164, 'companies', staff._wa_companies(c.phone_e164),
             'botPaused', c.bot_paused, 'answersId', v_answers, 'reachable', coalesce(a.phone, a.user_id) IS NOT NULL, 'unread', staff._wa_unread(c.id, c.read_at),
             'replyUntil', CASE WHEN coalesce(a.phone, a.user_id) IS NOT NULL AND a.at > now() - interval '24 hours' THEN a.at + interval '24 hours' END)
           || (
      WITH picked AS (
        SELECT m.* FROM staff.wa_messages m
         WHERE m.conversation_id = c.id
           AND (p_before IS NULL OR (m.at, m.created_at, m.id) < (b.at, b.created_at, b.id))
         ORDER BY m.at DESC, m.created_at DESC, m.id DESC LIMIT 51),
      shown AS (SELECT p.* FROM picked p ORDER BY p.at DESC, p.created_at DESC, p.id DESC LIMIT 50)
      SELECT jsonb_build_object(
               'older', (SELECT count(*) > 50 FROM picked),
               'messages', coalesce(jsonb_agg(jsonb_build_object(
                 'id', s.id, 'direction', s.direction, 'kind', s.kind, 'body', s.body, 'status', s.status, 'errorCode', s.error_code,
                 'staffName', u.display_name, 'at', s.at,
                 'createdAt', to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                 'media', CASE WHEN f.message_id IS NOT NULL THEN jsonb_build_object(
                            'status', f.status, 'reason', f.reason, 'mime', f.mime, 'fileName', f.file_name, 'bytes', f.bytes) END)
                 ORDER BY s.at, s.created_at, s.id), '[]'::jsonb))
        FROM shown s
        LEFT JOIN staff.staff_users u ON u.id = s.staff_id
        LEFT JOIN staff.wa_media f ON f.message_id = s.id);
  END
  $$;

-- Read up to the last message SHOWN (its created_at): one that arrives meanwhile stays unread. Never backwards.
CREATE FUNCTION staff.wa_mark_read(p_token_hash text, p_conversation uuid, p_up_to timestamptz) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
  BEGIN
    IF p_up_to IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM staff._wa_lock();
    UPDATE staff.wa_conversations c SET read_at = greatest(c.read_at, least(p_up_to, clock_timestamp())) WHERE c.id = p_conversation;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

CREATE FUNCTION staff.wa_media(p_token_hash text, p_message uuid) RETURNS TABLE (mime text, data bytea)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
  BEGIN
    RETURN QUERY SELECT f.mime, f.data FROM staff.wa_media f WHERE f.message_id = p_message AND f.status = 'stored';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. The admin site: writes (EXECUTE: app_staff). The journal and admin_events hold ids only, never a text or a number.
-- ---------------------------------------------------------------------------------------------

-- The company of a conversation for the journal: only when there is exactly one.
CREATE FUNCTION staff._wa_company(p_phone text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
    SELECT CASE WHEN jsonb_array_length(x.c) = 1 THEN (x.c -> 0 ->> 'id')::uuid END FROM (SELECT staff._wa_companies(p_phone) AS c) x
  $$;

-- Queues an answer (the customer API sends it), switches the automatic answers off. What is read is said by
-- staff.wa_mark_read only: a message that came meanwhile stays unread. p_answers = the incoming message it answers, of that
-- conversation ('not_found' otherwise). WhatsApp accepts it only within 24 h of that message, and there must be an address left:
-- 'window_closed' otherwise.
CREATE FUNCTION staff.wa_reply_once(p_token_hash text, p_event uuid, p_conversation uuid, p_answers uuid, p_text text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    v_text text := staff._clean_reason(p_text);
    h text := staff._sha256(jsonb_build_object('conversation', p_conversation, 'answers', p_answers, 'text', p_text)::text);
    r jsonb;
    c staff.wa_conversations;
    a record;
    v_id uuid;
    v_now timestamptz;
  BEGIN
    r := staff._event_begin(p_event, 'wa_reply', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF v_text IS NULL OR length(v_text) > 4096 OR staff._visible_length(v_text) < 1 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM staff._wa_lock();
    v_now := clock_timestamp();
    SELECT * INTO c FROM staff.wa_conversations x WHERE x.id = p_conversation;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT * INTO a FROM staff._wa_reply_to(p_answers);
    IF a.at IS NULL OR NOT EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.id = p_answers AND m.conversation_id = c.id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF (a.phone IS NULL AND a.user_id IS NULL) OR a.at <= now() - interval '24 hours' THEN
      RAISE EXCEPTION 'window_closed';
    END IF;
    INSERT INTO staff.wa_messages (conversation_id, direction, kind, body, status, staff_id, at, created_at, answers_id)
      VALUES (c.id, 'staff', 'text', v_text, 'queued', v, v_now, v_now, p_answers) RETURNING id INTO v_id;
    UPDATE staff.wa_conversations x SET bot_paused = true, last_message_at = greatest(x.last_message_at, v_now) WHERE x.id = c.id;
    PERFORM staff._audit('staff', v, 'wa.reply', staff._wa_company(c.phone_e164), c.id::text, 'réponse écrite dans la boîte WhatsApp',
                         NULL, jsonb_build_object('messageId', v_id), p_event);
    RETURN staff._event_done(p_event, 'wa_reply', h, v, jsonb_build_object('conversationId', c.id, 'messageId', v_id));
  END
  $$;

CREATE FUNCTION staff.wa_set_bot_once(p_token_hash text, p_event uuid, p_conversation uuid, p_paused boolean) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'exploitation');
    h text := staff._sha256(jsonb_build_object('conversation', p_conversation, 'paused', p_paused)::text);
    r jsonb;
    c staff.wa_conversations;
  BEGIN
    r := staff._event_begin(p_event, 'wa_bot', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    IF p_paused IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM staff._wa_lock();
    SELECT * INTO c FROM staff.wa_conversations x WHERE x.id = p_conversation;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    UPDATE staff.wa_conversations x SET bot_paused = p_paused WHERE x.id = c.id;
    PERFORM staff._audit('staff', v, 'wa.bot', staff._wa_company(c.phone_e164), c.id::text, 'réponses automatiques WhatsApp changées',
                         jsonb_build_object('paused', c.bot_paused), jsonb_build_object('paused', p_paused), p_event);
    RETURN staff._event_done(p_event, 'wa_bot', h, v, jsonb_build_object('conversationId', c.id, 'paused', p_paused));
  END
  $$;

-- Deletes a conversation for good: messages and files too (a person asked for it, privacy page).
CREATE FUNCTION staff.wa_delete_once(p_token_hash text, p_event uuid, p_conversation uuid, p_reason text) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = staff, pg_temp
  AS $$
  DECLARE
    v uuid := staff._require(p_token_hash, 'admin');
    h text := staff._sha256(jsonb_build_object('conversation', p_conversation, 'reason', p_reason)::text);
    r jsonb;
    c staff.wa_conversations;
    v_n integer;
  BEGIN
    r := staff._event_begin(p_event, 'wa_delete', h, v);
    IF r IS NOT NULL THEN
      RETURN r;
    END IF;
    PERFORM staff._wa_lock();
    SELECT * INTO c FROM staff.wa_conversations x WHERE x.id = p_conversation;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    SELECT count(*)::integer INTO v_n FROM staff.wa_messages m WHERE m.conversation_id = c.id;
    PERFORM staff._audit('staff', v, 'wa.delete', staff._wa_company(c.phone_e164), c.id::text, p_reason,
                         jsonb_build_object('messages', v_n), NULL, p_event);
    DELETE FROM staff.wa_conversations x WHERE x.id = c.id;
    RETURN staff._event_done(p_event, 'wa_delete', h, v, jsonb_build_object('conversationId', c.id));
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Keeping time (granted to nobody: the admin login runs it, nightly with purge-demo-requests)
-- ---------------------------------------------------------------------------------------------

-- Files older than 90 days lose their bytes and their name; messages older than 12 months go; then the conversations left
-- empty. p_dry_run = true counts only. Counts, never a row. p_now is for tests.
CREATE FUNCTION app.purge_wa_inbox(p_dry_run boolean, p_now timestamptz)
  RETURNS TABLE (files integer, messages integer, conversations integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_now timestamptz := coalesce(p_now, now());
    v_files timestamptz := v_now - interval '90 days';
    v_old timestamptz := v_now - interval '12 months';
    v_notice timestamptz := v_now - interval '30 days';   -- of a conversation that holds nothing else than changes of number
  BEGIN
    IF coalesce(p_dry_run, true) THEN
      SELECT count(*)::integer INTO files FROM staff.wa_media f JOIN staff.wa_messages m ON m.id = f.message_id
       WHERE m.created_at < v_files AND f.status = 'stored';
      SELECT count(*)::integer INTO messages FROM staff.wa_messages m WHERE m.created_at < v_old;
      SELECT count(*)::integer INTO conversations FROM staff.wa_conversations c
       WHERE NOT EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.conversation_id = c.id
                            AND m.created_at >= CASE WHEN m.kind = 'other' AND m.body IS NOT NULL THEN v_notice ELSE v_old END);
      RETURN NEXT;
      RETURN;
    END IF;
    PERFORM staff._wa_lock();
    UPDATE staff.wa_media f SET status = 'expired', data = NULL, file_name = NULL, provider_media_id = NULL, reason = NULL
      FROM staff.wa_messages m WHERE m.id = f.message_id AND m.created_at < v_files AND f.status = 'stored';
    GET DIAGNOSTICS files = ROW_COUNT;
    -- a file that was never kept has a name too
    UPDATE staff.wa_media f SET file_name = NULL, provider_media_id = NULL
      FROM staff.wa_messages m WHERE m.id = f.message_id AND m.created_at < v_files AND f.status IN ('refused', 'failed');
    DELETE FROM staff.wa_messages m WHERE m.created_at < v_old;
    GET DIAGNOSTICS messages = ROW_COUNT;
    UPDATE staff.wa_conversations c SET waiting_at = NULL WHERE c.waiting_at < v_old;
    DELETE FROM staff.wa_conversations c
     WHERE NOT EXISTS (SELECT 1 FROM staff.wa_messages m WHERE m.conversation_id = c.id
                          AND (m.created_at >= v_notice OR m.kind <> 'other' OR m.body IS NULL));
    GET DIAGNOSTICS conversations = ROW_COUNT;
    RETURN NEXT;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Owners and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE (n.nspname = 'staff' AND p.proname ~ '^_?wa_')
               OR (n.nspname = 'auth' AND p.proname ~ '^wa_')
               OR (n.nspname = 'app' AND p.proname = 'purge_wa_inbox') LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
END $$;

GRANT EXECUTE ON FUNCTION auth.wa_inbox_receive(text, text, text, text, text, text, timestamptz, text, text, boolean) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_identity_changed(text, text, text, text, text, timestamptz) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_status(text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_media_claim() TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_media_store(uuid, text, text, bytea) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_media_fail(uuid, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_bot_begin(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_reply_claim() TO app_auth;
GRANT EXECUTE ON FUNCTION auth.wa_send_done(uuid, text, text, text) TO app_auth;

GRANT EXECUTE ON FUNCTION staff.wa_unread(text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_list(text, text, integer) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_thread(text, uuid, uuid) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_mark_read(text, uuid, timestamptz) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_media(text, uuid) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_reply_once(text, uuid, uuid, uuid, text) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_set_bot_once(text, uuid, uuid, boolean) TO app_staff;
GRANT EXECUTE ON FUNCTION staff.wa_delete_once(text, uuid, uuid, text) TO app_staff;
