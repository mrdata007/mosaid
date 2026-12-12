-- Offline drafts without a revision must keep the original six-argument replay hash.
-- Zero is an explicit create and must pass through the revision check.
CREATE FUNCTION app.attendance_sheet_save_compat(
  p_event uuid, p_project uuid, p_work_date date, p_device_at timestamptz,
  p_proof_photo text, p_days jsonb, p_expected_revision integer
) RETURNS uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
    SELECT CASE WHEN p_expected_revision IS NULL
      THEN app.attendance_sheet_save_once(p_event, p_project, p_work_date, p_device_at, p_proof_photo, p_days)
      ELSE app.attendance_sheet_save_once(p_event, p_project, p_work_date, p_device_at, p_proof_photo, p_days, p_expected_revision)
    END;
  $$;

ALTER FUNCTION app.attendance_sheet_save_compat(uuid,uuid,date,timestamptz,text,jsonb,integer) OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.attendance_sheet_save_compat(uuid,uuid,date,timestamptz,text,jsonb,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_sheet_save_compat(uuid,uuid,date,timestamptz,text,jsonb,integer) TO app_user;
