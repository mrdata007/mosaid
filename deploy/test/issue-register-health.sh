#!/usr/bin/env bash
# The watchdog runs even when the publisher timer does not, and signals unseen stale state.
set -euo pipefail
OPS="$(cd "$(dirname "$0")/../scripts/ops" && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
mkdir -p "$fixture/"{bin,health,backup,deploy}
export fixture ISSUE_REGISTER_HEALTH_DIR="$fixture/health"
export PATH="$fixture/bin:$PATH" ISSUE_REGISTER_HEARTBEAT_URL=https://fixture.invalid
sed -e "s|/backup/|$fixture/backup/|g" -e "s|/srv/deploy|$fixture/deploy|g" \
  "$OPS/issue-register-health.sh" > "$fixture/watchdog"
cat > "$fixture/bin/date" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' 1760000000
STUB
cat > "$fixture/bin/curl" <<'STUB'
#!/usr/bin/env bash
echo ping >> "$fixture/events"
STUB
cat > "$fixture/deploy/alert.sh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$1" >> "$fixture/events"
STUB
chmod +x "$fixture/bin/"* "$fixture/deploy/alert.sh"

printf '%s\n' 1759999100 > "$ISSUE_REGISTER_HEALTH_DIR/last-ok"
bash "$fixture/watchdog" check active
grep -Fxq ping "$fixture/events"
: > "$fixture/events"
if bash "$fixture/watchdog" check stopped; then exit 1; fi
grep -Fq 'publisher timer is stopped' "$fixture/events"
grep -Fxq stopped "$ISSUE_REGISTER_HEALTH_DIR/timer-state"
: > "$fixture/events"
printf '%s\n' 1759999099 > "$ISSUE_REGISTER_HEALTH_DIR/last-ok"
if bash "$fixture/watchdog" check active; then exit 1; fi
grep -Fq 'older than 15 minutes' "$fixture/events"
! grep -Fq ping "$fixture/events"
: > "$fixture/events"
bash "$fixture/watchdog" held
bash "$fixture/watchdog" check stopped
[[ ! -s "$fixture/events" ]]
bash "$fixture/watchdog" resumed
[[ ! -f "$ISSUE_REGISTER_HEALTH_DIR/held" ]]
echo 'issued-number register dead-man check OK'
