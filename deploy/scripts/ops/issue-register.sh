#!/usr/bin/env bash
# Runs inside the ops container. Serialize publication and the operator recovery commands on this host.
set -euo pipefail
umask 077
cd /srv/api
exec 9>>/backup/.issue-register.lock
flock -w 30 9
if [[ "${1:-}" != publish ]]; then
  exec node_modules/.bin/tsx src/cli/issue-register.ts "$@"
fi
if node_modules/.bin/tsx src/cli/issue-register.ts "$@"; then
  exit 0
fi
# The minute timer retries regardless of hook availability. Throttle the existing alert path.
now="$(date -u +%s)"
last="$(cat /backup/issue-register.last-alert 2>/dev/null || true)"
if [[ ! "$last" =~ ^[0-9]{1,12}$ ]] || (( now - last >= 1800 )); then
  printf '%s\n' "$now" > /backup/issue-register.last-alert
  /srv/deploy/alert.sh "Mosaid off-site issued-number register failed on $(hostname); the publisher will retry."
fi
exit 1
