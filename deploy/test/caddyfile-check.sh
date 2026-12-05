#!/usr/bin/env bash
# Caddyfile check (CI job "Caddyfile validates and site headers"; also runnable by hand, needs Docker):
#   1. `caddy validate` on the real deploy/caddy/Caddyfile with dummy values for every {$VAR} it reads.
#      A new {$VAR} in the Caddyfile that has no default and no dummy value below fails here, by name.
#   2. The public-site block ({$SITE_DOMAIN}) is served on a local port from landing/ and its headers are
#      checked: CSP script-src exactly as configured (and every inline script of landing/ is covered by
#      its hash), CORP same-origin on / and /img/favicon_180.png, cross-origin on /img/email/*, nosniff.
# Caddy runs from the SAME image (version + digest) as the deploy web image: the ARG in
# deploy/web.Dockerfile is read, never copied here. Nothing is asked from Let's Encrypt (auto_https off,
# admin off, a plain-HTTP port on 127.0.0.1 only). Takes about 20 s once the image is pulled.
#   bash deploy/test/caddyfile-check.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# Path form Docker understands for bind mounts (Git Bash on Windows needs C:/..., Linux is unchanged).
dpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }

CADDYFILE="$ROOT/deploy/caddy/Caddyfile"
IMAGE="$(sed -n 's/^ARG CADDY_IMAGE=//p' "$ROOT/deploy/web.Dockerfile")"
case "$IMAGE" in caddy:*@sha256:*) ;; *) echo "FAIL cannot read the pinned caddy image (version@digest) from deploy/web.Dockerfile: '$IMAGE'" >&2; exit 2 ;; esac
PORT="${CADDY_CHECK_PORT:-8099}"
NAME="mosaid-caddyfile-check-$$"
fail=0
bad() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }

# Dummy values (reserved names only: example.test, documentation addresses).
DUMMY_VARS=(
  "SITE_DOMAIN=site.example.test"
  "APP_DOMAIN=app.example.test"
  "API_DOMAIN=api.example.test"
  "MCP_DOMAIN=mcp.example.test"
  "ADMIN_DOMAIN=admin.example.test"
  "PORTAL_DOMAIN=portal.example.test"
  "ADMIN_CADDY_ALLOW=192.0.2.0/24 2001:db8::/32"
  "ACME_EMAIL=ops@example.test"
)

WORK="$(mktemp -d)"
cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; rm -rf "$WORK"; }
trap cleanup EXIT

echo "caddy image: $IMAGE"
docker pull -q "$IMAGE" >/dev/null

# ---------------------------------------------------------------- 1. validate the whole Caddyfile
used="$(grep -o '{\$[A-Z_][A-Z0-9_]*\(:[^}]*\)\{0,1\}}' "$CADDYFILE" | sed -e 's/^{\$//' -e 's/}$//' | sort -u)"
env_args=()
for kv in "${DUMMY_VARS[@]}"; do env_args+=(-e "$kv"); done
while IFS= read -r v; do
  [ -n "$v" ] || continue
  case "$v" in *:*) continue ;; esac   # has a default in the Caddyfile
  found=0
  for kv in "${DUMMY_VARS[@]}"; do [ "${kv%%=*}" = "$v" ] && found=1; done
  [ "$found" = 1 ] || bad "the Caddyfile reads {\$$v} (no default) but deploy/test/caddyfile-check.sh has no dummy value for it: add it to DUMMY_VARS"
done <<< "$used"
[ "$fail" = 0 ] || exit 1

if docker run --rm "${env_args[@]}" -v "$(dpath "$CADDYFILE"):/etc/caddy/Caddyfile:ro" "$IMAGE" \
     caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >"$WORK/validate.log" 2>&1; then
  ok "caddy validate: deploy/caddy/Caddyfile is valid ($(echo "$used" | wc -l | tr -d ' ') env names read)"
else
  cat "$WORK/validate.log" >&2
  bad "caddy validate rejected deploy/caddy/Caddyfile"
  exit 1
fi

# ---------------------------------------------------------------- 2. site block headers
# The snippet (no_admin) and the {$SITE_DOMAIN} block, copied as they are; only the address changes.
awk '/^\(no_admin\) \{/ {p=1} p {print} p && /^}/ {p=0}' "$CADDYFILE" > "$WORK/site.part"
awk '/^\{\$SITE_DOMAIN\} \{/ {p=1; print ":'"$PORT"' {"; next} p {print} p && /^}/ {p=0}' "$CADDYFILE" >> "$WORK/site.part"
grep -q '^(no_admin) {' "$WORK/site.part" && grep -q "^:$PORT {" "$WORK/site.part" || { bad "could not extract the no_admin snippet and the {\$SITE_DOMAIN} block from the Caddyfile (layout changed?)"; exit 1; }
{ printf '{\n\tadmin off\n\tauto_https off\n}\n\n'; cat "$WORK/site.part"; } > "$WORK/Caddyfile.site"

docker run -d --name "$NAME" -e API_DOMAIN=api.example.test -p "127.0.0.1:$PORT:$PORT" \
  -v "$(dpath "$WORK/Caddyfile.site"):/etc/caddy/Caddyfile:ro" \
  -v "$(dpath "$ROOT/landing"):/srv/site:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 40); do
  curl -s -o /dev/null "http://127.0.0.1:$PORT/" && break
  sleep 0.5
done
curl -s -o /dev/null "http://127.0.0.1:$PORT/" || { docker logs "$NAME" >&2 || true; bad "the site block did not answer on 127.0.0.1:$PORT"; exit 1; }

hdrs() { curl -s -D - -o /dev/null "http://127.0.0.1:$PORT$1" | tr -d '\r'; }
# values of header $2 in the saved answer $1 (one line per header line)
hval() { grep -i "^$2:" "$1" | sed -e 's/^[^:]*: *//' || true; }

for p in / /img/favicon_180.png /img/email/mosaid-logo-white.png; do hdrs "$p" > "$WORK/h$(echo "$p" | tr '/.' '__')"; done
H_ROOT="$WORK/h_"; H_FAV="$WORK/h_img_favicon_180_png"; H_MAIL="$WORK/h_img_email_mosaid-logo-white_png"
for f in "$H_ROOT" "$H_FAV" "$H_MAIL"; do head -n 1 "$f" | grep -q ' 200' || { cat "$f" >&2; bad "$(basename "$f"): not HTTP 200 (does the file exist in landing/?)"; }; done

# CORP: exactly one value per path.
chk_corp() { # file path want
  local got; got="$(hval "$1" Cross-Origin-Resource-Policy)"
  [ "$got" = "$3" ] && ok "CORP $2 = $3" || bad "CORP $2: expected '$3', got '${got:-<none>}'"
}
chk_corp "$H_ROOT" / same-origin
chk_corp "$H_FAV" /img/favicon_180.png same-origin
chk_corp "$H_MAIL" /img/email/mosaid-logo-white.png cross-origin

# X-Content-Type-Options on all three.
for pair in "$H_ROOT:/" "$H_FAV:/img/favicon_180.png" "$H_MAIL:/img/email/mosaid-logo-white.png"; do
  got="$(hval "${pair%%:*}" X-Content-Type-Options)"
  [ "$got" = nosniff ] && ok "X-Content-Type-Options nosniff on ${pair#*:}" || bad "X-Content-Type-Options on ${pair#*:}: expected 'nosniff', got '${got:-<none>}'"
done

# CSP: present once; its script-src is the one written in the Caddyfile, byte for byte.
served="$(hval "$H_ROOT" Content-Security-Policy)"
[ "$(grep -ic '^Content-Security-Policy:' "$H_ROOT")" = 1 ] || bad "CSP on /: expected exactly one Content-Security-Policy header"
directive() { printf '%s' "$1" | tr ';' '\n' | sed -e 's/^ *//' | grep "^$2 " | head -n 1 || true; }
configured="$(sed -n '/^{\$SITE_DOMAIN} {/,/^}/p' "$CADDYFILE" | sed -n 's/^[[:space:]]*Content-Security-Policy "\(.*\)"$/\1/p' | sed 's/{\$API_DOMAIN}/api.example.test/g')"
want_script="$(directive "$configured" script-src)"
got_script="$(directive "$served" script-src)"
if [ -z "$want_script" ]; then bad "no script-src found in the {\$SITE_DOMAIN} block of the Caddyfile"
elif [ "$got_script" = "$want_script" ]; then ok "CSP script-src as configured: $(printf '%s' "$got_script" | sed "s/'sha256-[^']*'/'sha256-…'/")"
else bad "CSP script-src differs. configured: $want_script / served: ${got_script:-<none>}"; fi
[ "$served" = "$configured" ] && ok "whole CSP as configured" || bad "served CSP differs from the Caddyfile text"
case "$got_script" in *unsafe-inline*|*unsafe-eval*|*' * '*|*' *') bad "script-src must not allow unsafe-inline, unsafe-eval or *: $got_script" ;; esac

# Every inline <script> of landing/ must be covered by a hash of the CSP (else the browser blocks it).
inline="$(cd "$ROOT/landing" && grep -ho '<script>.*</script>' *.html | sort -u)"
n=0
while IFS= read -r line; do
  [ -n "$line" ] || continue
  n=$((n + 1))
  body="${line#<script>}"; body="${body%</script>}"
  h="sha256-$(printf '%s' "$body" | openssl dgst -sha256 -binary | openssl base64 -A)"
  case "$got_script" in *"'$h'"*) ;; *) bad "inline script in landing/ is not allowed by the CSP (hash $h): $body" ;; esac
done <<< "$inline"
[ "$n" -gt 0 ] && ok "$n distinct inline script(s) in landing/*.html covered by a CSP hash" || bad "no inline script found in landing/ (the grep in this check needs updating)"

[ "$fail" = 0 ] && echo "CADDYFILE CHECK PASSED" || { echo "CADDYFILE CHECK FAILED" >&2; exit 1; }
