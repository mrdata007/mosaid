-- The NOLOGIN roles of the migrations, and what erp_migrator may do with them. Single source of truth:
--   * deploy/bootstrap.sql includes it (\ir) on a FRESH database (initdb);
--   * deploy/mosaid.sh `roles` runs it as the superuser, through the db container, BEFORE the
--     migrations on EVERY `up` / `restart` (install.sh and the systemd unit go through it), because
--     erp_migrator has no CREATEROLE and a migration that does CREATE ROLE would fail on an
--     existing database (0202 app_mailer did, 2026-11-20).
-- Idempotent: safe to run any number of times. It never sets a password and never creates or changes
-- a LOGIN role.
-- A NEW migration that needs a new NOLOGIN role: add it to the two lists below (the CREATE and the
-- GRANT), nothing else. The migration itself keeps its own IF NOT EXISTS guard.
--   app_owner / app_user / app_auth : 0001, 0038
--   app_notice_importer             : 0135 (login erp_notice_importer: deploy/notice-importer-login.sql)
--   app_mailer                      : 0202 (login erp_mailer: deploy/mailer-login.sql)
--   app_staff                       : 0205 (login erp_admin: deploy/admin-login.sql)
--   app_notice_reader               : 0696 (login erp_notice_reader: deploy/notice-reader-login.sql)
--   app_portal                      : 1250 (login erp_portal: deploy/portal-login.sql)
\set ON_ERROR_STOP on

SELECT format('CREATE ROLE %I NOLOGIN NOBYPASSRLS', r)
  FROM unnest(ARRAY['app_owner', 'app_user', 'app_auth', 'app_notice_importer', 'app_mailer', 'app_staff', 'app_procurement_reader', 'app_notice_reader', 'app_portal']) AS r
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) \gexec

-- Only when erp_migrator exists (it is created just before this file in bootstrap.sql, so always there).
SELECT 'GRANT app_owner, app_user, app_auth, app_notice_importer, app_mailer, app_staff, app_procurement_reader, app_notice_reader, app_portal TO erp_migrator WITH ADMIN OPTION'
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_migrator') \gexec

-- 0064 (see bootstrap.sql): SET privilege on the custom setting, PostgreSQL 15+.
SELECT 'GRANT SET ON PARAMETER "app.key_probe" TO erp_migrator'
 WHERE EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_migrator') \gexec
