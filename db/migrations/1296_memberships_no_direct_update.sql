-- 1296: memberships change only through the definer ops (PR #248 review S3-4, lead 2026-12-03).
-- 0013 left app_user with a direct column INSERT (company_id, user_id, role_id, active) and UPDATE
-- (role_id, active) on public.memberships, limited by the memberships_insert / memberships_update policies
-- to an owner's session. With them an owner session could swap the owner role in one statement with no
-- PIN and no consent from the new owner (the 1085 trigger accepts a one-statement swap), or add a member
-- past create_member's checks (plan seats, phone, face). No op uses these grants: every membership write
-- goes through SECURITY DEFINER functions owned by app_owner (create_member, create_shop_account,
-- set_member_role, set_member_active, set_my_voice_language, confirm_owner_transfer, ...), which keep working.
REVOKE INSERT (company_id, user_id, role_id, active), UPDATE (role_id, active) ON public.memberships FROM app_user;

-- The two policies stay (dropping them changes nothing for app_owner, which bypasses them as table owner);
-- they are inert while app_user holds no INSERT / UPDATE privilege on the table.
COMMENT ON POLICY memberships_insert ON public.memberships IS
  'Inert since 1296: app_user has no INSERT on memberships; members are added by app.create_member / app.create_shop_account.';
COMMENT ON POLICY memberships_update ON public.memberships IS
  'Inert since 1296: app_user has no UPDATE on memberships; roles and active flags change through the definer ops.';
