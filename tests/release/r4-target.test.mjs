import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkR4Target, validateR4Target } from '../../tools/r4-target.ts';

const origin = 'https://stage.example.test';
const allowed = { R4_ALLOW_TARGET: 'stage.example.test', R4_APP_ORIGIN: origin };
test('live domains, nested subdomains and the live address are always refused on every target', () => {
  for (const host of ['mosaid.ma', 'app.mosaid.ma', 'api.mosaid.ma', 'portail.mosaid.ma', 'a.B.MOSAID.MA.', '2.31.160.130', '[::ffff:2.31.160.130]']) {
    for (const key of ['R4_APP_ORIGIN', 'R4_SITE_ORIGIN', 'R4_ADMIN_ORIGIN', 'R4_DATABASE_URL', 'TEST_DATABASE_URL']) {
      const protocol = key.endsWith('URL') ? 'postgresql://' : 'https://';
      assert.throws(() => validateR4Target({ ...allowed, R4_ALLOW_TARGET: host, [key]: protocol + host }), /refuses a production/);
    }
  }
});
test('external targets require exact hostname consent while the isolated loopback stack works by default', () => {
  assert.doesNotThrow(() => validateR4Target({ TEST_DATABASE_URL: 'postgres://127.0.0.1:5432/test' }));
  assert.doesNotThrow(() => validateR4Target({ ...allowed, R4_ADMIN_ORIGIN: origin + ':8443', R4_DATABASE_URL: 'postgres://localhost/test' }));
  assert.throws(() => validateR4Target({ R4_APP_ORIGIN: origin }), /R4_ALLOW_TARGET/);
  assert.throws(() => validateR4Target({ ...allowed, R4_APP_ORIGIN: origin + '.elsewhere.test' }), /R4_ALLOW_TARGET/);
  assert.throws(() => validateR4Target({ ...allowed, R4_SITE_ORIGIN: 'https://other.test' }), /R4_ALLOW_TARGET/);
  assert.throws(() => validateR4Target({ R4_ADMIN_ORIGIN: origin }), /require R4_APP_ORIGIN/);
  assert.throws(() => validateR4Target({ ...allowed, R4_DATABASE_URL: 'postgres://localhost/test?host=api.mosaid.ma' }), /explicit PostgreSQL host/);
});
test('an explicitly approved staging alias resolving to the production address is refused', async () => {
  for (const address of ['2.31.160.130', '::ffff:2.31.160.130']) {
    await assert.rejects(checkR4Target(allowed, async () => [{ address: '192.0.2.10' }, { address }]), /refuses a production/);
  }
  await assert.doesNotReject(checkR4Target(allowed, async () => [{ address: '192.0.2.10' }]));
});
test('both actual entry points reject production before starting servers or creating any companies', () => {
  const cwd = fileURLToPath(new URL('../../web/', import.meta.url));
  for (const args of [['../tools/r4-hunt.mjs'], ['node_modules/@playwright/test/cli.js', 'test', '-c', 'playwright.release-check.config.ts', '--list']]) {
    const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8', env: { ...process.env, R4_APP_ORIGIN: 'https://app.mosaid.ma', R4_ALLOW_TARGET: 'app.mosaid.ma' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /R4 refuses a production/);
    assert.doesNotMatch(result.stdout, /Private hunter|Running \d+ tests/);
  }
});
