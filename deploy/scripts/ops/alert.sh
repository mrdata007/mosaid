#!/usr/bin/env bash
# Failure alert hook (A11). Disabled by default: nothing is sent until the env file sets one of:
#   ALERT_WEBHOOK_URL  POST {"text": "<message>"} (Slack / Mattermost / Google Chat / ntfy style).
#   ALERT_EMAIL        placeholder: no mail server is chosen yet, so this only logs that an e-mail
#                      WOULD be sent. Wire it when Ali picks a mail provider (SMTP settings).
# The message holds the host name, time and failed step names only; never a secret.
set -uo pipefail
msg="${1:-Mosaid alert}"
echo "ALERT: $msg" >&2
sent=0
if [[ -n "${ALERT_WEBHOOK_URL:-}" ]]; then
  body="$(printf '%s' "$msg" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  if curl -fsS -m 20 -H 'Content-Type: application/json' -d "{\"text\":\"$body\"}" "$ALERT_WEBHOOK_URL" >/dev/null; then
    echo "alert: webhook sent" >&2
    sent=1
  else
    echo "alert: webhook FAILED" >&2
  fi
fi
if [[ -n "${ALERT_EMAIL:-}" ]]; then
  echo "alert: e-mail to ALERT_EMAIL not wired yet (placeholder, no mail server chosen)" >&2
fi
[[ $sent -eq 1 ]] || echo "alert: no channel configured (set ALERT_WEBHOOK_URL in the env file)" >&2
exit 0
