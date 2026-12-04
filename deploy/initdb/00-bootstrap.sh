#!/bin/sh
# Run once by the postgres image on an empty data folder. Passwords come from the container env.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migrator_password="$ERP_MIGRATOR_PASSWORD" \
  -v api_password="$ERP_API_PASSWORD" \
  -f /bootstrap/bootstrap.sql

if [ -n "${ERP_PROCUREMENT_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname erp -f /bootstrap/procurement-reader-login.sql
fi

if [ -n "${ERP_PORTAL_PASSWORD:-}" ]; then
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname erp -v portal_password="$ERP_PORTAL_PASSWORD" -f /bootstrap/portal-login.sql
fi
