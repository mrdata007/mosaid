-- 1585: WhatsApp pending media retry window (>16h), failure alerting/notification,
--       requeue, caption scrubbing, and 30-day retention purge for failed rows.
-- Builds on 1584_whatsapp_self_revoke.sql (keeps exact signatures of claim & fail helpers).
--
-- Changes:
--   1. Add failed_at and sender_notified_at to public.whatsapp_pending_media, plus partial index
--      on (failed_at) WHERE status = 'failed' for fast 30-day retention purges.
--   2. Backfill failed_at and clear caption on any pre-existing failed rows (replay-safe).
--   3. Raise max attempts from 8 -> 10 with backoff 2m, 5m, 15m, 30m, 1h, 2h, 4h, 4h, 6h
--      (sum of 9 waits before attempt 10 = 17h 52m > 16h; 6h after attempt 10).
--   4. Scrub caption = NULL and record failed_at whenever a row enters status = 'failed'.
--      NEVER delete failed rows in fail/claim (preserve for alert, requeue, and 30-day audit).
--   5. Add SECURITY DEFINER auth.* helpers:
--        - auth.whatsapp_expire_stuck_media()
--        - auth.whatsapp_failed_notification_target(p_provider_message_id)
--        - auth.whatsapp_mark_sender_notified(p_provider_message_id)
--        - auth.whatsapp_requeue_failed_media(p_provider_message_id)
--        - auth.whatsapp_purge_failed_media(p_days, p_dry_run)

ALTER TABLE public.whatsapp_pending_media
  ADD COLUMN IF NOT EXISTS failed_at timestamptz,
  ADD COLUMN IF NOT EXISTS sender_notified_at timestamptz;

CREATE INDEX IF NOT EXISTS whatsapp_pending_media_failed_idx
  ON public.whatsapp_pending_media (failed_at)
  WHERE status = 'failed';

-- Replay-safe hygiene for any rows that already entered status = 'failed' under 1584.
UPDATE public.whatsapp_pending_media
   SET caption = NULL,
       failed_at = coalesce(failed_at, created_at)
 WHERE status = 'failed'
   AND (caption IS NOT NULL OR failed_at IS NULL);

CREATE OR REPLACE FUNCTION auth.whatsapp_claim_pending_media(p_limit integer DEFAULT 10)
  RETURNS TABLE (
    provider_message_id text,
    company_id          uuid,
    user_id             uuid,
    media_id            text,
    caption             text,
    mode                text,
    attempts            integer
  )
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  #variable_conflict use_column
  DECLARE
    v_lim integer := greatest(1, least(coalesce(p_limit, 10), 50));
  BEGIN
    RETURN QUERY
      WITH picked AS (
        SELECT m.provider_message_id
          FROM public.whatsapp_pending_media m
         WHERE m.status = 'pending'
           AND m.next_retry_at <= now()
           AND m.attempts < 10
         ORDER BY m.next_retry_at, m.created_at
         LIMIT v_lim
           FOR UPDATE SKIP LOCKED
      )
      UPDATE public.whatsapp_pending_media m
         SET attempts = m.attempts + 1,
             next_retry_at = now() + CASE m.attempts
               WHEN 0 THEN interval '2 minutes'
               WHEN 1 THEN interval '5 minutes'
               WHEN 2 THEN interval '15 minutes'
               WHEN 3 THEN interval '30 minutes'
               WHEN 4 THEN interval '1 hour'
               WHEN 5 THEN interval '2 hours'
               WHEN 6 THEN interval '4 hours'
               WHEN 7 THEN interval '4 hours'
               WHEN 8 THEN interval '6 hours'
               ELSE interval '6 hours'
             END
        FROM picked p
       WHERE m.provider_message_id = p.provider_message_id
       RETURNING m.provider_message_id,
                 m.company_id,
                 m.user_id,
                 m.media_id,
                 m.caption,
                 m.mode,
                 m.attempts;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_fail_pending_media(
  p_provider_message_id text,
  p_error               text,
  p_permanent           boolean DEFAULT false
) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text := btrim(p_provider_message_id);
  BEGIN
    IF v_msg_id IS NULL OR length(v_msg_id) = 0 THEN
      RETURN;
    END IF;
    -- NEVER delete failed rows: preserve them with status = 'failed' (caption scrubbed)
    -- for alerting, requeue, and 30-day audit before retention purge.
    UPDATE public.whatsapp_pending_media
       SET status = CASE
             WHEN status = 'failed' OR coalesce(p_permanent, false) OR attempts >= 10 THEN 'failed'
             ELSE 'pending'
           END,
           caption = CASE
             WHEN status = 'failed' OR coalesce(p_permanent, false) OR attempts >= 10 THEN NULL
             ELSE caption
           END,
           failed_at = CASE
             WHEN status = 'failed' OR coalesce(p_permanent, false) OR attempts >= 10 THEN coalesce(failed_at, now())
             ELSE failed_at
           END,
           last_error = CASE
             WHEN status = 'failed' AND last_error IS NOT NULL THEN last_error
             ELSE left(coalesce(nullif(btrim(p_error), ''), 'error'), 120)
           END
     WHERE provider_message_id = v_msg_id;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_expire_stuck_media()
  RETURNS TABLE (
    provider_message_id text,
    last_error          text,
    sender_phone_e164   text,
    within_24h          boolean
  )
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    WITH expired AS (
      UPDATE public.whatsapp_pending_media m
         SET status = 'failed',
             caption = NULL,
             failed_at = coalesce(m.failed_at, now()),
             last_error = coalesce(m.last_error, 'max_attempts_exceeded')
       WHERE m.status = 'pending'
         AND m.attempts >= 10
         AND m.next_retry_at <= now()
       RETURNING m.provider_message_id, m.company_id, m.user_id, m.last_error, m.created_at
    )
    SELECT e.provider_message_id,
           e.last_error,
           lk.phone_e164 AS sender_phone_e164,
           (e.created_at >= now() - interval '24 hours') AS within_24h
      FROM expired e
      LEFT JOIN LATERAL (
        SELECT CASE WHEN count(*) = 1 THEN min(l.phone_e164) ELSE NULL END AS phone_e164
          FROM public.whatsapp_sender_links l
         WHERE l.company_id = e.company_id
           AND l.user_id = e.user_id
           AND l.status = 'verified'
           AND l.active = true
      ) lk ON true;
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_failed_notification_target(p_provider_message_id text)
  RETURNS TABLE (
    status            text,
    last_error        text,
    sender_phone_e164 text,
    within_24h        boolean,
    already_notified  boolean
  )
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT m.status,
           m.last_error,
           lk.phone_e164 AS sender_phone_e164,
           (m.created_at >= now() - interval '24 hours') AS within_24h,
           (m.sender_notified_at IS NOT NULL) AS already_notified
      FROM public.whatsapp_pending_media m
      LEFT JOIN LATERAL (
        SELECT CASE WHEN count(*) = 1 THEN min(l.phone_e164) ELSE NULL END AS phone_e164
          FROM public.whatsapp_sender_links l
         WHERE l.company_id = m.company_id
           AND l.user_id = m.user_id
           AND l.status = 'verified'
           AND l.active = true
      ) lk ON true
     WHERE m.provider_message_id = btrim(p_provider_message_id);
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_mark_sender_notified(p_provider_message_id text) RETURNS void
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    UPDATE public.whatsapp_pending_media
       SET sender_notified_at = coalesce(sender_notified_at, now())
     WHERE provider_message_id = btrim(p_provider_message_id);
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_requeue_failed_media(
  p_provider_message_id text DEFAULT NULL
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_msg_id text;
    v_count integer;
  BEGIN
    IF p_provider_message_id IS NOT NULL THEN
      v_msg_id := btrim(p_provider_message_id);
      IF length(v_msg_id) = 0 THEN
        RETURN 0;
      END IF;
    END IF;

    -- Always exclude infected_file rows from requeue so malware can never be retried unscanned.
    -- Also remove drop rows (inbox_item_id IS NULL) in whatsapp_inbound_messages for the requeued
    -- messages so requeued quota_exceeded rows are re-downloaded instead of silently dropped.
    WITH requeued AS (
      UPDATE public.whatsapp_pending_media
         SET status = 'pending',
             attempts = 0,
             next_retry_at = now(),
             last_error = NULL,
             failed_at = NULL,
             sender_notified_at = NULL
       WHERE status = 'failed'
         AND (v_msg_id IS NULL OR provider_message_id = v_msg_id)
         AND coalesce(last_error, '') <> 'infected_file'
       RETURNING provider_message_id
    ),
    cleared_drops AS (
      DELETE FROM public.whatsapp_inbound_messages m
       USING requeued r
       WHERE m.provider_message_id = r.provider_message_id
         AND m.inbox_item_id IS NULL
    )
    SELECT count(*)::integer INTO v_count FROM requeued;

    RETURN v_count;
  END
  $$;

CREATE OR REPLACE FUNCTION auth.whatsapp_purge_failed_media(
  p_days    integer DEFAULT 30,
  p_dry_run boolean DEFAULT false
) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_days integer := greatest(1, coalesce(p_days, 30));
    v_cutoff timestamptz := now() - make_interval(days => v_days);
    v_count integer;
  BEGIN
    IF coalesce(p_dry_run, false) THEN
      SELECT count(*)::integer
        INTO v_count
        FROM public.whatsapp_pending_media
       WHERE status = 'failed'
         AND coalesce(failed_at, created_at) < v_cutoff;
      RETURN v_count;
    END IF;

    DELETE FROM public.whatsapp_pending_media
     WHERE status = 'failed'
       AND coalesce(failed_at, created_at) < v_cutoff;

    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
  END
  $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'auth.whatsapp_claim_pending_media(integer)',
    'auth.whatsapp_fail_pending_media(text,text,boolean)',
    'auth.whatsapp_expire_stuck_media()',
    'auth.whatsapp_failed_notification_target(text)',
    'auth.whatsapp_mark_sender_notified(text)',
    'auth.whatsapp_requeue_failed_media(text)',
    'auth.whatsapp_purge_failed_media(integer,boolean)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_owner', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, app_user', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_auth', f);
  END LOOP;
END
$$;
