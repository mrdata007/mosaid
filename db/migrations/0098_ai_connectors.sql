-- 0098: AI connectors (MCP step M1, docs/superpowers/plans/2026-11-18-plan-mcp.md §3.1, §3.3, §4).
-- REVIEW STOP (security): a second kind of login (OAuth 2.1 tokens for Claude / ChatGPT), and
-- app.has_permission / app.is_owner / app.my_permissions restated.
--
-- 1. Permissions. New column permissions.connector_safe: the codes an AI connector session may use
--    (reads, plus the two codes the draft tools of M3 need: sales.manage, purchases.manage, and the
--    draft codes purchases.draft / site_requests.draft). Everything else answers false through a
--    connector, OWNER INCLUDED: every *.post, payments / supplier payments record, stock.post /
--    stock.correct, cash.manage, expenses.confirm, production.*, users.manage, company.edit,
--    catalog.edit, costs.edit, wages.*, employees.*, Drive writes, chatter.post, partners.edit,
--    text.check, projects.*, sites.manage, ai_log.view, audit.view, connectors.link.
--    New code connectors.link (Ali 2026-11-18, decision 3): may link an AI assistant. Held by the
--    owner only (is_owner = every code); in NO template (admin included); the CEO ticks it on a role.
-- 2. enrolled_devices.kind: phone | web | shop | connector. Existing rows: shop (device secret marked
--    shop) or phone (a browser enrolled before 0098 cannot be told apart from a phone: it stays
--    'phone'). From now on a browser enrolment marks 'web' (auth.redeem_web_enrolment) and a shop
--    secret marks 'shop' (trigger). kind only moves phone -> web | shop; a connector never gets a
--    device secret (trigger), so it can never log in with a PIN or hold a session.
--    A CONNECTION = one enrolled_devices row of kind 'connector' (one person, one company, one
--    assistant): it shows in devices.list (now with `kind`) and devices.revoke cuts it.
-- 3. Restated (same answers for every non-connector session):
--      app.has_permission(code)  ... AND (code is connector_safe OR the current device is not a connector)
--      app.my_permissions()      same filter
--      app.is_owner()            false for a connector device (every owner-only function refuses it)
-- 4. Company switches (owner only; the API asks a fresh PIN): companies.ai_connectors_allowed
--    ("Connecteurs IA autorisés", off), ai_vendors (claude / chatgpt ticked), the consent text version,
--    who and when; ai_drafts_allowed ("Brouillons autorisés", off; read by M3's draft tools).
-- 5. OAuth 2.1 authorization server state (schema auth, hashes only, no app_user access):
--    oauth_clients (DCR or CIMD; vendor), oauth_requests (10 min, the consent page's handle),
--    oauth_codes (60 s, single use, PKCE S256 challenge, bound to client / redirect / resource),
--    connectors (the connection: scopes, resource, 90 days), connector_tokens (access 30 min, refresh
--    rotating, 30 days sliding, capped at the connection's 90 days; a rotated refresh token replayed
--    after a 30 s grace kills the connection; a replayed code kills what it made).
-- 6. auth.connector_context(access_hash): the per-call check. Token live, connection live (device not
--    revoked, < 90 days), person active, not a shop account, PIN set and not locked, membership
--    active, company switch on, vendor ticked (or the dev-only 'inspector' vendor, which the API
--    accepts only with MCP_DEV_LOOPBACK), and the person's role still holds connectors.link. Nothing
--    is cached in the token: a change applies at the next call.
-- 7. public.ai_tool_calls: one row per AI call (begin = 'pending' row BEFORE the work; end = result),
--    plus linked / revoked / replay / refused events. Readable with ai_log.view; no app_user write.
--    Rate limits are counted on it (auth.connector_begin_call): refused calls (result 'rate_limited')
--    never count, and at most one such row is written per minute per (token, IP) (limit_key).
-- 8. Review fixes (security review M1, edited in place before merge):
--    - the consent screen's identity is the VENDOR taken from the redirect URI's host (Claude /
--      ChatGPT), never the free-text DCR client_name (sent only as a secondary, unverified label);
--    - a request handle is bound to the first browser device that opens it (oauth_requests.viewer_device):
--      approve / deny / read from another device -> not_found;
--    - "Brouillons autorisés" is re-read at every call: connector_context drops mosaid.draft while off;
--    - app.drive_level: the owner's "write everywhere" shortcut does not apply through a connector
--      (owner via connector = the normal folder-rule path, drive.upload is not connector-safe);
--    - app.purge_oauth(days) for `npm run purge-oauth` (expired requests / codes, dead tokens, unused
--      DCR clients, stale CIMD cache rows).

-- ---------------------------------------------------------------------------------------------
-- 1. Permissions
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.permissions ADD COLUMN connector_safe boolean NOT NULL DEFAULT false;

UPDATE public.permissions SET connector_safe = true
 WHERE code IN ('numbering.view', 'stock.view_movements', 'stock_value.view', 'purchase_prices.view',
                'sale_prices.view', 'costs.view', 'partners.view', 'purchases.draft', 'purchases.view',
                'purchases.manage', 'sales.view', 'sales.manage', 'cash.view', 'payments.view',
                'supplier_payments.view', 'expenses.view', 'vat.view', 'sites.view', 'sites.view_all',
                'site_requests.draft', 'drive.view');

INSERT INTO public.permissions (code, requires, shop_safe, connector_safe) VALUES
  ('connectors.link', '{}', false, false);

-- ---------------------------------------------------------------------------------------------
-- 2. Device kind
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.enrolled_devices
  ADD COLUMN kind text NOT NULL DEFAULT 'phone' CHECK (kind IN ('phone', 'web', 'shop', 'connector'));

UPDATE public.enrolled_devices d SET kind = 'shop'
  FROM auth.device_secrets ds
 WHERE ds.device_id = d.id AND ds.is_shop;

CREATE FUNCTION app.tg_device_kind() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NEW.kind IS DISTINCT FROM OLD.kind AND NOT (OLD.kind = 'phone' AND NEW.kind IN ('web', 'shop')) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_device_kind() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_device_kind() FROM PUBLIC;
CREATE TRIGGER device_kind BEFORE UPDATE OF kind ON public.enrolled_devices
  FOR EACH ROW EXECUTE FUNCTION app.tg_device_kind();

-- A device secret (PIN login, shop session) never belongs to a connector; a shop secret marks the device.
CREATE FUNCTION auth.tg_device_secret_kind() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = NEW.device_id AND d.kind = 'connector') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NEW.is_shop THEN
      UPDATE public.enrolled_devices d SET kind = 'shop' WHERE d.id = NEW.device_id AND d.kind = 'phone';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION auth.tg_device_secret_kind() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION auth.tg_device_secret_kind() FROM PUBLIC;
CREATE TRIGGER device_secret_kind BEFORE INSERT ON auth.device_secrets
  FOR EACH ROW EXECUTE FUNCTION auth.tg_device_secret_kind();

-- 0043's redeem_web_enrolment, now marking the new device as a browser.
CREATE OR REPLACE FUNCTION auth.redeem_web_enrolment(p_code_hash text, p_secret_hash text)
  RETURNS TABLE (device_id uuid, needs_pin boolean)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    r record;
  BEGIN
    -- is_shop never changes on an enrolment row, so checking first is race-free.
    IF EXISTS (SELECT 1 FROM auth.enrolments en WHERE en.code_hash = p_code_hash AND en.is_shop) THEN
      RETURN;
    END IF;
    FOR r IN SELECT x.device_id, x.needs_pin FROM auth.redeem_enrolment(p_code_hash, p_secret_hash) x LOOP
      UPDATE public.enrolled_devices d SET kind = 'web' WHERE d.id = r.device_id AND d.kind = 'phone';
      device_id := r.device_id;
      needs_pin := r.needs_pin;
      RETURN NEXT;
    END LOOP;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. has_permission / my_permissions / is_owner restated
-- ---------------------------------------------------------------------------------------------

-- True when the current request runs for an AI connector (its device is a connector row).
CREATE FUNCTION app.is_connector() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1 FROM public.enrolled_devices d
       WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector')
  $$;

-- 0012's body, plus: through a connector only connector-safe codes (owner included).
CREATE OR REPLACE FUNCTION app.has_permission(p_code text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        JOIN public.permissions p ON p.code = p_code
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND (r.is_owner OR EXISTS (
               SELECT 1 FROM public.role_permissions rp
                WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
         -- Inlined (not app.is_connector()): no nested definer call on the hot path; evaluated only
         -- for a code that is not connector-safe (measured, review M1).
         AND (p.connector_safe OR NOT EXISTS (SELECT 1 FROM public.enrolled_devices d
                               WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector'))
    )
  $$;

-- 0012's body, plus: false through a connector (owner-only functions refuse an AI assistant).
CREATE OR REPLACE FUNCTION app.is_owner() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = app.current_company_id()
         AND m.user_id = app.current_user_id()
         AND r.active
         AND r.is_owner
         AND NOT EXISTS (SELECT 1 FROM public.enrolled_devices d
                               WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector')
    )
  $$;

-- 0012's body, plus the connector filter (the tiles an assistant may talk about).
CREATE OR REPLACE FUNCTION app.my_permissions() RETURNS text[]
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    -- The connector test once per call (a one-row CTE), not once per catalogue code.
    WITH dev AS (
      SELECT EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = nullif(current_setting('app.device_id', true), '')::uuid AND d.kind = 'connector') AS connector
    )
    SELECT coalesce(array_agg(p.code ORDER BY p.code COLLATE "C"), '{}')
      FROM public.permissions p, dev
     WHERE (p.connector_safe OR NOT dev.connector)
       AND EXISTS (
       SELECT 1
         FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = app.current_company_id()
          AND m.user_id = app.current_user_id()
          AND r.active
          AND (r.is_owner OR EXISTS (
                SELECT 1 FROM public.role_permissions rp
                 WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = p.code))
     )
  $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Company switches
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies
  ADD COLUMN ai_connectors_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_drafts_allowed boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_vendors text[] NOT NULL DEFAULT '{}' CHECK (ai_vendors <@ ARRAY['claude', 'chatgpt']::text[]),
  ADD COLUMN ai_consent_version text CHECK (ai_consent_version IS NULL OR (btrim(ai_consent_version) <> '' AND length(ai_consent_version) <= 40)),
  ADD COLUMN ai_consent_by uuid,
  ADD COLUMN ai_consent_at timestamptz;

-- ---------------------------------------------------------------------------------------------
-- 5. OAuth tables (schema auth: no grant to anyone, RLS on with no policy, app_owner owns them)
-- ---------------------------------------------------------------------------------------------

-- A client of the authorization server. DCR: client_id made by the API ('mcpc_' + random);
-- CIMD: client_id = the https URL of its metadata document (fetched from an allow-listed host only).
CREATE TABLE auth.oauth_clients (
  client_id     text PRIMARY KEY CHECK (length(client_id) BETWEEN 1 AND 300),
  registration  text NOT NULL CHECK (registration IN ('dcr', 'cimd')),
  vendor        text NOT NULL CHECK (vendor IN ('claude', 'chatgpt', 'inspector')),
  client_name   text NOT NULL CHECK (btrim(client_name) <> '' AND length(client_name) <= 100),
  redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
  created_at    timestamptz NOT NULL DEFAULT now(),
  refreshed_at  timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);

-- /oauth/authorize, checked and kept 10 minutes; the consent page holds an opaque handle (hash here).
CREATE TABLE auth.oauth_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  req_hash       text NOT NULL UNIQUE CHECK (req_hash ~ '^[0-9a-f]{64}$'),
  client_id      text NOT NULL REFERENCES auth.oauth_clients (client_id),
  redirect_uri   text NOT NULL CHECK (length(redirect_uri) <= 500),
  code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  state          text CHECK (length(state) <= 500),
  scopes         text[] NOT NULL CHECK (scopes <@ ARRAY['mosaid.read', 'mosaid.draft']::text[]),
  resource       text NOT NULL CHECK (length(resource) <= 300),
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  decided_at     timestamptz,
  decision       text CHECK (decision IN ('approved', 'denied')),
  decided_by     uuid,
  company_id     uuid REFERENCES public.companies (id),
  -- The first browser device that opened the consent screen; only it may approve or deny.
  viewer_device  uuid REFERENCES public.enrolled_devices (id),
  CHECK ((decided_at IS NULL) = (decision IS NULL))
);

-- One-time code: 60 seconds, single use, bound to client, redirect URI, PKCE challenge and resource.
CREATE TABLE auth.oauth_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash      text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  request_id     uuid NOT NULL UNIQUE REFERENCES auth.oauth_requests (id),
  client_id      text NOT NULL REFERENCES auth.oauth_clients (client_id),
  redirect_uri   text NOT NULL,
  code_challenge text NOT NULL,
  resource       text NOT NULL,
  scopes         text[] NOT NULL,
  company_id     uuid NOT NULL,
  user_id        uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

-- The connection (one enrolled_devices row of kind 'connector').
CREATE TABLE auth.connectors (
  device_id    uuid PRIMARY KEY REFERENCES public.enrolled_devices (id),
  company_id   uuid NOT NULL,
  user_id      uuid NOT NULL,
  client_id    text NOT NULL REFERENCES auth.oauth_clients (client_id),
  vendor       text NOT NULL CHECK (vendor IN ('claude', 'chatgpt', 'inspector')),
  scopes       text[] NOT NULL CHECK (scopes <@ ARRAY['mosaid.read', 'mosaid.draft']::text[] AND 'mosaid.read' = ANY (scopes)),
  resource     text NOT NULL,
  code_id      uuid NOT NULL UNIQUE REFERENCES auth.oauth_codes (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  FOREIGN KEY (company_id, device_id) REFERENCES public.enrolled_devices (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX connectors_company_idx ON auth.connectors (company_id);

CREATE TABLE auth.connector_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id   uuid NOT NULL REFERENCES auth.connectors (device_id),
  kind        text NOT NULL CHECK (kind IN ('access', 'refresh')),
  token_hash  text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  parent_id   uuid REFERENCES auth.connector_tokens (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  rotated_at  timestamptz,
  revoked_at  timestamptz,
  CHECK (kind = 'refresh' OR rotated_at IS NULL)
);
CREATE INDEX connector_tokens_device_idx ON auth.connector_tokens (device_id);
CREATE INDEX connector_tokens_parent_idx ON auth.connector_tokens (parent_id);

ALTER TABLE auth.oauth_clients OWNER TO app_owner;
ALTER TABLE auth.oauth_requests OWNER TO app_owner;
ALTER TABLE auth.oauth_codes OWNER TO app_owner;
ALTER TABLE auth.connectors OWNER TO app_owner;
ALTER TABLE auth.connector_tokens OWNER TO app_owner;
ALTER TABLE auth.oauth_clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.oauth_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.oauth_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.connectors ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth.connector_tokens ENABLE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------
-- 7. Audit of AI calls
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.ai_tool_calls (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  user_id          uuid,
  device_id        uuid REFERENCES public.enrolled_devices (id),
  vendor           text,
  client_name      text,
  event            text NOT NULL CHECK (event IN ('tool_call', 'linked', 'revoked', 'replay')),
  tool             text CHECK (tool ~ '^[a-z_]{1,64}$'),
  ops              text[] NOT NULL DEFAULT '{}',
  args_fingerprint text CHECK (args_fingerprint ~ '^[0-9a-f]{64}$'),
  args_summary     text CHECK (length(args_summary) <= 300),
  result           text NOT NULL CHECK (result ~ '^[a-z_]{1,40}$'),
  row_count        integer CHECK (row_count >= 0),
  bytes            integer CHECK (bytes >= 0),
  duration_ms      integer CHECK (duration_ms >= 0),
  created_id       uuid,
  -- Refused calls only: hash of (token hash, IP), one 'rate_limited' row per minute per key.
  limit_key        text CHECK (limit_key ~ '^[0-9a-f]{64}$'),
  at               timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz
);
CREATE INDEX ai_tool_calls_device_idx ON public.ai_tool_calls (device_id, at);
CREATE INDEX ai_tool_calls_company_idx ON public.ai_tool_calls (company_id, at);
CREATE INDEX ai_tool_calls_limit_idx ON public.ai_tool_calls (limit_key, at) WHERE limit_key IS NOT NULL;
ALTER TABLE public.ai_tool_calls OWNER TO app_owner;
ALTER TABLE public.ai_tool_calls ENABLE ROW LEVEL SECURITY;
CREATE POLICY ai_tool_calls_select ON public.ai_tool_calls FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('ai_log.view')));
GRANT SELECT ON public.ai_tool_calls TO app_user;

-- A row only moves from 'pending' to its result, once; nothing is deleted within 12 months.
CREATE FUNCTION app.tg_ai_tool_calls_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'DELETE' THEN
      IF OLD.at > now() - interval '12 months' THEN
        RAISE EXCEPTION 'immutable_row';
      END IF;
      RETURN OLD;
    END IF;
    IF OLD.result <> 'pending' OR NEW.result = 'pending'
       OR (NEW.id, NEW.company_id, NEW.user_id, NEW.device_id, NEW.event, NEW.tool, NEW.args_fingerprint, NEW.args_summary, NEW.at)
          IS DISTINCT FROM (OLD.id, OLD.company_id, OLD.user_id, OLD.device_id, OLD.event, OLD.tool, OLD.args_fingerprint, OLD.args_summary, OLD.at) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
ALTER FUNCTION app.tg_ai_tool_calls_guard() OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tg_ai_tool_calls_guard() FROM PUBLIC;
CREATE TRIGGER ai_tool_calls_guard BEFORE UPDATE OR DELETE ON public.ai_tool_calls
  FOR EACH ROW EXECUTE FUNCTION app.tg_ai_tool_calls_guard();

-- ---------------------------------------------------------------------------------------------
-- 6. Connection checks and token functions (EXECUTE: app_auth only)
-- ---------------------------------------------------------------------------------------------

-- The person's role holds connectors.link (owner role = every code). Membership and role active.
CREATE FUNCTION auth._may_link(p_company uuid, p_user uuid) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.memberships m
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
       WHERE m.company_id = p_company AND m.user_id = p_user AND m.active AND r.active
         AND (r.is_owner OR EXISTS (
               SELECT 1 FROM public.role_permissions rp
                WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = 'connectors.link')))
  $$;

-- The person may hold a connection now: active, not a shop account, PIN set and not locked, member,
-- role holds connectors.link, company switch on, vendor ticked ('inspector' = dev only, the API's call).
CREATE FUNCTION auth._may_connect(p_company uuid, p_user uuid, p_vendor text) RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT EXISTS (
      SELECT 1
        FROM public.users u
        JOIN public.memberships m ON m.user_id = u.id AND m.company_id = p_company
        JOIN public.companies co ON co.id = p_company
        JOIN auth.credentials c ON c.user_id = u.id
       WHERE u.id = p_user
         AND u.active AND NOT u.is_shop_account AND m.active
         AND c.pin_hash IS NOT NULL AND c.locked_at IS NULL
         AND co.ai_connectors_allowed
         AND (p_vendor = ANY (co.ai_vendors) OR p_vendor = 'inspector'))
      AND auth._may_link(p_company, p_user)
  $$;

-- A live connection (device not revoked, < 90 days, person may still connect).
CREATE FUNCTION auth._live_connection(p_device uuid)
  RETURNS TABLE (device_id uuid, company_id uuid, user_id uuid, client_id text, vendor text, client_name text,
                 scopes text[], resource text, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT cn.device_id, cn.company_id, cn.user_id, cn.client_id, cn.vendor, cl.client_name,
           -- "Brouillons autorisés" re-read at every call: off -> the draft scope is not there.
           CASE WHEN co.ai_drafts_allowed THEN cn.scopes ELSE array_remove(cn.scopes, 'mosaid.draft') END,
           cn.resource, cn.expires_at
      FROM auth.connectors cn
      JOIN auth.oauth_clients cl ON cl.client_id = cn.client_id
      JOIN public.companies co ON co.id = cn.company_id
      JOIN public.enrolled_devices d ON d.id = cn.device_id AND d.company_id = cn.company_id AND d.kind = 'connector'
     WHERE cn.device_id = p_device
       AND d.revoked_at IS NULL
       AND cn.expires_at > now()
       AND auth._may_connect(cn.company_id, cn.user_id, cn.vendor)
  $$;

-- The per-call check. No row = no valid token (401).
CREATE FUNCTION auth.connector_context(p_access_hash text)
  RETURNS TABLE (user_id uuid, company_id uuid, device_id uuid, client_id text, vendor text, client_name text,
                 scopes text[], resource text, expires_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT l.user_id, l.company_id, l.device_id, l.client_id, l.vendor, l.client_name, l.scopes, l.resource,
           least(t.expires_at, l.expires_at)
      FROM auth.connector_tokens t
      JOIN auth._live_connection(t.device_id) l ON true
     WHERE t.token_hash = p_access_hash
       AND t.kind = 'access'
       AND t.revoked_at IS NULL
       AND t.expires_at > now()
  $$;

CREATE FUNCTION auth._log(p_device uuid, p_event text, p_result text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, result, finished_at)
    SELECT cn.company_id, cn.user_id, cn.device_id, cn.vendor, cl.client_name, p_event, p_result, now()
      FROM auth.connectors cn JOIN auth.oauth_clients cl ON cl.client_id = cn.client_id
     WHERE cn.device_id = p_device
  $$;

-- Ends a connection: device revoked (devices.list shows it), every token revoked.
CREATE FUNCTION auth._kill_connection(p_device uuid, p_event text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.enrolled_devices d SET revoked_at = now() WHERE d.id = p_device AND d.kind = 'connector' AND d.revoked_at IS NULL;
    UPDATE auth.connector_tokens t SET revoked_at = now() WHERE t.device_id = p_device AND t.revoked_at IS NULL;
    PERFORM auth._log(p_device, p_event, 'ok');
  END
  $$;

-- Begin an AI call: counts the connection's calls (per minute, per day) and the company's (per day)
-- under a row lock on the connection, then writes the 'pending' audit row. Refused calls
-- ('rate_limited') never count toward a limit, and at most one 'rate_limited' row is written per
-- minute per (token, IP): a client hammering the endpoint adds no rows. No row = the token is not
-- valid (the API answers 401). limited: null = go on (call_id set); 'rate_limited' = refused
-- (call_id null when no row was written).
CREATE FUNCTION auth.connector_begin_call(p_access_hash text, p_tool text, p_ops text[], p_fingerprint text, p_summary text,
                                          p_ip text, p_max_minute integer, p_max_day integer, p_company_max_day integer)
  RETURNS TABLE (call_id bigint, limited text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    c record;
    v_id bigint;
    v_key text;
  BEGIN
    SELECT * INTO c FROM auth.connector_context(p_access_hash);
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM 1 FROM auth.connectors cn WHERE cn.device_id = c.device_id FOR UPDATE;
    IF (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 minute') >= p_max_minute
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.device_id = c.device_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_max_day
       OR (SELECT count(*) FROM public.ai_tool_calls a WHERE a.company_id = c.company_id AND a.event = 'tool_call' AND a.result <> 'rate_limited' AND a.at > now() - interval '1 day') >= p_company_max_day THEN
      v_key := encode(sha256(convert_to(p_access_hash || '|' || coalesce(p_ip, ''), 'UTF8')), 'hex');
      IF NOT EXISTS (SELECT 1 FROM public.ai_tool_calls a WHERE a.limit_key = v_key AND a.at > now() - interval '1 minute') THEN
        INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary,
                                          result, limit_key, finished_at)
          VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
                  left(p_summary, 300), 'rate_limited', v_key, now())
          RETURNING id INTO v_id;
      END IF;
      call_id := v_id;
      limited := 'rate_limited';
      RETURN NEXT;
      RETURN;
    END IF;
    INSERT INTO public.ai_tool_calls (company_id, user_id, device_id, vendor, client_name, event, tool, ops, args_fingerprint, args_summary, result)
      VALUES (c.company_id, c.user_id, c.device_id, c.vendor, c.client_name, 'tool_call', p_tool, coalesce(p_ops, '{}'), p_fingerprint,
              left(p_summary, 300), 'pending')
      RETURNING id INTO v_id;
    UPDATE auth.connectors cn SET last_used_at = now() WHERE cn.device_id = c.device_id;
    UPDATE auth.oauth_clients cl SET last_used_at = now() WHERE cl.client_id = c.client_id;
    call_id := v_id;
    limited := NULL;
    RETURN NEXT;
  END
  $$;

-- End an AI call: the pending row of this token's connection gets its result. false = not found.
CREATE FUNCTION auth.connector_end_call(p_access_hash text, p_call_id bigint, p_result text, p_ops text[], p_rows integer,
                                        p_bytes integer, p_ms integer, p_created_id uuid)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    UPDATE public.ai_tool_calls a
       SET result = p_result, ops = coalesce(p_ops, a.ops), row_count = p_rows, bytes = p_bytes, duration_ms = p_ms,
           created_id = p_created_id, finished_at = now()
      FROM auth.connector_tokens t
     WHERE a.id = p_call_id AND a.result = 'pending'
       AND t.token_hash = p_access_hash AND t.kind = 'access' AND t.device_id = a.device_id;
    RETURN FOUND;
  END
  $$;

-- Clients ------------------------------------------------------------------------------------------

CREATE FUNCTION auth.oauth_client(p_client_id text)
  RETURNS TABLE (registration text, vendor text, client_name text, redirect_uris text[], refreshed_at timestamptz)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
    SELECT c.registration, c.vendor, c.client_name, c.redirect_uris, c.refreshed_at FROM auth.oauth_clients c WHERE c.client_id = p_client_id
  $$;

-- DCR: a new client (a taken id -> false). CIMD: insert or refresh the cached document.
CREATE FUNCTION auth.oauth_save_client(p_client_id text, p_registration text, p_vendor text, p_name text, p_redirect_uris text[])
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF p_registration = 'dcr' THEN
      INSERT INTO auth.oauth_clients (client_id, registration, vendor, client_name, redirect_uris)
        VALUES (p_client_id, 'dcr', p_vendor, p_name, p_redirect_uris)
        ON CONFLICT (client_id) DO NOTHING;
      RETURN FOUND;
    END IF;
    INSERT INTO auth.oauth_clients (client_id, registration, vendor, client_name, redirect_uris)
      VALUES (p_client_id, 'cimd', p_vendor, p_name, p_redirect_uris)
      ON CONFLICT (client_id) DO UPDATE
        SET vendor = EXCLUDED.vendor, client_name = EXCLUDED.client_name, redirect_uris = EXCLUDED.redirect_uris, refreshed_at = now()
        WHERE auth.oauth_clients.registration = 'cimd';
    RETURN FOUND;
  END
  $$;

-- Authorization requests ---------------------------------------------------------------------------

CREATE FUNCTION auth.oauth_begin_request(p_req_hash text, p_client_id text, p_redirect_uri text, p_challenge text,
                                         p_state text, p_scopes text[], p_resource text)
  RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM auth.oauth_clients c WHERE c.client_id = p_client_id AND p_redirect_uri = ANY (c.redirect_uris)) THEN
      RETURN false;
    END IF;
    INSERT INTO auth.oauth_requests (req_hash, client_id, redirect_uri, code_challenge, state, scopes, resource, expires_at)
      VALUES (p_req_hash, p_client_id, p_redirect_uri, p_challenge, p_state, p_scopes, p_resource, now() + interval '10 minutes');
    RETURN true;
  END
  $$;

-- Code exchange: single use. A second use of a code kills the connection it made (RFC 6749 §10.5).
-- Wrong client / redirect / verifier / resource, expired code or a person who may no longer connect:
-- no row (the API answers invalid_grant); the code is burnt either way.
CREATE FUNCTION auth.oauth_exchange_code(p_code_hash text, p_client_id text, p_redirect_uri text, p_challenge text,
                                         p_resource text, p_access_hash text, p_refresh_hash text)
  RETURNS TABLE (scopes text[], access_expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    k auth.oauth_codes;
    cl auth.oauth_clients;
    v_dev uuid;
    v_label text;
    v_name text;
    v_access timestamptz := now() + interval '30 minutes';
    v_conn_end timestamptz := now() + interval '90 days';
  BEGIN
    SELECT * INTO k FROM auth.oauth_codes oc WHERE oc.code_hash = p_code_hash FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF k.used_at IS NOT NULL THEN
      SELECT cn.device_id INTO v_dev FROM auth.connectors cn WHERE cn.code_id = k.id;
      IF v_dev IS NOT NULL THEN
        PERFORM auth._kill_connection(v_dev, 'replay');
      END IF;
      RETURN;
    END IF;
    UPDATE auth.oauth_codes oc SET used_at = now() WHERE oc.id = k.id;
    IF k.expires_at <= now() OR k.client_id IS DISTINCT FROM p_client_id OR k.redirect_uri IS DISTINCT FROM p_redirect_uri
       OR k.code_challenge IS DISTINCT FROM p_challenge OR (p_resource IS NOT NULL AND p_resource IS DISTINCT FROM k.resource) THEN
      RETURN;
    END IF;
    SELECT * INTO cl FROM auth.oauth_clients c WHERE c.client_id = k.client_id;
    IF NOT auth._may_connect(k.company_id, k.user_id, cl.vendor) THEN
      RETURN;
    END IF;
    IF p_access_hash !~ '^[0-9a-f]{64}$' OR p_refresh_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    SELECT u.display_name INTO v_name FROM public.users u WHERE u.id = k.user_id;
    v_label := left(CASE cl.vendor WHEN 'claude' THEN 'Claude' WHEN 'chatgpt' THEN 'ChatGPT' ELSE 'MCP Inspector' END
                    || ' — ' || coalesce(v_name, '?'), 60);
    INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by, kind)
      VALUES (k.company_id, v_label, k.user_id, k.user_id, 'connector')
      RETURNING id INTO v_dev;
    INSERT INTO auth.connectors (device_id, company_id, user_id, client_id, vendor, scopes, resource, code_id, expires_at)
      VALUES (v_dev, k.company_id, k.user_id, k.client_id, cl.vendor, k.scopes, k.resource, k.id, v_conn_end);
    INSERT INTO auth.connector_tokens (device_id, kind, token_hash, expires_at)
      VALUES (v_dev, 'access', p_access_hash, v_access),
             (v_dev, 'refresh', p_refresh_hash, least(now() + interval '30 days', v_conn_end));
    UPDATE auth.oauth_clients c SET last_used_at = now() WHERE c.client_id = k.client_id;
    PERFORM auth._log(v_dev, 'linked', 'ok');
    scopes := k.scopes;
    access_expires_at := v_access;
    RETURN NEXT;
  END
  $$;

-- Refresh: rotation. A rotated token used again within 30 s (the client lost the answer) gets a new
-- pair and the pair made the first time is revoked; after 30 s it is a replay: the connection dies.
CREATE FUNCTION auth.oauth_refresh(p_refresh_hash text, p_client_id text, p_resource text, p_access_hash text, p_new_refresh_hash text)
  RETURNS TABLE (scopes text[], access_expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    t auth.connector_tokens;
    l record;
    v_access timestamptz := now() + interval '30 minutes';
  BEGIN
    SELECT * INTO t FROM auth.connector_tokens x WHERE x.token_hash = p_refresh_hash AND x.kind = 'refresh' FOR UPDATE;
    IF NOT FOUND OR t.revoked_at IS NOT NULL THEN
      RETURN;
    END IF;
    IF t.rotated_at IS NOT NULL THEN
      IF t.rotated_at < now() - interval '30 seconds' THEN
        PERFORM auth._kill_connection(t.device_id, 'replay');
        RETURN;
      END IF;
      UPDATE auth.connector_tokens x SET revoked_at = now() WHERE x.parent_id = t.id AND x.revoked_at IS NULL;
    END IF;
    IF t.expires_at <= now() THEN
      RETURN;
    END IF;
    SELECT * INTO l FROM auth._live_connection(t.device_id);
    IF NOT FOUND OR l.client_id IS DISTINCT FROM p_client_id OR (p_resource IS NOT NULL AND p_resource IS DISTINCT FROM l.resource) THEN
      RETURN;
    END IF;
    IF p_access_hash !~ '^[0-9a-f]{64}$' OR p_new_refresh_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE auth.connector_tokens x SET rotated_at = coalesce(x.rotated_at, now()) WHERE x.id = t.id;
    INSERT INTO auth.connector_tokens (device_id, kind, token_hash, parent_id, expires_at)
      VALUES (t.device_id, 'access', p_access_hash, t.id, least(v_access, l.expires_at)),
             (t.device_id, 'refresh', p_new_refresh_hash, t.id, least(now() + interval '30 days', l.expires_at));
    scopes := l.scopes;
    access_expires_at := least(v_access, l.expires_at);
    RETURN NEXT;
  END
  $$;

-- RFC 7009: a refresh token ends the whole connection; an access token only itself. Unknown -> nothing.
CREATE FUNCTION auth.oauth_revoke(p_token_hash text, p_client_id text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  DECLARE
    t auth.connector_tokens;
  BEGIN
    SELECT x.* INTO t FROM auth.connector_tokens x JOIN auth.connectors cn ON cn.device_id = x.device_id
     WHERE x.token_hash = p_token_hash AND (p_client_id IS NULL OR cn.client_id = p_client_id)
     FOR UPDATE OF x;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    IF t.kind = 'refresh' THEN
      PERFORM auth._kill_connection(t.device_id, 'revoked');
    ELSE
      UPDATE auth.connector_tokens x SET revoked_at = now() WHERE x.id = t.id AND x.revoked_at IS NULL;
    END IF;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Functions for app_user (consent page, settings, lists)
-- ---------------------------------------------------------------------------------------------

-- The caller's device is a personal phone or browser (never a shop phone, never a connector).
CREATE FUNCTION app._require_personal_device() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF NOT EXISTS (
      SELECT 1 FROM public.enrolled_devices d
       WHERE d.id = app.current_device_id() AND d.company_id = app.current_company_id()
         AND d.user_id = app.current_user_id() AND d.kind IN ('phone', 'web') AND d.revoked_at IS NULL) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

-- The assistant a redirect URI belongs to, by its host (the identity shown on the consent screen).
CREATE FUNCTION app._vendor_of_redirect(p_uri text) RETURNS text
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE
             WHEN p_uri LIKE 'https://claude.ai/%' THEN 'claude'
             WHEN p_uri LIKE 'https://chatgpt.com/%' THEN 'chatgpt'
             WHEN p_uri ~ '^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?/' THEN 'inspector'
           END
  $$;

-- A live (not decided, not expired) request, locked. Bound to the first personal device that opens
-- it: another device gets not_found (a handle copied to someone else's browser is useless).
CREATE FUNCTION app._live_oauth_request(p_req_hash text) RETURNS auth.oauth_requests
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    r auth.oauth_requests;
  BEGIN
    SELECT * INTO r FROM auth.oauth_requests q WHERE q.req_hash = p_req_hash FOR UPDATE;
    IF NOT FOUND OR r.decided_at IS NOT NULL OR r.expires_at <= now() THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._require_personal_device();
    IF r.viewer_device IS NULL THEN
      UPDATE auth.oauth_requests q SET viewer_device = app.current_device_id() WHERE q.id = r.id;
      r.viewer_device := app.current_device_id();
    ELSIF r.viewer_device IS DISTINCT FROM app.current_device_id() THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN r;
  END
  $$;

-- The checks shared by the consent read and the approval: member with connectors.link on a
-- personal device, company switch on, the client's vendor ticked.
CREATE FUNCTION app._link_checks(p_vendor text) RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.has_permission('connectors.link') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM app._require_personal_device();
    IF NOT EXISTS (
      SELECT 1 FROM public.companies c
       WHERE c.id = v_company AND c.ai_connectors_allowed AND (p_vendor = ANY (c.ai_vendors) OR p_vendor = 'inspector')) THEN
      RAISE EXCEPTION 'connectors_off';
    END IF;
    RETURN v_company;
  END
  $$;

-- What the consent screen shows. The identity is the assistant of the redirect URI's host (vendor);
-- client_name is the client's own free text (DCR), shown only as a secondary, unverified label.
-- Binds the request to the caller's device (first opener) and changes nothing else.
CREATE FUNCTION app.connector_request(p_req_hash text)
  RETURNS TABLE (vendor text, client_name text, company_name text, display_name text, role_name text,
                 scopes text[], drafts_allowed boolean, expires_at timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r auth.oauth_requests;
    cl auth.oauth_clients;
    v_company uuid;
    v_vendor text;
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.has_permission('connectors.link') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    r := app._live_oauth_request(p_req_hash);
    SELECT * INTO cl FROM auth.oauth_clients c WHERE c.client_id = r.client_id;
    v_vendor := app._vendor_of_redirect(r.redirect_uri);
    IF v_vendor IS DISTINCT FROM cl.vendor THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app._link_checks(v_vendor);
    RETURN QUERY
      SELECT v_vendor, cl.client_name, co.name, u.display_name, ro.name, r.scopes, co.ai_drafts_allowed, r.expires_at
        FROM public.companies co
        JOIN public.memberships m ON m.company_id = co.id AND m.user_id = app.current_user_id()
        JOIN public.users u ON u.id = m.user_id
        JOIN public.company_roles ro ON ro.company_id = m.company_id AND ro.id = m.role_id
       WHERE co.id = v_company;
  END
  $$;

-- Approval (the API asks a fresh PIN first): the one-time code (60 s) for this request.
-- p_drafts: the person ticked "Préparer des brouillons" (needs the company's drafts switch).
CREATE FUNCTION app.connector_approve(p_req_hash text, p_drafts boolean, p_code_hash text)
  RETURNS TABLE (redirect_uri text, state text, scopes text[])
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r auth.oauth_requests;
    cl auth.oauth_clients;
    v_company uuid;
    v_scopes text[] := ARRAY['mosaid.read'];
  BEGIN
    IF p_drafts IS NULL OR p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT app.has_permission('connectors.link') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    r := app._live_oauth_request(p_req_hash);
    SELECT * INTO cl FROM auth.oauth_clients c WHERE c.client_id = r.client_id;
    IF app._vendor_of_redirect(r.redirect_uri) IS DISTINCT FROM cl.vendor THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    v_company := app._link_checks(cl.vendor);
    IF p_drafts THEN
      IF NOT (SELECT c.ai_drafts_allowed FROM public.companies c WHERE c.id = v_company) THEN
        RAISE EXCEPTION 'drafts_off';
      END IF;
      v_scopes := ARRAY['mosaid.read', 'mosaid.draft'];
    END IF;
    UPDATE auth.oauth_requests q SET decided_at = now(), decision = 'approved', decided_by = app.current_user_id(), company_id = v_company
     WHERE q.id = r.id;
    INSERT INTO auth.oauth_codes (code_hash, request_id, client_id, redirect_uri, code_challenge, resource, scopes, company_id, user_id, expires_at)
      VALUES (p_code_hash, r.id, r.client_id, r.redirect_uri, r.code_challenge, r.resource, v_scopes, v_company, app.current_user_id(),
              now() + interval '60 seconds');
    RETURN QUERY SELECT r.redirect_uri, r.state, v_scopes;
  END
  $$;

-- Refusal on the consent screen: any member on a personal device; the assistant gets access_denied.
CREATE FUNCTION app.connector_deny(p_req_hash text)
  RETURNS TABLE (redirect_uri text, state text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r auth.oauth_requests;
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    r := app._live_oauth_request(p_req_hash);
    UPDATE auth.oauth_requests q SET decided_at = now(), decision = 'denied', decided_by = app.current_user_id(), company_id = app.current_company_id()
     WHERE q.id = r.id;
    RETURN QUERY SELECT r.redirect_uri, r.state;
  END
  $$;

-- Settings (any member reads them: the consent and "Mes connexions IA" screens need them).
CREATE FUNCTION app.ai_connector_settings()
  RETURNS TABLE (connectors_allowed boolean, drafts_allowed boolean, vendors text[], consent_version text,
                 consent_by_name text, consent_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    RETURN QUERY
      SELECT c.ai_connectors_allowed, c.ai_drafts_allowed, c.ai_vendors, c.ai_consent_version, u.display_name, c.ai_consent_at
        FROM public.companies c LEFT JOIN public.users u ON u.id = c.ai_consent_by
       WHERE c.id = app.current_company_id();
  END
  $$;

-- "Connecteurs IA autorisés": owner only (the API asks a fresh PIN). On: at least one vendor and the
-- consent text version the owner read; who and when are stored. Off: every connection stops at its
-- next call (connector_context); the vendor ticks and the last consent stay for the record.
CREATE FUNCTION app.set_ai_connectors(p_allowed boolean, p_vendors text[], p_consent_version text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_allowed IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF NOT p_allowed THEN
      UPDATE public.companies SET ai_connectors_allowed = false WHERE id = app.current_company_id() AND ai_connectors_allowed;
      RETURN;
    END IF;
    IF p_vendors IS NULL OR cardinality(p_vendors) = 0 OR NOT (p_vendors <@ ARRAY['claude', 'chatgpt']::text[])
       OR p_consent_version IS NULL OR btrim(p_consent_version) = '' OR length(p_consent_version) > 40 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies
       SET ai_connectors_allowed = true,
           ai_vendors = ARRAY(SELECT DISTINCT v FROM unnest(p_vendors) v ORDER BY v),
           ai_consent_version = btrim(p_consent_version),
           ai_consent_by = app.current_user_id(),
           ai_consent_at = now()
     WHERE id = app.current_company_id();
  END
  $$;

-- "Brouillons autorisés" (M3's draft tools): owner only (fresh PIN in the API).
CREATE FUNCTION app.set_ai_drafts(p_allowed boolean) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app.require_member();
    IF NOT app.is_owner() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF p_allowed IS NULL THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    UPDATE public.companies SET ai_drafts_allowed = p_allowed WHERE id = app.current_company_id() AND ai_drafts_allowed IS DISTINCT FROM p_allowed;
  END
  $$;

-- Connections of the company (ai_log.view) or the caller's own (p_mine).
CREATE FUNCTION app.list_ai_connections(p_mine boolean)
  RETURNS TABLE (device_id uuid, label text, user_id uuid, display_name text, vendor text, client_name text, scopes text[],
                 created_at timestamptz, expires_at timestamptz, last_used_at timestamptz, revoked_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app.current_company_id();
  BEGIN
    IF v_company IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF NOT coalesce(p_mine, false) AND NOT app.has_permission('ai_log.view') THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    RETURN QUERY
      SELECT cn.device_id, d.label, cn.user_id, u.display_name, cn.vendor, cl.client_name, cn.scopes, cn.created_at, cn.expires_at,
             cn.last_used_at, d.revoked_at
        FROM auth.connectors cn
        JOIN public.enrolled_devices d ON d.id = cn.device_id
        JOIN auth.oauth_clients cl ON cl.client_id = cn.client_id
        LEFT JOIN public.users u ON u.id = cn.user_id
       WHERE cn.company_id = v_company
         AND (NOT coalesce(p_mine, false) OR cn.user_id = app.current_user_id())
       ORDER BY cn.created_at DESC, cn.device_id
       LIMIT 500;
  END
  $$;

-- "Mes connexions IA": a person cuts his own connection, no PIN (removing access). Not from a connector.
CREATE FUNCTION app.revoke_my_ai_connection(p_device_id uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.current_company_id() IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF app.is_connector() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    PERFORM 1 FROM auth.connectors cn
     WHERE cn.device_id = p_device_id AND cn.company_id = app.current_company_id() AND cn.user_id = app.current_user_id()
     FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.id = p_device_id AND d.revoked_at IS NULL) THEN
      PERFORM auth._kill_connection(p_device_id, 'revoked');
    END IF;
  END
  $$;

-- The AI log, newest first (ai_log.view). p_before: id to page from (null = newest).
CREATE FUNCTION app.list_ai_tool_calls(p_limit integer, p_before bigint)
  RETURNS TABLE (id bigint, at timestamptz, user_id uuid, display_name text, device_id uuid, vendor text, client_name text,
                 event text, tool text, ops text[], args_summary text, result text, row_count integer, bytes integer,
                 duration_ms integer, created_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  BEGIN
    PERFORM app.require_permission('ai_log.view');
    RETURN QUERY
      SELECT a.id, a.at, a.user_id, u.display_name, a.device_id, a.vendor, a.client_name, a.event, a.tool, a.ops, a.args_summary,
             a.result, a.row_count, a.bytes, a.duration_ms, a.created_id
        FROM public.ai_tool_calls a
        LEFT JOIN public.users u ON u.id = a.user_id
       WHERE a.company_id = app.current_company_id()
         AND (p_before IS NULL OR a.id < p_before)
       ORDER BY a.id DESC
       LIMIT least(greatest(coalesce(p_limit, 50), 1), 200);
  END
  $$;

-- 0064's drive_level: the owner's "write everywhere" shortcut is skipped through a connector, so an
-- owner's assistant takes the normal path (folder rules of the owner role, drive.view / drive.upload).
CREATE OR REPLACE FUNCTION app.drive_level(p_folder uuid) RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    v_role uuid;
    v_owner boolean;
    v_rule_folder uuid;
    v_level text;
  BEGIN
    IF c IS NULL OR p_folder IS NULL THEN
      RETURN 'none';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder) THEN
      RETURN 'none';
    END IF;
    SELECT r.id, r.is_owner INTO v_role, v_owner
      FROM public.memberships m
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = c AND m.user_id = app.current_user_id() AND r.active;
    IF v_role IS NULL THEN
      RETURN 'none';
    END IF;
    IF v_owner AND NOT app.is_connector() THEN
      RETURN 'write';
    END IF;
    IF NOT app.has_permission('drive.view') THEN
      RETURN 'none';
    END IF;
    -- The nearest folder with a rule: the folder itself, then its parents (depth bound: moves refuse cycles).
    WITH RECURSIVE up (id, parent_id, depth) AS (
      SELECT f.id, f.parent_id, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
      UNION ALL
      SELECT f.id, f.parent_id, u.depth + 1
        FROM public.drive_folders f JOIN up u ON f.company_id = c AND f.id = u.parent_id
       WHERE u.depth < 64
    )
    SELECT u.id INTO v_rule_folder
      FROM up u
     WHERE EXISTS (SELECT 1 FROM public.drive_folder_access a WHERE a.company_id = c AND a.folder_id = u.id)
     ORDER BY u.depth
     LIMIT 1;
    IF v_rule_folder IS NULL THEN
      v_level := 'write';
      -- Verdict D1 F2: the RH system root without any rule is closed to whoever lacks employees.view.
      IF EXISTS (
        WITH RECURSIVE up2 (id, parent_id, system_key, depth) AS (
          SELECT f.id, f.parent_id, f.system_key, 0 FROM public.drive_folders f WHERE f.company_id = c AND f.id = p_folder
          UNION ALL
          SELECT f.id, f.parent_id, f.system_key, u.depth + 1
            FROM public.drive_folders f JOIN up2 u ON f.company_id = c AND f.id = u.parent_id
           WHERE u.depth < 64
        )
        SELECT 1 FROM up2 WHERE up2.parent_id IS NULL AND up2.system_key = 'rh'
      ) AND NOT app.has_permission('employees.view') THEN
        RETURN 'none';
      END IF;
    ELSE
      SELECT a.level INTO v_level FROM public.drive_folder_access a
       WHERE a.company_id = c AND a.folder_id = v_rule_folder AND a.role_id = v_role;
      v_level := coalesce(v_level, 'none');
    END IF;
    IF v_level = 'write' AND NOT app.has_permission('drive.upload') THEN
      v_level := 'read';
    END IF;
    RETURN v_level;
  END
  $$;

-- Housekeeping (`npm run purge-oauth`, run as the migration login; nothing is scheduled here).
-- Deletes: requests expired more than a day ago (and their unused codes); codes used or expired more
-- than a day ago that made no connection; tokens expired, or revoked more than a day ago (a ROTATED
-- refresh token is kept until its own expiry, at most 30 days, so its replay still kills the
-- connection); DCR clients created and unused for p_days (no connection, no live request); CIMD
-- cache rows not refreshed for p_days and no connection (they are fetched again on the next
-- authorize). p_days >= 7 (default 30 in the CLI). Returns one row per kind with its count.
CREATE FUNCTION app.purge_oauth(p_days integer) RETURNS TABLE (kind text, n bigint)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = auth, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_codes bigint;
    v_requests bigint;
    v_tokens bigint;
    v_dcr bigint;
    v_cimd bigint;
  BEGIN
    IF p_days IS NULL OR p_days < 7 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    DELETE FROM auth.oauth_codes k
     WHERE (k.used_at IS NOT NULL OR k.expires_at < now()) AND k.created_at < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM auth.connectors cn WHERE cn.code_id = k.id);
    GET DIAGNOSTICS v_codes = ROW_COUNT;
    DELETE FROM auth.oauth_requests q
     WHERE q.expires_at < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM auth.oauth_codes k WHERE k.request_id = q.id);
    GET DIAGNOSTICS v_requests = ROW_COUNT;
    DELETE FROM auth.connector_tokens x
     WHERE x.expires_at < now() OR x.revoked_at < now() - interval '1 day';
    GET DIAGNOSTICS v_tokens = ROW_COUNT;
    DELETE FROM auth.oauth_clients c
     WHERE c.registration = 'dcr'
       AND c.created_at < now() - make_interval(days => p_days)
       AND coalesce(c.last_used_at, c.created_at) < now() - make_interval(days => p_days)
       AND NOT EXISTS (SELECT 1 FROM auth.connectors cn WHERE cn.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM auth.oauth_requests q WHERE q.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM auth.oauth_codes k WHERE k.client_id = c.client_id);
    GET DIAGNOSTICS v_dcr = ROW_COUNT;
    DELETE FROM auth.oauth_clients c
     WHERE c.registration = 'cimd'
       AND c.refreshed_at < now() - make_interval(days => p_days)
       AND NOT EXISTS (SELECT 1 FROM auth.connectors cn WHERE cn.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM auth.oauth_requests q WHERE q.client_id = c.client_id)
       AND NOT EXISTS (SELECT 1 FROM auth.oauth_codes k WHERE k.client_id = c.client_id);
    GET DIAGNOSTICS v_cimd = ROW_COUNT;
    RETURN QUERY VALUES ('codes', v_codes), ('requests', v_requests), ('tokens', v_tokens), ('dcr_clients', v_dcr), ('cimd_clients', v_cimd);
  END
  $$;

-- 0039's list_devices, plus the device kind; a connection's "last seen" is its last call.
DROP FUNCTION app.list_devices();
CREATE FUNCTION app.list_devices()
  RETURNS TABLE (id uuid, label text, user_id uuid, display_name text, is_shop boolean, kind text,
                 enrolled_at timestamptz, revoked_at timestamptz, last_session_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_company uuid := app._require_user_admin();
  BEGIN
    RETURN QUERY
      SELECT d.id, d.label, d.user_id, u.display_name, coalesce(ds.is_shop, u.is_shop_account) AND d.kind <> 'connector', d.kind,
             d.enrolled_at, d.revoked_at,
             CASE WHEN d.kind = 'connector' THEN (SELECT cn.last_used_at FROM auth.connectors cn WHERE cn.device_id = d.id)
                  ELSE (SELECT max(s.created_at) FROM auth.sessions s WHERE s.device_id = d.id) END
        FROM public.enrolled_devices d
        LEFT JOIN public.users u ON u.id = d.user_id
        LEFT JOIN auth.device_secrets ds ON ds.device_id = d.id
       WHERE d.company_id = v_company
       ORDER BY d.enrolled_at DESC, d.id;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- Ownership and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION auth.redeem_web_enrolment(text, text) OWNER TO app_owner;
ALTER FUNCTION app.is_connector() OWNER TO app_owner;
ALTER FUNCTION auth._may_link(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION auth._may_connect(uuid, uuid, text) OWNER TO app_owner;
ALTER FUNCTION auth._live_connection(uuid) OWNER TO app_owner;
ALTER FUNCTION auth.connector_context(text) OWNER TO app_owner;
ALTER FUNCTION auth._log(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION auth._kill_connection(uuid, text) OWNER TO app_owner;
ALTER FUNCTION auth.connector_begin_call(text, text, text[], text, text, text, integer, integer, integer) OWNER TO app_owner;
ALTER FUNCTION auth.connector_end_call(text, bigint, text, text[], integer, integer, integer, uuid) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_client(text) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_save_client(text, text, text, text, text[]) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_begin_request(text, text, text, text, text, text[], text) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_exchange_code(text, text, text, text, text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_refresh(text, text, text, text, text) OWNER TO app_owner;
ALTER FUNCTION auth.oauth_revoke(text, text) OWNER TO app_owner;
ALTER FUNCTION app._require_personal_device() OWNER TO app_owner;
ALTER FUNCTION app._live_oauth_request(text) OWNER TO app_owner;
ALTER FUNCTION app._vendor_of_redirect(text) OWNER TO app_owner;
ALTER FUNCTION app.purge_oauth(integer) OWNER TO app_owner;
ALTER FUNCTION app._link_checks(text) OWNER TO app_owner;
ALTER FUNCTION app.connector_request(text) OWNER TO app_owner;
ALTER FUNCTION app.connector_approve(text, boolean, text) OWNER TO app_owner;
ALTER FUNCTION app.connector_deny(text) OWNER TO app_owner;
ALTER FUNCTION app.ai_connector_settings() OWNER TO app_owner;
ALTER FUNCTION app.set_ai_connectors(boolean, text[], text) OWNER TO app_owner;
ALTER FUNCTION app.set_ai_drafts(boolean) OWNER TO app_owner;
ALTER FUNCTION app.list_ai_connections(boolean) OWNER TO app_owner;
ALTER FUNCTION app.revoke_my_ai_connection(uuid) OWNER TO app_owner;
ALTER FUNCTION app.list_ai_tool_calls(integer, bigint) OWNER TO app_owner;
ALTER FUNCTION app.list_devices() OWNER TO app_owner;

REVOKE EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.is_connector() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._may_link(uuid, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._may_connect(uuid, uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._live_connection(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.connector_context(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._log(uuid, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth._kill_connection(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.connector_begin_call(text, text, text[], text, text, text, integer, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.connector_end_call(text, bigint, text, text[], integer, integer, integer, uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_client(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_save_client(text, text, text, text, text[]) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_begin_request(text, text, text, text, text, text[], text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_exchange_code(text, text, text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_refresh(text, text, text, text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION auth.oauth_revoke(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._require_personal_device() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._live_oauth_request(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._vendor_of_redirect(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.purge_oauth(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app._link_checks(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.connector_request(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.connector_approve(text, boolean, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.connector_deny(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.ai_connector_settings() FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_ai_connectors(boolean, text[], text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.set_ai_drafts(boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_ai_connections(boolean) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.revoke_my_ai_connection(uuid) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_ai_tool_calls(integer, bigint) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION app.list_devices() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION auth.redeem_web_enrolment(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.is_connector() TO app_user;
GRANT EXECUTE ON FUNCTION auth.connector_context(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.connector_begin_call(text, text, text[], text, text, text, integer, integer, integer) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.connector_end_call(text, bigint, text, text[], integer, integer, integer, uuid) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_client(text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_save_client(text, text, text, text, text[]) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_begin_request(text, text, text, text, text, text[], text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_exchange_code(text, text, text, text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_refresh(text, text, text, text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION auth.oauth_revoke(text, text) TO app_auth;
GRANT EXECUTE ON FUNCTION app.connector_request(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.connector_approve(text, boolean, text) TO app_user;
GRANT EXECUTE ON FUNCTION app.connector_deny(text) TO app_user;
GRANT EXECUTE ON FUNCTION app.ai_connector_settings() TO app_user;
GRANT EXECUTE ON FUNCTION app.set_ai_connectors(boolean, text[], text) TO app_user;
GRANT EXECUTE ON FUNCTION app.set_ai_drafts(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_ai_connections(boolean) TO app_user;
GRANT EXECUTE ON FUNCTION app.revoke_my_ai_connection(uuid) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_ai_tool_calls(integer, bigint) TO app_user;
GRANT EXECUTE ON FUNCTION app.list_devices() TO app_user;
