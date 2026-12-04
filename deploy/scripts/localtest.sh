#!/usr/bin/env bash
# Full local rehearsal of the deploy (A11), on any machine with Docker. Nothing goes online:
# names are *.mosaid.localhost (Caddy's own local certificates, no Let's Encrypt), free ports
# picked at start (HTTP_PORT / HTTPS_PORT to force) on this machine only, the "backup box" is a local volume.
#   1. generate a throw-away env file + test keys in deploy/.localtest/ (git-ignored)
#   2. build the images, start the stack (migrations as erp_migrator, API as erp_api)
#   2b. update path: the superuser "roles" step creates a new NOLOGIN role added after install
#   3. smoke test through Caddy (login page, headers, /healthz; admin dashboard T29-T31)
#   3b. admin dashboard on admin.mosaid.localhost: staff account by the server command, login through Caddy
#   4. demo company + one photo + one Drive file through the real API
#   5. nightly backup job (encrypted dump + Drive copy -> fake box)
#   6. restore two dated pairs and reconcile numbering against the fenced synthetic source
#   7. remove every container and volume of the test (LOCALTEST_KEEP=1 keeps the stack)
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
DEPLOY="$(cd "$HERE/.." && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
LT="$DEPLOY/.localtest"
# Unique per checkout, so several sessions can run this side by side and one run's cleanup never
# touches another's stack: project, drill project, backup-box volume and ports are all derived from
# the path of this checkout. Overrides: MOSAID_PROJECT, DRILL_PROJECT, MOSAID_FAKEBOX, HTTP_PORT, HTTPS_PORT.
SUFFIX="$(printf '%s' "$DEPLOY" | cksum | awk '{printf "%06x", $1 % 16777216}')"
export MOSAID_PROJECT="${MOSAID_PROJECT:-mosaid-lt-$SUFFIX}"
export MOSAID_ENV_FILE="$LT/test.env"
export MOSAID_COMPOSE_EXTRA="$DEPLOY/test/compose.localtest.yml"
export DRILL_PROJECT="${DRILL_PROJECT:-$MOSAID_PROJECT-drill}"
export MOSAID_FAKEBOX="${MOSAID_FAKEBOX:-mosaid-localtest-fakebox-$SUFFIX}"
if [[ "$MOSAID_PROJECT" == mosaid || "$DRILL_PROJECT" == mosaid || "$MOSAID_PROJECT" == "$DRILL_PROJECT" ]]; then
  echo "the rehearsal needs two separate test projects" >&2
  exit 1
fi
free_port() { node -e "const s=require('net').createServer().listen(0,()=>{console.log(s.address().port);s.close()})"; }
HTTP_PORT="${HTTP_PORT:-$(free_port)}"
HTTPS_PORT="${HTTPS_PORT:-$(free_port)}"
OPS=mosaid-ops:local
others="$(docker compose ls --format json 2>/dev/null | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{console.log(JSON.parse(s).map(p=>p.Name).filter(n=>/^mosaid-lt/.test(n)&&!n.startsWith(process.env.MOSAID_PROJECT)).join(' '))}catch{}})" || true)"
[[ -z "$others" ]] || echo "note: other local test stacks are running ($others); this run uses its own names and ports, theirs are left alone"
step() { printf '\n===== %s\n' "$*"; }
DC=(docker compose -p "$MOSAID_PROJECT" --env-file "$MOSAID_ENV_FILE" -f "$DEPLOY/docker-compose.prod.yml" -f "$MOSAID_COMPOSE_EXTRA")
DRILL_DC=(docker compose -p "$DRILL_PROJECT" --env-file "$MOSAID_ENV_FILE" -f "$DEPLOY/docker-compose.prod.yml" -f "$MOSAID_COMPOSE_EXTRA")
cleanup() {
  local code=$?
  if [[ $code -ne 0 ]]; then
    step "FAILED (exit $code): last API / database log lines"
    "${DC[@]}" logs --no-color --tail=25 api db 2>&1 | grep -v '^\s*$' || true
  fi
  if [[ "${LOCALTEST_KEEP:-0}" != 1 ]]; then
    step "cleanup"
    "${DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
    "${DRILL_DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
    docker volume rm "$MOSAID_FAKEBOX" >/dev/null 2>&1 || true
    rm -rf "$LT"
    echo "test containers, volumes and deploy/.localtest removed"
  fi
}
trap cleanup EXIT

step "1. test env + keys"
umask 077
rm -rf "$LT"; mkdir -p "$LT"
rnd() { node -e "console.log(require('crypto').randomBytes(32).toString('$1'))"; }
cat > "$MOSAID_ENV_FILE" <<EOF
SITE_DOMAIN=mosaid.localhost
APP_DOMAIN=app.mosaid.localhost
API_DOMAIN=api.mosaid.localhost
MCP_DOMAIN=mcp.mosaid.localhost
ADMIN_DOMAIN=admin.mosaid.localhost
PORTAL_DOMAIN=portail.mosaid.localhost
ADMIN_ORIGIN=https://admin.mosaid.localhost:$HTTPS_PORT
ADMIN_ALLOW_IPS=
ACME_EMAIL=localtest@example.invalid
WEB_ORIGINS=https://app.mosaid.localhost:$HTTPS_PORT
HTTP_PORT=$HTTP_PORT
HTTPS_PORT=$HTTPS_PORT
POSTGRES_PASSWORD=$(rnd base64url)
ERP_MIGRATOR_PASSWORD=$(rnd base64url)
ERP_API_PASSWORD=$(rnd base64url)
ERP_ADMIN_PASSWORD=$(rnd base64url)
ERP_PORTAL_PASSWORD=$(rnd base64url)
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
docker volume create "$MOSAID_FAKEBOX" >/dev/null
docker run --rm -u 0 -v "$MOSAID_FAKEBOX":/remote "$OPS" chown 1000:1000 /remote
# What install.sh step 7b does: the admin dashboard's login erp_admin, before the migration 0205.
"$DEPLOY/mosaid.sh" admin-login
"$DEPLOY/mosaid.sh" restart
"$DEPLOY/mosaid.sh" ps

step "2b. update path: a NOLOGIN role added AFTER the first install (deploy/roles.sql step)"
# Simulates a later migration that needs a new role: erp_migrator has no CREATEROLE, so only the
# superuser "roles" step (run by `up` / `restart` before the migrations) can create it.
psql_su() { "${DC[@]}" exec -T db psql -X -At -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 "$@"; }
sed "/FROM unnest(ARRAY\[/s/\]) AS r/, 'app_lt_future']) AS r/; /^SELECT 'GRANT app_owner,/s/ TO erp_migrator/, app_lt_future TO erp_migrator/" "$DEPLOY/roles.sql" > "$LT/roles-future.sql"
grep -q app_lt_future "$LT/roles-future.sql" || { echo "  test setup: roles-future.sql was not built"; exit 1; }
[[ -z "$(psql_su -c "SELECT 1 FROM pg_roles WHERE rolname='app_lt_future'")" ]] || { echo "  role already there: bad start"; exit 1; }
echo "  erp_migrator can create a role itself? (must be no)"
if "${DC[@]}" exec -T -e PGPASSWORD="$(grep '^ERP_MIGRATOR_PASSWORD=' "$MOSAID_ENV_FILE" | cut -d= -f2-)" db psql -X -q -h 127.0.0.1 -U erp_migrator -d erp -c "CREATE ROLE app_lt_nope NOLOGIN" >/dev/null 2>&1; then
  echo "  erp_migrator CAN create roles: the premise of the test is wrong"; exit 1
fi
echo "  no: ok"
for pass in 1 2; do   # twice: the second run must change nothing and not fail
  MOSAID_ROLES_SQL="$LT/roles-future.sql" "$DEPLOY/mosaid.sh" roles
done
got="$(psql_su -c "SELECT rolcanlogin::text || ',' || rolbypassrls::text FROM pg_roles WHERE rolname='app_lt_future'")"
[[ "$got" == "false,false" ]] || { echo "  app_lt_future missing or wrong flags: [$got]"; exit 1; }
adm="$(psql_su -c "SELECT m.admin_option::text FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE r.rolname='app_lt_future' AND u.rolname='erp_migrator'")"
[[ "$adm" == true ]] || { echo "  erp_migrator has no ADMIN OPTION on app_lt_future: [$adm]"; exit 1; }
echo "  new NOLOGIN role created, erp_migrator has ADMIN OPTION, second run harmless: ok"
psql_su -c "REVOKE app_lt_future FROM erp_migrator; DROP ROLE app_lt_future" >/dev/null
"$DEPLOY/mosaid.sh" roles   # the real roles.sql on the migrated stack, as every update does

step "2c. portal update path (deploy/portal-login.sql via mosaid.sh roles)"
pgot="$(psql_su -c "SELECT rolcanlogin::text || ',' || rolbypassrls::text FROM pg_roles WHERE rolname='erp_portal'")"
[[ "$pgot" == "true,false" ]] || { echo "  erp_portal missing or wrong flags: [$pgot]"; exit 1; }
portal_status="$("${DC[@]}" exec -T -e PGPASSWORD="$(grep '^ERP_PORTAL_PASSWORD=' "$MOSAID_ENV_FILE" | cut -d= -f2-)" db \
  psql -X -At -h 127.0.0.1 -U erp_portal -d erp -v ON_ERROR_STOP=1 \
  -c "SET ROLE app_portal; SELECT portal.company_public('xxxxxx')->>'status';" | tail -n 1 | tr -d '\r')"
[[ "$portal_status" == "unavailable" ]] || { echo "  erp_portal SET ROLE app_portal / portal.company_public failed: [$portal_status]"; exit 1; }
echo "  erp_portal exists (login, nobypassrls), SET ROLE app_portal + portal.company_public('xxxxxx') -> $portal_status: ok"

step "3. smoke test through Caddy"
SMOKE_RESOLVE=127.0.0.1 SMOKE_INSECURE=1 "$HERE/smoke.sh"

step "3b. admin dashboard: staff account (server command) + login through Caddy"
sheet="$("$DEPLOY/mosaid.sh" staff create --email localtest@example.invalid --name "Local test" --role admin)"
echo "$sheet" | grep -v 'temporary password' || true
tmp_pw="$(echo "$sheet" | sed -n 's/.*temporary password[^:]*: *//p' | tr -d '\r' | head -n 1)"
[[ -n "$tmp_pw" ]] || { echo "  no temporary password printed"; exit 1; }
A=https://admin.mosaid.localhost:$HTTPS_PORT
login="$(curl -sS -k -m 20 --resolve "admin.mosaid.localhost:$HTTPS_PORT:127.0.0.1" -D - -o /dev/null -w '%{http_code}' \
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
json_field() { node -e 'const v=JSON.parse(require("node:fs").readFileSync(0,"utf8"))[process.argv[1]]; if(typeof v!=="string" || !v) process.exit(1); console.log(v)' "$1"; }
DRILL_TOKEN="$(json_field token <<< "$files")"
DRILL_DOCUMENT_ID="$(json_field documentId <<< "$files")"
DRILL_FILE_ID="$(json_field driveFileId <<< "$files")"
DRILL_FILE_SHA256="$(json_field driveSha256 <<< "$files")"
export DRILL_TOKEN DRILL_DOCUMENT_ID
echo "uploaded: 1 catalog photo + Drive file $DRILL_FILE_ID (sha256 $DRILL_FILE_SHA256)"

step "5. nightly backup job"
"$DEPLOY/mosaid.sh" backup
first_dump="$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" cat /remote/drive/manifest.json | json_field databaseDump)"
[[ "$first_dump" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]]
echo "fake box content:"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" sh -c 'cd /remote && find . -type f | sort | sed "s/^/  /"'
echo "plain text in the box? (must be empty):"
docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" sh -c '
  if grep -rlE "essai de restauration|Atelier|PGDMP" /remote; then exit 1; else rc=$?; fi
  [ "$rc" -eq 1 ] && echo "  none"'

step "5a. dead-man check right after a good backup"
"$DEPLOY/mosaid.sh" check-backup
sleep 2
if "${DC[@]}" run --rm -T -e BACKUP_MAX_AGE_HOURS=0 ops /srv/deploy/check-backup.sh >/dev/null 2>&1; then
  echo "  dead-man check did NOT fire on a stale backup"; exit 1
fi
echo "  dead-man check fires on a stale backup (limit 0 h): ok"

step "5a.2. second dated backup after a new Drive document version"
later="$("${DC[@]}" run --rm -T -e DRILL_TOKEN -e DRILL_DOCUMENT_ID ops node /srv/deploy/seed-files.mjs --next-version)"
later_file="$(json_field driveFileId <<< "$later")"
later_sha="$(json_field driveSha256 <<< "$later")"
[[ "$later_file" != "$DRILL_FILE_ID" && "$later_sha" != "$DRILL_FILE_SHA256" ]]
"$DEPLOY/mosaid.sh" backup
second_dump="$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" cat /remote/drive/manifest.json | json_field databaseDump)"
[[ "$second_dump" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ && "$second_dump" != "$first_dump" ]]

step "5b. a failing backup raises the alert (no backup box set; a local webhook receiver)"
"${DC[@]}" run --rm -T -e BACKUP_REMOTE= -e ALERT_WEBHOOK_URL=http://127.0.0.1:9999/hook ops bash -c '
  node -e "const timeout=setTimeout(()=>process.exit(1),60000);
    const s=require(\"node:http\").createServer((q,r)=>{let b=\"\";q.on(\"data\",d=>b+=d).on(\"end\",()=>{
      if(!JSON.parse(b).text.includes(\"Mosaid backup FAILED\")) process.exit(1);
      console.log(\"  backup failure received by the test webhook\");r.end(\"ok\");s.close();clearTimeout(timeout)
    })}).listen(9999)" &
  receiver=$!
  sleep 1
  /srv/deploy/backup.sh >/dev/null 2>&1; code=$?
  wait "$receiver" || exit 1
  echo "  backup exit code: $code (expected 1)"
  [ "$code" = 1 ]'

step "5c. a missing Drive file still leaves a verifiable database dump on both volumes"
# Add a new catalog row to the synthetic source without putting its file on disk.
MISSING_FILE_ID="$(psql_su -q -c "INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
  SELECT gen_random_uuid(), company_id, kind, mime, bytes, sha256, created_by
    FROM public.files WHERE kind = 'catalog' LIMIT 1 RETURNING id")"
[[ "$MISSING_FILE_ID" =~ ^[0-9a-f-]{36}$ ]]
export MISSING_FILE_ID
"${DC[@]}" run --rm -T -e MISSING_FILE_ID ops bash -s <<'CHECK'
set -euo pipefail
before="$(sha256sum /backup/drive/manifest.json /remote/drive/manifest.json)"
last_good="$(cat /backup/last-ok)"
if /srv/deploy/backup.sh; then
  echo "backup should have reported the missing Drive file" >&2
  exit 1
fi
read -r result stamp _ < /backup/last-status
[[ "$result" == failed && "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]
name="mosaid-$stamp.dump.age"
(cd /backup/db && sha256sum -c "$name.sha256")
(cd /remote/db/paired && sha256sum -c "$name.sha256")
cmp "/backup/db/$name.sha256" "/remote/db/paired/$name.sha256"
[[ ! -e "/backup/db/$name.manifest.json" && ! -e "/remote/db/paired/$name.manifest.json" ]]
node -e 'const report = JSON.parse(require("node:fs").readFileSync(process.argv[1]));
  if (!report.missing.includes(process.env.MISSING_FILE_ID)) process.exit(1)' "/backup/db/$name.report.json"
[[ "$(sha256sum /backup/drive/manifest.json /remote/drive/manifest.json)" == "$before" ]]
[[ "$(cat /backup/last-ok)" == "$last_good" ]]
echo "missing Drive file reported, local and off-site database checksums match, prior pair retained"
CHECK

step "5d. off-site register catches up after issuance during an outage"
"$DEPLOY/mosaid.sh" issue-register publish
baseline_revision="$(psql_su -q -c "SELECT app.numbering_register_snapshot()->>'revision'")"
[[ "$baseline_revision" =~ ^[0-9]+$ ]]
if "${DC[@]}" run --rm -T -e BACKUP_REMOTE=box:synthetic-unreachable \
  -e RCLONE_CONFIG_BOX_TYPE=sftp -e RCLONE_CONFIG_BOX_HOST=127.0.0.1 -e RCLONE_CONFIG_BOX_PORT=1 \
  -e RCLONE_CONFIG_BOX_USER=synthetic ops /srv/deploy/issue-register.sh publish; then
  echo "publication unexpectedly succeeded during the simulated outage" >&2; exit 1
fi
# Use the real allocator for a synthetic series first used after both named dumps.
register_company="$(psql_su -q -c "SELECT company_id FROM public.files WHERE kind = 'catalog' LIMIT 1")"
[[ "$register_company" =~ ^[0-9a-f-]{36}$ ]]
issue_number="SELECT app.next_document_number('$register_company', 'sales_invoice', 2077)"
[[ "$(psql_su -q -c "$issue_number")" == 1 ]]
[[ "$(psql_su -q -c "$issue_number")" == 2 ]]
"$DEPLOY/mosaid.sh" issue-register publish
latest_revision="$(psql_su -q -c "SELECT app.numbering_register_snapshot()->>'revision'")"
[[ "$latest_revision" =~ ^[0-9]+$ && "$latest_revision" -gt "$baseline_revision" ]]

step "6. restore drill (separate project $DRILL_PROJECT)"
# Release the source project's network. The fresh project can reach only the shared backup box.
"${DC[@]}" --profile ops down
export DRILL_TOKEN DRILL_FILE_ID DRILL_FILE_SHA256
export AGE_IDENTITY_FILE="$LT/backup-key.txt"
RESTORE_DUMP="$first_dump" DRILL_EXPECT_VERSION=1 "$HERE/restore-drill.sh"
RESTORE_DUMP= DRILL_KEEP=1 DRILL_EXPECT_VERSION=2 DRILL_FILE_ID="$later_file" DRILL_FILE_SHA256="$later_sha" "$HERE/restore-drill.sh"

step "6a. off-site terminal is required to resume numbering"
drill_register() { MOSAID_PROJECT="$DRILL_PROJECT" "$DEPLOY/mosaid.sh" issue-register "$@"; }
drill_psql() { "${DRILL_DC[@]}" exec -T db psql -X -qAt -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 "$@"; }
target="$(drill_register target)"
[[ "$(drill_register progress <<< "$target")" == "Authenticated off-site progress revision $latest_revision." ]]
assert_drill_numbering_held() {
  if drill_register resume || drill_psql -c "$issue_number" >/dev/null 2>&1; then
    echo "restored numbering unexpectedly became available" >&2; exit 1
  fi
  [[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")" == t ]]
}
assert_drill_numbering_held

"${DRILL_DC[@]}" --profile ops down # Keep the restored volumes while re-opening the original DB alone.
"${DC[@]}" up -d --wait db
"$DEPLOY/mosaid.sh" issue-register seal <<< "$target"
"$DEPLOY/mosaid.sh" issue-register seal <<< "$target" # Retry the exact same immutable terminal.
if psql_su -q -c "$issue_number" >/dev/null 2>&1; then
  echo "retired source accepted a new number" >&2; exit 1
fi
"${DC[@]}" --profile ops down
"${DRILL_DC[@]}" up -d --wait api

terminal_path="$(node -e 'const x=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log(`issued-number-register/v1/${x.lineage}/${x.generation}/terminal/${x.target}.gcm`)' <<< "$target")"
retired_path="${terminal_path%/terminal/*}/retired.gcm"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  p="/remote/$1"; mv "$p" "$p.intact"; head -c 20 "$p.intact" > "$p"
' -- "$terminal_path"
assert_drill_numbering_held
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$terminal_path.intact" "/remote/$terminal_path"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$retired_path" "/remote/$retired_path.intact"
assert_drill_numbering_held
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec 'head -c 20 "/remote/$1.intact" > "/remote/$1"' -- "$retired_path"
assert_drill_numbering_held
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$retired_path.intact" "/remote/$retired_path"
drill_register resume
drill_register resume # Retry after a lost acknowledgement.
[[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NULL")" == t ]]
[[ "$(drill_psql -c "$issue_number")" == 3 ]]
drill_register publish
echo "post-dump numbers were preserved, old source stayed fenced and the restored source issued the next number"

step "LOCAL TEST PASSED"
