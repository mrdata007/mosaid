-- New password for the admin dashboard's login erp_admin (QA STOP 4 S4-7), e.g. after ERP_ADMIN_PASSWORD
-- changed in the env file. As the cluster superuser, through `deploy/mosaid.sh admin-login --rotate`
-- (password on psql's standard input). Then restart admin-api: `deploy/mosaid.sh restart`.
-- No statement text is logged in this session (see deploy/admin-login.sql), so the password never
-- reaches the server log, even if the statement fails.
\set ON_ERROR_STOP on
SET log_min_error_statement = panic;
SET log_statement = 'none';
SET log_min_duration_statement = -1;
ALTER ROLE erp_admin PASSWORD :'admin_password';
