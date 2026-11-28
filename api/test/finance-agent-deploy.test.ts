// Static checks of the deploy files for the finance agent (no Docker): own compose service with only the API login,
// FINANCE_AGENT and TZ; mosaid.sh runs it (and a timer switch); systemd units exist; install.sh copies the units but
// never enables the timer (the agent ships OFF).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const file = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const compose = file('deploy/docker-compose.prod.yml');
const mosaid = file('deploy/mosaid.sh');
const install = file('deploy/install.sh');

function service(name: string): string {
  const lines = compose.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  expect(start, name).toBeGreaterThan(-1);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^ {2}[a-z][a-z0-9-]*:\s*$/.test(l) || /^[a-z]/.test(l));
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}
const code = (s: string) => s.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');

describe('deploy: the finance agent', () => {
  const s = code(service('finance-agent'));
  it('own service: API login, FINANCE_AGENT and TZ only; no volume, no port, no egress', () => {
    const env = s.slice(s.indexOf('    environment:\n') + 17).split('\n').filter((l) => /^ {6}[A-Z_]+:/.test(l)).map((l) => l.trim().split(':')[0]);
    expect(env.sort()).toEqual(['DATABASE_URL', 'FINANCE_AGENT', 'TZ']);
    expect(s).toMatch(/FINANCE_AGENT: \$\{FINANCE_AGENT:-off\}/);
    expect(s).toMatch(/entrypoint: \["node_modules\/\.bin\/tsx", "src\/cli\/finance-agent\.ts"\]/);
    expect(s).toMatch(/profiles: \[finance-agent\]/);
    expect(s).toMatch(/networks: \[backend\]$/m);
    expect(s).toMatch(/read_only: true/);
    expect(s).not.toMatch(/^\s+volumes:/m);
    expect(s).not.toMatch(/^\s+ports:/m);
    for (const v of ['DATABASE_ADMIN_URL', 'PGPASSWORD', 'FILES_MASTER_KEY', 'PIN_PEPPER', 'ANTHROPIC_API_KEY']) {
      expect(s).not.toMatch(new RegExp(`\\b${v}\\b`));
    }
  });
  it('mosaid.sh runs a one-off container of that service, not ops; has the timer switch', () => {
    const line = mosaid.split('\n').find((l) => /^\s+finance-agent\)/.test(l))!;
    expect(line).toMatch(/--profile finance-agent run --rm -T finance-agent "\$@"/);
    expect(line).not.toMatch(/\bops\b/);
    expect(mosaid).toMatch(/^\s+finance-agent-switch\)/m);
    for (const w of ['on)', 'off)', 'status)']) expect(mosaid).toContain(`      ${w}`);
    expect(mosaid).toMatch(/systemctl enable --now mosaid-finance-agent\.timer/);
    expect(mosaid).toMatch(/systemctl disable --now mosaid-finance-agent\.timer/);
  });
  it('systemd: service runs mosaid.sh finance-agent; timer 02:50 Casablanca, Persistent, small delay', () => {
    expect(file('deploy/systemd/mosaid-finance-agent.service')).toMatch(/^ExecStart=@MOSAID_DIR@\/deploy\/mosaid\.sh finance-agent$/m);
    expect(file('deploy/systemd/mosaid-finance-agent.service')).toMatch(/^OnFailure=mosaid-alert@%n\.service$/m);
    const t = file('deploy/systemd/mosaid-finance-agent.timer');
    expect(t).toMatch(/^OnCalendar=\*-\*-\* 02:50:00 Africa\/Casablanca$/m);
    expect(t).toMatch(/^Persistent=true$/m);
    expect(t).toMatch(/^RandomizedDelaySec=\d+min$/m);
  });
  it('install.sh copies the units but never enables the timer', () => {
    expect(install).toMatch(/mosaid-finance-agent\.service mosaid-finance-agent\.timer/);
    const enabling = install.split('\n').filter((l) => /systemctl (enable|start)/.test(l) && !/^\s*#/.test(l));
    for (const l of enabling) expect(l).not.toMatch(/finance-agent/);
  });
});
