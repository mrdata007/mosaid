#!/usr/bin/env bash
# Smoke test of the running stack, from outside, through Caddy (A11). Reads SITE_DOMAIN, APP_DOMAIN, API_DOMAIN,
# MCP_DOMAIN, HTTPS_PORT from MOSAID_ENV_FILE. Local test: SMOKE_RESOLVE=127.0.0.1 sends the names
# to this machine, SMOKE_INSECURE=1 accepts Caddy's local test certificate. On the server, run it
# with neither: it then also proves the Let's Encrypt certificates are valid.
# Checks: login page (index.html + its script) over HTTPS with the security headers of
# web/vite.config.ts, a deep link, /healthz through the app and the API names, unknown MCP paths 404.
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="${MOSAID_ENV_FILE:-/etc/mosaid/mosaid.env}"
get() { grep -E "^$1=" "$ENV_FILE" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//'; }
SITE="$(get SITE_DOMAIN)"; APP="$(get APP_DOMAIN)"; API="$(get API_DOMAIN)"; MCP="$(get MCP_DOMAIN)"; PORT="$(get HTTPS_PORT)"; PORT="${PORT:-443}"
[[ -n "$SITE" && -n "$APP" && -n "$API" && -n "$MCP" ]] || { echo "SITE_DOMAIN / APP_DOMAIN / API_DOMAIN / MCP_DOMAIN missing in $ENV_FILE" >&2; exit 1; }

CURL=(curl -sS -m 20)
[[ "${SMOKE_INSECURE:-0}" == 1 ]] && CURL+=(-k)
if [[ -n "${SMOKE_RESOLVE:-}" ]]; then
  for h in "$SITE" "www.$SITE" "$APP" "$API" "$MCP"; do CURL+=(--resolve "$h:$PORT:$SMOKE_RESOLVE"); done
fi
url() { if [[ "$PORT" == 443 ]]; then echo "https://$1$2"; else echo "https://$1:$PORT$2"; fi; }

FAIL=0
ok() { echo "  ok    $*"; }
ko() { echo "  FAIL  $*"; FAIL=1; }
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
command -v cygpath >/dev/null && TMP="$(cygpath -m "$TMP")"   # Git Bash: native curl.exe needs C:/... paths

echo "smoke test: site=$SITE app=$APP api=$API mcp=$MCP port=$PORT"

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

# 4. deep link -> the app (router), not a 404
code="$("${CURL[@]}" -o "$TMP/deep" -w '%{http_code}' "$(url "$APP" /a/ventes/devis)")"
[[ "$code" == 200 ]] && grep -q '<div id="root">' "$TMP/deep" && ok "deep link /a/ventes/devis -> app" || ko "deep link -> $code"

# 5. /healthz through the app name (same origin) and the API name
for h in "$APP" "$API"; do
  body="$("${CURL[@]}" "$(url "$h" /healthz)")"
  [[ "$body" == '{"ok":true'* ]] && ok "https://$h/healthz -> $body" || ko "https://$h/healthz -> $body"
done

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

if [[ $FAIL -ne 0 ]]; then echo "SMOKE TEST FAILED"; exit 1; fi
echo "SMOKE TEST OK"
