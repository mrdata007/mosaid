#!/usr/bin/env bash
# Caddyfile check (CI job "Caddyfile validates and site headers"; also runnable by hand, needs Docker):
#   1. `caddy validate` on the real deploy/caddy/Caddyfile with dummy values for every {$VAR} it reads.
#      A new {$VAR} in the Caddyfile that has no default and no dummy value below fails here, by name.
#   2. The public-site block ({$SITE_DOMAIN}) is served on a local port from landing/ and its headers are
#      checked: CSP script-src exactly as configured (and every inline script of landing/ is covered by
#      its hash), CORP same-origin on / and /img/favicon_180.png, cross-origin on /img/email/* and /img/whatsapp/*, nosniff.
#   3. The n8n site block ({$N8N_DOMAIN}) is served in front of a stand-in "n8n" (a second Caddy answering on
#      n8n:5678 on a throw-away Docker network), through the REAL deploy/caddy/env.sh: from an address that is not
#      in N8N_ALLOW_IPS the editor and every path but /webhook/* answer 403 (also with an
#      empty list: fail closed; /webhook-test/* too), /webhook/* answers, an allowed address reaches /webhook-test/*, ".." cannot walk out of /webhook/, a forged
#      X-Forwarded-For is overwritten, a body over 2 MB is refused, n8n's own CSP is kept and ours added.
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
if [[ ! "$IMAGE" =~ ^public\.ecr\.aws/docker/library/caddy:[0-9]+\.[0-9]+\.[0-9]+@sha256:[0-9a-f]{64}$ ]]; then
  echo "FAIL cannot read the pinned ECR Public caddy image (version@digest) from deploy/web.Dockerfile: '$IMAGE'" >&2
  exit 2
fi
PORT="${CADDY_CHECK_PORT:-8099}"
NAME="mosaid-caddyfile-check-$$"
NET="mosaid-n8n-check-net-$$"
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
  "N8N_DOMAIN=n8n.example.test"
  "N8N_CADDY_ALLOW=192.0.2.0/24"
  "ACME_EMAIL=ops@example.test"
)

WORK="$(mktemp -d)"
cleanup() {
  docker rm -f "$NAME" "$NAME-stub" "$NAME-open" "$NAME-closed" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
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

for p in / /img/favicon_180.png /img/email/mosaid-logo-white.png /img/whatsapp/welcome-fr.png /img/whatsapp/welcome-ar.png; do hdrs "$p" > "$WORK/h$(echo "$p" | tr '/.' '__')"; done
H_ROOT="$WORK/h_"; H_FAV="$WORK/h_img_favicon_180_png"; H_MAIL="$WORK/h_img_email_mosaid-logo-white_png"
H_WA_FR="$WORK/h_img_whatsapp_welcome-fr_png"; H_WA_AR="$WORK/h_img_whatsapp_welcome-ar_png"
for f in "$H_ROOT" "$H_FAV" "$H_MAIL" "$H_WA_FR" "$H_WA_AR"; do head -n 1 "$f" | grep -q ' 200' || { cat "$f" >&2; bad "$(basename "$f"): not HTTP 200 (does the file exist in landing/?)"; }; done

# CORP: exactly one value per path.
chk_corp() { # file path want
  local got; got="$(hval "$1" Cross-Origin-Resource-Policy)"
  [ "$got" = "$3" ] && ok "CORP $2 = $3" || bad "CORP $2: expected '$3', got '${got:-<none>}'"
}
chk_corp "$H_ROOT" / same-origin
chk_corp "$H_FAV" /img/favicon_180.png same-origin
chk_corp "$H_MAIL" /img/email/mosaid-logo-white.png cross-origin
chk_corp "$H_WA_FR" /img/whatsapp/welcome-fr.png cross-origin
chk_corp "$H_WA_AR" /img/whatsapp/welcome-ar.png cross-origin

# X-Content-Type-Options on all checked paths.
for pair in "$H_ROOT:/" "$H_FAV:/img/favicon_180.png" "$H_MAIL:/img/email/mosaid-logo-white.png" "$H_WA_FR:/img/whatsapp/welcome-fr.png" "$H_WA_AR:/img/whatsapp/welcome-ar.png"; do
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

# ---------------------------------------------------------------- 3. n8n site block (through env.sh)
N8N_PORT_CHECK=8098
# The snippet n8n_headers and the {$N8N_DOMAIN} block, as they are; only the address changes.
awk '/^\(n8n_headers\) \{/ {p=1} p {print} p && /^}/ {p=0}' "$CADDYFILE" > "$WORK/n8n.part"
awk '/^\{\$N8N_DOMAIN:n8n\.mosaid\.ma\} \{/ {p=1; print ":'"$N8N_PORT_CHECK"' {"; next} p {print} p && /^}/ {p=0}' "$CADDYFILE" >> "$WORK/n8n.part"
grep -q '^(n8n_headers) {' "$WORK/n8n.part" && grep -q "^:$N8N_PORT_CHECK {" "$WORK/n8n.part" || { bad "could not extract the n8n_headers snippet and the {\$N8N_DOMAIN} block from the Caddyfile (layout changed?)"; exit 1; }
{ printf '{\n\tadmin off\n\tauto_https off\n}\n\n'; cat "$WORK/n8n.part"; } > "$WORK/Caddyfile.n8n"
# The stand-in n8n: its own CSP (like n8n 3.x) and an echo of what Caddy sent it.
cat > "$WORK/Caddyfile.stub" <<'STUB'
{
	admin off
	auto_https off
}
:5678 {
	header Content-Security-Policy "script-src 'nonce-stub' 'strict-dynamic' 'unsafe-eval'; object-src 'none'; base-uri 'none'"
	respond "n8n-stub {http.request.uri.path} xff={http.request.header.X-Forwarded-For}" 200
}
STUB

docker network create "$NET" >/dev/null
docker run -d --name "$NAME-stub" --network "$NET" --network-alias n8n \
  -v "$(dpath "$WORK/Caddyfile.stub"):/etc/caddy/Caddyfile:ro" "$IMAGE" >/dev/null
# Two front doors with the REAL env.sh as entry point: one with an allow-list (127.0.0.1 = itself, so the
# "allowed" request is made from inside it), one with an EMPTY list (fail closed).
for kind in open closed; do
  case "$kind" in open) allow="127.0.0.1" ;; closed) allow="" ;; esac
  # The closed one also publishes its port on the host: busybox wget does not print the headers of a 4xx answer,
  # and for an empty list every address is refused anyway, so curl from the host sees the 403's headers.
  pub=(); [ "$kind" = closed ] && pub=(-p "127.0.0.1:${N8N_CLOSED_HOST_PORT:-8097}:$N8N_PORT_CHECK")
  docker run -d --name "$NAME-$kind" --network "$NET" "${pub[@]}" -e N8N_ALLOW_IPS="$allow" -e ADMIN_ALLOW_IPS= \
    -v "$(dpath "$WORK/Caddyfile.n8n"):/etc/caddy/Caddyfile:ro" \
    -v "$(dpath "$ROOT/deploy/caddy/env.sh"):/usr/local/bin/mosaid-caddy-env:ro" \
    --entrypoint /usr/local/bin/mosaid-caddy-env "$IMAGE" caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
done
# wget (busybox) from a container: -S prints the answer's headers, whatever the status. $1 = container to run
# from, $2 = front door container, then wget arguments.
# Headers (stderr) and body (stdout) are merged INSIDE the container (sh -c ... 2>&1), into one pipe, so they
# come out in the order wget wrote them. `docker exec ... 2>&1` is NOT safe: Docker carries stdout and stderr as
# two streams, and the body (no trailing newline) can arrive in the middle of the headers and get glued to the
# front of a header line ("n8n-stub /webhook/abc xff=...  Content-Security-Policy: ..."), which then no longer
# starts a line: one random header "missing" (seen in CI on our CSP, and on n8n's own CSP; the answer was fine).
w() { local from="$1" to="$2"; shift 2; docker exec "$from" sh -c 'exec wget -S -q -O - -T 10 "$@" 2>&1' wget "$@" | tr -d '\r' || true; }
status() { { grep -o 'HTTP/[0-9.]* [0-9][0-9][0-9]' || true; } | tail -n 1 | awk '{print $2}'; }
OPEN="http://$NAME-open:$N8N_PORT_CHECK"
CLOSED="http://$NAME-closed:$N8N_PORT_CHECK"
CLOSED_HOST="http://127.0.0.1:${N8N_CLOSED_HOST_PORT:-8097}"
# Readiness, not luck: nothing below is requested before everything it needs answers for real.
# wait_for SECONDS DESCRIPTION COMMAND...: poll COMMAND (every 0.25 s) until it succeeds, at most SECONDS.
wait_for() {
  local limit="$1" what="$2" end; shift 2
  end=$((SECONDS + limit))
  while ! "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$end" ] || return 1
    sleep 0.25
  done
}
# Why no `... | grep -q` here and below: under `set -o pipefail` grep -q quits at its first match, the writer
# (docker logs, printf of a long answer) can then die of SIGPIPE, and the whole pipeline is "false" although
# the text was there: a coin toss decided by timing. has() greps a variable through a here-string instead.
has() { grep -qi -- "$1" <<<"$2"; }
# 1. the stand-in itself: a real 200 from its own port (any answer is not enough: a not-yet-started
#    stand-in makes Caddy answer 502, and busybox wget prints "HTTP/1.1 502" for that too).
stub_ok() { [ "$(docker exec "$NAME-stub" wget -q -O - -T 5 "http://127.0.0.1:5678/ready" 2>/dev/null)" = "n8n-stub /ready xff=" ]; }
# 2. each front door: a public path reaches the stand-in THROUGH Caddy (200 and the stand-in's own text, not a 502),
#    and the editor path is closed for an outsider (403).
door_ok() { # door URL
  [ "$(w "$NAME-stub" x "$1/webhook/ready" | status)" = 200 ] && [ "$(w "$NAME-stub" x "$1/" | status)" = 403 ]
}
# 3. the closed door's port on the host (published by Docker, a moment after the container starts).
host_ok() { [ "$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$CLOSED_HOST/")" = 403 ]; }
# 4. env.sh's own warning (it is printed before Caddy starts; checked from a copy of the log, not a pipe).
empty_logged() { has 'N8N_ALLOW_IPS is empty' "$(docker logs "$NAME-closed" 2>&1)"; }
wait_for 60 "the stand-in n8n" stub_ok || { docker logs "$NAME-stub" >&2 || true; bad "the stand-in n8n did not answer 200 on its own port within 60 s"; exit 1; }
for door in "$OPEN" "$CLOSED"; do
  wait_for 60 "front door $door" door_ok "$door" || { docker logs "$NAME-open" >&2 || true; docker logs "$NAME-closed" >&2 || true; bad "the n8n site block $door did not become ready (/webhook/ready = 200 and / = 403 from outside) within 60 s"; exit 1; }
done
wait_for 60 "published port of the closed door" host_ok || { docker logs "$NAME-closed" >&2 || true; bad "the closed n8n door did not answer 403 on $CLOSED_HOST within 60 s"; exit 1; }
wait_for 60 "env.sh warning in the log" empty_logged || { docker logs "$NAME-closed" >&2 || true; bad "env.sh did not log that N8N_ALLOW_IPS is empty (within 60 s)"; exit 1; }
# "outside" = the stand-in container (another address on the network); "inside" = the front door itself (127.0.0.1).
outside() { w "$NAME-stub" x "$@"; }
inside() { w "$NAME-open" x "$@"; }

expect() { # description wanted-status actual-output
  local got; got="$(printf '%s' "$3" | status)"
  [ "$got" = "$2" ] && ok "$1 = $2" || bad "$1: expected $2, got '${got:-none}'"
}
# public from outside
for path in /webhook/abc /WEBHOOK/abc; do
  out="$(outside "$OPEN$path")"; expect "outside $path (allow-list set)" 200 "$out"
  has "n8n-stub $path" "$out" || bad "outside $path: the stand-in did not get the request"
done
expect "outside /webhook/abc (EMPTY allow-list)" 200 "$(outside "$CLOSED/webhook/abc")"
# everything else is closed from outside, with a list and without
for path in / /index.html /signin /rest/login /rest/settings /healthz /metrics /form/abc /form-test/abc /webhook-test/abc /webhook-test/ /webhook-waiting/abc /webhook /webhooks/abc /assets/x.js /api/v1/workflows /mcp /webhook/../rest/login /webhook/%2e%2e/rest/login /webhook/..%2frest/login /webhook-test/../; do
  expect "outside $path (allow-list set)" 403 "$(outside "$OPEN$path")"
  expect "outside $path (EMPTY allow-list)" 403 "$(outside "$CLOSED$path")"
done
# from an allowed address the editor opens (the stand-in answers)
for path in / /rest/settings /signin /form/abc /healthz /webhook-test/abc; do expect "allowed address $path" 200 "$(inside "http://127.0.0.1:$N8N_PORT_CHECK$path")"; done
# a list with nobody in it stays closed even for 127.0.0.1 (fail closed)
expect "EMPTY allow-list, even 127.0.0.1 /" 403 "$(w "$NAME-closed" x "http://127.0.0.1:$N8N_PORT_CHECK/")"
empty_logged && ok "env.sh says why the editor is closed" || bad "env.sh did not log that N8N_ALLOW_IPS is empty"

# X-Forwarded-For: the forged value never reaches n8n; the address Caddy saw does.
out="$(outside --header 'X-Forwarded-For: 203.0.113.9' "$OPEN/webhook/abc")"
case "$out" in *203.0.113.9*) bad "a forged X-Forwarded-For reached n8n: $(printf '%s' "$out" | grep xff=)" ;; *xff=*[0-9]*) ok "X-Forwarded-For overwritten with the connecting address" ;; *) bad "no X-Forwarded-For reached the stand-in" ;; esac

# Body size: 2 MB at most on a public path. The stand-in never reads a body, so this is checked in the adapted
# configuration (the real n8n reads it and also limits it itself: N8N_PAYLOAD_SIZE_MAX=2).
docker run --rm -e N8N_CADDY_ALLOW=192.0.2.1/32 -v "$(dpath "$WORK/Caddyfile.n8n"):/etc/caddy/Caddyfile:ro" "$IMAGE" \
  caddy adapt --config /etc/caddy/Caddyfile --pretty > "$WORK/n8n.json" 2>/dev/null || true
grep -q '"handler": "request_body"' "$WORK/n8n.json" && grep -q '"max_size": 2000000' "$WORK/n8n.json" && ok "public paths: request body limited to 2 MB (adapted configuration)" || bad "no 2 MB body limit in the adapted n8n site"

# Headers: on a public answer, on the 403, and (n8n's own CSP + ours) on both.
for pair in "/webhook/abc:public answer" "/:403 answer"; do
  p="${pair%%:*}"; label="${pair#*:}"
  if [ "$label" = "403 answer" ]; then
    out="$(curl -s -D - -o /dev/null "http://127.0.0.1:${N8N_CLOSED_HOST_PORT:-8097}$p" | tr -d '\r')"
    has ' 403' "$(head -n 1 <<<"$out")" || bad "n8n $label: not a 403 ($(head -n 1 <<<"$out"))"
  else
    out="$(outside "$OPEN$p")"
  fi
  for want in 'Strict-Transport-Security: max-age=31536000' 'X-Content-Type-Options: nosniff' 'Referrer-Policy: no-referrer' \
              'Cross-Origin-Resource-Policy: same-origin' 'Cross-Origin-Opener-Policy: same-origin-allow-popups' 'X-Robots-Tag: noindex, nofollow' 'Cache-Control: no-store'; do
    has "^ *$want$" "$out" && ok "n8n $label: $want" || bad "n8n $label: missing header '$want'"
  done
  has '^ *Server:' "$out" && bad "n8n $label: a Server header is sent"
  has "^ *Content-Security-Policy: frame-ancestors 'self'; base-uri 'none'; object-src 'none'$" "$out" && ok "n8n $label: our CSP (frame-ancestors 'self') added" || bad "n8n $label: our CSP missing"
done
out="$(outside "$OPEN/webhook/abc")"
has "^ *Content-Security-Policy: script-src 'nonce-stub' 'strict-dynamic' 'unsafe-eval'" "$out" && ok "n8n's own CSP kept on the public answer (ours is added, not substituted)" || bad "n8n's own CSP was replaced or lost"
has "default-src 'self'" "$(grep -i 'Content-Security-Policy' <<<"$out" || true)" && bad "the app's strict CSP leaked onto the n8n site"

[ "$fail" = 0 ] && echo "CADDYFILE CHECK PASSED" || { echo "CADDYFILE CHECK FAILED" >&2; exit 1; }
