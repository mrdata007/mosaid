-- 1535: Mosaid IA agent runtime, the state behind the agent (docs/AGENTIC_AI_ARCHITECTURE.md sections 2, 5, 6, 7, package B2).
-- REVIEW STOP: security (tenant isolation, human approval, exactly-once commit). Nothing changes for any company until
-- companies.agent_actions is turned on (default false, no setter here: a reviewed migration or staff command later).
--
-- 1. companies.agent_actions, the company switch. Every function below (reads included, the expiry sweep excepted)
--    refuses unless ALL hold: agent_actions on (else ai_disabled), text_chat on (else text_chat_off), the owner accepted
--    the latest 'ai_data' text (app._terms_ai_data_ok, 1131, else ai_data_not_accepted). A connector device and the shop
--    account are refused too (forbidden_role): the agent lives in the app only.
-- 2. Tables (company_id, RLS enabled, a SELECT policy TO app_user with the company term and the user term, NO privilege
--    for app_user: read and written only by the definer functions below, as public.ai_drafts 1310).
--      agent_threads          one user's thread in one company. Another user of the company never sees it.
--      agent_steps            the trace of a run: kind, tool name, argument fingerprint (sha256 hex), outcome code,
--                             record refs [{type, id}], tokens, ms, model / provider / endpoint NAMES.
--                             No prompt, answer or document text can be stored (no free text column at all).
--      agent_pending_actions  one proposed write, its typed tool input, its preview, the registry ops it will run, the
--                             client_event_id its commit is bound to, and the approval state machine.
--      agent_training_traces  sanitized structure only (built switched off, see 5).
--    app.agent_platform_settings (schema app, global, no company): the platform switches of the agent. One row today,
--    'training_capture', off. RLS on, no policy, no grant.
-- 3. The approval state machine (trigger app.tg_agent_action_transition, whoever writes):
--      draft_proposal          -> awaiting_user_approval | expired | stale
--      awaiting_user_approval  -> approved | rejected | expired | stale
--      approved                -> committing | expired | stale
--      committing              -> executed | failed | stale | approved   (approved = retry, only when the caller says
--                                                                          nothing ran: see commit_finish)
--      executed, rejected, expired, stale, failed: terminal, the row never changes again (immutable_row).
--    'approved' and 'committing' are the two states between the human decision and the commit that the design's short
--    list (draft -> awaiting -> executed / rejected / expired / stale) leaves implicit. 'failed' is the terminal error.
--    The tool, input, preview, ops, client_event_id, permission, PIN flag, proposer and expiry never change.
-- 4. Functions (SECURITY DEFINER, owner app_owner, EXECUTE app_user unless said otherwise):
--      app.agent_thread_open_once(event, agent, title)                     -> thread id
--      app.agent_step_append_once(event, thread, kind, tool, args_sha256, outcome, record_refs, tokens_in, tokens_out,
--                                 ms, model, provider, endpoint, run_state) -> step id (the thread's next ordinal)
--      app.agent_action_propose_once(event, thread, step, tool, input, preview, ops, required_permission, needs_pin)
--                                                                           -> action id, state draft_proposal
--      app.agent_action_publish(action)                                     -> draft_proposal -> awaiting_user_approval
--      app.agent_action_decide_once(event, action, decision, note)          -> new state (approved / rejected)
--      app.agent_action_commit_begin(action)                                -> {outcome run / done / busy, clientEventId, ...}
--      app.agent_action_commit_finish(action, outcome, result_refs, error)  -> new state
--      app.agent_action_mark_stale(action, reason)                          -> 'stale'
--      app.agent_threads_list(limit), app.agent_thread_get(thread), app.agent_action_get(action)   (reads, jsonb)
--      app.agent_training_capture(agent, outcome, trace)                    -> boolean (false today, writes nothing)
--      app.agent_actions_expire(limit)                                      -> count, NOT granted to app_user (CLI / timer)
--    The open, append, propose, publish, mark_stale and reads may run under app.ai_channel (the model loop).
--    decide, commit_begin and commit_finish REFUSE under app.ai_channel or a connector (forbidden_role): a model path can
--    never approve or commit. The ERP write itself is NOT done here: the API runs the registry ops between commit_begin
--    and commit_finish with the stored client_event_id (the *_once functions make a second run return the first result).
--    Rights: the thread's user opens, appends, proposes, publishes. A proposal needs the proposer to hold its required
--    permission (never a pay / HR permission or op: app._agent_pay_hr). Approve needs the required permission (the thread's user
--    normally, or another user holding it). Reject: the thread's user or a holder of the permission. PIN: when needs_pin,
--    approve runs app.pin_gate() (the person types it, never the agent). Commit: only the user who approved.
--    Each decision writes an audit row through audit_row (input and preview masked), user = the person who decided.
-- 5. Training capture: app.agent_training_capture returns false and writes nothing unless the platform switch row
--    'training_capture' is on AND app._terms_ai_training_ok(company) (an accepted 'ai_training' terms text: the kind does
--    not exist in public.terms_documents, no text is published here, so it is false for every company) AND the trace
--    passes app._agent_training_clean (allow-listed keys, identifier tokens and sha256 only: no names, ids, free text).
--
-- client_events kinds: agent_thread_open, agent_step, agent_action_propose, agent_action_decide.
-- Error codes (all existing): ai_disabled, text_chat_off, ai_data_not_accepted, forbidden_role, not_member, not_found,
-- invalid_input, invalid_event, invalid_transition, already_decided, deadline_passed, immutable_row, too_many, pin_required.

-- ---------------------------------------------------------------------------------------------
-- 1. The company switch and the platform switches
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.companies ADD COLUMN IF NOT EXISTS agent_actions boolean NOT NULL DEFAULT false;
GRANT SELECT (agent_actions) ON public.companies TO app_user;

CREATE TABLE app.agent_platform_settings (
  key     text PRIMARY KEY CHECK (key IN ('training_capture')),
  enabled boolean NOT NULL DEFAULT false,
  set_at  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app.agent_platform_settings (key, enabled) VALUES ('training_capture', false);
ALTER TABLE app.agent_platform_settings OWNER TO app_owner;
ALTER TABLE app.agent_platform_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON app.agent_platform_settings FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 2. Shape checks (IMMUTABLE, used in table CHECKs)
-- ---------------------------------------------------------------------------------------------

-- A code token: tool names, outcome codes, model / provider / endpoint names, op names, error codes.
CREATE FUNCTION app._agent_token_ok(p text, p_max integer) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p IS NOT NULL AND length(p) BETWEEN 1 AND p_max AND p ~ '^[a-z][a-z0-9_.:-]*$'
  $$;

-- Record refs: an array of at most 50 objects with exactly {type, id}, type a short code, id a uuid.
CREATE FUNCTION app._agent_refs_ok(p jsonb) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    e jsonb;
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) <> 'array' OR jsonb_array_length(p) > 50 THEN
      RETURN false;
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(p) AS x LOOP
      IF jsonb_typeof(e) <> 'object'
         OR (SELECT count(*) FROM jsonb_object_keys(e)) <> 2
         OR jsonb_typeof(e -> 'type') IS DISTINCT FROM 'string'
         OR jsonb_typeof(e -> 'id') IS DISTINCT FROM 'string'
         OR NOT (e ->> 'type') ~ '^[a-z][a-z_]{0,39}$'
         OR NOT (e ->> 'id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN false;
      END IF;
    END LOOP;
    RETURN true;
  END
  $$;

-- The training sanitizer: an object with allow-listed keys only, each an array (at most 64) of code tokens,
-- sha256 fingerprints or small integers. No string that could carry a name, an identifier or free text.
CREATE FUNCTION app._agent_training_clean(p jsonb) RETURNS boolean
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    k text;
    v jsonb;
    e jsonb;
  BEGIN
    IF p IS NULL OR jsonb_typeof(p) <> 'object' OR octet_length(p::text) > 16384 THEN
      RETURN false;
    END IF;
    FOR k, v IN SELECT * FROM jsonb_each(p) LOOP
      IF k NOT IN ('stepKinds', 'tools', 'outcomes', 'argsFingerprints', 'editedFields', 'tokens', 'ms') THEN
        RETURN false;
      END IF;
      IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 64 THEN
        RETURN false;
      END IF;
      FOR e IN SELECT x FROM jsonb_array_elements(v) AS x LOOP
        IF k IN ('tokens', 'ms') THEN
          IF jsonb_typeof(e) <> 'number' OR (e #>> '{}') !~ '^[0-9]{1,9}$' THEN
            RETURN false;
          END IF;
        ELSIF k = 'argsFingerprints' THEN
          IF jsonb_typeof(e) <> 'string' OR (e #>> '{}') !~ '^[0-9a-f]{64}$' THEN
            RETURN false;
          END IF;
        ELSIF jsonb_typeof(e) <> 'string' OR NOT app._agent_token_ok(e #>> '{}', 64)
              OR (e #>> '{}') ~ '[0-9]{4,}'
              OR (e #>> '{}') ~ '[0-9a-f]{8}-[0-9a-f]{4}' THEN
          -- four digits in a row could be an ICE, a phone or an amount, and a uuid shape is a record id: refused
          RETURN false;
        END IF;
      END LOOP;
    END LOOP;
    RETURN true;
  END
  $$;

-- The pay / HR wall of a proposal (true = refused), for a permission code or an op name. Derived from the permission
-- catalogue and the registry guards: every pay permission (payroll.*, wages.*), the employee record (employees.*: the
-- record carries the day rate and hourly cost, 0080 / 0952), attendance (attendance.*, the day pay and the CIN) and
-- time (timesheets.*, the hourly cost of a line), the payroll op families of contract/src/ops/payroll.ts
-- (payroll., payslips., pay_runs., salary_advances.), the worker proposals (workers.*), and the two pay / HR
-- switches outside those families. api/test/agent-state.test.ts walks the registry so a new op guarded by one of these
-- permissions fails until it is covered here.
-- The [a] classes only keep the payroll table names out of this body as whole words (db/test/payroll-pay-profile.test.ts
-- treats a function that names a payroll table as a payroll reader). This check reads no table and must run on the model
-- path. The pattern matches exactly the same names.
CREATE FUNCTION app._agent_pay_hr(p text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p IS NOT NULL AND (
      p ~ '^(payroll|p[a]yslips?|p[a]y_runs?|pay|s[a]lary_advances|salar(y|ies)|wages?|employees?|workers?|attendance|timesheets?|cnss)[._]'
      OR p IN ('company.set_payroll_enabled', 'inbox.release_from_rh'))
  $$;

-- The commit event of a proposal: (proposal event) -> a version-8 UUID (RFC 9562, as auth._draft_event_id 0160), so the
-- API passes a valid clientEventId to the registry ops.
CREATE FUNCTION app._agent_commit_event(p_event uuid) RETURNS uuid
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    WITH h AS (SELECT encode(sha256(convert_to('mosaid-agent-commit|' || p_event::text, 'UTF8')), 'hex') AS x)
    SELECT (substr(x, 1, 8) || '-' || substr(x, 9, 4) || '-8' || substr(x, 14, 3) || '-a' || substr(x, 18, 3) || '-' || substr(x, 21, 12))::uuid
      FROM h
  $$;

-- ---------------------------------------------------------------------------------------------
-- 3. Tables
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.agent_threads (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id       uuid NOT NULL REFERENCES public.companies (id),
  user_id          uuid NOT NULL,
  title            text CHECK (title IS NULL OR length(btrim(title)) BETWEEN 1 AND 120),
  agent            text NOT NULL DEFAULT 'supervisor'
                   CHECK (agent IN ('supervisor', 'document', 'accounting_clerk', 'treasury_forecast')),
  -- the run state of the latest turn (section 5 loop)
  run_state        text NOT NULL DEFAULT 'received'
                   CHECK (run_state IN ('received', 'routed', 'planning', 'tool_read', 'proposing', 'awaiting_approval',
                                        'committing', 'done', 'blocked', 'failed', 'expired')),
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);
CREATE INDEX agent_threads_user_idx ON public.agent_threads (company_id, user_id, last_activity_at DESC);

CREATE TABLE public.agent_steps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  thread_id   uuid NOT NULL,
  ordinal     integer NOT NULL CHECK (ordinal BETWEEN 1 AND 2000),
  kind        text NOT NULL CHECK (kind IN ('route', 'model', 'tool_read', 'proposal', 'approval', 'commit', 'error')),
  tool        text CHECK (tool IS NULL OR app._agent_token_ok(tool, 80)),
  args_sha256 text CHECK (args_sha256 IS NULL OR args_sha256 ~ '^[0-9a-f]{64}$'),
  outcome     text NOT NULL CHECK (app._agent_token_ok(outcome, 64)),
  record_refs jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (app._agent_refs_ok(record_refs)),
  tokens_in   integer CHECK (tokens_in IS NULL OR tokens_in BETWEEN 0 AND 10000000),
  tokens_out  integer CHECK (tokens_out IS NULL OR tokens_out BETWEEN 0 AND 10000000),
  ms          integer CHECK (ms IS NULL OR ms BETWEEN 0 AND 600000),
  model       text CHECK (model IS NULL OR app._agent_token_ok(model, 100)),
  provider    text CHECK (provider IS NULL OR app._agent_token_ok(provider, 40)),
  endpoint    text CHECK (endpoint IS NULL OR app._agent_token_ok(endpoint, 60)),
  user_id     uuid NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, id),
  UNIQUE (company_id, thread_id, ordinal),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.agent_threads (company_id, id),
  FOREIGN KEY (company_id, user_id) REFERENCES public.memberships (company_id, user_id)
);

CREATE TABLE public.agent_pending_actions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id          uuid NOT NULL REFERENCES public.companies (id),
  thread_id           uuid NOT NULL,
  step_id             uuid,
  tool                text NOT NULL CHECK (app._agent_token_ok(tool, 80)),
  input               jsonb NOT NULL CHECK (jsonb_typeof(input) = 'object' AND octet_length(input::text) <= 32768),
  preview             jsonb NOT NULL CHECK (jsonb_typeof(preview) = 'object' AND octet_length(preview::text) <= 32768),
  ops                 text[] NOT NULL CHECK (cardinality(ops) BETWEEN 1 AND 20),
  client_event_id     uuid NOT NULL,
  state               text NOT NULL DEFAULT 'draft_proposal'
                      CHECK (state IN ('draft_proposal', 'awaiting_user_approval', 'approved', 'committing',
                                       'executed', 'rejected', 'expired', 'stale', 'failed')),
  needs_pin           boolean NOT NULL,
  required_permission text NOT NULL REFERENCES public.permissions (code),
  proposed_by         uuid NOT NULL,
  proposed_at         timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  decided_by          uuid,
  decided_at          timestamptz,
  decision_note       text CHECK (decision_note IS NULL OR length(decision_note) <= 500),
  commit_started_at   timestamptz,
  commit_attempts     smallint NOT NULL DEFAULT 0 CHECK (commit_attempts BETWEEN 0 AND 100),
  finished_at         timestamptz,
  result_refs         jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (app._agent_refs_ok(result_refs)),
  error_code          text CHECK (error_code IS NULL OR app._agent_token_ok(error_code, 64)),
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  FOREIGN KEY (company_id, thread_id) REFERENCES public.agent_threads (company_id, id),
  FOREIGN KEY (company_id, step_id) REFERENCES public.agent_steps (company_id, id),
  FOREIGN KEY (company_id, proposed_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  CHECK (expires_at > proposed_at AND expires_at <= proposed_at + interval '24 hours'),
  -- a person decided every action that is or was approved, and every rejected one
  CHECK (state NOT IN ('approved', 'committing', 'executed', 'failed', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK ((decided_by IS NULL) = (decided_at IS NULL)),
  CHECK (state <> 'executed' OR finished_at IS NOT NULL),
  CHECK (state <> 'failed' OR error_code IS NOT NULL)
);
CREATE INDEX agent_pending_actions_thread_idx ON public.agent_pending_actions (company_id, thread_id, proposed_at);
-- the expiry sweep
CREATE INDEX agent_pending_actions_open_idx ON public.agent_pending_actions (expires_at)
  WHERE state IN ('draft_proposal', 'awaiting_user_approval', 'approved');

CREATE TABLE public.agent_training_traces (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id  uuid NOT NULL REFERENCES public.companies (id),
  agent       text NOT NULL CHECK (agent IN ('supervisor', 'document', 'accounting_clerk', 'treasury_forecast')),
  outcome     text NOT NULL CHECK (outcome IN ('approved', 'edited', 'rejected')),
  trace       jsonb NOT NULL CHECK (app._agent_training_clean(trace)),
  captured_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_training_traces_company_idx ON public.agent_training_traces (company_id, captured_at);

ALTER TABLE public.agent_threads OWNER TO app_owner;
ALTER TABLE public.agent_steps OWNER TO app_owner;
ALTER TABLE public.agent_pending_actions OWNER TO app_owner;
ALTER TABLE public.agent_training_traces OWNER TO app_owner;
ALTER TABLE public.agent_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_pending_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_training_traces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_threads, public.agent_steps, public.agent_pending_actions, public.agent_training_traces FROM PUBLIC;
-- No grant to app_user: these policies state the company term and the user term (the functions read as the owner).
CREATE POLICY agent_threads_select ON public.agent_threads FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND user_id = (SELECT app.current_user_id()));
CREATE POLICY agent_steps_select ON public.agent_steps FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND EXISTS (SELECT 1 FROM public.agent_threads t
                      WHERE t.company_id = agent_steps.company_id AND t.id = agent_steps.thread_id
                        AND t.user_id = (SELECT app.current_user_id())));
CREATE POLICY agent_pending_actions_select ON public.agent_pending_actions FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (proposed_by = (SELECT app.current_user_id()) OR decided_by = (SELECT app.current_user_id())));
CREATE POLICY agent_training_traces_select ON public.agent_training_traces FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.is_owner()));

-- ---------------------------------------------------------------------------------------------
-- 4. The state machine (whoever writes)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._agent_action_terminal(p_state text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT p_state IN ('executed', 'rejected', 'expired', 'stale', 'failed')
  $$;

CREATE FUNCTION app._agent_action_move_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (p_from, p_to) IN (
      ('draft_proposal', 'awaiting_user_approval'), ('draft_proposal', 'expired'), ('draft_proposal', 'stale'),
      ('awaiting_user_approval', 'approved'), ('awaiting_user_approval', 'rejected'),
      ('awaiting_user_approval', 'expired'), ('awaiting_user_approval', 'stale'),
      ('approved', 'committing'), ('approved', 'expired'), ('approved', 'stale'),
      ('committing', 'executed'), ('committing', 'failed'), ('committing', 'stale'), ('committing', 'approved'))
  $$;

CREATE FUNCTION app.tg_agent_action_transition() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF TG_OP = 'INSERT' THEN
      IF NEW.state <> 'draft_proposal' THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      RETURN NEW;
    END IF;
    IF app._agent_action_terminal(OLD.state) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    IF NEW.state IS DISTINCT FROM OLD.state AND NOT app._agent_action_move_ok(OLD.state, NEW.state) THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF (NEW.id, NEW.company_id, NEW.thread_id, NEW.step_id, NEW.tool, NEW.input, NEW.preview, NEW.ops, NEW.client_event_id,
        NEW.needs_pin, NEW.required_permission, NEW.proposed_by, NEW.proposed_at, NEW.expires_at)
       IS DISTINCT FROM
       (OLD.id, OLD.company_id, OLD.thread_id, OLD.step_id, OLD.tool, OLD.input, OLD.preview, OLD.ops, OLD.client_event_id,
        OLD.needs_pin, OLD.required_permission, OLD.proposed_by, OLD.proposed_at, OLD.expires_at) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    -- a decision, once made, is never rewritten
    IF OLD.decided_by IS NOT NULL AND (NEW.decided_by, NEW.decided_at) IS DISTINCT FROM (OLD.decided_by, OLD.decided_at) THEN
      RAISE EXCEPTION 'immutable_row';
    END IF;
    RETURN NEW;
  END
  $$;
CREATE TRIGGER agent_action_transition BEFORE INSERT OR UPDATE ON public.agent_pending_actions
  FOR EACH ROW EXECUTE FUNCTION app.tg_agent_action_transition();
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.agent_pending_actions
  FOR EACH ROW EXECUTE FUNCTION app.audit_row_masked('input', 'preview');

-- ---------------------------------------------------------------------------------------------
-- 5. Gates
-- ---------------------------------------------------------------------------------------------

-- The caller's company when the agent may run there, else raises (order: member, channel, switch, chat, wall).
CREATE FUNCTION app._agent_gate() RETURNS uuid
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    co public.companies%ROWTYPE;
  BEGIN
    IF c IS NULL THEN
      RAISE EXCEPTION 'not_member';
    END IF;
    IF app.is_connector() OR EXISTS (SELECT 1 FROM public.users u WHERE u.id = app.current_user_id() AND u.is_shop_account) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    SELECT * INTO co FROM public.companies x WHERE x.id = c;
    IF NOT co.agent_actions THEN
      RAISE EXCEPTION 'ai_disabled';
    END IF;
    IF NOT co.text_chat THEN
      RAISE EXCEPTION 'text_chat_off';
    END IF;
    IF NOT app._terms_ai_data_ok(c) THEN
      RAISE EXCEPTION 'ai_data_not_accepted';
    END IF;
    RETURN c;
  END
  $$;

-- A human request: never a model path (app.ai_channel) nor a connector.
CREATE FUNCTION app._agent_human_only() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF coalesce(nullif(current_setting('app.ai_channel', true), ''), '0') <> '0' OR app.is_connector() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
  END
  $$;

-- The 'ai_training' terms wall (section 6). The kind is not in public.terms_documents (1130 CHECK), so no text exists and
-- this is false for every company. Written like app._terms_ai_data_ok so that a reviewed migration adding the kind and
-- publishing its text is all it takes, never a change here.
CREATE FUNCTION app._terms_ai_training_ok(p_company uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_latest integer := app._terms_latest('ai_training');
  BEGIN
    IF p_company IS NULL OR v_latest IS NULL THEN
      RETURN false;
    END IF;
    RETURN EXISTS (
      SELECT 1
        FROM public.terms_acceptances a
        JOIN public.memberships m ON m.company_id = a.company_id AND m.user_id = a.user_id AND m.active
        JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id AND r.active AND r.is_owner
        JOIN public.users u ON u.id = a.user_id AND u.active
       WHERE a.company_id = p_company AND a.kind = 'ai_training' AND a.version = v_latest);
  END
  $$;

-- The caller's own thread, locked, else not_found (another user's thread does not exist for the caller).
CREATE FUNCTION app._agent_own_thread(p_company uuid, p_thread uuid) RETURNS public.agent_threads
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.agent_threads%ROWTYPE;
  BEGIN
    SELECT * INTO t FROM public.agent_threads x
     WHERE x.company_id = p_company AND x.id = p_thread AND x.user_id = app.current_user_id()
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    RETURN t;
  END
  $$;

-- May the caller see this action: the thread's user, the person who decided it, or a holder of its permission.
CREATE FUNCTION app._agent_action_visible(r public.agent_pending_actions) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    -- coalesce: an undecided action has no decided_by, and NULL must never read as visible
    RETURN coalesce(r.proposed_by = app.current_user_id(), false)
        OR coalesce(r.decided_by = app.current_user_id(), false)
        OR coalesce(app.has_permission(r.required_permission), false);
  END
  $$;

-- Internal trace row (no event): the next ordinal of a locked thread.
CREATE FUNCTION app._agent_step_insert(p_company uuid, p_thread uuid, p_kind text, p_tool text, p_args text, p_outcome text,
                                       p_refs jsonb, p_tokens_in integer, p_tokens_out integer, p_ms integer,
                                       p_model text, p_provider text, p_endpoint text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n integer;
    v uuid;
  BEGIN
    PERFORM 1 FROM public.agent_threads t WHERE t.company_id = p_company AND t.id = p_thread FOR UPDATE;
    SELECT coalesce(max(s.ordinal), 0) + 1 INTO n FROM public.agent_steps s WHERE s.company_id = p_company AND s.thread_id = p_thread;
    IF n > 2000 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    INSERT INTO public.agent_steps (company_id, thread_id, ordinal, kind, tool, args_sha256, outcome, record_refs,
                                    tokens_in, tokens_out, ms, model, provider, endpoint, user_id)
    VALUES (p_company, p_thread, n, p_kind, p_tool, p_args, p_outcome, coalesce(p_refs, '[]'::jsonb),
            p_tokens_in, p_tokens_out, p_ms, p_model, p_provider, p_endpoint, app.current_user_id())
    RETURNING id INTO v;
    UPDATE public.agent_threads t SET last_activity_at = now() WHERE t.company_id = p_company AND t.id = p_thread;
    RETURN v;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Writes of the loop (may run under app.ai_channel)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.agent_thread_open_once(p_event uuid, p_agent text, p_title text) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    v uuid;
    h text;
    v_title text := nullif(btrim(p_title), '');
  BEGIN
    h := md5(jsonb_build_array(p_agent, p_title)::text);
    v := app._event_begin(p_event, 'agent_thread_open', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    IF coalesce(p_agent, 'supervisor') NOT IN ('supervisor', 'document', 'accounting_clerk', 'treasury_forecast')
       OR length(v_title) > 120 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    INSERT INTO public.agent_threads (company_id, user_id, title, agent)
    VALUES (c, app.current_user_id(), v_title, coalesce(p_agent, 'supervisor'))
    RETURNING id INTO v;
    RETURN app._event_end(p_event, 'agent_thread_open', h, v);
  END
  $$;

CREATE FUNCTION app.agent_step_append_once(p_event uuid, p_thread uuid, p_kind text, p_tool text, p_args_sha256 text,
                                           p_outcome text, p_record_refs jsonb, p_tokens_in integer, p_tokens_out integer,
                                           p_ms integer, p_model text, p_provider text, p_endpoint text, p_run_state text)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    t public.agent_threads%ROWTYPE;
    v uuid;
    h text;
  BEGIN
    h := md5(jsonb_build_array(p_thread, p_kind, p_tool, p_args_sha256, p_outcome, p_record_refs, p_tokens_in, p_tokens_out,
                               p_ms, p_model, p_provider, p_endpoint, p_run_state)::text);
    v := app._event_begin(p_event, 'agent_step', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    t := app._agent_own_thread(c, p_thread);
    -- approval and commit steps are written by the decide / commit functions only
    IF p_kind IS NULL OR p_kind NOT IN ('route', 'model', 'tool_read', 'proposal', 'error')
       OR NOT app._agent_token_ok(p_outcome, 64)
       OR (p_tool IS NOT NULL AND NOT app._agent_token_ok(p_tool, 80))
       OR (p_args_sha256 IS NOT NULL AND p_args_sha256 !~ '^[0-9a-f]{64}$')
       OR NOT app._agent_refs_ok(coalesce(p_record_refs, '[]'::jsonb))
       OR (p_model IS NOT NULL AND NOT app._agent_token_ok(p_model, 100))
       OR (p_provider IS NOT NULL AND NOT app._agent_token_ok(p_provider, 40))
       OR (p_endpoint IS NOT NULL AND NOT app._agent_token_ok(p_endpoint, 60))
       OR p_tokens_in < 0 OR p_tokens_out < 0 OR p_ms < 0 OR p_ms > 600000
       OR (p_run_state IS NOT NULL AND p_run_state NOT IN ('received', 'routed', 'planning', 'tool_read', 'proposing',
                                                           'awaiting_approval', 'committing', 'done', 'blocked', 'failed', 'expired')) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    v := app._agent_step_insert(c, t.id, p_kind, p_tool, p_args_sha256, p_outcome, p_record_refs, p_tokens_in, p_tokens_out,
                                p_ms, p_model, p_provider, p_endpoint);
    IF p_run_state IS NOT NULL THEN
      UPDATE public.agent_threads x SET run_state = p_run_state WHERE x.company_id = c AND x.id = t.id;
    END IF;
    RETURN app._event_end(p_event, 'agent_step', h, v);
  END
  $$;

-- A proposal of the thread's user (the model loop runs as that user). The commit is bound to a client_event_id derived
-- from the proposal's own event: a retried proposal is the same action with the same commit event.
--
-- API-LAYER OBLIGATIONS (the database cannot check them, the next builder must keep them, see AGENT_API_OBLIGATIONS in
-- api/src/agent/types.ts)
--   1. p_ops, p_required_permission and p_needs_pin are fixed per tool on the SERVER (the tool's static definition),
--      never taken from model output. Here they are only shape-checked and walled (pay / HR, the proposer's right).
--   2. p_preview is built by server code from the stored typed input (and SQL reads), never written by the model.
--   3. The commit runs each op through the normal executor in the approving person's own session (never a model path),
--      so the executor's step-up PIN and the SQL PIN gates apply as for a person.
--   4. One clientEventId per op, derived from the action's stored client_event_id and the op's index
--      (deriveOpEventId), so a resumed commit replays every op instead of running it again.
--   5. Only replay-safe (*_once) ops may be committed.
CREATE FUNCTION app.agent_action_propose_once(p_event uuid, p_thread uuid, p_step uuid, p_tool text, p_input jsonb,
                                              p_preview jsonb, p_ops text[], p_required_permission text, p_needs_pin boolean)
  RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    t public.agent_threads%ROWTYPE;
    v uuid;
    h text;
  BEGIN
    h := md5(jsonb_build_array(p_thread, p_step, p_tool, p_input, p_preview, p_ops, p_required_permission, p_needs_pin)::text);
    v := app._event_begin(p_event, 'agent_action_propose', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    t := app._agent_own_thread(c, p_thread);
    IF NOT app._agent_token_ok(p_tool, 80) OR p_needs_pin IS NULL
       OR jsonb_typeof(p_input) IS DISTINCT FROM 'object' OR jsonb_typeof(p_preview) IS DISTINCT FROM 'object'
       OR octet_length(p_input::text) > 32768 OR octet_length(p_preview::text) > 32768
       OR p_ops IS NULL OR cardinality(p_ops) NOT BETWEEN 1 AND 20
       OR EXISTS (SELECT 1 FROM unnest(p_ops) o WHERE NOT app._agent_token_ok(o, 80))
       OR p_required_permission IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- the pay / HR wall first (app._agent_pay_hr): never an agent proposal on pay, wages, employees, attendance or time
    IF app._agent_pay_hr(p_required_permission) OR EXISTS (SELECT 1 FROM unnest(p_ops) o WHERE app._agent_pay_hr(o)) THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.permissions p WHERE p.code = p_required_permission) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app.require_permission(p_required_permission);
    IF p_step IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.agent_steps s WHERE s.company_id = c AND s.id = p_step AND s.thread_id = t.id) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    -- at most 8 open proposals in one thread
    IF (SELECT count(*) FROM public.agent_pending_actions a
         WHERE a.company_id = c AND a.thread_id = t.id AND NOT app._agent_action_terminal(a.state)) >= 8 THEN
      RAISE EXCEPTION 'too_many';
    END IF;
    INSERT INTO public.agent_pending_actions (company_id, thread_id, step_id, tool, input, preview, ops, client_event_id,
                                              needs_pin, required_permission, proposed_by)
    VALUES (c, t.id, p_step, p_tool, p_input, p_preview, p_ops, app._agent_commit_event(p_event),
            p_needs_pin, p_required_permission, app.current_user_id())
    RETURNING id INTO v;
    UPDATE public.agent_threads x SET last_activity_at = now() WHERE x.company_id = c AND x.id = t.id;
    RETURN app._event_end(p_event, 'agent_action_propose', h, v);
  END
  $$;

-- draft_proposal -> awaiting_user_approval (the preview is shown). Again on an awaiting action: same answer.
CREATE FUNCTION app.agent_action_publish(p_action uuid) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    r public.agent_pending_actions%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.agent_pending_actions a
     WHERE a.company_id = c AND a.id = p_action AND a.proposed_by = app.current_user_id() FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.state = 'awaiting_user_approval' THEN
      RETURN r.state;
    END IF;
    IF r.state <> 'draft_proposal' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF r.expires_at <= now() THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    UPDATE public.agent_pending_actions a SET state = 'awaiting_user_approval' WHERE a.company_id = c AND a.id = p_action;
    RETURN 'awaiting_user_approval';
  END
  $$;

-- The data changed under a proposal not yet committing (the propose / decide re-validation saw it): stale for good.
CREATE FUNCTION app.agent_action_mark_stale(p_action uuid, p_reason text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    r public.agent_pending_actions%ROWTYPE;
  BEGIN
    IF p_reason IS NOT NULL AND NOT app._agent_token_ok(p_reason, 64) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = p_action FOR UPDATE;
    IF NOT FOUND OR NOT app._agent_action_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.state = 'stale' THEN
      RETURN r.state;
    END IF;
    IF app._agent_action_terminal(r.state) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.state = 'committing' THEN
      -- a commit in flight is closed by its own finish (outcome stale), never from the side
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    UPDATE public.agent_pending_actions a SET state = 'stale', error_code = coalesce(p_reason, 'stale_proposal'), finished_at = now()
     WHERE a.company_id = c AND a.id = p_action;
    RETURN 'stale';
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 7. A person decides, then commits (never under app.ai_channel)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.agent_action_decide_once(p_event uuid, p_action uuid, p_decision text, p_note text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r public.agent_pending_actions%ROWTYPE;
    v uuid;
    h text;
    v_note text := left(nullif(btrim(p_note), ''), 500);
    v_state text;
  BEGIN
    -- first of all: a model path or a connector can never decide
    PERFORM app._agent_human_only();
    c := app._agent_gate();
    IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    h := md5(jsonb_build_array(p_action, p_decision, p_note)::text);
    v := app._event_begin(p_event, 'agent_action_decide', h);
    IF v IS NOT NULL THEN
      SELECT a.state INTO v_state FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = v;
      RETURN v_state;
    END IF;
    SELECT * INTO r FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = p_action FOR UPDATE;
    IF NOT FOUND OR NOT app._agent_action_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p_decision = 'approve' OR r.proposed_by IS DISTINCT FROM app.current_user_id() THEN
      PERFORM app.require_permission(r.required_permission);
    END IF;
    IF r.state = 'draft_proposal' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    IF r.state <> 'awaiting_user_approval' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.expires_at <= now() THEN
      RAISE EXCEPTION 'deadline_passed';
    END IF;
    IF p_decision = 'approve' AND r.needs_pin THEN
      PERFORM app.pin_gate();
    END IF;
    v_state := CASE p_decision WHEN 'approve' THEN 'approved' ELSE 'rejected' END;
    UPDATE public.agent_pending_actions a
       SET state = v_state, decided_by = app.current_user_id(), decided_at = now(), decision_note = v_note,
           finished_at = CASE WHEN v_state = 'rejected' THEN now() END
     WHERE a.company_id = c AND a.id = p_action;
    PERFORM app._agent_step_insert(c, r.thread_id, 'approval', r.tool, NULL, v_state,
                                   jsonb_build_array(jsonb_build_object('type', 'agent_action', 'id', r.id)),
                                   NULL, NULL, NULL, NULL, NULL, NULL);
    PERFORM app._event_end(p_event, 'agent_action_decide', h, p_action);
    RETURN v_state;
  END
  $$;

-- Exactly-once: approved -> committing (outcome run, with the stored client_event_id the API passes to the registry ops).
-- Again while committing: busy for 2 minutes, then run again with the SAME client_event_id (the *_once ops return the
-- first result, nothing runs twice). Executed: done with the result refs (nothing to run).
CREATE FUNCTION app.agent_action_commit_begin(p_action uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r public.agent_pending_actions%ROWTYPE;
    v_outcome text;
  BEGIN
    PERFORM app._agent_human_only();
    c := app._agent_gate();
    SELECT * INTO r FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = p_action FOR UPDATE;
    IF NOT FOUND OR NOT app._agent_action_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.decided_by IS DISTINCT FROM app.current_user_id() THEN
      IF r.state IN ('draft_proposal', 'awaiting_user_approval') THEN
        RAISE EXCEPTION 'invalid_transition';
      END IF;
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF r.state = 'executed' THEN
      v_outcome := 'done';
    ELSIF r.state = 'approved' THEN
      IF r.expires_at <= now() THEN
        RAISE EXCEPTION 'deadline_passed';
      END IF;
      PERFORM app.require_permission(r.required_permission);
      UPDATE public.agent_pending_actions a
         SET state = 'committing', commit_started_at = now(), commit_attempts = a.commit_attempts + 1, error_code = NULL
       WHERE a.company_id = c AND a.id = p_action;
      v_outcome := 'run';
    ELSIF r.state = 'committing' THEN
      IF r.commit_started_at > now() - interval '2 minutes' THEN
        v_outcome := 'busy';
      ELSE
        PERFORM app.require_permission(r.required_permission);
        UPDATE public.agent_pending_actions a
           SET commit_started_at = now(), commit_attempts = a.commit_attempts + 1
         WHERE a.company_id = c AND a.id = p_action;
        v_outcome := 'run';
      END IF;
    ELSE
      RAISE EXCEPTION 'already_decided';
    END IF;
    RETURN jsonb_build_object(
      'outcome', v_outcome, 'id', r.id, 'tool', r.tool, 'input', r.input, 'ops', to_jsonb(r.ops),
      'clientEventId', r.client_event_id, 'resultRefs', r.result_refs);
  END
  $$;

-- The end of a commit run: executed (result refs), failed (error code, terminal), retry (nothing ran: back to approved,
-- error code kept for the screen) or stale (the re-validation found changed data: terminal). executed again with the
-- same refs answers executed (a replayed finish).
CREATE FUNCTION app.agent_action_commit_finish(p_action uuid, p_outcome text, p_result_refs jsonb, p_error_code text) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    r public.agent_pending_actions%ROWTYPE;
    v_refs jsonb := coalesce(p_result_refs, '[]'::jsonb);
    v_state text;
  BEGIN
    PERFORM app._agent_human_only();
    c := app._agent_gate();
    IF p_outcome IS NULL OR p_outcome NOT IN ('executed', 'failed', 'retry', 'stale')
       OR NOT app._agent_refs_ok(v_refs)
       OR (p_error_code IS NOT NULL AND NOT app._agent_token_ok(p_error_code, 64))
       OR (p_outcome IN ('failed', 'retry') AND p_error_code IS NULL) THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = p_action FOR UPDATE;
    IF NOT FOUND OR NOT app._agent_action_visible(r) THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF r.decided_by IS DISTINCT FROM app.current_user_id() THEN
      RAISE EXCEPTION 'forbidden_role';
    END IF;
    IF r.state = 'executed' AND p_outcome = 'executed' AND r.result_refs = v_refs THEN
      RETURN r.state;
    END IF;
    IF app._agent_action_terminal(r.state) THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF r.state <> 'committing' THEN
      RAISE EXCEPTION 'invalid_transition';
    END IF;
    v_state := CASE p_outcome WHEN 'executed' THEN 'executed' WHEN 'failed' THEN 'failed' WHEN 'retry' THEN 'approved' ELSE 'stale' END;
    UPDATE public.agent_pending_actions a
       SET state = v_state,
           result_refs = CASE WHEN v_state = 'executed' THEN v_refs ELSE a.result_refs END,
           error_code = CASE WHEN v_state = 'executed' THEN NULL WHEN v_state = 'stale' THEN coalesce(p_error_code, 'stale_proposal') ELSE p_error_code END,
           finished_at = CASE WHEN v_state = 'approved' THEN NULL ELSE now() END
     WHERE a.company_id = c AND a.id = p_action;
    PERFORM app._agent_step_insert(c, r.thread_id, CASE WHEN v_state = 'executed' THEN 'commit' ELSE 'error' END, r.tool, NULL,
                                   CASE WHEN v_state = 'executed' THEN 'executed' ELSE coalesce(p_error_code, v_state) END,
                                   jsonb_build_array(jsonb_build_object('type', 'agent_action', 'id', r.id))
                                     || CASE WHEN v_state = 'executed' THEN v_refs ELSE '[]'::jsonb END,
                                   NULL, NULL, NULL, NULL, NULL, NULL);
    RETURN v_state;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 8. Reads
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._agent_action_json(r public.agent_pending_actions) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', r.id, 'threadId', CASE WHEN t.user_id = app.current_user_id() THEN r.thread_id END,
      'tool', r.tool, 'state', r.state, 'preview', r.preview, 'ops', to_jsonb(r.ops),
      'needsPin', r.needs_pin, 'requiredPermission', r.required_permission,
      'proposedByName', (SELECT u.display_name FROM public.users u WHERE u.id = r.proposed_by),
      'proposedAt', r.proposed_at, 'proposedAtLocal', app.casablanca_local(r.proposed_at),
      'expiresAt', r.expires_at, 'expired', r.state = 'expired' OR (NOT app._agent_action_terminal(r.state) AND r.state <> 'committing' AND r.expires_at <= now()),
      'decidedByName', (SELECT u.display_name FROM public.users u WHERE u.id = r.decided_by),
      'decidedAtLocal', CASE WHEN r.decided_at IS NULL THEN NULL ELSE app.casablanca_local(r.decided_at) END,
      'decisionNote', r.decision_note,
      'canDecide', r.state = 'awaiting_user_approval' AND r.expires_at > now() AND app.has_permission(r.required_permission),
      'resultRefs', r.result_refs, 'errorCode', r.error_code)
      FROM public.agent_threads t WHERE t.company_id = r.company_id AND t.id = r.thread_id
  $$;

CREATE FUNCTION app._agent_thread_json(t public.agent_threads) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object(
      'id', t.id, 'title', t.title, 'agent', t.agent, 'runState', t.run_state,
      'createdAt', t.created_at, 'lastActivityAt', t.last_activity_at,
      'lastActivityAtLocal', app.casablanca_local(t.last_activity_at),
      'waitingActions', (SELECT count(*)::int FROM public.agent_pending_actions a
                          WHERE a.company_id = t.company_id AND a.thread_id = t.id AND a.state = 'awaiting_user_approval'
                            AND a.expires_at > now()))
  $$;

CREATE FUNCTION app.agent_threads_list(p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
  BEGIN
    RETURN coalesce((
      SELECT jsonb_agg(app._agent_thread_json(x) ORDER BY x.last_activity_at DESC, x.id)
        FROM (SELECT * FROM public.agent_threads t
               WHERE t.company_id = c AND t.user_id = app.current_user_id()
               ORDER BY t.last_activity_at DESC, t.id
               LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)) x), '[]'::jsonb);
  END
  $$;

-- The caller's own thread with its steps and actions, else null.
CREATE FUNCTION app.agent_thread_get(p_thread uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    t public.agent_threads%ROWTYPE;
  BEGIN
    SELECT * INTO t FROM public.agent_threads x WHERE x.company_id = c AND x.id = p_thread AND x.user_id = app.current_user_id();
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    RETURN app._agent_thread_json(t) || jsonb_build_object(
      'steps', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', s.id, 'ordinal', s.ordinal, 'kind', s.kind, 'tool', s.tool, 'argsSha256', s.args_sha256,
                 'outcome', s.outcome, 'recordRefs', s.record_refs, 'tokensIn', s.tokens_in, 'tokensOut', s.tokens_out,
                 'ms', s.ms, 'model', s.model, 'provider', s.provider, 'endpoint', s.endpoint, 'at', s.at) ORDER BY s.ordinal)
          FROM public.agent_steps s WHERE s.company_id = c AND s.thread_id = t.id), '[]'::jsonb),
      'actions', coalesce((
        SELECT jsonb_agg(app._agent_action_json(a) ORDER BY a.proposed_at, a.id)
          FROM public.agent_pending_actions a WHERE a.company_id = c AND a.thread_id = t.id), '[]'::jsonb));
  END
  $$;

-- One action the caller may see (thread user, decider, or a holder of its permission), else null.
CREATE FUNCTION app.agent_action_get(p_action uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
    r public.agent_pending_actions%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.agent_pending_actions a WHERE a.company_id = c AND a.id = p_action;
    IF NOT FOUND OR NOT app._agent_action_visible(r) THEN
      RETURN NULL;
    END IF;
    RETURN app._agent_action_json(r);
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 9. Training capture (built switched off) and the expiry sweep
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.agent_training_capture(p_agent text, p_outcome text, p_trace jsonb) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app._agent_gate();
  BEGIN
    IF NOT coalesce((SELECT s.enabled FROM app.agent_platform_settings s WHERE s.key = 'training_capture'), false) THEN
      RETURN false;
    END IF;
    IF NOT app._terms_ai_training_ok(c) THEN
      RETURN false;
    END IF;
    IF p_agent IS NULL OR p_agent NOT IN ('supervisor', 'document', 'accounting_clerk', 'treasury_forecast')
       OR p_outcome IS NULL OR p_outcome NOT IN ('approved', 'edited', 'rejected')
       OR NOT app._agent_training_clean(p_trace) THEN
      RETURN false;
    END IF;
    INSERT INTO public.agent_training_traces (company_id, agent, outcome, trace) VALUES (c, p_agent, p_outcome, p_trace);
    RETURN true;
  END
  $$;

-- Every company: open actions past their expiry -> expired. For the server's command line / timer (no grant).
CREATE FUNCTION app.agent_actions_expire(p_limit integer) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    n integer;
  BEGIN
    WITH due AS (
      SELECT a.id FROM public.agent_pending_actions a
       WHERE a.state IN ('draft_proposal', 'awaiting_user_approval', 'approved') AND a.expires_at <= now()
       ORDER BY a.expires_at
       LIMIT least(greatest(coalesce(p_limit, 1000), 1), 10000)
         FOR UPDATE SKIP LOCKED)
    UPDATE public.agent_pending_actions a SET state = 'expired', finished_at = now()
      FROM due WHERE a.id = due.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN n;
  END
  $$;

-- ---------------------------------------------------------------------------------------------
-- 10. Owners and grants
-- ---------------------------------------------------------------------------------------------

ALTER FUNCTION app._agent_token_ok(text, integer) OWNER TO app_owner;
ALTER FUNCTION app._agent_refs_ok(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._agent_commit_event(uuid) OWNER TO app_owner;
ALTER FUNCTION app._agent_pay_hr(text) OWNER TO app_owner;
ALTER FUNCTION app._agent_training_clean(jsonb) OWNER TO app_owner;
ALTER FUNCTION app._agent_action_terminal(text) OWNER TO app_owner;
ALTER FUNCTION app._agent_action_move_ok(text, text) OWNER TO app_owner;
ALTER FUNCTION app.tg_agent_action_transition() OWNER TO app_owner;
ALTER FUNCTION app._agent_gate() OWNER TO app_owner;
ALTER FUNCTION app._agent_human_only() OWNER TO app_owner;
ALTER FUNCTION app._terms_ai_training_ok(uuid) OWNER TO app_owner;
ALTER FUNCTION app._agent_own_thread(uuid, uuid) OWNER TO app_owner;
ALTER FUNCTION app._agent_action_visible(public.agent_pending_actions) OWNER TO app_owner;
ALTER FUNCTION app._agent_step_insert(uuid, uuid, text, text, text, text, jsonb, integer, integer, integer, text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.agent_thread_open_once(uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.agent_step_append_once(uuid, uuid, text, text, text, text, jsonb, integer, integer, integer, text, text, text, text) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_propose_once(uuid, uuid, uuid, text, jsonb, jsonb, text[], text, boolean) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_publish(uuid) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_mark_stale(uuid, text) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_decide_once(uuid, uuid, text, text) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_commit_begin(uuid) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_commit_finish(uuid, text, jsonb, text) OWNER TO app_owner;
ALTER FUNCTION app._agent_action_json(public.agent_pending_actions) OWNER TO app_owner;
ALTER FUNCTION app._agent_thread_json(public.agent_threads) OWNER TO app_owner;
ALTER FUNCTION app.agent_threads_list(integer) OWNER TO app_owner;
ALTER FUNCTION app.agent_thread_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.agent_action_get(uuid) OWNER TO app_owner;
ALTER FUNCTION app.agent_training_capture(text, text, jsonb) OWNER TO app_owner;
ALTER FUNCTION app.agent_actions_expire(integer) OWNER TO app_owner;

REVOKE ALL ON FUNCTION
  app._agent_token_ok(text, integer), app._agent_refs_ok(jsonb), app._agent_commit_event(uuid), app._agent_pay_hr(text), app._agent_training_clean(jsonb),
  app._agent_action_terminal(text), app._agent_action_move_ok(text, text), app.tg_agent_action_transition(),
  app._agent_gate(), app._agent_human_only(), app._terms_ai_training_ok(uuid), app._agent_own_thread(uuid, uuid),
  app._agent_action_visible(public.agent_pending_actions),
  app._agent_step_insert(uuid, uuid, text, text, text, text, jsonb, integer, integer, integer, text, text, text),
  app.agent_thread_open_once(uuid, text, text),
  app.agent_step_append_once(uuid, uuid, text, text, text, text, jsonb, integer, integer, integer, text, text, text, text),
  app.agent_action_propose_once(uuid, uuid, uuid, text, jsonb, jsonb, text[], text, boolean),
  app.agent_action_publish(uuid), app.agent_action_mark_stale(uuid, text),
  app.agent_action_decide_once(uuid, uuid, text, text), app.agent_action_commit_begin(uuid),
  app.agent_action_commit_finish(uuid, text, jsonb, text),
  app._agent_action_json(public.agent_pending_actions), app._agent_thread_json(public.agent_threads),
  app.agent_threads_list(integer), app.agent_thread_get(uuid), app.agent_action_get(uuid),
  app.agent_training_capture(text, text, jsonb), app.agent_actions_expire(integer)
  FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  app.agent_thread_open_once(uuid, text, text),
  app.agent_step_append_once(uuid, uuid, text, text, text, text, jsonb, integer, integer, integer, text, text, text, text),
  app.agent_action_propose_once(uuid, uuid, uuid, text, jsonb, jsonb, text[], text, boolean),
  app.agent_action_publish(uuid), app.agent_action_mark_stale(uuid, text),
  app.agent_action_decide_once(uuid, uuid, text, text), app.agent_action_commit_begin(uuid),
  app.agent_action_commit_finish(uuid, text, jsonb, text),
  app.agent_threads_list(integer), app.agent_thread_get(uuid), app.agent_action_get(uuid),
  app.agent_training_capture(text, text, jsonb)
  TO app_user;
