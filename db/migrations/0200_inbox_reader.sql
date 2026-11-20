-- 0200: the real inbox reader (Claude Opus, plan 2026-11-18-whatsapp-inbox.md D4 + S0: Opus alone)
-- counted against the company's monthly AI budget (0140).
-- REVIEW STOP: AI path (paid calls), company data, budget.
--
-- 1. ai_usage.task + 'inbox_read' (one row per reading call, also a failed-but-billed one; no
--    proposal_id: the item is not a tender proposal). user_id = the item's sender (the worker reads
--    in his name). Same cost rule as 0140: computed HERE from the tokens (app._ai_cost_micro).
--    ai_usage.inbox_reserve_id = the reservation the call ran under: at most ONE row per reservation
--    (unique), so a worst-case estimate and the real tokens are never both counted.
-- 2. app._ai_worst_case('inbox_read', model): 120 000 input + 4 000 output tokens (20 pages at most a
--    call, about 3 000 tokens a PDF page, 1 600 an image, + margin; output capped at 4 000 by the API).
--    Restated from 0140 + that one branch.
-- 3. inbox_items.ai_reserve_id / ai_reserved_at / ai_reserved_model: a call in flight. app._ai_committed
--    (restated from 0140 + one term) counts the worst case of every reservation younger than 15
--    minutes, so tender runs and inbox readings share the same last dollar.
-- 4. intake.read_reserve(item, model, attempt) (app_auth) -> (outcome, reserve_id): only for the claim
--    the caller holds (same attempt number as intake.next_jobs gave it, lease not over: a worker whose
--    lease ran out and was re-claimed by another instance gets 'stale' and makes no call), and while
--    the sender may still send. Reserves the worst case through app._ai_budget_reserve (same advisory
--    lock as the tender begin functions) and renews the lease (10 minutes from now: the call is bounded
--    at 180 s). Over budget -> the item is NOT read: status not_read, check_reason 'ai_budget', no call
--    (plan D4: "marked not read, the owner sees why"; not_read is 0115's "no reading, no cost" state
--    and app.inbox_retry reopens it). outcome = ok | ai_budget | not_read | stale.
-- 5. intake.read_usage(item, reserve_id, model, in, out, cw, cr, ok) (app_auth): after the call, ALWAYS
--    the real tokens (none when nothing was billed), even when the reservation is gone: a worst case
--    already booked for that reservation (6) is REPLACED by the real tokens (the 0141 late-finish
--    rule), never added to. The item's reservation is cleared only if it is still that one. Returns
--    the cost in micro-USD (the API passes it on to apply_reading's ai_proposals row).
-- 6. intake.next_jobs restated from 0116 + one step: a reservation whose call is no longer running
--    (lease over, or the item left 'reading': worker gone, error with no tokens known, usage not
--    written) gets its WORST CASE booked as a failed call under its reserve_id (intake._read_dead),
--    then is cleared (the 0141 rule for dead tender runs).
-- 7. intake.job_not_read(item, reason) (app_auth): a reading that will not be (re)tried by itself:
--    too_many_pages (> 20 pages, PDF pages counted), too_large (> 20 MB), pdf_unreadable (pages cannot
--    be counted), model_refused, bad_answer, apply_failed (a billed reading the database could not
--    apply: never read again by itself). status not_read, no automatic retry (each try costs
--    money); a person can press "Relancer" (app.inbox_retry). Provider errors / timeouts keep
--    intake.job_failed (back-off, 5 attempts).
-- Nothing from a page or an answer is stored here: tokens, model, cost, codes only.
--
-- Error codes: invalid_input, not_found.

ALTER TABLE public.ai_usage DROP CONSTRAINT ai_usage_task_check;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_task_check CHECK (task IN ('tender_read', 'tender_go', 'inbox_read'));
ALTER TABLE public.ai_usage ADD COLUMN inbox_reserve_id uuid;
ALTER TABLE public.ai_usage ADD CONSTRAINT ai_usage_inbox_reserve CHECK (inbox_reserve_id IS NULL OR task = 'inbox_read');
CREATE UNIQUE INDEX ai_usage_inbox_reserve_idx ON public.ai_usage (inbox_reserve_id) WHERE inbox_reserve_id IS NOT NULL;

ALTER TABLE public.inbox_items ADD COLUMN ai_reserve_id uuid;
ALTER TABLE public.inbox_items ADD COLUMN ai_reserved_at timestamptz;
ALTER TABLE public.inbox_items ADD COLUMN ai_reserved_model text;
ALTER TABLE public.inbox_items ADD CONSTRAINT inbox_items_ai_reserved
  CHECK ((ai_reserve_id IS NULL) = (ai_reserved_at IS NULL) AND (ai_reserved_at IS NULL) = (ai_reserved_model IS NULL)
         AND (ai_reserved_model IS NULL OR length(ai_reserved_model) BETWEEN 1 AND 100));

-- ---------------------------------------------------------------------------------------------
-- Budget (0140 restated)
-- ---------------------------------------------------------------------------------------------

-- 0140 + inbox_read.
CREATE OR REPLACE FUNCTION app._ai_worst_case(p_task text, p_model text) RETURNS bigint
  LANGUAGE sql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE p_task WHEN 'tender_read' THEN app._ai_cost_micro(p_model, 400000, 16000, 0, 0)
                       WHEN 'inbox_read' THEN app._ai_cost_micro(p_model, 120000, 4000, 0, 0)
                       ELSE app._ai_cost_micro(p_model, 20000, 4000, 0, 0) END
  $$;
ALTER FUNCTION app._ai_worst_case(text, text) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_worst_case(text, text) FROM PUBLIC;

-- 0140 + the inbox readings in flight (reserved less than 15 minutes ago).
CREATE OR REPLACE FUNCTION app._ai_committed(p_company uuid) RETURNS bigint
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    RETURN app._ai_spent(p_company)
           + coalesce((SELECT sum(app._ai_worst_case(p.task, p.model)) FROM public.tender_ai_proposals p
                        WHERE p.company_id = p_company AND p.status = 'en_cours' AND p.created_at >= now() - interval '15 minutes'), 0)::bigint
           + coalesce((SELECT sum(app._ai_worst_case('inbox_read', i.ai_reserved_model)) FROM public.inbox_items i
                        WHERE i.company_id = p_company AND i.ai_reserved_at >= now() - interval '15 minutes'), 0)::bigint;
  END
  $$;
ALTER FUNCTION app._ai_committed(uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._ai_committed(uuid) FROM PUBLIC;

-- ---------------------------------------------------------------------------------------------
-- The reading worker (schema intake: app_auth only)
-- ---------------------------------------------------------------------------------------------

-- Worst case of a dead reservation, as a failed call of the sender, under its reserve_id (a late
-- read_usage replaces it). Clears the reservation.
CREATE FUNCTION intake._read_dead(p_item uuid) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
  BEGIN
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.ai_reserve_id IS NOT NULL FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id, inbox_reserve_id)
    VALUES (r.company_id, 'inbox_read', r.ai_reserved_model, 120000, 4000, app._ai_worst_case('inbox_read', r.ai_reserved_model),
            'echec', r.sender_user_id, r.ai_reserve_id)
    ON CONFLICT (inbox_reserve_id) WHERE inbox_reserve_id IS NOT NULL DO NOTHING; -- the real tokens are already there
    UPDATE public.inbox_items SET ai_reserve_id = NULL, ai_reserved_at = NULL, ai_reserved_model = NULL WHERE id = r.id;
  END
  $$;

-- 0116's text + the dead reservations step.
CREATE OR REPLACE FUNCTION intake.next_jobs(p_limit integer) RETURNS TABLE (item_id uuid, company_id uuid, sender_user_id uuid, attempt integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v uuid;
  BEGIN
    -- A reservation whose call is no longer running (lease over, or the item left 'reading'): billed
    -- maybe, tokens never came back -> worst case recorded.
    FOR v IN SELECT i.id FROM public.inbox_items i
              WHERE i.ai_reserve_id IS NOT NULL AND (i.status <> 'reading' OR i.next_attempt_at <= now())
              FOR UPDATE SKIP LOCKED LOOP
      PERFORM intake._read_dead(v);
    END LOOP;
    UPDATE public.inbox_items i SET status = 'failed', check_reason = 'too_many_attempts', next_attempt_at = NULL
     WHERE i.status = 'reading' AND i.next_attempt_at <= now() AND i.attempts >= 5;
    RETURN QUERY
      WITH due AS (
        SELECT i.id FROM public.inbox_items i
         WHERE i.status IN ('received', 'reading') AND i.next_attempt_at <= now() AND i.attempts < 5 AND i.binned_at IS NULL
         ORDER BY i.next_attempt_at
         LIMIT greatest(1, least(coalesce(p_limit, 5), 50))
         FOR UPDATE SKIP LOCKED)
      UPDATE public.inbox_items i
         SET status = 'reading', attempts = i.attempts + 1, next_attempt_at = now() + interval '10 minutes'
        FROM due WHERE i.id = due.id
      RETURNING i.id, i.company_id, i.sender_user_id, i.attempts;
  END
  $$;

-- Before a paid call, by the holder of the claim. The budget of the item's company, in the sender's
-- name (context from the row).
CREATE FUNCTION intake.read_reserve(p_item uuid, p_model text, p_attempt integer) RETURNS TABLE (outcome text, reserve_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    r public.inbox_items%ROWTYPE;
    v uuid;
  BEGIN
    IF p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 OR p_attempt IS NULL THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    PERFORM app._ai_price(p_model, 0); -- an unpriced model -> invalid_input: no call can be counted, so none is made
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item AND i.status = 'reading' FOR UPDATE;
    -- Not reading any more, claimed again by another worker (another attempt), or our lease is over
    -- (another worker may claim it at any moment): no call.
    IF NOT FOUND OR r.attempts <> p_attempt OR r.next_attempt_at <= now() THEN
      RETURN QUERY SELECT 'stale'::text, NULL::uuid;
      RETURN;
    END IF;
    IF NOT intake._as_sender(r) THEN
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'sender_no_right', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'not_read'::text, NULL::uuid;
      RETURN;
    END IF;
    PERFORM intake._read_dead(r.id);
    BEGIN
      PERFORM app._ai_budget_reserve('inbox_read', p_model);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM <> 'ai_budget_exceeded' THEN
        RAISE;
      END IF;
      UPDATE public.inbox_items SET status = 'not_read', check_reason = 'ai_budget', next_attempt_at = NULL WHERE id = r.id;
      RETURN QUERY SELECT 'ai_budget'::text, NULL::uuid;
      RETURN;
    END;
    v := gen_random_uuid();
    UPDATE public.inbox_items
       SET ai_reserve_id = v, ai_reserved_at = now(), ai_reserved_model = p_model, next_attempt_at = now() + interval '10 minutes'
     WHERE id = r.id;
    RETURN QUERY SELECT 'ok'::text, v;
  END
  $$;

-- After a paid call (answer or failure), under the reservation it ran with. Returns the cost in micro-USD.
CREATE FUNCTION intake.read_usage(p_item uuid, p_reserve uuid, p_model text, p_in integer, p_out integer, p_cw integer, p_cr integer,
                                  p_ok boolean) RETURNS bigint
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  DECLARE
    r public.inbox_items%ROWTYPE;
    v_cost bigint;
  BEGIN
    IF p_reserve IS NULL OR p_model IS NULL OR length(p_model) NOT BETWEEN 1 AND 100 OR p_ok IS NULL
       OR p_in IS NULL OR p_out IS NULL OR p_cw IS NULL OR p_cr IS NULL OR least(p_in, p_out, p_cw, p_cr) < 0 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    SELECT * INTO r FROM public.inbox_items i WHERE i.id = p_item FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found';
    END IF;
    v_cost := app._ai_cost_micro(p_model, p_in, p_out, p_cw, p_cr);
    -- One row per reservation: a worst case booked for it (_read_dead) is replaced by the real tokens.
    DELETE FROM public.ai_usage u WHERE u.company_id = r.company_id AND u.inbox_reserve_id = p_reserve;
    IF p_in + p_out + p_cw + p_cr > 0 THEN
      INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cache_write_tokens, cache_read_tokens,
                                   cost_micro_usd, outcome, user_id, inbox_reserve_id)
      VALUES (r.company_id, 'inbox_read', p_model, p_in, p_out, p_cw, p_cr, v_cost, CASE WHEN p_ok THEN 'ok' ELSE 'echec' END,
              r.sender_user_id, p_reserve);
    END IF;
    IF r.ai_reserve_id = p_reserve THEN
      UPDATE public.inbox_items SET ai_reserve_id = NULL, ai_reserved_at = NULL, ai_reserved_model = NULL WHERE id = r.id;
    END IF;
    RETURN v_cost;
  END
  $$;

-- A reading that is not tried again by itself (see header 7).
CREATE FUNCTION intake.job_not_read(p_item uuid, p_reason text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = intake, app, public, pg_temp
  AS $$
  BEGIN
    IF p_reason IS NULL OR p_reason NOT IN ('too_many_pages', 'too_large', 'pdf_unreadable', 'model_refused', 'bad_answer', 'apply_failed') THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.inbox_items i SET status = 'not_read', check_reason = p_reason, next_attempt_at = NULL
     WHERE i.id = p_item AND i.status = 'reading';
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'intake._read_dead(uuid)',
    'intake.next_jobs(integer)',
    'intake.read_reserve(uuid,text,integer)',
    'intake.read_usage(uuid,uuid,text,integer,integer,integer,integer,boolean)',
    'intake.job_not_read(uuid,text)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'intake.next_jobs(integer)',
    'intake.read_reserve(uuid,text,integer)',
    'intake.read_usage(uuid,uuid,text,integer,integer,integer,integer,boolean)',
    'intake.job_not_read(uuid,text)'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
