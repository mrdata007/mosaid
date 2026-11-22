-- Match the auth schema's default-deny RLS for private tables.
-- The app_owner functions in 0530 retain owner access. There is no direct app_user policy.
ALTER TABLE auth.welcome_reservations ENABLE ROW LEVEL SECURITY;
