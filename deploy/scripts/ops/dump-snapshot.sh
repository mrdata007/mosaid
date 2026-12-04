#!/usr/bin/env bash
# Stream the snapshot supplied by the paired exporter. The exporter's transaction is still open.
set -euo pipefail
: "${DATABASE_ADMIN_URL:?}" "${AGE_RECIPIENT:?}"
umask 077
pg_dump --format=custom --compress=6 --no-password --exclude-schema=numbering_recovery_hold --snapshot="$1" -d "$DATABASE_ADMIN_URL" \
  | age --encrypt --recipient "$AGE_RECIPIENT" --output "$2"
