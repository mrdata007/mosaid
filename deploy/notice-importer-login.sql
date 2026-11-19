-- The notice importer's database login (0135, plan §6.10). Run ONCE, as the cluster superuser, when
-- the nightly import is switched on (after the MI0 probe and Ali's OK), with psql:
--   psql -v notice_password=... -d erp -f deploy/notice-importer-login.sql
-- The password is a psql variable from the environment, never written in this file.
-- erp_notice_importer is a member of app_notice_importer only: it can call the five import functions of
-- 0135 and read or write nothing else (no company table). The importer also does SET LOCAL ROLE
-- app_notice_importer in each transaction. Its URL goes in DATABASE_NOTICE_URL for npm run import-notices.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_notice_importer NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_importer') \gexec
CREATE ROLE erp_notice_importer LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'notice_password';
GRANT app_notice_importer TO erp_notice_importer;
