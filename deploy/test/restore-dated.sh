#!/usr/bin/env bash
# Exercise the real restore selection and manifest preflight with inert local commands.
set -euo pipefail
OPS="$(cd "$(dirname "$0")/../scripts/ops" && pwd)"
FIXTURE="$(mktemp -d)"
trap 'rm -rf -- "$FIXTURE"' EXIT
export FIXTURE BACKUP_REMOTE="$FIXTURE/remote"
export PATH="$FIXTURE/bin:$PATH" DATABASE_ADMIN_URL=fixture AGE_IDENTITY=fixture FILES_MASTER_KEY=fixture
mkdir -p "$FIXTURE/"{bin,api/node_modules/.bin,volume} "$BACKUP_REMOTE/"{db/paired,drive/files}
sed -e "s|/backup/|$FIXTURE/volume/|g" -e "s|/srv/api|$FIXTURE/api|g" \
    -e "s|/srv/deploy/verify-drive-manifest.mjs|$OPS/verify-drive-manifest.mjs|g" \
    -e "s|/srv/db/migrations|$OPS/../../../db/migrations|g" \
    -e "s|/data/files|$FIXTURE/restored|g" "$OPS/restore.sh" > "$FIXTURE/restore.sh"

cat > "$FIXTURE/bin/rclone" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  copyto)
    [[ -f "$2" ]] || exit 4
    cp "$2" "$3" ;;
  lsf)
    [[ "$2" == "$BACKUP_REMOTE/db" ]]
    find "$2" -maxdepth 1 -type f -name '*.dump.age' -printf '%f\n' ;;
  copy)
    if [[ "$2" == "$BACKUP_REMOTE/drive/files" ]]; then
      [[ "$4" == --files-from-raw && -s "$5" ]]
      cp "$5" "$FIXTURE/paths"
      while read -r path; do
        mkdir -p "$3/$(dirname "$path")"
        cp "$2/$path" "$3/$path"
      done < "$5"
    else
      cp "$2/$5" "$2/$7" "$3"
    fi ;;
  *) exit 99 ;;
esac
STUB
cat > "$FIXTURE/bin/age" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$1" == --decrypt && "$2" == --identity ]]
cat "$4"
if [[ "${DECRYPT_RESULT:-ok}" == truncated ]]; then exit 19; fi
STUB
cat > "$FIXTURE/bin/pg_restore" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "$1" == --exit-on-error ]]; then
  [[ "$2" == --file=- && -f "$FIXTURE/hold" ]]
  sed '/^-- fixture tail$/,$d'
elif [[ "$2" == --table=files ]]; then
  # Selective pg_restore can finish before the end of the encrypted archive.
  while IFS= read -r line && [[ "$line" != '-- fixture tail' ]]; do printf '%s\n' "$line"; done
  if [[ "${PG_RESTORE_RESULT:-ok}" == failed ]]; then exit 21; fi
else
  sed '/^-- fixture tail$/,$d'
fi
STUB
cat > "$FIXTURE/bin/psql" <<'STUB'
#!/usr/bin/env bash
set -eu
case "${!#}" in
  *pg_tables*) echo 0 ;;
  *'CREATE SCHEMA IF NOT EXISTS numbering_recovery_hold'*) touch "$FIXTURE/hold" ;;
  fixture)
    [[ -f "$FIXTURE/hold" ]]
    cat > "$FIXTURE/transaction"
    [[ "$(head -n 1 "$FIXTURE/transaction")" == 'BEGIN;' ]]
    [[ "$(tail -n 1 "$FIXTURE/transaction")" == 'COMMIT;' ]]
    grep -Fxq '\if :numbering_guard_installed' "$FIXTURE/transaction"
    grep -Fq 'FUNCTION app._require_recovery_numbering_ready()' "$FIXTURE/transaction"
    # The fixture's restored rows are only visible after the guarded commit.
    awk 'NR == 1 { next } /^SELECT EXISTS .*numbering_guard_installed/ { exit } { print }' \
      "$FIXTURE/transaction" > "$FIXTURE/restored-dump" ;;
  *'SELECT count(*) FROM ONLY public.files'*) echo 1 ;;
  *'SELECT count(*) FROM ONLY app.test_companies'*) echo 1 ;;
  *'SELECT count(*) FROM ONLY public.companies'*) echo 1 ;;
  *'SELECT max(version)'*) echo 42 ;;
  *'FROM public.files ORDER BY'*) awk -F '\t' 'NF>=6 && $1 ~ /^[0-9a-f-]+$/ {print $1, $6}' "$FIXTURE/restored-dump" ;;
  *) exit 99 ;;
esac
STUB
cat > "$FIXTURE/api/node_modules/.bin/tsx" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$1" == src/cli/drive-restore.ts && "$2" == --from ]]
if [[ "$4" == --verify-only ]]; then
  [[ ! -e "$FIXTURE/restored-dump" ]]
else
  [[ "$4" == --files-dir && -e "$FIXTURE/restored-dump" ]]
fi
sum="$(node -e '
  const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.stdout.write(require("node:crypto").createHash("sha256")
    .update(m.files.map(f => f.id + " " + f.sha256 + "\n").join("")).digest("hex"));
' "$3/manifest.json")"
echo "fixture checksum $sum"
STUB
chmod +x "$FIXTURE/bin/"* "$FIXTURE/api/node_modules/.bin/tsx"

old=mosaid-20260101T010000Z.dump.age
latest=mosaid-20260102T010000Z.dump.age
orphan=mosaid-20260103T010000Z.dump.age
legacy=mosaid-20260104T010000Z.dump.age
company=00000000-0000-4000-8000-000000000001
id=00000000-0000-4000-8000-000000000002
sha1="$(printf old | sha256sum | cut -d' ' -f1)"
sha2="$(printf new | sha256sum | cut -d' ' -f1)"

fixture_dump() {
  local directory="$1" name="$2" sha="$3"
  printf '%s\n%s\t%s\tdocument\tapplication/pdf\t3\t%s\tnone\t\\N\n\\.\n' \
    'COPY public.files (id, company_id, kind, mime, bytes, sha256, enc, key_id) FROM stdin;' "$id" "$company" "$sha" > "$directory/$name"
  printf '%s\n%s\t2026-01-01 00:00:00+00\tseed\n\\.\n' \
    'COPY app.test_companies (company_id, created_at, origin) FROM stdin;' "$company" >> "$directory/$name"
  printf '%s\n%s\tfake\\tcompany\\nlabel\n\\.\n' \
    'COPY public.companies (id, name) FROM stdin;' "$company" >> "$directory/$name"
  echo '-- fixture tail' >> "$directory/$name"
  # Exceed pipe capacity, ensuring an undrained input fails even with an eager producer.
  dd if=/dev/zero bs=1048576 count=2 status=none >> "$directory/$name"
  local checksum
  checksum="$(sha256sum "$directory/$name" | cut -d' ' -f1)"
  printf '%s  %s\n' "$checksum" "$name" > "$directory/$name.sha256"
}

fixture_manifest() {
  local manifest="$1" name="$2" sha="$3" version="$4"
  node -e '
    const [manifest, name, sha256, blobVersion, companyId, id] = process.argv.slice(1);
    const file = { id, companyId, kind:"document", mime:"application/pdf", bytes:3, sha256, format:"backup-v1", keyId:null };
    if (blobVersion) file.blobVersion = blobVersion;
    require("node:fs").writeFileSync(manifest, JSON.stringify({
      version:1, files:[file], keys:[], missing:[], ...(name && {databaseDump:name})
    }));
  ' "$manifest" "$name" "$sha" "$version" "$company" "$id"
}

paired="$BACKUP_REMOTE/db/paired"
marker="$BACKUP_REMOTE/drive/manifest.json"
fixture_dump "$paired" "$old" "$sha1"
fixture_dump "$paired" "$latest" "$sha2"
fixture_dump "$paired" "$orphan" "$sha2"
fixture_dump "$BACKUP_REMOTE/db" "$legacy" "$sha2"
fixture_manifest "$paired/$old.manifest.json" "$old" "$sha1" "$sha1"
fixture_manifest "$marker" "$latest" "$sha2" "$sha2"
mkdir -p "$BACKUP_REMOTE/drive/files/$company"
touch "$BACKUP_REMOTE/drive/files/$company/"{"$id","$id.$sha1","$id.$sha2"}

run_restore() {
  rm -f "$FIXTURE/restored-dump" "$FIXTURE/paths" "$FIXTURE/hold"
  bash "$FIXTURE/restore.sh"
}

refuse() {
  if RESTORE_DUMP="$1" run_restore; then
    echo "restore accepted incomplete or mismatched backup" >&2
    exit 1
  fi
  [[ ! -e "$FIXTURE/restored-dump" ]]
}

RESTORE_DUMP="$old" run_restore
sed '/^-- fixture tail$/,$d' "$paired/$old" | cmp "$FIXTURE/restored-dump" -
grep -Fxq "$company/$id.$sha1" "$FIXTURE/paths"
log="$FIXTURE/preflight.log"
if DECRYPT_RESULT=truncated RESTORE_DUMP="$old" run_restore > "$log" 2>&1; then
  echo 'restore accepted a failed end-of-stream decrypt' >&2
  exit 1
fi
[[ ! -e "$FIXTURE/restored-dump" ]]
grep -Fq 'age=19, pg_restore=0, verifier=0' "$log"

if PG_RESTORE_RESULT=failed RESTORE_DUMP="$old" run_restore > "$log" 2>&1; then
  echo 'restore accepted a failed pg_restore preflight' >&2
  exit 1
fi
[[ ! -e "$FIXTURE/restored-dump" ]]
grep -Fq 'age=0, pg_restore=21, verifier=0' "$log"
RESTORE_DUMP= run_restore
sed '/^-- fixture tail$/,$d' "$paired/$latest" | cmp "$FIXTURE/restored-dump" -
RESTORE_DUMP="$latest" run_restore
sed '/^-- fixture tail$/,$d' "$paired/$latest" | cmp "$FIXTURE/restored-dump" -
refuse "$orphan"
fixture_manifest "$paired/$old.manifest.json" "$latest" "$sha1" "$sha1"
refuse "$old"
fixture_manifest "$paired/$old.manifest.json" "$old" "$sha2" "$sha2"
refuse "$old"

fixture_manifest "$marker" "" "$sha2" ""
RESTORE_DUMP= run_restore
sed '/^-- fixture tail$/,$d' "$BACKUP_REMOTE/db/$legacy" | cmp "$FIXTURE/restored-dump" -
grep -Fxq "$company/$id" "$FIXTURE/paths"
fixture_manifest "$marker" "" "$sha1" ""
refuse "$legacy"
# An empty transfer set is valid only when the archive proves each reported omission.
printf '{"version":1,"files":[],"keys":[],"missing":[],"missingTest":["%s"]}\n' "$id" > "$marker"
RESTORE_DUMP="$legacy" run_restore
[[ ! -e "$FIXTURE/paths" ]]
printf '{"version":1,"files":[],"keys":[],"missing":[],"missingPlaceholder":["%s"]}\n' "$id" > "$marker"
refuse "$legacy"
echo 'dated, predated, and legacy restore selection OK'
