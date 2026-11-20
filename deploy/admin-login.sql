-- The admin dashboard's database login (0205, plan docs/superpowers/plans/2026-11-20-admin-dashboard.md
-- §4). Run ONCE, as the cluster superuser, BEFORE migrating 0205 on an existing cluster, with psql:
--   psql -v admin_password=... -d erp -f deploy/admin-login.sql
-- The password is a psql variable from the environment, never written in this file.
-- app_staff (NOLOGIN): EXECUTE on the staff.* functions only (granted by 0205), no privilege on any
--   table. erp_migrator has no CREATEROLE, so the role is made here; erp_migrator gets it WITH ADMIN
--   OPTION so the migration can grant to it (0205 stops with app_staff_missing when it is absent).
-- erp_admin (LOGIN, NOINHERIT): member of app_staff ONLY (not app_user, not app_auth); the admin
--   program does SET LOCAL ROLE app_staff in each transaction. Its URL goes in DATABASE_ADMIN_API_URL
--   of the admin-api service (never erp_migrator's, never erp_api's: the program refuses both).
-- erp_api is NOT a member of app_staff: the customer API cannot SET ROLE app_staff.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_staff NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_staff') \gexec
GRANT app_staff TO erp_migrator WITH ADMIN OPTION;
CREATE ROLE erp_admin LOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'admin_password';
GRANT app_staff TO erp_admin;
