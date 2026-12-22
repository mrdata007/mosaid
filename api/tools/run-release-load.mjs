// Run from the repository root with npm run test:release-load (Node 24 and Docker).
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
if (args.some((arg) => arg !== '--verify-issues')) throw new Error('Usage: npm run test:release-load [-- --verify-issues]');

const name = 'mosaid-release-load-' + randomUUID();
const api = fileURLToPath(new URL('../', import.meta.url));
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();
docker('run', '--rm', '-d', '--name', name, '-p', '127.0.0.1::5432',
  '-e', 'POSTGRES_PASSWORD=postgres', 'postgres:16.16', 'postgres', '-c', 'jit=off');   // as in production
try {
  let ready = false;
  for (let i = 0; i < 90 && !ready; i++) {
    ready = spawnSync('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'ignore' }).status === 0;
    if (!ready) await delay(1000);
  }
  if (!ready) throw new Error('The disposable PostgreSQL 16 server did not become ready');
  const binding = docker('port', name, '5432/tcp');
  const match = /^127\.0\.0\.1:(\d+)$/.exec(binding);
  if (!match) throw new Error('Expected a single loopback PostgreSQL port');
  const result = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'tools/release-load.ts',
    '--db-url', 'postgres://postgres:postgres@127.0.0.1:' + match[1] + '/mosaid_load',
    '--users', '10', '--duration-sec', '600', '--report', '../docs/launch/load-test-report.md', ...args],
    { cwd: api, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  docker('stop', name);
}
