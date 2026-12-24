#!/usr/bin/env bash
# Smoke test of the running stack, from outside, through Caddy (A11). Reads SITE_DOMAIN, APP_DOMAIN, API_DOMAIN,
# MCP_DOMAIN, ADMIN_DOMAIN, ADMIN_ALLOW_IPS, HTTPS_PORT from MOSAID_ENV_FILE. Local test: SMOKE_RESOLVE=127.0.0.1 sends the names
# to this machine, SMOKE_INSECURE=1 accepts Caddy's local test certificate. On the server, run it
# with neither: it then also proves the Let's Encrypt certificates are valid.
# Checks: login page (index.html + its script) over HTTPS with the security headers of
# web/vite.config.ts, a deep link, /healthz through the app and the API names, unknown MCP paths 404.
# Admin dashboard (plan 2026-11-20-admin-dashboard T29-T31): the other names answer 404 for /admin/v1/*;
# the admin name answers 404 for the customer API (/v1/*, /healthz) and for /admin/v1/healthz (container
# health check only), serves its page with the app's security headers + no-store + noindex, and reaches
# the admin program (its guard answers in JSON).
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${MOSAID_ENV_FILE:-/etc/mosaid/mosaid.env}"
get() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
SITE="$(get SITE_DOMAIN)"; APP="$(get APP_DOMAIN)"; API="$(get API_DOMAIN)"; MCP="$(get MCP_DOMAIN)"; PORT="$(get HTTPS_PORT)"; PORT="${PORT:-443}"
ADMIN="$(get ADMIN_DOMAIN)"; ALLOW="$(get ADMIN_ALLOW_IPS)"
[[ -n "$SITE" && -n "$APP" && -n "$API" && -n "$MCP" && -n "$ADMIN" ]] || { echo "SITE_DOMAIN / APP_DOMAIN / API_DOMAIN / MCP_DOMAIN / ADMIN_DOMAIN missing in $ENV_FILE" >&2; exit 1; }

CURL=(curl -sS -m 20)
[[ "${SMOKE_INSECURE:-0}" == 1 ]] && CURL+=(-k)
if [[ -n "${SMOKE_RESOLVE:-}" ]]; then
  for h in "$SITE" "www.$SITE" "$APP" "$API" "$MCP" "$ADMIN"; do CURL+=(--resolve "$h:$PORT:$SMOKE_RESOLVE"); done
fi
url() { if [[ "$PORT" == 443 ]]; then echo "https://$1$2"; else echo "https://$1:$PORT$2"; fi; }

FAIL=0
ok() { echo "  ok    $*"; }
ko() { echo "  FAIL  $*"; FAIL=1; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
command -v cygpath >/dev/null && TMP="$(cygpath -m "$TMP")"   # Git Bash: native curl.exe needs C:/... paths

echo "smoke test: site=$SITE app=$APP api=$API mcp=$MCP admin=$ADMIN port=$PORT"

# 1. login page: index.html, status 200, the app's root element
code="$("${CURL[@]}" -D "$TMP/h" -o "$TMP/index.html" -w '%{http_code}' "$(url "$APP" /)")"
if [[ "$code" == 200 ]] && grep -q '<div id="root">' "$TMP/index.html"; then ok "login page loads (GET / -> 200)"; else ko "login page: status $code"; fi

# 2. security headers == web/vite.config.ts SECURITY_HEADERS (when the repo is next to this script)
VITE="$HERE/../../web/vite.config.ts"
hdr() { grep -i "^$1:" "$TMP/h" | head -n 1 | cut -d: -f2- | sed -e 's/^ *//' -e 's/\r$//'; }
csp="$(hdr Content-Security-Policy)"
if [[ -f "$VITE" ]]; then
  want="$(grep -A1 "'Content-Security-Policy'" "$VITE" | tail -n 1 | sed -n -E 's/^[[:space:]]*"([^"]*)".*$/\1/p')"   # the text between the quotes; whatever follows (comma, CR, comment) is dropped
  if [[ "$csp" == "$want" ]]; then ok "CSP equals web/vite.config.ts"; else ko "CSP differs: got [$csp] want [$want]"; fi
else
  [[ -n "$csp" ]] && ok "CSP present" || ko "CSP missing"
fi
[[ "$(hdr X-Content-Type-Options)" == nosniff ]] && ok "X-Content-Type-Options nosniff" || ko "X-Content-Type-Options"
[[ "$(hdr Referrer-Policy)" == no-referrer ]] && ok "Referrer-Policy no-referrer" || ko "Referrer-Policy"
[[ -n "$(hdr Strict-Transport-Security)" ]] && ok "HSTS present" || ko "HSTS missing"

# 3. the page's script loads (absolute /assets path) with the long cache
js="$(grep -o 'src="/assets/[^"]*\.js"' "$TMP/index.html" | head -n 1 | cut -d'"' -f2)"
if [[ -n "$js" ]]; then
  code="$("${CURL[@]}" -D "$TMP/hj" -o /dev/null -w '%{http_code} %{content_type}' "$(url "$APP" "$js")")"
  [[ "$code" == "200 "*javascript* ]] && ok "script $js -> $code" || ko "script $js -> $code"
  grep -qi '^cache-control:.*immutable' "$TMP/hj" && ok "assets cached as immutable" || ko "assets cache header"
else
  ko "no /assets script in index.html"
fi

# 3b. the worker that opens the app without a connection (docs/offline.md): asked again each time, never the app's page
code="$("${CURL[@]}" -D "$TMP/hw" -o "$TMP/sw.js" -w '%{http_code} %{content_type}' "$(url "$APP" /sw.js)")"
[[ "$code" == "200 "*javascript* ]] && grep -qi '^cache-control:.*no-cache' "$TMP/hw" && ok "worker /sw.js -> $code, no-cache" || ko "worker /sw.js -> $code"

# 4. deep link -> the app (router), not a 404
code="$("${CURL[@]}" -o "$TMP/deep" -w '%{http_code}' "$(url "$APP" /a/ventes/devis)")"
[[ "$code" == 200 ]] && grep -q '<div id="root">' "$TMP/deep" && ok "deep link /a/ventes/devis -> app" || ko "deep link -> $code"

# 5. /healthz through the app name (same origin) and the API name
for h in "$APP" "$API"; do
  body="$("${CURL[@]}" "$(url "$h" /healthz)")"
  [[ "$body" == '{"ok":true'* ]] && ok "https://$h/healthz -> $body" || ko "https://$h/healthz -> $body"
done

register="$(sed -nE 's/.*"issueRegister":[[:space:]]*\{[[:space:]]*"status":[[:space:]]*"([a-z_]+)".*/\1/p' <<< "$body")"
case "$register" in
  healthy) ok "off-site issued-number register: healthy" ;;
  held) ok "off-site issued-number register: held; monitor its writer" ;;
  *) ko "off-site issued-number register: ${register:-unverified}" ;;
esac

# 6. API errors stay JSON codes; unknown operation without a session
body="$("${CURL[@]}" -X POST -H 'content-type: application/json' -d '{}' "$(url "$API" /v1/op/nope)")"
[[ "$body" == *'"code"'* ]] && ok "API error is a JSON code: $body" || ko "API error body: $body"

# 7. MCP name: only /mcp, /.well-known, /oauth reach the API; anything else 404
code="$("${CURL[@]}" -o /dev/null -w '%{http_code}' "$(url "$MCP" /)")"
[[ "$code" == 404 ]] && ok "MCP name, other path -> 404" || ko "MCP name / -> $code"

# 8. public site: the notice reader's bot page (named in its user agent) answers, www sends to the site
code="$("${CURL[@]}" -o "$TMP/bot" -w '%{http_code}' "$(url "$SITE" /bot/)")"
[[ "$code" == 200 ]] && grep -q 'MosaidBot' "$TMP/bot" && ok "https://$SITE/bot/ -> bot page" || ko "bot page -> $code"
loc="$("${CURL[@]}" -o /dev/null -w '%{http_code} %{redirect_url}' "$(url "www.$SITE" /bot/)")"
[[ "$loc" == 301\ https://$SITE* ]] && ok "www.$SITE -> $SITE" || ko "www redirect -> $loc"

# 9. T29: the admin program's routes exist on the admin name only (GET and POST)
for h in "$SITE" "$APP" "$API" "$MCP"; do
  g="$("${CURL[@]}" -o /dev/null -w '%{http_code}' -H 'x-mosaid-admin: 1' "$(url "$h" /admin/v1/session)")"
  p="$("${CURL[@]}" -o /dev/null -w '%{http_code}' -X POST -H 'x-mosaid-admin: 1' -H 'content-type: application/json' -d '{}' "$(url "$h" /admin/v1/login)")"
  [[ "$g" == 404 && "$p" == 404 ]] && ok "T29 https://$h/admin/v1/* -> 404" || ko "T29 https://$h/admin/v1/*: GET $g, POST $p (want 404)"
done

# 10. admin name. With the IP allow-list on, this machine may be refused (403): then only that is checked.
code="$("${CURL[@]}" -D "$TMP/ha" -o "$TMP/admin.html" -w '%{http_code}' "$(url "$ADMIN" /)")"
if [[ -n "$ALLOW" && "$code" == 403 ]]; then
  ok "admin name refuses this machine (IP allow-list on: $ALLOW); admin page checks skipped"
else
  [[ "$code" == 200 ]] && grep -q '<div id="root">' "$TMP/admin.html" && ok "admin page loads (GET / -> 200)" || ko "admin page: status $code"
  # T31: the app's security headers + no-store + noindex, on the page and on an admin program answer
  code="$("${CURL[@]}" -D "$TMP/haa" -o "$TMP/admin-api" -w '%{http_code}' -H 'x-mosaid-admin: 1' "$(url "$ADMIN" /admin/v1/session)")"
  [[ "$code" == 401 ]] && grep -q '"code"' "$TMP/admin-api" && ok "admin program reached (GET /admin/v1/session, no cookie -> 401 $(cat "$TMP/admin-api"))" || ko "admin program: GET /admin/v1/session -> $code $(head -c 200 "$TMP/admin-api")"
  for f in ha haa; do
    what="page"; [[ "$f" == haa ]] && what="admin program"
    hdra() { grep -i "^$1:" "$TMP/$f" | head -n 1 | cut -d: -f2- | sed -e 's/^ *//' -e 's/\r$//'; }
    acsp="$(hdra Content-Security-Policy)"
    # The admin program sends its own, stricter CSP on its JSON answers (default-src 'none'); Caddy keeps it.
    if [[ "$f" == haa ]]; then [[ "$acsp" == *"default-src 'none'"* || "$acsp" == "$want" ]] && ok "T31 $what: CSP [$acsp]" || ko "T31 $what: CSP [$acsp]"
    elif [[ -f "$VITE" ]]; then [[ "$acsp" == "$want" ]] && ok "T31 $what: CSP equals web/vite.config.ts" || ko "T31 $what: CSP [$acsp]"
    else [[ -n "$acsp" ]] && ok "T31 $what: CSP present" || ko "T31 $what: CSP missing"; fi
    [[ "$(hdra X-Content-Type-Options)" == nosniff ]] && ok "T31 $what: nosniff" || ko "T31 $what: X-Content-Type-Options"
    [[ "$(hdra Referrer-Policy)" == no-referrer ]] && ok "T31 $what: no-referrer" || ko "T31 $what: Referrer-Policy"
    [[ -n "$(hdra Strict-Transport-Security)" ]] && ok "T31 $what: HSTS" || ko "T31 $what: HSTS missing"
    [[ "$(hdra Cache-Control)" == no-store ]] && ok "T31 $what: Cache-Control no-store" || ko "T31 $what: Cache-Control [$(hdra Cache-Control)]"
    [[ "$(hdra X-Robots-Tag)" == noindex ]] && ok "T31 $what: X-Robots-Tag noindex" || ko "T31 $what: X-Robots-Tag [$(hdra X-Robots-Tag)]"
  done
  # a dashboard page path loads the dashboard (its router), not a 404
  code="$("${CURL[@]}" -o "$TMP/adeep" -w '%{http_code}' "$(url "$ADMIN" /entreprises)")"
  [[ "$code" == 200 ]] && grep -q '<div id="root">' "$TMP/adeep" && ok "admin deep link /entreprises -> dashboard" || ko "admin deep link -> $code"
  # T30: the customer API is not on the admin name; the health check is not routed from outside
  for path in /v1/op/nope /v1/auth/session /healthz /admin/v1/healthz; do
    code="$("${CURL[@]}" -o /dev/null -w '%{http_code}' -H 'x-mosaid-admin: 1' "$(url "$ADMIN" "$path")")"
    [[ "$code" == 404 ]] && ok "T30 https://$ADMIN$path -> 404" || ko "T30 https://$ADMIN$path -> $code (want 404)"
  done
fi

if [[ $FAIL -ne 0 ]]; then echo "SMOKE TEST FAILED"; exit 1; fi
echo "SMOKE TEST OK"
