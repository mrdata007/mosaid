// Fable review B-2 (tender agent V1): the shared notice reader runs in its OWN compose service, never in `ops`.
// Static checks of the deploy files (no Docker): the service gets ONLY its login URL, its own provider key and TZ;
// no volume, no published port, no admin / API / mailer / importer URL, no files key; mosaid.sh and the systemd unit
// run that service. Also: the pre-deploy time-zone check exists (mosaid.sh tz-check, CI on the built images).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const compose = file('deploy/docker-compose.prod.yml');
const mosaid = file('deploy/mosaid.sh');

function service(name: string): string {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}
const code = (s: string) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

describe('deploy: the notice reader service', () => {
  const s = code(service('notice-reader'));
  it('only its login URL, its own provider key and TZ', () => {
    const env = s.slice(s.indexOf('    environment:\n') + 17).split('\n').filter((l) => /^ {6}[A-Z_]+:/.test(l)).map((l) => l.trim().split(':')[0]);
    expect(env.sort()).toEqual(['DATABASE_NOTICE_READER_URL', 'NOTICE_READER_ANTHROPIC_KEY', 'TZ']);
    for (const v of ['DATABASE_ADMIN_URL', 'DATABASE_URL', 'DATABASE_NOTICE_URL', 'DATABASE_MAILER_URL', 'ANTHROPIC_API_KEY', 'PGPASSWORD', 'FILES_MASTER_KEY', 'PIN_PEPPER']) {
      expect(s).not.toMatch(new RegExp(`\b${v}\b`));
    }
  });
  it('the reader CLI as entry; no volume, no port; database + provider networks only; read-only', () => {
    expect(s).toMatch(/entrypoint: \["node_modules\/\.bin\/tsx", "src\/cli\/notice-reader\.ts"\]/);
    expect(s).not.toMatch(/^\s+volumes:/m);
    expect(s).not.toMatch(/^\s+ports:/m);
    expect(s).toMatch(/networks: \[backend, egress\]/);
    expect(s).toMatch(/read_only: true/);
    expect(s).toMatch(/profiles: \[notice-reader\]/);
  });
  it('mosaid.sh and the systemd unit run that service, not ops', () => {
    const line = mosaid.split('\n').find((l) => /^\s+notice-reader\)/.test(l))!;
    expect(line).toMatch(/--profile notice-reader run --rm -T notice-reader/);
    expect(line).not.toMatch(/\bops\b/);
    expect(file('deploy/systemd/mosaid-notice-reader.service')).toMatch(/ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh notice-reader$/m);
    expect(mosaid).toMatch(/^\s+notice-reader-switch\)/m);
  });
  it('the time-zone guard runs before deploy (mosaid.sh tz-check) and in CI on the built images', () => {
    expect(mosaid).toMatch(/^\s+tz-check\)/m);
    const ci = file('.github/workflows/ci.yml');
    expect(ci).toMatch(/python -m timecheck/);
    expect(ci).toMatch(/--target api -t mosaid-api-ci/);
  });
});
