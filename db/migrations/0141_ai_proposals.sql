-- 0141: AI proposals for Marchés (plan 2026-11-18-plan-new-apps.md §6.2 / slice MP5: "AI reading of the
-- tender file into a proposal, never auto-accepted"; go / no-go help; plan-sector-ai.md phase 1b).
-- REVIEW STOP: AI path + company data + text from outside (tender files may carry instructions).
--
-- The AI only PROPOSES. Nothing the model answers is written into a business table here: a person
-- opens the proposal, ticks / corrects what is right and presses "Appliquer"; only then are the
-- existing tender functions called (as that person, with their rights).
--
-- 1. tender_ai_proposals (company wall, RLS + tenders.view): one row per AI task on a tender.
--    task  tender_read = reading of the tender file (RC / CPS / BPU / avis) -> header fields, lots,
--                        papers asked, price lines, contract terms, risks (payload, normalised by the
--                        API: amounts in centimes, dates as Casablanca 'YYYY-MM-DDTHH:MM');
--          tender_go   = go / no-go advice from the facts listed in (4) only.
--    status en_cours -> propose | echec;  propose -> accepte | rejete. en_cours older than 15 min
--           counts as failed (the call cannot have outlived the server's timeout): the reads show it as
--           echec at once; the next begin on the tender writes it so and records the call's worst-case
--           cost (a late finish replaces that estimate with the real tokens).
--    The model's raw text is never stored: only the validated payload (<= 256 KB) and flags
--    (e.g. 'consigne_suspecte' when the file seems to talk to the AI, 'tronque' when the answer
--    was cut at the token cap).
-- 2. Switches (0097 ai_doc_switches, set by us with `npm run set-ai-switch`): task tender_read needs
--    the switch 'marches_lecture' ON, tender_go the switch 'marches_avis' ON. The model and pack
--    version come from the switch row, never from the browser. Off / no row -> ai_disabled.
-- 3. app.ai_tender_read_begin_once(event, tender, documents[])                          tenders.manage
--    Tender open (repere / etude / preparation); 1 to 5 Drive documents, each a PDF of this company,
--    readable by the caller (app.drive_can_read), not in the bin, and inside the tender's own
--    "1 Dossier d'appel d'offres" sub-folder (or below): no other paper of the company (our priced
--    offer, bank cautions, letters, RH...) can be sent to the model through this path.
--    No other proposal en_cours on the tender (ai_busy). Budget (0140): worst case of one call.
--    Returns { proposalId, replay, status, model, packVersion, sectors, examples, documents }:
--    examples = up to 20 of this company's own earlier corrections of tender readings (field, read,
--    fixed), newest first. Same event again -> the same proposal, replay true, nothing re-run.
-- 4. app.ai_tender_go_begin_once(event, tender)                                         tenders.manage
--    Same checks (no documents). Returns { proposalId, replay, status, model, facts }. facts is THE
--    WHOLE list of company data that may reach the model for the advice: the tender's own notice
--    fields (reference, object, nature, procedure, buyer type, place, estimate, caution, days left,
--    qualification asked, lots), the papers ring counts and the labels of missing papers, the
--    company's qualifications (sector / qualification / class, valid on the deadline yes / no), the
--    bid total as a percentage of the estimate (no price line, no cost, no margin), and the terms /
--    risks of the latest reading proposal. No names of people, no customer, no cost, no bank.
-- 5. app.ai_proposal_finish(proposal, ok, payload, flags, error, model, in, out, cache_w, cache_r)
--    Internal op (the API process, as the caller who began it; nobody else): writes the outcome and
--    ONE ai_usage row with the cost computed from the tokens (0140). Only from en_cours.
-- 6. app.ai_tender_accept_once(event, proposal, selection)                              tenders.manage
--    selection = { header: {field: value}, lots: [...], papers: [...], lines: [...] } as the person
--    left them on screen (corrected or not; each list may be empty). Applied through
--    app.tender_update, app.tender_lot_save (only lot numbers not already on the tender),
--    app.tender_requirement_save (only labels not already there, any case) and app.tender_lines_import
--    (grouped by lot number; refused as duplicate_document when the tender already has price lines;
--    never a price / VAT rate / cost / item); every rule of those functions applies unchanged. A header value the
--    person changed from the proposal is kept as a correction (ai_corrections, doc type
--    'marches_lecture', source 'ai_proposal:<id>') so the next reading of this company can learn it.
--    Proposal -> accepte with counts in applied. Same event again -> same id; other content ->
--    invalid_event. A proposal not in 'propose' -> already_decided.
-- 7. app.ai_proposal_reject(proposal, reason)                                            tenders.manage
--    propose -> rejete (again -> nothing). Reason optional (<= 500).
--
-- client_events kinds: ai_tender_read, ai_tender_go, ai_tender_accept (db/README.md).
-- Error codes: ai_disabled, ai_budget_exceeded, ai_busy, already_decided, invalid_event, invalid_input,
-- not_found, forbidden_role.

CREATE TABLE public.tender_ai_proposals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id    uuid NOT NULL REFERENCES public.companies (id),
  task          text NOT NULL CHECK (task IN ('tender_read', 'tender_go')),
  tender_id     uuid NOT NULL,
  document_ids  uuid[] NOT NULL DEFAULT '{}' CHECK (cardinality(document_ids) <= 5),
  status        text NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours', 'propose', 'echec', 'accepte', 'rejete')),
  model         text NOT NULL CHECK (length(model) BETWEEN 1 AND 100),
  pack_version  text CHECK (pack_version IS NULL OR length(pack_version) BETWEEN 1 AND 32),
  payload       jsonb CHECK (payload IS NULL OR (jsonb_typeof(payload) = 'object' AND octet_length(payload::text) <= 262144)),
  flags         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(flags) <= 10),
  error_code    text CHECK (error_code IS NULL OR error_code ~ '^[a-z_]{1,40}$'),
  applied       jsonb,
  reject_reason text CHECK (reject_reason IS NULL OR length(reject_reason) BETWEEN 1 AND 500),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  decided_by    uuid,
  decided_at    timestamptz,
  UNIQUE (company_id, id),
  FOREIGN KEY (company_id, tender_id) REFERENCES public.tenders (company_id, id),
  FOREIGN KEY (company_id, created_by) REFERENCES public.memberships (company_id, user_id),
  FOREIGN KEY (company_id, decided_by) REFERENCES public.memberships (company_id, user_id),
  CHECK ((status = 'en_cours') = (finished_at IS NULL)),
  CHECK ((status IN ('accepte', 'rejete')) = (decided_at IS NOT NULL AND decided_by IS NOT NULL)),
  CHECK (status NOT IN ('propose', 'accepte', 'rejete') OR payload IS NOT NULL)
);
CREATE INDEX tender_ai_proposals_idx ON public.tender_ai_proposals (company_id, tender_id, created_at DESC);
ALTER TABLE public.tender_ai_proposals OWNER TO app_owner;

ALTER TABLE public.ai_usage
  ADD CONSTRAINT ai_usage_proposal_fk FOREIGN KEY (proposal_id) REFERENCES public.tender_ai_proposals (id);

ALTER TABLE public.tender_ai_proposals ENABLE ROW LEVEL SECURITY;
CREATE POLICY tender_ai_proposals_select ON public.tender_ai_proposals FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('tenders.view')));
REVOKE ALL ON public.tender_ai_proposals FROM PUBLIC;
GRANT SELECT ON public.tender_ai_proposals TO app_user;

-- Not audited by audit_row (QA fix): the row would copy the payload (text from the tender file, up to
-- 256 KB) into the audit log twice. Who began / decided and what was applied are on the row itself,
-- and every applied change goes through the audited tender functions.

-- ---------------------------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------------------------

-- The switch of a task: model + pack version, or ai_disabled.
CREATE FUNCTION app._ai_task_switch(p_switch text, OUT model text, OUT pack_version text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    SELECT s.model, s.pack_version INTO model, pack_version FROM public.ai_doc_switches s
     WHERE s.company_id = app.current_company_id() AND s.doc_type = p_switch AND s.enabled;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'ai_disabled';
    END IF;
  END
  $$;
ALTER FUNCTION app._ai_task_switch(text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_task_switch(text) FROM PUBLIC;

-- Locks the tender (open stages only) and refuses a second running task on it.
CREATE FUNCTION app._ai_tender_ready(p_tender uuid) RETURNS public.tenders
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    t public.tenders%ROWTYPE;
  BEGIN
    t := app._tender_locked(p_tender);
    PERFORM app._tender_require_open(t.stage);
    -- A run older than 15 minutes is dead (the API gives up long before): mark it failed.
    -- The call may have been billed without its tokens ever coming back (API crash): its WORST CASE is
    -- recorded as a failed call (QA fix); a late finish replaces it with the real tokens.
    WITH dead AS (
      UPDATE public.tender_ai_proposals p SET status = 'echec', error_code = 'timeout', finished_at = now()
       WHERE p.company_id = t.company_id AND p.tender_id = t.id AND p.status = 'en_cours'
         AND p.created_at < now() - interval '15 minutes'
      RETURNING p.*)
    INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
    SELECT d.company_id, d.task, d.id, d.model, CASE d.task WHEN 'tender_read' THEN 400000 ELSE 20000 END,
           CASE d.task WHEN 'tender_read' THEN 16000 ELSE 4000 END, app._ai_worst_case(d.task, d.model), 'echec', d.created_by
      FROM dead d;
    IF EXISTS (SELECT 1 FROM public.tender_ai_proposals p WHERE p.company_id = t.company_id AND p.tender_id = t.id AND p.status = 'en_cours') THEN
      RAISE EXCEPTION 'ai_busy';
    END IF;
    RETURN t;
  END
  $$;
ALTER FUNCTION app._ai_tender_ready(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_tender_ready(uuid) FROM PUBLIC;

CREATE FUNCTION app._ai_proposal_head(p_id uuid, p_replay boolean) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT jsonb_build_object('proposalId', p.id, 'replay', p_replay, 'status', p.status, 'model', p.model,
                              'packVersion', p.pack_version)
      FROM public.tender_ai_proposals p WHERE p.company_id = app.current_company_id() AND p.id = p_id
  $$;
ALTER FUNCTION app._ai_proposal_head(uuid, boolean) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_proposal_head(uuid, boolean) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- (3) Reading of the tender file
-- ---------------------------------------------------------------------------------------------

-- Worst case of one reading call for the budget: 5 PDFs of 100 pages (~3 000 tokens a page) are
-- refused by the API size limit long before; 400 000 input + 16 000 output tokens is the reserve.
CREATE FUNCTION app.ai_tender_read_begin_once(p_event uuid, p_tender uuid, p_documents uuid[]) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    sw record;
    h text;
    v uuid;
    v_docs uuid[];
    v_bad integer;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    IF p_documents IS NULL OR cardinality(p_documents) NOT BETWEEN 1 AND 5 OR array_position(p_documents, NULL) IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT array_agg(DISTINCT x ORDER BY x) INTO v_docs FROM unnest(p_documents) x;
    h := md5(jsonb_build_array(p_tender, v_docs)::text);
    v := app._event_begin(p_event, 'ai_tender_read', h);
    IF v IS NOT NULL THEN
      RETURN app._ai_proposal_head(v, true)
             || jsonb_build_object('sectors', '[]'::jsonb, 'examples', '[]'::jsonb, 'documents', '[]'::jsonb);
    END IF;
    sw := app._ai_task_switch('marches_lecture');
    t := app._ai_tender_ready(p_tender);
    -- Every document: this company, a PDF, not in the bin, readable by the caller, in the tender's folder tree.
    -- Only the "1 Dossier d'appel d'offres" sub-folder (and below): never "2 Soumission" (our priced
    -- offer), "6 Cautions" (bank papers) or "9 Courriers" (QA fix).
    WITH RECURSIVE tree AS (
      SELECT f.id FROM public.drive_folders f
       WHERE f.company_id = c AND f.parent_id = t.drive_folder_id AND f.name = '1 Dossier d''appel d''offres' AND NOT f.archived
      UNION
      SELECT f.id FROM public.drive_folders f JOIN tree ON f.parent_id = tree.id WHERE f.company_id = c
    )
    SELECT count(*)::int INTO v_bad
      FROM unnest(v_docs) x
     WHERE NOT EXISTS (
       SELECT 1 FROM public.drive_documents d
         JOIN public.drive_document_versions dv ON dv.company_id = d.company_id AND dv.document_id = d.id AND dv.version_no = d.current_version
         JOIN public.files f ON f.company_id = dv.company_id AND f.id = dv.file_id
        WHERE d.company_id = c AND d.id = x AND d.trashed_at IS NULL AND f.mime = 'application/pdf'
          AND d.folder_id IN (SELECT tree.id FROM tree) AND app.drive_can_read(d.id));
    IF v_bad > 0 THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    PERFORM app._ai_budget_reserve('tender_read', sw.model);
    INSERT INTO public.tender_ai_proposals (company_id, task, tender_id, document_ids, model, pack_version, created_by)
    VALUES (c, 'tender_read', t.id, v_docs, sw.model, sw.pack_version, app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._event_end(p_event, 'ai_tender_read', h, v);
    RETURN app._ai_proposal_head(v, false) || jsonb_build_object(
      'sectors', coalesce((SELECT jsonb_agg(s.sector ORDER BY s.sector) FROM public.company_sectors s WHERE s.company_id = c), '[]'::jsonb),
      'examples', coalesce((
        SELECT jsonb_agg(jsonb_build_object('fieldKey', e.field_key, 'readValue', left(e.read_value, 200), 'fixedValue', left(e.fixed_value, 200))
                         ORDER BY e.fixed_at DESC)
          FROM (SELECT * FROM public.ai_corrections k WHERE k.company_id = c AND k.doc_type = 'marches_lecture'
                 ORDER BY k.fixed_at DESC, k.id LIMIT 20) e), '[]'::jsonb),
      'documents', (SELECT jsonb_agg(jsonb_build_object('id', d.id, 'name', d.name) ORDER BY d.name, d.id)
                      FROM public.drive_documents d WHERE d.company_id = c AND d.id = ANY (v_docs)));
  END
  $$;
ALTER FUNCTION app.ai_tender_read_begin_once(uuid, uuid, uuid[]) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_tender_read_begin_once(uuid, uuid, uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_tender_read_begin_once(uuid, uuid, uuid[]) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- (4) Go / no-go advice: the facts (the only company data that leaves)
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app._ai_tender_facts(p_tender uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    t public.tenders%ROWTYPE;
    v_day date;
    v_bid bigint;
    v_ring record;
    v_last jsonb;
  BEGIN
    SELECT * INTO t FROM public.tenders x WHERE x.company_id = c AND x.id = p_tender;
    v_day := app._tender_paper_day(t.submission_deadline);
    SELECT b.ttc_centimes INTO v_bid FROM app.tender_bid_amounts(ARRAY[t.id]) b WHERE b.tender_id = t.id;
    SELECT p.ready, p.total, p.missing, p.expired INTO v_ring FROM app.tender_papers(ARRAY[t.id]) p WHERE p.tender_id = t.id;
    SELECT p.payload INTO v_last FROM public.tender_ai_proposals p
     WHERE p.company_id = c AND p.tender_id = t.id AND p.task = 'tender_read' AND p.status IN ('propose', 'accepte')
     ORDER BY p.created_at DESC, p.id LIMIT 1;
    RETURN jsonb_strip_nulls(jsonb_build_object(
      'reference', t.reference,
      'object', t.object,
      'nature', t.nature,
      'procedure', t.procedure,
      'buyerType', (SELECT cu.buyer_type FROM public.customers cu WHERE cu.company_id = c AND cu.id = t.buyer_customer_id),
      'place', t.place,
      'estimateCentimes', t.estimate_centimes,
      'cautionCentimes', t.caution_centimes,
      'daysLeft', CASE WHEN t.submission_deadline IS NOT NULL
                       THEN (t.submission_deadline AT TIME ZONE 'Africa/Casablanca')::date - (now() AT TIME ZONE 'Africa/Casablanca')::date END,
      'qualificationAsked', t.qualification_text,
      'lots', (SELECT jsonb_agg(jsonb_build_object('lotNo', l.lot_no, 'object', l.object, 'estimateCentimes', l.estimate_centimes,
                                                   'weBid', l.we_bid) ORDER BY l.lot_no)
                 FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = t.id),
      'papers', jsonb_build_object('ready', coalesce(v_ring.ready, 0), 'total', coalesce(v_ring.total, 0),
                                   'missing', coalesce(v_ring.missing, 0), 'expired', coalesce(v_ring.expired, 0),
                                   'missingLabels', (SELECT jsonb_agg(r.label ORDER BY r.position)
                                                       FROM public.tender_requirements r
                                                       JOIN app.tender_requirement_states(t.id) s ON s.requirement_id = r.id
                                                      WHERE r.company_id = c AND r.tender_id = t.id AND s.state IN ('manquant', 'expire'))),
      'ourQualifications', (SELECT jsonb_agg(jsonb_build_object('sector', q.sector_code, 'sectorLabel', q.sector_label,
                                                                'qualification', q.qualification_code, 'qualificationLabel', q.qualification_label,
                                                                'class', q.class,
                                                                'validOnDeadline', v_day IS NULL OR q.expires_on IS NULL OR q.expires_on >= v_day)
                                             ORDER BY q.sector_code, q.qualification_code)
                              FROM public.company_qualifications q WHERE q.company_id = c),
      'bidPercentOfEstimate', CASE WHEN coalesce(v_bid, 0) > 0 AND coalesce(t.estimate_centimes, 0) > 0
                                   THEN round(v_bid * 100.0 / t.estimate_centimes, 1) END,
      'contractTerms', v_last -> 'terms',
      'risksRead', v_last -> 'risks'));
  END
  $$;
ALTER FUNCTION app._ai_tender_facts(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_tender_facts(uuid) FROM PUBLIC;

-- Worst case of one advice call: 20 000 input + 4 000 output tokens.
CREATE FUNCTION app.ai_tender_go_begin_once(p_event uuid, p_tender uuid) RETURNS jsonb
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    t public.tenders%ROWTYPE;
    sw record;
    h text;
    v uuid;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    h := md5(jsonb_build_array(p_tender)::text);
    v := app._event_begin(p_event, 'ai_tender_go', h);
    IF v IS NOT NULL THEN
      RETURN app._ai_proposal_head(v, true) || jsonb_build_object('facts', '{}'::jsonb);
    END IF;
    sw := app._ai_task_switch('marches_avis');
    t := app._ai_tender_ready(p_tender);
    PERFORM app._ai_budget_reserve('tender_go', sw.model);
    INSERT INTO public.tender_ai_proposals (company_id, task, tender_id, model, pack_version, created_by)
    VALUES (c, 'tender_go', t.id, sw.model, sw.pack_version, app.current_user_id())
    RETURNING id INTO v;
    PERFORM app._event_end(p_event, 'ai_tender_go', h, v);
    RETURN app._ai_proposal_head(v, false) || jsonb_build_object('facts', app._ai_tender_facts(t.id));
  END
  $$;
ALTER FUNCTION app.ai_tender_go_begin_once(uuid, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_tender_go_begin_once(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_tender_go_begin_once(uuid, uuid) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- (5) Outcome + cost of one call
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ai_proposal_finish(p_id uuid, p_ok boolean, p_payload jsonb, p_flags text[], p_error text,
                                       p_model text, p_in integer, p_out integer, p_cw integer, p_cr integer) RETURNS text
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid := app.current_company_id();
    p public.tender_ai_proposals%ROWTYPE;
    v_status text;
  BEGIN
    SELECT * INTO p FROM public.tender_ai_proposals x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
    -- Only the person who began it (the API runs the call in their name), only once.
    IF NOT FOUND OR p.created_by IS DISTINCT FROM app.current_user_id() THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p.status <> 'en_cours' AND NOT (p.status = 'echec' AND p.error_code = 'timeout') THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    IF p_ok IS NULL OR (p_ok AND (p_payload IS NULL OR jsonb_typeof(p_payload) <> 'object'))
       OR (NOT p_ok AND (p_error IS NULL OR p_error !~ '^[a-z_]{1,40}$'))
       OR coalesce(cardinality(p_flags), 0) > 10
       OR EXISTS (SELECT 1 FROM unnest(coalesce(p_flags, '{}')) f WHERE f IS NULL OR f !~ '^[a-z_]{1,40}$')
       OR p_in IS NULL OR p_out IS NULL OR p_cw IS NULL OR p_cr IS NULL OR least(p_in, p_out, p_cw, p_cr) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    -- Too late (the run was declared dead and its worst case recorded): the real tokens replace the
    -- estimate, the proposal stays failed.
    IF p.status = 'echec' THEN
      DELETE FROM public.ai_usage u WHERE u.company_id = c AND u.proposal_id = p.id;
      IF p_in + p_out + p_cw + p_cr > 0 THEN
        INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cache_write_tokens,
                                     cache_read_tokens, cost_micro_usd, outcome, user_id)
        VALUES (c, p.task, p.id, coalesce(p_model, p.model), p_in, p_out, p_cw, p_cr,
                app._ai_cost_micro(coalesce(p_model, p.model), p_in, p_out, p_cw, p_cr), 'echec', app.current_user_id());
      END IF;
      RETURN 'echec';
    END IF;
    -- A call that never reached the model (no tokens) is still a failed proposal but costs nothing.
    IF p_in + p_out + p_cw + p_cr > 0 THEN
      INSERT INTO public.ai_usage (company_id, task, proposal_id, model, input_tokens, output_tokens, cache_write_tokens,
                                   cache_read_tokens, cost_micro_usd, outcome, user_id)
      VALUES (c, p.task, p.id, coalesce(p_model, p.model), p_in, p_out, p_cw, p_cr,
              app._ai_cost_micro(coalesce(p_model, p.model), p_in, p_out, p_cw, p_cr),
              CASE WHEN p_ok THEN 'ok' ELSE 'echec' END, app.current_user_id());
    END IF;
    v_status := CASE WHEN p_ok THEN 'propose' ELSE 'echec' END;
    UPDATE public.tender_ai_proposals
       SET status = v_status, payload = CASE WHEN p_ok THEN p_payload END, flags = coalesce(p_flags, '{}'),
           error_code = CASE WHEN p_ok THEN NULL ELSE p_error END, finished_at = now()
     WHERE id = p.id;
    RETURN v_status;
  END
  $$;
ALTER FUNCTION app.ai_proposal_finish(uuid, boolean, jsonb, text[], text, text, integer, integer, integer, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_proposal_finish(uuid, boolean, jsonb, text[], text, text, integer, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_proposal_finish(uuid, boolean, jsonb, text[], text, text, integer, integer, integer, integer) TO app_user;

-- ---------------------------------------------------------------------------------------------
-- (6) Accept (a person applies what they checked) / (7) reject
-- ---------------------------------------------------------------------------------------------

CREATE FUNCTION app.ai_tender_accept_once(p_event uuid, p_proposal uuid, p_selection jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    p public.tender_ai_proposals%ROWTYPE;
    t public.tenders%ROWTYPE;
    h text;
    v uuid;
    v_header jsonb;
    v_key text;
    v_read text;
    v_fixed text;
    e jsonb;
    v_lot uuid;
    v_lot_no integer;
    n_header integer := 0;
    n_lots integer := 0;
    n_papers integer := 0;
    n_lines integer := 0;
    n_fixed integer := 0;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    IF p_selection IS NULL OR jsonb_typeof(p_selection) <> 'object' THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(p_selection, ARRAY['header', 'lots', 'papers', 'lines']);
    v_header := coalesce(p_selection -> 'header', '{}'::jsonb);
    IF jsonb_typeof(v_header) <> 'object'
       OR jsonb_typeof(coalesce(p_selection -> 'lots', '[]')) <> 'array' OR jsonb_array_length(coalesce(p_selection -> 'lots', '[]')) > 50
       OR jsonb_typeof(coalesce(p_selection -> 'papers', '[]')) <> 'array' OR jsonb_array_length(coalesce(p_selection -> 'papers', '[]')) > 100
       OR jsonb_typeof(coalesce(p_selection -> 'lines', '[]')) <> 'array' OR jsonb_array_length(coalesce(p_selection -> 'lines', '[]')) > 500 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app._json_keys(v_header, ARRAY['reference', 'buyer_name', 'object', 'estimate_centimes', 'caution_centimes',
                                           'submission_deadline', 'opening_at', 'site_visit_at', 'offer_validity_days', 'place',
                                           'qualification_text']);
    h := md5(jsonb_build_array(p_proposal, p_selection)::text);
    v := app._event_begin(p_event, 'ai_tender_accept', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    SELECT * INTO p FROM public.tender_ai_proposals x WHERE x.company_id = c AND x.id = p_proposal AND x.task = 'tender_read' FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p.status <> 'propose' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    t := app._tender_locked(p.tender_id);
    PERFORM app._tender_require_open(t.stage);

    -- Header: one tender_update with the fields the person kept.
    IF v_header <> '{}'::jsonb THEN
      PERFORM app.tender_update(t.id, v_header);
      SELECT count(*)::int INTO n_header FROM jsonb_object_keys(v_header);
      -- What the person changed from the reading = a correction for the next readings of this company.
      FOR v_key IN SELECT k FROM jsonb_object_keys(v_header) k LOOP
        v_read := p.payload -> 'header' ->> v_key;
        v_fixed := v_header ->> v_key;
        IF v_read IS DISTINCT FROM v_fixed THEN
          INSERT INTO public.ai_corrections (company_id, sector, doc_type, source_ref, field_key, read_value, fixed_value, pack_version, fixed_by)
          VALUES (c, 'btp', 'marches_lecture', 'ai_proposal:' || p.id::text, v_key, left(v_read, 2000), left(v_fixed, 2000),
                  coalesce(p.pack_version, 'inconnu'), app.current_user_id());
          n_fixed := n_fixed + 1;
        END IF;
      END LOOP;
    END IF;

    -- Lots: only numbers not on the tender yet (a lot typed by a person is never overwritten).
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_selection -> 'lots', '[]')) x LOOP
      IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      v_lot_no := app._j_int(e, 'lot_no');
      IF NOT EXISTS (SELECT 1 FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = t.id AND l.lot_no = v_lot_no) THEN
        PERFORM app.tender_lot_save(t.id, NULL, e);
        n_lots := n_lots + 1;
      END IF;
    END LOOP;

    -- Papers: only labels not on the tender yet (any case, spaces trimmed).
    FOR e IN SELECT x FROM jsonb_array_elements(coalesce(p_selection -> 'papers', '[]')) x LOOP
      IF jsonb_typeof(e) <> 'object' THEN RAISE EXCEPTION 'invalid_event'; END IF;
      PERFORM app._json_keys(e, ARRAY['envelope', 'label', 'asked_from']);
      IF NOT EXISTS (SELECT 1 FROM public.tender_requirements r
                      WHERE r.company_id = c AND r.tender_id = t.id AND lower(btrim(r.label)) = lower(btrim(e ->> 'label'))) THEN
        PERFORM app.tender_requirement_save(t.id, NULL, e);
        n_papers := n_papers + 1;
      END IF;
    END LOOP;

    -- Price lines, grouped by lot number (NULL = no lot); quantities only, never a price.
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_selection -> 'lines', '[]')) x
                WHERE jsonb_typeof(x) <> 'object' OR x ? 'unit_price_centimes' OR x ? 'estimated_cost_centimes' OR x ? 'item_id'
                   OR x ? 'product_id' OR x ? 'lot_id' OR x ? 'vat_rate_bp') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    -- A bordereau already on the tender is never doubled (QA fix): the person clears it first.
    IF jsonb_array_length(coalesce(p_selection -> 'lines', '[]')) > 0
       AND EXISTS (SELECT 1 FROM public.tender_price_lines l WHERE l.company_id = c AND l.tender_id = t.id) THEN
      RAISE EXCEPTION 'duplicate_document';
    END IF;
    FOR v_lot_no IN SELECT DISTINCT (x ->> 'lot_no')::integer FROM jsonb_array_elements(coalesce(p_selection -> 'lines', '[]')) x LOOP
      v_lot := NULL;
      IF v_lot_no IS NOT NULL THEN
        SELECT l.id INTO v_lot FROM public.tender_lots l WHERE l.company_id = c AND l.tender_id = t.id AND l.lot_no = v_lot_no;
        IF NOT FOUND THEN
          RAISE EXCEPTION 'not_found';
        END IF;
      END IF;
      n_lines := n_lines + app.tender_lines_import(t.id, v_lot, (
        SELECT jsonb_agg(x - 'lot_no' ORDER BY o)
          FROM jsonb_array_elements(p_selection -> 'lines') WITH ORDINALITY AS a(x, o)
         WHERE (x ->> 'lot_no')::integer IS NOT DISTINCT FROM v_lot_no));
    END LOOP;

    UPDATE public.tender_ai_proposals
       SET status = 'accepte', decided_by = app.current_user_id(), decided_at = now(),
           applied = jsonb_build_object('header', n_header, 'lots', n_lots, 'papers', n_papers, 'lines', n_lines, 'corrections', n_fixed)
     WHERE id = p.id;
    RETURN app._event_end(p_event, 'ai_tender_accept', h, p.id);
  END
  $$;
ALTER FUNCTION app.ai_tender_accept_once(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_tender_accept_once(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_tender_accept_once(uuid, uuid, jsonb) TO app_user;

CREATE FUNCTION app.ai_proposal_reject(p_id uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    c uuid;
    p public.tender_ai_proposals%ROWTYPE;
    v_reason text := nullif(btrim(p_reason), '');
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    c := app.current_company_id();
    IF length(v_reason) > 500 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO p FROM public.tender_ai_proposals x WHERE x.company_id = c AND x.id = p_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    IF p.status = 'rejete' THEN
      RETURN;
    END IF;
    IF p.status <> 'propose' THEN
      RAISE EXCEPTION 'already_decided';
    END IF;
    UPDATE public.tender_ai_proposals
       SET status = 'rejete', reject_reason = v_reason, decided_by = app.current_user_id(), decided_at = now()
     WHERE id = p.id;
  END
  $$;
ALTER FUNCTION app.ai_proposal_reject(uuid, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.ai_proposal_reject(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_proposal_reject(uuid, text) TO app_user;
