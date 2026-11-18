#!/usr/bin/env bash
# Makes the two keys Ali keeps (A11). Run it on ALI'S OWN computer (Docker needed), never on the
# server, and never paste the output into a chat:
#   deploy/scripts/make-keys.sh <folder>
# Writes into <folder> (created, owner-only):
#   files-master-key.txt   FILES_MASTER_KEY: goes into the server env file AND two copies with Ali
#   backup-key.txt         the age key pair: the "public key: age1..." line -> AGE_RECIPIENT in the
#                          server env file; the AGE-SECRET-KEY line stays with Ali ONLY (two copies)
# Refuses to overwrite existing files.
set -euo pipefail
export MSYS_NO_PATHCONV=1
OUT="${1:?usage: make-keys.sh <folder>}"
IMAGE="${MOSAID_OPS_IMAGE:-mosaid-ops:local}"
mkdir -p "$OUT"
chmod 700 "$OUT" 2>/dev/null || true
for f in files-master-key.txt backup-key.txt; do
  [[ ! -e "$OUT/$f" ]] || { echo "refused: $OUT/$f exists" >&2; exit 1; }
done
umask 077
docker run --rm "$IMAGE" node -e "console.log(require('crypto').randomBytes(32).toString('base64'))" > "$OUT/files-master-key.txt"
docker run --rm "$IMAGE" age-keygen > "$OUT/backup-key.txt" 2>/dev/null
echo "written: $OUT/files-master-key.txt and $OUT/backup-key.txt"
echo "AGE_RECIPIENT for the server env file: $(grep -o 'age1[0-9a-z]*' "$OUT/backup-key.txt" | head -n 1)"
echo "Now: copy both files to the password manager, print them, put the paper in a safe place."
