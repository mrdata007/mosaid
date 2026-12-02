-- 1159 (Issue #109 [S3]): Compute live present, halfDay, and headCount in app.attendance_sheets_list
-- across roll_call, reversal (-1), and correction (+1) entries so attendance.list stays accurate
-- after attendance.day_correct (matching app._attendance_counted / app.attendance_month).
-- Unsigned sheets (s.head_count IS NULL) keep headCount NULL while signed/validated sheets return
-- present + halfDay.
--
-- Source: verbatim from db/migrations/0105_pointage_ops.sql:326-359
-- (last-applied definition of app.attendance_sheets_list(uuid,text[],date,date,integer) on origin/main).
-- Owner and grants restated from 0080.

CREATE OR REPLACE FUNCTION app.attendance_sheets_list(p_project uuid, p_statuses text[], p_from date, p_to date, p_limit integer) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    PERFORM app._require_attendance_read();
    IF p_limit IS NULL OR p_limit < 1 OR p_limit > 200 THEN
      RAISE EXCEPTION 'invalid_event';
    END IF;
    RETURN coalesce((
      SELECT jsonb_agg(r.j ORDER BY r.work_date DESC, r.name, r.id)
        FROM (SELECT s.id, s.work_date, p.name,
                     jsonb_build_object(
                       'id', s.id, 'projectId', s.project_id, 'projectName', p.name, 'workDate', s.work_date, 'status', s.status,
                       'headCount', CASE WHEN s.head_count IS NULL THEN NULL ELSE cnt.present_cnt + cnt.half_cnt END,
                       'present', cnt.present_cnt,
                       'halfDay', cnt.half_cnt,
                       'pendingProposals', (SELECT count(*)::int FROM public.attendance_days d
                                              JOIN public.worker_proposals w ON w.company_id = d.company_id AND w.id = d.proposal_id
                                             WHERE d.company_id = s.company_id AND d.sheet_id = s.id AND w.status = 'propose'),
                       'signedByName', (SELECT u.display_name FROM public.users u WHERE u.id = s.signed_by),
                       'signedAt', s.signed_at, 'signedAtLocal', app.casablanca_local(s.signed_at), 'validatedAt', s.validated_at, 'rejectNote', s.reject_note, 'updatedAt', s.updated_at) AS j
                FROM public.attendance_sheets s
                JOIN public.projects p ON p.company_id = s.company_id AND p.id = s.project_id
                CROSS JOIN LATERAL (
                  SELECT coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END) FILTER (WHERE d.state = 'present'), 0)::int AS present_cnt,
                         coalesce(sum(CASE WHEN d.entry = 'reversal' THEN -1 ELSE 1 END) FILTER (WHERE d.state = 'demi'), 0)::int AS half_cnt
                    FROM public.attendance_days d
                   WHERE d.company_id = s.company_id AND d.sheet_id = s.id
                ) cnt
               WHERE s.company_id = app.current_company_id() AND app.can_see_site(s.project_id)
                 AND (p_project IS NULL OR s.project_id = p_project)
                 AND (p_statuses IS NULL OR cardinality(p_statuses) = 0 OR s.status = ANY (p_statuses))
                 AND (p_from IS NULL OR s.work_date >= p_from) AND (p_to IS NULL OR s.work_date <= p_to)
               ORDER BY s.work_date DESC, p.name, s.id
               LIMIT p_limit) r), '[]'::jsonb);
  END
  $$;

ALTER FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.attendance_sheets_list(uuid, text[], date, date, integer) TO app_user;
