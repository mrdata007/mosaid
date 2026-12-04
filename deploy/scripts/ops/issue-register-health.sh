#!/usr/bin/env bash
# Publish sanitized state to the API's read-only volume and an independent source heartbeat to the backup box.
set -euo pipefail
umask 077

health="${ISSUE_REGISTER_HEALTH_DIR:?missing issue-register health volume}"
atomic_state() {
  local staging
  staging="$(mktemp "$health/.state-XXXXXXXX")" || return 1
  if ! printf '%s\n' "$2" >"$staging" || ! mv -f -- "$staging" "$health/$1"; then
    rm -f -- "$staging"
    return 1
  fi
}

offsite_heartbeat() {
  if timeout --kill-after=2s 20s /srv/deploy/issue-register.sh heartbeat; then
    return 0
  fi
  echo 'issued-number register: independent off-site heartbeat failed' >&2
  return 1
}

case "${1:-}" in
  held) atomic_state held held ;;
  resumed) rm -f -- "$health/held" ;;
  check)
    timer="${2:?missing publisher timer state}"
    case "$timer" in
      active|stopped) atomic_state timer-state "$timer" ;;
      *) exit 2 ;;
    esac
    if [[ -f "$health/held" ]]; then
      echo 'issued-number register: held after restore; monitor the source'
      exit 0
    fi
    now="$(date -u +%s)"
    last="$(cat "$health/last-ok" 2>/dev/null || true)"
    if [[ "$timer" == stopped ]]; then
      state=stopped
      problem='the publisher timer is stopped'
    elif [[ ! "$last" =~ ^[1-9][0-9]{0,11}$ ]] || (( last > now )); then
      state=unverified
      problem='no verified off-site publication is recorded'
    elif (( now - last > 900 )); then
      state=stale
      problem='last verified off-site publication is older than 15 minutes'
    else
      rm -f -- /backup/issue-register.watchdog-alert
      echo 'issued-number register: healthy'
      heartbeat_result=0
      offsite_heartbeat || heartbeat_result=$?
      if [[ -n "${ISSUE_REGISTER_HEARTBEAT_URL:-}" ]]; then
        if ! curl -fsS -m 20 -o /dev/null "$ISSUE_REGISTER_HEARTBEAT_URL" 2>/dev/null; then
          echo 'issued-number register: outside heartbeat request failed' >&2
          exit 1
        fi
      fi
      exit "$heartbeat_result"
    fi
    echo "issued-number register: $problem"
    # A slow alert endpoint must not consume the heartbeat's transfer window.
    offsite_heartbeat &
    heartbeat_pid=$!
    previous_state= previous_at=
    if [[ -f /backup/issue-register.watchdog-alert ]]; then
      read -r previous_state previous_at < /backup/issue-register.watchdog-alert || true
    fi
    if [[ "$previous_state" != "$state" || ! "$previous_at" =~ ^[1-9][0-9]{0,11}$ ]] || (( now - previous_at >= 1800 )); then
      printf '%s %s\n' "$state" "$now" > /backup/issue-register.watchdog-alert
      /srv/deploy/alert.sh "Mosaid issued-number register on $(hostname): $problem." || true
    fi
    wait "$heartbeat_pid" || true
    exit 1 ;;
  *) exit 2 ;;
esac
