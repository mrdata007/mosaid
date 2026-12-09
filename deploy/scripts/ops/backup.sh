#!/usr/bin/env bash
# Nightly backup (A11, Ali's decision 3, Verdict D1 point 6). Runs inside the `ops` container
# (deploy/mosaid.sh backup, from the systemd timer). Steps:
#   1. Database and Drive: drive-backup export-pair holds one read-only snapshot while pg_dump and
#      the Drive reader run. The custom dump streams through age; Drive blobs stay encrypted.
#   2. Off the box: rclone copies the dump and checksum, then the encrypted blobs and dated
#      manifest, then promotes the latest manifest. No remote = failure (never silently local only).
#   4. Retention: local dumps older than BACKUP_KEEP_LOCAL_DAYS, remote dumps older than
#      BACKUP_KEEP_REMOTE_DAYS are removed. The Drive copy is never pruned (files never change).
#   5. Any failure -> exit code != 0 and the alert hook (alert.sh: webhook; e-mail placeholder);
#      the systemd unit also alerts on any non-zero exit (OnFailure). Success -> /backup/last-ok
#      (read by check-backup.sh, the dead-man check) + optional BACKUP_HEARTBEAT_URL ping.
# Prints names, sizes and counts only; never a key, a password or file content.
set -uo pipefail

: "${DATABASE_ADMIN_URL:?}"
DB_DIR=/backup/db
DRIVE_DIR=/backup/drive
KEEP_LOCAL="${BACKUP_KEEP_LOCAL_DAYS:-7}"
KEEP_REMOTE="${BACKUP_KEEP_REMOTE_DAYS:-30}"
FAILED=()

log() { printf '%s backup: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { FAILED+=("$1"); log "FAILED: $1"; }

# Some remotes cannot compare hashes, even when rclone is given --checksum.
remote_matches() {
  rclone cat "$1" 2>/dev/null | cmp -s - "$2"
}

# A predated paired latest would otherwise lose its Drive metadata on its first promotion.
preserve_previous_manifest() {
  local paired="$BACKUP_REMOTE/db/paired" previous rc stamp listing
  local PREVIOUS_MANIFEST="$1/prior-latest" PREVIOUS_DATED="$1/prior-dated"
  if rclone copyto "$BACKUP_REMOTE/drive/manifest.json" "$PREVIOUS_MANIFEST" --ignore-times --quiet >/dev/null 2>&1; then
    previous="$(node -e '
      const m = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (m.databaseDump === undefined) process.exit(0);
      if (m.version !== 1 || !Array.isArray(m.files) || typeof m.databaseDump !== "string" ||
          !/^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$/.test(m.databaseDump)) process.exit(1);
      process.stdout.write(m.databaseDump);
    ' "$PREVIOUS_MANIFEST")" || return 1
  else
    rc=$?
    [[ "$rc" == 3 || "$rc" == 4 ]]
    return $?
  fi
  [[ -n "$previous" ]] || return 0
  if rclone copyto "$paired/$previous.manifest.json" "$PREVIOUS_DATED" --ignore-times --quiet >/dev/null 2>&1; then
    cmp -s "$PREVIOUS_MANIFEST" "$PREVIOUS_DATED"
    return $?
  else
    rc=$?
    [[ "$rc" == 3 || "$rc" == 4 ]] || return 1
  fi
  listing="$(rclone lsf "$paired" --files-only --max-depth 1 --include "$previous" --include "$previous.sha256" 2>/dev/null)" || return 1
  if ! grep -Fxq "$previous" <<<"$listing" || ! grep -Fxq "$previous.sha256" <<<"$listing"; then
    log "previous paired dump or checksum unavailable, no dated marker created"
    return 0
  fi
  stamp="${previous#mosaid-}"
  touch -d "${stamp:0:4}-${stamp:4:2}-${stamp:6:2} ${stamp:9:2}:${stamp:11:2}:${stamp:13:2} UTC" "$PREVIOUS_MANIFEST" || return 1
  rclone copyto "$PREVIOUS_MANIFEST" "$paired/$previous.manifest.json" --immutable --checksum --quiet >/dev/null 2>&1 &&
    remote_matches "$paired/$previous.manifest.json" "$PREVIOUS_MANIFEST"
}

umask 077
# Serialize runs on the shared volume until remote publication and status are complete.
if ! { exec {BACKUP_LOCK_FD}>>/backup/.backup.lock && flock -w 3600 "$BACKUP_LOCK_FD"; }; then
  log "FAILED: could not lock the backup volume"
  /srv/deploy/alert.sh "Mosaid backup FAILED on $(hostname): could not lock the backup volume"
  exit 1
fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DUMP="$DB_DIR/mosaid-$STAMP.dump.age"
NAME="$(basename "$DUMP")"
PENDING="$DRIVE_DIR/$NAME.manifest.pending"
REPORT="$DUMP.report.json"
DATED="$DUMP.manifest.json"
REMOTE_STAGE=
cleanup() {
  rm -f -- "$PENDING"
  if [[ -n "$REMOTE_STAGE" ]]; then rm -rf -- "$REMOTE_STAGE"; fi
}
# No writer can be active here. Restrict cleanup to our temporary directory/file shapes on this volume.
for directory in "$DB_DIR" "$DRIVE_DIR"; do
  if [[ -d "$directory" ]]; then
    if ! find "$directory" -maxdepth 1 -type d -name '.snapshot-??????' -exec rm -rf -- {} +; then
      fail "could not remove abandoned backup staging"
    fi
  fi
done
if [[ -d "$DRIVE_DIR" ]]; then
  if ! find "$DRIVE_DIR" -maxdepth 1 -type f -name 'mosaid-????????T??????Z.dump.age.manifest.pending' -delete; then
    fail "could not remove abandoned Drive manifests"
  fi
fi

# ---- 1. database and Drive from one snapshot ---------------------------------------------------
new_dump=false
if [[ -e "$DUMP" || -L "$DUMP" || -e "$DUMP.sha256" || -L "$DUMP.sha256" || -e "$REPORT" || -L "$REPORT" || -e "$DATED" || -L "$DATED" ]]; then
  fail "backup stamp already exists"
elif [[ -z "${AGE_RECIPIENT:-}" ]]; then
  fail "AGE_RECIPIENT not set (public key of the backup key pair)"
else
  trap cleanup EXIT
  out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-backup.ts export-pair --out "$DRIVE_DIR" --dump "$DUMP" --defer-manifest 2>&1)"
  code=$?
  log "$out"
  if [[ -s "$DUMP" && -s "$DUMP.sha256" ]] && (cd "$DB_DIR" && sha256sum --quiet -c "$NAME.sha256"); then
    new_dump=true
    log "database dump $NAME ($(stat -c %s "$DUMP") bytes, encrypted)"
  else
    fail "encrypted database dump unavailable"
  fi
  if [[ $code -eq 2 ]]; then
    fail "Drive validation failed (see $NAME.report.json)"
  elif [[ $code -ne 0 ]]; then
    fail "snapshot export (exit $code)"
  fi
fi

# ---- 2. off the box ---------------------------------------------------------------------------
# An unpaired dump remains available for database-only recovery without changing latest.
if [[ "$new_dump" == true ]]; then
  if [[ -z "${BACKUP_REMOTE:-}" ]]; then
    fail "BACKUP_REMOTE not set: the database copy stays on this server only"
  elif ! rclone copy "$DB_DIR" "$BACKUP_REMOTE/db/paired" --include "$NAME" --include "$NAME.sha256" --immutable --checksum --quiet >/dev/null 2>&1; then
    fail "rclone copy db"
  elif ! remote_matches "$BACKUP_REMOTE/db/paired/$NAME.sha256" "$DUMP.sha256"; then
    fail "remote database checksum sidecar differs or could not be read"
  fi
fi
if [[ ${#FAILED[@]} -eq 0 ]]; then
  if ! cmp -s "$PENDING" "$DATED" || ! node -e 'try { if (JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).databaseDump === process.argv[2]) process.exit(0); } catch {} process.exit(1)' "$PENDING" "$NAME"; then
    fail "could not pin this run's Drive manifest"
  elif ! rclone copy "$DRIVE_DIR/files" "$BACKUP_REMOTE/drive/files" --exclude '*.partial' --quiet >/dev/null 2>&1; then
    fail "rclone copy drive"
  elif ! rclone copyto "$DATED" "$BACKUP_REMOTE/db/paired/$NAME.manifest.json" --immutable --checksum --quiet >/dev/null 2>&1; then
    fail "rclone publish dated manifest"
  elif ! remote_matches "$BACKUP_REMOTE/db/paired/$NAME.manifest.json" "$DATED"; then
    fail "remote dated manifest differs or could not be read"
  elif ! REMOTE_STAGE="$(mktemp -d "$DB_DIR/.snapshot-XXXXXX")" || ! preserve_previous_manifest "$REMOTE_STAGE"; then
    fail "could not preserve previous Drive manifest (dated backup published)"
  elif ! rclone copyto "$PENDING" "$BACKUP_REMOTE/drive/manifest.json" --ignore-times --quiet >/dev/null 2>&1; then
    fail "rclone promote latest manifest (dated backup published)"
  elif ! mv -f -- "$PENDING" "$DRIVE_DIR/manifest.json"; then
    fail "could not advance local Drive manifest"
  else
    log "paired database dump and Drive copy published to the backup box"
  fi
fi

# ---- 4. retention (only after a new good pair was published) ----------------------------------
if [[ ${#FAILED[@]} -eq 0 ]]; then
  if ! rclone delete "$BACKUP_REMOTE/db" --min-age "${KEEP_REMOTE}d" --include '*.dump.age*' --quiet; then
    fail "rclone retention"
  fi
  find "$DB_DIR" -maxdepth 1 -type f -name 'mosaid-*.dump.age*' -mtime "+$KEEP_LOCAL" -print -delete | sed 's/^/removed old local dump: /'
fi

# The DB and Drive publication have already run. Register failure cannot cancel either upload.
register_failed=false
if [[ "$new_dump" == true && -n "${BACKUP_REMOTE:-}" ]] && ! /srv/deploy/issue-register.sh publish; then
  register_failed=true
  log "FAILED: issued-number register publication (backup artifacts retained)"
fi

# ---- 5. result ---------------------------------------------------------------------------------
STATUS_FILE=/backup/last-status
if [[ ${#FAILED[@]} -gt 0 ]]; then
  msg="Mosaid backup FAILED on $(hostname) at $STAMP: $(IFS='; '; echo "${FAILED[*]}")"
  printf 'failed %s %s\n' "$STAMP" "$(IFS='; '; echo "${FAILED[*]}")" > "$STATUS_FILE"
  if [[ "$new_dump" == true ]]; then
    if ! node -e '
      const fs = require("node:fs"), [path, databaseDump, ...failures] = process.argv.slice(1);
      let report = { databaseDump };
      if (fs.existsSync(path)) report = JSON.parse(fs.readFileSync(path, "utf8"));
      const temp = path + ".pending";
      fs.writeFileSync(temp, JSON.stringify({ ...report, failures }) + "\n", { flag: "w", mode: 0o600 });
      fs.renameSync(temp, path);
    ' "$REPORT" "$NAME" "${FAILED[@]}" 2>/dev/null; then
      log "FAILED: could not record backup report"
    fi
  fi
  /srv/deploy/alert.sh "$msg"
  log "done with ${#FAILED[@]} failure(s)"
  exit 1
fi
printf 'ok %s\n' "$STAMP" > "$STATUS_FILE"
# 1481: size & sha256 of the encrypted dump (numbers + hex only, no paths/secrets) for ops_heartbeats / /v1/public/ops-status.
dump_size="$(stat -c %s "$DUMP" 2>/dev/null || true)"
dump_sha="$(awk 'NR==1 { print $1 }' "$DUMP.sha256" 2>/dev/null || true)"
if [[ "$dump_size" =~ ^[0-9]{1,18}$ && "$dump_sha" =~ ^[0-9a-fA-F]{64}$ ]]; then
  printf 'size=%s sha256=%s\n' "$dump_size" "$dump_sha" > /backup/last-meta
fi
# Dead-man inputs: the time of the last GOOD backup (check-backup.sh alerts when it gets old) and an
# optional outside heartbeat (alerts by itself when pings stop, even if this server is down).
date -u +%s > /backup/last-ok
if [[ -n "${BACKUP_HEARTBEAT_URL:-}" ]]; then
  if curl -fsS -m 20 -o /dev/null "$BACKUP_HEARTBEAT_URL"; then log "heartbeat sent"; else log "heartbeat ping failed (the outside check will alert)"; fi
fi
if [[ "$register_failed" == true ]]; then
  exit 1
fi
log "done, all steps ok"
