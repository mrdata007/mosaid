#!/usr/bin/env bash
# Full local rehearsal of the deploy (A11), on any machine with Docker. Nothing goes online:
# names are *.mosaid.localhost (Caddy's own local certificates, no Let's Encrypt), free ports
# picked at start (HTTP_PORT / HTTPS_PORT to force) on this machine only, the "backup box" is a local volume.
#   1. generate a throw-away env file + test keys in deploy/.localtest/ (git-ignored)
#   2. build the images, start the stack (migrations as erp_migrator, API as erp_api)
#   2b. update path: the superuser "roles" step creates a new NOLOGIN role added after install
#   3. smoke test through Caddy (login page, headers, /healthz; admin dashboard T29-T31)
#   3a. timer jobs never replace the database, even when the compose file asks for other settings (update in progress)
#   3b. admin dashboard on admin.mosaid.localhost: staff account by the server command, login through Caddy
#   4. demo company + one photo + one Drive file through the real API
#   5. nightly backup job (encrypted dump + Drive copy -> fake box)
#   6. restore exact and DB-only archives, verify Drive and reconcile numbering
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
next_drill_project="$DRILL_PROJECT-next"
export MOSAID_FAKEBOX="${MOSAID_FAKEBOX:-mosaid-localtest-fakebox-$SUFFIX}"
if [[ "$MOSAID_PROJECT" == mosaid || "$DRILL_PROJECT" == mosaid || "$MOSAID_PROJECT" == "$DRILL_PROJECT" || "$MOSAID_PROJECT" == "$next_drill_project" ]]; then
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
NEXT_DRILL_DC=(docker compose -p "$next_drill_project" --env-file "$MOSAID_ENV_FILE" -f "$DEPLOY/docker-compose.prod.yml" -f "$MOSAID_COMPOSE_EXTRA")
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
    "${NEXT_DRILL_DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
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
N8N_DOMAIN=n8n.mosaid.localhost
COMPAK_DOMAIN=app.compak.localhost
N8N_ALLOW_IPS=
N8N_ENCRYPTION_KEY=$(rnd base64url)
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
"$DEPLOY/mosaid.sh" issue-register publish
"${DC[@]}" run --rm -T ops /srv/deploy/issue-register-health.sh check active
SMOKE_RESOLVE=127.0.0.1 SMOKE_INSECURE=1 "$DEPLOY/mosaid.sh" smoke

step "3a. timer jobs after a new version is unpacked, before install.sh has replaced the database"
# The compose file then asks for other database settings than the running container has. `compose run` would apply them there and
# then, with a few seconds to stop, if the job's service depended on db. Only `ensure_roles` (mosaid.sh) may replace it.
printf 'services: { db: { labels: { mosaid.localtest: "other settings" } } }\n' > "$LT/db-changed.yml"
newer() { MOSAID_COMPOSE_EXTRA="$MOSAID_COMPOSE_EXTRA,$LT/db-changed.yml" "$DEPLOY/mosaid.sh" "$@"; }
db_before="$("${DC[@]}" ps -q db)"
db_hash="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$db_before")"
[[ "$("${DC[@]}" config --hash db)" == "db $db_hash" && "$(newer config --hash db)" != "db $db_hash" ]] || { echo "  test setup: the database settings should differ in the newer file only"; exit 1; }
newer health-beat
newer lifecycle-send | grep -F '"live":false'
[[ -n "$(psql_su -c "SELECT 1 FROM staff.ops_heartbeats WHERE job = 'health_beat'")" ]] || { echo "  health-beat did not reach the database"; exit 1; }
[[ "$("${DC[@]}" ps -q db)" == "$db_before" ]] || { echo "  a timer job replaced the running database"; exit 1; }
echo "  both jobs reached the database and left its container alone: ok"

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
# The same file ID has new catalog metadata, but the source disk still has the earlier bytes.
IFS='|' read -r DRIFT_FILE_ID DRIFT_COMPANY_ID DRIFT_SHA < <(psql_su -q -c \
  "SELECT id || '|' || company_id || '|' || sha256 FROM public.files WHERE kind = 'catalog' LIMIT 1")
[[ "$DRIFT_FILE_ID" =~ ^[0-9a-f-]{36}$ && "$DRIFT_COMPANY_ID" =~ ^[0-9a-f-]{36}$ && "$DRIFT_SHA" =~ ^[0-9a-f]{64}$ ]]
changed_sha="$(printf 'later unavailable catalog bytes' | sha256sum | cut -d' ' -f1)"
psql_su -q -c "UPDATE public.files SET sha256='$changed_sha' WHERE id='$DRIFT_FILE_ID'"
export DRIFT_FILE_ID
MISSING_FILE_ID="$(psql_su -q -c "INSERT INTO public.files (id, company_id, kind, mime, bytes, sha256, created_by)
  SELECT gen_random_uuid(), company_id, kind, mime, bytes, sha256, created_by
    FROM public.files WHERE kind = 'catalog' LIMIT 1 RETURNING id")"
[[ "$MISSING_FILE_ID" =~ ^[0-9a-f-]{36}$ ]]
export MISSING_FILE_ID
"${DC[@]}" run --rm -T -e MISSING_FILE_ID -e DRIFT_FILE_ID ops bash -s <<'CHECK'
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
  if (!report.missing.includes(process.env.MISSING_FILE_ID) || !report.mismatch.includes(process.env.DRIFT_FILE_ID)) process.exit(1)' "/backup/db/$name.report.json"
[[ "$(sha256sum /backup/drive/manifest.json /remote/drive/manifest.json)" == "$before" ]]
[[ "$(cat /backup/last-ok)" == "$last_good" ]]
echo "missing Drive file reported, local and off-site database checksums match, prior pair retained"
CHECK

failed_dump="$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" sh -c \
  'find /remote/db/paired -maxdepth 1 -name "*.dump.age" -printf "%f\\n" | sort | tail -n1')"
[[ "$failed_dump" != "$first_dump" && "$failed_dump" != "$second_dump" ]]
# A later valid backup exists but is too new to be a fallback for the failing night.
psql_su -q -c "DELETE FROM public.files WHERE id='$MISSING_FILE_ID'; UPDATE public.files SET sha256='$DRIFT_SHA' WHERE id='$DRIFT_FILE_ID'"
"$DEPLOY/mosaid.sh" backup
last_full="$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" cat /remote/drive/manifest.json | json_field databaseDump)"
[[ "$last_full" > "$failed_dump" ]]

step "5d. off-site register catches up after issuance during an outage"
"$DEPLOY/mosaid.sh" issue-register publish
baseline_revision="$(psql_su -q -c "SELECT app.numbering_register_snapshot()->>'revision'")"
[[ "$baseline_revision" =~ ^[0-9]+$ ]]
if "${DC[@]}" run --rm -T -e BACKUP_REMOTE=box:synthetic-unreachable \
  -e RCLONE_CONFIG_BOX_TYPE=sftp -e RCLONE_CONFIG_BOX_HOST=127.0.0.1 -e RCLONE_CONFIG_BOX_PORT=1 \
  -e RCLONE_CONFIG_BOX_USER=synthetic ops /srv/deploy/issue-register.sh publish; then
  echo "publication unexpectedly succeeded during the simulated outage" >&2; exit 1
fi
# Use the real allocator for a series first used after all backup dumps in this drill.
register_company="$(psql_su -q -c "SELECT company_id FROM public.files WHERE kind = 'catalog' LIMIT 1")"
[[ "$register_company" =~ ^[0-9a-f-]{36}$ ]]
issue_number="SELECT app.next_document_number('$register_company', 'sales_invoice', 2077)"
[[ "$(psql_su -q -c "$issue_number")" == 1 ]]
[[ "$(psql_su -q -c "$issue_number")" == 2 ]]
"$DEPLOY/mosaid.sh" issue-register publish
latest_revision="$(psql_su -q -c "SELECT app.numbering_register_snapshot()->>'revision'")"
[[ "$latest_revision" =~ ^[0-9]+$ && "$latest_revision" -gt "$baseline_revision" ]]

# Save test-only evidence to construct an authenticated stale snapshot after the source stops.
psql_su -q -c "SELECT app.numbering_register_snapshot()" > "$LT/numbering-progress.json"
if "${DC[@]}" run --rm -T ops /srv/deploy/issue-register-health.sh check stopped >"$LT/register-watchdog.log" 2>&1; then
  echo "stopped register timer did not alert" >&2; exit 1
fi
grep -Fq 'the publisher timer is stopped' "$LT/register-watchdog.log"
grep -F 'Off-site source heartbeat verified.' "$LT/register-watchdog.log"
register_health() {
  local service="$1"
  shift
  "$@" exec -T "$service" node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>r.json()).then(h=>{if(!h.ok)process.exit(1);console.log(h.issueRegister.status)})"
}
[[ "$(register_health api "${DC[@]}")" == timer_stopped ]]
"${DC[@]}" run --rm -T ops /srv/deploy/issue-register-health.sh check active
[[ "$(register_health api "${DC[@]}")" == healthy ]]

step "6. restore drill (separate project $DRILL_PROJECT)"
# Release the source project's network. The fresh project can reach only the shared backup box.
"${DC[@]}" --profile ops down
export DRILL_TOKEN DRILL_FILE_ID DRILL_FILE_SHA256
export AGE_IDENTITY_FILE="$LT/backup-key.txt"
RESTORE_DUMP="$first_dump" DRILL_EXPECT_VERSION=1 "$HERE/restore-drill.sh"
RESTORE_DUMP= DRILL_EXPECT_VERSION=2 DRILL_FILE_ID="$later_file" DRILL_FILE_SHA256="$later_sha" \
  "$HERE/restore-drill.sh" | tee "$LT/latest-full-restore.log"
grep -Fq "dump $last_full fetched, sha256 ok" "$LT/latest-full-restore.log"

step "6a. explicit database-only restore with an older verified Drive copy"
if RESTORE_DUMP="$failed_dump" "$HERE/restore-drill.sh"; then
  echo "strict restore should refuse a dump without a matching Drive manifest" >&2
  exit 1
fi
drill_register() { MOSAID_PROJECT="$DRILL_PROJECT" "$DEPLOY/mosaid.sh" issue-register "$@"; }
drill_psql() { "${DRILL_DC[@]}" exec -T db psql -X -qAt -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 "$@"; }
restore_db_only_drill() {
  local log="$LT/db-only-restore.log" report
  RESTORE_DUMP="$failed_dump" RESTORE_DB_ONLY=1 DRILL_KEEP=1 DRILL_EXPECT_VERSION=2 \
    DRILL_FILE_ID="$later_file" DRILL_FILE_SHA256="$later_sha" "$HERE/restore-drill.sh" | tee "$log"
  grep -Fq "selected database $failed_dump; earlier Drive source $second_dump" "$log"
  grep -Fq "WARNING Drive file $MISSING_FILE_ID: missing_from_earlier_backup" "$log"
  grep -Fq "WARNING Drive file $DRIFT_FILE_ID: target_file_changed (earlier recovery copy)" "$log"
  grep -Fq 'checksum ok: installed Drive file subset matches the restored catalog' "$log"
  report="$(sed -n 's|^.*restore: recovery report \(/backup/recovery/.*\/report.json\)$|\1|p' "$log")"
  [[ "$report" == /backup/recovery/"$failed_dump"/run-*/report.json ]]
  db_only_report="$report"
  [[ "$(register_health api "${DRILL_DC[@]}")" == held ]]
  local stamp="${failed_dump#mosaid-}" bound
  bound="${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z"
  [[ "$(drill_psql -c "SELECT project || '|' || purpose || '|' || to_char(dump_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM numbering_recovery_hold.context")" == "$DRILL_PROJECT|drill|$bound" ]]
  [[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")" == t ]]
  if drill_psql -c "$issue_number" >"$LT/db-only-numbering.log" 2>&1; then
    echo "DB-only restore unexpectedly issued a number" >&2
    exit 1
  fi
  grep -Fq 'recovery_numbering_hold' "$LT/db-only-numbering.log"
  grep -Fq 'Numbering remains on hold.' "$log"
  "${DRILL_DC[@]}" run --rm -T ops bash -s -- "$report" "$second_dump" "$DRIFT_COMPANY_ID" "$DRIFT_FILE_ID" "$DRIFT_SHA" "$MISSING_FILE_ID" <<'CHECK'
set -euo pipefail
[[ -f "$1" && ! -e "/data/files/$3/$4" && ! -e "/data/files/$3/$6" ]]
temp="$(mktemp -d)"
trap 'rm -rf -- "$temp"' EXIT
node_modules/.bin/tsx src/cli/drive-backup.ts restore --from "$(dirname "$1")/$2" --file "$4" --to "$temp/file"
got="$(sha256sum "$temp/file" | cut -d' ' -f1)"
[[ "$got" == "$5" ]]
echo "earlier recovery bytes match, neither unknown version is served by the restored API"
CHECK
}
restore_db_only_drill

step "6a.1. fresh off-site register while the source is offline"
target="$(drill_register target)"
[[ "$(drill_register progress <<< "$target")" == "Authenticated off-site progress revision $latest_revision." ]]
proof="$(drill_register target --for-seal)"
# The original running database must never seal for a challenge issued by a drill.
"${DRILL_DC[@]}" --profile ops down
"${DC[@]}" up -d --wait db
if MOSAID_ALLOW_DRILL_SEAL_SOURCE="$MOSAID_PROJECT" "$DEPLOY/mosaid.sh" issue-register seal \
  --source-project "$MOSAID_PROJECT" --restored-project "$next_drill_project" <<< "$proof" >"$LT/drill-seal-name.log" 2>&1; then
  echo "seal accepted a mismatched restored project" >&2; exit 1
fi
grep -Fq 'trusted source and restored project names' "$LT/drill-seal-name.log"
if MOSAID_ALLOW_DRILL_SEAL_SOURCE="$MOSAID_PROJECT" "$DEPLOY/mosaid.sh" issue-register seal \
  --source-project "$MOSAID_PROJECT" --restored-project "$DRILL_PROJECT" <<< "$proof"; then
  echo "a genuine drill challenge fenced the ordinary source" >&2; exit 1
fi
# It still issues normally; publish this post-dump value before losing access to that source.
[[ "$(psql_su -q -c "$issue_number")" == 3 ]]
"$DEPLOY/mosaid.sh" issue-register publish
psql_su -q -c "SELECT app.numbering_register_snapshot()" > "$LT/numbering-progress.json"
"${DC[@]}" --profile ops down
[[ -z "$("${DC[@]}" ps --status running -q db)" ]]
"${DRILL_DC[@]}" up -d --wait api
# A real fresh proof is displayed without releasing the hold if nobody confirms.
if drill_register resume </dev/null >"$LT/register-preview.log" 2>&1; then
  echo "unconfirmed recovery reported success" >&2; exit 1
fi
grep -Fq 'Selected dump UTC ' "$LT/register-preview.log"
grep -Fq 'Register publication UTC ' "$LT/register-preview.log"
grep -Fq 'Recovery was not confirmed.' "$LT/register-preview.log"
[[ "$(register_health api "${DRILL_DC[@]}")" == held ]]
[[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")" == t ]]
if drill_psql -c "$issue_number" >/dev/null 2>&1; then echo 'unconfirmed review allowed issuance' >&2; exit 1; fi
drill_register resume --confirm
[[ "$(drill_psql -c "$issue_number")" == 4 ]]
[[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NULL")" == t ]]
[[ "$(register_health api "${DRILL_DC[@]}")" != held ]]
audit_count() { drill_psql -c 'SELECT count(*) FROM numbering_register.recovery_audit'; }
latest_issued() {
  drill_psql -c "SELECT last_number FROM public.document_counters
    WHERE company_id='$register_company' AND doc_type='sales_invoice' AND year=2077"
}
fresh_audit="$(audit_count)"
drill_register publish
[[ "$(drill_register resume --confirm | tail -n1)" == "Checked recovery evidence already applied. Numbering is available." ]]
[[ "$(audit_count)" == "$fresh_audit" && "$(latest_issued)" == 4 ]]
# This first disaster simulation ends here. Preserve its verified progress out of the
# way so the second test independently restores the same original source lineage.
fresh_path="$(node -e '
  const t=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log(t.lineage+"/"+t.target);
' <<< "$target")"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv \
  "/remote/issued-number-register/v1/$fresh_path" /remote/.first-disposable-recovery-generation
echo "source-offline register resumed at next number"

step "6b. explicit database-only restore from the older unpaired layout"
# Create disposable hours-old aliases of the real archives, rebinding their checksums.
# This exercises the unpaired layout and an hours-long outage without changing any host clock.
legacy_source="$(date -u -d '6 hours ago' +mosaid-%Y%m%dT%H%M%SZ.dump.age)"
legacy_target="$(date -u -d '5 hours ago' +mosaid-%Y%m%dT%H%M%SZ.dump.age)"
docker run --rm -i -v "$MOSAID_FAKEBOX":/remote "$OPS" node - "$second_dump" "$failed_dump" "$legacy_source" "$legacy_target" <<'LEGACY'
const fs = require('node:fs');
const [source, target, earlier, selected] = process.argv.slice(2);
const paired = '/remote/db/paired/';
const manifest = JSON.parse(fs.readFileSync(paired + source + '.manifest.json', 'utf8'));
fs.renameSync('/remote/drive/manifest.json', '/remote/drive/full-before-legacy.json');
for (const [name, alias] of [[source, earlier], [target, selected]]) {
  fs.copyFileSync(paired + name, '/remote/db/' + alias, fs.constants.COPYFILE_EXCL);
  const sha = fs.readFileSync(paired + name + '.sha256', 'utf8').split(' ')[0];
  fs.writeFileSync('/remote/db/' + alias + '.sha256', sha + '  ' + alias + '\n', { flag: 'wx' });
}
delete manifest.databaseDump;
delete manifest.missingTest;
delete manifest.missingPlaceholder;
const stamp = /mosaid-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(earlier);
manifest.createdAt = stamp[1] + '-' + stamp[2] + '-' + stamp[3] + 'T' + stamp[4] + ':' + stamp[5] + ':' + stamp[6] + '.000Z';
for (const file of manifest.files) {
  if (!file.blobVersion) continue;
  const flat = '/remote/drive/files/' + file.companyId + '/' + file.id;
  fs.copyFileSync(flat + '.' + file.blobVersion, flat);
  delete file.blobVersion;
}
fs.writeFileSync('/remote/drive/manifest.json', JSON.stringify(manifest));
LEGACY
second_dump="$legacy_source"
failed_dump="$legacy_target"
restore_db_only_drill

step "6c. stale progress needs checked counters while the original source is offline"
# Hide the current-day pairs while exercising the historical outage so their dates do not
# outrank the signed simulated heartbeat. Keep the original artifacts for the sealed drill.
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  mv /remote/db/paired /remote/db/.paired-before-outage
  mkdir /remote/db/paired
'
[[ -z "$("${DC[@]}" ps --status running -q db)" ]]
target="$(drill_register target)"
assert_drill_hold() {
  [[ "$(drill_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")" == t ]]
  if drill_psql -c "$issue_number" >/dev/null 2>&1; then
    echo "a held target unexpectedly issued a number" >&2
    exit 1
  fi
}
# Preserve the actual fresh register. In the disposable fake box only, re-encrypt the
# authentic source snapshot and its later independent heartbeat to show the post-publication outage.
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv /remote/issued-number-register /remote/.fresh-issued-number-register
if drill_register resume --confirm; then
  echo "missing authenticated register released numbering" >&2; exit 1
fi
assert_drill_hold
node -e '
  const [id,path]=process.argv.slice(1);
  const snapshot=JSON.parse(require("node:fs").readFileSync(path,"utf8"));
  if (!snapshot.series.documents.some(r=>r.company_id===id && r.doc_type==="sales_invoice"
    && r.year===2077 && r.number===3)) process.exit(1);
' "$register_company" "$LT/numbering-progress.json"
seed_source_evidence() {
  "${DRILL_DC[@]}" run --rm -T -e "DRILL_OUTAGE_DUMP=$failed_dump" -e "DRILL_REGISTER_PHASE=$1" ops node_modules/.bin/tsx -e '
  import { rejects } from "node:assert/strict";
  import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
  import { dirname } from "node:path";
  import { publishHeartbeat, publishRegister, registerKey } from "./src/cli/issue-register-transport.ts";
  const dir = path => "/remote/" + path;
  const list = async path => {
    try { return await readdir(dir(path)); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
  };
  const store = {
    read: async path => { try { return await readFile(dir(path)); } catch (error) { if (error.code === "ENOENT") return null; throw error; } },
    publish: async (path, data) => { await mkdir(dirname(dir(path)), {recursive: true}); await writeFile(dir(path), data, {flag:"wx"}); },
    progressFiles: list, generationNames: list,
  };
  async function main() {
    let body = ""; for await (const chunk of process.stdin) body += chunk;
    const snapshot = JSON.parse(body);
    const [, y, m, d, h, min, sec] = /mosaid-(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z/.exec(process.env.DRILL_OUTAGE_DUMP);
    const dumpAt = Date.UTC(+y, +m - 1, +d, +h, +min, +sec);
    const key = registerKey(Buffer.from(process.env.FILES_MASTER_KEY, "base64"));
    if (process.env.DRILL_REGISTER_PHASE === "before-dump") {
      snapshot.observedAt = new Date(dumpAt - 60000).toISOString();
      await publishRegister(store, snapshot, key);
      console.log(snapshot.observedAt);
      return;
    }
    snapshot.observedAt = new Date(dumpAt + 180000).toISOString();
    const {lineage,generation,ancestors} = snapshot;
    await publishRegister(store, snapshot, key);
    const unavailable = new Error("synthetic register publication outage");
    const outageStore = { ...store, async publish(path, bytes) {
      if (path.includes("/progress/")) throw unavailable;
      await store.publish(path, bytes);
    } };
    let lastAlive;
    for (const hour of [1, 2, 3]) {
      lastAlive = new Date(dumpAt + hour * 3600000).toISOString();
      await rejects(publishRegister(outageStore, { ...snapshot, observedAt: lastAlive }, key), error => error === unavailable);
      await publishHeartbeat(outageStore, { version: 1, lineage, generation, ancestors, observedAt: lastAlive }, key);
    }
    console.error("three hourly register publications failed while all three source heartbeats reached the box");
    console.log(snapshot.observedAt + " " + lastAlive);
  }
  main().catch(() => { console.error("could not build synthetic stale register"); process.exitCode = 1; });
' < "$LT/numbering-progress.json"
}

# The original pre-dump hold applies even inside the 15-minute outage allowance.
pre_dump_publish="$(seed_source_evidence before-dump)"
if drill_register resume --confirm >"$LT/pre-dump-register.log" 2>&1; then
  echo "pre-dump register released numbering" >&2; exit 1
fi
grep -Fq "Register publication UTC $pre_dump_publish" "$LT/pre-dump-register.log"
grep -Fxq 'Register gap 60 seconds' "$LT/pre-dump-register.log"
grep -Fxq 'Register publication predates the selected dump. Checked counters are required.' "$LT/pre-dump-register.log"
assert_drill_hold
echo "the register one minute before the dump kept numbering held"

outage_times="$(seed_source_evidence outage)"
read -r published_at last_alive_at <<< "$outage_times"
[[ "$published_at" < "$last_alive_at" ]]

if drill_register resume --confirm >"$LT/register-outage.log" 2>&1; then
  echo "stale authenticated register released numbering" >&2; exit 1
fi
grep -Fq "Register publication UTC $published_at" "$LT/register-outage.log"
grep -Fq "Source last alive UTC $last_alive_at" "$LT/register-outage.log"
grep -Fq "Register gap 10620 seconds" "$LT/register-outage.log"
grep -Fxq 'Register publication trails source activity by more than 15 minutes. Checked counters are required.' "$LT/register-outage.log"
grep -E '^(Selected dump UTC|Register publication UTC|Source last alive UTC|Register gap) ' "$LT/register-outage.log"
assert_drill_hold
# Start with the held database's complete scope list. The fixture's reviewed
# books confirm one newly issued series beyond the dump, so add/update that scope.
drill_register counters-template > "$LT/checked-counters-template.json"
make_checked_counters() {
  node -e '
    const fs=require("node:fs");
    const [company_id,number,template]=process.argv.slice(1);
    const file=JSON.parse(fs.readFileSync(template,"utf8"));
    const same=row=>row.company_id===company_id && row.doc_type==="sales_invoice" && row.year===2077;
    const scope={company_id,doc_type:"sales_invoice",year:2077,number:Number(number)};
    file.series.documents=file.series.documents.filter(row=>!same(row));
    file.series.documents.push(scope);
    file.checkedIssuedDocuments=true;
    file.checkedPhysicalBooks=true;
    console.log(JSON.stringify(file));
  ' "$register_company" "$1" "$LT/checked-counters-template.json"
}
make_checked_counters 2 > "$LT/lower-checked-counters.json"
if drill_register resume --confirm --counters-stdin < "$LT/lower-checked-counters.json" >"$LT/lower-checked-counters.log" 2>&1; then
  echo "checked file lowered an authenticated series" >&2; exit 1
fi
grep -Fq 'Counters file lowers a known issued-number floor.' "$LT/lower-checked-counters.log"
assert_drill_hold
make_checked_counters 8 > "$LT/verified-checked-counters.json"
drill_register resume --confirm --counters-stdin < "$LT/verified-checked-counters.json"
chronology="$(drill_psql -c "SELECT
  to_char(register_published_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') || '|' ||
  to_char(source_last_alive_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
  FROM numbering_register.recovery_audit WHERE family='documents' AND company_id='$register_company'
    AND scope->>'doc_type'='sales_invoice' AND scope->>'year'='2077'")"
[[ "$chronology" == "$published_at|$last_alive_at" ]]
[[ "$(drill_psql -c "$issue_number")" == 9 ]]
echo "checked recovery audited the register observation and the later source heartbeat"

# A fresh restore of the same archive separately proves counters-only recovery.
restore_db_only_drill
drill_register counters-template > "$LT/checked-counters-template.json"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  mv /remote/issued-number-register /remote/.stale-issued-number-register
  [[ ! -e /remote/issued-number-register && -d /remote/.fresh-issued-number-register ]]
'
[[ -z "$("${DC[@]}" ps --status running -q db)" ]]
make_checked_counters 8 > "$LT/verified-checked-counters.json"
drill_register resume --confirm --counters-stdin < "$LT/verified-checked-counters.json"
[[ "$(drill_psql -c "$issue_number")" == 9 ]]
[[ "$(register_health api "${DRILL_DC[@]}")" != held ]]
[[ -z "$("${DC[@]}" ps --status running -q db)" ]]
drill_audit="$(drill_psql -c "SELECT dump_floor || '|' || restart_floor || '|' || gap || '|' || reason
  FROM numbering_register.recovery_audit WHERE family='documents' AND company_id='$register_company'
  AND scope->>'doc_type'='sales_invoice' AND scope->>'year'='2077'")"
[[ "$drill_audit" == '0|8|8|reprise après restauration' ]]
checked_audit="$(audit_count)"
drill_register publish
[[ "$(drill_register resume --confirm --counters-stdin < "$LT/verified-checked-counters.json" | tail -n1)" == \
  "Checked recovery evidence already applied. Numbering is available." ]]
[[ "$(audit_count)" == "$checked_audit" && "$(latest_issued)" == 9 ]]
# Bring back the original authenticated ancestry alongside the new checked generation.
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  cp -arn /remote/.fresh-issued-number-register/. /remote/issued-number-register/
  [[ -d /remote/.stale-issued-number-register ]]
'
echo "source-offline checked maximum resumed at next number"

docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  rmdir /remote/db/paired
  mv /remote/db/.paired-before-outage /remote/db/paired
  mv /remote/drive/full-before-legacy.json /remote/drive/manifest.json
'
[[ "$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" cat /remote/drive/manifest.json | json_field databaseDump)" == "$last_full" ]]

step "6d. optional sealed terminal from a disposable previously restored source"
# Repair only the two synthetic drift rows on this promoted drill so it can make a complete pair.
"${DRILL_DC[@]}" run --rm -T ops bash -s -- "$db_only_report" "$second_dump" "$DRIFT_COMPANY_ID" "$DRIFT_FILE_ID" <<'REPAIR'
set -euo pipefail
node_modules/.bin/tsx src/cli/drive-backup.ts restore --from "$(dirname "$1")/$2" --file "$4" --to "/data/files/$3/$4"
REPAIR
drill_psql -c "DELETE FROM public.files WHERE id='$MISSING_FILE_ID'; UPDATE public.files SET sha256='$DRIFT_SHA' WHERE id='$DRIFT_FILE_ID'"
MOSAID_PROJECT="$DRILL_PROJECT" "$DEPLOY/mosaid.sh" backup
promoted_dump="$(docker run --rm -v "$MOSAID_FAKEBOX":/remote:ro "$OPS" cat /remote/drive/manifest.json | json_field databaseDump)"
[[ "$promoted_dump" > "$last_full" ]]
[[ "$(drill_psql -c "$issue_number")" == 10 ]]
drill_register publish
"${DRILL_DC[@]}" --profile ops down

DRILL_PROJECT="$next_drill_project" RESTORE_DUMP="$promoted_dump" DRILL_KEEP=1 DRILL_EXPECT_VERSION=2 \
  DRILL_FILE_ID="$later_file" DRILL_FILE_SHA256="$later_sha" "$HERE/restore-drill.sh"
next_register() { MOSAID_PROJECT="$next_drill_project" "$DEPLOY/mosaid.sh" issue-register "$@"; }
next_psql() { "${NEXT_DRILL_DC[@]}" exec -T db psql -X -qAt -h 127.0.0.1 -U postgres -d erp -v ON_ERROR_STOP=1 "$@"; }
proof="$(next_register target --for-seal)"
next_target="$(next_register target)"
assert_no_sealed_resume() {
  if next_register resume --confirm --sealed || next_psql -c "$issue_number" >/dev/null 2>&1; then
    echo "the restored target accepted incomplete sealed evidence" >&2; exit 1
  fi
  [[ "$(next_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NOT NULL")" == t ]]
}
assert_no_sealed_resume
"${NEXT_DRILL_DC[@]}" --profile ops down
"${DRILL_DC[@]}" up -d --wait db
seal_disposable() {
  MOSAID_ALLOW_DRILL_SEAL_SOURCE="$DRILL_PROJECT" drill_register seal \
    --source-project "$DRILL_PROJECT" --restored-project "$next_drill_project" <<< "$proof"
}
seal_disposable
seal_disposable # Same immutable terminal after a lost acknowledgement.
if drill_psql -c "$issue_number" >/dev/null 2>&1; then
  echo "retired disposable source accepted a new number" >&2; exit 1
fi
"${DRILL_DC[@]}" --profile ops down
"${NEXT_DRILL_DC[@]}" up -d --wait api

terminal_path="$(node -e 'const x=JSON.parse(require("node:fs").readFileSync(0,"utf8")); console.log("issued-number-register/v1/"+x.lineage+"/"+x.generation+"/terminal/"+x.target+".gcm")' <<< "$next_target")"
retired_path="${terminal_path%/terminal/*}/retired.gcm"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec '
  p="/remote/$1"; mv "$p" "$p.intact"; head -c 20 "$p.intact" > "$p"
' -- "$terminal_path"
assert_no_sealed_resume
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$terminal_path.intact" "/remote/$terminal_path"
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$retired_path" "/remote/$retired_path.intact"
assert_no_sealed_resume
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" bash -ec 'head -c 20 "/remote/$1.intact" > "/remote/$1"' -- "$retired_path"
assert_no_sealed_resume
docker run --rm -v "$MOSAID_FAKEBOX":/remote "$OPS" mv -- "/remote/$retired_path.intact" "/remote/$retired_path"
next_register resume --confirm --sealed
next_register resume --confirm --sealed
[[ "$(next_psql -c "SELECT to_regnamespace('numbering_recovery_hold') IS NULL")" == t ]]
[[ "$(next_psql -c "$issue_number")" == 11 ]]
next_register publish
echo "only the explicitly named disposable source was fenced; its successor issued the next number"


step "LOCAL TEST PASSED"
