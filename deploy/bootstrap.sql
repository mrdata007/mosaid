-- Database logins (run once, as the cluster superuser, with psql):
--   psql -v migrator_password=... -v api_password=... -f deploy/bootstrap.sql   (roles.sql beside it)
-- Passwords are psql variables from the environment, never written in this file.
--
-- app_owner / app_user  : the NOLOGIN roles of db/migrations/0001, and app_auth of 0038 (created
--                         here too so the grants below work before the first migration; the
--                         migrations then find them).
-- erp_migrator          : runs the migrations and the backups; owns the database; no CREATEROLE
--                         (the roles above exist before the first migration; A11 review); BYPASSRLS so data migrations see
--                         every row (tables are owned by app_owner with RLS enabled).
-- erp_api               : the API's login. NOINHERIT: it holds no privilege of its own and must
--                         SET LOCAL ROLE app_user, or app_auth (login functions only, 0038), in
--                         every transaction.
-- app_notice_importer   : the NOLOGIN role of 0135 (the notice import: EXECUTE on its five import
--                         functions, no privilege on any table). Its login erp_notice_importer is
--                         made by hand with deploy/notice-importer-login.sql when the import is
--                         switched on (after the MI0 probe and Ali's OK).
-- app_mailer            : the NOLOGIN role of 0202 (the automatic e-mails job: EXECUTE on the 0203 /
--                         0204 mail functions, no privilege on any table). Its login erp_mailer is made
--                         by hand with deploy/mailer-login.sql when Ali switches the e-mails on.
-- app_notice_reader     : the NOLOGIN role of 0696 (the shared notice reader of the tender agent: EXECUTE on the
--                         notice_reader.* functions only). Its login erp_notice_reader is made by
--                         deploy/notice-reader-login.sql, run below only when -v notice_reader_password=... is given.
-- app_staff             : the NOLOGIN role of 0205 (the admin dashboard: EXECUTE on the staff.*
--                         functions, no privilege on any table). Its login erp_admin (NOINHERIT,
--                         member of app_staff only) is made by hand with deploy/admin-login.sql
--                         (also the script for an existing cluster). erp_api is never a member.
\set ON_ERROR_STOP on

CREATE ROLE erp_migrator LOGIN BYPASSRLS PASSWORD :'migrator_password';
CREATE ROLE erp_api LOGIN NOINHERIT NOBYPASSRLS PASSWORD :'api_password';

-- The NOLOGIN roles and erp_migrator's ADMIN OPTION on them: deploy/roles.sql (also re-run on every
-- update by deploy/mosaid.sh, so a role added by a later migration appears on an existing database).
\ir roles.sql

GRANT app_user, app_auth TO erp_api;

-- 0696: the shared notice reader's login, only when its password is given (else later, by hand).
\if :{?notice_reader_password}
\ir notice-reader-login.sql
\endif

-- 1250: the customer portal's isolated database login (member of app_portal ONLY), when its password is given.
\if :{?portal_password}
\ir portal-login.sql
\endif

-- 0064 creates auth.file_key_probe() with `SET app.key_probe = 'on'`. Since PostgreSQL 15 a
-- non-superuser may attach a custom (placeholder) setting to a function only with SET privilege on
-- it, so without this grant the migrations (and a pg_restore of a dump) fail as erp_migrator with
-- "permission denied to set parameter". (The test harness migrates as a superuser and never sees
-- it; found by the A11 local deploy run.) An existing cluster: run this line once as postgres.
GRANT SET ON PARAMETER "app.key_probe" TO erp_migrator;

CREATE DATABASE erp OWNER erp_migrator;

-- The migrations move every table, type and function to app_owner (ALTER ... OWNER TO app_owner).
-- PostgreSQL requires the new owner to hold CREATE on the schema, and since PostgreSQL 15 nobody
-- but the database owner has CREATE on `public`. (The test harness migrates as a superuser, which
-- skips this check, so it only shows with these real logins.)
\connect erp
GRANT USAGE, CREATE ON SCHEMA public TO app_owner;
