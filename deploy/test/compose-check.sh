#!/usr/bin/env bash
# Compose check (CI job "Caddyfile validates and site headers"; also by hand, needs Docker with Compose v2, no pull):
#   1. `docker compose config` validates deploy/docker-compose.prod.yml with a dummy env file (reserved names and
#      dummy secrets only), with the optional profiles on, and also WITHOUT N8N_ENCRYPTION_KEY: a missing n8n key
#      must stop n8n only, never every compose command (the nightly backup runs through compose).
#   2. The n8n walls, read from the resolved file: pinned image (version + digest); only the networks n8n_edge
#      (internal) and n8n_egress (not shared with anyone); no host port; only its own volume; no Mosaid secret in
#      its environment; cap_drop ALL, no-new-privileges, memory / CPU / pids limits; web does not wait for it;
#      it is on neither backend, admin nor egress; the ops service sees the n8n volume read-only.
#   3. The entry point refuses an empty or short N8N_ENCRYPTION_KEY and starts n8n with a good one (the script is
#      taken from the resolved file and run with a stand-in `tini`).
#   6. PostgreSQL starts with JIT off, in production and in the local stack (4 and 5: MCP, WhatsApp + ClamAV, below).
#   7. No one-off job (`compose run`: timers, commands) can start or replace the database.
#   8. The network shared with COMPAK: joined by web only, and made by mosaid.sh when it is missing.
#   bash deploy/test/compose-check.sh
set -euo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# Path form Docker understands (Git Bash on Windows needs C:/..., Linux is unchanged).
dpath() { if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s' "$1"; fi; }
COMPOSE_FILE="$(dpath "$ROOT/deploy/docker-compose.prod.yml")"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fail=0
bad() { echo "FAIL $*" >&2; fail=1; }
ok() { echo "ok   $*"; }

# Dummy values: reserved names, throw-away secrets.
cat > "$WORK/env" <<'EOF'
SITE_DOMAIN=site.example.test
APP_DOMAIN=app.example.test
API_DOMAIN=api.example.test
MCP_DOMAIN=mcp.example.test
ADMIN_DOMAIN=admin.example.test
PORTAL_DOMAIN=portal.example.test
N8N_DOMAIN=n8n.example.test
N8N_ALLOW_IPS=192.0.2.1
ACME_EMAIL=ops@example.test
POSTGRES_PASSWORD=dummy-postgres
ERP_MIGRATOR_PASSWORD=dummy-migrator
ERP_API_PASSWORD=dummy-api
ERP_ADMIN_PASSWORD=dummy-admin-dummy-admin-dummy-admin
ERP_PORTAL_PASSWORD=dummy-portal
PIN_PEPPER=dummy-pin-pepper-dummy-pin-pepper-1234
STAFF_PEPPER=dummy-staff-pepper-dummy-staff-pepper-1234
FILES_MASTER_KEY=ZHVtbXktZmlsZXMtbWFzdGVyLWtleS1kdW1teS1maWxlcw==
N8N_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
EOF
grep -v '^N8N_ENCRYPTION_KEY=' "$WORK/env" > "$WORK/env-nokey"

dc() { local envf; envf="$(dpath "$1")"; shift; docker compose --env-file "$envf" -f "$COMPOSE_FILE" "$@"; }
if dc "$WORK/env" --profile n8n --profile clamav --profile ops --profile procurement --profile finance-agent --profile notice-reader config --format json > "$WORK/resolved.json" 2> "$WORK/config.err"; then
  ok "docker compose config validates (all profiles, dummy env)"
else
  cat "$WORK/config.err" >&2; bad "docker compose config rejected deploy/docker-compose.prod.yml"; exit 1
fi
if dc "$WORK/env-nokey" --profile n8n --profile ops config --quiet 2> "$WORK/nokey.err"; then
  ok "docker compose config still works without N8N_ENCRYPTION_KEY (only n8n refuses to start)"
else
  cat "$WORK/nokey.err" >&2; bad "a missing N8N_ENCRYPTION_KEY stops every compose command"
fi
if dc "$WORK/env" config --services > "$WORK/services.txt" 2>&1 && ! grep -qx n8n "$WORK/services.txt"; then
  ok "n8n is not part of the default services (profile n8n)"
else
  bad "n8n is started without its profile"
fi
if ! grep -qx clamav "$WORK/services.txt"; then
  ok "clamav is not part of the default services (profile clamav)"
else
  bad "clamav is started without its profile"
fi

JSON="$(dpath "$WORK/resolved.json")" ENTRY="$(dpath "$WORK/entry.sh")" node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs";
const c = JSON.parse(readFileSync(process.env.JSON, "utf8"));
const bad = [];
const ok = [];
const chk = (cond, okMsg, badMsg) => (cond ? ok : bad).push(cond ? okMsg : badMsg);
const n = c.services.n8n;
chk(!!n, "service n8n exists", "service n8n is missing");
if (!n) { console.log(JSON.stringify({ bad, ok })); process.exit(0); }
chk(/^n8nio\/n8n:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/.test(n.image), `image pinned by exact version + digest (${n.image.split("@")[0]})`, `image not pinned by version + digest: ${n.image}`);
chk(JSON.stringify(Object.keys(n.networks ?? {}).sort()) === JSON.stringify(["n8n_edge", "n8n_egress"]), "n8n is on n8n_edge and n8n_egress only", `n8n networks: ${Object.keys(n.networks ?? {})}`);
for (const [name, net] of Object.entries(c.networks)) {
  if (name === "n8n_edge") chk(net.internal === true, "n8n_edge is internal (no internet)", "n8n_edge is not internal");
  if (name === "n8n_egress") chk(!net.internal, "n8n_egress reaches the internet", "n8n_egress is internal: n8n could not call Meta");
}
const on = (net) => Object.entries(c.services).filter(([, s]) => Object.keys(s.networks ?? {}).includes(net)).map(([k]) => k).sort();
chk(JSON.stringify(on("n8n_edge")) === JSON.stringify(["n8n", "web"]), "n8n_edge is shared by n8n and web (Caddy) only", `n8n_edge members: ${on("n8n_edge")}`);
chk(JSON.stringify(on("n8n_egress")) === JSON.stringify(["n8n"]), "n8n_egress is shared with nobody", `n8n_egress members: ${on("n8n_egress")}`);
for (const net of ["backend", "admin", "egress", "edge"]) chk(!on(net).includes("n8n"), `n8n is not on ${net}`, `n8n is on ${net}`);
chk(!(n.ports ?? []).length, "no host port", `n8n publishes ports: ${JSON.stringify(n.ports)}`);
chk(!(n.profiles ?? []).length || n.profiles.includes("n8n"), "profile n8n", "wrong profile");
const vols = (n.volumes ?? []).map((v) => `${v.type}:${v.source}:${v.target}`);
chk(JSON.stringify(vols) === JSON.stringify(["volume:n8n_data:/home/node/.n8n"]), "only its own volume (n8n_data)", `n8n mounts: ${vols}`);
const env = n.environment ?? {};
const allowed = /^(N8N_|EXECUTIONS_|NODES_EXCLUDE$|GENERIC_TIMEZONE$|TZ$)/;
const stray = Object.keys(env).filter((k) => !allowed.test(k));
chk(!stray.length, "environment holds n8n settings only (no Mosaid secret)", `unexpected variables in n8n: ${stray}`);
for (const secret of ["0123456789abcdef", "dummy-pin", "dummy-postgres", "dummy-staff", "ZHVtbXktZmlsZXM"]) {
  if (secret === "0123456789abcdef") continue; // the n8n key itself
  chk(!JSON.stringify(env).includes(secret), `no ${secret}* value in n8n`, `a Mosaid secret (${secret}*) reaches n8n`);
}
const want = {
  N8N_HOST: "n8n.example.test", N8N_PROTOCOL: "https", N8N_PROXY_HOPS: "1", N8N_SECURE_COOKIE: "true",
  N8N_EDITOR_BASE_URL: "https://n8n.example.test/", N8N_WEBHOOK_URL: "https://n8n.example.test/", GENERIC_TIMEZONE: "Africa/Casablanca",
  N8N_DIAGNOSTICS_ENABLED: "false", N8N_VERSION_NOTIFICATIONS_ENABLED: "false", N8N_TEMPLATES_ENABLED: "false",
  N8N_BLOCK_ENV_ACCESS_IN_NODE: "true", N8N_COMMUNITY_PACKAGES_ENABLED: "false", N8N_PUBLIC_API_DISABLED: "true",
  N8N_MFA_ENABLED: "true", EXECUTIONS_DATA_SAVE_ON_SUCCESS: "none", EXECUTIONS_DATA_MAX_AGE: "168",
};
for (const [k, v] of Object.entries(want)) chk(env[k] === v, `${k}=${v}`, `${k}: expected ${v}, got ${env[k]}`);
chk(env.N8N_ENCRYPTION_KEY === "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", "N8N_ENCRYPTION_KEY comes from the env file", "N8N_ENCRYPTION_KEY not wired");
const excl = JSON.parse(env.NODES_EXCLUDE ?? "[]");
for (const node of ["executeCommand", "localFileTrigger", "readWriteFile", "ssh", "git"]) chk(excl.includes(`n8n-nodes-base.${node}`), `node excluded: ${node}`, `node NOT excluded: ${node}`);
chk(JSON.stringify(n.cap_drop) === JSON.stringify(["ALL"]), "cap_drop ALL", `cap_drop: ${n.cap_drop}`);
chk(!n.cap_add, "no capability added", `cap_add: ${n.cap_add}`);
chk((n.security_opt ?? []).includes("no-new-privileges:true"), "no-new-privileges", "no-new-privileges missing");
chk(Number(n.mem_limit) === 768 * 1024 * 1024 || n.mem_limit === "768m", "memory limit 768 MB", `mem_limit ${n.mem_limit}`);
chk(Number(n.cpus) === 1, "1 CPU", `cpus ${n.cpus}`);
chk(Number(n.pids_limit) > 0 && Number(n.pids_limit) <= 512, `pids limit ${n.pids_limit}`, `pids_limit ${n.pids_limit}`);
chk(!n.privileged && !n.network_mode && !n.pid && !n.ipc && !n.user, "not privileged, no host namespace", "privileged / host namespace / user override on n8n");
chk(n.restart === "unless-stopped", "restart unless-stopped", `restart ${n.restart}`);
chk(!!n.healthcheck && !n.healthcheck.disable, "healthcheck", "no healthcheck");
chk(!JSON.stringify(c.services.web.depends_on ?? {}).includes("n8n"), "web does not wait for n8n", "web depends on n8n");
chk(Object.values(c.services).every((s) => !JSON.stringify(s.depends_on ?? {}).includes("n8n")), "no service depends on n8n", "a service depends on n8n");
const ops = c.services.ops;
const nv = (ops.volumes ?? []).find((v) => v.target === "/data/n8n");
chk(nv && nv.source === "n8n_data" && nv.read_only === true, "ops sees the n8n volume read-only", "ops does not mount n8n_data read-only");
const others = Object.entries(c.services).filter(([k, s]) => k !== "ops" && k !== "n8n" && (s.volumes ?? []).some((v) => v.source === "n8n_data")).map(([k]) => k);
chk(!others.length, "no other service mounts the n8n volume", `n8n_data mounted by ${others}`);
chk(JSON.stringify(Object.keys(c.services.web.networks).sort()) === JSON.stringify(["admin", "backend", "compak_front", "edge", "n8n_edge"]), "web keeps its own networks next to compak_front", `web networks: ${Object.keys(c.services.web.networks)}`);
chk(c.networks.compak_front?.external === true && JSON.stringify(on("compak_front")) === JSON.stringify(["web"]), "compak_front is external and joined by web only", `compak_front members: ${on("compak_front")}`);
chk(!JSON.stringify(c.services.web.depends_on ?? {}).includes("compak"), "web does not wait for COMPAK", "web depends on COMPAK");
chk(c.services.web.environment.N8N_ALLOW_IPS === "192.0.2.1" && c.services.web.environment.N8N_DOMAIN === "n8n.example.test", "web gets N8N_DOMAIN and N8N_ALLOW_IPS", "web misses N8N_DOMAIN / N8N_ALLOW_IPS");
const ep = n.entrypoint ?? [];
chk(ep[0] === "/bin/sh" && ep[1] === "-c" && typeof ep[2] === "string", "entry point is a key guard", `entrypoint: ${JSON.stringify(ep)}`);
// `compose config` prints a literal dollar as $$ (so its output can be fed back); the container gets one $.
if (typeof ep[2] === "string") writeFileSync(process.env.ENTRY, ep[2].replaceAll("$$", "$"));
console.log(JSON.stringify({ bad, ok }));
' > "$WORK/walls.json"
node -e '
const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
for (const m of r.ok) console.log("ok   " + m);
for (const m of r.bad) console.error("FAIL " + m);
process.exit(r.bad.length ? 1 : 0);
' "$(dpath "$WORK/walls.json")" || fail=1

# ---- 3. the key guard, run with a stand-in tini
if [ -s "$WORK/entry.sh" ]; then
  mkdir -p "$WORK/bin"
  printf '#!/bin/sh\necho "TINI-STARTED $*"\n' > "$WORK/bin/tini"; chmod +x "$WORK/bin/tini"
  guard() { PATH="$WORK/bin:$PATH" N8N_ENCRYPTION_KEY="$1" sh -c "$(cat "$WORK/entry.sh")" n8n-entry 2>&1; }
  for k in "" "short" "0123456789abcdef0123456789abcde" "0000000000000000000000000000000000000000" "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" "0123456789abcdef 0123456789abcdef0123456789" "0123456789abcdef0123456789abcdef;ls" "0123456789abcdef0123456789abcdef\$(id)"; do
    if out="$(guard "$k")"; then bad "the guard let n8n start with a ${#k}-character key"; else
      case "$out" in *"refuses to start"*) ok "key guard refuses a bad key (${#k} characters)" ;; *) bad "guard failed without saying why: $out" ;; esac
    fi
  done
  if out="$(guard 0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef)"; then
    case "$out" in "TINI-STARTED -- /docker-entrypoint.sh") ok "key guard lets a 64-character key through and runs tini -- /docker-entrypoint.sh" ;; *) bad "guard started something else: $out" ;; esac
  else bad "the guard refused a good key: $out"; fi
else
  bad "no entry point script to test"
fi
# ---- 4. MCP on: the API container gets a valid consent address (MCP go-live review F1, 2026-12-05)
#   With MCP_PUBLIC_URL set and MCP_CONSENT_URL left out of the env file, the API container must still get
#   MCP_CONSENT_URL (else the API refuses to start: config_invalid, crash loop = full outage). MCP_REDIRECT_URIS
#   and MCP_CIMD_HOSTS must NOT reach the container as empty strings (an empty string empties the allow-lists).
#   The same rules are loaded through the API's real config in api/test/mcp-deploy.test.ts.
{ cat "$WORK/env"; echo "MCP_PUBLIC_URL=https://mcp.example.test"; } > "$WORK/env-mcp"
if dc "$WORK/env-mcp" config --format json > "$WORK/resolved-mcp.json" 2> "$WORK/mcp.err"; then
  ok "docker compose config validates with MCP_PUBLIC_URL set"
  JSON="$(dpath "$WORK/resolved-mcp.json")" node --input-type=module -e '
import { readFileSync } from "node:fs";
const e = JSON.parse(readFileSync(process.env.JSON, "utf8")).services.api.environment;
const bad = [];
if (e.MCP_PUBLIC_URL !== "https://mcp.example.test") bad.push(`MCP_PUBLIC_URL is ${e.MCP_PUBLIC_URL}`);
if (e.MCP_CONSENT_URL !== "https://app.example.test/connecteurs/autoriser") bad.push(`MCP_CONSENT_URL is ${JSON.stringify(e.MCP_CONSENT_URL)}, expected https://app.example.test/connecteurs/autoriser`);
for (const k of Object.keys(e).filter((k) => k.startsWith("MCP_"))) if (e[k] === "") bad.push(`${k} reaches the API empty`);
if (bad.length) { console.error("FAIL " + bad.join("; ")); process.exit(1); }
console.log("ok   API gets MCP_CONSENT_URL=" + e.MCP_CONSENT_URL + " (default from APP_DOMAIN); no empty MCP_* value");
' || fail=1
else
  cat "$WORK/mcp.err" >&2; bad "docker compose config rejected the file with MCP_PUBLIC_URL set"
fi
{ cat "$WORK/env-mcp"; echo "MCP_CONSENT_URL=https://app.example.test/autre"; } > "$WORK/env-mcp2"
if dc "$WORK/env-mcp2" config --format json | JSON_ONLY=1 node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.exit(JSON.parse(s).services.api.environment.MCP_CONSENT_URL==="https://app.example.test/autre"?0:1))'; then
  ok "MCP_CONSENT_URL from the env file wins over the default"
else
  bad "MCP_CONSENT_URL set in the env file is not passed through"
fi
# ---- 5. WhatsApp webhook + ClamAV profile on: walls and env wiring
cat >> "$WORK/env" <<'EOF'
WHATSAPP_WEBHOOK=on
WHATSAPP_VERIFY_TOKEN=dummy-wa-verify
WHATSAPP_APP_SECRET=dummy-wa-secret
WHATSAPP_ACCESS_TOKEN=dummy-wa-token
WHATSAPP_PHONE_NUMBER_ID=123456789012345
WHATSAPP_DISPLAY_NUMBER=+212600000000
CLAMAV_HOST=clamav
EOF
if dc "$WORK/env" --profile clamav config --format json > "$WORK/resolved-wa.json" 2> "$WORK/wa.err"; then
  ok "docker compose config validates with --profile clamav and WHATSAPP_WEBHOOK=on"
  JSON="$(dpath "$WORK/resolved-wa.json")" CLAMD_CONF="$(dpath "$ROOT/deploy/clamav/clamd.conf")" FRESHCLAM_CONF="$(dpath "$ROOT/deploy/clamav/freshclam.conf")" node --input-type=module -e '
import { readFileSync } from "node:fs";
const c = JSON.parse(readFileSync(process.env.JSON, "utf8"));
const bad = [];
const ok = [];
const chk = (cond, okMsg, badMsg) => (cond ? ok : bad).push(cond ? okMsg : badMsg);
const cl = c.services.clamav;
chk(!!cl, "service clamav exists", "service clamav is missing");
if (cl) {
  chk(/^clamav\/clamav:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/.test(cl.image), `clamav image pinned by version + digest (${cl.image.split("@")[0]})`, `clamav image not pinned: ${cl.image}`);
  chk(JSON.stringify(Object.keys(cl.networks ?? {}).sort()) === JSON.stringify(["clamav_edge", "clamav_egress"]), "clamav is on clamav_edge and clamav_egress only", `clamav networks: ${Object.keys(cl.networks ?? {})}`);
  chk(c.networks.clamav_edge?.internal === true, "clamav_edge is internal", "clamav_edge is not internal");
  chk(!c.networks.clamav_egress?.internal, "clamav_egress reaches the internet (freshclam)", "clamav_egress is internal");
  const on = (net) => Object.entries(c.services).filter(([, s]) => Object.keys(s.networks ?? {}).includes(net)).map(([k]) => k).sort();
  chk(JSON.stringify(on("clamav_edge")) === JSON.stringify(["api", "clamav"]), "clamav_edge shared by api and clamav only", `clamav_edge members: ${on("clamav_edge")}`);
  chk(JSON.stringify(on("clamav_egress")) === JSON.stringify(["clamav"]), "clamav_egress shared with nobody", `clamav_egress members: ${on("clamav_egress")}`);
  for (const net of ["backend", "admin", "edge", "egress"]) chk(!on(net).includes("clamav"), `clamav is not on ${net}`, `clamav is on ${net}`);
  chk(!(cl.ports ?? []).length, "clamav publishes no host port", `clamav ports: ${JSON.stringify(cl.ports)}`);
  chk(!Object.keys(cl.environment ?? {}).length, "clamav receives no Mosaid secrets/env", `clamav env: ${Object.keys(cl.environment ?? {})}`);
  chk(JSON.stringify(cl.cap_drop) === JSON.stringify(["ALL"]), "clamav cap_drop ALL", `clamav cap_drop: ${cl.cap_drop}`);
  chk(JSON.stringify(cl.cap_add) === JSON.stringify(["CHOWN", "DAC_OVERRIDE", "FOWNER", "SETUID", "SETGID"]), "clamav cap_add matches entrypoint requirements", `clamav cap_add: ${JSON.stringify(cl.cap_add)}`);
  chk((cl.security_opt ?? []).includes("no-new-privileges:true"), "clamav no-new-privileges", "clamav no-new-privileges missing");
  chk(Number(cl.mem_limit) === 3 * 1024 * 1024 * 1024 || cl.mem_limit === "3g", "clamav memory limit 3g", `clamav mem_limit: ${cl.mem_limit}`);
  const clVols = (cl.volumes ?? []).map((v) => `${v.type}:${v.source}:${v.target}:${v.read_only === true ? "ro" : "rw"}`);
  chk(clVols.some((v) => v.endsWith(":/etc/clamav/clamd.conf:ro")), "clamav mounts clamd.conf read-only", `clamav volumes: ${JSON.stringify(clVols)}`);
  chk(clVols.some((v) => v.endsWith(":/etc/clamav/freshclam.conf:ro")), "clamav mounts freshclam.conf read-only", `clamav volumes: ${JSON.stringify(clVols)}`);
  const clamdConf = readFileSync(process.env.CLAMD_CONF, "utf8");
  const freshclamConf = readFileSync(process.env.FRESHCLAM_CONF, "utf8");
  chk(/^ConcurrentDatabaseReload\s+no\s*$/m.test(clamdConf), "clamd.conf sets ConcurrentDatabaseReload no", "clamd.conf missing ConcurrentDatabaseReload no");
  chk(/^TestDatabases\s+no\s*$/m.test(freshclamConf), "freshclam.conf sets TestDatabases no", "freshclam.conf missing TestDatabases no");
  chk(!!cl.healthcheck && !cl.healthcheck.disable, "clamav healthcheck present", "clamav healthcheck missing");
}
const apiEnv = c.services.api.environment ?? {};
chk(apiEnv.WHATSAPP_WEBHOOK === "on", "api gets WHATSAPP_WEBHOOK=on", `WHATSAPP_WEBHOOK=${apiEnv.WHATSAPP_WEBHOOK}`);
chk(apiEnv.WHATSAPP_VERIFY_TOKEN === "dummy-wa-verify", "api gets WHATSAPP_VERIFY_TOKEN", "missing WHATSAPP_VERIFY_TOKEN");
chk(apiEnv.WHATSAPP_APP_SECRET === "dummy-wa-secret", "api gets WHATSAPP_APP_SECRET", "missing WHATSAPP_APP_SECRET");
chk(apiEnv.WHATSAPP_ACCESS_TOKEN === "dummy-wa-token", "api gets WHATSAPP_ACCESS_TOKEN", "missing WHATSAPP_ACCESS_TOKEN");
chk(apiEnv.WHATSAPP_PHONE_NUMBER_ID === "123456789012345", "api gets WHATSAPP_PHONE_NUMBER_ID", "missing WHATSAPP_PHONE_NUMBER_ID");
chk(apiEnv.WHATSAPP_DISPLAY_NUMBER === "+212600000000", "api gets WHATSAPP_DISPLAY_NUMBER", "missing WHATSAPP_DISPLAY_NUMBER");
chk(apiEnv.WHATSAPP_SALES_BOT === "on", "api gets WHATSAPP_SALES_BOT=on", `WHATSAPP_SALES_BOT=${apiEnv.WHATSAPP_SALES_BOT}`);
chk(apiEnv.WHATSAPP_SALES_BOT_MAX_PER_DAY === "30", "api gets WHATSAPP_SALES_BOT_MAX_PER_DAY=30", `WHATSAPP_SALES_BOT_MAX_PER_DAY=${apiEnv.WHATSAPP_SALES_BOT_MAX_PER_DAY}`);
chk(apiEnv.WHATSAPP_IP_MAX_PER_MIN === "300", "api gets WHATSAPP_IP_MAX_PER_MIN=300", `WHATSAPP_IP_MAX_PER_MIN=${apiEnv.WHATSAPP_IP_MAX_PER_MIN}`);
chk(apiEnv.CLAMAV_HOST === "clamav", "api gets CLAMAV_HOST=clamav", `CLAMAV_HOST=${apiEnv.CLAMAV_HOST}`);
chk(apiEnv.CLAMAV_PORT === "3310", "api gets CLAMAV_PORT=3310", `CLAMAV_PORT=${apiEnv.CLAMAV_PORT}`);
chk(apiEnv.CLAMAV_TIMEOUT_MS === "10000", "api gets CLAMAV_TIMEOUT_MS=10000", `CLAMAV_TIMEOUT_MS=${apiEnv.CLAMAV_TIMEOUT_MS}`);
chk(apiEnv.INBOX_PUBLIC_ALLOW_UNSCANNED === "off", "INBOX_PUBLIC_ALLOW_UNSCANNED defaults to off", `INBOX_PUBLIC_ALLOW_UNSCANNED=${apiEnv.INBOX_PUBLIC_ALLOW_UNSCANNED}`);
for (const m of ok) console.log("ok   " + m);
for (const m of bad) console.error("FAIL " + m);
process.exit(bad.length ? 1 : 0);
' || fail=1
else
  cat "$WORK/wa.err" >&2; bad "docker compose config rejected --profile clamav with WHATSAPP_WEBHOOK=on"
fi
# ---- 6. PostgreSQL JIT off (why: deploy/docker-compose.prod.yml, `command` of db). The running server: `mosaid.sh smoke`.
jit_off() {
  node -e '
const cmd = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).services.db.command ?? [];
if (cmd[0] === "postgres" && cmd.some((a, i) => a === "-c" && cmd[i + 1] === "jit=off")) process.exit(0);
console.error("db command: " + JSON.stringify(cmd)); process.exit(1);
' "$(dpath "$1")"
}
if jit_off "$WORK/resolved.json"; then ok "production PostgreSQL starts with JIT off"; else bad "production PostgreSQL would start with JIT on (sales orders take seconds to open)"; fi
if docker compose --env-file "$(dpath "$WORK/env")" -f "$(dpath "$ROOT/docker-compose.yml")" config --format json > "$WORK/resolved-local.json" && jit_off "$WORK/resolved-local.json"; then
  ok "local PostgreSQL (docker-compose.yml) starts with JIT off, as in production"
else
  bad "local PostgreSQL (docker-compose.yml) would start with JIT on, unlike production"
fi
# ---- 7. `compose run` also replaces a dependency whose settings changed (why it matters: deploy/docker-compose.prod.yml, `ops`).
# The one-off services have no dependency at all, so an older mosaid.sh is safe too; the others are run with --no-deps.
node -e '
const { readFileSync } = require("node:fs");
const { services } = JSON.parse(readFileSync(process.argv[1], "utf8"));
const needs = (s) => Object.keys(services[s].depends_on ?? {});
let bad = 0;
const chk = (good, yes, no) => { if (good) console.log("ok   " + yes); else { console.error("FAIL " + no); bad = 1; } };
for (const s of ["ops", "notice-reader", "finance-agent"]) chk(!needs(s).length, `${s} depends on no other service`, `${s} depends on ${needs(s)}: a timer would replace the database`);
const runs = readFileSync(process.argv[2], "utf8").replace(/\\\n\s*/g, " ").split("\n").filter((l) => !/^\s*#/.test(l) && / run --rm /.test(l))
  .map((l) => l.slice(l.indexOf(" run --rm ") + 10)).map((l) => ({ l, s: l.split(/\s+/).find((w) => w in services) }));
const unsafe = runs.filter(({ l, s }) => !s || (needs(s).length && !l.includes("--no-deps")));
const names = [...new Set(runs.map((r) => r.s))].sort();
chk(["finance-agent", "migrate", "notice-reader", "ops", "procurement-intelligence"].every((s) => names.includes(s)), `mosaid.sh: ${runs.length} one-off runs found (${names.join(", ")})`, `mosaid.sh: one-off runs not all recognised (${names})`);
chk(!unsafe.length, "mosaid.sh: no one-off run can replace the database", "mosaid.sh: add --no-deps to: " + unsafe.map((r) => r.l).join(" | "));
process.exit(bad);
' "$(dpath "$WORK/resolved.json")" "$(dpath "$ROOT/deploy/mosaid.sh")" || fail=1
# ---- 8. An external network that is missing stops every start: mosaid.sh makes compak_front before anything else.
if awk '/^start_stack\(\) \{/{getline; print; exit}' "$ROOT/deploy/mosaid.sh" | grep -qx '  ensure_compak_network'; then
  ok "mosaid.sh creates the network compak_front when it is missing, before starting anything"
else
  bad "start_stack must call ensure_compak_network first: without the network compak_front Mosaid does not start"
fi
[ "$fail" = 0 ] && echo "COMPOSE CHECK PASSED" || { echo "COMPOSE CHECK FAILED" >&2; exit 1; }
