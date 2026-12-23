#!/usr/bin/env bash
# Tests of gate 9 and 10 scripts with stubs only (no Docker, no network, nothing is sent):
#   deploy/scripts/appdown-probe.sh   2 failures -> one alert, silence while down, one recovery, state reset, --test
#   deploy/mosaid.sh rollback         refusals, --dry-run changes nothing, real path order: backup, no migrate, smoke
#   deploy/mosaid.sh test-alert       backup path goes through check-backup with MOSAID_TEST_ALERT=1
#   deploy/mosaid.sh smoke            fails when database JIT is on, on top of the site checks
#   deploy/mosaid.sh lifecycle-send   a job waits for the database, never starts it, and runs anyway after 90 s
#   bash deploy/test/gate-alerts.sh
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEPLOY="$(cd "$HERE/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
FAIL=0
ok() { echo "  ok    $*"; }
ko() { echo "  FAIL  $*"; FAIL=1; }
has() { grep -qF -- "$2" "$1" && ok "$3" || ko "$3 (missing: $2)"; }
hasnt() { grep -qF -- "$2" "$1" && ko "$3 (found: $2)" || ok "$3"; }

cat > "$T/env" <<'EOF'
APP_DOMAIN=app.example.test
API_DOMAIN=api.example.test
ALERT_NTFY_URL=https://ntfy.invalid/topic
EOF
chmod 600 "$T/env"

# ---- appdown probe -------------------------------------------------------------------------------------------
cat > "$T/curl" <<'EOF'
#!/usr/bin/env bash
if [[ -f "$STUB_DIR/down" ]]; then exit 22; fi
echo '{"ok":true,"migrations":"0001"}'
EOF
cat > "$T/alert" <<'EOF'
#!/usr/bin/env bash
echo "$1" >> "$STUB_DIR/alerts"
EOF
chmod +x "$T/curl" "$T/alert"
export STUB_DIR="$T"
probe() { MOSAID_ENV_FILE="$T/env" APPDOWN_CURL="$T/curl" APPDOWN_ALERT="$T/alert" APPDOWN_STATE_DIR="$T/state" bash "$DEPLOY/scripts/appdown-probe.sh" "$@" >/dev/null; }
count() { [[ -f "$T/alerts" ]] && wc -l < "$T/alerts" | tr -d ' ' || echo 0; }

echo "appdown probe"
probe; [[ "$(count)" == 0 ]] && ok "healthy: no alert" || ko "healthy: no alert"
touch "$T/down"
probe; [[ "$(count)" == 0 ]] && ok "1st failure: no alert yet" || ko "1st failure: no alert yet"
probe; [[ "$(count)" == 1 ]] && ok "2nd failure: one alert" || ko "2nd failure: one alert"
has "$T/alerts" "app DOWN" "alert says DOWN"
probe; probe; probe; [[ "$(count)" == 1 ]] && ok "still down: no second alert" || ko "still down: no second alert"
rm "$T/down"
probe; [[ "$(count)" == 2 ]] && ok "back: one recovery message" || ko "back: one recovery message"
has "$T/alerts" "app BACK" "recovery says BACK"
probe; [[ "$(count)" == 2 ]] && ok "stays quiet after recovery" || ko "stays quiet after recovery"
touch "$T/down"; probe; rm "$T/down"; probe
[[ "$(count)" == 2 ]] && ok "one failure then ok: nothing sent, counter reset" || ko "one failure then ok"
touch "$T/down"; probe; probe; [[ "$(count)" == 3 ]] && ok "a new incident alerts again" || ko "a new incident alerts again"
rm "$T/down"; probe
: > "$T/alerts"; before="$(cat "$T/state/state")"
probe --test
[[ "$(count)" == 2 ]] && ok "--test sends exactly 2 messages" || ko "--test sends 2 messages"
has "$T/alerts" "[TEST]" "--test is marked [TEST]"
[[ "$(cat "$T/state/state")" == "$before" ]] && ok "--test leaves the state alone" || ko "--test leaves the state alone"
# a body that is not {"ok":true counts as a failure
cat > "$T/curl" <<'EOF'
#!/usr/bin/env bash
echo '<html>502</html>'
EOF
rm -rf "$T/state"; : > "$T/alerts"; probe; probe
[[ "$(count)" == 1 ]] && ok "bad body counts as down" || ko "bad body counts as down"
hasnt "$T/alerts" "ntfy.invalid" "no URL or secret in the message"

# ---- mosaid.sh with a fake docker -----------------------------------------------------------------------------
mkdir -p "$T/bin"
cat > "$T/bin/docker" <<'EOF'
#!/usr/bin/env bash
echo "docker $*" >> "$STUB_DIR/docker.log"
if [[ "$1 $2" == "image inspect" ]]; then
  img="${@: -1}"
  [[ " $FAKE_IMAGES " == *" $img "* ]] && { echo "sha256:abc"; exit 0; } || exit 1
fi
if [[ "$1 $2" == "image ls" ]]; then echo prev-20261201T010101; echo prev-20261128T010101; echo local; exit 0; fi
if [[ "$*" == *"/srv/deploy/backup.sh"* && -f "$STUB_DIR/backup-fails" ]]; then exit 1; fi
# FAKE_JIT unset = no database container; empty = a database that does not answer. FAKE_STDERR = what docker prints beside the answer.
if [[ "$*" == *" ps -a -q db" ]]; then [[ -z "${FAKE_JIT+set}" ]] || echo 0123456789ab; exit 0; fi
if [[ "$*" == *"SHOW jit" ]]; then echo "${FAKE_STDERR:-}" >&2; [[ -n "${FAKE_JIT:-}" ]] || exit 2; echo "$FAKE_JIT"; exit 0; fi
if [[ "$*" == *" pg_isready "* && -s "$STUB_DIR/db-away" ]]; then n="$(cat "$STUB_DIR/db-away")"; [[ $n -le 0 ]] || { echo $((n - 1)) > "$STUB_DIR/db-away"; exit 1; }; fi
exit 0
EOF
cat > "$T/smoke-ok" <<'EOF'
#!/usr/bin/env bash
echo "smoke ran" >> "$STUB_DIR/docker.log"
EOF
cat > "$T/smoke-bad" <<'EOF'
#!/usr/bin/env bash
echo "smoke ran" >> "$STUB_DIR/docker.log"; exit 1
EOF
printf '#!/usr/bin/env bash\necho "sleep $*" >> "$STUB_DIR/docker.log"\n' > "$T/bin/sleep"   # no real waiting in these tests
chmod +x "$T/bin/docker" "$T/bin/sleep" "$T/smoke-ok" "$T/smoke-bad"
export FAKE_IMAGES="mosaid-api:prev-20261201T010101 mosaid-web:prev-20261201T010101 mosaid-ops:prev-20261201T010101 mosaid-api:local mosaid-web:local mosaid-ops:local"
ms() { PATH="$T/bin:$PATH" MOSAID_ENV_FILE="$T/env" MOSAID_SMOKE_SCRIPT="${SMOKE:-$T/smoke-ok}" bash "$DEPLOY/mosaid.sh" "$@"; }

echo "rollback"
: > "$T/docker.log"
ms rollback >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "no tag: usage error" || ko "no tag: usage error"
ms rollback 'a;b' >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "odd characters refused" || ko "odd characters refused"
ms rollback local >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "the running tag refused" || ko "the running tag refused"
ms rollback nosuchtag >/dev/null 2>&1; [[ $? -eq 1 ]] && ok "missing image refused" || ko "missing image refused"
hasnt "$T/docker.log" "run --rm" "refusals ran nothing"
ms rollback --list 2>&1 | grep -q "prev-20261201T010101" && ok "--list shows kept images" || ko "--list"
: > "$T/docker.log"
ms rollback --dry-run prev-20261201T010101 >"$T/out" 2>&1; rc=$?
[[ $rc -eq 0 ]] && ok "dry run exits 0" || ko "dry run exits 0 ($rc)"
hasnt "$T/docker.log" "up -d" "dry run starts nothing"
hasnt "$T/docker.log" "/srv/deploy/backup.sh" "dry run takes no backup"
: > "$T/docker.log"
SMOKE="$T/smoke-ok" ms rollback prev-20261201T010101 >"$T/out" 2>&1; rc=$?
[[ $rc -eq 0 ]] && ok "real rollback exits 0" || { ko "real rollback exits 0 ($rc)"; cat "$T/out"; }
has "$T/out" "ROLLBACK-OK" "prints ROLLBACK-OK"
b="$(grep -n "/srv/deploy/backup.sh" "$T/docker.log" | head -1 | cut -d: -f1)"; u="$(grep -n "up -d" "$T/docker.log" | head -1 | cut -d: -f1)"; s="$(grep -n "smoke ran" "$T/docker.log" | head -1 | cut -d: -f1)"
[[ -n "$b" && -n "$u" && -n "$s" && $b -lt $u && $u -lt $s ]] && ok "order: backup, start, smoke" || ko "order: backup, start, smoke ($b $u $s)"
has "$T/docker.log" "--no-deps" "migrate is not started (--no-deps)"
hasnt "$T/docker.log" "migrate" "migrate never mentioned"
touch "$T/backup-fails"; : > "$T/docker.log"
ms rollback prev-20261201T010101 >"$T/out" 2>&1; rc=$?
[[ $rc -ne 0 ]] && ok "backup failure stops the rollback" || ko "backup failure stops the rollback"
hasnt "$T/docker.log" "up -d" "nothing started after a failed backup"
rm "$T/backup-fails"
SMOKE="$T/smoke-bad" ms rollback prev-20261201T010101 >"$T/out" 2>&1; rc=$?
[[ $rc -ne 0 ]] && ok "failed smoke exits non-zero" || ko "failed smoke exits non-zero"
has "$T/out" "ROLLBACK-SMOKE-FAILED" "failed smoke says so"

echo "smoke: database JIT"
: > "$T/docker.log"
FAKE_JIT=off ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -eq 0 ]] && ok "JIT off: smoke passes" || { ko "JIT off: smoke passes ($rc)"; cat "$T/out"; }
[[ "$(tail -n 1 "$T/out")" == *"database JIT is off"* ]] && ok "the JIT line is the last one (the deploy log keeps the end only)" || ko "the JIT line is the last one"
has "$T/docker.log" "-U erp_api -d erp -c SHOW jit" "asked as the API's own login"
FAKE_JIT=on ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -ne 0 ]] && ok "JIT on: smoke fails" || ko "JIT on: smoke fails"
has "$T/out" "FAIL  database JIT is [on]" "JIT on: says so"
FAKE_JIT=off FAKE_STDERR='level=warning msg="The X variable is not set. Defaulting to a blank string."' ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -eq 0 ]] && ok "JIT off with a compose warning beside it: smoke passes" || { ko "JIT off with a compose warning beside it: smoke passes ($rc)"; cat "$T/out"; }
has "$T/out" "variable is not set" "the compose warning stays visible"
FAKE_JIT="" FAKE_STDERR="psql: error: connection refused" ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -ne 0 ]] && ok "database stopped or not answering: smoke fails" || ko "database stopped or not answering: smoke fails"
has "$T/out" "connection refused" "database stopped or not answering: shows the message"
FAKE_JIT=off SMOKE="$T/smoke-bad" ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -ne 0 ]] && ok "failed site checks still fail with JIT off" || ko "failed site checks still fail with JIT off"
ms smoke >"$T/out" 2>&1; rc=$?
[[ $rc -eq 0 ]] && ok "no database on this machine: site checks only" || ko "no database on this machine ($rc)"
has "$T/out" "skip  database JIT" "no database on this machine: says it skipped"

echo "jobs and the database"
: > "$T/docker.log"; echo 3 > "$T/db-away"
ms lifecycle-send >"$T/out" 2>&1; rc=$?
job="$(grep -n "run --rm .*send-lifecycle-events.ts" "$T/docker.log" | cut -d: -f1)"
[[ $rc -eq 0 && "$(grep -c pg_isready "$T/docker.log")" == 4 && "$job" == 8 ]] && ok "database away for 3 tries: the job waits, then runs" || { ko "database away for 3 tries: the job waits, then runs ($rc, line $job)"; cat "$T/docker.log"; }
[[ ! -s "$T/out" ]] && ok "a short wait prints nothing" || ko "a short wait prints nothing"
: > "$T/docker.log"; echo 1000 > "$T/db-away"
ms lifecycle-send >"$T/out" 2>&1
[[ "$(grep -c "^sleep 2$" "$T/docker.log")" == 44 ]] && ok "database away for good: gives up after 90 s" || ko "database away for good: gives up after 90 s ($(grep -c "^sleep" "$T/docker.log") waits)"
has "$T/out" "the database has not answered for 90 s" "says so"
has "$T/docker.log" "send-lifecycle-events.ts" "and runs the job, which reports its own failure"
grep -qE ' (up|start|restart|create|stop|rm|down)( |$)' "$T/docker.log" && ko "the job starts, stops or replaces nothing" || ok "the job starts, stops or replaces nothing"
: > "$T/docker.log"; ms alert "text" >/dev/null 2>&1
hasnt "$T/docker.log" "pg_isready" "an alert never waits for the database"
rm "$T/db-away"

echo "test-alert"
: > "$T/docker.log"
ms test-alert backup >/dev/null 2>&1
has "$T/docker.log" "MOSAID_TEST_ALERT=1" "backup test goes through check-backup in ops"
hasnt "$T/docker.log" "/srv/deploy/backup.sh" "backup test runs no backup"
ms test-alert bogus >/dev/null 2>&1; [[ $? -eq 2 ]] && ok "unknown kind: usage error" || ko "unknown kind: usage error"
: > "$T/alerts"
PATH="$T/bin:$PATH" MOSAID_ENV_FILE="$T/env" APPDOWN_ALERT="$T/alert" bash "$DEPLOY/mosaid.sh" test-alert appdown >/dev/null 2>&1
[[ "$(count)" == 2 ]] && ok "appdown test sends down + recovery" || ko "appdown test sends down + recovery"

echo
[[ $FAIL -eq 0 ]] && echo "ALL OK" || echo "FAILED"
exit $FAIL
