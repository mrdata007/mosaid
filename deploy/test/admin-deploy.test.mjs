// Static checks of the admin dashboard's deploy files (plan 2026-11-20-admin-dashboard A7, D2/D3).
// No Docker, no network: reads the files. Run: node --test deploy/test/
// The routing itself (T29-T31 through a real Caddy) is deploy/test/caddy-admin.sh; on a running stack,
// deploy/scripts/smoke.sh.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const compose = file('docker-compose.prod.yml');
const caddy = file('caddy/Caddyfile');

/** The text of one top-level service block of the compose file (same cut as api/test/mail-deploy.test.ts). */
function service(name) {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(start > -1, `service ${name}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}
/** The services whose block names `net` under networks. */
function servicesOn(net) {
  const names = [...compose.matchAll(/^ {2}([a-z][a-z0-9-]*):\s*$/gm)].map((m) => m[1]);
  const top = compose.indexOf('\nnetworks:\n');
  return names.filter((n) => compose.indexOf(`\n  ${n}:\n`) < top && new RegExp(`(networks: \\[[^\\]]*\\b${net}\\b|^ {6}${net}:)`, 'm').test(service(n)));
}
/** The body of a Caddyfile site block, from its address line to the closing brace at column 0. */
function site(address) {
  const i = caddy.indexOf(`\n${address} {\n`);
  assert.ok(i > -1, `site ${address}`);
  const j = caddy.indexOf('\n}\n', i + 1);
  return caddy.slice(i + 1, j + 2);
}
const codeOnly = (s) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

test('admin-api: own login only, never the migration login or the customer API login', () => {
  const a = service('admin-api');
  assert.match(a, /DATABASE_ADMIN_API_URL: postgres:\/\/erp_admin:\$\{ERP_ADMIN_PASSWORD:\?/);
  for (const bad of ['DATABASE_ADMIN_URL', 'DATABASE_URL:', 'erp_migrator', 'erp_api', 'ERP_MIGRATOR_PASSWORD', 'ERP_API_PASSWORD', 'PGPASSWORD', 'POSTGRES_PASSWORD', 'FILES_MASTER_KEY', 'env_file']) {
    assert.ok(!codeOnly(a).includes(bad), `admin-api must not receive ${bad}`);
  }
  assert.match(a, /STAFF_PEPPER: \$\{STAFF_PEPPER:\?/);
  assert.match(a, /ADMIN_ORIGIN: \$\{ADMIN_ORIGIN:-https:\/\/\$\{ADMIN_DOMAIN:\?/);
  assert.match(a, /ADMIN_ALLOW_IPS: \$\{ADMIN_ALLOW_IPS:-\}/);
  assert.match(a, /PIN_PEPPER: \$\{PIN_PEPPER:-\}/, 'set = onboarding on (A8), empty = its routes 404');
  assert.match(a, /WEB_APP_URL: \$\{WEB_APP_URL:-https:\/\/\$\{APP_DOMAIN:\?/, 'the address on the access sheets (S4-2)');
});

test('admin-api: same image, admin entry, internal address, hardened, 512 MB, no volume, not published', () => {
  const a = service('admin-api');
  assert.match(a, /image: mosaid-api:\$\{MOSAID_IMAGE_TAG:-local\}/);
  assert.match(a, /command: \["node_modules\/\.bin\/tsx", "src\/admin\/main\.ts"\]/);
  assert.match(a, /HOST: 0\.0\.0\.0/);
  assert.match(a, /PORT: "8081"/);
  assert.match(a, /NODE_ENV: production/);
  assert.match(a, /read_only: true/);
  assert.match(a, /<<: \*hardening/);
  assert.match(a, /mem_limit: 512m/);
  // #525: override api.Dockerfile's UV_THREADPOOL_SIZE=16 and cap glibc arenas so 32 MB scrypt / 19 MB argon2id
  // buffers return to the kernel instead of ratcheting anon-rss into cgroup OOM.
  assert.match(a, /UV_THREADPOOL_SIZE: "4"/);
  assert.match(a, /MALLOC_ARENA_MAX: "2"/);
  assert.match(a, /MALLOC_MMAP_THRESHOLD_: "131072"/);
  assert.match(a, /tmpfs: \[\/tmp\]/);
  assert.ok(!/^\s+volumes:/m.test(a), 'no volume');
  assert.ok(!/^\s+ports:/m.test(a), 'not published');
  assert.ok(!/^\s+build:/m.test(a), 'built once, as the api image');
  assert.match(a, /migrate: \{ condition: service_completed_successfully \}/);
});

test('admin-api health check: loopback /admin/v1/healthz inside the container', () => {
  const a = service('admin-api');
  assert.match(a, /fetch\('http:\/\/127\.0\.0\.1:8081\/admin\/v1\/healthz'\)/);
});

test('trusted proxy = Caddy fixed address on the admin network, and only Caddy and admin-api are on it', () => {
  const a = service('admin-api');
  const w = service('web');
  assert.match(a, /ADMIN_TRUSTED_PROXY: \$\{ADMIN_NET_PREFIX:-172\.30\.81\}\.2\n/);
  assert.match(w, /admin:\n {8}ipv4_address: \$\{ADMIN_NET_PREFIX:-172\.30\.81\}\.2\n/);
  assert.match(a, /admin:\n(?: {8}#.*\n)* {8}aliases: \[admin-api-edge\]/);
  // Found by localtest: admin-api starts first; without its own fixed address Docker gives it .2 (Caddy's).
  assert.match(a, /\n {8}ipv4_address: \$\{ADMIN_NET_PREFIX:-172\.30\.81\}\.3\n/);
  assert.match(compose, /\n {2}admin:\n {4}internal: true\n {4}ipam:\n {6}config:\n {8}- subnet: \$\{ADMIN_NET_PREFIX:-172\.30\.81\}\.0\/29\n/);
  assert.deepEqual(servicesOn('admin').sort(), ['admin-api', 'web']);
});

test('web gets ADMIN_DOMAIN and the allow-list; the customer site does not wait for the dashboard', () => {
  const w = service('web');
  assert.match(w, /ADMIN_DOMAIN: \$\{ADMIN_DOMAIN:\?/);
  assert.match(w, /ADMIN_ALLOW_IPS: \$\{ADMIN_ALLOW_IPS:-\}/);
  assert.ok(!w.includes('admin-api:'), 'web does not depend on admin-api');
  // no other service reaches the admin program's values
  for (const s of ['api', 'ops', 'db']) assert.ok(!codeOnly(service(s)).includes('STAFF_PEPPER'), `${s} has no STAFF_PEPPER`);
  assert.match(service('migrate'), /STAFF_PEPPER: \$\{STAFF_PEPPER:-\}/, 'the staff CLI runs in migrate');
});

test('Caddy: only the admin site proxies to the admin program; its health check is never routed', () => {
  const code = codeOnly(caddy);
  assert.equal((code.match(/admin-api/g) ?? []).length, 1, 'one reverse_proxy to admin-api-edge');
  assert.ok(!code.includes(':8081') || code.includes('admin-api-edge:8081'));
  const admin = codeOnly(site('{$ADMIN_DOMAIN}'));
  assert.ok(!admin.includes('api:8080'), 'the customer API is not on the admin name');
  const health = admin.indexOf('respond @healthz "not found" 404');
  const proxy = admin.indexOf('reverse_proxy @admin_api admin-api-edge:8081');
  const outside = admin.indexOf('respond @outside');
  assert.ok(outside > -1 && health > outside && proxy > health, 'allow-list, then health check 404, then the proxy (route keeps the order)');
  assert.match(admin, /@healthz path \/admin\/v1\/healthz \/admin\/v1\/healthz\/\*/);
  assert.match(admin, /^\troute \{/m);
});

test('Caddy: X-Forwarded-For is overwritten with the connecting address, never appended', () => {
  const admin = codeOnly(site('{$ADMIN_DOMAIN}'));
  assert.match(admin, /reverse_proxy @admin_api admin-api-edge:8081 \{\n\t+header_up X-Forwarded-For \{remote_host\}\n/);
  assert.ok(!/header_up \+X-Forwarded-For/.test(caddy), 'no append');
  assert.ok(!/trusted_proxies/.test(codeOnly(caddy)), 'Caddy trusts no incoming X-Forwarded-For');
});

test('Caddy: admin headers = security_headers + no-store + noindex, on errors too', () => {
  const admin = codeOnly(site('{$ADMIN_DOMAIN}'));
  assert.equal((admin.match(/import security_headers/g) ?? []).length, 2, 'site + handle_errors');
  assert.equal((admin.match(/Cache-Control "no-store"/g) ?? []).length, 2);
  assert.equal((admin.match(/X-Robots-Tag "noindex"/g) ?? []).length, 2);
  assert.match(admin, /handle_errors \{/);
  assert.match(admin, /@outside not remote_ip \{\$ADMIN_CADDY_ALLOW\}/);
  assert.match(admin, /@customer_api path \/v1 \/v1\/\* \/healthz\n\t+respond @customer_api "not found" 404/);
  assert.match(admin, /root \* \/srv\/admin\n\t+try_files \{path\} \/index\.html\n\t+file_server/);
});

test('Caddy: the four other sites answer 404 for /admin/v1 (T29)', () => {
  assert.match(caddy, /\(no_admin\) \{\n\thandle \/admin\/v1\* \{\n\t\trespond "not found" 404\n\t\}\n\}/);
  for (const s of ['{$SITE_DOMAIN}', '{$APP_DOMAIN}', '{$API_DOMAIN}', '{$MCP_DOMAIN}']) {
    assert.match(site(s), /\n\timport no_admin\n/, `${s} imports no_admin`);
  }
});

test('web image builds the dashboard to /srv/admin and runs Caddy through env.sh', () => {
  const d = file('web.Dockerfile');
  assert.match(d, /RUN cd web && npm run build:admin/);
  assert.match(d, /COPY --from=build \/srv\/web\/dist-admin \/srv\/admin/);
  assert.match(d, /COPY --chmod=755 deploy\/caddy\/env\.sh \/usr\/local\/bin\/mosaid-caddy-env/);
  assert.match(d, /ENTRYPOINT \["\/usr\/local\/bin\/mosaid-caddy-env"\]/);
  assert.match(d, /CMD \["caddy", "run", "--config", "\/etc\/caddy\/Caddyfile", "--adapter", "caddyfile"\]/);
  assert.match(file('web.Dockerfile.dockerignore'), /^web\/dist-admin$/m);
});

test('env template: names only, no value for any admin secret', () => {
  const e = file('mosaid.env.example');
  for (const v of ['ERP_ADMIN_PASSWORD', 'STAFF_PEPPER', 'ADMIN_ALLOW_IPS']) assert.match(e, new RegExp(`^${v}=$`, 'm'));
  assert.match(e, /^ADMIN_DOMAIN=admin\.mosaid\.ma$/m);
  assert.ok(!/^DATABASE_ADMIN_API_URL=/m.test(e), 'compose builds the URL from ERP_ADMIN_PASSWORD');
  assert.ok(!/^ADMIN_TRUSTED_PROXY=/m.test(e), 'compose sets it (Caddy fixed address)');
});

test('install.sh: erp_admin before the migrations, generated secrets, health-beat timer, the manual steps', () => {
  const s = file('install.sh');
  const login = s.indexOf('"$HERE/mosaid.sh" admin-login');
  const up = s.indexOf('"$HERE/mosaid.sh" up');
  assert.ok(login > -1 && up > login, 'admin-login runs before up (migrate)');
  assert.match(s, /for v in POSTGRES_PASSWORD ERP_MIGRATOR_PASSWORD ERP_API_PASSWORD ERP_ADMIN_PASSWORD PIN_PEPPER STAFF_PEPPER; do fill/);
  assert.match(s, /ADMIN_DOMAIN ACME_EMAIL/, 'ADMIN_DOMAIN required');
  assert.match(s, /mosaid-health-beat\.service mosaid-health-beat\.timer/);
  assert.match(s, /systemctl enable [^\n]*mosaid-health-beat\.timer/);
  assert.match(s, /systemctl start [^\n]*mosaid-health-beat\.timer/);
  // weekly Base de prix Mosaid refresh: copied, enabled and started like the other timers
  assert.match(s, /mosaid-calc-market\.service mosaid-calc-market\.timer/);
  assert.match(s, /systemctl enable [^\n]*mosaid-calc-market\.timer/);
  assert.match(s, /systemctl start [^\n]*mosaid-calc-market\.timer/);
  assert.match(file('systemd/mosaid-calc-market.timer'), /^OnCalendar=Sun \*-\*-\* 03:10:00$/m);
  assert.match(file('systemd/mosaid-calc-market.service'), /ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh calc-market$/m);
  assert.match(file('mosaid.sh'), /calc-market\) .*src\/cli\/calc-market\.ts/);
  // daily billing e-mails (1455): copied, enabled and started like the other timers; the command and the 09:00 timer exist
  assert.match(s, /mosaid-billing-mails\.service mosaid-billing-mails\.timer/);
  assert.match(s, /systemctl enable [^\n]*mosaid-billing-mails\.timer/);
  assert.match(s, /systemctl start [^\n]*mosaid-billing-mails\.timer/);
  assert.match(file('systemd/mosaid-billing-mails.timer'), /^OnCalendar=\*-\*-\* 09:00:00$/m);
  assert.match(file('systemd/mosaid-billing-mails.service'), /ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh billing-mails$/m);
  assert.match(file('mosaid.sh'), /billing-mails\) .*src\/cli\/send-billing-mails\.ts/);
  // lifecycle e-mail events (1457): every 5 minutes, like the other timers; the command exists
  assert.match(s, /mosaid-lifecycle-send\.service mosaid-lifecycle-send\.timer/);
  assert.match(s, /systemctl enable [^\n]*mosaid-lifecycle-send\.timer/);
  assert.match(s, /systemctl start [^\n]*mosaid-lifecycle-send\.timer/);
  assert.match(file('systemd/mosaid-lifecycle-send.timer'), /^OnCalendar=\*:0\/1$/m);
  assert.match(file('systemd/mosaid-lifecycle-send.service'), /ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh lifecycle-send$/m);
  assert.match(file('mosaid.sh'), /lifecycle-send\) .*src\/cli\/send-lifecycle-events\.ts/);
  // 1610: the guide 2027 leads retry job, every 15 minutes
  assert.match(s, /mosaid-guide-leads-sync\.service mosaid-guide-leads-sync\.timer/);
  assert.match(s, /systemctl enable [^\n]*mosaid-guide-leads-sync\.timer/);
  assert.match(s, /systemctl start [^\n]*mosaid-guide-leads-sync\.timer/);
  assert.match(file('systemd/mosaid-guide-leads-sync.timer'), /^OnCalendar=\*:0\/15$/m);
  assert.match(file('systemd/mosaid-guide-leads-sync.service'), /ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh guide-leads-sync$/m);
  assert.match(file('mosaid.sh'), /guide-leads-sync\) .*src\/cli\/guide-leads-sync\.ts sync /);
  assert.match(file('mosaid.sh'), /guide-leads-requeue\) .*src\/cli\/guide-leads-sync\.ts requeue /);
  assert.match(file('mosaid.sh'), /guide-leads-status\) .*src\/cli\/guide-leads-sync\.ts status /);
  assert.match(file('mosaid.sh'), /guide-leads-purge\) .*src\/cli\/guide-leads-sync\.ts purge /);
  // the n8n key lives ONLY in the ops service (the sender), never in the internet-facing api service
  const compose = file('docker-compose.prod.yml');
  assert.equal(compose.split('N8N_LIFECYCLE_KEY: ${N8N_LIFECYCLE_KEY:-}').length - 1, 1);
  assert.ok(compose.indexOf('N8N_LIFECYCLE_KEY: ${N8N_LIFECYCLE_KEY:-}') > compose.indexOf('  ops:'));
  assert.match(s, /3 steps by hand/);
  const m = file('mosaid.sh');
  assert.match(m, /SELECT 1 FROM pg_roles WHERE rolname = 'erp_admin'/, 'only when the role is missing');
  assert.match(m, /sql="\$HERE\/admin-login\.sql"/);
  assert.match(m, /elif \[\[ "\$\{1:-\}" == --rotate \]\]; then\n\s+sql="\$HERE\/admin-password\.sql"/, 'admin-login --rotate (S4-7)');
  // S4-6: a file without a final newline gets one before a name is appended
  assert.match(s, /\[\[ -s "\$ENV_FILE" && -n "\$\(tail -c 1 "\$ENV_FILE"\)" \]\] && echo >> "\$ENV_FILE"/);
  // S4-5: the password is set by ALTER ROLE in a session that logs no statement text
  for (const f of ['admin-login.sql', 'admin-password.sql']) {
    const q = file(f);
    const set = q.indexOf('SET log_min_error_statement = panic;');
    assert.ok(set > -1 && q.includes("SET log_statement = 'none';") && q.includes('SET log_min_duration_statement = -1;'), f);
    assert.ok(set < q.indexOf("ALTER ROLE erp_admin PASSWORD :'admin_password';"), `${f}: SETs before the password`);
  }
  assert.match(file('admin-login.sql'), /CREATE ROLE erp_admin LOGIN NOINHERIT NOBYPASSRLS NOCREATEDB NOCREATEROLE;/, 'no password in CREATE ROLE');
  assert.match(m, /staff\) "\$\{COMPOSE\[@\]\}" run --rm -T --no-deps migrate node_modules\/\.bin\/tsx src\/cli\/staff\.ts "\$@"/);
});

test('env.sh: commas -> spaces, empty = everyone, a bad value closes the admin site only (S4-1)', (t) => {
  const sh = spawnSync('sh', ['-c', 'echo ok']);
  if (sh.status !== 0) return t.skip('no sh on this machine');
  const script = fileURLToPath(new URL('../caddy/env.sh', import.meta.url));
  const run = (value) =>
    spawnSync('sh', [script, 'sh', '-c', 'printf %s "$ADMIN_CADDY_ALLOW"'], { env: { ...process.env, ADMIN_ALLOW_IPS: value }, encoding: 'utf8' });
  assert.equal(run('').stdout, '0.0.0.0/0 ::/0');
  assert.equal(run(' , ').stdout, '0.0.0.0/0 ::/0');
  assert.equal(run('196.200.1.2').stdout, '196.200.1.2');
  assert.equal(run('196.200.1.2, 41.250.0.0/16,2001:db8::/32').stdout, '196.200.1.2 41.250.0.0/16 2001:db8::/32');
  assert.equal(run(' 1.2.3.4 ,\t::ffff:10.0.0.1 ').stdout, '1.2.3.4 ::ffff:10.0.0.1', 'items trimmed like the admin program');
  for (const bad of ['1.2.3.4}', '1.2.3.4\nrespond 200', '{$X}', 'all', '1.2.3.4;rm', '1.2.3.4/33', '::/129', '1.2.3.4 5.6.7.8', '01.2.3.4', '1::2::3', 'fe80::1%eth0', '1.2.3.4/8/8', '1.2.3']) {
    const r = run(bad);
    assert.equal(r.status, 0, `Caddy still starts: ${JSON.stringify(bad)}`);
    assert.equal(r.stdout, '192.0.2.1/32', `admin site closed to everyone: ${JSON.stringify(bad)}`);
    assert.match(r.stderr, /ADMIN_ALLOW_IPS .*ADMIN site now refuses everyone/);
  }
});
