#!/usr/bin/env bash
# deploy/admin-login.sql + deploy/admin-password.sql on a real Postgres 16 (local image, nothing published),
# the way deploy/mosaid.sh admin-login feeds them (password on psql's standard input). The server runs with
# log_statement=all and log_min_error_statement=error, so any statement text would reach its log.
# Checks (QA STOP 4 S4-5 / S4-7): erp_admin made with the password, member of app_staff only, NOINHERIT;
# a failing run (CREATE again; ALTER of a missing role) leaves no password in the server log; --rotate
# (admin-password.sql) changes the password; a failed create leaves no erp_admin behind.
#   bash deploy/test/admin-login-sql.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
DEPLOY="$(cd "$HERE/.." && { pwd -W 2>/dev/null || pwd; })"
IMG="${PG_IMAGE_TEST:-$(sed -n 's/^ARG PG_IMAGE=//p' "$DEPLOY/api.Dockerfile")}"
C=mosaid-adminlogin-test
docker image inspect "$IMG" >/dev/null 2>&1 || { echo "image $IMG missing" >&2; exit 2; }
docker rm -f "$C" >/dev/null 2>&1 || true
trap 'docker rm -f "$C" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$C" -e POSTGRES_PASSWORD=unused -e POSTGRES_DB=erp "$IMG" \
  -c log_statement=all -c log_min_error_statement=error >/dev/null
for _ in $(seq 1 60); do docker exec "$C" pg_isready -U postgres -d erp -q 2>/dev/null && break; sleep 1; done
sleep 2
psql() { docker exec -i "$C" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d erp "$@"; }
feed() { # feed <password> <sql file>: exactly what mosaid.sh admin-login sends
  { printf '\\set admin_password %s\n' "'$1'"; cat "$2"; } | psql -f -
}
FAIL=0
ok() { echo "  ok    $*"; }
ko() { echo "  FAIL  $*"; FAIL=1; }
q() { docker exec "$C" psql -X -tA -U postgres -d erp -c "$1"; }
# Over the container's own address, not loopback: the image trusts loopback without a password.
login_as() { docker exec -e PGPASSWORD="$2" "$C" sh -c 'psql -X -tA -h "$(hostname -i | cut -d" " -f1)" -U "$0" -d erp -c "select current_user"' "$1" 2>/dev/null || true; }

psql -c "CREATE ROLE erp_migrator LOGIN BYPASSRLS PASSWORD 'unused-migrator'" >/dev/null
P1="FirstSecretAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA1"
P2="RotatedSecretBBBBBBBBBBBBBBBBBBBBBBBBBBBBB2"
P3="NeverLoggedCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC3"

# a create that fails AFTER the role statement (missing erp_migrator in a fresh database) leaves nothing
docker exec "$C" psql -X -q -U postgres -c 'CREATE DATABASE other' >/dev/null
if { printf '\\set admin_password %s\n' "'$P3'"; sed 's/erp_migrator/erp_missing_login/' "$DEPLOY/admin-login.sql"; } \
     | docker exec -i "$C" psql -X -q -v ON_ERROR_STOP=1 -U postgres -d other -f - >/dev/null 2>&1; then
  ko "a failing create was expected"
else
  [[ -z "$(q "SELECT 1 FROM pg_roles WHERE rolname='erp_admin'")" ]] && ok "failed create: no erp_admin left behind (one transaction)" || ko "failed create left erp_admin"
fi

feed "$P1" "$DEPLOY/admin-login.sql" >/dev/null
[[ "$(q "SELECT rolinherit, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin FROM pg_roles WHERE rolname='erp_admin'")" == "f|f|f|f|t" ]] \
  && ok "erp_admin: LOGIN NOINHERIT NOBYPASSRLS NOCREATEROLE NOCREATEDB" || ko "erp_admin attributes"
[[ "$(q "SELECT string_agg(b.rolname, ',') FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member JOIN pg_roles b ON b.oid=m.roleid WHERE r.rolname='erp_admin'")" == app_staff ]] \
  && ok "erp_admin is a member of app_staff only" || ko "erp_admin memberships"
[[ "$(login_as erp_admin "$P1")" == erp_admin ]] && ok "erp_admin logs in with the password" || ko "erp_admin login with P1"

# failures that would print the statement (CREATE again; ALTER of a missing role)
if feed "$P3" "$DEPLOY/admin-login.sql" >/dev/null 2>&1; then ko "second create should fail"; else ok "second create fails (role exists)"; fi
psql -c "DROP ROLE IF EXISTS ghost" >/dev/null
if { printf '\\set admin_password %s\n' "'$P3'"; sed 's/erp_admin/ghost/' "$DEPLOY/admin-password.sql"; } | psql -f - >/dev/null 2>&1; then
  ko "ALTER of a missing role should fail"
else
  ok "ALTER ROLE of a missing role fails"
fi

feed "$P2" "$DEPLOY/admin-password.sql" >/dev/null
[[ "$(login_as erp_admin "$P2")" == erp_admin ]] && ok "rotate: the new password works" || ko "rotate: new password"
[[ -z "$(login_as erp_admin "$P1")" ]] && ok "rotate: the old password no longer works" || ko "rotate: old password still works"

# control: the same server DOES log a password statement without the SETs (so the checks below mean something)
P0="ControlSecretDDDDDDDDDDDDDDDDDDDDDDDDDDDDD0"
psql -c "ALTER ROLE ghost2 PASSWORD '$P0'" >/dev/null 2>&1 || true
sleep 1
logs="$(docker logs "$C" 2>&1)"
[[ "$logs" == *"$P0"* ]] && ok "control: without the SETs the server logs the password statement" || ko "control: logging not active, test meaningless"
for p in "$P1" "$P2" "$P3"; do
  [[ "$logs" != *"$p"* ]] && ok "password ${p:0:11}... not in the Postgres log" || ko "password ${p:0:11}... FOUND in the Postgres log"
done
echo "$logs" | grep -q 'ERROR:  role "erp_admin" already exists' && ok "(the log does record the errors, without statement text)" || ko "expected error line missing from the log"

if [[ $FAIL -ne 0 ]]; then echo "ADMIN LOGIN SQL TESTS FAILED"; exit 1; fi
echo "ADMIN LOGIN SQL TESTS OK"
