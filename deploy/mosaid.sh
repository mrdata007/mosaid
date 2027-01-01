#!/usr/bin/env bash
# One entry point for the server (A11). Reads the secrets from MOSAID_ENV_FILE (default
# /etc/mosaid/mosaid.env, outside git, chmod 600).
#   deploy/mosaid.sh up        build the images, run the migrations (erp_migrator), start everything
#   deploy/mosaid.sh restart   restart without rebuilding
#   deploy/mosaid.sh roles     create the missing NOLOGIN roles (deploy/roles.sql); `up` and `restart` do it first
#   deploy/mosaid.sh stop      stop the containers (data volumes are kept)
#   deploy/mosaid.sh ps|logs [service]
#   deploy/mosaid.sh smoke     check the live site from this machine (deploy/scripts/smoke.sh), and that database JIT is off
#   deploy/mosaid.sh backup    nightly backup (database dump + Drive copy -> backup box)
#   deploy/mosaid.sh n8n-backup   encrypted copy of n8n's data volume only (also part of `backup`; n8n is paused a few seconds)
#   deploy/mosaid.sh n8n-check-walls   from inside n8n: what it must NOT reach (real ports, the host, metadata) and the internet control
#   deploy/mosaid.sh n8n-firewall apply|check|remove   host rules for n8n's network (deploy/scripts/n8n-firewall.sh; root)
#   deploy/mosaid.sh n8n-restore <latest|n8n-<stamp>.tar.age> --yes   put a copy back into n8n's volume (n8n must be stopped);
#                              needs AGE_IDENTITY_FILE (Ali's private backup key file). docs/deploy/n8n.md
#   deploy/mosaid.sh check-backup  dead-man check: alert when the last good backup is too old
#   deploy/mosaid.sh issue-register publish|heartbeat|target|progress|seal|resume  off-site numbered series
#   deploy/mosaid.sh check-issue-register  independently check publisher timer and last verified transfer
#   deploy/mosaid.sh purge-drive [--dry-run]  nightly Drive purge (keeping periods, 0101)
#   deploy/mosaid.sh purge-demo-requests [--dry-run]  nightly purge of demo requests older than 12 months (0192)
#   deploy/mosaid.sh purge-oauth [--days N]  daily purge of dead AI connector rows (requests, codes, tokens, unused clients; 0098)
#   deploy/mosaid.sh whatsapp-status [--failed-ids]  counts of WhatsApp pending/failed media rows by status/error, or failed IDs only (zero PII; 1585)
#   deploy/mosaid.sh whatsapp-requeue [--id <msg_id> | --all]  requeue failed WhatsApp media rows (never infected_file; 1585)
#   deploy/mosaid.sh purge-whatsapp-failed [--days 30] [--dry-run]  purge failed WhatsApp media rows older than N days (1585)
#   deploy/mosaid.sh calc-market [--days N]  weekly refresh of the Base de prix Mosaid (anonymous aggregates, 5 companies at least)
#   deploy/mosaid.sh import-notices [--resume]  nightly public notice import (0135; needs DATABASE_NOTICE_URL)
#   deploy/mosaid.sh notice-reader [--status|--dry-run]  the shared notice reader of the tender agent (0696; needs
#                                 DATABASE_NOTICE_READER_URL + NOTICE_READER_ANTHROPIC_KEY); runs in its OWN compose
#                                 service `notice-reader` (only those two variables + TZ, no volume, no admin URL)
#   deploy/mosaid.sh notice-reader-switch --on|--off [--model M] [--arabic on|off]  the reader's switch (admin login, in ops)
#   deploy/mosaid.sh finance-agent [--status|--kind letter|alerts|both|--limit N]  the finance agent, once (nightly letter + alerts, no AI);
#                                 own compose service `finance-agent` (API login + FINANCE_AGENT + TZ); non-zero exit on failure
#   deploy/mosaid.sh finance-agent-switch on|off|status  enable / disable the timer mosaid-finance-agent.timer (02:50 Casablanca, after the backup; needs root)
#   deploy/mosaid.sh tz-check  pre-deploy: Node (api image) and Python (procurement image) know Casablanca = UTC+0 (2026-09-20)
#   deploy/mosaid.sh billing-mails [--dry-run [--day YYYY-MM-DD]]  the daily billing e-mails (trial, renewal, overdue, grace; 1455)
#   deploy/mosaid.sh lifecycle-send [--dry-run]  post the lifecycle e-mail events (and demo leads) waiting in the outbox to n8n (1457; every 5 min)
#   deploy/mosaid.sh guide-leads-sync [--dry-run]  retry the Brevo double opt-in of the guide 2027 leads not yet sent, newest first, then delete leads older than 24 months (1610; every 15 min)
#   deploy/mosaid.sh guide-leads-status  counts of the guide 2027 leads (sent, waiting, given up, Brevo calls today; no address)
#   deploy/mosaid.sh guide-leads-requeue  re-arm the guide 2027 leads given up after the Brevo retries (after fixing Brevo)
#   deploy/mosaid.sh guide-leads-purge [--months 24] [--dry-run]  the 24-month retention rule by hand
#   deploy/mosaid.sh funnel-attribution [--days 30]  counts-only lead & signup attribution by offer/plan and UTM (1619; zero PII)
#   deploy/mosaid.sh send-notifications [--dry-run]  the automatic e-mails (2026-11-20; needs DATABASE_MAILER_URL)
#   deploy/mosaid.sh create-company [args] / issue-credentials [args]  the credential CLIs (api/src/cli), in ops, with PIN_PEPPER
#   deploy/mosaid.sh clone-company <source uuid> "<new name>" / delete-test-company <test uuid>
#   deploy/mosaid.sh health-beat  disk free % of / and of the backup folder -> admin dashboard (every 15 min)
#   deploy/mosaid.sh admin-login  once, before the migration 0205: the admin dashboard's database login
#                                 erp_admin (deploy/admin-login.sql, as the db superuser); nothing when it exists
#   deploy/mosaid.sh admin-login --rotate  existing erp_admin gets the env file's ERP_ADMIN_PASSWORD
#                                 (deploy/admin-password.sql); then: deploy/mosaid.sh restart
#   deploy/mosaid.sh staff create --email <e-mail> --name "<name>" --role admin   a staff account of the
#                                 admin dashboard; also: staff reset --email <e-mail> (forgotten password),
#                                 staff disable|enable --email <e-mail> --reason "<why>"
#   deploy/mosaid.sh alert <text>  send an alert (systemd OnFailure uses it)
#   deploy/mosaid.sh appdown   one app-down probe (host side; mosaid-appdown.timer every 2 min): healthz of the app and
#                              API names; alert after 2 failures in a row, one per incident, a recovery message after
#   deploy/mosaid.sh test-alert backup|appdown  force ONE alert of that kind (marked [TEST]); no real outage, no state change
#   deploy/mosaid.sh rollback --list | [--dry-run] <image tag>  run the previous images (tags prev-*, made by `up`) on the
#                              CURRENT database: backup first, no migration, same smoke as deploy (docs/reviews/rollback-drill-template.md)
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
  # --timeout: when db's settings changed, compose replaces the running container. Give the old one time to stop cleanly:
  # after Docker's own default (seconds) it is killed, and the new one has to recover from the WAL first.
  "${COMPOSE[@]}" up -d --wait --timeout 60 db
  # On a FRESH volume the healthcheck already passes on initdb's temporary server (socket only),
  # which then shuts down. Wait for the real one: it listens on TCP.
  local n=0
  until "${COMPOSE[@]}" exec -T db pg_isready -h 127.0.0.1 -U postgres -d erp -q; do
    n=$((n + 1)); [[ $n -lt 60 ]] || { echo "ERROR: the database did not become ready" >&2; return 1; }
    sleep 2
  done
  echo "roles: applying deploy/roles.sql as the database superuser"
  "${COMPOSE[@]}" exec -T db psql -X -q -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 -f - < "${MOSAID_ROLES_SQL:-$HERE/roles.sql}"     || { echo "ERROR: deploy/roles.sql failed (see the message above); the migrations were NOT started" >&2; return 1; }
  if "${COMPOSE[@]}" exec -T db sh -c 'test -n "$ERP_PROCUREMENT_PASSWORD"'; then
    "${COMPOSE[@]}" exec -T db psql -X -q -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 -f - < "$HERE/procurement-reader-login.sql"
  fi
  if "${COMPOSE[@]}" exec -T db sh -c 'test -n "$ERP_PORTAL_PASSWORD"'; then
    "${COMPOSE[@]}" exec -T db sh -c 'psql -X -q -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 -v portal_password="$ERP_PORTAL_PASSWORD" -f -' < "$HERE/portal-login.sql"
  fi
}
# Jobs and commands never start, stop or replace the database (docker-compose.prod.yml, `ops`: why). They only wait for it, 90 s
# at most: `ensure_roles` may be replacing it right now (up to 60 s to stop). Then they run anyway and report their own failure.
wait_db() {
  local n=0
  until "${COMPOSE[@]}" exec -T db pg_isready -h 127.0.0.1 -U postgres -d erp -q </dev/null >/dev/null 2>&1; do
    n=$((n + 1)); [[ $n -lt 45 ]] || { echo "warning: the database has not answered for 90 s (deploy/mosaid.sh ps)" >&2; return 0; }
    sleep 2
  done
}
# The network shared with COMPAK (docs/deploy/compak.md) is external for both apps. Without it compose refuses to start
# all of Mosaid, so an empty one is made when it is missing (internal: no way out to the internet through it).
ensure_compak_network() {
  docker network inspect compak_front >/dev/null 2>&1 && return 0
  echo "network compak_front was missing: creating it (empty; COMPAK joins it when it starts)"
  docker network create --internal compak_front >/dev/null || docker network inspect compak_front >/dev/null
}
# roles, then the migrations + everything else. When the stack does not come up, show why (the
# `migrate` one-shot's own error is what the operator needs, not compose's one-line summary).
start_stack() {
  ensure_compak_network
  ensure_roles
  if ! "${COMPOSE[@]}" up -d --wait; then
    echo "ERROR: the stack did not start. State, then the last lines of the migration and the API:" >&2
    "${COMPOSE[@]}" ps -a >&2 || true
    echo "---- migrate (migrations as erp_migrator) ----" >&2
    "${COMPOSE[@]}" logs --no-log-prefix --tail=40 migrate >&2 || true
    echo "---- api ----" >&2
    "${COMPOSE[@]}" logs --no-log-prefix --tail=15 api >&2 || true
    echo "---- admin-api (no erp_admin login? deploy/mosaid.sh admin-login) ----" >&2
    "${COMPOSE[@]}" logs --no-log-prefix --tail=15 admin-api >&2 || true
    return 1
  fi
}

# Database JIT must be off (docker-compose.prod.yml, `command` of db: why). Asked as the API's own login, so a setting put on
# the database or on that login is seen too. Skipped only where there is no database container at all; a stopped one fails.
check_jit() {
  local jit
  if [[ -z "$("${COMPOSE[@]}" ps -a -q db 2>/dev/null)" ]]; then
    echo "  skip  database JIT: no database container on this machine"
    return 0
  fi
  # Only the answer (stdout) is compared: compose may print warnings on stderr, which go to the log as they are.
  jit="$("${COMPOSE[@]}" exec -T db psql -X -tA -h 127.0.0.1 -U erp_api -d erp -c 'SHOW jit' | tr -d '\r')" || true
  if [[ "$jit" == off ]]; then echo "  ok    database JIT is off for the API's login"; return 0; fi
  echo "  FAIL  database JIT is [${jit:-no answer, see the error}] for the API's login, want off: sales orders take seconds to open"
  return 1
}

# 0206: each server job leaves a heartbeat in the database (staff.record_heartbeat, migration login)
# for the admin dashboard's health page (the dashboard shows it, never runs a job). A beat never
# changes the job's own result: if it cannot be written, a warning and nothing else. Values passed
# as psql variables (quoted by psql), never pasted into the SQL.
beat() {
  local job="$1" ok="$2" detail="$3"
  local sql="SELECT staff.record_heartbeat(:'job', :'ok'::boolean, :'detail');"
  "${COMPOSE[@]}" run --rm -T ops sh -c \
    'job="$1"; ok="$2"; detail="$3"
     # 1481: enrich successful backup heartbeat with dump size & sha256 from /backup/last-meta (numbers + hex only).
     if [ "$job" = backup ] && [ "$ok" = true ] && [ "$detail" = "exit=0" ] && [ -r /backup/last-meta ]; then
       meta="$(tr -d "\r\n" < /backup/last-meta 2>/dev/null || true)"
       if printf "%s" "$meta" | grep -Eq "^size=[0-9]{1,18} sha256=[0-9a-fA-F]{64}$"; then
         detail="exit=0 $meta"
       fi
     fi
     psql -X -q -v ON_ERROR_STOP=1 --no-password -d "$DATABASE_ADMIN_URL" -v job="$job" -v ok="$ok" -v detail="$detail" -f -' \
    beat "$job" "$ok" "$detail" <<<"$sql" >/dev/null \
    || echo "warning: heartbeat not recorded for $job" >&2
}

# Runs a job, records its heartbeat (exit code only), and keeps the job's exit status. A dry run
# (--dry-run) leaves no beat: it changed nothing.
with_beat() {
  local job="$1"
  shift
  local rc=0
  "$@" || rc=$?
  local a
  for a in "$@"; do [[ "$a" == --dry-run ]] && return "$rc"; done
  if [[ $rc -eq 0 ]]; then beat "$job" true "exit=0"; else beat "$job" false "exit=$rc"; fi
  return "$rc"
}

# Free space in percent of the file system holding $1, or "unknown".
free_pct() {
  local v
  v="$(df -P "$1" 2>/dev/null | awk 'NR==2 { c = $(NF-1); sub("%", "", c); print 100 - c }')" || true
  [[ "$v" =~ ^[0-9]+$ ]] && echo "$v" || echo unknown
}

# Rollback support (gate 10). `up` keeps the images it is about to replace as prev-<UTC stamp> (api, web, ops),
# the 5 newest only; an identical image is not tagged twice. Migrations are never rolled back.
IMAGE_NAMES=(mosaid-api mosaid-web mosaid-ops)
list_prev_tags() { docker image ls mosaid-api --format '{{.Tag}}' 2>/dev/null | grep -E '^prev-' || true; }
snapshot_images() {
  local tag="${MOSAID_IMAGE_TAG:-local}" stamp id i n t
  stamp="prev-$(date -u +%Y%m%dT%H%M%S)"
  id="$(docker image inspect -f '{{.Id}}' "mosaid-api:$tag" 2>/dev/null)" || return 0
  while read -r t; do   # the same image is already kept: nothing to do
    [[ -n "$t" && "$(docker image inspect -f '{{.Id}}' "mosaid-api:$t" 2>/dev/null)" == "$id" ]] && return 0
  done < <(list_prev_tags)
  for i in "${IMAGE_NAMES[@]}"; do docker tag "$i:$tag" "$i:$stamp" 2>/dev/null || true; done
  echo "rollback: kept the running images as $stamp"
  n=0
  while read -r t; do
    n=$((n + 1))
    [[ $n -le 5 ]] || for i in "${IMAGE_NAMES[@]}"; do docker rmi "$i:$t" >/dev/null 2>&1 || true; done
  done < <(list_prev_tags | sort -r)
}

rollback() {
  local dry=0 tag="" i
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --list) echo "tags you can roll back to (newest first):"; list_prev_tags | sort -r; return 0 ;;
      --dry-run) dry=1 ;;
      -*) echo "usage: mosaid.sh rollback --list | [--dry-run] <image tag>" >&2; return 2 ;;
      *) tag="$1" ;;
    esac
    shift
  done
  [[ "$tag" =~ ^[A-Za-z0-9_.-]{1,64}$ ]] || { echo "usage: mosaid.sh rollback --list | [--dry-run] <image tag>" >&2; return 2; }
  [[ "$tag" != "${MOSAID_IMAGE_TAG:-local}" ]] || { echo "refused: $tag is the version running now (no rollback needed)" >&2; return 2; }
  for i in "${IMAGE_NAMES[@]}"; do
    docker image inspect "$i:$tag" >/dev/null 2>&1 || {
      echo "refused: image $i:$tag does not exist on this machine. Available:" >&2; list_prev_tags | sort -r >&2; return 1; }
  done
  echo "rollback plan: backup, then api + admin-api + web on tag $tag against the CURRENT database"
  echo "  (no migration is run or undone; the newer schema stays), then the deploy smoke test."
  [[ $dry -eq 0 ]] || { echo "dry run: nothing changed"; return 0; }
  echo "rollback: 1/3 backup"
  "${COMPOSE[@]}" run --rm -T ops /srv/deploy/backup.sh || { echo "ERROR: backup failed, rollback NOT started" >&2; return 1; }
  echo "rollback: 2/3 starting tag $tag (no migrate)"
  MOSAID_IMAGE_TAG="$tag" "${COMPOSE[@]}" up -d --wait --no-deps --force-recreate api admin-api web || {
    echo "ERROR: the old images did not start. Back to the newest: deploy/mosaid.sh restart" >&2; return 1; }
  echo "rollback: 3/3 smoke test"
  if "${MOSAID_SMOKE_SCRIPT:-$HERE/scripts/smoke.sh}"; then
    echo "ROLLBACK-OK tag=$tag. To go forward again: deploy/mosaid.sh restart"
  else
    echo "ROLLBACK-SMOKE-FAILED tag=$tag. Back to the newest: deploy/mosaid.sh restart" >&2
    return 1
  fi
}

# ---- n8n (docs/deploy/n8n.md) -------------------------------------------------------------------------------
# The ops container sees n8n's data folder read-only. SQLite in WAL mode copied while n8n writes can be torn, so
# n8n is PAUSED (frozen, not stopped: its connections stay) for the few seconds of the encrypted copy, and ALWAYS
# resumed, even if this script is interrupted. The upload happens after, with n8n running.
N8N_COMPOSE=("${COMPOSE[@]}" --profile n8n)
n8n_alert() { "${COMPOSE[@]}" run --rm -T --no-deps ops /srv/deploy/alert.sh "$1" >/dev/null 2>&1 || true; }
# running | paused | exited | ... | "" (no container)
n8n_state() {
  local cid
  cid="$("${N8N_COMPOSE[@]}" ps -q n8n 2>/dev/null | head -n 1)"
  [[ -n "$cid" ]] && docker inspect -f '{{.State.Status}}' "$cid" 2>/dev/null || true
}
# A container that is up, frozen or not (a frozen one is NOT stopped: it must not be restored over).
n8n_running() { [[ "$(n8n_state)" == running || "$(n8n_state)" == paused ]]; }
n8n_snapshot() {
  local image rc=0
  image="$("${N8N_COMPOSE[@]}" config --images 2>/dev/null | grep -m1 '^n8nio/n8n:' || true)"
  # A run killed while n8n was frozen (SIGKILL, OOM, a systemd timeout) cannot run its own trap: resume it first.
  if [[ "$(n8n_state)" == paused ]]; then
    if "${N8N_COMPOSE[@]}" unpause n8n >/dev/null 2>&1; then
      echo "n8n backup: n8n was found PAUSED (an earlier backup was killed): resumed" >&2
      n8n_alert "Mosaid: n8n was found paused on $MOSAID_HOSTNAME (an earlier backup was killed); it was resumed"
    else
      n8n_alert "Mosaid: n8n is PAUSED on $MOSAID_HOSTNAME and could not be resumed (docker compose unpause n8n)"
      return 1
    fi
  fi
  if [[ "$(n8n_state)" == running ]]; then
    (
      trap '"${N8N_COMPOSE[@]}" unpause n8n >/dev/null 2>&1 || "${COMPOSE[@]}" run --rm -T --no-deps ops /srv/deploy/alert.sh "Mosaid: n8n could not be resumed after its backup on $MOSAID_HOSTNAME (docker compose unpause n8n)" || true' EXIT
      trap 'exit 1' TERM INT HUP
      "${N8N_COMPOSE[@]}" pause n8n >/dev/null || { echo "n8n backup: could not pause n8n, no copy made" >&2; exit 1; }
      # 5 minutes at most while n8n is frozen (the copy itself takes seconds); a hang unfreezes it through the trap.
      timeout -k 10 300 "${COMPOSE[@]}" run --rm -T --no-deps -e "N8N_IMAGE=$image" ops /srv/deploy/n8n-backup.sh snapshot
    ) || rc=$?
  else
    "${COMPOSE[@]}" run --rm -T --no-deps -e "N8N_IMAGE=$image" ops /srv/deploy/n8n-backup.sh snapshot || rc=$?
  fi
  return $rc
}
n8n_backup() {
  n8n_snapshot || return $?
  "${COMPOSE[@]}" run --rm -T --no-deps ops /srv/deploy/n8n-backup.sh ship
}
# `backup` = n8n's copy (its failure alerts and fails the job, but never skips the database backup) + the database / Drive backup.
backup_all() {
  local rc=0
  n8n_backup || { echo "n8n backup FAILED (the database and Drive backup still runs)" >&2; rc=1; }
  "${COMPOSE[@]}" run --rm -T ops /srv/deploy/backup.sh || rc=$?
  return $rc
}
# What n8n can and cannot reach, tried from INSIDE its container (docs/deploy/n8n.md): the real ports of the services it
# must not see, the host (its network gateway) on SSH / Postgres / the web ports, the metadata address; and, as a control,
# the internet on 443. Every "must not" line has to say UNREACHABLE; the control has to say REACHABLE.
n8n_check_walls() {
  n8n_running || { echo "n8n is not running" >&2; return 1; }
  "${N8N_COMPOSE[@]}" exec -T n8n node -e '
    const net = require("node:net"), fs = require("node:fs");
    const gwHex = (fs.readFileSync("/proc/net/route", "utf8").split("\n").map((l) => l.split("\t")).find((c) => c[1] === "00000000") || [])[2];
    const gw = gwHex ? gwHex.match(/../g).reverse().map((h) => parseInt(h, 16)).join(".") : null;
    const tryc = (host, port) => new Promise((ok) => {
      const s = net.connect({ host, port, timeout: 3000 });
      s.on("connect", () => { s.destroy(); ok(true); }).on("error", () => ok(false)).on("timeout", () => { s.destroy(); ok(false); });
    });
    const must_not = [["db", 5432], ["api", 8080], ["admin-api", 8081], ["admin-api-edge", 8081], ["web", 5432], ["ops", 22], ["procurement-intelligence", 8000]];
    if (gw) for (const p of [22, 25, 5432, 8080, 8081, 80, 443]) must_not.push([gw, p]);
    must_not.push(["169.254.169.254", 80], ["10.0.0.1", 80], ["192.168.0.1", 80]);
    (async () => {
      let bad = 0;
      if (!gw) { console.log("FAIL could not read the default gateway"); bad++; }
      for (const [h, p] of must_not) {
        const up = await tryc(h, p);
        console.log((up ? "FAIL " : "ok   ") + h + ":" + p + (up ? " REACHABLE" : " UNREACHABLE"));
        if (up) bad++;
      }
      const ctl = await tryc("one.one.one.one", 443);
      console.log((ctl ? "ok   " : "FAIL ") + "control: the internet, one.one.one.one:443 " + (ctl ? "REACHABLE" : "UNREACHABLE (egress broken)"));
      if (!ctl) bad++;
      process.exit(bad ? 1 : 0);
    })();'
}
n8n_restore() {
  local which="${1:-}" confirm="${2:-}" ident
  [[ -n "$which" && "$confirm" == --yes ]] || { echo "usage: mosaid.sh n8n-restore <latest|n8n-<stamp>.tar.age> --yes  (n8n stopped; AGE_IDENTITY_FILE = the private backup key)" >&2; return 2; }
  [[ -n "${AGE_IDENTITY_FILE:-}" && -r "$AGE_IDENTITY_FILE" ]] || { echo "set AGE_IDENTITY_FILE to Ali's private backup key file" >&2; return 2; }
  if n8n_running; then echo "refused: n8n is running. Stop it first: docker compose -p $PROJECT --env-file $MOSAID_ENV_FILE -f $HERE/docker-compose.prod.yml --profile n8n stop n8n" >&2; return 1; fi
  echo "n8n-restore: 1/2 safety copy of what is in the volume now"
  n8n_snapshot || { echo "ERROR: the safety copy failed, nothing was restored" >&2; return 1; }
  ident="$(cat "$AGE_IDENTITY_FILE")"
  echo "n8n-restore: 2/2 restoring $which (the volume is emptied first)"
  AGE_IDENTITY="$ident" "${COMPOSE[@]}" run --rm -T --no-deps -e AGE_IDENTITY -e N8N_RESTORE_WIPE=1 \
    -v "${PROJECT}_n8n_data:/restore" ops /srv/deploy/n8n-backup.sh restore "$which" /restore
  echo "n8n-restore: now start n8n on the image named in the .info next to the copy (docs/deploy/n8n.md, Restore)"
}

cmd="${1:-help}"
shift || true
case "$cmd" in
  backup|health-beat|purge-*|whatsapp-*|calc-market|import-notices|notice-reader|notice-reader-switch|finance-agent|billing-mails) wait_db ;;
  lifecycle-send|send-notifications|staff|create-company|seed-trade|seed-demo|clone-company|delete-test-company|issue-credentials) wait_db ;;
esac
case "$cmd" in
  up)
    snapshot_images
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
  smoke)
    rc=0
    MOSAID_ENV_FILE="$MOSAID_ENV_FILE" "${MOSAID_SMOKE_SCRIPT:-$HERE/scripts/smoke.sh}" || rc=$?
    check_jit || rc=1   # last: the deploy log keeps only the end of this output (`smoke | tail -25`)
    exit "$rc"
    ;;
  backup) with_beat backup backup_all ;;
  n8n-backup) n8n_backup ;;
  n8n-firewall) "$HERE/scripts/n8n-firewall.sh" "$@" ;;
  n8n-check-walls) n8n_check_walls ;;
  n8n-restore) n8n_restore "$@" ;;
  check-backup) with_beat backup_check "${COMPOSE[@]}" run --rm -T ops /srv/deploy/check-backup.sh ;;
  issue-register)
    register_tty=(-T)
    if [[ "${1:-}" == resume && -t 0 && -t 1 ]]; then
      # Interactive restore previews can ask for consent. Scripts must use --confirm.
      register_tty=()
    fi
    "${COMPOSE[@]}" run --rm "${register_tty[@]}" --no-deps -e "MOSAID_OPS_PROJECT=$PROJECT" -e MOSAID_ALLOW_DRILL_SEAL_SOURCE ops /srv/deploy/issue-register.sh "$@"
    ;;
  check-issue-register)
    timer=stopped
    if systemctl is-active --quiet mosaid-issue-register.timer; then timer=active; fi
    "${COMPOSE[@]}" run --rm -T --no-deps -e "MOSAID_OPS_PROJECT=$PROJECT" ops /srv/deploy/issue-register-health.sh check "$timer"
    ;;
  purge-drive) with_beat purge_drive "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/purge-drive.ts "$@" ;;
  purge-demo-requests) with_beat purge_demo_requests "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/purge-demo-requests.ts "$@" ;;
  # No with_beat here: the heartbeat table only knows the jobs of its CHECK list (0761). A failure exits non-zero and the
  # unit's OnFailure=mosaid-alert@ sends the phone alert, as for the backup.
  purge-oauth) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/purge-oauth.ts "$@" ;;
  whatsapp-status) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/whatsapp-queue.ts status "$@" ;;
  whatsapp-requeue) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/whatsapp-queue.ts requeue "$@" ;;
  purge-whatsapp-failed) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/whatsapp-queue.ts purge "$@" ;;
  calc-market) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/calc-market.ts "$@" ;;
  import-notices) with_beat import_notices "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/import-notices.ts "$@" ;;
  # its own service: the reader's container never sees the env file's other secrets (Fable review B-2)
  notice-reader) with_beat notice_reader "${COMPOSE[@]}" --profile notice-reader run --rm -T notice-reader "$@" ;;
  notice-reader-switch) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/notice-reader-switch.ts "$@" ;;
  finance-agent) with_beat finance_agent "${COMPOSE[@]}" --profile finance-agent run --rm -T finance-agent "$@" ;;
  finance-agent-switch)
    case "${1:-}" in
      on) systemctl enable --now mosaid-finance-agent.timer >/dev/null && echo "finance-agent timer: on" ;;
      off) systemctl disable --now mosaid-finance-agent.timer >/dev/null && echo "finance-agent timer: off" ;;
      status)
        echo "enabled: $(systemctl is-enabled mosaid-finance-agent.timer 2>/dev/null || true)"
        echo "active: $(systemctl is-active mosaid-finance-agent.timer 2>/dev/null || true)"
        systemctl list-timers mosaid-finance-agent.timer --no-pager 2>/dev/null || true ;;
      *) echo "usage: mosaid.sh finance-agent-switch on|off|status" >&2; exit 2 ;;
    esac ;;
  # pre-deploy (tender agent R12): the built images know Casablanca = UTC+0 since 2026-09-20 (same checks as CI)
  tz-check)
    "${COMPOSE[@]}" --profile notice-reader run --rm -T --entrypoint node notice-reader -e       "const p=new Intl.DateTimeFormat('en-US',{timeZone:'Africa/Casablanca',timeZoneName:'longOffset'}).formatToParts(new Date('2026-12-01T12:00:00Z')).find(x=>x.type==='timeZoneName').value; if(p!=='GMT'&&p!=='GMT+00:00'){console.error('refused: Node '+p);process.exit(1)} console.log('ok: Node tz '+process.versions.tz)"
    "${COMPOSE[@]}" --profile procurement run --rm -T --no-deps --entrypoint python procurement-intelligence -m timecheck ;;
  health-beat)
    # / of this server, and the folder of the backups volume (named volume <project>_backups).
    min="${HEALTH_MIN_FREE_PCT:-10}"
    root_free="$(free_pct /)"
    backup_dir="$(docker volume inspect -f '{{ .Mountpoint }}' "${PROJECT}_backups" 2>/dev/null || true)"
    backup_free="$( [[ -n "$backup_dir" ]] && free_pct "$backup_dir" || echo unknown)"
    ok=true
    for v in "$root_free" "$backup_free"; do
      if [[ ! "$v" =~ ^[0-9]+$ ]] || (( v < min )); then ok=false; fi
    done
    beat health_beat "$ok" "root_free=${root_free}% backup_free=${backup_free}%"
    echo "health-beat: root_free=${root_free}% backup_free=${backup_free}% ok=${ok}"
    ;;
  admin-login)
    # The admin dashboard needs the login erp_admin, which erp_migrator cannot create (no CREATEROLE);
    # without it admin-api cannot start. Run as the db container's superuser over its local socket (no password); the
    # password of erp_admin comes from ERP_ADMIN_PASSWORD in the env file and reaches psql on its
    # standard input, never on a command line or in a container's environment.
    pw="$(grep -E '^ERP_ADMIN_PASSWORD=' "$MOSAID_ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//')"
    if [[ ! "$pw" =~ ^[A-Za-z0-9_-]{24,}$ ]]; then
      echo "admin-login: ERP_ADMIN_PASSWORD missing in $MOSAID_ENV_FILE, or not 24+ characters of A-Z a-z 0-9 _ - (it goes in a URL; deploy/install.sh makes one)" >&2
      exit 1
    fi
    # ensure_roles: waits for the REAL server (TCP; on a fresh volume the first healthy one is initdb's
    # temporary server) and creates app_staff + erp_migrator's ADMIN OPTION first.
    ensure_roles
    have="$("${COMPOSE[@]}" exec -T db psql -X -tA -U postgres -d erp -c "SELECT 1 FROM pg_roles WHERE rolname = 'erp_admin'")"
    # The SQL files log no statement text: the password never reaches the Postgres log (QA STOP 4 S4-5).
    sql=""
    if [[ "$have" != 1 ]]; then
      sql="$HERE/admin-login.sql"; done_msg="erp_admin created (member of app_staff only)"
    elif [[ "${1:-}" == --rotate ]]; then
      sql="$HERE/admin-password.sql"; done_msg="erp_admin password changed; now: deploy/mosaid.sh restart"
    else
      echo "admin-login: erp_admin already exists (nothing changed). ERP_ADMIN_PASSWORD changed in the env file? deploy/mosaid.sh admin-login --rotate"
    fi
    if [[ -n "$sql" ]]; then
      { printf '\\set admin_password %s\n' "'$pw'"; cat "$sql"; } \
        | "${COMPOSE[@]}" exec -T db psql -X -q -v ON_ERROR_STOP=1 -U postgres -d erp -f -
      echo "admin-login: $done_msg"
    fi
    ;;
  staff) "${COMPOSE[@]}" run --rm -T --no-deps migrate node_modules/.bin/tsx src/cli/staff.ts "$@" ;;
  # Like calc-market: no heartbeat row (the CHECK list of 0761 does not know it); a failure exits non-zero and OnFailure= alerts.
  billing-mails) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/send-billing-mails.ts "$@" ;;
  lifecycle-send) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/send-lifecycle-events.ts "$@" ;;
  guide-leads-sync) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/guide-leads-sync.ts sync "$@" ;;
  guide-leads-status) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/guide-leads-sync.ts status "$@" ;;
  guide-leads-requeue) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/guide-leads-sync.ts requeue "$@" ;;
  guide-leads-purge) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/guide-leads-sync.ts purge "$@" ;;
  funnel-attribution) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/guide-leads-sync.ts funnel "$@" ;;
  send-notifications) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/send-notifications.ts "$@" ;;
  create-company) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/create-company.ts "$@" ;;
  seed-trade) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/seed-trades/index.ts "$@" ;;
  clone-company|delete-test-company) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/clone-company.ts "$cmd" "$@" ;;
  issue-credentials) "${COMPOSE[@]}" run --rm -T -w /srv/api ops node_modules/.bin/tsx src/cli/issue-credentials.ts "$@" ;;
  alert) "${COMPOSE[@]}" run --rm -T ops /srv/deploy/alert.sh "${*:-Mosaid alert}" ;;
  appdown) "$HERE/scripts/appdown-probe.sh" "$@" ;;
  rollback) rollback "$@" ;;
  test-alert)
    case "${1:-}" in
      # the real dead-man check's stale branch, forced; changes no backup file and records no heartbeat
      backup) "${COMPOSE[@]}" run --rm -T -e MOSAID_TEST_ALERT=1 ops /srv/deploy/check-backup.sh || true ;;
      appdown) "$HERE/scripts/appdown-probe.sh" --test ;;
      *) echo "usage: mosaid.sh test-alert backup|appdown" >&2; exit 2 ;;
    esac ;;
  drill) MOSAID_ENV_FILE="$MOSAID_ENV_FILE" "$HERE/scripts/restore-drill.sh" "$@" ;;
  seed-demo) "${COMPOSE[@]}" run --rm -T --no-deps migrate node_modules/.bin/tsx src/cli/seed-demo.ts ;;
  *)
    sed -n '2,/^set -euo/p' "$0" | sed '$d'
    [[ "$cmd" == help ]] || exit 1
    ;;
esac
