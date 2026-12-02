#!/usr/bin/env bash
# App-down probe (gate 9). Runs on the HOST every 2 minutes (mosaid-appdown.timer), not in Docker, so it still
# alerts when Docker itself is down. Checks /healthz of the app name and the API name (same URLs as smoke.sh).
# A check fails on a timeout, a non-200 or a body that does not start with {"ok":true.
#   2 failed rounds in a row -> ONE alert for the incident ("DOWN"); later failed rounds stay silent;
#   first good round after an alert -> ONE recovery message; the state is a small file (counter + alerted flag).
#   appdown-probe.sh --test   send a [TEST] DOWN message then a [TEST] recovery message; probes nothing, state untouched.
# Alert channel = deploy/scripts/ops/alert.sh (ALERT_WEBHOOK_URL / ALERT_NTFY_URL from the env file). No secret in messages.
# Test hooks (tests only): APPDOWN_CURL (replaces curl), APPDOWN_ALERT (replaces alert.sh), APPDOWN_STATE_DIR.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${MOSAID_ENV_FILE:-/etc/mosaid/mosaid.env}"
STATE_DIR="${APPDOWN_STATE_DIR:-/var/lib/mosaid-appdown}"
FETCH="${APPDOWN_CURL:-curl}"
ALERT="${APPDOWN_ALERT:-$HERE/ops/alert.sh}"
THRESHOLD="${APPDOWN_THRESHOLD:-2}"
get() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e 's/\r$//'; }
[[ -f "$ENV_FILE" ]] || { echo "env file not found: $ENV_FILE" >&2; exit 1; }
APP="$(get APP_DOMAIN)"; API="$(get API_DOMAIN)"; PORT="$(get HTTPS_PORT)"; PORT="${PORT:-443}"
[[ -n "$APP" && -n "$API" ]] || { echo "APP_DOMAIN / API_DOMAIN missing in $ENV_FILE" >&2; exit 1; }
# only the alert channel variables reach alert.sh
ALERT_WEBHOOK_URL="$(get ALERT_WEBHOOK_URL)"; ALERT_NTFY_URL="$(get ALERT_NTFY_URL)"; ALERT_EMAIL="$(get ALERT_EMAIL)"
export ALERT_WEBHOOK_URL ALERT_NTFY_URL ALERT_EMAIL
HOST_NAME="$(hostname)"
send() { "$ALERT" "$1" || true; }

if [[ "${1:-}" == --test ]]; then
  send "[TEST] Mosaid app DOWN on $HOST_NAME: this is a test of the app-down alert, nothing is wrong."
  send "[TEST] Mosaid app BACK on $HOST_NAME: this is a test of the recovery message, nothing was wrong."
  exit 0
fi

url() { if [[ "$PORT" == 443 ]]; then echo "https://$1/healthz"; else echo "https://$1:$PORT/healthz"; fi; }
bad=""
for h in "$APP" "$API"; do
  body="$("$FETCH" -sS -m 10 -f "$(url "$h")" 2>/dev/null)" || body=""
  [[ "$body" == '{"ok":true'* ]] || bad="$bad $h"
done

mkdir -p "$STATE_DIR"
fails=0; alerted=0
[[ -f "$STATE_DIR/state" ]] && read -r fails alerted < "$STATE_DIR/state"
[[ "$fails" =~ ^[0-9]+$ ]] || fails=0
[[ "$alerted" == 1 ]] || alerted=0

if [[ -z "$bad" ]]; then
  if [[ $alerted -eq 1 ]]; then
    send "Mosaid app BACK on $HOST_NAME: app and API answer again ($(date -u +%H:%M) UTC)."
  fi
  echo "0 0" > "$STATE_DIR/state"
  echo "appdown: ok"
  exit 0
fi
fails=$((fails + 1))
if [[ $fails -ge $THRESHOLD && $alerted -eq 0 ]]; then
  send "Mosaid app DOWN on $HOST_NAME: no good answer from${bad} for $fails checks in a row ($(date -u +%H:%M) UTC)."
  alerted=1
fi
echo "$fails $alerted" > "$STATE_DIR/state"
echo "appdown: FAIL${bad} (round $fails, alerted=$alerted)"
exit 0
