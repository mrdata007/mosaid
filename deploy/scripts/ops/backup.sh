#!/usr/bin/env bash
# Nightly backup (A11, Ali's decision 3, Verdict D1 point 6). Runs inside the `ops` container
# (deploy/mosaid.sh backup, from the systemd timer). Steps:
#   1. Database and Drive: drive-backup export-pair holds one read-only snapshot while pg_dump and
#      the Drive reader run. The custom dump streams through age; Drive blobs stay encrypted.
#   2. Off the box: rclone copies the encrypted blobs, the dump and checksum, then the paired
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
if ! { exec {BACKUP_LOCK_FD}>>/backup/.backup.lock && flock "$BACKUP_LOCK_FD"; }; then
  log "FAILED: could not lock the backup volume"
  /srv/deploy/alert.sh "Mosaid backup FAILED on $(hostname): could not lock the backup volume"
  exit 1
fi
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
UPLOAD_MANIFEST=
trap 'if [[ -n "$UPLOAD_MANIFEST" ]]; then rm -f -- "$UPLOAD_MANIFEST"; fi' EXIT

# ---- 1. database and Drive from one snapshot ---------------------------------------------------
DUMP="$DB_DIR/mosaid-$STAMP.dump.age"
NAME="$(basename "$DUMP")"
if [[ -z "${AGE_RECIPIENT:-}" ]]; then
  fail "AGE_RECIPIENT not set (public key of the backup key pair)"
else
  out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-backup.ts export-pair --out "$DRIVE_DIR" --dump "$DUMP" 2>&1)"
  code=$?
  log "$out"
  if [[ $code -eq 2 ]] && grep -q '^ERROR:.*do not match' <<<"$out"; then
    fail "drive export: files on disk do not match their recorded sha256"
  elif [[ $code -eq 2 ]]; then
    fail "drive export: files missing on disk"
  elif [[ $code -ne 0 ]]; then
    fail "encrypted snapshot export (exit $code)"
  else
    log "database dump $NAME ($(stat -c %s "$DUMP") bytes, encrypted)"
  fi
fi

# ---- 2. off the box ---------------------------------------------------------------------------
if [[ ${#FAILED[@]} -eq 0 ]]; then
  if [[ -z "${BACKUP_REMOTE:-}" ]]; then
    fail "BACKUP_REMOTE not set: the copy stays on this server only"
  elif ! UPLOAD_MANIFEST="$(mktemp /backup/.manifest-upload-XXXXXXXX)" \
       || ! cp "$DRIVE_DIR/manifest.json" "$UPLOAD_MANIFEST" \
       || ! node -e 'try { if (JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).databaseDump === process.argv[2]) process.exit(0); } catch {} process.exit(1)' "$UPLOAD_MANIFEST" "$NAME"; then
    fail "could not pin this run's Drive manifest"
  elif ! rclone copy "$DRIVE_DIR/files" "$BACKUP_REMOTE/drive/files" --exclude '*.partial' --quiet; then
    fail "rclone copy drive"
  # First-upgrade restore without a pair marker still looks only for legacy dumps in /db.
  elif ! rclone copy "$DB_DIR" "$BACKUP_REMOTE/db/paired" --include "$NAME" --include "$NAME.sha256" --quiet; then
    fail "rclone copy db"
  elif ! rclone copyto "$UPLOAD_MANIFEST" "$BACKUP_REMOTE/drive/manifest.json" --ignore-times --quiet; then
    fail "rclone publish manifest"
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
