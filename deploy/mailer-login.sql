-- The automatic e-mails job's database login (0202, design 2026-11-20). Run ONCE, as the cluster
-- superuser, when Ali switches the e-mails on, with psql:
--   psql -v mailer_password=... -d erp -f deploy/mailer-login.sql
-- The password is a psql variable from the environment, never written in this file.
-- erp_mailer is a member of app_mailer only: it can call the mail functions of 0203 / 0204 and read or
-- write nothing else (no table). The job also does SET LOCAL ROLE app_mailer in each transaction. Its
-- password goes in ERP_MAILER_PASSWORD (deploy/mosaid.env.example) for deploy/mosaid.sh send-notifications.
-- An existing server (bootstrap.sql ran before 0202): also run, as the superuser,
--   GRANT app_mailer TO erp_migrator WITH ADMIN OPTION;
\set ON_ERROR_STOP on

SELECT 'CREATE ROLE app_mailer NOLOGIN NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_mailer') \gexec
CREATE ROLE erp_mailer LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD :'mailer_password';
GRANT app_mailer TO erp_mailer;
