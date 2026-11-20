#!/usr/bin/env bash
# Full local rehearsal of the deploy (A11), on any machine with Docker. Nothing goes online:
# names are *.mosaid.localhost (Caddy's own local certificates, no Let's Encrypt), ports 18080 /
# 18443 on this machine only, the "backup box" is a local volume.
#   1. generate a throw-away env file + test keys in deploy/.localtest/ (git-ignored)
#   2. build the images, start the stack (migrations as erp_migrator, API as erp_api)
#   3. smoke test through Caddy (login page, headers, /healthz; admin dashboard T29-T31)
#   3b. admin dashboard on admin.mosaid.localhost: staff account by the server command, login through Caddy
#   4. demo company + one photo + one Drive file through the real API
#   5. nightly backup job (encrypted dump + Drive copy -> fake box)
#   6. restore drill into a separate project, incl. downloading the Drive file from the restored API
#   7. remove every container and volume of the test (LOCALTEST_KEEP=1 keeps the stack)
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
DEPLOY="$(cd "$HERE/.." && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
LT="$DEPLOY/.localtest"
export MOSAID_PROJECT=mosaid-lt
export MOSAID_ENV_FILE="$LT/test.env"
export MOSAID_COMPOSE_EXTRA="$DEPLOY/test/compose.localtest.yml"
export DRILL_PROJECT=mosaid-lt-drill
OPS=mosaid-ops:local
step() { printf '\n===== %s\n' "$*"; }
DC=(docker compose -p "$MOSAID_PROJECT" --env-file "$MOSAID_ENV_FILE" -f "$DEPLOY/docker-compose.prod.yml" -f "$MOSAID_COMPOSE_EXTRA")
cleanup() {
  local code=$?
  if [[ $code -ne 0 ]]; then
    step "FAILED (exit $code): last API / database log lines"
    "${DC[@]}" logs --no-color --tail=25 api db 2>&1 | grep -v '^\s*$' || true
  fi
  if [[ "${LOCALTEST_KEEP:-0}" != 1 ]]; then
    step "cleanup"
    "${DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
    docker volume rm mosaid-localtest-fakebox >/dev/null 2>&1 || true
    rm -rf "$LT"
    echo "test containers, volumes and deploy/.localtest removed"
  fi
}
trap cleanup EXIT

step "1. test env + keys"
rm -rf "$LT"; mkdir -p "$LT"
rnd() { node -e "console.log(require('crypto').randomBytes(32).toString('$1'))"; }
cat > "$MOSAID_ENV_FILE" <<EOF
SITE_DOMAIN=mosaid.localhost
APP_DOMAIN=app.mosaid.localhost
API_DOMAIN=api.mosaid.localhost
MCP_DOMAIN=mcp.mosaid.localhost
ADMIN_DOMAIN=admin.mosaid.localhost
ADMIN_ORIGIN=https://admin.mosaid.localhost:18443
ADMIN_ALLOW_IPS=
ACME_EMAIL=localtest@example.invalid
WEB_ORIGINS=https://app.mosaid.localhost:18443
HTTP_PORT=18080
HTTPS_PORT=18443
POSTGRES_PASSWORD=$(rnd base64url)
ERP_MIGRATOR_PASSWORD=$(rnd base64url)
ERP_API_PASSWORD=$(rnd base64url)
ERP_ADMIN_PASSWORD=$(rnd base64url)
STAFF_PEPPER=$(rnd base64url)
PIN_PEPPER=$(rnd base64url)
FILES_MASTER_KEY=$(rnd base64)
FILES_MASTER_KEY_ID=lt1
BACKUP_REMOTE=/remote
BACKUP_KEEP_LOCAL_DAYS=7
BACKUP_KEEP_REMOTE_DAYS=30
ALERT_WEBHOOK_URL=
ALERT_EMAIL=
MCP_PUBLIC_URL=
LOG_LEVEL=info
EOF
echo "written $MOSAID_ENV_FILE (random secrets, never printed)"

step "2. build images + start the stack"
"${DC[@]}" --profile ops build --quiet
docker run --rm "$OPS" age-keygen > "$LT/backup-key.txt" 2>/dev/null
echo "AGE_RECIPIENT=$(grep -o 'age1[0-9a-z]*' "$LT/backup-key.txt" | head -n 1)" >> "$MOSAID_ENV_FILE"
docker volume create mosaid-localtest-fakebox >/dev/null
docker run --rm -u 0 -v mosaid-localtest-fakebox:/remote "$OPS" chown 1000:1000 /remote
# What install.sh step 7b does: the admin dashboard's login erp_admin, before the migration 0205.
"$DEPLOY/mosaid.sh" admin-login
"$DEPLOY/mosaid.sh" restart
"$DEPLOY/mosaid.sh" ps

step "3. smoke test through Caddy"
SMOKE_RESOLVE=127.0.0.1 SMOKE_INSECURE=1 "$HERE/smoke.sh"

step "3b. admin dashboard: staff account (server command) + login through Caddy"
sheet="$("$DEPLOY/mosaid.sh" staff create --email localtest@example.invalid --name "Local test" --role admin)"
echo "$sheet" | grep -v 'temporary password' || true
tmp_pw="$(echo "$sheet" | sed -n 's/.*temporary password[^:]*: *//p' | tr -d '\r' | head -n 1)"
[[ -n "$tmp_pw" ]] || { echo "  no temporary password printed"; exit 1; }
A=https://admin.mosaid.localhost:18443
login="$(curl -sS -k -m 20 --resolve admin.mosaid.localhost:18443:127.0.0.1 -D - -o /dev/null -w '%{http_code}' \
  -H "origin: $A" -H 'x-mosaid-admin: 1' -H 'content-type: application/json' \
  --data-binary @- "$A/admin/v1/login" <<<"{\"email\":\"localtest@example.invalid\",\"password\":\"$tmp_pw\"}")"
if [[ "$login" == *"__Host-mo_adm="* && "${login: -3}" == 200 ]]; then
  echo "  login through Caddy -> 200 + session cookie: ok"
else
  echo "  login through Caddy failed: $(echo "$login" | head -n 1)"; exit 1
fi

step "4. demo company + files through the API"
seed="$("$DEPLOY/mosaid.sh" seed-demo)"
echo "$seed" | grep -v 'erp-enrol:\|enrol#' || true
code="$(echo "$seed" | grep -o 'erp-enrol:[A-Za-z0-9_-]*' | cut -d: -f2)"
files="$("${DC[@]}" run --rm -T ops node /srv/deploy/seed-files.mjs "$code")"
DRILL_TOKEN="$(echo "$files" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).token))")"
DRILL_FILE_ID="$(echo "$files" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).driveFileId))")"
DRILL_FILE_SHA256="$(echo "$files" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).driveSha256))")"
echo "uploaded: 1 catalog photo + Drive file $DRILL_FILE_ID (sha256 $DRILL_FILE_SHA256)"

step "5. nightly backup job"
"$DEPLOY/mosaid.sh" backup
echo "fake box content:"
docker run --rm -v mosaid-localtest-fakebox:/remote "$OPS" sh -c 'cd /remote && find . -type f | sort | sed "s/^/  /"'
echo "plain text in the box? (must be empty):"
docker run --rm -v mosaid-localtest-fakebox:/remote "$OPS" sh -c 'grep -rl "essai de restauration\|Atelier\|PGDMP" /remote || echo "  none"'

step "5a. dead-man check right after a good backup"
"$DEPLOY/mosaid.sh" check-backup
sleep 2
if "${DC[@]}" run --rm -T -e BACKUP_MAX_AGE_HOURS=0 ops /srv/deploy/check-backup.sh >/dev/null 2>&1; then
  echo "  dead-man check did NOT fire on a stale backup"; exit 1
fi
echo "  dead-man check fires on a stale backup (limit 0 h): ok"

step "5b. a failing backup raises the alert (no backup box set; a local webhook receiver)"
"${DC[@]}" run --rm -T -e BACKUP_REMOTE= -e ALERT_WEBHOOK_URL=http://127.0.0.1:9999/hook ops bash -c '
  node -e "const s=require(\"http\").createServer((q,r)=>{let b=\"\";q.on(\"data\",d=>b+=d).on(\"end\",()=>{console.log(\"  webhook received: \"+b);r.end(\"ok\");s.close()})}).listen(9999);setTimeout(()=>process.exit(1),60000)" &
  sleep 1
  /srv/deploy/backup.sh >/dev/null 2>&1; code=$?
  wait
  echo "  backup exit code: $code (expected 1)"
  [ "$code" = 1 ]'

step "6. restore drill (separate project $DRILL_PROJECT)"
export DRILL_TOKEN DRILL_FILE_ID DRILL_FILE_SHA256
AGE_IDENTITY_FILE="$LT/backup-key.txt" "$HERE/restore-drill.sh"

step "LOCAL TEST PASSED"
