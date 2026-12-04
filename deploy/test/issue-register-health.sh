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
cat > "$fixture/deploy/issue-register.sh" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == heartbeat ]] || exit 2
echo offsite-heartbeat >> "$fixture/events"
[[ "${HEARTBEAT_RESULT:-ok}" == ok ]]
STUB
cat > "$fixture/bin/timeout" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == --kill-after=2s && "$2" == 20s ]] || exit 2
shift 2
exec "$@"
STUB
chmod +x "$fixture/bin/"* "$fixture/deploy/"*.sh

printf '%s\n' 1759999100 > "$ISSUE_REGISTER_HEALTH_DIR/last-ok"
bash "$fixture/watchdog" check active
grep -Fxq offsite-heartbeat "$fixture/events"
grep -Fxq ping "$fixture/events"
: > "$fixture/events"
if HEARTBEAT_RESULT=fail bash "$fixture/watchdog" check stopped >"$fixture/stopped.log" 2>&1; then exit 1; fi
grep -Fq 'independent off-site heartbeat failed' "$fixture/stopped.log"
grep -Fxq offsite-heartbeat "$fixture/events"
grep -Fq 'publisher timer is stopped' "$fixture/events"
grep -Fxq stopped "$ISSUE_REGISTER_HEALTH_DIR/timer-state"
: > "$fixture/events"
printf '%s\n' 1759999099 > "$ISSUE_REGISTER_HEALTH_DIR/last-ok"
if bash "$fixture/watchdog" check active; then exit 1; fi
grep -Fq 'older than 15 minutes' "$fixture/events"
grep -Fxq offsite-heartbeat "$fixture/events"
! grep -Fq ping "$fixture/events"
: > "$fixture/events"
bash "$fixture/watchdog" held
bash "$fixture/watchdog" check stopped
[[ ! -s "$fixture/events" ]]
bash "$fixture/watchdog" resumed
[[ ! -f "$ISSUE_REGISTER_HEALTH_DIR/held" ]]
# The real wrapper must preserve a held API status even when an unconfirmed
# CLI preview returns 0, and heartbeat must not acquire the publisher lock.
mkdir -p "$fixture/api/node_modules/.bin"
sed -e "s|/backup/|$fixture/backup/|g" -e "s|/srv/api|$fixture/api|g" \
  -e "s|/srv/deploy/issue-register-health.sh|$fixture/deploy/issue-register-health.sh|g" \
  "$OPS/issue-register.sh" > "$fixture/register"
cp "$fixture/watchdog" "$fixture/deploy/issue-register-health.sh"
cat > "$fixture/bin/psql" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "${FIXTURE_DB_HELD:-t}"
STUB
cat > "$fixture/bin/flock" <<'STUB'
#!/usr/bin/env bash
[[ "${FIXTURE_PUBLISHER_LOCKED:-false}" == false ]]
STUB
cat > "$fixture/api/node_modules/.bin/tsx" <<'STUB'
#!/usr/bin/env bash
[[ "$1" == src/cli/issue-register.ts ]]
echo "$2" >> "$fixture/wrapper-events"
STUB
chmod +x "$fixture/bin/"{flock,psql} "$fixture/deploy/issue-register-health.sh" "$fixture/api/node_modules/.bin/tsx"
export DATABASE_ADMIN_URL=fixture
bash "$fixture/watchdog" held
bash "$fixture/register" resume
[[ -f "$ISSUE_REGISTER_HEALTH_DIR/held" ]]
FIXTURE_PUBLISHER_LOCKED=true bash "$fixture/register" heartbeat
grep -Fxq heartbeat "$fixture/wrapper-events"
FIXTURE_DB_HELD=f bash "$fixture/register" resume --confirm
[[ ! -f "$ISSUE_REGISTER_HEALTH_DIR/held" ]]
SYSTEMD="$OPS/../../systemd"
grep -Fxq 'OnCalendar=*-*-* *:0/5:00' "$SYSTEMD/mosaid-issue-register.timer"
grep -Fxq 'OnCalendar=*-*-* *:*:30' "$SYSTEMD/mosaid-issue-register-check.timer"
echo 'issued-number register dead-man check OK'
