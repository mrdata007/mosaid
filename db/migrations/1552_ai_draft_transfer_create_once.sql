-- Preserve 1310's permissions, validation and event replay. Only the draft
-- creator is exposed through this alias. Acceptance stays in the PIN flow.
CREATE OR REPLACE FUNCTION app.ai_draft_transfer_create_once(
  p_event uuid, p_from uuid, p_to uuid, p_lines jsonb, p_note text
) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY INVOKER
SET search_path = app, public, pg_temp
AS $$
  SELECT app.ai_draft_transfer_create(p_event, p_from, p_to, p_lines, p_note)
$$;
ALTER FUNCTION app.ai_draft_transfer_create_once(uuid,uuid,uuid,jsonb,text) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.ai_draft_transfer_create_once(uuid,uuid,uuid,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.ai_draft_transfer_create_once(uuid,uuid,uuid,jsonb,text) TO app_user;
