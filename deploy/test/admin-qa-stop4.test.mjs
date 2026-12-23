// QA STOP 4 (independent review) of the admin deploy files. No Docker, no network. Run: node --test deploy/test/admin-qa-stop4.test.mjs
// Tests marked { todo: true } record a finding that is NOT fixed yet (they do not fail the run).
import { spawnSync, execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(`${root}${p}`, 'utf8').replace(/\r\n/g, '\n');
const compose = read('deploy/docker-compose.prod.yml');
const envSh = fileURLToPath(new URL('../caddy/env.sh', import.meta.url));

function service(name) {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  assert.ok(start > -1, name);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}
const runEnvSh = (value) =>
  spawnSync('sh', [envSh, 'sh', '-c', 'printf %s "$ADMIN_CADDY_ALLOW"'], { env: { PATH: process.env.PATH, ADMIN_ALLOW_IPS: value }, encoding: 'utf8' });

// CHANGED by the builder for S4-1 (was: exit 1 = Caddy, and every site, down). A bad value now starts
// Caddy with the admin site closed to everyone (192.0.2.1/32) and a log line; nothing of the value
// reaches the Caddyfile. Same 19 values as before (NBSP included: only spaces / tabs are trimmed).
test('env.sh: a value that could carry Caddyfile or shell syntax closes the admin site only, never reaches Caddy', () => {
  const bad = ['1.2.3.4\nrespond 200', '1.2.3.4\r', '1.2.3.4\t5.6.7.8', "1.2.3.4'", '1.2.3.4"', '$(id)', '`id`', '1.2.3.4}', '{', '1.2.3.4;', '#x', '1.2.3.4 # c', '٣.2.3.4', '1.2.3.4 ', '1.2.3.4\\', 'private_ranges', '{env.X}', '*', '1.2.3.4|5'];
  for (const v of bad) {
    const r = runEnvSh(v);
    assert.equal(r.status, 0, JSON.stringify(v));
    assert.equal(r.stdout, '192.0.2.1/32', JSON.stringify(v));
    assert.match(r.stderr, /ADMIN site now refuses everyone/, JSON.stringify(v));
  }
});

test('env.sh normalises good values, and "," or blanks = everyone (same meaning as the admin program: off)', () => {
  assert.equal(runEnvSh('1.2.3.4,  ::1 , 10.0.0.0/8').stdout, '1.2.3.4 ::1 10.0.0.0/8');
  assert.equal(runEnvSh('').stdout, '0.0.0.0/0 ::/0');
  assert.equal(runEnvSh(' , ,').stdout, '0.0.0.0/0 ::/0');
  assert.equal(runEnvSh('   ').stdout, '0.0.0.0/0 ::/0');
});

test('install.sh generator: 43 chars of A-Za-z0-9_- (>= admin-login regex), distinct each time', () => {
  const rnd = () => execFileSync('sh', ['-c', "openssl rand -base64 32 | tr '+/' '-_' | tr -d '=\\n'"], { encoding: 'utf8' });
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const v = rnd().split(String.fromCharCode(13)).join('');
    assert.match(v, /^[A-Za-z0-9_-]{43}$/);
    seen.add(v);
  }
  assert.equal(seen.size, 40);
  assert.match(read('deploy/install.sh'), /rnd\(\) \{ openssl rand -base64 32 /);
});

test('admin-login: the password is only validated and printed into the pipe, never an argument', () => {
  const sh = read('deploy/mosaid.sh');
  const block = sh.slice(sh.indexOf('  admin-login)'), sh.indexOf('  staff)'));
  const uses = block.split('\n').filter((l) => l.includes('$pw') || l.includes('${pw'));
  for (const l of uses) assert.ok(/^\s*(pw=|if \[\[ ! "\$pw" =~|\{ printf '\\\\set admin_password)/.test(l), `unexpected use of the password: ${l}`);
  assert.ok(!/COMPOSE\[@\]\}".*\$pw/.test(block), 'no compose / psql argument carries the password');
  assert.match(block, /\^\[A-Za-z0-9_-\]\{24,\}\$/);
});

test('no secret value in any tracked deploy / docs file', () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', 'deploy', 'docs/deploy', 'Dockerfile', 'api/Dockerfile'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  for (const f of files) {
    if (/\.(png|ico|woff2?)$/.test(f)) continue;
    const text = readFileSync(`${root}${f}`, 'utf8');
    for (const [, name, value] of text.matchAll(/^\s*(?:export\s+)?([A-Z_]*(?:PASSWORD|PEPPER|SECRET|MASTER_KEY)[A-Z_]*)=["']?([A-Za-z0-9_+/=-]{20,})/gm)) {
      // the values made up for a test say so, as they are or in base64 (FILES_MASTER_KEY must be base64)
      const madeUp = [value, Buffer.from(value, 'base64').toString('latin1')].some((v) => /^dummy/i.test(v));
      // the name only: a real value must not end up in a public CI log
      assert.ok(madeUp, `${f}: ${name} holds a value that does not start with "dummy"`);
    }
  }
});

test('Dockerfiles carry no secret as ARG / ENV', () => {
  for (const f of ['deploy/web.Dockerfile']) {
    const t = read(f);
    assert.ok(!/^(ARG|ENV)\s+\w*(PASSWORD|PEPPER|SECRET|MASTER_KEY|TOKEN)/im.test(t), f);
  }
});

test('admin-api sits on backend + admin only: no edge, no egress, no published port', () => {
  const a = service('admin-api');
  const nets = a.slice(a.indexOf('    networks:'), a.indexOf('    depends_on:'));
  assert.match(nets, /backend:/);
  assert.match(nets, /admin:/);
  assert.ok(!/^ {6}(edge|egress):/m.test(nets));
  assert.ok(!/^\s+ports:/m.test(a));
  assert.match(compose, /\n {2}admin:\n {4}internal: true/);
});

test('1380 outbox: the admin program gets the PUBLIC key only; the PRIVATE key is named in the api service and nowhere else', () => {
  const adminApi = service('admin-api');
  assert.match(adminApi, /ACTIVATION_OUTBOX_PUBLIC_KEY/);
  assert.ok(!/ACTIVATION_OUTBOX_PRIVATE_KEY/.test(adminApi), 'admin-api must never hold the opening key');
  assert.ok(!/ACTIVATION_OUTBOX_PUBLIC_KEY/.test(service('api')), 'api needs no sealing key');
  assert.match(service('api'), /ACTIVATION_OUTBOX_PRIVATE_KEY/);
  for (const other of ['migrate', 'ops']) assert.ok(!/ACTIVATION_OUTBOX_PRIVATE_KEY/.test(service(other)), `${other} must not hold the opening key`);
});

test('which services receive PIN_PEPPER / STAFF_PEPPER (documented blast radius)', () => {
  const names = [...compose.matchAll(/^ {2}([a-z][a-z0-9-]*):\s*$/gm)].map((m) => m[1]).filter((n) => compose.indexOf(`\n  ${n}:\n`) < compose.indexOf('\nnetworks:\n'));
  const has = (v) => names.filter((n) => new RegExp(`^\\s+${v}:`, 'm').test(service(n)));
  assert.deepEqual(has('STAFF_PEPPER').sort(), ['admin-api', 'migrate']);
  // ops: create-company / issue-credentials hash the access sheet with the API's own pepper
  assert.deepEqual(has('PIN_PEPPER').sort(), ['admin-api', 'api', 'migrate', 'ops']);
});

// FLIPPED by the builder (S4-2 fixed): was { todo: true }.
test('FINDING: admin-api must get WEB_APP_URL (the address printed on access sheets), as api and migrate do', () => {
  assert.match(service('admin-api'), /WEB_APP_URL: \$\{WEB_APP_URL:-https:\/\/\$\{APP_DOMAIN/);
  assert.match(service('api'), /WEB_APP_URL: \$\{WEB_APP_URL:-https:\/\/\$\{APP_DOMAIN/);
});

// FLIPPED by the builder (S4-4 fixed): was { todo: true }.
test('FINDING: the compose comment on PIN_PEPPER must not say nothing reads it (slice A8 reads it)', () => {
  assert.ok(!/nothing reads it yet/.test(service('admin-api')));
  assert.match(service('admin-api'), /Slice A8/);
});
