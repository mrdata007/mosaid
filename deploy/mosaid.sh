#!/usr/bin/env bash
# One entry point for the server (A11). Reads the secrets from MOSAID_ENV_FILE (default
# /etc/mosaid/mosaid.env, outside git, chmod 600).
#   deploy/mosaid.sh up        build the images, run the migrations (erp_migrator), start everything
#   deploy/mosaid.sh restart   restart without rebuilding
#   deploy/mosaid.sh stop      stop the containers (data volumes are kept)
#   deploy/mosaid.sh ps|logs [service]
#   deploy/mosaid.sh smoke     check the live site from this machine (deploy/scripts/smoke.sh)
#   deploy/mosaid.sh backup    nightly backup (database dump + Drive copy -> backup box)
#   deploy/mosaid.sh check-backup  dead-man check: alert when the last good backup is too old
#   deploy/mosaid.sh purge-drive [--dry-run]  nightly Drive purge (keeping periods, 0101)
#   deploy/mosaid.sh purge-demo-requests [--dry-run]  nightly purge of demo requests older than 12 months (0192)
#   deploy/mosaid.sh import-notices [--resume]  nightly public notice import (0135; needs DATABASE_NOTICE_URL)
#   deploy/mosaid.sh send-notifications [--dry-run]  the automatic e-mails (2026-11-20; needs DATABASE_MAILER_URL)
#   deploy/mosaid.sh alert <text>  send an alert (systemd OnFailure uses it)
#   deploy/mosaid.sh drill     restore drill into a SEPARATE project (deploy/scripts/restore-drill.sh)
#   deploy/mosaid.sh seed-demo the invented demo company (never on a real company's database)
#   deploy/mosaid.sh config    print the resolved compose file (shows secrets: do not paste it anywhere)
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash on Windows (local test): keep container paths as written
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
export MOSAID_ENV_FILE="${MOSAID_ENV_FILE:-/etc/mosaid/mosaid.env}"
PROJECT="${MOSAID_PROJECT:-mosaid}"
export MOSAID_HOSTNAME="${MOSAID_HOSTNAME:-$(hostname)}"

if [[ ! -f "$MOSAID_ENV_FILE" ]]; then
  echo "env file not found: $MOSAID_ENV_FILE (copy deploy/mosaid.env.example and fill it in)" >&2
  exit 1
fi
if [[ "$(uname -s)" == Linux ]] && [[ "$(stat -c %a "$MOSAID_ENV_FILE")" != 600 ]]; then
  echo "refused: $MOSAID_ENV_FILE must be chmod 600 (it holds the secrets)" >&2
  exit 1
fi

COMPOSE=(docker compose -p "$PROJECT" --env-file "$MOSAID_ENV_FILE" -f "$HERE/docker-compose.prod.yml")
# Extra compose files (local test only: the fake backup box), comma-separated.
if [[ -n "${MOSAID_COMPOSE_EXTRA:-}" ]]; then
  IFS=, read -ra extra <<< "$MOSAID_COMPOSE_EXTRA"
  for f in "${extra[@]}"; do COMPOSE+=(-f "$f"); done
fi

cmd="${1:-help}"
shift || true
case "$cmd" in
  up)
    "${COMPOSE[@]}" --profile ops build
    "${COMPOSE[@]}" up -d --wait
    "${COMPOSE[@]}" logs --no-log-prefix migrate | tail -n 3
    ;;
  restart) "${COMPOSE[@]}" up -d --wait ;;
  stop) "${COMPOSE[@]}" stop ;;
  ps) "${COMPOSE[@]}" ps "$@" ;;
  logs) "${COMPOSE[@]}" logs --tail=200 "$@" ;;
  config) "${COMPOSE[@]}" config "$@" ;;
  smoke) MOSAID_ENV_FILE="$MOSAID_ENV_FILE" "$HERE/scripts/smoke.sh" ;;
  backup) "${COMPOSE[@]}" run --rm -T ops /srv/deploy/backup.sh ;;
  check-backup) "${COMPOSE[@]}" run --rm -T ops /srv/deploy/check-backup.sh ;;
  purge-drive) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/purge-drive.ts "$@" ;;
  purge-demo-requests) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/purge-demo-requests.ts "$@" ;;
  import-notices) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/import-notices.ts "$@" ;;
  send-notifications) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/send-notifications.ts "$@" ;;
  alert) "${COMPOSE[@]}" run --rm -T ops /srv/deploy/alert.sh "${*:-Mosaid alert}" ;;
  drill) MOSAID_ENV_FILE="$MOSAID_ENV_FILE" "$HERE/scripts/restore-drill.sh" "$@" ;;
  seed-demo) "${COMPOSE[@]}" run --rm -T migrate node_modules/.bin/tsx src/cli/seed-demo.ts ;;
  *)
    sed -n '2,17p' "$0"
    [[ "$cmd" == help ]] || exit 1
    ;;
esac
