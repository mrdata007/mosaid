-- Standalone receipts stay drafts until priced. Select one active, named member
-- for the whole company's queue. A change of rights reroutes outstanding work.
CREATE FUNCTION app.receipt_valuator() RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    candidate record;
  BEGIN
    PERFORM app.require_permission('purchases.view');
    SELECT m.user_id, u.display_name INTO candidate
      FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
     WHERE m.company_id = app.current_company_id()
       AND m.active AND r.active AND u.active AND NOT u.is_shop_account
       AND nullif(btrim(u.display_name), '') IS NOT NULL
       AND (r.is_owner OR NOT EXISTS (
         SELECT 1 FROM unnest(ARRAY['purchases.view','purchases.manage','purchases.post','costs.view']) AS needed(code)
          WHERE NOT EXISTS (
            SELECT 1 FROM public.role_permissions rp
             WHERE rp.company_id = m.company_id AND rp.role_id = r.id AND rp.permission_code = needed.code
          )
       ))
     ORDER BY r.is_owner DESC, m.user_id
     LIMIT 1;
    RETURN jsonb_build_object('assigneeName', candidate.display_name,
                              'mine', coalesce(candidate.user_id = app.current_user_id(), false));
  END
  $$;

ALTER FUNCTION app.receipt_valuator() OWNER TO app_owner;
REVOKE ALL ON FUNCTION app.receipt_valuator() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.receipt_valuator() TO app_user;
