#!/usr/bin/env bash
# Caddy routing test for the admin dashboard (plan 2026-11-20-admin-dashboard T29-T31), local only:
# the real deploy/caddy/Caddyfile and deploy/caddy/env.sh in the Caddy of the local web image, a stand-in
# upstream for the API and the admin program (deploy/test/caddy-upstream.mjs), a client container
# (deploy/test/caddy-admin-client.mjs). Same network layout as docker-compose.prod.yml (backend; admin
# with a fixed range, Caddy at .2; the upstream reachable as admin-api-edge on the admin network only).
# Names *.mosaid.localhost: Caddy's own local certificates, nothing asked from Let's Encrypt, no port
# published. Needs the images mosaid-web:local and mosaid-api:local (built by deploy/mosaid.sh up or
# deploy/scripts/localtest.sh). Removes its containers and networks at the end.
#   bash deploy/test/caddy-admin.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && { pwd -W 2>/dev/null || pwd; })"
DEPLOY="$(cd "$HERE/.." && { pwd -W 2>/dev/null || pwd; })"
ROOT="$(cd "$DEPLOY/.." && { pwd -W 2>/dev/null || pwd; })"
WEB_IMAGE="${WEB_IMAGE:-mosaid-web:local}"
NODE_IMAGE="${NODE_IMAGE_TEST:-mosaid-api:local}"
P=mosaid-caddytest
# Test-only ranges (removed at the end); change them if they are taken on this machine.
EDGE_NET="${CT_EDGE_PREFIX:-172.30.98}"
ADMIN_NET="${CT_ADMIN_PREFIX:-172.30.97}"
CLIENT_IP="$EDGE_NET.10"
PROXY_IP="$ADMIN_NET.2"

for img in "$WEB_IMAGE" "$NODE_IMAGE"; do
  docker image inspect "$img" >/dev/null 2>&1 || { echo "image $img missing: build it first (deploy/mosaid.sh up or deploy/scripts/localtest.sh)" >&2; exit 2; }
done

CSP="$(grep -A1 "'Content-Security-Policy'" "$ROOT/web/vite.config.ts" | tail -n 1 | sed -e 's/^ *"//' -e 's/",\{0,1\} *$//')"
WORK="$(mktemp -d)"
command -v cygpath >/dev/null && WORK="$(cygpath -m "$WORK")"
mkdir -p "$WORK/admin"
printf '<!doctype html><html><body><div id="root"></div><!-- ADMIN-PAGE --></body></html>\n' > "$WORK/admin/index.html"

remove() {
  docker rm -f "$P-caddy" "$P-up" >/dev/null 2>&1 || true
  for n in edge admin backend; do docker network rm "$P-$n" >/dev/null 2>&1 || true; done
}
remove   # leftovers of an interrupted run
trap 'remove; rm -rf "$WORK"' EXIT

docker network create --subnet "$EDGE_NET.0/24" "$P-edge" >/dev/null
docker network create --internal --subnet "$ADMIN_NET.0/29" "$P-admin" >/dev/null
docker network create --internal "$P-backend" >/dev/null

docker run -d --name "$P-up" --network "$P-backend" --network-alias api \
  -v "$HERE:/t:ro" "$NODE_IMAGE" node /t/caddy-upstream.mjs >/dev/null
docker network connect --ip "$ADMIN_NET.3" --alias admin-api-edge "$P-admin" "$P-up"

FAIL=0
# start_caddy <ADMIN_ALLOW_IPS value>
start_caddy() {
  docker rm -f "$P-caddy" >/dev/null 2>&1 || true
  docker create --name "$P-caddy" --network "$P-edge" --ip "$EDGE_NET.2" \
    --sysctl net.ipv4.ip_unprivileged_port_start=0 --cap-drop ALL --security-opt no-new-privileges:true \
    -e SITE_DOMAIN=mosaid.localhost -e APP_DOMAIN=app.mosaid.localhost -e API_DOMAIN=api.mosaid.localhost \
    -e MCP_DOMAIN=mcp.mosaid.localhost -e ADMIN_DOMAIN=admin.mosaid.localhost -e ACME_EMAIL=caddytest@example.invalid \
    -e "ADMIN_ALLOW_IPS=$1" \
    -v "$DEPLOY/caddy/Caddyfile:/etc/caddy/Caddyfile:ro" \
    -v "$DEPLOY/caddy/env.sh:/usr/local/bin/mosaid-caddy-env:ro" \
    -v "$WORK/admin:/srv/admin:ro" \
    --entrypoint sh "$WEB_IMAGE" /usr/local/bin/mosaid-caddy-env caddy run --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
  docker network connect --ip "$PROXY_IP" "$P-admin" "$P-caddy"
  docker network connect "$P-backend" "$P-caddy"
  docker start "$P-caddy" >/dev/null
}
# client <MODE>
client() {
  docker run --rm --network "$P-edge" --ip "$CLIENT_IP" -v "$HERE:/t:ro" \
    -e CADDY="$EDGE_NET.2" -e MODE="$1" -e EXPECT_CSP="$CSP" -e CLIENT_IP="$CLIENT_IP" -e EXPECT_PROXY_FROM="$PROXY_IP" \
    "$NODE_IMAGE" node /t/caddy-admin-client.mjs || { FAIL=1; docker logs --tail 20 "$P-caddy" 2>&1 | sed 's/^/  caddy: /'; }
}

echo "== 1. no allow-list (ADMIN_ALLOW_IPS empty)"
start_caddy ""
client open

echo "== 2. allow-list without this client"
start_caddy "203.0.113.7, 198.51.100.0/24"
client refused

echo "== 3. allow-list holding this client"
start_caddy "203.0.113.7,$CLIENT_IP"
client allowed

echo "== 4. admin program down (error answer)"
docker stop "$P-up" >/dev/null
client down
docker start "$P-up" >/dev/null

# QA STOP 4 S4-1: a bad value must NOT stop Caddy (app, api, mcp, site stay up); the admin site alone
# refuses everyone, even an address the bad list also names; a line in Caddy's log says why.
for bad in '1.2.3.4} respond 200' "$CLIENT_IP/33" "$CLIENT_IP,abc" "$CLIENT_IP 5.6.7.8"; do
  echo "== 5. bad ADMIN_ALLOW_IPS [$bad]: admin site closed, the rest up"
  start_caddy "$bad"
  client refused
  state="$(docker inspect -f '{{.State.Status}}' "$P-caddy")"
  if [[ "$state" == running ]] && docker logs "$P-caddy" 2>&1 | grep -q 'ADMIN site now refuses everyone'; then
    echo "  ok    Caddy still running, log says why"
  else
    echo "  FAIL  Caddy $state / no log line"; FAIL=1
  fi
done

if [[ $FAIL -ne 0 ]]; then echo "CADDY ADMIN TESTS FAILED"; exit 1; fi
echo "CADDY ADMIN TESTS OK"
