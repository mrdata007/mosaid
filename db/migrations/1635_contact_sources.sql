-- 1635: contacts from Google and from the phone, sorted by hand into the CRM (Boss, 2026-12-29: "connect their email so that
-- they can transfer their clients to their CRM", Gmail and phone contacts first, WhatsApp later).
--
-- REVIEW STOP: personal data of people outside the company, a sealed Google key, reads made outside a session.
--
--   * What comes in waits in ONE PERSON'S list (public.found_contacts): a phone holds family and friends. Nobody else in the
--     company sees that list, not even the owner. Only what the person keeps becomes a client or a prospect of the company.
--   * Keeping goes through the usual functions (create_customer_once, set_customer_mail, opportunity_create_once), so rights,
--     the text check of a new client and the journal apply as if it had been typed.
--   * Already a client or a prospect the person may see (same phone or e-mail): shown apart, never created twice.
--   * Once kept, the row loses the name, phone and e-mail (they live on the client). Ignored: the same after 30 days. What stays
--     is a fingerprint per phone / e-mail, so that the same contact does not come back.
--   * Google: read only, contacts only, never an e-mail. The key is sealed by the server (contacts/seal.ts) before it gets here.
--   * auth.contact_sync_claim / _done / auth.contact_sources_purge work across companies: app_auth only, never the web. The
--     contacts themselves are written AS THE PERSON (app.contact_sync_page), who must still hold crm.manage.
--   * Not for a shop account, a connector or an AI.
--
-- Errors: not_member, forbidden_role, invalid_input, not_found, stale.
-- Rollback: drop the functions and the four tables; nothing else reads them.

SET LOCAL lock_timeout = '5s';

CREATE TABLE public.contact_connections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  user_id        uuid NOT NULL,
  account_email  text NOT NULL CHECK (length(account_email) BETWEEN 3 AND 254),
  -- null once Google has refused it
  token_sealed   text CHECK (length(token_sealed) BETWEEN 20 AND 4000),
  has_contacts   boolean NOT NULL,
  has_other      boolean NOT NULL,
  contacts_sync  text CHECK (length(contacts_sync) <= 4000),
  other_sync     text CHECK (length(other_sync) <= 4000),
  claim          uuid,
  claimed_at     timestamptz,
  claim_until    timestamptz,
  next_at        timestamptz NOT NULL DEFAULT now(),
  last_sync_at   timestamptz,
  fails          integer NOT NULL DEFAULT 0,
  -- the last look found more contacts than the list can hold
  list_full      boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (has_contacts OR has_other),
  UNIQUE (company_id, user_id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX contact_connections_due_idx ON public.contact_connections (next_at) WHERE token_sealed IS NOT NULL;

-- The trip to Google and back: one use, ten minutes, for the person who left.
CREATE TABLE public.contact_connect_states (
  state_hash      text PRIMARY KEY CHECK (state_hash ~ '^[0-9a-f]{64}$'),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  user_id         uuid NOT NULL,
  verifier_sealed text NOT NULL CHECK (length(verifier_sealed) BETWEEN 20 AND 1000),
  expires_at      timestamptz NOT NULL,
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX contact_connect_states_person_idx ON public.contact_connect_states (company_id, user_id);

CREATE TABLE public.found_contacts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id     uuid NOT NULL REFERENCES public.companies (id),
  user_id        uuid NOT NULL,
  -- shown on the screen; everything that brought it is in found_contact_origins
  source         text NOT NULL CHECK (source IN ('google', 'phone')),
  status         text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'client', 'prospect', 'ignored')),
  -- null: wiped (kept, or ignored for 30 days)
  name           text CHECK (length(name) BETWEEN 1 AND 120),
  company_name   text NOT NULL DEFAULT '' CHECK (length(company_name) <= 120),
  phone          text NOT NULL DEFAULT '' CHECK (length(phone) <= 40),
  email          text NOT NULL DEFAULT '' CHECK (length(email) <= 160),
  city           text NOT NULL DEFAULT '' CHECK (length(city) <= 80),
  phone_keys     text[] NOT NULL DEFAULT '{}',
  emails         text[] NOT NULL DEFAULT '{}',
  -- fingerprints of the phones and e-mails, different for every person: what stays after the wipe
  keys           text[] NOT NULL CHECK (cardinality(keys) BETWEEN 1 AND 80),
  -- corrected by hand: Google no longer overwrites it
  edited         boolean NOT NULL DEFAULT false,
  customer_id    uuid,
  opportunity_id uuid,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK ((status = 'new') = (decided_at IS NULL)),
  CHECK (status <> 'new' OR name IS NOT NULL),
  CHECK (name IS NOT NULL OR (company_name = '' AND phone = '' AND email = '' AND city = '' AND phone_keys = '{}' AND emails = '{}')),
  UNIQUE (company_id, user_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, customer_id) REFERENCES public.customers (company_id, id),
  FOREIGN KEY (company_id, opportunity_id) REFERENCES public.opportunities (company_id, id) ON DELETE SET NULL (opportunity_id)
);
CREATE INDEX found_contacts_keys_idx ON public.found_contacts USING gin (keys);
CREATE INDEX found_contacts_person_idx ON public.found_contacts (company_id, user_id, status);
CREATE INDEX found_contacts_wipe_idx ON public.found_contacts (decided_at) WHERE status = 'ignored' AND name IS NOT NULL;
CREATE INDEX found_contacts_customer_idx ON public.found_contacts (company_id, customer_id) WHERE customer_id IS NOT NULL;
CREATE INDEX found_contacts_opportunity_idx ON public.found_contacts (company_id, opportunity_id) WHERE opportunity_id IS NOT NULL;

-- Who brought a contact: one contact can come from the phone and from several entries at Google. It leaves the list only when
-- nobody brings it any more.
CREATE TABLE public.found_contact_origins (
  company_id   uuid NOT NULL REFERENCES public.companies (id),
  user_id      uuid NOT NULL,
  source       text NOT NULL CHECK (source IN ('google', 'google_other', 'phone')),
  -- Google's own name for it; for the phone, the id of the contact
  external_key text NOT NULL CHECK (length(external_key) BETWEEN 1 AND 200),
  contact_id   uuid NOT NULL,
  seen_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, user_id, source, external_key),
  FOREIGN KEY (company_id, user_id, contact_id) REFERENCES public.found_contacts (company_id, user_id, id) ON DELETE CASCADE
);
CREATE INDEX found_contact_origins_contact_idx ON public.found_contact_origins (contact_id);

DO $tables$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contact_connections', 'contact_connect_states', 'found_contacts', 'found_contact_origins'] LOOP
    EXECUTE format('ALTER TABLE public.%I OWNER TO app_owner', t);
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO app_user USING (company_id = (SELECT app.current_company_id()) AND false)', t || '_no_direct', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, app_user, app_auth', t);
  END LOOP;
END $tables$;

-- ---- who, and small helpers ------------------------------------------------------------------------------

-- A person of the company with the right to write prospects; never a shop account, a connector or an AI.
CREATE FUNCTION app._contacts_guard() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_permission('crm.manage');
    IF app._payroll_ai_channel() OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND (u.is_shop_account OR NOT u.active)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

-- One line of plain text, cut to its limit.
CREATE FUNCTION app._contact_text(p text, p_max integer) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT btrim(left(btrim(regexp_replace(coalesce(p, ''), '[[:cntrl:][:space:]]+', ' ', 'g')), p_max)) $$;

-- A number typed with Arabic digits is the same number.
CREATE FUNCTION app._contact_phone(p text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$ SELECT translate(app._contact_text(p, 40), '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789') $$;

CREATE FUNCTION app._contact_phone_keys(p text[]) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(DISTINCT d.k), '{}') FROM (SELECT app.phone_digits(x) AS k FROM unnest(p) x) d WHERE length(d.k) BETWEEN 6 AND 15
  $$;

CREATE FUNCTION app._contact_emails(p text[]) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(e.x ORDER BY e.first), '{}')
      FROM (SELECT lower(btrim(v)) AS x, min(o) AS first FROM unnest(p) WITH ORDINALITY u(v, o) GROUP BY 1) e
     WHERE length(e.x) <= 160 AND e.x ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
  $$;

CREATE FUNCTION app._contact_prints(p_company uuid, p_user uuid, p_phone_keys text[], p_emails text[]) RETURNS text[]
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT coalesce(array_agg(encode(sha256(convert_to(p_company || ':' || p_user || ':' || k.v, 'UTF8')), 'hex')), '{}')
      FROM (SELECT 'p' || x AS v FROM unnest(p_phone_keys) x UNION SELECT 'e' || x FROM unnest(p_emails) x) k
  $$;

-- ---- what comes in ---------------------------------------------------------------------------------------

-- After some origins were taken away: an unsorted contact nobody brings any more leaves, one the phone still brings is the phone's.
CREATE FUNCTION app._found_settle(p_ids uuid[]) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    DELETE FROM public.found_contacts x WHERE x.id = ANY (p_ids) AND x.status = 'new' AND NOT EXISTS (SELECT 1 FROM public.found_contact_origins o WHERE o.contact_id = x.id);
    UPDATE public.found_contacts x SET source = 'phone'
     WHERE x.id = ANY (p_ids) AND x.source <> 'phone' AND EXISTS (SELECT 1 FROM public.found_contact_origins o WHERE o.contact_id = x.id)
       AND NOT EXISTS (SELECT 1 FROM public.found_contact_origins o WHERE o.contact_id = x.id AND o.source <> 'phone');
  $$;

-- Google no longer has these entries, or nothing usable in them. A sorted contact keeps its origins: it must not come back.
CREATE FUNCTION app._found_unlink(p_company uuid, p_user uuid, p_source text, p_keys text[]) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid[];
  BEGIN
    WITH gone AS (
      DELETE FROM public.found_contact_origins o USING public.found_contacts x
       WHERE o.company_id = p_company AND o.user_id = p_user AND o.source = p_source AND o.external_key = ANY (p_keys) AND x.id = o.contact_id AND x.status = 'new'
      RETURNING o.contact_id)
    SELECT array_agg(g.contact_id) INTO v FROM gone g;
    PERFORM app._found_settle(v);
  END
  $$;

-- Rows: [{key?, name, company, phones[], emails[], city}]. A contact with neither a usable phone nor an e-mail is dropped.
CREATE FUNCTION app._found_put(p_source text, p_rows jsonb) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    r jsonb;
    f public.found_contacts;
    v_room integer;
    v_phones text[];
    v_pk text[];
    v_em text[];
    v_keys text[];
    v_key text;
    v_name text;
    v_org text;
    v_city text;
    v_phone text;
    v_real text;
    v_alone boolean;
    n_added integer := 0;
    n_same integer := 0;
    n_empty integer := 0;
    n_full integer := 0;
  BEGIN
    PERFORM app._contacts_guard();
    IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 1000 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('found_contacts:' || c || u, 0));
    -- a list nobody could ever sort is a mistake or an attack
    SELECT 10000 - count(*) INTO v_room FROM public.found_contacts x WHERE x.company_id = c AND x.user_id = u AND x.status = 'new';
    FOR r IN SELECT value FROM jsonb_array_elements(p_rows) LOOP
      v_phones := ARRAY(SELECT app._contact_phone(x) FROM jsonb_array_elements_text(coalesce(r -> 'phones', '[]')) WITH ORDINALITY e(x, o) ORDER BY o LIMIT 20);
      v_pk := app._contact_phone_keys(v_phones);
      v_em := app._contact_emails(ARRAY(SELECT x FROM jsonb_array_elements_text(coalesce(r -> 'emails', '[]')) WITH ORDINALITY e(x, o) ORDER BY o LIMIT 20));
      v_keys := app._contact_prints(c, u, v_pk, v_em);
      IF cardinality(v_keys) = 0 THEN
        n_empty := n_empty + 1;
        IF r ->> 'key' <> '' THEN
          PERFORM app._found_unlink(c, u, p_source, ARRAY[left(r ->> 'key', 200)]);
        END IF;
        CONTINUE;
      END IF;
      -- the first usable number
      v_phone := coalesce((SELECT x FROM unnest(v_phones) WITH ORDINALITY e(x, o) WHERE length(app.phone_digits(x)) BETWEEN 6 AND 15 ORDER BY o LIMIT 1), '');
      v_org := app._contact_text(r ->> 'company', 120);
      v_city := app._contact_text(r ->> 'city', 80);
      v_real := coalesce(nullif(app._contact_text(r ->> 'name', 120), ''), v_org);
      v_name := app._contact_text(coalesce(nullif(v_real, ''), v_em[1], v_phone), 120);
      -- Google names its contacts; a phone does not: there the number and the address decide
      v_key := nullif(left(r ->> 'key', 200), '');

      SELECT x.* INTO f FROM public.found_contact_origins o JOIN public.found_contacts x ON x.id = o.contact_id
       WHERE o.company_id = c AND o.user_id = u AND o.source = p_source AND o.external_key = v_key;
      IF FOUND THEN
        n_same := n_same + 1;
        UPDATE public.found_contact_origins o SET seen_at = now() WHERE o.company_id = c AND o.user_id = u AND o.source = p_source AND o.external_key = v_key;
        IF f.status = 'new' AND NOT f.edited THEN
          v_alone := NOT EXISTS (SELECT 1 FROM public.found_contact_origins o WHERE o.contact_id = f.id AND (o.source, o.external_key) <> (p_source, v_key));
          IF v_alone THEN
            UPDATE public.found_contacts x
               SET name = v_name, company_name = v_org, phone = v_phone, email = coalesce(v_em[1], ''), city = v_city, phone_keys = v_pk, emails = v_em, keys = v_keys
             WHERE x.id = f.id;
          ELSIF f.keys @> v_keys OR cardinality(f.keys) < 40 THEN
            -- somebody else brings it too: what they gave stays
            UPDATE public.found_contacts x
               SET name = coalesce(nullif(v_real, ''), x.name), company_name = coalesce(nullif(v_org, ''), x.company_name), phone = coalesce(nullif(v_phone, ''), x.phone),
                   email = coalesce(v_em[1], x.email), city = coalesce(nullif(v_city, ''), x.city),
                   phone_keys = ARRAY(SELECT DISTINCT k FROM unnest(x.phone_keys || v_pk) k),
                   emails = ARRAY(SELECT DISTINCT k FROM unnest(x.emails || v_em) k),
                   keys = ARRAY(SELECT DISTINCT k FROM unnest(x.keys || v_keys) k)
             WHERE x.id = f.id;
          END IF;
        END IF;
        CONTINUE;
      END IF;

      -- the same phone or e-mail is already there, sorted or not: one contact, never two
      SELECT * INTO f FROM public.found_contacts x
       WHERE x.keys && v_keys AND x.company_id = c AND x.user_id = u
       ORDER BY (x.status = 'new'), x.created_at LIMIT 1;
      IF FOUND THEN
        n_same := n_same + 1;
        IF f.status = 'new' AND cardinality(f.keys) < 40 THEN
          UPDATE public.found_contacts x
             SET phone = CASE WHEN x.phone = '' THEN v_phone ELSE x.phone END,
                 email = CASE WHEN x.email = '' THEN coalesce(v_em[1], '') ELSE x.email END,
                 company_name = CASE WHEN x.company_name = '' THEN v_org ELSE x.company_name END,
                 city = CASE WHEN x.city = '' THEN v_city ELSE x.city END,
                 -- a real name is better than an e-mail or a number
                 name = CASE WHEN NOT x.edited AND x.name IN (x.email, x.phone) THEN v_name ELSE x.name END,
                 phone_keys = ARRAY(SELECT DISTINCT k FROM unnest(x.phone_keys || v_pk) k),
                 emails = ARRAY(SELECT DISTINCT k FROM unnest(x.emails || v_em) k),
                 keys = ARRAY(SELECT DISTINCT k FROM unnest(x.keys || v_keys) k)
           WHERE x.id = f.id;
        END IF;
        INSERT INTO public.found_contact_origins (company_id, user_id, source, external_key, contact_id) VALUES (c, u, p_source, coalesce(v_key, f.id::text), f.id)
        ON CONFLICT ON CONSTRAINT found_contact_origins_pkey DO UPDATE SET seen_at = now();
        CONTINUE;
      END IF;

      IF n_added >= v_room THEN
        n_full := n_full + 1;
        CONTINUE;
      END IF;
      INSERT INTO public.found_contacts (company_id, user_id, source, name, company_name, phone, email, city, phone_keys, emails, keys)
      VALUES (c, u, CASE WHEN p_source = 'phone' THEN 'phone' ELSE 'google' END, v_name, v_org, v_phone, coalesce(v_em[1], ''), v_city, v_pk, v_em, v_keys)
      RETURNING * INTO f;
      INSERT INTO public.found_contact_origins (company_id, user_id, source, external_key, contact_id) VALUES (c, u, p_source, coalesce(v_key, f.id::text), f.id);
      n_added := n_added + 1;
    END LOOP;
    RETURN jsonb_build_object('added', n_added, 'same', n_same, 'empty', n_empty, 'full', n_full);
  END
  $$;

CREATE FUNCTION app.contact_sources_import(p_rows jsonb) RETURNS jsonb
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._found_put('phone', p_rows) $$;

-- ---- the list --------------------------------------------------------------------------------------------

CREATE FUNCTION app._found_mine(p_status text) RETURNS SETOF public.found_contacts
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    RETURN QUERY SELECT * FROM public.found_contacts x
                  WHERE x.company_id = app.current_company_id() AND x.user_id = app.current_user_id() AND x.status = p_status AND x.name IS NOT NULL;
  END
  $$;

-- Which of my unsorted contacts are already there: a client first, else a prospect. INVOKER on purpose: customers and
-- opportunities answer with their own row policies, so nobody learns of a client they may not see.
CREATE FUNCTION app._found_known() RETURNS TABLE (id uuid, kind text, record_id uuid, record_name text)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH mine AS MATERIALIZED (SELECT * FROM app._found_mine('new')),
    k AS MATERIALIZED (SELECT m.id, 'p' || x AS v FROM mine m, unnest(m.phone_keys) x UNION SELECT m.id, 'e' || x FROM mine m, unnest(m.emails) x),
    there AS MATERIALIZED (
      SELECT 1 AS rank, 'customer'::text AS kind, c.id, c.name, x.v
        FROM public.customers c CROSS JOIN LATERAL (VALUES ('p' || nullif(c.phone_key, '')), ('e' || lower(nullif(c.email, '')))) x(v)
       WHERE c.company_id = app.current_company_id() AND x.v IS NOT NULL
      UNION ALL
      SELECT 2, 'opportunity', o.id, o.name, x.v
        FROM public.opportunities o CROSS JOIN LATERAL (VALUES ('p' || nullif(app.phone_digits(o.phone), '')), ('e' || lower(nullif(o.email, '')))) x(v)
       WHERE o.company_id = app.current_company_id() AND x.v IS NOT NULL)
    SELECT DISTINCT ON (k.id) k.id, t.kind, t.id, t.name FROM k JOIN there t ON t.v = k.v ORDER BY k.id, t.rank, t.name, t.id
  $$;

CREATE FUNCTION app.contact_sources_list(p_view text, p_search text, p_limit integer, p_offset integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v jsonb;
    v_digits text := app.phone_digits(p_search);
  BEGIN
    IF p_view IS NULL OR p_view NOT IN ('new', 'known', 'ignored') OR p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 100 OR p_offset IS NULL OR p_offset < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    WITH known AS MATERIALIZED (SELECT * FROM app._found_known()),
    rows AS MATERIALIZED (
      SELECT m.*, k.kind, k.record_id, k.record_name, CASE WHEN k.id IS NULL THEN 'new' ELSE 'known' END AS part FROM app._found_mine('new') m LEFT JOIN known k ON k.id = m.id
      UNION ALL
      SELECT m.*, NULL, NULL, NULL, 'ignored' FROM app._found_mine('ignored') m),
    hit AS (
      SELECT * FROM rows r
       WHERE r.part = p_view
         AND (coalesce(btrim(p_search), '') = '' OR app.search_match(concat_ws(' ', r.name, r.company_name, r.email, r.city), p_search)
              OR (length(v_digits) >= 3 AND EXISTS (SELECT 1 FROM unnest(r.phone_keys) x WHERE x LIKE '%' || v_digits || '%'))))
    SELECT jsonb_build_object(
             'counts', jsonb_build_object('new', (SELECT count(*) FROM rows WHERE part = 'new'), 'known', (SELECT count(*) FROM rows WHERE part = 'known'),
                                          'ignored', (SELECT count(*) FROM rows WHERE part = 'ignored')),
             'total', (SELECT count(*) FROM hit),
             'rows', coalesce((SELECT jsonb_agg(jsonb_build_object('id', h.id, 'source', h.source,
                                                                   'name', h.name, 'companyName', h.company_name, 'phone', h.phone, 'email', h.email, 'city', h.city,
                                                                   'known', CASE WHEN h.kind IS NOT NULL THEN jsonb_build_object('kind', h.kind, 'id', h.record_id, 'name', h.record_name) END)
                                                ORDER BY h.fold, h.id)
                                 FROM (SELECT x.*, app.search_fold(x.name) AS fold FROM hit x ORDER BY app.search_fold(x.name), x.id LIMIT p_limit OFFSET p_offset) h), '[]'))
      INTO v;
    RETURN v;
  END
  $$;

-- Correct a contact before keeping it.
CREATE FUNCTION app.contact_sources_edit(p_id uuid, p_name text, p_company_name text, p_phone text, p_email text, p_city text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    f public.found_contacts;
    v_name text := app._contact_text(p_name, 120);
    v_email text := lower(btrim(coalesce(p_email, '')));
    v_phone text := app._contact_phone(p_phone);
    v_pk text[];
    v_em text[];
  BEGIN
    PERFORM app._contacts_guard();
    SELECT * INTO f FROM public.found_contacts x
     WHERE x.id = p_id AND x.company_id = app.current_company_id() AND x.user_id = app.current_user_id() FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF f.status <> 'new' THEN
      RAISE EXCEPTION 'stale';
    END IF;
    v_em := app._contact_emails(ARRAY[v_email]);
    IF v_name = '' OR (v_email <> '' AND cardinality(v_em) = 0) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v_pk := app._contact_phone_keys(ARRAY[v_phone]);
    UPDATE public.found_contacts x
       SET name = v_name, company_name = app._contact_text(p_company_name, 120), phone = v_phone, email = v_email, city = app._contact_text(p_city, 80),
           phone_keys = v_pk, emails = v_em, edited = true,
           -- the old fingerprints stay: the source still has the old number
           keys = (SELECT (array_agg(DISTINCT k))[1:80] FROM unnest(app._contact_prints(f.company_id, f.user_id, v_pk, v_em) || x.keys) k)
     WHERE x.id = f.id;
  END
  $$;

-- ---- sorting ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._found_lock(p_id uuid) RETURNS SETOF public.found_contacts
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    RETURN QUERY SELECT * FROM public.found_contacts x
                  WHERE x.id = p_id AND x.company_id = app.current_company_id() AND x.user_id = app.current_user_id() AND x.name IS NOT NULL FOR UPDATE;
  END
  $$;

CREATE FUNCTION app._found_decide(p_id uuid, p_status text, p_customer uuid, p_opportunity uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_wipe boolean := p_status IN ('client', 'prospect');
  BEGIN
    PERFORM app._contacts_guard();
    UPDATE public.found_contacts x
       SET status = p_status, customer_id = p_customer, opportunity_id = p_opportunity, decided_at = CASE WHEN p_status = 'new' THEN NULL ELSE now() END,
           name = CASE WHEN v_wipe THEN NULL ELSE x.name END, company_name = CASE WHEN v_wipe THEN '' ELSE x.company_name END,
           phone = CASE WHEN v_wipe THEN '' ELSE x.phone END, email = CASE WHEN v_wipe THEN '' ELSE x.email END, city = CASE WHEN v_wipe THEN '' ELSE x.city END,
           phone_keys = CASE WHEN v_wipe THEN '{}' ELSE x.phone_keys END, emails = CASE WHEN v_wipe THEN '{}' ELSE x.emails END
     WHERE x.id = p_id AND x.company_id = app.current_company_id() AND x.user_id = app.current_user_id();
  END
  $$;

-- The same question for one contact, at the moment it is kept. INVOKER, as _found_known.
CREATE FUNCTION app._found_known_one(p_phone_keys text[], p_emails text[]) RETURNS TABLE (customer_id uuid, opportunity_id uuid)
  LANGUAGE sql STABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (SELECT c.id FROM public.customers c
             WHERE c.company_id = app.current_company_id() AND (c.phone_key = ANY (p_phone_keys) OR lower(c.email) = ANY (p_emails)) ORDER BY c.name, c.id LIMIT 1),
           (SELECT o.id FROM public.opportunities o
             WHERE o.company_id = app.current_company_id() AND (app.phone_digits(o.phone) = ANY (p_phone_keys) OR o.email = ANY (p_emails)) ORDER BY o.created_at DESC, o.id LIMIT 1)
  $$;

-- One answer per contact, a refusal of one never loses the others. INVOKER: the clients and prospects are created by the usual functions.
CREATE FUNCTION app.contact_sources_sort(p_ids uuid[], p_as text) RETURNS TABLE (id uuid, result text)
  LANGUAGE plpgsql VOLATILE
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
    f public.found_contacts;
    k record;
    v_customer uuid;
    v_opp uuid;
    v_name text;
  BEGIN
    PERFORM app._contacts_guard();
    IF p_as IS NULL OR p_as NOT IN ('client', 'prospect', 'ignore', 'restore') OR p_ids IS NULL OR cardinality(p_ids) NOT BETWEEN 1 AND 100 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    IF p_as = 'client' THEN
      PERFORM app.require_permission('partners.view');
      PERFORM app.require_permission('partners.edit');
    END IF;
    FOR v IN SELECT DISTINCT x FROM unnest(p_ids) x ORDER BY x LOOP
      id := v;
      SELECT * INTO f FROM app._found_lock(v);
      IF NOT FOUND OR f.status <> (CASE WHEN p_as = 'restore' THEN 'ignored' ELSE 'new' END) THEN
        result := 'gone';
        RETURN NEXT;
        CONTINUE;
      END IF;
      IF p_as IN ('ignore', 'restore') THEN
        PERFORM app._found_decide(v, CASE WHEN p_as = 'ignore' THEN 'ignored' ELSE 'new' END, NULL, NULL);
        result := 'done';
        RETURN NEXT;
        CONTINUE;
      END IF;
      SELECT * INTO k FROM app._found_known_one(f.phone_keys, f.emails);
      IF k.customer_id IS NOT NULL OR (p_as = 'prospect' AND k.opportunity_id IS NOT NULL) THEN
        PERFORM app._found_decide(v, p_as, k.customer_id, CASE WHEN k.customer_id IS NULL THEN k.opportunity_id END);
        result := 'known';
        RETURN NEXT;
        CONTINUE;
      END IF;
      BEGIN
        v_customer := NULL;
        v_opp := NULL;
        IF p_as = 'client' THEN
          -- "Atlas SARL (Karim Alami)": found by both names; the company's name is the one on the invoice
          v_name := CASE WHEN f.company_name = '' OR app.search_fold(f.company_name) = app.search_fold(f.name) THEN f.name ELSE f.company_name || ' (' || f.name || ')' END;
          v_customer := app.create_customer_once(v, v_name, 'placeholder:web',
            jsonb_strip_nulls(jsonb_build_object('legal_name', nullif(f.company_name, ''), 'phone', nullif(f.phone, ''), 'city', nullif(f.city, ''))) || jsonb_build_object('is_company', f.company_name <> ''));
          IF f.email <> '' THEN
            PERFORM app.set_customer_mail(v_customer, f.email, 'fr', false);
          END IF;
        ELSE
          v_opp := app.opportunity_create_once(v, CASE WHEN f.company_name = '' THEN f.name ELSE f.company_name END, NULL,
            jsonb_build_object('contact_name', f.name, 'partner_name', f.company_name, 'phone', f.phone, 'email', f.email, 'city', f.city, 'source', 'other'));
        END IF;
        PERFORM app._found_decide(v, p_as, v_customer, v_opp);
        result := 'done';
      EXCEPTION WHEN raise_exception THEN
        IF SQLERRM = 'duplicate_partner' THEN
          result := 'same_name';
        ELSIF SQLERRM IN ('invalid_event', 'invalid_input') THEN
          result := 'invalid';
        ELSE
          RAISE;
        END IF;
      END;
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- ---- Google ----------------------------------------------------------------------------------------------

CREATE FUNCTION app.contact_sources_status() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    -- reading: only when a round can really take it (same conditions as auth.contact_sync_claim)
    RETURN (SELECT jsonb_build_object('email', x.account_email, 'broken', x.token_sealed IS NULL, 'lastSyncAt', x.last_sync_at, 'hasContacts', x.has_contacts, 'hasOther', x.has_other,
                                      'syncing', x.token_sealed IS NOT NULL AND x.fails = 0 AND (x.next_at <= now() OR coalesce(x.claim_until > now(), false))
                                                 AND app._job_access_ok(x.company_id) AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = x.company_id AND c.plan_tier IN ('pro', 'marches')),
                                      'failing', x.fails > 0, 'listFull', x.list_full)
              FROM public.contact_connections x WHERE x.company_id = app.current_company_id() AND x.user_id = app.current_user_id());
  END
  $$;

CREATE FUNCTION app.contact_connect_begin(p_state_hash text, p_verifier_sealed text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    DELETE FROM public.contact_connect_states s
     WHERE s.expires_at <= now()
        OR (s.company_id = app.current_company_id() AND s.user_id = app.current_user_id()
            AND s.state_hash NOT IN (SELECT y.state_hash FROM public.contact_connect_states y
                                      WHERE y.company_id = app.current_company_id() AND y.user_id = app.current_user_id() ORDER BY y.expires_at DESC LIMIT 4));
    INSERT INTO public.contact_connect_states (state_hash, company_id, user_id, verifier_sealed, expires_at)
    VALUES (p_state_hash, app.current_company_id(), app.current_user_id(), p_verifier_sealed, now() + interval '10 minutes');
  END
  $$;

-- The answer of Google belongs to the person and company that left, once.
CREATE FUNCTION app.contact_connect_take(p_state_hash text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v text;
  BEGIN
    PERFORM app._contacts_guard();
    DELETE FROM public.contact_connect_states s
     WHERE s.state_hash = p_state_hash AND s.company_id = app.current_company_id() AND s.user_id = app.current_user_id() AND s.expires_at > now()
    RETURNING s.verifier_sealed INTO v;
    IF v IS NULL THEN
      RAISE EXCEPTION 'stale';
    END IF;
    RETURN v;
  END
  $$;

-- What Google gave goes with the connection: contacts not sorted yet leave, ignored ones lose their details. A contact the phone
-- brought too stays: the person added it themselves.
CREATE FUNCTION app._contact_google_forget(p_company uuid, p_user uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid[];
  BEGIN
    UPDATE public.found_contacts x SET name = NULL, company_name = '', phone = '', email = '', city = '', phone_keys = '{}', emails = '{}'
     WHERE x.company_id = p_company AND x.user_id = p_user AND x.status = 'ignored' AND x.name IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM public.found_contact_origins o WHERE o.contact_id = x.id AND o.source = 'phone');
    WITH gone AS (
      DELETE FROM public.found_contact_origins o USING public.found_contacts x
       WHERE o.company_id = p_company AND o.user_id = p_user AND o.source <> 'phone' AND x.id = o.contact_id AND x.name IS NOT NULL
      RETURNING o.contact_id)
    SELECT array_agg(g.contact_id) INTO v FROM gone g;
    PERFORM app._found_settle(v);
  END
  $$;

-- Taking the key back at Google ends it for the whole account: only when no other company of the same person still uses it.
CREATE FUNCTION app._contact_revocable(p_connection uuid, p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT NOT EXISTS (SELECT 1 FROM public.contact_connections x WHERE x.id IS DISTINCT FROM p_connection AND lower(x.account_email) = lower(p_email) AND x.token_sealed IS NOT NULL)
  $$;

-- Returns the old key to take back at Google, if another account was connected before.
CREATE FUNCTION app.contact_connect_save(p_email text, p_token_sealed text, p_has_contacts boolean, p_has_other boolean) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    u uuid := app.current_user_id();
    o public.contact_connections;
    v_revoke text;
  BEGIN
    PERFORM app._contacts_guard();
    IF p_token_sealed IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('contact_connection:' || c || u, 0));
    SELECT * INTO o FROM public.contact_connections x WHERE x.company_id = c AND x.user_id = u FOR UPDATE;
    IF FOUND THEN
      IF lower(o.account_email) <> lower(p_email) THEN
        PERFORM app._contact_google_forget(c, u);
        v_revoke := CASE WHEN app._contact_revocable(o.id, o.account_email) THEN o.token_sealed END;
      END IF;
      DELETE FROM public.contact_connections x WHERE x.id = o.id;
    END IF;
    INSERT INTO public.contact_connections (company_id, user_id, account_email, token_sealed, has_contacts, has_other)
    VALUES (c, u, p_email, p_token_sealed, p_has_contacts, p_has_other);
    RETURN v_revoke;
  END
  $$;

-- Taking one's own key back is always possible: without the right on the CRM any more, on a lower plan, on a read-only account.
CREATE FUNCTION app.contact_sources_disconnect() RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    o public.contact_connections;
  BEGIN
    PERFORM app.require_member();
    DELETE FROM public.contact_connections x WHERE x.company_id = app.current_company_id() AND x.user_id = app.current_user_id() RETURNING * INTO o;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    PERFORM app._contact_google_forget(o.company_id, o.user_id);
    RETURN CASE WHEN app._contact_revocable(o.id, o.account_email) THEN o.token_sealed END;
  END
  $$;

-- "Actualiser": at most once a minute.
CREATE FUNCTION app.contact_sources_refresh() RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    UPDATE public.contact_connections x SET next_at = now(), fails = 0
     WHERE x.company_id = app.current_company_id() AND x.user_id = app.current_user_id() AND x.token_sealed IS NOT NULL
       AND x.next_at > now() AND coalesce(x.claim_until <= now(), true) AND coalesce(x.last_sync_at < now() - interval '1 minute', true);
  END
  $$;

-- The connections due now, each taken for ten minutes: two servers never read the same one.
CREATE FUNCTION auth.contact_sync_claim(p_limit integer)
  RETURNS TABLE (id uuid, claim uuid, company_id uuid, user_id uuid, account_email text, token_sealed text, has_contacts boolean, has_other boolean, contacts_sync text, other_sync text)
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH due AS (
      SELECT x.id FROM public.contact_connections x
        JOIN public.memberships m ON m.company_id = x.company_id AND m.user_id = x.user_id AND m.active
        JOIN public.users u ON u.id = x.user_id AND u.active
        JOIN public.companies c ON c.id = x.company_id AND c.plan_tier IN ('pro', 'marches')
       WHERE x.token_sealed IS NOT NULL AND x.next_at <= now() AND coalesce(x.claim_until <= now(), true) AND app._job_access_ok(x.company_id)
       ORDER BY x.next_at LIMIT p_limit FOR UPDATE OF x SKIP LOCKED)
    UPDATE public.contact_connections x SET claim = gen_random_uuid(), claimed_at = now(), claim_until = now() + interval '10 minutes'
      FROM due WHERE x.id = due.id
    RETURNING x.id, x.claim, x.company_id, x.user_id, x.account_email, x.token_sealed, x.has_contacts, x.has_other, x.contacts_sync, x.other_sync
  $$;

-- One page of Google, written as the person. Disconnected or taken by another server meanwhile: stale, nothing written.
CREATE FUNCTION app.contact_sync_page(p_id uuid, p_claim uuid, p_source text, p_rows jsonb, p_deleted text[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._contacts_guard();
    IF p_source IS NULL OR p_source NOT IN ('google', 'google_other') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.contact_connections x SET claim_until = now() + interval '10 minutes'
     WHERE x.id = p_id AND x.claim = p_claim AND x.company_id = app.current_company_id() AND x.user_id = app.current_user_id();
    IF NOT FOUND THEN
      RAISE EXCEPTION 'stale';
    END IF;
    PERFORM app._found_unlink(app.current_company_id(), app.current_user_id(), p_source, p_deleted);
    RETURN app._found_put(p_source, p_rows);
  END
  $$;

-- p_result: ok | retry | broken (Google refuses the key) | no_right (the person lost the right: looked at again tomorrow)
-- | stopped (this server is closing: the next one starts again at once).
CREATE FUNCTION auth.contact_sync_done(p_id uuid, p_claim uuid, p_result text, p_contacts_sync text, p_other_sync text, p_full text[], p_list_full boolean) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    x public.contact_connections;
    v uuid[];
  BEGIN
    SELECT * INTO x FROM public.contact_connections y WHERE y.id = p_id AND y.claim = p_claim FOR UPDATE;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF p_result = 'ok' THEN
      -- a full read: what Google no longer has leaves the list
      WITH gone AS (
        DELETE FROM public.found_contact_origins o USING public.found_contacts f
         WHERE o.company_id = x.company_id AND o.user_id = x.user_id AND o.source = ANY (p_full) AND o.source <> 'phone' AND o.seen_at < x.claimed_at
           AND f.id = o.contact_id AND f.status = 'new'
        RETURNING o.contact_id)
      SELECT array_agg(g.contact_id) INTO v FROM gone g;
      PERFORM app._found_settle(v);
    END IF;
    UPDATE public.contact_connections y
       SET claim = NULL, claimed_at = NULL, claim_until = NULL,
           contacts_sync = CASE WHEN p_result = 'ok' THEN p_contacts_sync ELSE y.contacts_sync END,
           other_sync = CASE WHEN p_result = 'ok' THEN p_other_sync ELSE y.other_sync END,
           last_sync_at = CASE WHEN p_result = 'ok' THEN now() ELSE y.last_sync_at END,
           token_sealed = CASE WHEN p_result = 'broken' THEN NULL ELSE y.token_sealed END,
           fails = CASE p_result WHEN 'ok' THEN 0 WHEN 'stopped' THEN y.fails ELSE y.fails + 1 END,
           list_full = CASE WHEN p_result = 'ok' THEN p_list_full ELSE y.list_full END,
           next_at = now() + CASE p_result WHEN 'ok' THEN interval '1 hour' WHEN 'stopped' THEN interval '0' WHEN 'retry' THEN least(interval '5 minutes' * power(2, least(y.fails, 9)), interval '1 day') ELSE interval '1 day' END
     WHERE y.id = p_id;
    RETURN true;
  END
  $$;

-- May this account's key be taken back at Google? Asked when a connection could not be finished.
CREATE FUNCTION auth.contact_account_free(p_email text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$ SELECT app._contact_revocable(NULL, p_email) $$;

-- Every hour: ignored for 30 days -> only the fingerprints stay; people who left -> their list and their key go; an account that
-- could not be read for 30 days (right lost, plan ended, access cut) -> as if disconnected. Returns the keys to take back.
-- p_google false (Google is off on this server): the lists are cleaned all the same, but no key is dropped that could not be taken
-- back at Google; the connections wait for the day Google is on again.
CREATE FUNCTION auth.contact_sources_purge(p_google boolean) RETURNS TABLE (company_id uuid, user_id uuid, token_sealed text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    x public.contact_connections;
  BEGIN
    UPDATE public.found_contacts f SET name = NULL, company_name = '', phone = '', email = '', city = '', phone_keys = '{}', emails = '{}'
     WHERE f.status = 'ignored' AND f.name IS NOT NULL AND f.decided_at < now() - interval '30 days';
    DELETE FROM public.contact_connect_states s WHERE s.expires_at <= now();
    DELETE FROM public.found_contacts f USING public.memberships m, public.users u
     WHERE m.company_id = f.company_id AND m.user_id = f.user_id AND u.id = f.user_id AND NOT (m.active AND u.active);
    IF NOT coalesce(p_google, false) THEN
      RETURN;
    END IF;
    FOR x IN DELETE FROM public.contact_connections y USING public.memberships m, public.users u
              WHERE m.company_id = y.company_id AND m.user_id = y.user_id AND u.id = y.user_id AND NOT (m.active AND u.active) RETURNING y.* LOOP
      IF x.token_sealed IS NOT NULL AND app._contact_revocable(x.id, x.account_email) THEN
        company_id := x.company_id;
        user_id := x.user_id;
        token_sealed := x.token_sealed;
        RETURN NEXT;
      END IF;
    END LOOP;
    FOR x IN DELETE FROM public.contact_connections y
              WHERE coalesce(y.last_sync_at, y.created_at) < now() - interval '30 days' AND coalesce(y.claim_until <= now(), true) RETURNING y.* LOOP
      PERFORM app._contact_google_forget(x.company_id, x.user_id);
      IF x.token_sealed IS NOT NULL AND app._contact_revocable(x.id, x.account_email) THEN
        company_id := x.company_id;
        user_id := x.user_id;
        token_sealed := x.token_sealed;
        RETURN NEXT;
      END IF;
    END LOOP;
  END
  $$;

DO $grants$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['_contacts_guard()', '_found_mine(text)', '_found_known()', '_found_known_one(text[],text[])', '_found_lock(uuid)', '_found_decide(uuid,text,uuid,uuid)',
                           'contact_sources_import(jsonb)', 'contact_sources_list(text,text,integer,integer)', 'contact_sources_edit(uuid,text,text,text,text,text)',
                           'contact_sources_sort(uuid[],text)', 'contact_sources_status()', 'contact_connect_begin(text,text)', 'contact_connect_take(text)',
                           'contact_connect_save(text,text,boolean,boolean)', 'contact_sources_disconnect()', 'contact_sources_refresh()',
                           'contact_sync_page(uuid,uuid,text,jsonb,text[])'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION app.%s TO app_user', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['_contact_text(text,integer)', '_contact_phone(text)', '_contact_phone_keys(text[])', '_contact_emails(text[])', '_contact_prints(uuid,uuid,text[],text[])',
                           '_found_put(text,jsonb)', '_found_settle(uuid[])', '_found_unlink(uuid,uuid,text,text[])', '_contact_google_forget(uuid,uuid)', '_contact_revocable(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION app.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION app.%s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['contact_sync_claim(integer)', 'contact_sync_done(uuid,uuid,text,text,text,text[],boolean)', 'contact_account_free(text)', 'contact_sources_purge(boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION auth.%s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION auth.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION auth.%s TO app_auth', f);
  END LOOP;
END $grants$;
