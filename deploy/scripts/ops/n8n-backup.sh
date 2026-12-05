#!/usr/bin/env bash
# n8n's data folder in the nightly encrypted backup (docs/deploy/n8n.md). Runs inside the `ops` container;
# `deploy/mosaid.sh backup` (and `deploy/mosaid.sh n8n-backup`) calls it. The folder holds n8n's SQLite database
# (workflows, saved credentials already encrypted by N8N_ENCRYPTION_KEY, owner account, failed runs of the last 7
# days) and a few small files. The tar is encrypted with age (public key AGE_RECIPIENT, like the database dump):
# it holds prospects' data, so it never touches a disk in clear.
#   snapshot             /data/n8n (mounted read-only) -> tar | age -> /backup/n8n/n8n-<UTC stamp>.tar.age
#                        (+ .sha256, + .info = the n8n image the copy was made with). deploy/mosaid.sh PAUSES the n8n
#                        container around this step (a few seconds): SQLite in WAL mode copied while n8n writes can
#                        be torn. A folder with no database yet (n8n never started) is not an error: nothing to save.
#   ship                 copies the encrypted files to $BACKUP_REMOTE/n8n/, checks them, then prunes: local copies
#                        older than BACKUP_KEEP_LOCAL_DAYS, remote ones older than BACKUP_KEEP_REMOTE_DAYS, never the
#                        newest 3 whatever their age.
#   restore <name|latest> <target dir>
#                        Disaster recovery / rollback: fetches the copy from the box, checks its sha256, decrypts it
#                        with AGE_IDENTITY (Ali's PRIVATE backup key, for this run only) into <target dir>, which must
#                        be empty unless N8N_RESTORE_WIPE=1 (then it is emptied first). Run it with n8n STOPPED:
#                        `deploy/mosaid.sh n8n-restore` does the whole thing.
# Prints names, sizes and counts only; never a key or file content. A failure alerts (alert.sh) and exits non-zero.
set -uo pipefail

N8N_SRC="${N8N_SRC:-/data/n8n}"
OUT_DIR="${N8N_BACKUP_DIR:-/backup/n8n}"
KEEP_LOCAL="${BACKUP_KEEP_LOCAL_DAYS:-7}"
KEEP_REMOTE="${BACKUP_KEEP_REMOTE_DAYS:-30}"
ALERT="${N8N_ALERT_CMD:-/srv/deploy/alert.sh}"
log() { printf '%s n8n-backup: %s\n' "$(date -u +%FT%TZ)" "$*"; }
die() {
  log "FAILED: $1"
  "$ALERT" "Mosaid n8n backup FAILED on $(hostname): $1" || true
  exit 1
}
umask 077
mode="${1:-}"

remote_matches() { rclone cat "$1" 2>/dev/null | cmp -s - "$2"; }

# old_names "<copy names, one per line>" <days>: the names older than <days> by their stamp, never the newest 3.
KEEP_NEWEST=3
old_names() {
  local cutoff
  cutoff="$(date -u -d "-$2 days" +%Y%m%dT%H%M%SZ)" || return 1
  printf '%s\n' "$1" | grep -E '^n8n-[0-9]{8}T[0-9]{6}Z\.tar\.age$' | sort | head -n "-$KEEP_NEWEST" | awk -v c="$cutoff" '{ s = substr($0, 5, 16); if (s < c) print $0 }'
}

case "$mode" in
  snapshot)
    [[ -n "${AGE_RECIPIENT:-}" ]] || die "AGE_RECIPIENT not set (public key of the backup key pair)"
    if [[ ! -s "$N8N_SRC/database.sqlite" ]]; then
      log "no n8n database yet in $N8N_SRC: nothing to back up"
      exit 0
    fi
    mkdir -p "$OUT_DIR" || die "cannot create $OUT_DIR"
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    name="n8n-$stamp.tar.age"
    partial="$OUT_DIR/.$name.partial"
    [[ ! -e "$OUT_DIR/$name" ]] || die "backup stamp already exists"
    # Clear partial files of a run that was killed.
    find "$OUT_DIR" -maxdepth 1 -type f -name '.n8n-*.partial' -delete
    tar -C "$N8N_SRC" -cf - . | age --encrypt --recipient "$AGE_RECIPIENT" --output "$partial"
    st=("${PIPESTATUS[@]}")
    if [[ "${st[0]}" -ne 0 || "${st[1]}" -ne 0 || ! -s "$partial" ]]; then
      rm -f -- "$partial"
      die "n8n data copy (tar exit ${st[0]}, age exit ${st[1]})"
    fi
    mv -f -- "$partial" "$OUT_DIR/$name" || die "could not store $name"
    (cd "$OUT_DIR" && sha256sum "$name" > "$name.sha256") || die "could not write the checksum of $name"
    printf 'stamp=%s\nimage=%s\n' "$stamp" "${N8N_IMAGE:-unknown}" > "$OUT_DIR/$name.info"
    log "n8n data $name ($(stat -c %s "$OUT_DIR/$name") bytes, encrypted, image ${N8N_IMAGE:-unknown})"
    ;;

  ship)
    [[ -d "$OUT_DIR" ]] || { log "nothing to ship ($OUT_DIR does not exist yet)"; exit 0; }
    [[ -n "${BACKUP_REMOTE:-}" ]] || die "BACKUP_REMOTE not set: the n8n copy stays on this server only"
    shopt -s nullglob
    files=("$OUT_DIR"/n8n-????????T??????Z.tar.age)
    [[ ${#files[@]} -gt 0 ]] || { log "no n8n copy to ship"; exit 0; }
    # Only what is not on the box yet (immutable: a copy already there is never rewritten).
    rclone copy "$OUT_DIR" "$BACKUP_REMOTE/n8n" --include 'n8n-????????T??????Z.tar.age*' --immutable --checksum --quiet >/dev/null 2>&1 \
      || die "rclone copy n8n"
    # The newest copy and its checksum must read back identical from the box.
    newest="$(basename "${files[-1]}")"
    remote_matches "$BACKUP_REMOTE/n8n/$newest.sha256" "$OUT_DIR/$newest.sha256" || die "remote n8n checksum sidecar differs or could not be read"
    remote_matches "$BACKUP_REMOTE/n8n/$newest" "$OUT_DIR/$newest" || die "remote n8n copy differs or could not be read"
    log "n8n copy $newest published to the backup box (${#files[@]} local copies)"
    # Retention by the age in the name, but the newest KEEP_NEWEST copies stay whatever their age (backups that stopped
    # must never end with every copy deleted).
    remote_old="$(old_names "$(rclone lsf "$BACKUP_REMOTE/n8n" --files-only --include 'n8n-????????T??????Z.tar.age' 2>/dev/null)" "$KEEP_REMOTE")" || die "rclone listing (n8n retention)"
    while IFS= read -r old; do
      [[ -n "$old" ]] || continue
      for suffix in "" .sha256 .info; do rclone deletefile "$BACKUP_REMOTE/n8n/$old$suffix" --quiet >/dev/null 2>&1 || true; done
      log "removed old n8n copy on the box: $old"
    done <<< "$remote_old"
    local_old="$(old_names "$(cd "$OUT_DIR" && ls -1 n8n-????????T??????Z.tar.age 2>/dev/null)" "$KEEP_LOCAL")"
    while IFS= read -r old; do
      [[ -n "$old" ]] || continue
      rm -f -- "$OUT_DIR/$old" "$OUT_DIR/$old.sha256" "$OUT_DIR/$old.info"
      echo "removed old local n8n copy: $old"
    done <<< "$local_old"
    ;;

  restore)
    which="${2:-}"; target="${3:-}"
    : "${AGE_IDENTITY:?pass AGE_IDENTITY (the private backup key) for this run}" "${BACKUP_REMOTE:?set BACKUP_REMOTE (where the backups are)}"
    [[ -n "$which" && "$target" == /* && "$target" != / && -d "$target" ]] || { log "usage: n8n-backup.sh restore <name|latest> <existing absolute target dir>" >&2; exit 2; }
    work="$(mktemp -d /tmp/n8n-restore-XXXXXXXX)" || exit 1
    trap 'rm -rf -- "$work"' EXIT
    if [[ "$which" == latest ]]; then
      which="$(rclone lsf "$BACKUP_REMOTE/n8n" --files-only --include 'n8n-????????T??????Z.tar.age' 2>/dev/null | sort | tail -n 1)"
      [[ -n "$which" ]] || { log "REFUSED: no n8n copy on the backup box"; exit 3; }
    fi
    [[ "$which" =~ ^n8n-[0-9]{8}T[0-9]{6}Z\.tar\.age$ ]] || { log "REFUSED: not an n8n copy name: $which"; exit 2; }
    if [[ -n "$(find "$target" -mindepth 1 -maxdepth 1 -print -quit)" && "${N8N_RESTORE_WIPE:-0}" != 1 ]]; then
      log "REFUSED: $target is not empty (N8N_RESTORE_WIPE=1 empties it first)"; exit 3
    fi
    rclone copyto "$BACKUP_REMOTE/n8n/$which" "$work/$which" --quiet || { log "FAILED: could not fetch $which"; exit 1; }
    rclone copyto "$BACKUP_REMOTE/n8n/$which.sha256" "$work/$which.sha256" --quiet || { log "FAILED: could not fetch the checksum of $which"; exit 1; }
    (cd "$work" && sha256sum --quiet -c "$which.sha256") || { log "FAILED: $which does not match its checksum (nothing was changed)"; exit 1; }
    # Decrypt and unpack into a side folder first: the target is only touched once the whole archive was good.
    mkdir "$work/out"
    if ! age --decrypt --identity <(printf '%s\n' "$AGE_IDENTITY") "$work/$which" | tar --no-same-owner -C "$work/out" -xf -; then
      log "FAILED: could not decrypt / unpack $which (nothing was changed)"; exit 1
    fi
    [[ -s "$work/out/database.sqlite" ]] || { log "FAILED: $which holds no database.sqlite (nothing was changed)"; exit 1; }
    find "$target" -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || { log "FAILED: could not empty $target"; exit 1; }
    (cd "$work/out" && tar -cf - .) | tar --no-same-owner -C "$target" -xf - || { log "FAILED: could not write into $target"; exit 1; }
    log "restored $which into $target ($(find "$target" -type f | wc -l | tr -d ' ') files). Start n8n with the image named in $which.info on the box."
    ;;

  *)
    echo "usage: n8n-backup.sh snapshot | ship | restore <name|latest> <target dir>" >&2
    exit 2
    ;;
esac
