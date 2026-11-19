-- 0114: replay-safe "Marquer déposé" and caution save (follow-up of MP1b; pattern of 0047 / 0068
-- tender_create_once). No rule of an existing function changed; no table changed.
--
-- 1. app.tender_mark_submitted_once(event, tender, submitted_at_local, note, receipt)   tenders.submit
--    client_events kind 'tender_submit'. Same event + same content -> the tender id again, nothing
--    re-run (a filing whose answer was lost on the network is not refused as already_decided on the
--    retry); other content -> invalid_event. Every check is app.tender_mark_submitted (0068),
--    unchanged; it raises before any write, so a refusal records no event.
-- 2. app.guarantee_save_once(event, guarantee, fields)                                  tenders.manage
--    client_events kind 'guarantee_save'. Same event + same content -> the first guarantee id (a new
--    provisoire is not refused as duplicate_document on the retry, a change is not applied twice);
--    other content -> invalid_event. Every check is app.guarantee_save (0068), unchanged.
--
-- New client_events kinds (db/README.md): tender_submit, guarantee_save.

CREATE FUNCTION app.tender_mark_submitted_once(p_event uuid, p_tender uuid, p_submitted_at_local text, p_note text, p_receipt uuid) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('tenders.submit');
    h := md5(jsonb_build_array(p_tender, p_submitted_at_local, p_note, p_receipt)::text);
    v := app._event_begin(p_event, 'tender_submit', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    PERFORM app.tender_mark_submitted(p_tender, p_submitted_at_local, p_note, p_receipt);
    RETURN app._event_end(p_event, 'tender_submit', h, p_tender);
  END
  $$;
ALTER FUNCTION app.tender_mark_submitted_once(uuid, uuid, text, text, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.tender_mark_submitted_once(uuid, uuid, text, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.tender_mark_submitted_once(uuid, uuid, text, text, uuid) TO app_user;

CREATE FUNCTION app.guarantee_save_once(p_event uuid, p_id uuid, p_fields jsonb) RETURNS uuid
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v uuid;
    h text;
  BEGIN
    PERFORM app.require_permission('tenders.manage');
    h := md5(jsonb_build_array(p_id, p_fields)::text);
    v := app._event_begin(p_event, 'guarantee_save', h);
    IF v IS NOT NULL THEN
      RETURN v;
    END IF;
    v := app.guarantee_save(p_id, p_fields);
    RETURN app._event_end(p_event, 'guarantee_save', h, v);
  END
  $$;
ALTER FUNCTION app.guarantee_save_once(uuid, uuid, jsonb) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.guarantee_save_once(uuid, uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.guarantee_save_once(uuid, uuid, jsonb) TO app_user;
