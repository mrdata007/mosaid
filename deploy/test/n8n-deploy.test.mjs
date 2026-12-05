// Static checks of the n8n deploy files (docs/deploy/n8n.md). No Docker, no network: reads the files and runs
// env.sh. Run: node --test deploy/test/n8n-deploy.test.mjs
// The routing through a real Caddy is deploy/test/caddyfile-check.sh (CI); the compose walls are
// deploy/test/compose-check.sh (CI); the backup round trip is deploy/test/n8n-backup.sh (CI).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const caddy = file('caddy/Caddyfile');
const envExample = file('mosaid.env.example');
const script = fileURLToPath(new URL('../caddy/env.sh', import.meta.url));

function site(address) {
  const start = caddy.indexOf(`\n${address} {\n`);
  assert.ok(start > -1, `site ${address}`);
  const end = caddy.indexOf('\n}\n', start + 1);
  return caddy.slice(start, end + 3);
}
const codeOnly = (t) => t.split('\n').filter((l) => !l.trim().startsWith('#')).join('\n');

const run = (admin, n8n) =>
  spawnSync('sh', [script, 'sh', '-c', 'printf "%s|%s" "$ADMIN_CADDY_ALLOW" "$N8N_CADDY_ALLOW"'], {
    env: { PATH: process.env.PATH, ADMIN_ALLOW_IPS: admin, N8N_ALLOW_IPS: n8n },
    encoding: 'utf8',
  });

test('env.sh: the n8n list FAILS CLOSED (empty = nobody), the admin list keeps its meaning (empty = everyone)', (t) => {
  if (spawnSync('sh', ['-c', 'echo ok']).status !== 0) return t.skip('no sh on this machine');
  const empty = run('', '');
  assert.equal(empty.stdout, '0.0.0.0/0 ::/0|192.0.2.1/32');
  assert.match(empty.stderr, /N8N_ALLOW_IPS is empty: the n8n EDITOR refuses everyone/);
  assert.equal(run('', ' , ').stdout, '0.0.0.0/0 ::/0|192.0.2.1/32', 'commas and blanks only = empty');
  assert.equal(run('', '102.78.73.102').stdout, '0.0.0.0/0 ::/0|102.78.73.102');
  assert.equal(run('', '102.78.73.102, 41.250.0.0/16,2001:db8::/32').stdout, '0.0.0.0/0 ::/0|102.78.73.102 41.250.0.0/16 2001:db8::/32');
  assert.equal(run('1.2.3.4', '').stdout, '1.2.3.4|192.0.2.1/32', 'the two lists are independent');
});

test('env.sh: a bad N8N_ALLOW_IPS closes the editor only; nothing can reach the Caddyfile', (t) => {
  if (spawnSync('sh', ['-c', 'echo ok']).status !== 0) return t.skip('no sh on this machine');
  for (const bad of ['1.2.3.4}', '1.2.3.4\nrespond 200', '{$X}', 'all', '0.0.0.0', '1.2.3.4;rm', '1.2.3.4/33', '::/129', '1.2.3.4 5.6.7.8', '01.2.3.4', 'fe80::1%eth0', '1.2.3']) {
    const r = run('9.9.9.9', bad);
    assert.equal(r.status, 0, `Caddy still starts: ${JSON.stringify(bad)}`);
    const [admin, n8n] = r.stdout.split('|');
    if (bad !== '0.0.0.0') {
      assert.equal(n8n, '192.0.2.1/32', `editor closed: ${JSON.stringify(bad)}`);
      assert.match(r.stderr, /N8N_ALLOW_IPS is not a list of addresses.*n8n EDITOR now refuses everyone/);
    }
    assert.equal(admin, '9.9.9.9', 'the admin list is untouched');
  }
});

test('Caddyfile: the n8n site is public for /webhook/* only (test URLs are allow-listed), closed to everything else, in this order', () => {
  const n8n = codeOnly(site('{$N8N_DOMAIN:n8n.mosaid.ma}'));
  assert.match(n8n, /^\troute \{/m);
  const pub = n8n.indexOf('@public {');
  const proxyPublic = n8n.indexOf('reverse_proxy @public n8n:5678');
  const outside = n8n.indexOf('@outside not remote_ip {$N8N_CADDY_ALLOW}');
  const deny = n8n.indexOf('respond @outside "forbidden" 403');
  const proxyAll = n8n.indexOf('reverse_proxy n8n:5678');
  assert.ok(pub > -1 && proxyPublic > pub && outside > proxyPublic && deny > outside && proxyAll > deny, 'public paths, then the allow-list, then the rest (route keeps the order)');
  assert.match(n8n, /path \/webhook\/\*\n/);
  assert.ok(!/@public \{[^}]*webhook-test/.test(n8n), '/webhook-test/* is not public');
  assert.match(n8n, /not path_regexp \\\.\\\./, 'no ".." in a public path');
  assert.ok(!/path[^\n]*(\/rest|\/signin|\/form|\/healthz|webhook-waiting)/.test(n8n.slice(pub, proxyPublic)), 'nothing but the two webhook paths is public');
  assert.equal((n8n.match(/header_up X-Forwarded-For \{remote_host\}/g) ?? []).length, 2, 'X-Forwarded-For overwritten on both proxies');
  assert.ok(!/header_up \+X-Forwarded-For|trusted_proxies/.test(n8n), 'no append, no trusted proxy');
  assert.match(n8n, /max_size 2MB/);
  assert.ok(!n8n.includes('api:8080') && !n8n.includes('admin-api'), 'n8n site reaches n8n only');
  assert.ok(!/ADMIN_CADDY_ALLOW/.test(n8n), 'it uses its own list, never the admin one');
});

test('Caddyfile: the n8n headers add to n8n\'s own CSP, never replace it; the strict app CSP is not used here', () => {
  const snippet = codeOnly(caddy.slice(caddy.indexOf('(n8n_headers) {'), caddy.indexOf('\n}\n', caddy.indexOf('(n8n_headers) {')) + 3));
  assert.match(snippet, /^\t\tdefer$/m);
  assert.match(snippet, /\+Content-Security-Policy "frame-ancestors 'self'; base-uri 'none'; object-src 'none'"/);
  assert.ok(!/default-src|script-src|unsafe-/.test(snippet), 'no script policy of ours (n8n sends its own)');
  assert.match(snippet, /Strict-Transport-Security/);
  assert.match(snippet, /X-Content-Type-Options "nosniff"/);
  assert.match(snippet, /Cross-Origin-Opener-Policy "same-origin-allow-popups"/);
  const n8n = site('{$N8N_DOMAIN:n8n.mosaid.ma}');
  assert.ok(!n8n.includes('import security_headers'), 'the app\'s security_headers snippet is not used on the n8n site');
  assert.equal((n8n.match(/import n8n_headers/g) ?? []).length, 2, 'site + handle_errors');
});

test('mosaid.env.example documents N8N_DOMAIN, N8N_ENCRYPTION_KEY (empty) and N8N_ALLOW_IPS (empty)', () => {
  assert.match(envExample, /^N8N_DOMAIN=n8n\.mosaid\.ma$/m);
  assert.match(envExample, /^N8N_ENCRYPTION_KEY=$/m);
  assert.match(envExample, /^N8N_ALLOW_IPS=$/m);
  assert.match(envExample, /openssl rand -hex 32/);
});

test('mosaid.sh: backup runs the n8n copy first and never lets it skip the database backup; the pause is always undone', () => {
  const m = file('mosaid.sh');
  assert.match(m, /backup\) with_beat backup backup_all ;;/);
  const all = m.slice(m.indexOf('backup_all() {'), m.indexOf('n8n_restore() {'));
  assert.ok(all.indexOf('n8n_backup') < all.indexOf('/srv/deploy/backup.sh'), 'n8n copy first');
  assert.match(all, /n8n_backup \|\| \{/, 'its failure is recorded, then the database backup still runs');
  const snap = m.slice(m.indexOf('n8n_snapshot() {'), m.indexOf('n8n_backup() {'));
  assert.match(snap, /trap '"\$\{N8N_COMPOSE\[@\]\}" unpause n8n[^\n]*' EXIT/, 'unpause on every exit');
  assert.match(snap, /trap 'exit 1' TERM INT HUP/, 'a signal also unpauses');
  assert.ok(snap.indexOf('" pause n8n >/dev/null') > snap.indexOf('trap '), 'the trap is set before the pause');
});

test('mosaid.sh: a paused n8n (earlier backup killed) is resumed with an alert; the work inside the pause has a time limit', () => {
  const m = file('mosaid.sh');
  const snap = m.slice(m.indexOf('n8n_snapshot() {'), m.indexOf('n8n_backup() {'));
  assert.match(snap, /== paused \]\]; then\n\s+if "\$\{N8N_COMPOSE\[@\]\}" unpause n8n/, 'paused -> unpause first');
  assert.match(snap, /n8n_alert "Mosaid: n8n was found paused/);
  assert.match(snap, /timeout -k 10 300 "\$\{COMPOSE\[@\]\}" run .* ops \/srv\/deploy\/n8n-backup\.sh snapshot/, '300 s limit inside the pause');
  assert.match(m, /n8n_running\(\) \{ \[\[ "\$\(n8n_state\)" == running \|\| "\$\(n8n_state\)" == paused \]\]; \}/, 'paused counts as up (no restore over it)');
});

test('n8n-firewall.sh print: DNS + web out only, nothing to the host, private ranges or metadata', () => {
  const sh = fileURLToPath(new URL('../scripts/n8n-firewall.sh', import.meta.url));
  const r = spawnSync('bash', [sh, 'print', '--subnet', '172.31.0.0/24', '--bridge', 'br-abc123'], { encoding: 'utf8' });
  if (r.error) return; // no bash on this machine
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines[0], 'DOCKER-USER|-s 172.31.0.0/24 -j MOSAID-N8N');
  assert.equal(lines[1], 'INPUT|-i br-abc123 -j MOSAID-N8N-IN');
  const fwd = lines.filter((l) => l.startsWith('MOSAID-N8N|')).map((l) => l.split('|')[1]);
  assert.equal(fwd.at(-1), '-j DROP', 'default = drop');
  for (const must of ['-p udp --dport 53 -j RETURN', '-p tcp --dport 53 -j RETURN', '-d 169.254.0.0/16 -j DROP', '-d 10.0.0.0/8 -j DROP', '-d 172.16.0.0/12 -j DROP', '-d 192.168.0.0/16 -j DROP', '-p tcp -m multiport --dports 80,443 -j RETURN']) {
    assert.ok(fwd.includes(must), must);
  }
  // the private-range drops come before the general 80/443 allowance, so 443 to a private address is refused
  assert.ok(fwd.indexOf('-d 10.0.0.0/8 -j DROP') < fwd.indexOf('-p tcp -m multiport --dports 80,443 -j RETURN'));
  const inp = lines.filter((l) => l.startsWith('MOSAID-N8N-IN|')).map((l) => l.split('|')[1]);
  assert.equal(inp.at(-1), '-j DROP', 'nothing from n8n to the host');
  assert.notEqual(spawnSync('bash', [sh, 'print', '--subnet', 'x', '--bridge', 'br-abc123; id'], { encoding: 'utf8' }).status, 0, 'a bad value is refused');
  const unit = file('systemd/mosaid-n8n-firewall.service');
  assert.match(unit, /ExecStart=@MOSAID_DIR@\/deploy\/scripts\/n8n-firewall\.sh apply/);
});

test('mosaid.sh n8n-check-walls tries the real ports, the gateway and the metadata address, with an internet control', () => {
  const m = file('mosaid.sh');
  const w = m.slice(m.indexOf('n8n_check_walls() {'), m.indexOf('n8n_restore() {'));
  for (const hp of ['["db", 5432]', '["api", 8080]', '["admin-api", 8081]', '["admin-api-edge", 8081]', '"169.254.169.254", 80']) assert.ok(w.includes(hp), hp);
  assert.match(w, /\/proc\/net\/route/);
  assert.match(w, /control: the internet/);
});
