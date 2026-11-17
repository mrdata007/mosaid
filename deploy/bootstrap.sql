-- Database logins (run once, as the cluster superuser, with psql):
--   psql -v migrator_password=... -v api_password=... -f deploy/bootstrap.sql
-- Passwords are psql variables from the environment, never written in this file.
--
-- app_owner / app_user  : the NOLOGIN roles of db/migrations/0001, and app_auth of 0038 (created
--                         here too so the grants below work before the first migration; the
--                         migrations then find them).
-- erp_migrator          : runs the migrations; owns the database; BYPASSRLS so data migrations see
--                         every row (tables are owned by app_owner with RLS enabled).
-- erp_api               : the API's login. NOINHERIT: it holds no privilege of its own and must
--                         SET LOCAL ROLE app_user, or app_auth (login functions only, 0038), in
--                         every transaction.
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_owner NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') \gexec
SELECT 'CREATE ROLE app_user NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') \gexec
SELECT 'CREATE ROLE app_auth NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_auth') \gexec

CREATE ROLE erp_migrator LOGIN BYPASSRLS CREATEROLE PASSWORD :'migrator_password';
CREATE ROLE erp_api LOGIN NOINHERIT NOBYPASSRLS PASSWORD :'api_password';

GRANT app_owner, app_user, app_auth TO erp_migrator WITH ADMIN OPTION;
GRANT app_user, app_auth TO erp_api;

CREATE DATABASE erp OWNER erp_migrator;

-- The migrations move every table, type and function to app_owner (ALTER ... OWNER TO app_owner).
-- PostgreSQL requires the new owner to hold CREATE on the schema, and since PostgreSQL 15 nobody
-- but the database owner has CREATE on `public`. (The test harness migrates as a superuser, which
-- skips this check, so it only shows with these real logins.)
\connect erp
GRANT USAGE, CREATE ON SCHEMA public TO app_owner;
