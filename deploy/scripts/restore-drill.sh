#!/usr/bin/env bash
# Restore drill (A11, Verdict D1 point 6): rebuild a FRESH database + Drive files from the backup
# box, in a separate compose project (default `mosaid-drill`: its own volumes, no published port),
# then start the API on it and check it. The live stack (project `mosaid`) is never touched.
# Run it on a second machine (the real drill) or on the server itself. Needs:
#   MOSAID_ENV_FILE    env file with FILES_MASTER_KEY (Ali's copy), BACKUP_REMOTE + RCLONE_CONFIG_*,
#                      and any DB passwords (a fresh database is created with them)
#   AGE_IDENTITY_FILE  Ali's PRIVATE backup key file (age-keygen output). Read here, handed to the
#                      restore container through its environment for this run only, never stored.
# Optional: DRILL_TOKEN + DRILL_FILE_ID + DRILL_FILE_SHA256 = also download that Drive file through
#           the restored API. RESTORE_DUMP selects the encrypted dump by its file name.
#           RESTORE_DB_ONLY=1 explicitly allows verified earlier Drive recovery, with warnings.
#           DRILL_DOCUMENT_ID + DRILL_EXPECT_VERSION check which version is current in the restored catalog.
#           DRILL_KEEP=1 leaves the drill project running (remove later: docker compose -p mosaid-drill down -v).
# Steps and checks: deploy/scripts/ops/restore.sh (dump sha256, row counts, Drive sha256, files
# table == files checksum) + migrations "up to date" + API healthy as erp_api + /healthz.
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"  # pwd -W: C:/... path for docker.exe under Git Bash
export MOSAID_ENV_FILE="${MOSAID_ENV_FILE:-/etc/mosaid/mosaid.env}"
PROJECT="${DRILL_PROJECT:-mosaid-drill}"
if [[ "$PROJECT" == mosaid || "$PROJECT" == "${MOSAID_PROJECT:-mosaid}" ]]; then echo "refused: the drill never runs in the live project" >&2; exit 1; fi
: "${AGE_IDENTITY_FILE:?set AGE_IDENTITY_FILE to the private backup key file}"
AGE_IDENTITY="$(grep -E '^AGE-SECRET-KEY-' "$AGE_IDENTITY_FILE" | head -n 1)"
[[ -n "$AGE_IDENTITY" ]] || { echo "no AGE-SECRET-KEY line in $AGE_IDENTITY_FILE" >&2; exit 1; }
export AGE_IDENTITY

DC=(docker compose -p "$PROJECT" --env-file "$MOSAID_ENV_FILE" -f "$HERE/../docker-compose.prod.yml")
if [[ -n "${MOSAID_COMPOSE_EXTRA:-}" ]]; then
  IFS=, read -ra extra <<< "$MOSAID_COMPOSE_EXTRA"
  for f in "${extra[@]}"; do DC+=(-f "$f"); done
fi
log() { printf '%s drill: %s\n' "$(date -u +%FT%TZ)" "$*"; }
cleanup() {
  if [[ "${DRILL_KEEP:-0}" != 1 ]]; then
    "${DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
    log "drill project $PROJECT removed"
  fi
}
trap cleanup EXIT

log "start (project $PROJECT, fresh volumes)"
"${DC[@]}" --profile ops down -v --remove-orphans >/dev/null 2>&1 || true
"${DC[@]}" up -d --wait db
log "fresh database ready"

"${DC[@]}" run --rm -T -e AGE_IDENTITY -e RESTORE_DUMP -e RESTORE_DB_ONLY \
  -e "MOSAID_OPS_PROJECT=$PROJECT" -e MOSAID_RESTORE_PURPOSE=drill ops /srv/deploy/restore.sh

"${DC[@]}" up -d --wait api
log "migrations on the restored database: $("${DC[@]}" logs --no-log-prefix migrate | tail -n 1)"
log "API healthy on the restored data (runs as erp_api, Drive master key opened the restored company keys)"
health="$("${DC[@]}" exec -T api node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>r.text()).then(t=>console.log(t))")"
log "healthz: $health"
[[ "$health" == '{"ok":true'* ]] || { log "FAILED: healthz"; exit 1; }

if [[ -n "${DRILL_TOKEN:-}" && -n "${DRILL_FILE_ID:-}" ]]; then
  export DRILL_TOKEN DRILL_FILE_ID DRILL_FILE_SHA256
  got="$("${DC[@]}" run --rm -T -e DRILL_TOKEN -e DRILL_FILE_ID -e DRILL_DOCUMENT_ID -e DRILL_EXPECT_VERSION ops node -e "
    (async () => {
      const headers = { authorization: 'Bearer ' + process.env.DRILL_TOKEN };
      if (process.env.DRILL_EXPECT_VERSION) {
        const doc = await fetch('http://api:8080/v1/op/drive_documents.get', {
          method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
          body: JSON.stringify({ id: process.env.DRILL_DOCUMENT_ID }),
        });
        const { data } = await doc.json();
        if (!doc.ok || data?.currentVersion !== Number(process.env.DRILL_EXPECT_VERSION) || data.fileId !== process.env.DRILL_FILE_ID) {
          throw new Error('restored Drive document version differs');
        }
      }
      const r = await fetch('http://api:8080/v1/files/' + process.env.DRILL_FILE_ID, { headers });
      const b = Buffer.from(await r.arrayBuffer());
      console.log(r.status + ' ' + require('node:crypto').createHash('sha256').update(b).digest('hex'));
    })();
  " 2>/dev/null || true)"
  if [[ "$got" == "200 ${DRILL_FILE_SHA256:-}" ]]; then
    log "Drive file $DRILL_FILE_ID downloaded through the restored API, sha256 matches"
    if [[ -n "${DRILL_EXPECT_VERSION:-}" ]]; then log "restored Drive document is at version $DRILL_EXPECT_VERSION"; fi
  else
    log "FAILED: Drive file through the restored API -> $got"
    exit 1
  fi
fi
log "RESTORE DRILL PASSED"
