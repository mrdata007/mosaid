#!/usr/bin/env bash
# n8n backup round trip (CI job "Encrypted backup and restore drill", after localtest.sh; also by hand, needs
# Docker and the image mosaid-ops:local, which carries age + rclone + tar):
#   deploy/scripts/ops/n8n-backup.sh runs for real, in the ops image, with a real age key pair and a local folder
#   as the backup box (no network):
#   snapshot -> encrypted, no clear text in the file; ship -> on the box; restore -> identical folder;
#   a non-empty target is refused without N8N_RESTORE_WIPE=1; a damaged copy is refused and changes nothing;
#   a folder with no database is "nothing to back up" (not a failure); a missing key alerts and fails.
#   bash deploy/test/n8n-backup.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
dpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
IMAGE="${MOSAID_OPS_IMAGE:-mosaid-ops:local}"
SCRIPT="$(dpath "$ROOT/deploy/scripts/ops/n8n-backup.sh")"

LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
docker run --rm -i --network none -v "$SCRIPT:/srv/n8n-backup.sh:ro" "$IMAGE" bash -s 2>&1 <<'INNER' | tee "$LOG"
set -euo pipefail
fail=0
bad() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }
T=/tmp/n8ntest; mkdir -p "$T"/src/sub "$T"/backup "$T"/box "$T"/restore "$T"/restore2
export N8N_SRC="$T/src" N8N_BACKUP_DIR="$T/backup/n8n" BACKUP_REMOTE="$T/box" BACKUP_KEEP_LOCAL_DAYS=7 BACKUP_KEEP_REMOTE_DAYS=30
cat > "$T/alert" <<'A'
#!/bin/sh
echo "$1" >> /tmp/n8ntest/alerts
A
chmod +x "$T/alert"; export N8N_ALERT_CMD="$T/alert"
age-keygen -o "$T/key.txt" 2>/dev/null
export AGE_RECIPIENT="$(age-keygen -y "$T/key.txt")"
AGE_IDENTITY="$(cat "$T/key.txt")"
B=/srv/n8n-backup.sh

# a folder as n8n leaves it: database + WAL, config, a subfolder; a marker that must never appear in clear
head -c 200000 /dev/urandom > "$T/src/database.sqlite"
printf 'SECRET-MARKER-%s' "prospect-data" >> "$T/src/database.sqlite"
head -c 4000 /dev/urandom > "$T/src/database.sqlite-wal"
printf '{"x":1}' > "$T/src/config"; printf 'a' > "$T/src/sub/file"

# 1. snapshot
N8N_IMAGE=n8nio/n8n:0.0.0@sha256:test bash $B snapshot
f="$(ls "$T"/backup/n8n/n8n-*.tar.age)"; name="$(basename "$f")"
[ -s "$f" ] && ok "snapshot wrote $name" || bad "no snapshot file"
[ -s "$f.sha256" ] && (cd "$T/backup/n8n" && sha256sum --quiet -c "$name.sha256") && ok "checksum sidecar verifies" || bad "checksum sidecar"
grep -q 'image=n8nio/n8n:0.0.0@sha256:test' "$f.info" && ok ".info names the image" || bad ".info"
grep -aq 'SECRET-MARKER' "$f" && bad "clear text found inside the encrypted copy" || ok "no clear text inside the encrypted copy"
ls -A "$T/backup/n8n" | grep -q '^\.' && bad "a partial file was left behind" || ok "no partial file left"
[ "$(stat -c %a "$f")" = 600 ] && ok "copy is chmod 600" || bad "copy mode $(stat -c %a "$f")"

# 2. ship
bash $B ship
for x in "$name" "$name.sha256" "$name.info"; do [ -s "$T/box/n8n/$x" ] && ok "on the box: $x" || bad "missing on the box: $x"; done
bash $B ship && ok "shipping twice is harmless" || bad "second ship failed"

# 3. restore
AGE_IDENTITY="$AGE_IDENTITY" bash $B restore latest "$T/restore"
diff -r "$T/src" "$T/restore" >/dev/null && ok "restored folder is identical (latest)" || bad "restored folder differs"
echo stray > "$T/restore2/old-file"
if AGE_IDENTITY="$AGE_IDENTITY" bash $B restore "$name" "$T/restore2"; then bad "restore into a non-empty folder was allowed"; else [ $? -eq 3 ] && ok "non-empty target refused (exit 3)" || bad "wrong exit code"; fi
[ -f "$T/restore2/old-file" ] && ok "refused restore changed nothing" || bad "refused restore touched the target"
AGE_IDENTITY="$AGE_IDENTITY" N8N_RESTORE_WIPE=1 bash $B restore "$name" "$T/restore2"
diff -r "$T/src" "$T/restore2" >/dev/null && [ ! -e "$T/restore2/old-file" ] && ok "wipe + restore by name: identical, old file gone" || bad "wipe restore"

# 4. a damaged copy on the box, a wrong key, a bad name
cp "$T/box/n8n/$name" "$T/good.age"
# Damage ONE byte for certain: write a byte different from the one that is there. (A fixed 'X' was a no-op about
# 1 time in 64: offset 100 lies in the base64 text of age's header, 'X' is one of its 64 characters; then the
# "damaged" copy was intact, the restore went through, wiped the target and the checks below blamed the wrong key.)
orig="$(dd if="$T/box/n8n/$name" bs=1 skip=100 count=1 2>/dev/null | od -An -tu1 | tr -d ' ')"
printf "\\$(printf '%03o' $(( (orig + 1) % 256 )))" | dd of="$T/box/n8n/$name" bs=1 seek=100 conv=notrunc 2>/dev/null
! cmp -s "$T/good.age" "$T/box/n8n/$name" && ok "the copy on the box is really damaged" || bad "test setup: the damaged copy is identical to the good one"
echo keep > "$T/restore2/keep"
if AGE_IDENTITY="$AGE_IDENTITY" N8N_RESTORE_WIPE=1 bash $B restore "$name" "$T/restore2"; then bad "a damaged copy was restored"; else ok "damaged copy refused"; fi
[ -f "$T/restore2/keep" ] && ok "damaged copy changed nothing in the target" || bad "damaged copy emptied the target"
cp "$T/good.age" "$T/box/n8n/$name"
echo keep > "$T/restore2/keep"   # a fresh marker: this check stands on its own, whatever happened above
age-keygen -o "$T/other.txt" 2>/dev/null
if AGE_IDENTITY="$(cat "$T/other.txt")" N8N_RESTORE_WIPE=1 bash $B restore "$name" "$T/restore2"; then bad "restored with the wrong key"; else ok "wrong key refused"; fi
[ -f "$T/restore2/keep" ] && ok "wrong key changed nothing in the target" || bad "wrong key emptied the target"
if AGE_IDENTITY="$AGE_IDENTITY" bash $B restore '../../etc/passwd' "$T/restore"; then bad "bad name accepted"; else ok "bad copy name refused"; fi
if AGE_IDENTITY="$AGE_IDENTITY" bash $B restore latest /; then bad "target / accepted"; else ok "target / refused"; fi

# 5. no database yet = nothing to do, not a failure; a missing key = alert + failure
: > "$T/alerts"
N8N_SRC="$T/empty" bash $B snapshot && ok "no database: exit 0" || bad "no database treated as failure"
mkdir -p "$T/empty"; N8N_SRC="$T/empty" bash $B snapshot | grep -q 'nothing to back up' && ok "no database: says so" || bad "no database: silent"
if AGE_RECIPIENT= bash $B snapshot; then bad "snapshot without AGE_RECIPIENT succeeded"; else ok "missing AGE_RECIPIENT fails"; fi
grep -q 'n8n backup FAILED' "$T/alerts" && ok "the failure raised an alert" || bad "no alert"
if BACKUP_REMOTE= bash $B ship; then bad "ship without BACKUP_REMOTE succeeded"; else ok "ship without a box fails (never silently local only)"; fi

# 6. retention: old copies go (local and on the box), the newest 3 stay whatever their age
for d in 01 02 03 04 05; do
  for suffix in "" .sha256 .info; do : > "$T/backup/n8n/n8n-202001${d}T000000Z.tar.age$suffix"; done
  touch -d '400 days ago' "$T/backup/n8n/n8n-202001${d}T000000Z.tar.age"
done
bash $B ship >/dev/null
left="$(cd "$T/backup/n8n" && ls n8n-*.tar.age | tr '
' ' ')"
[ "$left" = "n8n-20200104T000000Z.tar.age n8n-20200105T000000Z.tar.age $name " ] && ok "retention: old copies pruned locally, newest 3 kept" || bad "local retention left: $left"
[ ! -e "$T/backup/n8n/n8n-20200101T000000Z.tar.age.sha256" ] && ok "retention: the pruned copy's sidecars went too" || bad "sidecar left behind"
rleft="$(cd "$T/box/n8n" && ls n8n-*.tar.age | tr '
' ' ')"
[ "$rleft" = "n8n-20200104T000000Z.tar.age n8n-20200105T000000Z.tar.age $name " ] && ok "retention: same on the box" || bad "remote retention left: $rleft"
# only old copies on the box (backups stopped): the newest 3 still stay
for x in "$T"/box/n8n/n8n-*; do case "$x" in *"$name"*) rm -f "$x" ;; esac; done
rm -f "$T"/backup/n8n/n8n-*
for d in 01 02 03 04 05; do : > "$T/backup/n8n/n8n-202001${d}T000000Z.tar.age"; : > "$T/box/n8n/n8n-202001${d}T000000Z.tar.age"; done
N8N_SRC="$T/empty" bash $B ship >/dev/null || true
[ "$(ls "$T/box/n8n"/n8n-*.tar.age | wc -l)" -ge 3 ] && ok "retention: backups stopped, the newest copies are never all deleted" || bad "all copies deleted"
[ "$fail" = 0 ] && echo "N8N BACKUP CHECK PASSED" || { echo "N8N BACKUP CHECK FAILED" >&2; exit 1; }
INNER
# A run that printed nothing (no stdin, wrong image) must not pass.
grep -q 'N8N BACKUP CHECK PASSED' "$LOG" || { echo "N8N BACKUP CHECK did not report PASSED" >&2; exit 1; }
