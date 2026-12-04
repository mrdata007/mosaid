#!/usr/bin/env bash
# Runs inside the ops container. Serialize publication and the operator recovery commands on this host.
set -euo pipefail
umask 077
cd /srv/api
# Liveness is independent of the larger register publication and its lock.
if [[ "${1:-}" == heartbeat ]]; then
  exec node_modules/.bin/tsx src/cli/issue-register.ts "$@"
fi
exec 9>>/backup/.issue-register.lock
if [[ "${1:-}" != publish ]]; then
  flock -w 30 9
  if [[ "${1:-}" == resume && -n "${ISSUE_REGISTER_HEALTH_DIR:-}" ]]; then
    node_modules/.bin/tsx src/cli/issue-register.ts "$@"
    hold="$(psql -X -qAt --no-password -v ON_ERROR_STOP=1 -d "$DATABASE_ADMIN_URL" \
      -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")"
    if [[ "$hold" == f ]]; then /srv/deploy/issue-register-health.sh resumed; fi
  else
    exec node_modules/.bin/tsx src/cli/issue-register.ts "$@"
  fi
  exit 0
fi
if flock -w 30 9 && node_modules/.bin/tsx src/cli/issue-register.ts "$@"; then
  exit 0
fi
# The publisher retries every five minutes. Throttle the existing alert path.
now="$(date -u +%s)"
last="$(cat /backup/issue-register.last-alert 2>/dev/null || true)"
if [[ ! "$last" =~ ^[0-9]{1,12}$ ]] || (( now - last >= 1800 )); then
  printf '%s\n' "$now" > /backup/issue-register.last-alert
  /srv/deploy/alert.sh "Mosaid off-site issued-number register failed on $(hostname); the publisher will retry."
fi
exit 1
