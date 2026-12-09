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
grep -Fxq -- '--exclude-schema=numbering_recovery_hold' "$FIXTURE/dump.args"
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
printf '{"version":1,"files":[],"databaseDump":"%s"}\n' "$dump_name" > "$4/$dump_name.manifest.pending"
cp "$4/$dump_name.manifest.pending" "$6.manifest.json"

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
# Model --checksum falling back to size when the remote has no common hash.
copy_immutable() {
  local src="$1" dst="$2"
  if [[ -e "$dst" ]]; then
    [[ "$(stat -c %s "$src")" == "$(stat -c %s "$dst")" ]]
  else
    cp -p "$src" "$dst"
  fi
}
case "$1" in
  cat)
    [[ "$2" == "$BACKUP_REMOTE/db/paired/"* ]]
    cat "$2" ;;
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
        [[ "$8" == --immutable && "$9" == --checksum ]]
        copy_immutable "$2/$5" "$3/$5"
        copy_immutable "$2/$7" "$3/$7" ;;
      *) exit 99 ;;
    esac ;;
  copyto)
    if flock -n "$FIXTURE/volume/.backup.lock" true; then exit 1; fi
    if [[ "$2" == "$BACKUP_REMOTE/"* ]]; then
      [[ -f "$2" ]] || exit 4
      cp "$2" "$3"
      exit 0
    fi
    case "$3" in
      "$BACKUP_REMOTE/db/paired/"*.dump.age.manifest.json)
        [[ "$4" == --immutable && "$5" == --checksum ]]
        echo dated >> "$FIXTURE/events"
        [[ "${TRANSPORT_RESULT:-ok}" != dated ]]
        copy_immutable "$2" "$3"
        exit 0 ;;
      "$BACKUP_REMOTE/drive/manifest.json")
        echo manifest >> "$FIXTURE/events"
        [[ "${TRANSPORT_RESULT:-ok}" != manifest ]] ;;
      *) exit 99 ;;
    esac
    cp -p "$2" "$3" ;;
  lsf)
    [[ "$2" == "$BACKUP_REMOTE/db/paired" ]]
    for name in "$7" "$9"; do
      if [[ -f "$2/$name" ]]; then printf '%s\n' "$name"; fi
    done ;;
  delete)
    [[ "$2" == "$BACKUP_REMOTE/db" ]]
    [[ "$3" == --min-age && "$5" == --include && "$6" == '*.dump.age*' ]]
    echo retention >> "$FIXTURE/events"
    find "$2" -type f -name "$6" -mtime "+${4%d}" -delete ;;
  *) exit 99 ;;
esac
STUB
cat > "$FIXTURE/deploy/alert.sh" <<'STUB'
#!/usr/bin/env bash
echo alert >> "$FIXTURE/events"
STUB
cat > "$FIXTURE/deploy/issue-register.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ "$1" == publish ]]
if [[ "${REGISTER_RESULT:-}" == fail ]]; then
  echo register-alert >> "$FIXTURE/events"
  exit 1
fi
STUB
chmod +x "$FIXTURE/deploy/issue-register.sh"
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
expect_events export dump blobs dated manifest alert
expect_prior_backup
[[ -f "$BACKUP_REMOTE/db/paired/mosaid-20200101T020000Z.dump.age" ]]
[[ ! -e "$BACKUP_REMOTE/db/mosaid-20200101T020000Z.dump.age" ]]
cmp "$FIXTURE/volume/db/mosaid-20200101T020000Z.dump.age.manifest.json" "$BACKUP_REMOTE/db/paired/mosaid-20200101T020000Z.dump.age.manifest.json"

if TEST_STAMP=20200101T020100Z TRANSPORT_RESULT=dated run_backup; then
  echo 'backup accepted a failed dated manifest transfer' >&2
  exit 1
fi
expect_events export dump blobs dated alert
expect_prior_backup
[[ ! -e "$BACKUP_REMOTE/db/paired/mosaid-20200101T020100Z.dump.age.manifest.json" ]]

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
predated="mosaid-$(command -p date -u +%Y%m%dT%H%M%SZ).dump.age"
printf '{"version":1,"files":[],"databaseDump":"%s"}\n' "$predated" > "$manifest"
cp "$manifest" "$FIXTURE/predated-manifest.json"
printf 'old encrypted dump\n' > "$BACKUP_REMOTE/db/paired/$predated"
(cd "$BACKUP_REMOTE/db/paired" && sha256sum "$predated" > "$predated.sha256")
expired=mosaid-20200101T010000Z.dump.age
for directory in "$FIXTURE/volume/db" "$BACKUP_REMOTE/db/paired"; do
  touch -d '100 days ago' "$directory/$expired" "$directory/$expired.sha256" "$directory/$expired.manifest.json"
done
TEST_STAMP=20200101T030000Z run_backup
expect_events export dump blobs dated dated manifest retention
cmp "$FIXTURE/predated-manifest.json" "$BACKUP_REMOTE/db/paired/$predated.manifest.json"
for directory in "$FIXTURE/volume/db" "$BACKUP_REMOTE/db/paired"; do
  for suffix in "" .sha256 .manifest.json; do
    [[ ! -e "$directory/$expired$suffix" ]]
  done
done
for directory in "$FIXTURE/volume/db" "$FIXTURE/volume/drive"; do
  [[ ! -e "$directory/.snapshot-Ab12Cd" && -f "$directory/.snapshot-keep-this/retained" ]]
done
name=mosaid-20200101T030000Z.dump.age
grep -Fxq -- "{\"version\":1,\"files\":[],\"databaseDump\":\"$name\"}" "$manifest"
(cd "$BACKUP_REMOTE/db/paired" && sha256sum -c "$name.sha256")
[[ "$(cat "$FIXTURE/volume/last-ok")" != 123 ]]
expected_meta="size=$(stat -c %s "$FIXTURE/volume/db/$name") sha256=$(awk 'NR==1 { print $1 }' "$FIXTURE/volume/db/$name.sha256")"
[[ "$(cat "$FIXTURE/volume/last-meta")" == "$expected_meta" ]]
cmp "$manifest" "$FIXTURE/volume/drive/manifest.json"
cmp "$manifest" "$FIXTURE/volume/db/$name.manifest.json"
cmp "$manifest" "$BACKUP_REMOTE/db/paired/$name.manifest.json"
cp "$manifest" "$FIXTURE/completed-manifest.json"
if TEST_STAMP=20200101T030000Z run_backup; then
  echo 'backup accepted a previously used timestamp' >&2
  exit 1
fi
expect_events alert
cmp "$manifest" "$FIXTURE/volume/drive/manifest.json"
cmp "$manifest" "$FIXTURE/completed-manifest.json"
# A hash-less backend may report success without replacing a different same-size object.
for collision in manifest checksum; do
  if [[ "$collision" == manifest ]]; then
    stamp=20200101T040000Z
    collision_name="mosaid-$stamp.dump.age"
    conflicting="$BACKUP_REMOTE/db/paired/$collision_name.manifest.json"
    printf '{"version":1,"files":[],"databaseDump":"%s"}\n' "mosaid-20200101T040001Z.dump.age" > "$conflicting"
    expected_failure='remote dated manifest differs or could not be read'
  else
    stamp=20200101T050000Z
    collision_name="mosaid-$stamp.dump.age"
    conflicting="$BACKUP_REMOTE/db/paired/$collision_name.sha256"
    printf '%064d  %s\n' 0 "$collision_name" > "$conflicting"
    expected_failure='remote database checksum sidecar differs or could not be read'
  fi
  cp "$conflicting" "$FIXTURE/conflicting-sidecar"
  if TEST_STAMP="$stamp" run_backup; then
    echo "backup promoted a conflicting same-size $collision sidecar" >&2
    exit 1
  fi
  if [[ "$collision" == manifest ]]; then
    expect_events export dump blobs dated alert
  else
    expect_events export dump alert
    [[ ! -e "$BACKUP_REMOTE/db/paired/$collision_name.manifest.json" ]]
  fi
  grep -Fq "$expected_failure" "$FIXTURE/volume/last-status"
  cmp "$FIXTURE/conflicting-sidecar" "$conflicting"
  cmp "$FIXTURE/completed-manifest.json" "$manifest"
  cmp "$manifest" "$FIXTURE/volume/drive/manifest.json"
  cmp "$manifest" "$BACKUP_REMOTE/db/paired/$name.manifest.json"
  cmp "$FIXTURE/predated-manifest.json" "$BACKUP_REMOTE/db/paired/$predated.manifest.json"
done
if TEST_STAMP=20200101T060000Z REGISTER_RESULT=fail run_backup; then
  echo 'backup did not report register publication failure' >&2
  exit 1
fi
expect_events export dump blobs dated manifest retention register-alert
registry_failure=mosaid-20200101T060000Z.dump.age
(cd "$BACKUP_REMOTE/db/paired" && sha256sum -c "$registry_failure.sha256")
cmp "$manifest" "$BACKUP_REMOTE/db/paired/$registry_failure.manifest.json"
grep -Fq "$registry_failure" "$manifest"
echo 'snapshot dump and paired backup publication OK'
bash "$(dirname "$0")/restore-dated.sh"
bash "$(dirname "$0")/restore-numbering-hold.sh"
bash "$(dirname "$0")/issue-register-health.sh"
