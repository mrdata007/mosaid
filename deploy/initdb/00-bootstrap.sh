#!/bin/sh
# Run once by the postgres image on an empty data folder. Passwords come from the container env.
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v migrator_password="$ERP_MIGRATOR_PASSWORD" \
  -v api_password="$ERP_API_PASSWORD" \
  -f /bootstrap/bootstrap.sql
