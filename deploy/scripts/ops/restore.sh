#!/usr/bin/env bash
# Restore from the backup box into an EMPTY database (A11 restore drill; also the real disaster
# recovery). Runs inside the `ops` container of a SEPARATE compose project (deploy/scripts/
# restore-drill.sh starts it), so the live database is never touched. Steps:
#   1. paired manifest's dump (or RESTORE_DUMP=<file name>) and its sha256; older copies use newest
#   2. age decrypts with AGE_IDENTITY (Ali's private key, passed in the environment for this run only)
#      through pg_restore and psql as erp_migrator. The plain dump never touches a disk.
#   3. row counts per table: restored database == COPY rows inside the dump
#   4. Drive copy from the box -> drive-restore into /data/files (each file decrypted and checked
#      against its sha256 with the master key)
#   5. checksum: the restored `files` table (id + sha256) == the restored Drive files
# Exit code 0 only when every step passed. Prints names and counts only.
set -euo pipefail

: "${DATABASE_ADMIN_URL:?}" "${BACKUP_REMOTE:?set BACKUP_REMOTE (where the backups are)}"
: "${AGE_IDENTITY:?pass AGE_IDENTITY (the private backup key) for this run}"
DB_ONLY="${RESTORE_DB_ONLY:-0}"
case "$DB_ONLY" in
  0) : "${FILES_MASTER_KEY:?set FILES_MASTER_KEY (copy kept by Ali)}" ;;
  1) ;;
  *) echo "RESTORE_DB_ONLY must be 0 or 1" >&2; exit 1 ;;
esac
log() { printf '%s restore: %s\n' "$(date -u +%FT%TZ)" "$*"; }
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -At -d "$DATABASE_ADMIN_URL")
umask 077
mkdir -p /backup/restore
WORK="$(mktemp -d /backup/restore/run-XXXXXXXX)"
trap 'rm -rf -- "$WORK"' EXIT
identity() { printf '%s\n' "$AGE_IDENTITY"; }

# ---- 0. never over a database that has data -----------------------------------------------------
tables="$("${PSQL[@]}" -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
if [[ "$tables" != "0" ]]; then
  log "REFUSED: the target database already has $tables tables (restore only into an empty one)"
  exit 3
fi

# ---- 1. pin an exact manifest and fetch the selected dump ---------------------------------------
mkdir -p "$WORK/drive"
manifest="$WORK/drive/manifest.json"
dump_remote="$BACKUP_REMOTE/db"
manifest_dump() {
  node -e '
    const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (m.version !== 1 || !Array.isArray(m.files)) process.exit(1);
    const name = m.databaseDump;
    if (name === undefined) process.exit(0);
    if (typeof name !== "string" || !/^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$/.test(name)) process.exit(1);
    process.stdout.write(name);
  ' "$1"
}
verify_archive_manifest() {
  local archive="$1" selected_manifest="$2" paths="$3" omitted="$4" status
  if age --decrypt --identity <(identity) "$archive" \
    | (
      pg_status=0
      pg_restore --data-only --table=files --table=company_file_keys --table=face_placeholders --table=test_companies -f - || pg_status=$?
      # A selective pg_restore can finish before the end. Let age authenticate the entire archive.
      drain_status=0
      cat >/dev/null || drain_status=$?
      if (( pg_status != 0 )); then exit "$pg_status"; fi
      exit "$drain_status"
    ) \
    | node /srv/deploy/verify-drive-manifest.mjs "$selected_manifest" "$paths" "$omitted"; then
    :
  else
    status=("${PIPESTATUS[@]}")
    log "no matching Drive manifest for $(basename "$archive") (age=${status[0]}, pg_restore=${status[1]}, verifier=${status[2]})"
    return 1
  fi
}

if [[ "$DB_ONLY" == 1 ]]; then
  source /srv/deploy/restore-db-only.sh
  select_db_only_target
  select_earlier_drive
  reserve_recovery_run
else
name="${RESTORE_DUMP:-}"
dated=false
if [[ -n "$name" ]]; then
  [[ "$name" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || { log "invalid RESTORE_DUMP name"; exit 1; }
  if rclone copyto "$dump_remote/paired/$name.manifest.json" "$manifest" --ignore-times --quiet; then
    dated=true
  else
    rc=$?
    # Only an absent object permits fallback to a predated manifest.
    if [[ "$rc" != 3 && "$rc" != 4 ]]; then
      log "could not fetch dated Drive manifest for $name"
      exit 1
    fi
  fi
fi
if [[ "$dated" == false ]]; then
  if ! rclone copyto "$BACKUP_REMOTE/drive/manifest.json" "$manifest" --ignore-times --quiet; then
    log "FAILED: could not fetch the latest Drive manifest from the backup box"
    exit 1
  fi
fi
paired="$(manifest_dump "$manifest")" || { log "invalid Drive manifest"; exit 1; }
if [[ "$dated" == true && "$paired" != "$name" ]] || [[ -n "$paired" && -n "$name" && "$paired" != "$name" ]]; then
  log "no matching Drive manifest for $name"
  exit 1
fi
name="${name:-$paired}"
if [[ -n "$paired" ]]; then
  dump_remote="$dump_remote/paired"
elif [[ -z "$name" ]]; then
  name="$(rclone lsf "$dump_remote" --files-only --max-depth 1 --include 'mosaid-*.dump.age' | LC_ALL=C sort | tail -n 1)"
fi
[[ "$name" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || { log "no valid dump name found"; exit 1; }
rclone copy "$dump_remote" "$WORK" --include "$name" --include "$name.sha256" --quiet
# Bind the checksum to this exact basename. Never let the sidecar select another file.
expected="$(cat "$WORK/$name.sha256")"
if [[ ! "$expected" =~ ^[a-f0-9]{64}\ \  || "${expected:66}" != "$name" ]]; then
  log "invalid dump checksum for $name"
  exit 1
fi
(cd "$WORK" && sha256sum --quiet -c "$name.sha256")
log "dump $name fetched, sha256 ok ($(stat -c %s "$WORK/$name") bytes)"

# Check the manifest against the archive before touching the target.
verify_archive_manifest "$WORK/$name" "$manifest" "$WORK/blob-paths" "$WORK/omitted-ids"
mkdir -p "$WORK/drive/files"
if [[ -s "$WORK/blob-paths" ]]; then
  rclone copy "$BACKUP_REMOTE/drive/files" "$WORK/drive/files" --files-from-raw "$WORK/blob-paths" --quiet
fi
(cd /srv/api && node_modules/.bin/tsx src/cli/drive-restore.ts --from "$WORK/drive" --verify-only)

fi

# Bind recovery to the actual operations project and the verified archive, not to target.json.
restore_project="${MOSAID_OPS_PROJECT:?missing restore project}"
restore_purpose="${MOSAID_RESTORE_PURPOSE:-recovery}"
if [[ ! "$restore_project" =~ ^[a-z0-9][a-z0-9_-]{0,79}$ ||
      ( "$restore_purpose" != recovery && "$restore_purpose" != drill ) ||
      ( "$restore_project" == mosaid && "$restore_purpose" == drill ) ]]; then
  log "invalid restore project or purpose"
  exit 1
fi
stamp="${name#mosaid-}"
dump_at="${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z"

# ---- 2. decrypt + restore -----------------------------------------------------------------------
# This empty, private schema persists across an interrupted restore and across migrations.
# Older archives get the historical numbering guards in the same transaction as their rows.
"${PSQL[@]}" -c 'CREATE SCHEMA IF NOT EXISTS numbering_recovery_hold'
log "numbering hold enabled on the restore target"
# Use psql to keep the guards and the restored schema in the same transaction. A failed
# decrypt, dump reader or guard install cannot reach COMMIT or expose an unguarded old schema.
{
  printf 'BEGIN;\n'
  if age --decrypt --identity <(identity) "$WORK/$name" \
    | pg_restore --exit-on-error --file=-; then
    cat <<'SQL'
SELECT EXISTS (SELECT 1 FROM public.schema_migrations WHERE version = '1266') AS numbering_guard_installed \gset
\if :numbering_guard_installed
\else
SQL
    cat /srv/db/migrations/1266_recovery_numbering_hold.sql || exit 1
    cat <<'SQL'

\endif
CREATE TABLE numbering_recovery_hold.context (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  dump_at timestamptz NOT NULL,
  project text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('drill', 'recovery'))
);
REVOKE ALL ON TABLE numbering_recovery_hold.context FROM PUBLIC;
INSERT INTO numbering_recovery_hold.context (dump_at, project, purpose)
VALUES (:'dump_at'::timestamptz, :'restore_project', :'restore_purpose');
COMMIT;
SQL
  else
    exit 1
  fi
} | "${PSQL[0]}" -v dump_at="$dump_at" -v restore_project="$restore_project" -v restore_purpose="$restore_purpose" "${PSQL[@]:1}"
if [[ -n "${ISSUE_REGISTER_HEALTH_DIR:-}" ]]; then
  /srv/deploy/issue-register-health.sh held
fi
log "database restored as erp_migrator"
log "Numbering remains on hold. After migrating the target and verifying the recovery evidence, run deploy/mosaid.sh issue-register resume."

# ---- 3. row counts: dump vs restored ------------------------------------------------------------
age --decrypt --identity <(identity) "$WORK/$name" | pg_restore --data-only -f - \
  | awk '/^COPY /{t=$2; n=0; inside=1; next} inside && /^\\\.$/{print t, n; inside=0; next} inside{n++}' \
  | sort > "$WORK/counts.dump"
: > "$WORK/counts.db"
while read -r t _; do
  printf '%s %s\n' "$t" "$("${PSQL[@]}" -c "SELECT count(*) FROM ONLY $t")" >> "$WORK/counts.db"
done < "$WORK/counts.dump"
sort -o "$WORK/counts.db" "$WORK/counts.db"
if ! diff -u "$WORK/counts.dump" "$WORK/counts.db"; then
  log "FAILED: row counts differ between the dump and the restored database"
  exit 1
fi
rows=$(awk '{s+=$2} END {print s+0}' "$WORK/counts.dump")
log "row counts match: $(wc -l < "$WORK/counts.dump") tables, $rows rows"
log "last migration: $("${PSQL[@]}" -c "SELECT max(version) FROM schema_migrations")"

if [[ "$DB_ONLY" == 1 ]]; then
  restore_db_only_files
  log "DB-ONLY RESTORE OK (see Drive warnings and recovery report)"
  exit 0
fi

# ---- 4. Drive files -----------------------------------------------------------------------------
out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-restore.ts --from "$WORK/drive" --files-dir /data/files)"
log "$out"
files_sum="${out##*checksum }"

# ---- 5. checksum: database file rows == restored files ------------------------------------------
# Same text as drive-restore's checksum: "<id> <sha256>\n" per file, ids in byte order.
db_sum="$("${PSQL[@]}" -c "SELECT id::text || ' ' || sha256 FROM public.files ORDER BY id::text COLLATE \"C\"" \
  | awk 'FILENAME==ARGV[1] { omit[$1]=1; next } !($1 in omit)' "$WORK/omitted-ids" - \
  | sha256sum | cut -d' ' -f1)"
if [[ "$db_sum" != "$files_sum" ]]; then
  log "FAILED: the files table and the restored Drive files differ (db $db_sum, files $files_sum)"
  exit 1
fi
log "checksum ok: files table == restored files ($db_sum)"
rm -f "$WORK/$name"
log "RESTORE OK"
