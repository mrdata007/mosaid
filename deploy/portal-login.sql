-- Customer portal database login (W5-7, migration 1250; docs/superpowers/specs/2026-12-03-w5-architecture.md §7.1).
-- Run ONCE, as the cluster superuser, with psql:
--   psql -v portal_password=... -d erp -f deploy/portal-login.sql
-- (deploy/bootstrap.sql runs it too on a fresh cluster when -v portal_password=... is given.)
-- erp_portal is a member of app_portal ONLY: EXECUTE on portal.* functions and ZERO privilege on any table,
-- sequence, or other schema. It can NEVER SET ROLE app_user or app_auth.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_portal NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_portal') \gexec
SELECT 'CREATE ROLE erp_portal LOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_portal') \gexec
ALTER ROLE erp_portal PASSWORD :'portal_password';
GRANT app_portal TO erp_portal;
