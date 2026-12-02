#!/usr/bin/env bash
# Dead-man check of the nightly backup (A11 review). Runs in the `ops` container from
# mosaid-backup-check.timer (every morning). Alerts (alert.sh) and exits 1 when the last GOOD backup
# is older than BACKUP_MAX_AGE_HOURS (default 26) or never happened: this catches a backup that did
# not run at all (timer off, Docker down at night, ...), which the job itself can never report.
set -uo pipefail
max_h="${BACKUP_MAX_AGE_HOURS:-26}"
now="$(date -u +%s)"
if [[ "${MOSAID_TEST_ALERT:-}" == 1 ]]; then
  # `mosaid.sh test-alert backup`: the same alert path, forced, marked [TEST]; no backup file is touched.
  /srv/deploy/alert.sh "[TEST] Mosaid backup alert on $(hostname): this is a test of the backup alert, nothing is wrong."
  exit 0
fi
if [[ -s /backup/last-ok ]]; then
  last="$(cat /backup/last-ok)"
  age_h=$(( (now - last) / 3600 ))
  if (( now - last <= max_h * 3600 )); then
    echo "backup check: ok, last good backup ${age_h} h ago (limit ${max_h} h)"
    exit 0
  fi
  msg="Mosaid backup STALE on $(hostname): last good backup ${age_h} h ago (limit ${max_h} h). Last status: $(cat /backup/last-status 2>/dev/null || echo none)"
else
  msg="Mosaid backup MISSING on $(hostname): no good backup recorded yet. Last status: $(cat /backup/last-status 2>/dev/null || echo none)"
fi
/srv/deploy/alert.sh "$msg"
exit 1
