-- 1440: Calculateur de devis, phase 4a, Mosaid IA: the run table, the cost rows and the budget terms.
-- Architecture C:\dev\erp-data\reviews\arch-estimation-engine-2026-12-05.md section 6, D14, D15, test 14. AFTER THE RELEASE.
-- REVIEW STOP: AI path (paid calls), money (budget, quota), company data (what reaches a model).
--
-- Three helps, all PROPOSALS a person accepts line by line (the model never writes anything):
--   suggest   : from a short description, a template + the answers (quantities) + a title      -> ai_drafts kind calc_lines
--   bordereau : from a tender's bordereau lines (designation, unit, quantity), groups + lines    -> ai_drafts kind calc_lines
--   prices    : from a supplier price list (PDF or photo), the printed prices per row            -> ai_drafts kind calc_prices (1441)
-- Rule D14: the model never sets a price, a cost, a rate or a margin, and none of those is ever sent to it. The two
-- calc_lines helps carry NO money field at all (closed key lists, checked in 1441). The one exception is the supplier's own
-- PRINTED price on a price list: it stays inside the draft's payload until a person with calc.templates accepts the row into
-- the company's price list (1419), and it is never sent anywhere from the database.
--
-- 1. public.calc_ai_runs: one row per call to the model (company, who, task, model, status, the draft it made). The row is
--    the budget reservation while the call runs (app._ai_committed counts it for 15 minutes) and the replay record
--    (same clientEventId + same request -> the same run, nothing is re-run or re-paid). No text, no prompt, no answer.
-- 2. ai_drafts.kind + calc_lines, calc_prices (the proposal itself; at most 200 lines / rows; 1310 pattern).
-- 3. ai_usage.task + calc_lines, calc_prices (restated from 0850); calc_run_id = the run (one row per run at most).
-- 4. app._ai_worst_case restated from 0850 with the two tasks; app._ai_committed restated from 0225 with the runs in flight;
--    app._plan_used_ai_docs restated from 0420: a finished calc call counts as one AI document of the plan's monthly quota.
-- 5. app._ai_draft_visible restated from 1310: the generic Mosaid IA list never shows a calc kind (they have their own reads).
-- The switches are the existing ai_doc_switches (0097): doc types calc_lines and calc_prices. No row = OFF, for every company.
-- Nothing here turns one on (set-ai-switch does, by us).

-- ---------------------------------------------------------------------------------------------
-- 1. Drafts: two more kinds, at most 200 lines
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_drafts DROP CONSTRAINT ai_drafts_kind_check;
ALTER TABLE public.ai_drafts ADD CONSTRAINT ai_drafts_kind_check CHECK (kind IN ('transfer', 'partner', 'filing', 'calc_lines', 'calc_prices'));
ALTER TABLE public.ai_drafts ADD CONSTRAINT ai_drafts_calc_lines_max CHECK (
  kind <> 'calc_lines' OR (jsonb_typeof(payload -> 'lines') = 'array' AND jsonb_array_length(payload -> 'lines') <= 200
                           AND octet_length(payload::text) <= 262144));
ALTER TABLE public.ai_drafts ADD CONSTRAINT ai_drafts_calc_prices_max CHECK (
  kind <> 'calc_prices' OR (jsonb_typeof(payload -> 'rows') = 'array' AND jsonb_array_length(payload -> 'rows') <= 200
                            AND octet_length(payload::text) <= 262144));

-- Audit (Fable review M2): the payload of a calculator proposal holds a supplier's printed prices (calc_prices) or a tender's
-- quantities: money-like data that is NOT readable with audit.view alone. The audit row stays (who made it, who decided, when,
-- the kept / total note) but its payload is masked, as the cost columns of other tables are (0992 pattern).
DROP TRIGGER audit_row ON public.ai_drafts;
CREATE TRIGGER audit_row AFTER INSERT OR UPDATE ON public.ai_drafts FOR EACH ROW
  WHEN (NEW.kind NOT IN ('calc_lines', 'calc_prices')) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row_delete AFTER DELETE ON public.ai_drafts FOR EACH ROW
  WHEN (OLD.kind NOT IN ('calc_lines', 'calc_prices')) EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit_row_calc AFTER INSERT OR UPDATE ON public.ai_drafts FOR EACH ROW
  WHEN (NEW.kind IN ('calc_lines', 'calc_prices')) EXECUTE FUNCTION app.audit_row_masked('payload');
CREATE TRIGGER audit_row_calc_delete AFTER DELETE ON public.ai_drafts FOR EACH ROW
  WHEN (OLD.kind IN ('calc_lines', 'calc_prices')) EXECUTE FUNCTION app.audit_row_masked('payload');

-- ---------------------------------------------------------------------------------------------
-- 2. The run table
-- ---------------------------------------------------------------------------------------------

CREATE TABLE public.calc_ai_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id      uuid NOT NULL REFERENCES public.companies (id),
  client_event_id uuid NOT NULL,
  request_hash    text NOT NULL,
  task            text NOT NULL CHECK (task IN ('suggest', 'bordereau', 'prices')),
  model           text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  status          text NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours', 'propose', 'echec')),
  draft_id        uuid,
  error_code      text CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,40}$'),
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (company_id, id),
  UNIQUE (company_id, client_event_id),
  FOREIGN KEY (company_id, created_by) REFERENCES app.company_record_actors (company_id, user_id),
  FOREIGN KEY (company_id, draft_id) REFERENCES public.ai_drafts (company_id, id),
  CHECK ((status = 'en_cours') = (finished_at IS NULL)),
  CHECK ((status = 'propose') = (draft_id IS NOT NULL))
);
CREATE INDEX calc_ai_runs_flight_idx ON public.calc_ai_runs (company_id, created_at DESC) WHERE status = 'en_cours';
ALTER TABLE public.calc_ai_runs OWNER TO app_owner;
ALTER TABLE public.calc_ai_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.calc_ai_runs FROM PUBLIC, app_user;
-- No app_user privilege (1401 pattern): the policy only states the company term for the meta-tests.
CREATE POLICY calc_ai_runs_select ON public.calc_ai_runs FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()));
-- Not audited by audit_row: like ai_usage, a cost / replay log written only by the functions of 1440-1441.

-- ---------------------------------------------------------------------------------------------
-- 3. Cost rows: two more tasks (0850 list), one row per run at most
-- ---------------------------------------------------------------------------------------------

ALTER TABLE public.ai_usage DROP CONSTRAINT ai_usage_task_check;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_task_check
  CHECK (task IN ('tender_read', 'tender_go', 'inbox_read', 'voice_chat', 'text_chat', 'calc_lines', 'calc_prices'));
ALTER TABLE public.ai_usage ADD COLUMN calc_run_id uuid REFERENCES public.calc_ai_runs (id);
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_calc_run CHECK (calc_run_id IS NULL OR task IN ('calc_lines', 'calc_prices'));
CREATE UNIQUE INDEX ai_usage_calc_run_idx ON public.ai_usage (calc_run_id) WHERE calc_run_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------
-- 4. Worst case, committed, plan quota
-- ---------------------------------------------------------------------------------------------

-- 0850 + calc_lines (text only: a description, or up to 200 bordereau lines in, at most 200 lines out: 40 000 in + 16 000 out)
-- + calc_prices (a PDF or photo of a price list: 150 000 in + 16 000 out).
CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, app._ai_inbox_max_out(p_model), 0, 0)
                       WHEN 'voice_chat' THEN app._ai_live_cost_micro(p_model, 120000, 7500, 2000, 7500)
                       WHEN 'text_chat' THEN app._ai_cost_micro(p_model, 120000, 4096, 0, 0)
                       WHEN 'calc_lines' THEN app._ai_cost_micro(p_model, 40000, 16000, 0, 0)
                       WHEN 'calc_prices' THEN app._ai_cost_micro(p_model, 150000, 16000, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- 0225 + the calc runs in flight (en_cours, younger than 15 minutes) at their worst case.
CREATE OR REPLACE FUNCTION app._ai_committed(p_company uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._ai_spent(p_company)
           + coalesce((SELECT sum(app._ai_worst_case(p.task, p.model)) FROM public.tender_ai_proposals p
                        WHERE p.company_id = p_company AND p.status = 'en_cours' AND p.created_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('inbox_read', i.ai_reserved_model)) FROM public.inbox_items i
                        WHERE i.company_id = p_company AND i.ai_reserved_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('voice_chat', s.model)) FROM public.voice_chat_sessions s
                        WHERE s.company_id = p_company AND s.ended_at IS NULL AND s.started_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case(CASE r.task WHEN 'prices' THEN 'calc_prices' ELSE 'calc_lines' END, r.model))
                         FROM public.calc_ai_runs r
                        WHERE r.company_id = p_company AND r.status = 'en_cours' AND r.created_at >= now() - interval '15 minutes'), 0)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_committed(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_committed(uuid) FROM PUBLIC;

-- 0420 + the finished calc calls of the month (outcome ok) and the calc runs in flight: one AI document each.
CREATE OR REPLACE FUNCTION app._plan_used_ai_docs(p_company uuid) RETURNS integer
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT (
      (SELECT count(*)::integer
         FROM public.ai_usage u
        WHERE u.company_id = p_company
          AND u.task = 'inbox_read'
          AND u.outcome = 'ok'
          AND u.created_at >= app._ai_month_start())
      +
      (SELECT count(*)::integer
         FROM public.inbox_items i
        WHERE i.company_id = p_company
          AND i.ai_reserve_id IS NOT NULL
          AND i.ai_reserved_at >= app._ai_month_start())
      +
      (SELECT count(*)::integer
         FROM public.ai_usage u
        WHERE u.company_id = p_company
          AND u.task IN ('calc_lines', 'calc_prices')
          AND u.outcome = 'ok'
          AND u.created_at >= app._ai_month_start())
      +
      (SELECT count(*)::integer
         FROM public.calc_ai_runs r
        WHERE r.company_id = p_company
          AND r.status = 'en_cours'
          AND r.created_at >= now() - interval '15 minutes')
    )::integer;
  $$;
ALTER FUNCTION app._plan_used_ai_docs(uuid) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._plan_used_ai_docs(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- 5. The generic Mosaid IA list never shows a calc proposal (1310 body + one rule)
-- ---------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app._ai_draft_visible(r public.ai_drafts) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    d public.drive_documents%ROWTYPE;
  BEGIN
    IF r.company_id IS DISTINCT FROM app.current_company_id() THEN
      RETURN false;
    END IF;
    -- 1440: calculator proposals are read through app.calc_ai_drafts_list (calc.use / calc.templates, never an AI channel).
    IF r.kind IN ('calc_lines', 'calc_prices') THEN
      RETURN false;
    END IF;
    IF r.kind = 'transfer' THEN
      -- As the stock screens (0170 / 0410 locations_select): a store hidden from the caller hides the proposal.
      RETURN app.has_permission('stock.view_movements')
         AND NOT ((r.payload ->> 'from_location_id')::uuid = ANY (app.hidden_stock_locations())
                  OR (r.payload ->> 'to_location_id')::uuid = ANY (app.hidden_stock_locations()));
    ELSIF r.kind = 'partner' THEN
      RETURN app.has_permission('partners.view');
    END IF;
    SELECT * INTO d FROM public.drive_documents x WHERE x.company_id = r.company_id AND x.id = r.document_id;
    RETURN FOUND AND d.purged_at IS NULL
       AND app.drive_doc_visible(d.folder_id, d.linked_type, d.linked_id, d.doc_type)
       AND NOT app._ai_filing_walled(r.company_id, r.document_id);
  END
  $$;
ALTER FUNCTION app._ai_draft_visible(public.ai_drafts) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_draft_visible(public.ai_drafts) FROM PUBLIC;
