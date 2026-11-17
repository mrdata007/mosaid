-- Database logins (run once, as the cluster superuser, with psql):
--   psql -v migrator_password=... -v api_password=... -f deploy/bootstrap.sql
-- Passwords are psql variables from the environment, never written in this file.
--
-- app_owner / app_user  : the NOLOGIN roles of db/migrations/0001 (created here too so the grants
--                         below work before the first migration; 0001 then finds them).
-- erp_migrator          : runs the migrations; owns the database; BYPASSRLS so data migrations see
--                         every row (tables are owned by app_owner with RLS enabled).
-- erp_api               : the API's login. NOINHERIT: it holds no privilege of its own and must
--                         SET LOCAL ROLE app_user (or app_auth, Task 3) in every transaction.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_owner NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') \gexec
SELECT 'CREATE ROLE app_user NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') \gexec

CREATE ROLE erp_migrator LOGIN BYPASSRLS CREATEROLE PASSWORD :'migrator_password';
CREATE ROLE erp_api LOGIN NOINHERIT NOBYPASSRLS PASSWORD :'api_password';

GRANT app_owner, app_user TO erp_migrator WITH ADMIN OPTION;
GRANT app_user TO erp_api;

CREATE DATABASE erp OWNER erp_migrator;
