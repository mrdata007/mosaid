#!/usr/bin/env bash
# Exercise the restore transaction against inert commands without a database or remote.
set -euo pipefail
DEPLOY="$(cd "$(dirname "$0")/.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf -- "$fixture"' EXIT
export fixture BACKUP_REMOTE="$fixture/remote"
export DATABASE_ADMIN_URL=fixture AGE_IDENTITY=fixture FILES_MASTER_KEY=fixture RESTORE_DUMP=
export PATH="$fixture/bin:$PATH"
export MOSAID_OPS_PROJECT=fixture-drill MOSAID_RESTORE_PURPOSE=drill
mkdir -p "$fixture/bin" "$fixture/api/node_modules/.bin" "$BACKUP_REMOTE/"{db/paired,drive/files}
name=mosaid-20260101T000000Z.dump.age
printf '{"version":1,"keys":[],"files":[],"databaseDump":"%s"}\n' "$name" > "$BACKUP_REMOTE/drive/manifest.json"
printf 'old archive fixture\n' > "$BACKUP_REMOTE/db/paired/$name"
checksum="$(sha256sum "$BACKUP_REMOTE/db/paired/$name" | cut -d' ' -f1)"
printf '%s  %s\n' "$checksum" "$name" > "$BACKUP_REMOTE/db/paired/$name.sha256"
sed -e "s|/backup/|$fixture/volume/|g" -e "s|/srv/api|$fixture/api|g" \
    -e "s|/srv/deploy/verify-drive-manifest.mjs|$DEPLOY/scripts/ops/verify-drive-manifest.mjs|g" \
    -e "s|/srv/db/migrations|$DEPLOY/../db/migrations|g" \
    "$DEPLOY/scripts/ops/restore.sh" > "$fixture/restore.sh"
cat > "$fixture/bin/rclone" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  copyto) cp "$2" "$3" ;;
  copy)
    if [[ "$2" == "$BACKUP_REMOTE/drive/files" ]]; then mkdir -p "$3"
    else cp "$2/$5" "$2/$7" "$3"; fi ;;
  *) exit 99 ;;
esac
STUB
cat > "$fixture/bin/age" <<'STUB'
#!/usr/bin/env bash
set -eu
cat "$4"
if [[ "${DECRYPT_RESULT:-ok}" == fail && -f "$fixture/hold" ]]; then exit 19; fi
STUB
cat > "$fixture/bin/pg_restore" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  --exit-on-error)
    [[ -f "$fixture/hold" && "$2" == --file=- ]]
    cat >/dev/null
    echo 'CREATE SCHEMA app;'
    # The preceding VAT migration can be present in a historical archive without the guard.
    echo "INSERT INTO public.schema_migrations (version) VALUES ('1265');"
    if [[ "${ARCHIVE_GUARD:-historical}" == newer ]]; then
      echo "INSERT INTO public.schema_migrations (version) VALUES ('1266');"
      echo '-- archive has a later instrument_print_open definition'
    fi ;;
  --data-only)
    cat >/dev/null
    if [[ "$2" == --table=files ]]; then
      printf '%s\n' 'COPY public.files (id, company_id, kind, mime, bytes, sha256, enc, key_id) FROM stdin;' '\.'
    fi ;;
  *) exit 99 ;;
esac
STUB
cat > "$fixture/bin/psql" <<'STUB'
#!/usr/bin/env bash
set -eu
case "${!#}" in
  *pg_tables*) echo 0 ;;
  *'CREATE SCHEMA IF NOT EXISTS numbering_recovery_hold'*) touch "$fixture/hold" ;;
  *'SELECT max(version)'*) echo 1259 ;;
  *'FROM public.files ORDER BY'*) ;;
  fixture)
    [[ "$*" == *"restore_project=fixture-drill"* && "$*" == *"restore_purpose=drill"* ]]
    [[ "$*" =~ dump_at=20[0-9]{2}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z ]]
    [[ -f "$fixture/hold" ]]
    cat > "$fixture/transaction"
    if grep -Fxq 'COMMIT;' "$fixture/transaction"; then
      grep -Fq 'CREATE TABLE numbering_recovery_hold.context' "$fixture/transaction"
      grep -Fq "VALUES (:'dump_at'::timestamptz, :'restore_project', :'restore_purpose')" "$fixture/transaction"
    fi
    if grep -Fxq 'COMMIT;' "$fixture/transaction"; then
      [[ "$(head -n 1 "$fixture/transaction")" == 'BEGIN;' ]]
      grep -Fxq 'CREATE SCHEMA app;' "$fixture/transaction"
      grep -Fq "WHERE version = '1266') AS numbering_guard_installed \\gset" "$fixture/transaction"
      grep -Fxq '\if :numbering_guard_installed' "$fixture/transaction"
      installed=0
      if grep -Fxq "INSERT INTO public.schema_migrations (version) VALUES ('1266');" "$fixture/transaction"; then installed=1; fi
      awk -v installed="$installed" '
        $1 == "\\if" { skip = 1; next }
        $1 == "\\else" { skip = installed; next }
        $1 == "\\endif" { skip = 0; next }
        !skip && /archive has a later instrument_print_open definition|FUNCTION app._require_recovery_numbering_ready\(\)/ { print }
      ' "$fixture/transaction" > "$fixture/effective-guard"
      if [[ "$installed" == 1 ]]; then
        [[ "$(cat "$fixture/effective-guard")" == '-- archive has a later instrument_print_open definition' ]]
      else
        grep -Fq 'FUNCTION app._require_recovery_numbering_ready()' "$fixture/effective-guard"
      fi
      [[ "$(tail -n 1 "$fixture/transaction")" == 'COMMIT;' ]]
      touch "$fixture/committed"
    fi ;;
  *) exit 99 ;;
esac
STUB
cat > "$fixture/api/node_modules/.bin/tsx" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "$4" == --verify-only ]]; then
  [[ ! -e "$fixture/committed" ]]
  exit 0
fi
[[ -f "$fixture/committed" && -f "$fixture/hold" ]]
printf 'fixture checksum %s\n' "$(printf '' | sha256sum | cut -d' ' -f1)"
STUB
chmod +x "$fixture/bin/"* "$fixture/api/node_modules/.bin/tsx"
if DECRYPT_RESULT=fail bash "$fixture/restore.sh"; then
  echo 'restore committed a partially decrypted archive' >&2
  exit 1
fi
[[ -f "$fixture/hold" && ! -e "$fixture/committed" ]]
bash "$fixture/restore.sh"
[[ -f "$fixture/committed" && -f "$fixture/hold" ]]
rm "$fixture/committed"
ARCHIVE_GUARD=newer bash "$fixture/restore.sh"
[[ -f "$fixture/committed" && -f "$fixture/hold" ]]
echo 'restore numbering hold precedes archive load and guard installation precedes commit'
