#!/usr/bin/env bash
# Nightly backup (A11, Ali's decision 3, Verdict D1 point 6). Runs inside the `ops` container
# (deploy/mosaid.sh backup, from the systemd timer). Steps:
#   1. Database and Drive: drive-backup export-pair holds one read-only snapshot while pg_dump and
#      the Drive reader run. The custom dump streams through age; Drive blobs stay encrypted.
#   2. Off the box: rclone copies the dump and checksum, then the encrypted blobs and the paired
#      latest manifest. No remote = failure (never silently local only).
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
if [[ -e "$DUMP" || -L "$DUMP" || -e "$DUMP.sha256" || -L "$DUMP.sha256" || -e "$REPORT" || -L "$REPORT" ]]; then
  fail "backup stamp already exists"
elif [[ -z "${AGE_RECIPIENT:-}" ]]; then
  fail "AGE_RECIPIENT not set (public key of the backup key pair)"
else
  trap 'rm -f -- "$PENDING"' EXIT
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
  elif ! rclone copy "$DB_DIR" "$BACKUP_REMOTE/db/paired" --include "$NAME" --include "$NAME.sha256" --quiet >/dev/null 2>&1; then
    fail "rclone copy db"
  fi
fi
if [[ ${#FAILED[@]} -eq 0 ]]; then
  if ! node -e 'try { if (JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).databaseDump === process.argv[2]) process.exit(0); } catch {} process.exit(1)' "$PENDING" "$NAME"; then
    fail "could not pin this run's Drive manifest"
  elif ! rclone copy "$DRIVE_DIR/files" "$BACKUP_REMOTE/drive/files" --exclude '*.partial' --quiet >/dev/null 2>&1; then
    fail "rclone copy drive"
  elif ! rclone copyto "$PENDING" "$BACKUP_REMOTE/drive/manifest.json" --ignore-times --quiet >/dev/null 2>&1; then
    fail "rclone publish manifest"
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
# Dead-man inputs: the time of the last GOOD backup (check-backup.sh alerts when it gets old) and an
# optional outside heartbeat (alerts by itself when pings stop, even if this server is down).
date -u +%s > /backup/last-ok
if [[ -n "${BACKUP_HEARTBEAT_URL:-}" ]]; then
  if curl -fsS -m 20 -o /dev/null "$BACKUP_HEARTBEAT_URL"; then log "heartbeat sent"; else log "heartbeat ping failed (the outside check will alert)"; fi
fi
log "done, all steps ok"
