#!/usr/bin/env bash
# One entry point for the server (A11). Reads the secrets from MOSAID_ENV_FILE (default
# /etc/mosaid/mosaid.env, outside git, chmod 600).
#   deploy/mosaid.sh up        build the images, run the migrations (erp_migrator), start everything
#   deploy/mosaid.sh restart   restart without rebuilding
#   deploy/mosaid.sh roles     create the missing NOLOGIN roles (deploy/roles.sql); `up` and `restart` do it first
#   deploy/mosaid.sh stop      stop the containers (data volumes are kept)
#   deploy/mosaid.sh ps|logs [service]
#   deploy/mosaid.sh smoke     check the live site from this machine (deploy/scripts/smoke.sh)
#   deploy/mosaid.sh backup    nightly backup (database dump + Drive copy -> backup box)
#   deploy/mosaid.sh check-backup  dead-man check: alert when the last good backup is too old
#   deploy/mosaid.sh purge-drive [--dry-run]  nightly Drive purge (keeping periods, 0101)
#   deploy/mosaid.sh purge-demo-requests [--dry-run]  nightly purge of demo requests older than 12 months (0192)
#   deploy/mosaid.sh import-notices [--resume]  nightly public notice import (0135; needs DATABASE_NOTICE_URL)
#   deploy/mosaid.sh send-notifications [--dry-run]  the automatic e-mails (2026-11-20; needs DATABASE_MAILER_URL)
#   deploy/mosaid.sh create-company [args] / issue-credentials [args]  the credential CLIs (api/src/cli), in ops, with PIN_PEPPER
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

# The NOLOGIN roles (deploy/roles.sql) as the superuser, through the db container, BEFORE the
# migrations: erp_migrator has no CREATEROLE, so a migration that needs a new role would fail on an
# existing database. Idempotent; no password, no LOGIN role. The file goes in on stdin, so it works
# without recreating the running db container.
ensure_roles() {
  "${COMPOSE[@]}" up -d --wait db
  # On a FRESH volume the healthcheck already passes on initdb's temporary server (socket only),
  # which then shuts down. Wait for the real one: it listens on TCP.
  local n=0
  until "${COMPOSE[@]}" exec -T db pg_isready -h 127.0.0.1 -U postgres -d erp -q; do
    n=$((n + 1)); [[ $n -lt 60 ]] || { echo "ERROR: the database did not become ready" >&2; return 1; }
    sleep 2
  done
  echo "roles: applying deploy/roles.sql as the database superuser"
  "${COMPOSE[@]}" exec -T db psql -X -q -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 -f - < "${MOSAID_ROLES_SQL:-$HERE/roles.sql}"     || { echo "ERROR: deploy/roles.sql failed (see the message above); the migrations were NOT started" >&2; return 1; }
}
# roles, then the migrations + everything else. When the stack does not come up, show why (the
# `migrate` one-shot's own error is what the operator needs, not compose's one-line summary).
start_stack() {
  ensure_roles
  if ! "${COMPOSE[@]}" up -d --wait; then
    echo "ERROR: the stack did not start. State, then the last lines of the migration and the API:" >&2
    "${COMPOSE[@]}" ps -a >&2 || true
    echo "---- migrate (migrations as erp_migrator) ----" >&2
    "${COMPOSE[@]}" logs --no-log-prefix --tail=40 migrate >&2 || true
    echo "---- api ----" >&2
    "${COMPOSE[@]}" logs --no-log-prefix --tail=15 api >&2 || true
    return 1
  fi
}

cmd="${1:-help}"
shift || true
case "$cmd" in
  up)
    "${COMPOSE[@]}" --profile ops build
    start_stack
    "${COMPOSE[@]}" logs --no-log-prefix migrate | tail -n 3
    ;;
  restart) start_stack ;;
  roles) ensure_roles ;;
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
  create-company) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/create-company.ts "$@" ;;
  issue-credentials) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/issue-credentials.ts "$@" ;;
  alert) "${COMPOSE[@]}" run --rm -T ops /srv/deploy/alert.sh "${*:-Mosaid alert}" ;;
  drill) MOSAID_ENV_FILE="$MOSAID_ENV_FILE" "$HERE/scripts/restore-drill.sh" "$@" ;;
  seed-demo) "${COMPOSE[@]}" run --rm -T migrate node_modules/.bin/tsx src/cli/seed-demo.ts ;;
  *)
    sed -n '2,19p' "$0"
    [[ "$cmd" == help ]] || exit 1
    ;;
esac
