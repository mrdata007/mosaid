-- A personal reminder is an activity on an open CRM card. No assignee,
-- summary, note or customer communication is accepted from the caller.
CREATE OR REPLACE FUNCTION app.crm_reminder_once(
  p_event uuid, p_opportunity uuid, p_activity_type uuid, p_due_date date
) RETURNS uuid LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = app, public, pg_temp
AS $$
DECLARE
  c uuid := app.current_company_id();
  actor uuid := app.current_user_id();
  h text;
  v uuid;
BEGIN
  PERFORM app.chatter_require('opportunity', p_opportunity, true);
  h := md5(jsonb_build_array(actor, p_opportunity, p_activity_type, p_due_date)::text);
  v := app._event_begin(p_event, 'crm_reminder', h);
  IF v IS NOT NULL THEN RETURN v; END IF;

  IF p_due_date IS NULL OR p_due_date < app.today() OR p_due_date > app.today() + interval '5 years' THEN
    RAISE EXCEPTION 'invalid_date';
  END IF;
  PERFORM 1 FROM public.opportunities o
    WHERE o.company_id = c AND o.id = p_opportunity AND o.state = 'open' AND NOT o.archived
      AND app.crm_visible(o.salesperson_user_id, o.created_by) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_transition'; END IF;
  PERFORM 1 FROM public.activity_types t
    WHERE t.company_id = c AND t.id = p_activity_type AND t.active AND t.key = 'reminder' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;

  -- plan_activity has its own event namespace and returns an earlier row
  -- without comparing arguments. Never adopt another activity on collision.
  IF EXISTS (SELECT 1 FROM public.record_activities a WHERE a.company_id = c AND a.client_event_id = p_event) THEN
    RAISE EXCEPTION 'invalid_event';
  END IF;
  v := app.plan_activity('opportunity', p_opportunity, p_activity_type, '', '', p_due_date, actor, p_event);
  PERFORM 1 FROM public.record_activities a
    WHERE a.company_id = c AND a.id = v AND a.client_event_id = p_event
      AND a.record_type = 'opportunity' AND a.record_id = p_opportunity
      AND a.assigned_user_id = actor AND a.created_by = actor AND a.activity_type_id = p_activity_type
      AND a.state = 'planned' AND a.due_date = p_due_date AND a.summary = '' AND a.note = '' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invalid_event'; END IF;
  RETURN app._event_end(p_event, 'crm_reminder', h, v);
END
$$;
ALTER FUNCTION app.crm_reminder_once(uuid,uuid,uuid,date) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.crm_reminder_once(uuid,uuid,uuid,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.crm_reminder_once(uuid,uuid,uuid,date) TO app_user;
