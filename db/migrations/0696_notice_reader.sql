-- 0696: the shared notice reader of the tender agent V1 (spec specs/agent-tenders-2026-11-27.md §3a, §6, §7,
-- §10 R4 / R6; audit agent-tenders-2026-11-27-audit.md B1 + re-check F1-F3). REVIEW STOP: a process that reads
-- outsider text and spends money with no person behind it; the wall below is what makes it acceptable.
--
-- 1. Role app_notice_reader (NOLOGIN, NOBYPASSRLS). Its LOGIN erp_notice_reader (member of this role only) is
--    made by hand with deploy/notice-reader-login.sql (no password in any file). The role gets USAGE on the
--    schema notice_reader and EXECUTE on its definer functions, and NOTHING else: no table, no sequence, no other
--    schema. api/test + db/test walk every table, sequence and function of every schema to prove it.
-- 2. Tables (no company column anywhere; no grant to app_user: read through the 0697 ops only):
--    tender_notice_ai      one reading per (notice, source hash): status lu | tronque | ecarte | echec, items
--                          (codes + lot + field + source span, <= 16 KB, every span re-checked here against the
--                          notice's own cleaned field), dropped count, model, pack_version (of the stored reading),
--                          try_version + attempts (at most 2 tries per (notice, hash, version), then echec for good).
--                          Dies with the notice (ON DELETE CASCADE).
--    ai_platform_switch    per shared task: enabled (default OFF), model, pack_version, tag_arabic (default off:
--                          Arabic-object notices stay untagged until the labelled set passes the bar, spec §13.2).
--    ai_platform_budget    daily and monthly limits in micro-USD, Casablanca day / month; the CHECKs are the caps
--                          Ali approved (1 USD / day, 15 USD / month, <= 400 notices a run): raising them needs a
--                          migration, never a setting.
--    ai_platform_usage     one row per call: reserved worst case, then tokens and the cost computed HERE
--                          (app._ai_cost_micro). A row never finished stays counted at its worst case (a timeout
--                          is never cheaper than its reserve). Kept 24 months (purged by notice_reader.claim).
-- 3. notice_reader.* (SECURITY DEFINER, owner app_owner, EXECUTE app_notice_reader only):
--    claim(n)    open notices (deadline in the future, readable) not yet read for (notice, current hash, current
--                version) with fewer than 2 tries, newest first, <= the run cap; only the fields that pass
--                app._notice_plain (no contact), the lots' own fields; returns the source and its hash.
--    reserve(notice, hash)   the worst case of one call (12 000 input tokens counted as cache writes + 1 500
--                output tokens, the switch's model) checked against today's and this month's spend + every call
--                still open; ai_budget_exceeded otherwise. Returns the usage row id.
--    finish(...)  records the tokens and the cost (timeout = the worst case), and the reading when the hash is
--                still the notice's (else 'stale': nothing stored, the cost kept).
--    status()    backlog, tries pending, spend today / this month, limits (the CLI --status).
--    tz_ok()     Casablanca offset on 2026-12-01 is 0 in this database (spec R12); the worker refuses otherwise.
-- Fable review (2026-11-27, edited in place, unmerged): an error the provider did not bill ('unbilled': no token,
-- not a timeout) closes the call at 0 and is NOT a try (S2); finish locks the notice row first, so a re-read of the
-- importer cannot change the text between the hash check and the store (S3); the SQL span check has the same floor
-- as the code, 10 characters and 2 words (S4); reserve refuses a (notice, hash) already read under the current
-- version or out of tries, for two runs at once ('already_read').
-- 4. A notice whose AI-read fields change (the J-7 / J-2 re-read of 0699, the 0218 refresh) loses its reading: a
--    trigger deletes it, so a stored reading always belongs to the notice's current text.
--
-- Deploy (ops, the lead): deploy/roles.sql now lists app_notice_reader (run before migrating, as for 0202);
-- the login: deploy/notice-reader-login.sql; the provider key in its own workspace with a monthly limit.

SELECT pg_advisory_xact_lock(hashtext('erp_test_roles'));
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_reader') THEN
    CREATE ROLE app_notice_reader NOLOGIN NOBYPASSRLS;
  END IF;
END $$;

CREATE SCHEMA notice_reader AUTHORIZATION app_owner;
REVOKE ALL ON SCHEMA notice_reader FROM PUBLIC;
GRANT USAGE ON SCHEMA notice_reader TO app_notice_reader;

-- ---------------------------------------------------------------------------------------------
-- Helpers (internal: no grant)
-- ---------------------------------------------------------------------------------------------

-- The text the quote check compares (same steps as api/src/notice-reader/quote-check.ts cleanText): NFKC; line
-- breaks and other spaces to one space; every Unicode Cc and Cf character removed (F3: by category, the list below
-- is the whole Cf category of Unicode 15 plus Cc); Arabic tatweel and diacritics removed; spaces collapsed.
CREATE FUNCTION app._ai_clean(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT btrim(regexp_replace(
             regexp_replace(
               regexp_replace(
                 regexp_replace(normalize(p, NFKC), '[\u0009-\u000D\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]', ' ', 'g'),
                 '[\u0000-\u001F\u007F-\u009F\u00AD\u0600-\u0605\u061C\u06DD\u070F\u0890\u0891\u08E2\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\uFFF9-\uFFFB\U000110BD\U000110CD\U00013430-\U0001343F\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0001\U000E0020-\U000E007F]',
                 '', 'g'),
               '[\u0640\u064B-\u065F\u0670]', '', 'g'),
             ' {2,}', ' ', 'g'))
  $$;

-- The closed lists (knowledge/commun/notice-tags.yaml; api/test/notice-reader-lists.test.ts keeps them equal).
CREATE FUNCTION app._notice_trade_codes() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT ARRAY['gros_oeuvre', 'voirie', 'eau_assainissement', 'electricite', 'plomberie', 'menuiserie', 'peinture_revetements',
                     'etancheite', 'climatisation', 'espaces_verts', 'terrassement', 'charpente_metallique', 'nettoyage', 'gardiennage',
                     'fournitures_bureau', 'informatique', 'mobilier', 'transport_engins', 'etudes_controle', 'restauration']::text[] $$;
CREATE FUNCTION app._notice_requirement_codes() RETURNS text[]
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT ARRAY['visite_obligatoire', 'echantillons', 'agrement_requis', 'reunion_obligatoire', 'marque_imposee']::text[] $$;

-- What the reader may see of a notice: the fields that pass app._notice_plain (no e-mail, no phone: 0212), the
-- lots' own fields. Never a contact, never a company row. Keys absent when empty.
CREATE FUNCTION app._notice_ai_source(p_notice uuid) RETURNS jsonb
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_strip_nulls(jsonb_build_object(
             'notice', jsonb_build_object(
               'object', app._notice_plain(jsonb_build_object('v', n.object), 'v', 2000),
               'buyer_name', app._notice_plain(jsonb_build_object('v', n.buyer_name), 'v', 200),
               'place', app._notice_plain(jsonb_build_object('v', n.place), 'v', 200),
               'activity_domains', app._notice_plain(jsonb_build_object('v', n.activity_domains), 'v', 2000),
               'agrements', app._notice_plain(jsonb_build_object('v', n.agrements), 'v', 1000),
               'qualification_text', app._notice_plain(jsonb_build_object('v', n.qualification_text), 'v', 2000),
               'meeting', app._notice_plain(jsonb_build_object('v', n.meeting), 'v', 500),
               'variant', n.variant),
             'lots', (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                                 'lot_no', l.lot_no,
                                 'object', app._notice_plain(jsonb_build_object('v', l.object), 'v', 1000),
                                 'qualification_text', app._notice_plain(jsonb_build_object('v', l.qualification_text), 'v', 2000),
                                 'agrements', app._notice_plain(jsonb_build_object('v', l.agrements), 'v', 2000))) ORDER BY l.lot_no)
                        FROM public.tender_notice_lots l WHERE l.notice_id = n.id)))
      FROM public.tender_notices n WHERE n.id = p_notice
  $$;

CREATE FUNCTION app._notice_ai_sha(p_source jsonb) RETURNS text
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT encode(sha256(convert_to(p_source::text, 'UTF8')), 'hex') $$;

-- Mostly Arabic object (more Arabic letters than Latin ones): not tagged while tag_arabic is off.
CREATE FUNCTION app._notice_ai_arabic(p_object text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  AS $$ SELECT coalesce(length(regexp_replace(p_object, '[^\u0600-ۿ]', '', 'g')) > length(regexp_replace(p_object, '[^A-Za-z]', '', 'g')), false) $$;

-- Start of the Casablanca day / month, as app._ai_month_start (0140).
CREATE FUNCTION app._ai_day_start() RETURNS timestamptz
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca' $$;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ai_platform_switch (
  task         text PRIMARY KEY CHECK (task = 'notice_tags'),
  enabled      boolean NOT NULL DEFAULT false,
  model        text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 100),
  pack_version text CHECK (pack_version IS NULL OR length(pack_version) BETWEEN 1 AND 32),
  tag_arabic   boolean NOT NULL DEFAULT false,
  set_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT enabled OR (model IS NOT NULL AND pack_version IS NOT NULL))
);
INSERT INTO public.ai_platform_switch (task) VALUES ('notice_tags');

CREATE TABLE public.ai_platform_budget (
  task                    text PRIMARY KEY REFERENCES public.ai_platform_switch (task),
  daily_limit_micro_usd   bigint NOT NULL DEFAULT 1000000 CHECK (daily_limit_micro_usd BETWEEN 0 AND 1000000),
  monthly_limit_micro_usd bigint NOT NULL DEFAULT 15000000 CHECK (monthly_limit_micro_usd BETWEEN 0 AND 15000000),
  max_per_run             integer NOT NULL DEFAULT 400 CHECK (max_per_run BETWEEN 1 AND 400)
);
INSERT INTO public.ai_platform_budget (task) VALUES ('notice_tags');

CREATE TABLE public.ai_platform_usage (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task               text NOT NULL CHECK (task = 'notice_tags'),
  model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  notice_id          uuid REFERENCES public.tender_notices (id) ON DELETE SET NULL,
  source_sha256      text CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  reserved_micro_usd bigint NOT NULL CHECK (reserved_micro_usd >= 0),
  input_tokens       integer CHECK (input_tokens >= 0),
  output_tokens      integer CHECK (output_tokens >= 0),
  cache_write_tokens integer CHECK (cache_write_tokens >= 0),
  cache_read_tokens  integer CHECK (cache_read_tokens >= 0),
  cost_micro_usd     bigint CHECK (cost_micro_usd >= 0),
  outcome            text CHECK (outcome IN ('ok', 'echec', 'timeout', 'refus', 'stale', 'unbilled')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  CHECK ((finished_at IS NULL) = (cost_micro_usd IS NULL) AND (finished_at IS NULL) = (outcome IS NULL))
);
CREATE INDEX ai_platform_usage_created_idx ON public.ai_platform_usage (created_at DESC);
CREATE INDEX ai_platform_usage_open_idx ON public.ai_platform_usage (notice_id) WHERE finished_at IS NULL;

CREATE TABLE public.tender_notice_ai (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notice_id     uuid NOT NULL REFERENCES public.tender_notices (id) ON DELETE CASCADE,
  source_sha256 text NOT NULL CHECK (source_sha256 ~ '^[0-9a-f]{64}$'),
  attempts      smallint NOT NULL DEFAULT 1 CHECK (attempts BETWEEN 1 AND 2),
  status        text NOT NULL CHECK (status IN ('lu', 'echec', 'ecarte', 'tronque')),
  model         text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  -- the version of the stored reading (NULL while none: echec) and the version last tried
  pack_version  text CHECK (pack_version IS NULL OR length(pack_version) BETWEEN 1 AND 32),
  try_version   text NOT NULL CHECK (length(try_version) BETWEEN 1 AND 32),
  items         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(items) = 'array' AND octet_length(items::text) <= 16384),
  dropped       integer NOT NULL DEFAULT 0 CHECK (dropped BETWEEN 0 AND 1000),
  read_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (notice_id, source_sha256),
  CHECK ((status = 'echec') = (pack_version IS NULL)),
  CHECK (status IN ('lu', 'tronque') OR items = '[]'::jsonb)
);

ALTER TABLE public.ai_platform_switch OWNER TO app_owner;
ALTER TABLE public.ai_platform_budget OWNER TO app_owner;
ALTER TABLE public.ai_platform_usage OWNER TO app_owner;
ALTER TABLE public.tender_notice_ai OWNER TO app_owner;
-- RLS on, no policy: no app role reads them directly (definer functions only).
ALTER TABLE public.ai_platform_switch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_platform_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_platform_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tender_notice_ai ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_platform_switch, public.ai_platform_budget, public.ai_platform_usage, public.tender_notice_ai FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- A reading follows the notice's text (section 4)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._notice_ai_forget() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_TABLE_NAME = 'tender_notices' THEN
      IF (OLD.object, OLD.buyer_name, OLD.place, OLD.activity_domains, OLD.agrements, OLD.qualification_text, OLD.meeting, OLD.variant)
         IS DISTINCT FROM (NEW.object, NEW.buyer_name, NEW.place, NEW.activity_domains, NEW.agrements, NEW.qualification_text, NEW.meeting, NEW.variant) THEN
        DELETE FROM public.tender_notice_ai a WHERE a.notice_id = NEW.id;
      END IF;
      RETURN NEW;
    END IF;
    -- lots
    IF TG_OP = 'UPDATE' AND (OLD.lot_no, OLD.object, OLD.qualification_text, OLD.agrements)
                            IS NOT DISTINCT FROM (NEW.lot_no, NEW.object, NEW.qualification_text, NEW.agrements) THEN
      RETURN NEW;
    END IF;
    DELETE FROM public.tender_notice_ai a WHERE a.notice_id = CASE WHEN TG_OP = 'DELETE' THEN OLD.notice_id ELSE NEW.notice_id END;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END
  $$;
CREATE TRIGGER notice_ai_forget AFTER UPDATE ON public.tender_notices
  FOR EACH ROW EXECUTE FUNCTION app._notice_ai_forget();
CREATE TRIGGER notice_ai_forget AFTER INSERT OR UPDATE OR DELETE ON public.tender_notice_lots
  FOR EACH ROW EXECUTE FUNCTION app._notice_ai_forget();

-- ---------------------------------------------------------------------------------------------
-- Spend (internal)
-- ---------------------------------------------------------------------------------------------

-- Spent since p_from: finished calls at their cost, open calls at their reserve (worst case), forever.
CREATE FUNCTION app._ai_platform_spent(p_from timestamptz) RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(sum(CASE WHEN u.finished_at IS NULL THEN u.reserved_micro_usd ELSE u.cost_micro_usd END), 0)::bigint
      FROM public.ai_platform_usage u WHERE u.task = 'notice_tags' AND u.created_at >= p_from
  $$;

-- The worst case of one notice_tags call: 12 000 input tokens all priced as cache writes (the dearest input) and
-- the 1 500 output tokens of max_tokens (api/src/notice-reader/worker.ts cuts the input to fit).
CREATE FUNCTION app._ai_platform_worst(p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._ai_cost_micro(p_model, 0, 1500, 12000, 0) $$;

-- Does an item's span really sit in the field it cites? (also the acceptance-3 re-check)
CREATE FUNCTION app._notice_ai_span_ok(p_notice uuid, p_lot integer, p_field text, p_span text) RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    -- the code's floor (api/src/notice-reader/quote-check.ts MIN_CHARS / MIN_WORDS): 10 characters and 2 words
    IF p_span IS NULL OR length(p_span) NOT BETWEEN 10 AND 300 OR p_span <> app._ai_clean(p_span)
       OR (SELECT count(*) FROM regexp_split_to_table(p_span, ' ') w (t) WHERE w.t ~ '[0-9A-Za-z\u00C0-\u024F\u0600-\u06FF]') < 2 THEN
      RETURN false;
    END IF;
    IF p_lot IS NULL THEN
      IF p_field NOT IN ('object', 'buyer_name', 'place', 'activity_domains', 'agrements', 'qualification_text', 'meeting') THEN
        RETURN false;
      END IF;
      v := app._notice_ai_source(p_notice) -> 'notice' ->> p_field;
    ELSE
      IF p_field NOT IN ('object', 'qualification_text', 'agrements') THEN
        RETURN false;
      END IF;
      SELECT l ->> p_field INTO v FROM jsonb_array_elements(app._notice_ai_source(p_notice) -> 'lots') l WHERE (l ->> 'lot_no')::int = p_lot;
    END IF;
    RETURN v IS NOT NULL AND strpos(app._ai_clean(v), p_span) > 0;
  END
  $$;

-- The items of a reading, checked one by one: [{kind, code, lotNo, field, span}], <= 64, no duplicate (kind, code,
-- lot). Anything else -> invalid_input.
CREATE FUNCTION app._notice_ai_items_valid(p_notice uuid, p_items jsonb) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
    v_lot integer;
    v_keys text[] := '{}';
    v_key text;
    v_out jsonb := '[]'::jsonb;
  BEGIN
    IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 64 OR octet_length(p_items::text) > 16384 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p_items) x LOOP
      PERFORM app._json_keys(e, ARRAY['kind', 'code', 'lotNo', 'field', 'span']);
      IF jsonb_typeof(e -> 'kind') IS DISTINCT FROM 'string' OR jsonb_typeof(e -> 'code') IS DISTINCT FROM 'string'
         OR jsonb_typeof(e -> 'field') IS DISTINCT FROM 'string' OR jsonb_typeof(e -> 'span') IS DISTINCT FROM 'string'
         OR jsonb_typeof(coalesce(e -> 'lotNo', 'null'::jsonb)) NOT IN ('null', 'number') THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      IF NOT ((e ->> 'kind' = 'trade' AND e ->> 'code' = ANY (app._notice_trade_codes()))
              OR (e ->> 'kind' = 'req' AND e ->> 'code' = ANY (app._notice_requirement_codes()))) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_lot := CASE WHEN jsonb_typeof(e -> 'lotNo') = 'number' THEN
                 CASE WHEN (e ->> 'lotNo') ~ '^[0-9]{1,3}$' THEN (e ->> 'lotNo')::int ELSE -1 END END;
      IF v_lot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.tender_notice_lots l WHERE l.notice_id = p_notice AND l.lot_no = v_lot) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_key := (e ->> 'kind') || ':' || (e ->> 'code') || ':' || coalesce(v_lot::text, '-');
      IF v_key = ANY (v_keys) OR NOT app._notice_ai_span_ok(p_notice, v_lot, e ->> 'field', e ->> 'span') THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_keys := v_keys || v_key;
      v_out := v_out || jsonb_build_array(jsonb_build_object('kind', e ->> 'kind', 'code', e ->> 'code', 'lotNo', v_lot,
                                                             'field', e ->> 'field', 'span', e ->> 'span'));
    END LOOP;
    RETURN v_out;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- The worker's functions (EXECUTE: app_notice_reader only)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION notice_reader.tz_ok() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, pg_temp
  AS $$ SELECT (timestamp '2026-12-01 12:00' AT TIME ZONE 'Africa/Casablanca') = timestamptz '2026-12-01 12:00:00+00' $$;

-- The notices to read now (see the header). Switch off -> nothing. Also purges usage rows older than 24 months.
CREATE FUNCTION notice_reader.claim(p_limit integer)
  RETURNS TABLE (notice_id uuid, source jsonb, source_sha256 text, pack_version text, model text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    sw public.ai_platform_switch%ROWTYPE;
    v_max integer;
  BEGIN
    SELECT * INTO sw FROM public.ai_platform_switch s WHERE s.task = 'notice_tags';
    IF NOT sw.enabled THEN
      RETURN;
    END IF;
    SELECT b.max_per_run INTO v_max FROM public.ai_platform_budget b WHERE b.task = 'notice_tags';
    DELETE FROM public.ai_platform_usage u WHERE u.created_at < now() - interval '24 months';
    RETURN QUERY
      SELECT c.id, c.src, app._notice_ai_sha(c.src), sw.pack_version, sw.model
        FROM (SELECT n.id, n.first_seen_at, app._notice_ai_source(n.id) AS src
                FROM public.tender_notices n
               WHERE n.submission_deadline > now() AND n.parse_status <> 'illisible' AND n.object IS NOT NULL
                 AND (sw.tag_arabic OR NOT app._notice_ai_arabic(n.object))
                 -- no call still open on it (another run)
                 AND NOT EXISTS (SELECT 1 FROM public.ai_platform_usage u WHERE u.notice_id = n.id AND u.finished_at IS NULL
                                    AND u.created_at > now() - interval '15 minutes')) c
        LEFT JOIN public.tender_notice_ai a ON a.notice_id = c.id AND a.source_sha256 = app._notice_ai_sha(c.src)
       WHERE a.id IS NULL OR a.try_version <> sw.pack_version OR (a.pack_version IS DISTINCT FROM sw.pack_version AND a.attempts < 2)
       ORDER BY c.first_seen_at DESC, c.id
       LIMIT least(greatest(coalesce(p_limit, 0), 0), v_max);
  END
  $$;

-- Reserve the worst case of one call on a notice (see the header). Returns the usage row id.
CREATE FUNCTION notice_reader.reserve(p_notice uuid, p_sha text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    sw public.ai_platform_switch%ROWTYPE;
    b public.ai_platform_budget%ROWTYPE;
    v_worst bigint;
    v_id uuid;
  BEGIN
    IF p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- one reserve at a time (the budget is shared by every run)
    PERFORM pg_advisory_xact_lock(hashtext('notice_reader_budget'));
    SELECT * INTO sw FROM public.ai_platform_switch s WHERE s.task = 'notice_tags';
    IF NOT sw.enabled THEN
      RAISE EXCEPTION 'ai_off';
    END IF;
    PERFORM 1 FROM public.tender_notices n WHERE n.id = p_notice AND n.submission_deadline > now() FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.ai_platform_usage u WHERE u.notice_id = p_notice AND u.finished_at IS NULL
                AND u.created_at > now() - interval '15 minutes') THEN
      RAISE EXCEPTION 'busy';
    END IF;
    -- two runs at once: a (notice, hash) already read under this version, or out of tries, is not paid again
    IF EXISTS (SELECT 1 FROM public.tender_notice_ai a WHERE a.notice_id = p_notice AND a.source_sha256 = p_sha
                AND (a.pack_version IS NOT DISTINCT FROM sw.pack_version OR (a.try_version = sw.pack_version AND a.attempts >= 2))) THEN
      RAISE EXCEPTION 'already_read';
    END IF;
    SELECT * INTO b FROM public.ai_platform_budget x WHERE x.task = 'notice_tags';
    v_worst := app._ai_platform_worst(sw.model);
    IF app._ai_platform_spent(app._ai_day_start()) + v_worst > b.daily_limit_micro_usd
       OR app._ai_platform_spent(app._ai_month_start()) + v_worst > b.monthly_limit_micro_usd THEN
      RAISE EXCEPTION 'ai_budget_exceeded';
    END IF;
    INSERT INTO public.ai_platform_usage (task, model, notice_id, source_sha256, reserved_micro_usd)
    VALUES ('notice_tags', sw.model, p_notice, p_sha, v_worst)
    RETURNING id INTO v_id;
    RETURN v_id;
  END
  $$;

-- Close a call and store the reading. p_usage NULL = no call was made (the steering pattern matched before
-- any call: status ecarte only, no cost). p_outcome ok | echec | timeout | refus. A timeout costs the worst case.
-- The reading is stored only when p_sha is still the notice's hash and the version the switch's; else 'stale'.
-- Returns {stored: bool, status}.
CREATE FUNCTION notice_reader.finish(p_usage uuid, p_notice uuid, p_sha text, p_outcome text, p_status text, p_items jsonb,
                                     p_dropped integer, p_input integer, p_output integer, p_cache_write integer, p_cache_read integer)
  RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    sw public.ai_platform_switch%ROWTYPE;
    u public.ai_platform_usage%ROWTYPE;
    a public.tender_notice_ai%ROWTYPE;
    v_items jsonb;
    v_status text := p_status;
    v_cost bigint;
    v_current text;
  BEGIN
    IF p_notice IS NULL OR p_sha IS NULL OR p_sha !~ '^[0-9a-f]{64}$' OR p_outcome NOT IN ('ok', 'echec', 'timeout', 'refus', 'unbilled')
       OR p_status NOT IN ('lu', 'tronque', 'ecarte', 'echec') OR p_dropped IS NULL OR p_dropped NOT BETWEEN 0 AND 1000
       OR (p_outcome <> 'ok' AND p_status <> 'echec') OR (p_outcome = 'ok' AND p_status = 'echec')
       OR least(p_input, p_output, p_cache_write, p_cache_read) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO sw FROM public.ai_platform_switch s WHERE s.task = 'notice_tags';
    IF p_usage IS NULL THEN
      -- no call: only an ecarte decided before the call
      IF p_status <> 'ecarte' OR p_outcome <> 'ok' OR greatest(p_input, p_output, p_cache_write, p_cache_read) > 0 THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
    ELSE
      SELECT * INTO u FROM public.ai_platform_usage x WHERE x.id = p_usage FOR UPDATE;
      IF NOT FOUND OR u.finished_at IS NOT NULL OR u.notice_id IS DISTINCT FROM p_notice OR u.source_sha256 IS DISTINCT FROM p_sha THEN
        RAISE EXCEPTION 'not_found';
      END IF;
      -- unbilled: the provider answered an error before any token (no timeout): no cost, no tokens
      IF p_outcome = 'unbilled' AND (p_usage IS NULL OR greatest(p_input, p_output, p_cache_write, p_cache_read) > 0) THEN
        RAISE EXCEPTION 'invalid_input';
      END IF;
      v_cost := CASE WHEN p_outcome = 'timeout' THEN u.reserved_micro_usd
                     ELSE app._ai_cost_micro(u.model, p_input, p_output, p_cache_write, p_cache_read) END;
    END IF;
    -- S3: the notice row locked: its text cannot change between this hash check and the store
    PERFORM 1 FROM public.tender_notices n WHERE n.id = p_notice FOR UPDATE;
    v_current := app._notice_ai_sha(app._notice_ai_source(p_notice));
    IF NOT sw.enabled OR v_current IS DISTINCT FROM p_sha OR (p_usage IS NOT NULL AND u.model IS DISTINCT FROM sw.model) THEN
      IF p_usage IS NOT NULL THEN
        UPDATE public.ai_platform_usage SET input_tokens = p_input, output_tokens = p_output, cache_write_tokens = p_cache_write,
               cache_read_tokens = p_cache_read, cost_micro_usd = v_cost, outcome = 'stale', finished_at = now()
         WHERE id = p_usage;
      END IF;
      RETURN jsonb_build_object('stored', false, 'status', 'stale');
    END IF;
    IF p_usage IS NOT NULL THEN
      UPDATE public.ai_platform_usage SET input_tokens = p_input, output_tokens = p_output, cache_write_tokens = p_cache_write,
             cache_read_tokens = p_cache_read, cost_micro_usd = v_cost, outcome = p_outcome, finished_at = now()
       WHERE id = p_usage;
    END IF;
    -- S2: an error nobody billed is not a try (the notice is claimed again on a later run)
    IF p_outcome = 'unbilled' THEN
      RETURN jsonb_build_object('stored', false, 'status', 'unbilled');
    END IF;
    v_items := CASE WHEN v_status IN ('lu', 'tronque') THEN app._notice_ai_items_valid(p_notice, coalesce(p_items, '[]'::jsonb)) ELSE '[]'::jsonb END;
    IF v_status IN ('ecarte', 'echec') AND coalesce(p_items, '[]'::jsonb) <> '[]'::jsonb THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO a FROM public.tender_notice_ai x WHERE x.notice_id = p_notice AND x.source_sha256 = p_sha FOR UPDATE;
    IF NOT FOUND THEN
      INSERT INTO public.tender_notice_ai (notice_id, source_sha256, attempts, status, model, pack_version, try_version, items, dropped)
      VALUES (p_notice, p_sha, 1, v_status, sw.model, CASE WHEN v_status <> 'echec' THEN sw.pack_version END, sw.pack_version, v_items, p_dropped);
    ELSIF v_status = 'echec' AND a.status <> 'echec' THEN
      -- a failed re-read (version bump) keeps the stored reading; it only counts the try
      UPDATE public.tender_notice_ai SET attempts = CASE WHEN a.try_version = sw.pack_version THEN least(a.attempts + 1, 2) ELSE 1 END,
             try_version = sw.pack_version
       WHERE id = a.id;
    ELSE
      UPDATE public.tender_notice_ai
         SET attempts = CASE WHEN a.try_version = sw.pack_version THEN least(a.attempts + 1, 2) ELSE 1 END,
             status = v_status, model = sw.model, pack_version = CASE WHEN v_status <> 'echec' THEN sw.pack_version END,
             try_version = sw.pack_version, items = v_items, dropped = p_dropped, read_at = now()
       WHERE id = a.id;
    END IF;
    RETURN jsonb_build_object('stored', true, 'status', v_status);
  END
  $$;

-- The CLI's --status: switch, backlog (what claim would give, uncapped count), tries pending, spend and limits.
CREATE FUNCTION notice_reader.status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    sw public.ai_platform_switch%ROWTYPE;
    b public.ai_platform_budget%ROWTYPE;
  BEGIN
    SELECT * INTO sw FROM public.ai_platform_switch s WHERE s.task = 'notice_tags';
    SELECT * INTO b FROM public.ai_platform_budget x WHERE x.task = 'notice_tags';
    RETURN jsonb_build_object(
      'enabled', sw.enabled, 'model', sw.model, 'packVersion', sw.pack_version, 'tagArabic', sw.tag_arabic,
      'openNotices', (SELECT count(*) FROM public.tender_notices n WHERE n.submission_deadline > now() AND n.parse_status <> 'illisible'),
      'readings', (SELECT jsonb_object_agg(z.status, z.n) FROM (SELECT a.status, count(*) AS n FROM public.tender_notice_ai a GROUP BY a.status) z),
      'retryPending', (SELECT count(*) FROM public.tender_notice_ai a WHERE a.attempts < 2 AND a.pack_version IS DISTINCT FROM a.try_version),
      'openCalls', (SELECT count(*) FROM public.ai_platform_usage u WHERE u.finished_at IS NULL),
      'spentTodayMicroUsd', app._ai_platform_spent(app._ai_day_start()),
      'spentMonthMicroUsd', app._ai_platform_spent(app._ai_month_start()),
      'dailyLimitMicroUsd', b.daily_limit_micro_usd, 'monthlyLimitMicroUsd', b.monthly_limit_micro_usd, 'maxPerRun', b.max_per_run,
      'worstCaseMicroUsd', CASE WHEN sw.model IS NOT NULL THEN app._ai_platform_worst(sw.model) END);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- The admin login's switch (no app role: the lead runs `npm run notice-reader-switch`)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.admin_set_notice_reader(p_enabled boolean, p_model text, p_pack_version text, p_tag_arabic boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_enabled IS NULL OR p_tag_arabic IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_model IS NOT NULL THEN
      PERFORM app._ai_price(p_model, 0); -- an unpriced model -> invalid_input (no call could be counted)
    END IF;
    UPDATE public.ai_platform_switch
       SET enabled = p_enabled, model = coalesce(nullif(btrim(p_model), ''), model),
           pack_version = coalesce(nullif(btrim(p_pack_version), ''), pack_version), tag_arabic = p_tag_arabic, set_at = now()
     WHERE task = 'notice_tags';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'app._ai_clean(text)', 'app._notice_trade_codes()', 'app._notice_requirement_codes()', 'app._notice_ai_source(uuid)',
    'app._notice_ai_sha(jsonb)', 'app._notice_ai_arabic(text)', 'app._ai_day_start()', 'app._notice_ai_forget()',
    'app._ai_platform_spent(timestamptz)', 'app._ai_platform_worst(text)', 'app._notice_ai_span_ok(uuid,integer,text,text)',
    'app._notice_ai_items_valid(uuid,jsonb)', 'app.admin_set_notice_reader(boolean,text,text,boolean)',
    'notice_reader.tz_ok()', 'notice_reader.claim(integer)', 'notice_reader.reserve(uuid,text)',
    'notice_reader.finish(uuid,uuid,text,text,text,jsonb,integer,integer,integer,integer,integer)', 'notice_reader.status()'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'notice_reader.tz_ok()', 'notice_reader.claim(integer)', 'notice_reader.reserve(uuid,text)',
    'notice_reader.finish(uuid,uuid,text,text,text,jsonb,integer,integer,integer,integer,integer)', 'notice_reader.status()'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_notice_reader', f);
  END LOOP;
END $$;
