-- 1572 Lifecycle e-mails straight to Brevo: the 3-day wait of 'trial_started' moves from n8n into the app.
--
-- Why a migration: since 2026-12-16 the lifecycle e-mails can go from the sender (api/src/mail/lifecycle-send.ts) straight
-- to Brevo, without n8n. The n8n workflow used to wait 3 days before the trial-tips e-mail ('trial_started'). Without
-- n8n that wait must live in the outbox, and the sender role (app_mailer) can only reach the outbox through definer
-- functions. Two changes, nothing else:
--   1. app._lifecycle_claim_batch (1457's claim, renamed by 1524): a pending 'trial_started' row expires after 6 days
--      instead of 3 (3 days of wait + the usual 3 days to get it out). Every other event: unchanged (3 days; demo_lead
--      14 days). Restated from 1457_lifecycle_events.sql:644-676, the only change is marked "1572".
--   2. NEW app.lifecycle_claim_direct(limit, events): used by the sender ONLY when it sends straight to Brevo. It first
--      holds every never-tried pending 'trial_started' row until created_at + 3 days (next_attempt_at), then claims
--      exactly like app.lifecycle_claim (1524: weekly re-check, expiry, retries, SKIP LOCKED). The n8n path keeps
--      calling app.lifecycle_claim, so n8n still gets the row at once and does its own wait (no double wait).
-- Existing rows: a pending 'trial_started' row younger than 3 days is held until its 3rd day at the first direct run;
-- an older one (3 to 6 days) is due at once. Rows already 'expired' stay expired. No row is deleted or rewritten
-- outside these rules. Not pinned by api/test/ai-ledger-payroll-scan.test.ts.

CREATE OR REPLACE FUNCTION app._lifecycle_claim_batch(p_limit integer DEFAULT 20, p_events text[] DEFAULT NULL) RETURNS TABLE (
    id uuid, event text, recipient text, recipient_name text, lang text, params jsonb, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    DELETE FROM app.lifecycle_event_outbox o WHERE o.status IN ('done', 'failed', 'expired') AND o.updated_at < now() - interval '90 days';
    UPDATE app.lifecycle_event_outbox o
       SET status = CASE WHEN o.attempts >= 6 THEN 'failed' ELSE 'pending' END, last_error = 'sender_crashed', updated_at = clock_timestamp()
     WHERE o.status = 'sending' AND o.updated_at < now() - interval '15 minutes';
    UPDATE app.lifecycle_event_outbox o
       SET status = 'expired', updated_at = clock_timestamp()
     WHERE o.status = 'pending'
       -- 1572: 'trial_started' waits 3 days before it is due (direct path), so it gets 6 days in all
       AND (o.created_at < now() - CASE WHEN o.event = 'demo_lead' THEN interval '14 days'
                                        WHEN o.event = 'trial_started' THEN interval '6 days'
                                        ELSE interval '3 days' END
            OR EXISTS (SELECT 1 FROM app.test_companies tc WHERE tc.company_id = o.company_id));
    RETURN QUERY
      WITH due AS (
        SELECT x.id FROM app.lifecycle_event_outbox x
         WHERE x.status = 'pending' AND x.next_attempt_at <= clock_timestamp() AND x.attempts < 6
           AND (p_events IS NULL OR x.event = ANY (p_events))
         ORDER BY x.created_at, x.id
         LIMIT p_limit
         FOR UPDATE SKIP LOCKED)
      UPDATE app.lifecycle_event_outbox o
         SET status = 'sending', attempts = o.attempts + 1, updated_at = clock_timestamp()
        FROM due
       WHERE o.id = due.id
      RETURNING o.id, o.event, o.recipient, o.recipient_name, o.lang, o.params, o.attempts;
  END
  $$;
ALTER FUNCTION app._lifecycle_claim_batch(integer, text[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app._lifecycle_claim_batch(integer, text[]) FROM PUBLIC, app_mailer;

-- The direct (Brevo) sender's claim: hold the trial tips 3 days, then the usual claim.
CREATE FUNCTION app.lifecycle_claim_direct(p_limit integer DEFAULT 20, p_events text[] DEFAULT NULL) RETURNS TABLE (
    id uuid, event text, recipient text, recipient_name text, lang text, params jsonb, attempts integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, public, pg_temp
  AS $$
  BEGIN
    -- attempts = 0: never tried. A retried row (attempts >= 1) keeps its own backoff.
    UPDATE app.lifecycle_event_outbox o
       SET next_attempt_at = o.created_at + interval '3 days'
     WHERE o.status = 'pending' AND o.event = 'trial_started' AND o.attempts = 0
       AND o.next_attempt_at < o.created_at + interval '3 days';
    RETURN QUERY SELECT * FROM app.lifecycle_claim(p_limit, p_events);
  END
  $$;
ALTER FUNCTION app.lifecycle_claim_direct(integer, text[]) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.lifecycle_claim_direct(integer, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lifecycle_claim_direct(integer, text[]) TO app_mailer;
