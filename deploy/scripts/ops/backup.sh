#!/usr/bin/env bash
# Nightly backup (A11, Ali's decision 3, Verdict D1 point 6). Runs inside the `ops` container
# (deploy/mosaid.sh backup, from the systemd timer). Steps:
#   1. Database: pg_dump (custom format) as erp_migrator, encrypted on the fly with age to the PUBLIC
#      key AGE_RECIPIENT. The plain dump never touches a disk. Only Ali's private key opens it.
#   2. Drive: `drive-backup export` (api/src/cli/drive-backup.ts) into /backup/drive. Files stay
#      encrypted (master key); exit code 2 = files of REAL companies missing on disk -> counted as a failure
#      (missing blobs of registered test companies are a warning only).
#   3. Off the box: rclone copies both to BACKUP_REMOTE (any rclone remote: sftp, S3, WebDAV, ...;
#      settings from RCLONE_CONFIG_* in the env file). No remote = failure (never silently local only).
#   4. Retention: local dumps older than BACKUP_KEEP_LOCAL_DAYS, remote dumps older than
#      BACKUP_KEEP_REMOTE_DAYS are removed. The Drive copy is never pruned (files never change).
#   5. Any failure -> exit code != 0 and the alert hook (alert.sh: webhook; e-mail placeholder);
#      the systemd unit also alerts on any non-zero exit (OnFailure). Success -> /backup/last-ok
#      (read by check-backup.sh, the dead-man check) + optional BACKUP_HEARTBEAT_URL ping.
# Prints names, sizes and counts only; never a key, a password or file content.
set -uo pipefail

: "${DATABASE_ADMIN_URL:?}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DB_DIR=/backup/db
DRIVE_DIR=/backup/drive
KEEP_LOCAL="${BACKUP_KEEP_LOCAL_DAYS:-7}"
KEEP_REMOTE="${BACKUP_KEEP_REMOTE_DAYS:-30}"
FAILED=()

log() { printf '%s backup: %s\n' "$(date -u +%FT%TZ)" "$*"; }
fail() { FAILED+=("$1"); log "FAILED: $1"; }

umask 077
mkdir -p "$DB_DIR" "$DRIVE_DIR"

# ---- 1. database dump, encrypted ----------------------------------------------------------------
DUMP="$DB_DIR/mosaid-$STAMP.dump.age"
if [[ -z "${AGE_RECIPIENT:-}" ]]; then
  fail "AGE_RECIPIENT not set (public key of the backup key pair)"
else
  if pg_dump --format=custom --compress=6 --no-password -d "$DATABASE_ADMIN_URL" \
      | age --encrypt --recipient "$AGE_RECIPIENT" --output "$DUMP.partial"; then
    mv "$DUMP.partial" "$DUMP"
    (cd "$DB_DIR" && sha256sum "$(basename "$DUMP")" > "$(basename "$DUMP").sha256")
    log "database dump $(basename "$DUMP") ($(stat -c %s "$DUMP") bytes, encrypted)"
  else
    rm -f "$DUMP.partial"
    fail "pg_dump or age"
  fi
fi

# ---- 2. Drive copy (encrypted by the master key) ------------------------------------------------
out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-backup.ts export --out "$DRIVE_DIR" 2>&1)"
code=$?
log "$out"
# Missing blobs of TEST companies are only a warning (listed as missingTest in the manifest).
if grep -q '^WARNING:' <<<"$out"; then log "warning: drive export found file rows of test companies without a blob on disk (not a failure)"; fi
if [[ $code -eq 2 ]] && grep -q '^ERROR:.*do not match' <<<"$out"; then fail "drive export: files on disk do not match their recorded sha256 (manifest: mismatch; missing ones are listed too)"
elif [[ $code -eq 2 ]]; then fail "drive export: files missing on disk"
elif [[ $code -ne 0 ]]; then fail "drive export (exit $code)"
fi

# ---- 3. off the box ----------------------------------------------------------------------------
if [[ -z "${BACKUP_REMOTE:-}" ]]; then
  fail "BACKUP_REMOTE not set: the copy stays on this server only"
else
  if rclone copy "$DB_DIR" "$BACKUP_REMOTE/db" --include '*.dump.age' --include '*.dump.age.sha256' --quiet; then
    log "database dumps copied to the backup box"
  else
    fail "rclone copy db"
  fi
  if [[ -f "$DRIVE_DIR/manifest.json" ]]; then
    if rclone copy "$DRIVE_DIR" "$BACKUP_REMOTE/drive" --exclude '*.partial' --quiet; then
      log "drive copy copied to the backup box"
    else
      fail "rclone copy drive"
    fi
  fi
  # ---- 4b. remote retention (dumps only)
  if ! rclone delete "$BACKUP_REMOTE/db" --min-age "${KEEP_REMOTE}d" --include '*.dump.age*' --quiet; then
    fail "rclone retention"
  fi
fi

# ---- 4a. local retention -----------------------------------------------------------------------
find "$DB_DIR" -maxdepth 1 -type f -name 'mosaid-*.dump.age*' -mtime "+$KEEP_LOCAL" -print -delete | sed 's/^/removed old local dump: /'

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
