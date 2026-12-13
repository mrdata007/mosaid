-- Task records have a real table (0066) and use the project visibility check in
-- chatter_require (0405). Keep invalid_event for a wrong type/id pair as in 0455.
CREATE OR REPLACE FUNCTION app._drive_check_link(p_type app.chatter_record_type, p_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF (p_type IS NULL) <> (p_id IS NULL) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_type IS NULL THEN
      RETURN;
    END IF;
    IF p_type IN ('drive_document', 'opportunity', 'public_contract', 'decompte', 'inbox_item') THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    IF p_type = 'project_task' AND NOT EXISTS (
      SELECT 1 FROM public.project_tasks t WHERE t.company_id = app.current_company_id() AND t.id = p_id
    ) THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    PERFORM app.chatter_require(p_type, p_id, false);
    PERFORM app._require_plan_record_write(p_type);
  END
  $$;

ALTER FUNCTION app._drive_check_link(app.chatter_record_type, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app._drive_check_link(app.chatter_record_type, uuid) FROM PUBLIC;
