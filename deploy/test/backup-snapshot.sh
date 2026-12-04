#!/usr/bin/env bash
# Run from a checkout with Bash, Node.js, and the Linux core utilities used by backup.sh.
set -euo pipefail

OPS="$(cd "$(dirname "$0")/../scripts/ops" && pwd)"
FIXTURE="$(mktemp -d)"
trap 'rm -rf -- "$FIXTURE"' EXIT
export FIXTURE
export DATABASE_ADMIN_URL=fixture AGE_RECIPIENT=fixture BACKUP_HEARTBEAT_URL=
export BACKUP_REMOTE="$FIXTURE/remote"
export PATH="$FIXTURE/bin:$PATH"
mkdir -p "$FIXTURE/bin" "$FIXTURE/api/node_modules/.bin" "$FIXTURE/deploy" \
  "$FIXTURE/volume/"{db,drive/files} "$BACKUP_REMOTE/drive" "$BACKUP_REMOTE/db"

cat > "$FIXTURE/bin/pg_dump" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$FIXTURE/dump.args"
printf 'fixture stream\n'
[[ "${DUMP_RESULT:-ok}" == ok ]]
STUB
cat > "$FIXTURE/bin/age" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$1" == --encrypt && "$4" == --output ]]
[[ "$(cat)" == 'fixture stream' ]]
[[ "${AGE_RESULT:-ok}" == ok ]]
printf 'fixture encrypted dump\n' > "$5"
STUB
chmod +x "$FIXTURE/bin/"{pg_dump,age}
snapshot=00000003-0000001B-1
bash "$OPS/dump-snapshot.sh" "$snapshot" "$FIXTURE/dump.age"
grep -Fxq -- "--snapshot=$snapshot" "$FIXTURE/dump.args"
grep -Fxq 'fixture encrypted dump' "$FIXTURE/dump.age"
if DUMP_RESULT=fail bash "$OPS/dump-snapshot.sh" "$snapshot" "$FIXTURE/dump.age"; then
  echo 'pg_dump failure was ignored' >&2
  exit 1
fi
if AGE_RESULT=fail bash "$OPS/dump-snapshot.sh" "$snapshot" "$FIXTURE/dump.age"; then
  echo 'age failure was ignored' >&2
  exit 1
fi

# Map the container's fixed mounts into this isolated harness.
sed -e "s|/backup/|$FIXTURE/volume/|g" \
    -e "s|/srv/api|$FIXTURE/api|g" -e "s|/srv/deploy|$FIXTURE/deploy|g" \
    "$OPS/backup.sh" > "$FIXTURE/backup.sh"
cat > "$FIXTURE/api/node_modules/.bin/tsx" <<'STUB'
#!/usr/bin/env bash
set -eu
echo export >> "$FIXTURE/events"
[[ ("$#" == 6 || ("$#" == 7 && "$7" == --defer-manifest)) && "$1" == src/cli/drive-backup.ts && "$2" == export-pair ]]
[[ "$3" == --out && "$4" == "$FIXTURE/volume/drive" && "$5" == --dump ]]
dump_name="mosaid-$TEST_STAMP.dump.age"
[[ "$6" == "$FIXTURE/volume/db/$dump_name" ]]
[[ "${EXPORT_RESULT:-ok}" != fail ]] || exit 2
printf 'fixture blob\n' > "$4/files/blob.age"
printf 'fixture encrypted dump\n' > "$6"
(cd "$(dirname "$6")" && sha256sum "$dump_name") > "$6.sha256"
if [[ "${EXPORT_RESULT:-ok}" == validation ]]; then
  printf '{"databaseDump":"%s","missing":["00000000-0000-4000-8000-000000000001"]}\n' "$dump_name" > "$6.report.json"
  exit 2
fi
if [[ "$#" == 7 ]]; then
  printf '{"databaseDump":"%s"}\n' "$dump_name" > "$4/$dump_name.manifest.pending"
else
  printf '{"databaseDump":"%s"}\n' "$dump_name" > "$4/manifest.json"
fi
STUB
cat > "$FIXTURE/flock" <<'STUB'
#!/usr/bin/env bash
set -eu
if [[ "$1" == -n ]]; then
  command -p flock "$@"
else
  [[ "$#" == 3 && "$1" == -w && "$2" == 3600 ]]
  command -p flock "$@"
fi
STUB
cat > "$FIXTURE/bin/date" <<'STUB'
#!/usr/bin/env bash
if [[ "$*" == '-u +%Y%m%dT%H%M%SZ' ]]; then
  if flock -n "$FIXTURE/volume/.backup.lock" true; then exit 1; fi
  printf '%s\n' "$TEST_STAMP"
else
  command -p date "$@"
fi
STUB
cat > "$FIXTURE/bin/rclone" <<'STUB'
#!/usr/bin/env bash
set -eu
case "$1" in
  copy)
    mkdir -p "$3"
    case "$3" in
      "$BACKUP_REMOTE/drive/files")
        echo blobs >> "$FIXTURE/events"
        [[ "${TRANSPORT_RESULT:-ok}" != blobs ]]
        cp "$2/blob.age" "$3/" ;;
      "$BACKUP_REMOTE/db/paired")
        echo dump >> "$FIXTURE/events"
        [[ "$4" == --include && "$6" == --include && "$7" == "$5.sha256" ]]
        cp "$2/$5" "$2/$7" "$3/" ;;
      *) exit 99 ;;
    esac ;;
  copyto)
    [[ "$3" == "$BACKUP_REMOTE/drive/manifest.json" ]]
    echo manifest >> "$FIXTURE/events"
    if flock -n "$FIXTURE/volume/.backup.lock" true; then exit 1; fi
    [[ "${TRANSPORT_RESULT:-ok}" != manifest ]]
    cp "$2" "$3" ;;
  delete)
    [[ "$2" == "$BACKUP_REMOTE/db" ]]
    echo retention >> "$FIXTURE/events" ;;
  *) exit 99 ;;
esac
STUB
cat > "$FIXTURE/deploy/alert.sh" <<'STUB'
#!/usr/bin/env bash
echo alert >> "$FIXTURE/events"
STUB
chmod +x "$FIXTURE/bin/"{date,rclone} "$FIXTURE/api/node_modules/.bin/tsx" "$FIXTURE/deploy/alert.sh"

printf '{"version":1}\n' > "$FIXTURE/prior-manifest.json"
manifest="$BACKUP_REMOTE/drive/manifest.json"
cp "$FIXTURE/prior-manifest.json" "$manifest"
cp "$FIXTURE/prior-manifest.json" "$FIXTURE/volume/drive/manifest.json"
echo 123 > "$FIXTURE/volume/last-ok"

run_backup() {
  : > "$FIXTURE/events"
  bash "$FIXTURE/backup.sh"
}

expect_events() {
  printf '%s\n' "$@" | diff -u - "$FIXTURE/events"
}

expect_prior_backup() {
  cmp "$FIXTURE/prior-manifest.json" "$manifest"
  cmp "$FIXTURE/prior-manifest.json" "$FIXTURE/volume/drive/manifest.json"
  [[ "$(cat "$FIXTURE/volume/last-ok")" == 123 ]]
}

if TEST_STAMP=20200101T010000Z EXPORT_RESULT=fail run_backup; then
  echo 'backup accepted a failed export' >&2
  exit 1
fi
expect_events export alert
expect_prior_backup

# A cloud Drive failure must leave this run's database copy on the box.
if TEST_STAMP=20200101T015900Z TRANSPORT_RESULT=blobs run_backup; then
  echo 'backup accepted a failed blob transfer' >&2
  exit 1
fi
failed_name=mosaid-20200101T015900Z.dump.age
[[ -f "$BACKUP_REMOTE/db/paired/$failed_name" && -f "$BACKUP_REMOTE/db/paired/$failed_name.sha256" ]]
expect_events export dump blobs alert
node -e 'const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); if (!r.failures.includes("rclone copy drive")) process.exit(1);' \
  "$FIXTURE/volume/db/$failed_name.report.json"
expect_prior_backup

if TEST_STAMP=20200101T015959Z EXPORT_RESULT=validation run_backup; then
  echo 'backup accepted failed Drive validation' >&2
  exit 1
fi
expect_events export dump alert
expect_prior_backup
failed_name=mosaid-20200101T015959Z.dump.age
[[ -f "$BACKUP_REMOTE/db/paired/$failed_name" && -f "$BACKUP_REMOTE/db/paired/$failed_name.sha256" ]]
node -e '
  const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (r.missing[0] !== "00000000-0000-4000-8000-000000000001" || !r.failures[0].startsWith("Drive validation failed")) process.exit(1);
' "$FIXTURE/volume/db/$failed_name.report.json"

if TEST_STAMP=20200101T020000Z TRANSPORT_RESULT=manifest run_backup; then
  echo 'backup accepted a failed manifest transfer' >&2
  exit 1
fi
expect_events export dump blobs manifest alert
expect_prior_backup
[[ -f "$BACKUP_REMOTE/db/paired/mosaid-20200101T020000Z.dump.age" ]]
[[ ! -e "$BACKUP_REMOTE/db/mosaid-20200101T020000Z.dump.age" ]]

cat > "$FIXTURE/bin/find" <<'STUB'
#!/usr/bin/env bash
if [[ "${CLEANUP_RESULT:-ok}" == fail && "$1" == "$FIXTURE/volume/drive" ]]; then exit 1; fi
command -p find "$@"
STUB
chmod +x "$FIXTURE/bin/find"
if TEST_STAMP=20200101T025000Z CLEANUP_RESULT=fail run_backup; then
  echo 'backup ignored the failed Drive cleanup' >&2
  exit 1
fi
expect_events export dump alert
expect_prior_backup
failed_name=mosaid-20200101T025000Z.dump.age
[[ -f "$BACKUP_REMOTE/db/paired/$failed_name" && -f "$BACKUP_REMOTE/db/paired/$failed_name.sha256" ]]

mv "$FIXTURE/flock" "$FIXTURE/bin/flock"
chmod +x "$FIXTURE/bin/flock"
for directory in "$FIXTURE/volume/db" "$FIXTURE/volume/drive"; do
  mkdir -p "$directory/.snapshot-Ab12Cd" "$directory/.snapshot-keep-this"
  touch "$directory/.snapshot-Ab12Cd/partial" "$directory/.snapshot-keep-this/retained"
done
TEST_STAMP=20200101T030000Z run_backup
expect_events export dump blobs manifest retention
for directory in "$FIXTURE/volume/db" "$FIXTURE/volume/drive"; do
  [[ ! -e "$directory/.snapshot-Ab12Cd" && -f "$directory/.snapshot-keep-this/retained" ]]
done
name=mosaid-20200101T030000Z.dump.age
grep -Fxq -- "{\"databaseDump\":\"$name\"}" "$manifest"
(cd "$BACKUP_REMOTE/db/paired" && sha256sum -c "$name.sha256")
[[ "$(cat "$FIXTURE/volume/last-ok")" != 123 ]]
cmp "$manifest" "$FIXTURE/volume/drive/manifest.json"
cp "$manifest" "$FIXTURE/completed-manifest.json"
if TEST_STAMP=20200101T030000Z run_backup; then
  echo 'backup accepted a previously used timestamp' >&2
  exit 1
fi
expect_events alert
cmp "$manifest" "$FIXTURE/volume/drive/manifest.json"
cmp "$manifest" "$FIXTURE/completed-manifest.json"
echo 'snapshot dump and paired backup publication OK'
