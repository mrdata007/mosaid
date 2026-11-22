-- Optional intelligence profile. Run with psql as the cluster administrator on existing installations.
\set ON_ERROR_STOP on
\getenv pi_password ERP_PROCUREMENT_PASSWORD
SELECT 'CREATE ROLE erp_procurement_reader LOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE'
 WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='erp_procurement_reader') \gexec
ALTER ROLE erp_procurement_reader PASSWORD :'pi_password';
ALTER ROLE erp_procurement_reader SET default_transaction_read_only=on;
GRANT app_procurement_reader TO erp_procurement_reader;
