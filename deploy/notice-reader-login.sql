-- The shared notice reader's database login (tender agent V1, migration 0696; spec agent-tenders-2026-11-27.md §3a).
-- Run ONCE, as the cluster superuser, when the lead switches the reader on (after Ali's OK), with psql:
--   psql -v notice_reader_password=... -d erp -f deploy/notice-reader-login.sql
-- (deploy/bootstrap.sql runs it too on a fresh cluster when -v notice_reader_password=... is given.)
-- The password is a psql variable from the environment, never written in this file. Use URL-unreserved characters
-- (e.g. openssl rand -hex 32): it goes in DATABASE_NOTICE_READER_URL.
-- erp_notice_reader is a member of app_notice_reader ONLY: EXECUTE on the five notice_reader.* functions of 0696 and
-- nothing else (no table, no sequence, no other schema; db/test/notice-ai.test.ts walks every schema). NOINHERIT is not
-- used: the worker never does SET ROLE, the membership's rights are inherited directly.
-- The role app_notice_reader itself comes from deploy/roles.sql (run before the migrations by deploy/mosaid.sh).
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_notice_reader NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_notice_reader') \gexec
SELECT 'CREATE ROLE erp_notice_reader LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_notice_reader') \gexec
ALTER ROLE erp_notice_reader PASSWORD :'notice_reader_password';
GRANT app_notice_reader TO erp_notice_reader;
