-- 1296: ownership changes only through the owner-transfer ops (PR #248 review S3-4).
-- 0013 left app_user with a direct column UPDATE (role_id, active) on public.memberships, limited by the
-- memberships_update policy to an owner's session. With it an owner session could swap the owner role in
-- one statement with no PIN and no consent from the new owner (the 1085 trigger accepts a one-statement
-- swap). No op uses this grant: every membership write goes through SECURITY DEFINER functions owned by
-- app_owner (create_member, create_shop_account, set_member_role, set_member_active,
-- set_my_voice_language, confirm_owner_transfer, ...), which keep working. The policy stays; it is inert.
REVOKE UPDATE (role_id, active) ON public.memberships FROM app_user;
