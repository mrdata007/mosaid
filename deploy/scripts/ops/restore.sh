#!/usr/bin/env bash
# Restore from the backup box into an EMPTY database (A11 restore drill; also the real disaster
# recovery). Runs inside the `ops` container of a SEPARATE compose project (deploy/scripts/
# restore-drill.sh starts it), so the live database is never touched. Steps:
#   1. paired manifest's dump (or RESTORE_DUMP=<file name>) and its sha256; older copies use newest
#   2. age decrypts with AGE_IDENTITY (Ali's private key, passed in the environment for this run only)
#      straight into pg_restore as erp_migrator (no superuser). The plain dump never touches a disk.
#   3. row counts per table: restored database == COPY rows inside the dump
#   4. Drive copy from the box -> drive-restore into /data/files (each file decrypted and checked
#      against its sha256 with the master key)
#   5. checksum: the restored `files` table (id + sha256) == the restored Drive files
# Exit code 0 only when every step passed. Prints names and counts only.
set -euo pipefail

: "${DATABASE_ADMIN_URL:?}" "${BACKUP_REMOTE:?set BACKUP_REMOTE (where the backups are)}"
: "${AGE_IDENTITY:?pass AGE_IDENTITY (the private backup key) for this run}"
: "${FILES_MASTER_KEY:?set FILES_MASTER_KEY (copy kept by Ali)}"
log() { printf '%s restore: %s\n' "$(date -u +%FT%TZ)" "$*"; }
PSQL=(psql -X -q -v ON_ERROR_STOP=1 -At -d "$DATABASE_ADMIN_URL")
umask 077
WORK=/backup/restore
mkdir -p "$WORK"
identity() { printf '%s\n' "$AGE_IDENTITY"; }

# ---- 0. never over a database that has data -----------------------------------------------------
tables="$("${PSQL[@]}" -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')")"
if [[ "$tables" != "0" ]]; then
  log "REFUSED: the target database already has $tables tables (restore only into an empty one)"
  exit 3
fi

# ---- 1. pin the latest manifest and fetch the associated dump -----------------------------------
mkdir -p "$WORK/drive"
if ! rclone copyto "$BACKUP_REMOTE/drive/manifest.json" "$WORK/drive/manifest.json" --ignore-times --quiet; then
  log "FAILED: could not fetch the latest Drive manifest from the backup box"
  exit 1
fi
paired="$(node -e '
  const name = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).databaseDump;
  if (name === undefined) process.exit(0);
  if (typeof name !== "string" || !/^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$/.test(name)) process.exit(1);
  process.stdout.write(name);
' "$WORK/drive/manifest.json")" || { log "invalid paired manifest"; exit 1; }
name="${RESTORE_DUMP:-$paired}"
dump_remote="$BACKUP_REMOTE/db"
if [[ -z "$name" ]]; then
  name="$(rclone lsf "$dump_remote" --files-only --include 'mosaid-*.dump.age' | sort | tail -n 1)"
fi
[[ "$name" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]] || { log "no valid dump name found"; exit 1; }
if [[ "$name" == "$paired" ]]; then
  dump_remote="$dump_remote/paired"
elif [[ -n "${RESTORE_DUMP:-}" ]] && rclone lsf "$dump_remote/paired" --files-only --include "$name" 2>/dev/null | grep -Fxq "$name"; then
  dump_remote="$dump_remote/paired"
fi
rclone copy "$dump_remote" "$WORK" --include "$name" --include "$name.sha256" --quiet
(cd "$WORK" && sha256sum --quiet -c "$name.sha256")
log "dump $name fetched, sha256 ok ($(stat -c %s "$WORK/$name") bytes)"

# ---- 2. decrypt + restore -----------------------------------------------------------------------
age --decrypt --identity <(identity) "$WORK/$name" \
  | pg_restore --exit-on-error --single-transaction --no-password -d "$DATABASE_ADMIN_URL"
log "database restored as erp_migrator"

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

# ---- 4. Drive files -----------------------------------------------------------------------------
rclone copy "$BACKUP_REMOTE/drive/files" "$WORK/drive/files" --quiet
out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-restore.ts --from "$WORK/drive" --files-dir /data/files)"
log "$out"
files_sum="${out##*checksum }"

# ---- 5. checksum: database file rows == restored files ------------------------------------------
# Same text as drive-restore's checksum: "<id> <sha256>\n" per file, ids in byte order.
db_sum="$("${PSQL[@]}" -c "SELECT id::text || ' ' || sha256 FROM public.files ORDER BY id::text COLLATE \"C\"" \
  | sha256sum | cut -d' ' -f1)"
if [[ "$db_sum" != "$files_sum" ]]; then
  log "FAILED: the files table and the restored Drive files differ (db $db_sum, files $files_sum)"
  exit 1
fi
log "checksum ok: files table == restored files ($db_sum)"
rm -f "$WORK/$name"
log "RESTORE OK"
